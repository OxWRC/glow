"""Generate XForm nodes, binds and a constraint enforcing ISO 7064 MOD 37,36.

XPath 1.0 has no loops, so each character gets a hidden calculate node
<ref>_p<i> holding the running product p after character i (p0 = 36).
Step: s = (p + v) mod 36, 0 -> 36; p' = (s * 2) mod 37. Written as
((p + v - 1) mod 36 + 1) * 2 mod 37. Positions past the end keep the previous p.
The code is valid iff the last s == 1, i.e. the final p == 2 (2s = 2 mod 37 only for s = 1).

Usage: python check_digit_xform.py /data/uid 9 [min_len]
"""

import sys

ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
LOWER = ALPHABET[10:].lower()
UPPER = ALPHABET[10:]
MIN_LEN = 6


def xform_check_digit(
    ref: str, max_len: int, min_len: int = MIN_LEN
) -> tuple[list[str], list[str], str]:
    name = ref.rsplit("/", 1)[-1]
    folded = f"translate({ref}, '{LOWER}', '{UPPER}')"
    nodes, binds = [], []
    for i in range(1, max_len + 1):
        prev = "36" if i == 1 else f"{ref}_p{i - 1}"
        v = f"string-length(substring-before('{ALPHABET}', substring({folded}, {i}, 1)))"
        step = f"(({prev} + {v} - 1) mod 36 + 1) * 2 mod 37"
        calc = f"if(string-length({ref}) >= {i}, {step}, {prev})"  # >= not <=: no XML escaping needed
        nodes.append(f"<{name}_p{i}/>")
        binds.append(f'<bind nodeset="{ref}_p{i}" type="string" calculate="{calc}"/>')
    constraint = (
        f"regex(., '^[0-9A-Za-z]{{{min_len},{max_len}}}$') and {ref}_p{max_len} = 2"
    )
    return nodes, binds, constraint


if __name__ == "__main__":
    ref, n = sys.argv[1], int(sys.argv[2])
    nodes, binds, constraint = xform_check_digit(ref, n, *map(int, sys.argv[3:4]))
    print("\n".join(nodes), "\n".join(binds), f'constraint="{constraint}"', sep="\n\n")
