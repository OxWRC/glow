"""Tests for ODKClient's OData-based submission fetching."""

import pytest
import requests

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


def _link_client(client, monkeypatch, links, enketo_id="EID", form_error=None):
    """Fake ODK HTTP: form read + public-links list; returns the request log."""
    calls = []

    def get(url, **kw):
        calls.append(("GET", url))
        if url.endswith("/public-links"):
            return FakeResponse(payload=links)
        if form_error:
            raise form_error
        return FakeResponse(payload={"name": "BeWell", "enketoId": enketo_id})

    def post(url, **kw):
        calls.append(("POST", url, kw["json"]))
        return FakeResponse(payload={"displayName": "GLOW students", "token": "NEW"})

    monkeypatch.setattr(client, "get", get)
    monkeypatch.setattr(client, "post", post)
    return calls


FORM = "http://odk.test/v1/projects/1/forms/f1"


def test_public_link_reuses_existing_and_skips_revoked(client, monkeypatch):
    from glow_api.settings import settings

    calls = _link_client(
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
    assert [c for c in calls if c[0] == "POST"] == []


def test_public_link_created_when_missing(client, monkeypatch):
    calls = _link_client(client, monkeypatch, [])
    assert client.get_public_form_link("f1")[1].endswith("/-/EID?st=NEW")
    assert (
        "POST",
        f"{FORM}/public-links",
        {"displayName": "GLOW students", "once": False},
    ) in calls


def test_public_link_url_strips_trailing_slash(client, monkeypatch):
    from glow_api.settings import settings

    monkeypatch.setattr(settings, "ODK_PUBLIC_URL", "https://odk.example.org/")
    _link_client(client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}])
    assert client.get_public_form_link("f1")[1] == "https://odk.example.org/-/EID?st=T"


def _links_file(monkeypatch, tmp_path, text):
    from glow_api.settings import settings

    path = tmp_path / "links.json"
    path.write_text(text)
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(path))
    return path


def test_public_link_token_from_glowctl_file(client, monkeypatch, tmp_path):
    """glowctl records the tokens with the ODK admin account; the API's own
    account (Project Viewer) only reads the form for its enketoId and name."""
    _links_file(monkeypatch, tmp_path, '{"f1": {"title": "Old", "token": "FILE"}}')
    calls = _link_client(client, monkeypatch, [])
    assert client.get_public_form_link("f1") == (
        "BeWell",
        "http://localhost:8080/-/EID?st=FILE",
    )
    assert calls == [("GET", FORM)]


def test_public_link_form_missing_from_file_fails_without_odk(
    client, monkeypatch, tmp_path
):
    """A Viewer can't list or create public links: never try in production."""
    _links_file(monkeypatch, tmp_path, '{"f2": {"title": "x", "token": "y"}}')
    calls = _link_client(client, monkeypatch, [])
    with pytest.raises(RuntimeError, match="token"):
        client.get_public_form_link("f1")
    assert calls == []


def test_public_link_falls_back_to_live_lookup_without_file(
    client, monkeypatch, tmp_path
):
    from glow_api.settings import settings

    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(tmp_path / "no.json"))
    _link_client(client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}])
    assert client.get_public_form_link("f1")[1].endswith("/-/EID?st=T")


def test_public_link_refuses_form_without_enketo_id(client, monkeypatch):
    _link_client(
        client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}], None
    )
    with pytest.raises(RuntimeError, match="Enketo"):
        client.get_public_form_link("f1")


def test_public_link_success_cached_for_an_hour(client, monkeypatch):
    now = [1000.0]
    client._clock = lambda: now[0]
    calls = _link_client(
        client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}]
    )
    first = client.get_public_form_link("f1")
    n = len(calls)
    now[0] += 3599
    assert client.get_public_form_link("f1") == first
    assert len(calls) == n
    now[0] += 2
    client.get_public_form_link("f1")
    assert len(calls) > n


@pytest.mark.parametrize(
    "failure",
    [
        {"enketo_id": None},  # form not registered with Enketo yet
        {"form_error": requests.ConnectionError("ODK down")},
    ],
)
def test_public_link_failure_cached_briefly_then_retried(client, monkeypatch, failure):
    now = [1000.0]
    client._clock = lambda: now[0]
    calls = _link_client(
        client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}], **failure
    )
    with pytest.raises((RuntimeError, requests.ConnectionError)):
        client.get_public_form_link("f1")
    n = len(calls)
    now[0] += 29
    with pytest.raises(RuntimeError, match="recently failed"):
        client.get_public_form_link("f1")
    assert len(calls) == n  # cached failure: no ODK call
    now[0] += 2
    _link_client(client, monkeypatch, [{"displayName": "GLOW students", "token": "T"}])
    assert client.get_public_form_link("f1")[1].endswith("/-/EID?st=T")


def test_public_link_follows_a_rewritten_links_file(client, monkeypatch, tmp_path):
    path = _links_file(monkeypatch, tmp_path, '{"f1": {"title": "T", "token": "OLD"}}')
    _link_client(client, monkeypatch, [])
    assert client.get_public_form_link("f1")[1].endswith("st=OLD")
    path.write_text('{"f1": {"title": "T", "token": "NEW"}}')  # still inside the TTL
    assert client.get_public_form_link("f1")[1].endswith("st=NEW")


def test_public_link_fallback_warns_once_without_tracebacks(
    client, monkeypatch, tmp_path, caplog
):
    import glow_api.odk_client as mod
    from glow_api.settings import settings

    monkeypatch.setattr(mod, "_warned_missing_links_file", False)
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(tmp_path / "no.json"))
    now = [1000.0]
    client._clock = lambda: now[0]
    _link_client(client, monkeypatch, [], form_error=requests.HTTPError("403"))
    for _ in range(3):
        with pytest.raises(requests.HTTPError):
            client.get_public_form_link("f1")
        now[0] += 31
    warnings = [r for r in caplog.records if "links file" in r.getMessage()]
    assert len(warnings) == 1
    assert not any(r.exc_info for r in caplog.records)


def test_read_public_links_file(monkeypatch, tmp_path):
    from glow_api.odk_client import read_public_links
    from glow_api.settings import settings

    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", "")
    assert read_public_links() is None
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(tmp_path / "no.json"))
    assert read_public_links() is None
    _links_file(monkeypatch, tmp_path, '{"f1": {"title": "T", "token": "X"}}')
    assert read_public_links() == {"f1": {"title": "T", "token": "X"}}
