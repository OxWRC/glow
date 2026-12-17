import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from glow_api.demo_schools import DEMO_SCHOOLS  # noqa: E402
from transform_mock_data import make_id_maps  # noqa: E402

PLANS = Path(__file__).parents[2] / "data" / "mock_seed" / "school_plans.csv"


def test_demo_school_names_match_seed_plan():
    """The API's demo names must match the IDs transform_mock_data gives the
    seed plan's schools (same order, so the same IDs)."""
    names = [r["school"] for r in csv.DictReader(PLANS.open())]
    ids, _ = make_id_maps(names, {})
    assert DEMO_SCHOOLS == {ids[n]: n for n in names}
