import json
import random
from pathlib import Path

import pytest

from glow_api.check_digit import (
    ALPHABET,
    check_char,
    is_valid,
    prefix_for_index,
    random_code,
)

VECTORS = json.loads(
    (Path(__file__).parent.parent / "examples" / "check_digit_vectors.json").read_text()
)["vectors"]


def test_check_char_known_vectors():
    assert len(VECTORS) == 20
    for v in VECTORS:
        assert check_char(v["payload"]) == v["check"]


def test_is_valid_rejects_every_single_substitution():
    code = "AB3X9" + check_char("AB3X9")
    assert is_valid(code)
    for i in range(len(code)):
        for ch in ALPHABET:
            if ch != code[i]:
                assert not is_valid(code[:i] + ch + code[i + 1 :])


def test_is_valid_rejects_adjacent_transpositions():
    # MOD 37,36 does not catch every adjacent swap (e.g. VUUTJ3 -> VUTUJ3 is
    # also accepted by python-stdnum), so assert a high detection rate instead.
    rng = random.Random(7)
    swaps = missed = 0
    for _ in range(200):
        payload = "".join(rng.choice(ALPHABET) for _ in range(5))
        code = payload + check_char(payload)
        assert is_valid(code)
        for i in range(len(code) - 1):
            if code[i] != code[i + 1]:
                swapped = code[:i] + code[i + 1] + code[i] + code[i + 2 :]
                swaps += 1
                missed += is_valid(swapped)
    assert missed / swaps < 0.01


def test_is_valid_case_insensitive_and_rejects_junk():
    code = "AB3X9" + check_char("AB3X9")
    assert is_valid(code.lower())
    for bad in ("AB-CD", "", "A"):
        assert not is_valid(bad)


def test_prefix_for_index_sequence():
    assert prefix_for_index(0) == "0"
    assert prefix_for_index(35) == "Z"
    assert prefix_for_index(36) == "00"
    assert prefix_for_index(36 + 1295) == "ZZ"
    assert prefix_for_index(1332) == "000"
    assert len({prefix_for_index(i) for i in range(2000)}) == 2000


def test_random_code_shape():
    code = random_code(5)
    assert len(code) == 6
    assert set(code) <= set(ALPHABET)
    assert is_valid(code)


def test_dashboard_vectors_match():
    root = Path(__file__).parent.parent.parent
    dashboard = root / "dashboard" / "src" / "lib" / "checkDigitVectors.json"
    shared = root / "api" / "examples" / "check_digit_vectors.json"
    assert json.loads(dashboard.read_text()) == json.loads(shared.read_text())
