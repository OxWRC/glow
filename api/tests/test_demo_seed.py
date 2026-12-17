from datetime import datetime, timedelta, timezone

import pytest
from click.testing import CliRunner

from glow_api.cli import cli
from glow_api.database import (
    create_api_key,
    create_user,
    delete_school,
    get_user_by_username,
    list_schools,
    list_users,
    seed_demo,
)
from glow_api.demo_schools import DEMO_SCHOOLS
from glow_api.metadata_models import ApiKey
from glow_api.settings import settings


@pytest.fixture()
def demo_df(sample_df):
    """sample_df with its schools relabelled to planned demo school codes."""
    codes = dict(zip(sample_df["school"].unique(), DEMO_SCHOOLS))
    return sample_df.assign(school=sample_df["school"].map(codes))


def test_seed_demo_wipes_users_keys_and_restores_schools(db_session, demo_df):
    seed_demo(db_session, demo_df)
    school_names = {s.name for s in list_schools(db_session)}
    visitor = create_user(db_session, username="visitor", school_ids=[], is_admin=False)
    create_api_key(
        db_session,
        name="k",
        key_hash="h",
        prefix="glow_x",
        expires_at=datetime.now(timezone.utc) + timedelta(days=1),
        created_by_user_id=visitor.id,
    )
    delete_school(db_session, list_schools(db_session)[0])

    seed_demo(db_session, demo_df)

    assert {s.name for s in list_schools(db_session)} == school_names
    assert [u.username for u in list_users(db_session)] == ["admin"]
    assert db_session.query(ApiKey).count() == 0


def test_seed_demo_neighbours_are_reproducible(db_session, demo_df):
    def snapshot():
        return {
            s.name: (
                sorted(n.name for n in s.geographical_neighbors),
                sorted(n.name for n in s.statistical_neighbors),
            )
            for s in list_schools(db_session)
        }

    seed_demo(db_session, demo_df)
    first = snapshot()
    seed_demo(db_session, demo_df)
    assert snapshot() == first


def test_seed_demo_creates_schools_from_data_ids(db_session, demo_df):
    seed_demo(db_session, demo_df)
    assert {s.odk_school_id for s in list_schools(db_session)} == set(
        demo_df["school"].dropna().unique()
    ) & set(DEMO_SCHOOLS)


def test_admin_gets_all_schools_after_seed(db_session, demo_df):
    seed_demo(db_session, demo_df)
    admin = get_user_by_username(db_session, "admin")
    assert admin.is_admin
    assert {s.id for s in admin.schools} == {s.id for s in list_schools(db_session)}


def test_demo_reset_cli_refuses_when_demo_mode_off(monkeypatch):
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    result = CliRunner().invoke(cli, ["demo", "reset"])
    assert result.exit_code == 1
    assert "GLOW_DEMO_MODE is off" in result.output


def test_seed_demo_failure_rolls_back_everything(db_session, demo_df):
    seed_demo(db_session, demo_df)
    schools = {s.name for s in list_schools(db_session)}

    with pytest.raises(ValueError):
        seed_demo(db_session, demo_df.drop(columns=["school"]))

    assert {s.name for s in list_schools(db_session)} == schools
    assert [u.username for u in list_users(db_session)] == ["admin"]


def test_seed_demo_skips_codes_outside_the_demo_plan(db_session):
    import pandas as pd

    seed_demo(db_session, pd.DataFrame({"school": ["IDBZ", "ZZZZ"]}))
    assert [s.odk_school_id for s in list_schools(db_session)] == ["IDBZ"]


def test_seed_demo_names_schools_from_demo_list(db_session):
    """Demo school names come from the seed plan, not the submission values;
    odk_school_id stays the data's own code."""
    import pandas as pd

    df = pd.DataFrame({"school": ["IDBZ", "BEULATON STUDIO SCHOOL", "ZZZZZ1"]})
    seed_demo(db_session, df)
    assert {(s.odk_school_id, s.name) for s in list_schools(db_session)} == {
        ("IDBZ", "Beahanberg High School"),
        # the current seed dump still carries uppercased names
        ("BEULATON STUDIO SCHOOL", "Beulaton Studio School"),
    }
