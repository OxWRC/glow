"""Per-school student ID prefix reservation. Admins and API keys are refused:
WRC staff must never be able to generate a school's logins."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text

from glow_api import database
from glow_api.api_keys import issue_api_key
from glow_api.auth import create_access_token
from glow_api.metadata_models import AuditEvent, StudentIdPrefix

FOCUS = "Focus School Academy"
OTHER = "Neighbouring School"


def _bearer(db_session, user, sub) -> dict:
    user.oidc_sub = sub
    db_session.commit()
    return {"Authorization": f"Bearer {create_access_token({'sub': sub})}"}


def _reserve(client, school, headers):
    return client.post(f"/schools/{school.id}/student-id-prefixes", headers=headers)


@pytest.fixture()
def school_headers(db_session, sample_user):
    return _bearer(db_session, sample_user, "school-sub")


def test_first_prefixes_follow_sequence(auth_client, sample_schools, school_headers):
    school = sample_schools[FOCUS]
    resp = [_reserve(auth_client, school, school_headers) for _ in range(3)]
    assert [r.status_code for r in resp] == [201, 201, 201]
    assert [r.json()["prefix"] for r in resp] == ["0", "1", "2"]
    assert resp[0].json()["odk_school_id"] == school.odk_school_id


LAST_INDEX = 36 + 36**2 + 36**3 + 36**4 - 1  # "ZZZZ"


def test_last_four_character_prefix_is_allowed(
    db_session, sample_user, sample_schools, monkeypatch
):
    monkeypatch.setattr(database, "_count_prefixes", lambda db, sid: LAST_INDEX)
    prefix = database.reserve_student_id_prefix(
        db_session, sample_schools[FOCUS], sample_user.id
    )
    assert prefix == "ZZZZ"


def test_exhausted_prefixes_return_409_and_insert_nothing(
    auth_client, db_session, sample_schools, school_headers, monkeypatch
):
    monkeypatch.setattr(database, "_count_prefixes", lambda db, sid: LAST_INDEX + 1)
    resp = _reserve(auth_client, sample_schools[FOCUS], school_headers)
    assert resp.status_code == 409
    assert resp.json() == {"detail": "prefixes_exhausted"}
    assert db_session.query(StudentIdPrefix).count() == 0


def test_prefixes_independent_per_school(
    auth_client, db_session, sample_user, sample_schools, school_headers
):
    other = sample_schools[OTHER]
    sample_user.schools.append(other)
    db_session.commit()
    _reserve(auth_client, sample_schools[FOCUS], school_headers)
    assert _reserve(auth_client, other, school_headers).json()["prefix"] == "0"


def test_admin_forbidden(auth_client, db_session, admin_user, sample_schools):
    headers = _bearer(db_session, admin_user, "admin-sub")
    # Admins are linked to every school, so membership alone must not let them in.
    resp = _reserve(auth_client, sample_schools[FOCUS], headers)
    assert resp.status_code == 403
    assert db_session.query(StudentIdPrefix).count() == 0


def test_unlinked_user_forbidden(auth_client, sample_schools, school_headers):
    assert (
        _reserve(auth_client, sample_schools[OTHER], school_headers).status_code == 403
    )


def test_no_token_unauthorised(auth_client, sample_schools):
    assert _reserve(auth_client, sample_schools[FOCUS], {}).status_code == 401


def test_api_key_only_unauthorised(auth_client, db_session, sample_schools):
    _, raw = issue_api_key(db_session, name="termly")
    resp = _reserve(auth_client, sample_schools[FOCUS], {"X-API-Key": raw})
    assert resp.status_code == 401


def test_unknown_school_404(auth_client, school_headers):
    resp = auth_client.post(
        "/schools/999999/student-id-prefixes", headers=school_headers
    )
    assert resp.status_code == 404


def test_audit_event_written(auth_client, db_session, sample_schools, school_headers):
    school = sample_schools[FOCUS]
    _reserve(auth_client, school, school_headers)
    db_session.expire_all()
    [event] = db_session.query(AuditEvent).all()
    assert event.action == "student_ids.prefix_reserved"
    assert event.details == {"school_id": school.id, "prefix": "0"}


def test_concurrent_reservations_get_distinct_prefixes(
    db_session, sample_user, sample_schools, monkeypatch
):
    school = sample_schools[FOCUS]
    assert database.reserve_student_id_prefix(db_session, school, sample_user.id) == "0"

    real_count = database._count_prefixes
    reads = []

    def count(db, school_id):
        # a racing session read the count before "0" was committed
        reads.append(0 if not reads else real_count(db, school_id))
        return reads[-1]

    monkeypatch.setattr(database, "_count_prefixes", count)

    assert database.reserve_student_id_prefix(db_session, school, sample_user.id) == "1"
    assert len(reads) == 2  # first attempt collided, second retried


def test_migration_upgrades_and_downgrades(tmp_path):
    api_dir = Path(__file__).resolve().parents[1]
    url = f"sqlite:///{tmp_path / 'm.db'}"
    cfg = Config(str(api_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(api_dir / "alembic"))
    cfg.set_main_option("sqlalchemy.url", url)

    command.upgrade(cfg, "head")
    assert "student_id_prefixes" in inspect(create_engine(url)).get_table_names()

    command.downgrade(cfg, "-1")
    assert "student_id_prefixes" not in inspect(create_engine(url)).get_table_names()


def test_deleting_reserving_user_keeps_prefix_with_null_creator(
    db_session, sample_user, sample_schools
):
    # SQLite ignores FKs by default; Postgres enforces them.
    db_session.execute(text("PRAGMA foreign_keys=ON"))
    database.reserve_student_id_prefix(
        db_session, sample_schools[FOCUS], sample_user.id
    )

    db_session.delete(sample_user)
    db_session.commit()

    [row] = db_session.query(StudentIdPrefix).all()
    assert row.created_by is None
