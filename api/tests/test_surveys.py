"""Public /surveys: per-school survey list and per-survey links, no auth, no
student ID."""

import json

import pytest

from glow_api.data import get_odk_client
from glow_api.main import app
from glow_api.settings import settings

SCHOOL = "K7MP"


@pytest.fixture()
def school(db_session, sample_schools):
    sample_schools["Focus School Academy"].odk_school_id = SCHOOL
    db_session.commit()


@pytest.fixture()
def odk(client, school):
    from tests.mock_odk import MockODKClient

    mock = MockODKClient()
    mock.public_links = {
        "demographics_questionnaire": ("Demographics", "http://o/-/E1?st=T1"),
        "bewell_questionnaire": ("BeWell", "http://o/-/E2?st=T2"),
        "phq9_questionnaire": ("PHQ-9", "http://o/-/E3?st=T3"),
    }
    app.dependency_overrides[get_odk_client] = lambda: mock
    return mock


@pytest.fixture()
def no_odk(client, school):
    def boom():
        raise AssertionError("ODK must not be touched")

    app.dependency_overrides[get_odk_client] = boom


def test_survey_list_in_config_order_without_odk(client, no_odk, monkeypatch, tmp_path):
    links = tmp_path / "links.json"
    links.write_text('{"bewell_questionnaire": {"title": "BeWell", "token": "T"}}')
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(links))
    resp = client.get("/surveys", params={"school": SCHOOL})
    assert resp.status_code == 200
    assert resp.json() == {
        "school": SCHOOL,
        "surveys": [
            {
                "form_id": "demographics_questionnaire",
                "title": "demographics_questionnaire",
            },
            {"form_id": "bewell_questionnaire", "title": "BeWell"},
            {"form_id": "phq9_questionnaire", "title": "phq9_questionnaire"},
        ],
    }


@pytest.mark.parametrize("text", ["{not json", "[]", '"x"'])
def test_survey_list_survives_corrupt_links_file(
    client, no_odk, monkeypatch, tmp_path, caplog, text
):
    links = tmp_path / "links.json"
    links.write_text(text)
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(links))
    resp = client.get("/surveys", params={"school": SCHOOL})
    assert resp.status_code == 200
    assert [x["title"] for x in resp.json()["surveys"]] == list(
        settings.SURVEY_FORM_IDS
    )
    if text == "{not json":
        assert "links file" in caplog.text


def test_surveys_lowercase_school_accepted(client, no_odk):
    resp = client.get("/surveys", params={"school": f" {SCHOOL.lower()} "})
    assert resp.status_code == 200
    assert resp.json()["school"] == SCHOOL


def test_surveys_unknown_school_404(client, no_odk):
    resp = client.get("/surveys", params={"school": "NOPE"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "unknown_school"}


def test_survey_link(client, odk):
    resp = client.get(
        "/surveys/bewell_questionnaire/link", params={"school": SCHOOL.lower()}
    )
    assert resp.status_code == 200
    assert resp.json() == {
        "form_id": "bewell_questionnaire",
        "title": "BeWell",
        "url": "http://o/-/E2?st=T2",
    }


def test_survey_link_unknown_school(client, odk):
    resp = client.get("/surveys/bewell_questionnaire/link", params={"school": "NOPE"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "unknown_school"}


def test_survey_link_unknown_form(client, odk):
    odk.public_links["other_form"] = ("Other", "http://o/-/E9?st=T9")
    resp = client.get("/surveys/other_form/link", params={"school": SCHOOL})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "unknown_form"}


def test_survey_link_unavailable_503(client, odk):
    del odk.public_links["bewell_questionnaire"]
    resp = client.get("/surveys/bewell_questionnaire/link", params={"school": SCHOOL})
    assert resp.status_code == 503
    assert resp.json() == {"detail": "link_unavailable"}


@pytest.mark.parametrize("path", ["/surveys", "/surveys/bewell_questionnaire/link"])
def test_surveys_ignore_uid_parameter(client, odk, path):
    resp = client.get(path, params={"school": SCHOOL, "uid": "K7MP0ABCDE"})
    assert resp.status_code == 200
    assert "K7MP0ABCDE" not in resp.text


def test_survey_form_ids_parse_from_comma_env(monkeypatch):
    from glow_api.settings import Settings

    monkeypatch.setenv("GLOW_SURVEY_FORM_IDS", "a, b")
    assert Settings().SURVEY_FORM_IDS == ["a", "b"]


def test_non_object_links_entry_falls_back_to_the_form_id(
    client, no_odk, monkeypatch, tmp_path
):
    path = tmp_path / "links.json"
    first = settings.SURVEY_FORM_IDS[0]
    path.write_text(json.dumps({first: "x"}))
    monkeypatch.setattr(settings, "ODK_PUBLIC_LINKS_FILE", str(path))
    response = client.get("/surveys", params={"school": SCHOOL})
    assert response.status_code == 200
    assert response.json()["surveys"][0]["title"] == first
