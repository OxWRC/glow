"""Tests for the glow-api admin CLI."""

from click.testing import CliRunner
from sqlalchemy.orm import sessionmaker

import glow_api.cli as cli_module
from glow_api import check_digit
from glow_api.database import create_school, create_user, list_schools
from glow_api.metadata_models import User


def test_db_init_runs_migrations(monkeypatch):
    called = {"value": False}

    def fake_run_migrations():
        called["value"] = True

    monkeypatch.setattr(cli_module, "run_migrations", fake_run_migrations)

    runner = CliRunner()
    result = runner.invoke(cli_module.cli, ["db", "init"])

    assert result.exit_code == 0
    assert called["value"] is True
    assert "Database initialised." in result.output


def test_users_create_and_list(monkeypatch, db_engine, sample_schools):
    Session = sessionmaker(autocommit=False, autoflush=False, bind=db_engine)
    monkeypatch.setattr(cli_module, "SessionLocal", Session)

    runner = CliRunner()
    create_result = runner.invoke(
        cli_module.cli,
        [
            "users",
            "create",
            "alice@x.org",
            "--schools",
            "Focus School Academy",
            "--admin",
        ],
    )

    assert create_result.exit_code == 0
    assert "User 'alice@x.org' created" in create_result.output

    with Session() as session:
        user = session.query(User).filter_by(username="alice@x.org").one()
        assert user.is_admin is True
        assert len(user.schools) == 1
        assert user.schools[0].name == "Focus School Academy"

    list_result = runner.invoke(cli_module.cli, ["users", "list"])
    assert list_result.exit_code == 0
    assert "alice@x.org" in list_result.output


def test_users_delete(monkeypatch, db_engine, sample_schools):
    Session = sessionmaker(autocommit=False, autoflush=False, bind=db_engine)
    monkeypatch.setattr(cli_module, "SessionLocal", Session)

    runner = CliRunner()
    runner.invoke(
        cli_module.cli,
        ["users", "create", "alice@x.org"],
    )

    delete_result = runner.invoke(
        cli_module.cli,
        ["users", "delete", "alice@x.org"],
        input="y\n",
    )

    assert delete_result.exit_code == 0
    assert "User 'alice@x.org' deleted." in delete_result.output

    with Session() as session:
        assert session.query(User).filter_by(username="alice@x.org").first() is None


def test_schools_sync_does_not_create_schools_but_links_and_grants(
    monkeypatch, db_engine
):
    """sync tops up neighbours and grants admins; it never creates schools."""
    Session = _session(monkeypatch, db_engine)
    with Session() as session:
        create_user(session, username="admin", is_admin=True)
        for name in ("A", "B", "C"):
            create_school(session, name=name)

    runner = CliRunner()
    for _ in range(2):  # idempotent
        result = runner.invoke(cli_module.cli, ["schools", "sync"])
        assert result.exit_code == 0, result.output

    with Session() as session:
        schools = list_schools(session)
        assert len(schools) == 3
        assert all(len(s.geographical_neighbors) == 2 for s in schools)
        admin = session.query(User).filter_by(username="admin").one()
        assert {s.id for s in admin.schools} == {s.id for s in schools}


def test_schools_sync_with_no_schools_creates_none(monkeypatch, db_engine):
    Session = _session(monkeypatch, db_engine)
    result = CliRunner().invoke(cli_module.cli, ["schools", "sync"])
    assert result.exit_code == 0, result.output
    with Session() as session:
        assert list_schools(session) == []


def test_cli_schools_create_prints_generated_id(monkeypatch, db_engine):
    Session = _session(monkeypatch, db_engine)
    result = CliRunner().invoke(cli_module.cli, ["schools", "create", "Alpha"])
    assert result.exit_code == 0, result.output
    with Session() as s:
        [school] = list_schools(s)
    assert check_digit.is_valid(school.odk_school_id)
    assert school.odk_school_id in result.output

    rejected = CliRunner().invoke(
        cli_module.cli, ["schools", "create", "B", "--odk-school-id", "X"]
    )
    assert rejected.exit_code == 2


def _session(monkeypatch, db_engine):
    Session = sessionmaker(autocommit=False, autoflush=False, bind=db_engine)
    monkeypatch.setattr(cli_module, "SessionLocal", Session)
    return Session


def test_cli_users_create_by_email(monkeypatch, db_engine):
    Session = _session(monkeypatch, db_engine)
    result = CliRunner().invoke(cli_module.cli, ["users", "create", " Bob@Y.org "])
    assert result.exit_code == 0, result.output
    with Session() as s:
        user = s.query(User).filter_by(email="bob@y.org").one()
        assert user.username == "bob@y.org"
        assert user.oidc_sub is None


def test_cli_users_create_rejects_invalid_email(monkeypatch, db_engine):
    _session(monkeypatch, db_engine)
    result = CliRunner().invoke(cli_module.cli, ["users", "create", "alice"])
    assert result.exit_code != 0


def test_cli_users_update_admin_flag(monkeypatch, db_engine):
    Session = _session(monkeypatch, db_engine)
    runner = CliRunner()
    runner.invoke(cli_module.cli, ["users", "create", "c@y.org"])
    for flag, expected in (("--admin", True), ("--no-admin", False)):
        result = runner.invoke(cli_module.cli, ["users", "update", "c@y.org", flag])
        assert result.exit_code == 0, result.output
        with Session() as s:
            assert s.query(User).filter_by(email="c@y.org").one().is_admin is expected


def test_cli_has_no_bootstrap_option(monkeypatch, db_engine):
    _session(monkeypatch, db_engine)
    result = CliRunner().invoke(
        cli_module.cli, ["users", "create", "x@y.org", "--bootstrap"]
    )
    assert result.exit_code != 0
    assert "No such option" in result.output


def test_cli_users_update_and_delete_normalise_email_argument(monkeypatch, db_engine):
    Session = _session(monkeypatch, db_engine)
    runner = CliRunner()
    runner.invoke(cli_module.cli, ["users", "create", "c@y.org"])
    result = runner.invoke(cli_module.cli, ["users", "update", " C@Y.org ", "--admin"])
    assert result.exit_code == 0, result.output
    with Session() as s:
        assert s.query(User).filter_by(email="c@y.org").one().is_admin is True
    result = runner.invoke(
        cli_module.cli, ["users", "delete", " C@Y.org "], input="y\n"
    )
    assert result.exit_code == 0, result.output
    with Session() as s:
        assert s.query(User).filter_by(email="c@y.org").first() is None
