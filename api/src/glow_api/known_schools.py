"""Submissions are kept only for schools an admin created (or demo seeding
did). Anything else is dropped, and tallied for the admin report."""

import pandas as pd

from glow_api.database import SessionLocal, School


def load_known_school_ids() -> set[str]:
    """For callers outside any request: own session, like audit.record_system."""
    with SessionLocal() as db:
        return {row[0] for row in db.query(School.odk_school_id)}


def split_unknown_schools(
    df: pd.DataFrame, known: set[str]
) -> tuple[pd.DataFrame, dict[str, int]]:
    """Rows at known schools, and {purported school id: row count} for the
    rest. Null schools count under ""."""
    if "school" not in df.columns:  # nothing loaded yet
        return df, {}
    is_known = df["school"].isin(known)
    unknown = df.loc[~is_known, "school"].fillna("").value_counts()
    return df[is_known], {school: int(n) for school, n in unknown.items()}
