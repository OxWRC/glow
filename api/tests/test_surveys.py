"""Public /surveys: per-school survey links, no auth, no student ID."""

import pytest

from glow_api.data import get_odk_client
from glow_api.main import app
from glow_api.settings import settings

SCHOOL = "K7M2QX"


@pytest.fixture()
def odk(client, db_session, sample_schools):
    from tests.mock_odk import MockODKClient

    sample_schools["Focus School Academy"].odk_school_id = SCHOOL
    db_session.commit()
    mock = MockODKClient()
    mock.public_links = {
        "demographics_questionnaire": ("Demographics", "http://o/-/E1?st=T1"),
        "bewell_questionnaire": ("BeWell", "http://o/-/E2?st=T2"),
        "phq9_questionnaire": ("PHQ-9", "http://o/-/E3?st=T3"),
    }
    app.dependency_overrides[get_odk_client] = lambda: mock
    return mock


def test_surveys_lists_links_in_config_order(client, odk):
    resp = client.get("/surveys", params={"school": SCHOOL})
    assert resp.status_code == 200
    assert resp.json() == {
        "school": SCHOOL,
        "surveys": [
            {"form_id": f, "title": t, "url": u}
            for f, (t, u) in (
                (f, odk.public_links[f]) for f in settings.SURVEY_FORM_IDS
            )
        ],
    }
    assert settings.SURVEY_FORM_IDS == [
        "demographics_questionnaire",
        "bewell_questionnaire",
        "phq9_questionnaire",
    ]


def test_surveys_lowercase_school_accepted(client, odk):
    resp = client.get("/surveys", params={"school": f" {SCHOOL.lower()} "})
    assert resp.status_code == 200
    assert resp.json()["school"] == SCHOOL


def test_surveys_unknown_school_404(client, odk):
    resp = client.get("/surveys", params={"school": "NOPE00"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "unknown_school"}


def test_unresolvable_form_skipped(client, odk):
    del odk.public_links["bewell_questionnaire"]
    resp = client.get("/surveys", params={"school": SCHOOL})
    assert resp.status_code == 200
    assert [s["form_id"] for s in resp.json()["surveys"]] == [
        "demographics_questionnaire",
        "phq9_questionnaire",
    ]


def test_surveys_ignores_uid_parameter(client, odk):
    resp = client.get("/surveys", params={"school": SCHOOL, "uid": "K7M2QX0ABCDE"})
    assert resp.status_code == 200
    assert "K7M2QX0ABCDE" not in resp.text


def test_all_forms_unresolvable_503(client, odk):
    odk.public_links.clear()
    resp = client.get("/surveys", params={"school": SCHOOL})
    assert resp.status_code == 503
    assert resp.json() == {"detail": "surveys_unavailable"}


def test_survey_form_ids_parse_from_comma_env(monkeypatch):
    from glow_api.settings import Settings

    monkeypatch.setenv("GLOW_SURVEY_FORM_IDS", "a, b")
    assert Settings().SURVEY_FORM_IDS == ["a", "b"]
