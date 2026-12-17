"""normalize_submissions namespaces student ids by school."""

import pandas as pd

from glow_api.normalization import normalize_submissions

TS = "2026-10-01T10:00:00Z"


def _norm(rows: list[dict]) -> pd.DataFrame:
    return normalize_submissions(pd.DataFrame([{"createdAt": TS, **r} for r in rows]))


def test_uid_namespaced_by_school():
    out = _norm(
        [
            {"uid": "ab12cd", "school": "s1x2y3"},
            {"uid": "AB12CD", "school": "ZZZZZ1"},
        ]
    )

    assert out["uid"].tolist() == ["S1X2Y3:AB12CD", "ZZZZZ1:AB12CD"]
    assert out["school"].tolist() == ["S1X2Y3", "ZZZZZ1"]


def test_same_student_case_variants_collapse():
    out = _norm(
        [
            {"uid": "ab12cd", "school": "S1X2Y3"},
            {"uid": " AB12CD ", "school": " s1x2y3"},
        ]
    )

    assert out["uid"].nunique() == 1


def test_null_school_leaves_uid_null():
    out = _norm([{"uid": "AB12CD", "school": None}, {"uid": None, "school": "S1"}])

    assert out["uid"].isna().all()


def test_normalization_is_idempotent():
    once = _norm([{"uid": "ab12cd", "school": "s1x2y3"}])

    assert normalize_submissions(once)["uid"].tolist() == ["S1X2Y3:AB12CD"]
