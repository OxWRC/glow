"""Tests for ODKClient's OData-based submission fetching."""

import pytest

from glow_api.odk_client import ODKClient


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(ODKClient, "_try_login", lambda self: True)
    return ODKClient(
        base_url="http://odk.test",
        username="u",
        password="p",
        project_id=1,
    )


class FakeResponse:
    def __init__(self, payload=None, status_code=200, etag=None):
        self._payload = payload or {}
        self.status_code = status_code
        self.headers = {"etag": etag} if etag else {}

    def json(self):
        return self._payload


def test_fetch_form_submissions_flattens_and_paginates(client, monkeypatch):
    pages = {
        "http://odk.test/v1/projects/1/forms/f1.svc/Submissions": FakeResponse(
            payload={
                "value": [
                    {
                        "__id": "a",
                        "meta": {"instanceID": "a"},
                        "q1": 3,
                        "__system": {
                            "submissionDate": "2024-01-01T00:00:00Z",
                            "updatedAt": None,
                            "formVersion": "2",
                        },
                    }
                ],
                "@odata.nextLink": "http://odk.test/next",
            },
            etag="etag-1",
        ),
        "http://odk.test/next": FakeResponse(
            payload={
                "value": [
                    {
                        "__id": "b",
                        "meta": {"instanceID": "b"},
                        "q1": 5,
                        "__system": {
                            "submissionDate": "2024-01-02T00:00:00Z",
                            "updatedAt": "2024-01-02T01:00:00Z",
                            "formVersion": "2",
                        },
                    }
                ],
            }
        ),
    }
    monkeypatch.setattr(client, "get", lambda url, **kw: pages[url])

    df, etag = client.fetch_form_submissions(form_id="f1")

    assert etag == "etag-1"
    assert len(df) == 2
    assert list(df["instanceId"]) == ["a", "b"]
    assert list(df["createdAt"]) == ["2024-01-01T00:00:00Z", "2024-01-02T00:00:00Z"]
    assert list(df["__version"]) == ["2", "2"]
    assert list(df["__xmlFormId"]) == ["f1", "f1"]
    assert list(df["q1"]) == [3, 5]


def test_fetch_form_submissions_304_returns_none(client, monkeypatch):
    monkeypatch.setattr(client, "get", lambda url, **kw: FakeResponse(status_code=304))

    df, etag = client.fetch_form_submissions(form_id="f1", etag="unchanged")

    assert df is None
    assert etag == "unchanged"


@pytest.fixture
def unauthenticated_client(monkeypatch):
    monkeypatch.setattr(ODKClient, "_try_login", lambda self: False)
    return ODKClient(
        base_url="http://odk.test",
        username="u",
        password="wrong",
        project_id=1,
    )


def test_fetch_submissions_raises_when_login_fails(unauthenticated_client):
    # An empty result here would be indistinguishable from "no submissions",
    # so DataStore would replace good data (and its cache) with nothing.
    with pytest.raises(RuntimeError, match="login failed"):
        unauthenticated_client.fetch_submissions()


def test_get_form_metadata_raises_when_login_fails(unauthenticated_client):
    with pytest.raises(RuntimeError, match="login failed"):
        unauthenticated_client.get_form_metadata()


def test_datastore_keeps_data_when_login_fails(unauthenticated_client):
    import pandas as pd

    from glow_api.data import DataStore

    ds = DataStore(odk_client=unauthenticated_client)
    ds._df = pd.DataFrame({"uid": ["S001"]})

    ds.refresh()

    assert list(ds.to_frozen().df["uid"]) == ["S001"]


def test_counts_store_keeps_counts_and_writes_no_cache_when_login_fails(
    unauthenticated_client, tmp_path
):
    import pandas as pd

    from glow_api.counts_store import CountsStore

    cache_path = tmp_path / "counts.parquet"
    store = CountsStore(
        odk_client=unauthenticated_client, refresh_hours=0, cache_path=cache_path
    )
    store._frame = pd.DataFrame({"uid": ["S001"], "school": ["A"], "period_id": ["p"]})

    store.refresh()

    assert list(store.frame()["uid"]) == ["S001"]
    assert not cache_path.exists()


def _client_with(monkeypatch, **kwargs):
    monkeypatch.setattr(ODKClient, "_try_login", lambda self: True)
    return ODKClient(username="u", password="p", project_id=1, **kwargs)


def test_host_header_sent_when_configured(monkeypatch):
    # AWS: ODK's nginx (upstream SSL) answers only Host=odk.<domain> on :80;
    # anything else hits its catch-all 421 server.
    client = _client_with(
        monkeypatch, base_url="http://nginx", host_header="odk.example.org"
    )
    assert client.default_headers == {"Host": "odk.example.org"}


def test_no_host_header_guessed_from_url(monkeypatch):
    client = _client_with(monkeypatch, base_url="https://nginx")
    assert "Host" not in client.default_headers


def test_fetch_submissions_select_narrows_odata_columns(client, monkeypatch):
    # The hourly counts poll only needs uid/school/submission date: $select
    # keeps it from pulling every answer column on each change.
    calls = []

    def fake_get(url, **kw):
        calls.append((url, kw.get("params")))
        if url.endswith("/forms"):
            return FakeResponse(payload=[{"xmlFormId": "f1"}])
        if url == "http://odk.test/next":
            return FakeResponse(payload={"value": []})
        return FakeResponse(
            payload={
                "value": [
                    {
                        "__id": "a",
                        "uid": "S001",
                        "school": "Focus",
                        "__system": {"submissionDate": "2024-01-01T00:00:00Z"},
                    }
                ],
                "@odata.nextLink": "http://odk.test/next",
            },
            etag="etag-1",
        )

    monkeypatch.setattr(client, "get", fake_get)

    frames, etags = client.fetch_submissions(select=["__id", "uid"])

    assert etags == {"f1": "etag-1"}
    assert list(frames["f1"]["uid"]) == ["S001"]
    assert (
        "http://odk.test/v1/projects/1/forms/f1.svc/Submissions",
        {"$select": "__id,uid"},
    ) in calls
    # nextLink already carries the query string; don't append it twice.
    assert ("http://odk.test/next", None) in calls


def test_fetch_submissions_without_select_sends_no_params(client, monkeypatch):
    calls = []

    def fake_get(url, **kw):
        calls.append((url, kw.get("params")))
        if url.endswith("/forms"):
            return FakeResponse(payload=[{"xmlFormId": "f1"}])
        return FakeResponse(payload={"value": []})

    monkeypatch.setattr(client, "get", fake_get)

    client.fetch_submissions()

    assert (
        "http://odk.test/v1/projects/1/forms/f1.svc/Submissions",
        None,
    ) in calls


def _link_client(client, monkeypatch, links):
    """Fake ODK HTTP: form read + public-links list; returns the POST log."""
    posts = []

    def get(url, **kw):
        if url.endswith("/public-links"):
            return FakeResponse(payload=links)
        return FakeResponse(payload={"name": "BeWell", "enketoId": "EID"})

    def post(url, **kw):
        posts.append((url, kw["json"]))
        return FakeResponse(payload={"displayName": "GLOW students", "token": "NEW"})

    monkeypatch.setattr(client, "get", get)
    monkeypatch.setattr(client, "post", post)
    return posts


def test_public_link_reuses_existing_and_skips_revoked(client, monkeypatch):
    from glow_api.settings import settings

    posts = _link_client(
        client,
        monkeypatch,
        [
            {"displayName": "GLOW students", "token": None},  # revoked
            {"displayName": "Other", "token": "X"},
            {"displayName": "GLOW students", "token": "TOK"},
        ],
    )
    assert client.get_public_form_link("f1") == (
        "BeWell",
        f"{settings.ODK_PUBLIC_URL}/-/EID?st=TOK",
    )
    assert posts == []


def test_public_link_created_when_missing_and_reused(client, monkeypatch):
    posts = _link_client(client, monkeypatch, [])
    first = client.get_public_form_link("f1")
    second = client.get_public_form_link("f1")
    assert first == second
    assert first[1].endswith("/-/EID?st=NEW")
    assert posts == [
        (
            "http://odk.test/v1/projects/1/forms/f1/public-links",
            {"displayName": "GLOW students", "once": False},
        )
    ]


def test_public_link_url_strips_trailing_slash(client, monkeypatch):
    from glow_api.settings import settings

    monkeypatch.setattr(settings, "ODK_PUBLIC_URL", "https://odk.example.org/")
    _link_client(client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}])
    assert client.get_public_form_link("f1")[1] == "https://odk.example.org/-/EID?st=T"


def test_public_link_read_from_glowctl_file_first(client, monkeypatch, tmp_path):
    """glowctl writes the links with the ODK admin token; the API's own
    account (Project Viewer) cannot list or create public links."""
    from glow_api.settings import settings

    links = tmp_path / "links.json"
    links.write_text(
        '{"f1": {"title": "From file", "url": "https://odk.example.org/-/E?st=F"}}'
    )
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(links))

    def no_odk(*a, **kw):
        raise AssertionError("ODK must not be called when the file has the form")

    monkeypatch.setattr(client, "get", no_odk)
    monkeypatch.setattr(client, "post", no_odk)
    assert client.get_public_form_link("f1") == (
        "From file",
        "https://odk.example.org/-/E?st=F",
    )
    # Rewritten by a later glowctl run: read again, not cached.
    links.write_text('{"f1": {"title": "New", "url": "u2"}}')
    assert client.get_public_form_link("f1") == ("New", "u2")


def test_public_link_falls_back_to_live_lookup(client, monkeypatch, tmp_path):
    from glow_api.settings import settings

    # Configured but absent (dev compose), then present without this form.
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(tmp_path / "no.json"))
    _link_client(client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}])
    assert client.get_public_form_link("f1")[1].endswith("/-/EID?st=T")
    other = tmp_path / "links.json"
    other.write_text('{"f2": {"title": "x", "url": "y"}}')
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(other))
    client._public_links.clear()
    assert client.get_public_form_link("f1")[1].endswith("/-/EID?st=T")


def test_public_link_refuses_form_without_enketo_id(client, monkeypatch):
    import pytest

    monkeypatch.setattr(
        client,
        "get",
        lambda url, **kw: FakeResponse(payload={"name": "x", "enketoId": None}),
    )
    with pytest.raises(RuntimeError, match="Enketo"):
        client.get_public_form_link("f1")
    assert "f1" not in client._public_links
