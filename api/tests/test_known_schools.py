import pandas as pd

from glow_api.database import create_demo_school
from glow_api.known_schools import load_known_school_ids, split_unknown_schools


def test_split_unknown_schools():
    df = pd.DataFrame({"school": ["AAAAA1"] * 2 + ["BBBBB2"] * 3 + [None]})

    kept, unknown = split_unknown_schools(df, {"AAAAA1"})

    assert len(kept) == 2
    assert unknown == {"BBBBB2": 3, "": 1}


def test_load_known_school_ids(db_session):
    create_demo_school(db_session, name="A", odk_school_id="AAAAA1", commit=True)

    assert load_known_school_ids() == {"AAAAA1"}
