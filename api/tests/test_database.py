import re

from glow_api import check_digit, database


def test_create_school_generates_valid_unique_id(db_session):
    ids = [
        database.create_school(db_session, name=f"School {i}").odk_school_id
        for i in range(50)
    ]
    assert len(set(ids)) == 50
    assert all(re.fullmatch(r"[0-9A-Z]{4}", i) and check_digit.is_valid(i) for i in ids)


def test_create_school_retries_on_collision(db_session, monkeypatch):
    first = database.create_school(db_session, name="First")
    codes = iter([first.odk_school_id, "ABC" + check_digit.check_char("ABC")])
    monkeypatch.setattr(check_digit, "random_code", lambda n, rng=None: next(codes))

    second = database.create_school(db_session, name="Second")

    assert second.odk_school_id == "ABC" + check_digit.check_char("ABC")


def test_create_demo_school_keeps_given_id(db_session):
    school = database.create_demo_school(
        db_session,
        name="Demo",
        odk_school_id="ABC" + check_digit.check_char("ABC"),
        commit=True,
    )
    assert school.odk_school_id.startswith("ABC")


def test_sync_schools_does_not_create_schools(db_session):
    assert database.sync_schools(db_session) == []
    assert database.list_schools(db_session) == []


def test_upsert_user_by_sub_links_existing_username_instead_of_duplicating(
    db_session,
):
    """A row created via the email-less `create_user` path has no
    `oidc_sub` yet. Bootstrapping/logging in as that same username with a
    real `sub` must attach the sub to the existing row (matched by
    username), not attempt a second INSERT and hit the username unique
    constraint."""
    existing = database.create_user(db_session, username="alice", is_admin=False)
    assert existing.oidc_sub is None

    linked = database.upsert_user_by_sub(
        db_session, "sub-123", username="alice", is_admin=True
    )

    assert linked.id == existing.id
    assert linked.oidc_sub == "sub-123"
    assert linked.is_admin is True
    assert len(database.list_users(db_session)) == 1


def test_create_metadata_engine_uses_sqlite_thread_check(monkeypatch):
    captured = {}

    def fake_create_engine(url, **kwargs):
        captured["url"] = url
        captured["kwargs"] = kwargs
        return object()

    monkeypatch.setattr(database, "create_engine", fake_create_engine)

    database.create_metadata_engine("sqlite:///./metadata.db")

    assert captured == {
        "url": "sqlite:///./metadata.db",
        "kwargs": {"connect_args": {"check_same_thread": False}},
    }


def test_create_metadata_engine_omits_sqlite_only_options_for_postgres(monkeypatch):
    captured = {}

    def fake_create_engine(url, **kwargs):
        captured["url"] = url
        captured["kwargs"] = kwargs
        return object()

    monkeypatch.setattr(database, "create_engine", fake_create_engine)

    database.create_metadata_engine("postgresql+psycopg://glow:secret@api-db:5432/glow")

    assert captured == {
        "url": "postgresql+psycopg://glow:secret@api-db:5432/glow",
        "kwargs": {},
    }
