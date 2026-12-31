"""ISO 7064 MOD 37,36 (hybrid) check characters and the school prefix sequence.

The browser (dashboard) and ODK form copy this algorithm exactly; see
examples/check_digit_vectors.json for the shared test vectors.
"""

import random
import secrets

ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def _run(values: list[int]) -> tuple[int, int]:
    p = s = 36
    for v in values:
        s = (p + v) % 36 or 36
        p = (s * 2) % 37
    return p, s


def check_char(payload: str) -> str:
    p, _ = _run([ALPHABET.index(c) for c in payload])
    return ALPHABET[(37 - p) % 36]


def is_valid(code: str) -> bool:
    code = code.upper()
    if len(code) < 2 or any(c not in ALPHABET for c in code):
        return False
    return _run([ALPHABET.index(c) for c in code])[1] == 1


def random_code(n_random: int, rng: random.SystemRandom | None = None) -> str:
    choice = rng.choice if rng else secrets.choice
    payload = "".join(choice(ALPHABET) for _ in range(n_random))
    return payload + check_char(payload)


def prefix_for_index(i: int) -> str:
    """0 -> "0", 35 -> "Z", 36 -> "00", ... bijective base-36 over ALPHABET."""
    if i < 0:
        raise ValueError("index must be >= 0")
    out = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 36)
        out = ALPHABET[r] + out
    return out
