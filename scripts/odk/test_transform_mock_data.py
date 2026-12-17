import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from glow_api.check_digit import is_valid  # noqa: E402
from transform_mock_data import make_id_maps  # noqa: E402

SCHOOLS = [f"School {i}" for i in range(40)]
UIDS = {s: [f"u{j}" for j in range(50)] for s in SCHOOLS}


def test_transformed_ids_valid():
    schools, uids = make_id_maps(SCHOOLS, UIDS)
    assert len(set(schools.values())) == len(SCHOOLS)
    for s in SCHOOLS:
        assert len(schools[s]) == 6 and is_valid(schools[s])
        out = [uids[(s, u)] for u in UIDS[s]]
        assert all(is_valid(x) for x in out)
        assert len(set(out)) == len(out)
        assert len({x[: len(x) - 5] for x in out}) == 1  # one prefix per school
    assert len({x[: len(x) - 5] for x in (uids[(s, "u0")] for s in SCHOOLS)}) == 40


def test_deterministic():
    assert make_id_maps(SCHOOLS, UIDS) == make_id_maps(SCHOOLS, UIDS)
