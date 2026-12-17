import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from check_digit_xform import xform_check_digit  # noqa: E402


def test_shape():
    nodes, binds, constraint = xform_check_digit("/data/uid", 9)
    assert nodes == [f"<uid_p{i}/>" for i in range(1, 10)]
    assert len(binds) == 9
    for i, b in enumerate(binds, 1):
        assert f'nodeset="/data/uid_p{i}"' in b and "calculate=" in b
    assert "regex(., '^[0-9A-Za-z]{6,9}$')" in constraint
    assert "/data/uid_p9" in constraint


def test_other_ref_and_len():
    nodes, _, constraint = xform_check_digit("/data/school", 6)
    assert nodes[-1] == "<school_p6/>" and len(nodes) == 6
    assert "{6,6}" in constraint
