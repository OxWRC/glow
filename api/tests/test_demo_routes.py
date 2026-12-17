from glow_api import database
from glow_api.audit import AUDIT_ROUTES
from glow_api.contract_examples import get_example
from glow_api.database import list_schools
from glow_api.models import DemoInfo


def test_demo_info_lists_schools(auth_client, sample_schools):
    resp = auth_client.get("/demo/info")
    assert resp.status_code == 200
    body = resp.json()
    assert body["schools"] == sorted(body["schools"], key=lambda s: s["id"])
    assert {s["name"] for s in body["schools"]} == {
        s.name for s in sample_schools.values()
    }


def test_demo_info_matches_contract_shape():
    DemoInfo.model_validate(get_example("demo.info")["response"])


def test_demo_reset_invalidates_existing_tokens(auth_client):
    token = auth_client.post("/demo/login", json={"role": "admin"}).json()[
        "access_token"
    ]
    assert auth_client.post("/demo/reset").status_code == 204
    me = auth_client.get("/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 403


def test_demo_reset_restores_schools(auth_client, db_session, monkeypatch):
    monkeypatch.setattr(database, "is_demo_school", lambda code: True)
    before = {s.odk_school_id for s in list_schools(db_session)}
    assert auth_client.post("/demo/reset").status_code == 204
    assert {s.odk_school_id for s in list_schools(db_session)} == before


def test_demo_reset_503_when_data_not_loaded(auth_client_empty_data, sample_schools):
    resp = auth_client_empty_data.post("/demo/reset")
    example = get_example("demo.reset.unavailable")
    assert resp.status_code == example["status"] == 503
    assert resp.json() == example["response"]
    # nothing was wiped
    assert auth_client_empty_data.get("/demo/info").json()["schools"]


def test_demo_reset_is_audit_tier():
    assert ("POST", "/demo/reset") in AUDIT_ROUTES


def test_demo_reset_seeds_from_and_then_serves_unfiltered_counts(
    auth_client, db_session, monkeypatch
):
    """No School rows yet: the counts store has dropped everything, yet reset
    must still seed from the data and then show the counts at once."""
    from glow_api import counts_store as counts_module
    from glow_api.counts_store import CountsStore, get_counts_store
    from glow_api.database import School
    from glow_api.main import app
    from tests.mock_odk import MockODKClient
    import pandas as pd

    monkeypatch.setattr(database, "is_demo_school", lambda code: True)

    known = {s.odk_school_id for s in db_session.query(School)}
    monkeypatch.setattr(counts_module, "load_known_school_ids", lambda: known)
    frame = pd.DataFrame(
        {
            "uid": ["1", "2"],
            "school": ["Zed", "Zed"],
            "createdAt": ["2024-10-01T00:00:00Z"] * 2,
        }
    )
    store = CountsStore(
        odk_client=MockODKClient(submissions_by_form={"f": frame}), refresh_hours=0
    )
    store.refresh()
    assert store.frame().empty
    app.dependency_overrides[get_counts_store] = lambda: store
    monkeypatch.setattr(
        counts_module,
        "load_known_school_ids",
        lambda: {s.odk_school_id for s in db_session.query(School)},
    )

    assert auth_client.post("/demo/reset").status_code == 204

    assert {s.odk_school_id for s in list_schools(db_session)} == {"ZED"}
    assert len(store.frame()) == 2
