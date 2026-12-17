# Pseudonymous Data Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the WRC user role with admin-issued API keys that can call one endpoint, `GET /export`. The endpoint returns the whole dataset after coarsening-hierarchy suppression, with salted-hash IDs. The deploy tool refuses updates that change the suppression rules on non-demo deployments.

**Architecture:** The pure suppression engine (`suppression.py`, a port of glow-suppressor) and the export builder plus cache (`export.py`) are kept separate from the HTTP route. Key management is admin-only: JWT through `/admin/api-keys` and the `glow-api api-keys` CLI, sharing `api_keys.issue_api_key`. The deploy guard is a GitHub blob-SHA comparison of the rules file, called from `core.update` before its dry-run return, so the CLI and the GUI's plan step both hit it.

**Tech Stack:** Python 3.12 / FastAPI / SQLAlchemy / Alembic / pandas / PyYAML (API); React + TS + Storybook + MSW (dashboard); httpx (deploy tool).

**Spec:** `docs/superpowers/specs/2026-10-07-pseudonymous-data-export-design.md`

## Global Constraints

- TDD: write the test, watch it fail, implement, watch it pass (AGENTS.md).
- API code Ruff formatted (`uv run ruff format` + `uv run ruff check` in `api/`). Remove unused imports in touched files. Delete functions orphaned by your change.
- Commit locally after each task. **Never push.** End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Rules file path is exactly `api/src/glow_api/suppression.yaml` (repo-relative). The deploy guard compares this path.
- Key header is `X-API-Key`. Key prefix is `glow_`. Expiry is 1–365 days, defaulting to `settings.API_KEY_EXPIRE_DAYS`.
- `/export` accepts **only** an API key. `/admin/api-keys*` accepts **only** an admin JWT. An API key must never create, list or revoke keys.
- Pseudonyms: `sha256(salt + f"{column}:{value}")` hex, first 16 chars. Salt is `secrets.token_bytes(32)`, generated per cache build and never logged or stored.
- Versions (beta, breaking → minor): API `api/pyproject.toml` 0.2.0 → 0.3.0; dashboard `dashboard/package.json` 0.2.1 → 0.3.0; deploy tool `deploy/aws/pyproject.toml` 0.0.3 → 0.0.4.
- Dashboard: all strings through i18n, accessible selectors only in tests, native `<dialog>`, every story has a distinct interaction test, MSW handlers built from API contract examples.
- API tests: `cd api && uv run pytest`. Dashboard: `cd dashboard && npm run test && npx tsc && npm run build`. Deploy: `cd deploy/aws && uv run pytest`.

## Review Focus

1. **A demographic column that the rules file doesn't list.** It must block the export (500), never ship raw. Pinned in Task 5 (`test_export_blocks_unlisted_demographic`).
2. **School or class coarsened to `*`.** The hashed `school_id`/`class_id` must collapse too, or the hash re-reveals the grouping that suppression hid. Pinned in Task 5 (`test_export_ids_follow_coarsened_school`).
3. **The same student in several periods** counts once towards a group's size. Pinned in Task 1 (`test_counts_students_not_rows`).
4. **Missing or NaN values in dimension columns** are stringified to `"NA"` and grouped, not dropped. Pinned in Task 1 (`test_na_values_form_their_own_group`).
5. **The deploy guard when the running commit is unknown or GitHub is unreachable** fails closed and refuses on non-demo deployments. Pinned in Task 7 (`test_update_refuses_when_running_commit_unknown`, `test_rules_changed_fails_closed_on_error`).

---

### Task 1: Suppression engine

**Files:**
- Create: `api/src/glow_api/suppression.py`
- Create: `api/src/glow_api/suppression.yaml`
- Modify: `api/pyproject.toml` (add `"pyyaml>=6.0"` to dependencies; `glow_api = ["static/*", "suppression.yaml"]` in package-data)
- Test: `api/tests/test_suppression.py`

**Interfaces:**
- Produces:
  - `SuppressionConfigError(ValueError)` with `.errors: list[str]`
  - `Rule` (frozen dataclass: `output: str`, `literal: str | None`, `pattern: re.Pattern | None`, `matches(value: str) -> bool`)
  - `Rules` (frozen dataclass: `dimensions: list[str]`, `hierarchies: dict[str, list[list[Rule]]]`, `escalation: list[str]`, `min_n: int`, `sha256: str`). `min_n` lives in the rules file, so the threshold is covered by `sha256` and by the deploy guard; it is not an env setting.
  - `RULES_PATH: Path`
  - `parse_rules(text: str) -> Rules`
  - `load_rules(path: Path = RULES_PATH) -> Rules`
  - `label(value) -> str` (NaN/None → `"NA"`, else `str(value)`)
  - `coarsen_value(value: str, levels: list[list[Rule]], n: int) -> str`
  - `suppress(df: pd.DataFrame, rules: Rules, min_n: int, id_column: str = "uid") -> tuple[pd.DataFrame | None, dict[str, int]]`

- [ ] **Step 1: Add PyYAML**

In `api/pyproject.toml`, add `"pyyaml>=6.0",` to `dependencies`, and change package-data to `glow_api = ["static/*", "suppression.yaml"]`. Run `cd api && uv sync --extra test --extra dev`.

- [ ] **Step 2: Write the failing tests**

`api/tests/test_suppression.py`:

```python
"""Tests for the coarsening-hierarchy suppression engine."""

import pandas as pd
import pytest

from glow_api.suppression import (
    SuppressionConfigError,
    coarsen_value,
    load_rules,
    parse_rules,
    suppress,
)

ETHNICITY_RULES = """
min_n: 2
dimensions: [school, ethnicity]
hierarchies:
  ethnicity:
    - map:
        - {input: "White British", output: White}
        - {input_regex: "White.*", output: White}
        - {input: "Indian", output: Asian}
    - map:
        - {input_regex: ".*", output: "*"}
escalation: [ethnicity, ethnicity]
"""


def _rules(text=ETHNICITY_RULES):
    return parse_rules(text)


def test_literal_match_is_case_insensitive():
    levels = _rules().hierarchies["ethnicity"]
    assert coarsen_value("white british", levels, 1) == "White"


def test_regex_match_is_whole_value():
    rules = parse_rules(
        """
min_n: 1
dimensions: [x]
hierarchies:
  x:
    - map:
        - {input_regex: "White", output: W}
escalation: [x]
"""
    )
    levels = rules.hierarchies["x"]
    assert coarsen_value("WHITE", levels, 1) == "W"
    assert coarsen_value("White Irish", levels, 1) == "White Irish"


def test_unmatched_value_passes_through():
    levels = _rules().hierarchies["ethnicity"]
    assert coarsen_value("Martian", levels, 1) == "Martian"


def test_levels_chain_off_previous_output():
    levels = _rules().hierarchies["ethnicity"]
    assert coarsen_value("White Irish", levels, 0) == "White Irish"
    assert coarsen_value("White Irish", levels, 1) == "White"
    assert coarsen_value("White Irish", levels, 2) == "*"


@pytest.mark.parametrize(
    "text,fragment",
    [
        ("dimensions: []\nescalation: []", "dimensions must be a non-empty list"),
        ("dimensions: [a]\nescalation: [b]", '"b" is not listed in dimensions'),
        ("dimensions: [a]\nescalation: [a]", "only defines 0 level(s)"),
        (
            "dimensions: [a]\nhierarchies:\n  a:\n    - map:\n        - {input_regex: '(', output: x}\nescalation: []",
            "does not compile",
        ),
        (
            "dimensions: [a]\nhierarchies:\n  a:\n    - map:\n        - {input: x, input_regex: y, output: z}\nescalation: []",
            "exactly one of input or input_regex",
        ),
        ("- just a list", "must be a mapping"),
        ("min_n: 0\ndimensions: [a]\nescalation: []", "min_n must be a positive integer"),
        ("dimensions: [a]\nescalation: []", "min_n must be a positive integer"),
    ],
)
def test_invalid_config_raises_with_message(text, fragment):
    with pytest.raises(SuppressionConfigError) as exc:
        parse_rules(text)
    assert any(fragment in e for e in exc.value.errors)


def test_sha256_is_of_raw_text():
    import hashlib

    assert _rules().sha256 == hashlib.sha256(ETHNICITY_RULES.encode()).hexdigest()


def _frame(rows):
    return pd.DataFrame(rows, columns=["uid", "school", "ethnicity"])


def test_passes_at_level_zero_when_groups_big_enough():
    df = _frame([(f"S{i}", "A", "Indian") for i in range(3)])
    out, coarsening = suppress(df, _rules(), min_n=3)
    assert coarsening == {"school": 0, "ethnicity": 0}
    assert list(out["ethnicity"]) == ["Indian"] * 3


def test_escalates_until_groups_clear_threshold():
    df = _frame(
        [("S1", "A", "White British"), ("S2", "A", "White Irish"), ("S3", "A", "Indian")]
    )
    out, coarsening = suppress(df, _rules(), min_n=3)
    assert coarsening == {"school": 0, "ethnicity": 2}
    assert set(out["ethnicity"]) == {"*"}


def test_returns_none_when_escalation_exhausted():
    df = _frame([("S1", "A", "Indian"), ("S2", "B", "Indian")])
    out, coarsening = suppress(df, _rules(), min_n=2)
    assert out is None
    assert coarsening == {"school": 0, "ethnicity": 2}


def test_counts_students_not_rows():
    # One student over three periods is still a group of one.
    df = _frame([("S1", "A", "Indian")] * 3)
    out, _ = suppress(df, _rules(), min_n=2)
    assert out is None


def test_na_values_form_their_own_group():
    df = _frame([("S1", "A", None), ("S2", "A", None), ("S3", "A", "Indian")])
    df2 = _frame([("S1", "A", None), ("S2", "A", None)])
    _, coarsening = suppress(df, _rules(), min_n=2)
    assert coarsening["ethnicity"] == 2  # "Indian" alone forced escalation
    out, coarsening = suppress(df2, _rules(), min_n=2)
    assert coarsening["ethnicity"] == 0
    assert list(out["ethnicity"]) == ["NA", "NA"]


def test_dimensions_absent_from_frame_are_ignored():
    df = pd.DataFrame({"uid": ["S1", "S2"], "school": ["A", "A"]})
    out, coarsening = suppress(df, _rules(), min_n=2)
    assert coarsening == {"school": 0}
    assert out is not None


def test_empty_frame_passes():
    out, _ = suppress(_frame([]), _rules(), min_n=5)
    assert out is not None and out.empty


def test_shipped_rules_file_loads():
    rules = load_rules()
    assert rules.min_n == 5
    assert "school" in rules.dimensions
    assert "class" in rules.dimensions
```

- [ ] **Step 3: Run to verify failure**

Run: `cd api && uv run pytest tests/test_suppression.py -q`
Expected: collection error, `ModuleNotFoundError: No module named 'glow_api.suppression'`.

- [ ] **Step 4: Implement `suppression.py`**

```python
"""Coarsening-hierarchy suppression for the pseudonymous data export.

Python port of glow-suppressor's engine (config parsing and label chains),
plus the escalation loop that engine left out. Config format:
docs/superpowers/specs/2026-09-07-coarsening-hierarchy-suppression-design.md.

Matching is case-insensitive and whole-value (re.fullmatch), for both
`input` and `input_regex`.
"""

import hashlib
import math
import re
from dataclasses import dataclass
from pathlib import Path

import pandas as pd
import yaml

RULES_PATH = Path(__file__).parent / "suppression.yaml"


class SuppressionConfigError(ValueError):
    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors))
        self.errors = errors


@dataclass(frozen=True)
class Rule:
    output: str
    literal: str | None = None
    pattern: re.Pattern | None = None

    def matches(self, value: str) -> bool:
        if self.literal is not None:
            return self.literal.lower() == value.lower()
        return self.pattern.fullmatch(value) is not None


@dataclass(frozen=True)
class Rules:
    dimensions: list[str]
    hierarchies: dict[str, list[list[Rule]]]
    escalation: list[str]
    min_n: int
    sha256: str


def _parse_level(dim: str, index: int, level, errors: list[str]) -> list[Rule]:
    rules_raw = level.get("map") if isinstance(level, dict) else None
    if not isinstance(rules_raw, list):
        errors.append(f"hierarchies.{dim}[{index}].map must be a list")
        return []
    rules = []
    for rule_index, raw in enumerate(rules_raw):
        where = f"hierarchies.{dim}[{index}].map[{rule_index}]"
        if not isinstance(raw, dict):
            errors.append(f"{where} must be a mapping")
            continue
        has_input = isinstance(raw.get("input"), str)
        has_regex = isinstance(raw.get("input_regex"), str)
        if has_input == has_regex:
            errors.append(f"{where} must have exactly one of input or input_regex")
            continue
        if not isinstance(raw.get("output"), str):
            errors.append(f"{where} must have a string output")
            continue
        if has_input:
            rules.append(Rule(output=raw["output"], literal=raw["input"]))
            continue
        try:
            pattern = re.compile(raw["input_regex"], re.IGNORECASE)
        except re.error as exc:
            errors.append(f"{where} input_regex does not compile: {exc}")
            continue
        rules.append(Rule(output=raw["output"], pattern=pattern))
    return rules


def parse_rules(text: str) -> Rules:
    try:
        raw = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        raise SuppressionConfigError([f"invalid YAML: {exc}"]) from exc
    if not isinstance(raw, dict):
        raise SuppressionConfigError(
            ["config must be a mapping with dimensions, hierarchies, escalation"]
        )
    errors: list[str] = []

    min_n = raw.get("min_n")
    if not (isinstance(min_n, int) and not isinstance(min_n, bool) and min_n >= 1):
        errors.append("min_n must be a positive integer")

    dimensions = raw.get("dimensions")
    if not (
        isinstance(dimensions, list)
        and dimensions
        and all(isinstance(d, str) for d in dimensions)
    ):
        errors.append("dimensions must be a non-empty list of strings")
        dimensions = []

    hierarchies: dict[str, list[list[Rule]]] = {}
    raw_hierarchies = raw.get("hierarchies") or {}
    if not isinstance(raw_hierarchies, dict):
        errors.append("hierarchies must be a mapping of dimension name to level list")
        raw_hierarchies = {}
    for dim, levels in raw_hierarchies.items():
        if not isinstance(levels, list):
            errors.append(f"hierarchies.{dim} must be a list of levels")
            continue
        hierarchies[dim] = [
            _parse_level(dim, i, level, errors) for i, level in enumerate(levels)
        ]

    escalation = raw.get("escalation")
    if not (
        isinstance(escalation, list) and all(isinstance(e, str) for e in escalation)
    ):
        errors.append("escalation must be a list of strings")
        escalation = []
    for name in escalation:
        if name not in dimensions:
            errors.append(f'escalation entry "{name}" is not listed in dimensions')
    for name in dict.fromkeys(escalation):
        count, available = escalation.count(name), len(hierarchies.get(name, []))
        if count > available:
            errors.append(
                f'escalation uses "{name}" {count} times but hierarchies.{name} '
                f"only defines {available} level(s)"
            )

    if errors:
        raise SuppressionConfigError(errors)
    return Rules(
        dimensions=dimensions,
        hierarchies=hierarchies,
        escalation=escalation,
        min_n=min_n,
        sha256=hashlib.sha256(text.encode()).hexdigest(),
    )


def load_rules(path: Path = RULES_PATH) -> Rules:
    return parse_rules(path.read_text())


def label(value) -> str:
    """Stringify a raw cell for matching; missing values become "NA"."""
    return "NA" if pd.isna(value) else str(value)


def coarsen_value(value: str, levels: list[list[Rule]], n: int) -> str:
    """Walk levels 1..n; first matching rule per level wins, else passthrough."""
    for level in levels[:n]:
        value = next((rule.output for rule in level if rule.matches(value)), value)
    return value


def _coarsen(series: pd.Series, levels: list[list[Rule]], n: int) -> pd.Series:
    mapping = {value: coarsen_value(value, levels, n) for value in series.unique()}
    return series.map(mapping)


def _smallest_group(current: dict[str, pd.Series], ids: pd.Series) -> float:
    """Distinct students in the smallest non-empty combination of dimensions."""
    if ids.empty:
        return math.inf
    if not current:
        return ids.nunique()
    frame = pd.DataFrame({**current, "_id": ids})
    return frame.groupby(list(current), dropna=False)["_id"].nunique().min()


def suppress(
    df: pd.DataFrame, rules: Rules, min_n: int, id_column: str = "uid"
) -> tuple[pd.DataFrame | None, dict[str, int]]:
    """Coarsen dimensions along `escalation` until every non-empty combination
    covers at least min_n distinct students.

    Returns (frame with dimension columns replaced by their coarsened labels,
    level per dimension), or (None, levels) when escalation runs out first,
    meaning the whole release is suppressed. Dimensions absent from df are
    ignored; escalation steps for them are consumed without effect.
    """
    dims = [d for d in rules.dimensions if d in df.columns]
    raw = {d: df[d].map(label) for d in dims}
    levels = {d: 0 for d in dims}
    pending = iter(rules.escalation)
    while True:
        current = {
            d: _coarsen(raw[d], rules.hierarchies.get(d, []), levels[d]) for d in dims
        }
        if _smallest_group(current, df[id_column]) >= min_n:
            out = df.copy()
            for d in dims:
                out[d] = current[d]
            return out, levels
        step = next(pending, None)
        if step is None:
            return None, levels
        if step in levels:
            levels[step] += 1
```

Note: `test_empty_frame_passes` builds `_frame([])`, so `df["uid"]` exists but is empty, which hits the `math.inf` branch.

- [ ] **Step 5: Write the draft `suppression.yaml`**

```yaml
# DRAFT, pending client sign-off.
#
# Any change to this file is a BREAKING change. The deploy tool refuses
# updates that modify it on non-demo deployments, so the same dataset can
# never be released under two different coarsenings. A live deployment that
# needs new rules must be re-provisioned.
#
# Format: docs/superpowers/specs/2026-09-07-coarsening-hierarchy-suppression-design.md
# Columns listed here that are absent from the data are ignored.

# Smallest number of distinct students any released combination may cover.
min_n: 5

dimensions:
  - school
  - class
  - yearGroup
  - d_sex
  - sex
  - d_ethnicity
  - ethnicity
  - d_age
  - d_city
  - d_country

hierarchies:
  school:
    - map: [{input_regex: ".*", output: "*"}]
  class:
    - map: [{input_regex: ".*", output: "*"}]
  yearGroup:
    - map:
        - {input_regex: "(7|8|9)(\\.0)?", output: "KS3"}
        - {input_regex: "(10|11)(\\.0)?", output: "KS4"}
        - {input_regex: ".*", output: "Other"}
    - map: [{input_regex: ".*", output: "*"}]
  d_sex:
    - map: [{input_regex: ".*", output: "*"}]
  sex:
    - map: [{input_regex: ".*", output: "*"}]
  d_ethnicity:
    - map:
        - {input_regex: "White.*", output: "White"}
        - {input_regex: "(Asian.*|Indian|Pakistani|Bangladeshi|Chinese)", output: "Asian"}
        - {input_regex: "Black.*", output: "Black"}
        - {input_regex: "Mixed.*", output: "Mixed"}
        - {input: "NA", output: "NA"}
        - {input_regex: ".*", output: "Other"}
    - map: [{input_regex: ".*", output: "*"}]
  ethnicity:
    - map: [{input_regex: ".*", output: "*"}]
  d_age:
    - map:
        - {input_regex: "1[01](\\..*)?", output: "10-11"}
        - {input_regex: "1[23](\\..*)?", output: "12-13"}
        - {input_regex: "1[45](\\..*)?", output: "14-15"}
        - {input_regex: "(1[6-9]|[2-9]\\d)(\\..*)?", output: "16+"}
        - {input: "NA", output: "NA"}
        - {input_regex: ".*", output: "Other"}
    - map: [{input_regex: ".*", output: "*"}]
  d_city:
    - map: [{input_regex: ".*", output: "*"}]
  d_country:
    - map: [{input_regex: ".*", output: "*"}]

# Least analytically valuable first.
escalation:
  - sex
  - ethnicity
  - class
  - d_city
  - d_country
  - d_age
  - d_age
  - d_ethnicity
  - yearGroup
  - d_sex
  - d_ethnicity
  - yearGroup
  - school
```

- [ ] **Step 6: Run to verify pass**

Run: `cd api && uv run pytest tests/test_suppression.py -q`
Expected: all pass.

- [ ] **Step 7: Format and commit**

```bash
cd api && uv run ruff format src tests && uv run ruff check src tests
git add api/pyproject.toml api/uv.lock api/src/glow_api/suppression.py api/src/glow_api/suppression.yaml api/tests/test_suppression.py
git commit -m "feat(api): coarsening-hierarchy suppression engine and draft rules"
```

---

### Task 2: Remove the WRC role

**Files:**
- Delete: `api/src/glow_api/routers/wrc.py`
- Modify: `api/src/glow_api/main.py` (drop `wrc` import and `include_router`)
- Modify: `api/src/glow_api/metadata_models.py` (drop `User.is_wrc`)
- Modify: `api/src/glow_api/database.py` (drop `is_wrc` params and logic from `upsert_user_by_sub`, `create_user`, `update_user`)
- Modify: `api/src/glow_api/models.py` (drop `is_wrc` from `UserRead`, `MeAuthenticated`; drop the "WRC" wording in comments)
- Modify: `api/src/glow_api/auth.py` (drop `is_wrc` from `_user_model_to_read`; delete `require_api_key_user` and its now-unused imports; keep `get_current_user` (used by `/me` and test fixtures))
- Modify: `api/src/glow_api/routers/admin.py`, `routers/me.py` (drop `is_wrc=`)
- Modify: `api/src/glow_api/routers/demo.py` (`role: Literal["admin", "school"]`, delete the `wrc` branch)
- Modify: `api/src/glow_api/cli.py` (drop `--wrc` and `--wrc/--no-wrc` options, their params, and the `[WRC]` output)
- Modify: `api/src/glow_api/settings.py` (`API_KEY_EXPIRE_DAYS` comment: "default lifetime for a newly-created export API key")
- Create: `api/alembic/versions/<rev>_drop_users_is_wrc.py`
- Modify: `api/pyproject.toml` (version `0.3.0`)
- Modify tests: `api/tests/conftest.py` (delete `wrc_user`, `wrc_client`); `test_api.py` (delete the `/wrc` router and WRC API-key sections and `is_wrc` asserts); `test_cli.py`, `test_cli_bootstrap.py`, `test_database.py`, `test_demo_login.py`, `test_demo_seed.py` (delete WRC-specific tests and `is_wrc` args)
- Modify: `api/examples/contracts/*.json` (remove any `is_wrc` keys; `grep -rl is_wrc api/examples`)
- Test: `api/tests/test_wrc_removed.py`

**Interfaces:**
- Produces: `UserRead` without `is_wrc`; `create_user(db, username, is_active=True, is_admin=False, school_ids=None, commit=True)`; `upsert_user_by_sub(db, cognito_sub, username=None, is_admin=False, school_ids=None)`; `update_user(db, user, is_active=None, is_admin=None, school_ids=None)`.

- [ ] **Step 1: Write the failing tests**

`api/tests/test_wrc_removed.py`:

```python
"""The WRC user role no longer exists: no routes, no flag, no demo role."""

from glow_api.metadata_models import User
from glow_api.models import MeAuthenticated, UserRead


def test_wrc_routes_are_gone(client):
    assert client.get("/wrc/ping").status_code == 404
    assert client.get("/wrc/keys").status_code == 404


def test_user_models_have_no_wrc_flag():
    assert not hasattr(User, "is_wrc")
    assert "is_wrc" not in UserRead.model_fields
    assert "is_wrc" not in MeAuthenticated.model_fields


def test_demo_login_rejects_wrc_role(client):
    response = client.post("/demo/login", json={"role": "wrc"})
    assert response.status_code == 422
```

- [ ] **Step 2: Run to verify failure**

Run: `cd api && uv run pytest tests/test_wrc_removed.py -q`
Expected: 3 failures (`/wrc/ping` is 200, `is_wrc` exists, wrc login is 200).

- [ ] **Step 3: Remove the role**

Make every source edit listed under **Files**. Then `grep -rni wrc api/src api/tests api/examples` must return nothing except `test_wrc_removed.py`.

- [ ] **Step 4: Write the migration**

Run `cd api && uv run alembic revision -m "drop users is_wrc"`, then fill it in (`down_revision = "0cc26ad57204"`):

```python
def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("is_wrc")


def downgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(
            sa.Column("is_wrc", sa.Boolean(), nullable=False, server_default=sa.false())
        )
```

Check it against a scratch SQLite DB: `cd api && GLOW_METADATA_DATABASE_URL=sqlite:////tmp/claude-mig.db uv run alembic upgrade head && uv run alembic downgrade -1 && uv run alembic upgrade head`. (Find the right env var name in `settings.py` if it differs. Delete the scratch DB afterwards.)

- [ ] **Step 5: Bump version**

`api/pyproject.toml`: `version = "0.3.0"`.

- [ ] **Step 6: Run the full API suite**

Run: `cd api && uv run pytest -q`
Expected: all pass.

- [ ] **Step 7: Format and commit**

```bash
cd api && uv run ruff format src tests && uv run ruff check src tests
git add -A api
git commit -m "feat(api)!: remove the WRC user role

WRC access moves to admin-issued export API keys (next commits).
Breaking: is_wrc dropped from users and user payloads; /wrc/* removed."
```

---

### Task 3: Admin-issued API keys (schema, admin routes, audit, contract examples)

**Files:**
- Modify: `api/src/glow_api/metadata_models.py` (`ApiKey`)
- Create: `api/alembic/versions/<rev>_api_keys_admin_issued.py`
- Modify: `api/src/glow_api/database.py` (API key CRUD)
- Modify: `api/src/glow_api/api_keys.py` (add `issue_api_key`, `key_status`, `api_key_read`)
- Modify: `api/src/glow_api/models.py` (`ApiKeyCreate`, `ApiKeyRead`)
- Modify: `api/src/glow_api/routers/admin.py` (three routes)
- Modify: `api/src/glow_api/audit.py` (`AUDIT_ROUTES`)
- Create: `api/examples/contracts/admin.api-keys.list.json`, `api/examples/contracts/admin.api-keys.created.json`
- Modify: `api/tests/test_contract_examples.py` (`MODEL_MAP`)
- Test: `api/tests/test_api_keys.py`

**Interfaces:**
- Consumes: `_require_admin` from `routers/admin.py`; `request_context.record_event`.
- Produces:
  - `ApiKey` columns: `id, name, prefix, key_hash, created_at, expires_at, revoked_at, last_used_at, created_by_user_id (nullable FK users.id ON DELETE SET NULL), use_count (int, default 0)`, plus relationship `created_by -> User`.
  - `database.create_api_key(db, *, name, key_hash, prefix, expires_at, created_by_user_id: int | None) -> ApiKey`
  - `database.list_api_keys(db) -> list[ApiKey]` (newest first)
  - `database.get_api_key_by_id`, `database.get_api_key_by_hash` (unchanged)
  - `database.revoke_api_key(db, api_key) -> ApiKey`
  - `database.record_api_key_use(db, api_key) -> None` (sets `last_used_at`, `use_count += 1`)
  - `api_keys.issue_api_key(db, name: str, expires_in_days: int | None, created_by_user_id: int | None) -> tuple[ApiKey, str]` (the raw key)
  - `api_keys.key_status(api_key, now: datetime) -> Literal["active", "expired", "revoked"]`
  - `api_keys.api_key_read(api_key) -> ApiKeyRead`
  - `ApiKeyRead`: `id, name, prefix, created_by: str | None, created_at, expires_at, revoked_at, last_used_at, use_count`
  - Routes: `GET/POST /admin/api-keys`, `DELETE /admin/api-keys/{key_id}`

- [ ] **Step 1: Write the failing tests**

`api/tests/test_api_keys.py`:

```python
"""Admin-issued pseudonymous-export API keys: management is admin-JWT only."""

from datetime import datetime, timedelta, timezone

from glow_api.api_keys import issue_api_key, key_status
from glow_api.audit import AUDIT_ROUTES
from glow_api.database import get_api_key_by_id


def test_admin_creates_key_and_sees_it_once(admin_client, admin_user):
    response = admin_client.post("/admin/api-keys", json={"name": "WRC 2026"})
    assert response.status_code == 201
    body = response.json()
    assert body["key"].startswith("glow_")
    assert body["name"] == "WRC 2026"

    [listed] = admin_client.get("/admin/api-keys").json()
    assert "key" not in listed
    assert listed["prefix"] == body["key"][:12]
    assert listed["created_by"] == admin_user.username
    assert listed["use_count"] == 0
    assert listed["last_used_at"] is None


def test_create_rejects_out_of_range_expiry_and_blank_name(admin_client):
    assert (
        admin_client.post(
            "/admin/api-keys", json={"name": "x", "expires_in_days": 366}
        ).status_code
        == 422
    )
    assert admin_client.post("/admin/api-keys", json={"name": ""}).status_code == 422


def test_admin_revokes_key(admin_client, db_session):
    created = admin_client.post("/admin/api-keys", json={"name": "k"}).json()
    assert admin_client.delete(f"/admin/api-keys/{created['id']}").status_code == 204
    record = get_api_key_by_id(db_session, created["id"])
    assert record.revoked_at is not None
    first_revoked_at = record.revoked_at
    # Revoking again keeps the original revocation time.
    assert admin_client.delete(f"/admin/api-keys/{created['id']}").status_code == 204
    db_session.refresh(record)
    assert record.revoked_at == first_revoked_at


def test_revoke_unknown_key_404s(admin_client):
    assert admin_client.delete("/admin/api-keys/9999").status_code == 404


def test_non_admin_cannot_manage_keys(client):
    assert client.get("/admin/api-keys").status_code == 403
    assert client.post("/admin/api-keys", json={"name": "x"}).status_code == 403
    assert client.delete("/admin/api-keys/1").status_code == 403


def test_api_key_cannot_manage_keys(auth_client, db_session):
    _, raw = issue_api_key(db_session, "k", None, None)
    headers = {"X-API-Key": raw}
    assert auth_client.get("/admin/api-keys", headers=headers).status_code == 401
    assert (
        auth_client.post(
            "/admin/api-keys", json={"name": "x"}, headers=headers
        ).status_code
        == 401
    )
    assert auth_client.delete("/admin/api-keys/1", headers=headers).status_code == 401


def test_key_status(db_session):
    record, _ = issue_api_key(db_session, "k", 1, None)
    now = datetime.now(timezone.utc)
    assert key_status(record, now) == "active"
    assert key_status(record, now + timedelta(days=2)) == "expired"
    record.revoked_at = now
    assert key_status(record, now) == "revoked"


def test_key_management_routes_are_audit_tier():
    assert ("POST", "/admin/api-keys") in AUDIT_ROUTES
    assert ("DELETE", "/admin/api-keys/{key_id}") in AUDIT_ROUTES
```

- [ ] **Step 2: Run to verify failure**

Run: `cd api && uv run pytest tests/test_api_keys.py -q`
Expected: failures (routes 404/405, `issue_api_key` import error).

- [ ] **Step 3: Model and migration**

`metadata_models.py`, which replaces the `ApiKey` class:

```python
class ApiKey(Base):
    """Admin-issued key for the pseudonymous data export (GET /export)."""

    __tablename__ = "api_keys"

    id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False)
    prefix = Column(String, nullable=False)
    key_hash = Column(String, nullable=False, unique=True, index=True)
    created_at = Column(
        UTCDateTime, nullable=False, default=lambda: datetime.now(timezone.utc)
    )
    expires_at = Column(UTCDateTime, nullable=False)
    revoked_at = Column(UTCDateTime, nullable=True)
    last_used_at = Column(UTCDateTime, nullable=True)
    use_count = Column(Integer, nullable=False, default=0, server_default="0")
    # Null for CLI-issued keys, or once the issuing admin is deleted.
    created_by_user_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    created_by = relationship("User")
```

Migration (`uv run alembic revision -m "api keys admin issued"`, `down_revision` = Task 2's revision):

```python
def upgrade() -> None:
    # Existing keys belonged to WRC users, a role that no longer exists.
    op.execute("DELETE FROM api_keys")
    with op.batch_alter_table("api_keys") as batch_op:
        batch_op.drop_index("ix_api_keys_user_id")
        batch_op.drop_column("user_id")
        batch_op.add_column(
            sa.Column("use_count", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(sa.Column("created_by_user_id", sa.Integer(), nullable=True))
        batch_op.create_foreign_key(
            "fk_api_keys_created_by_user_id_users",
            "users",
            ["created_by_user_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    op.execute("DELETE FROM api_keys")
    with op.batch_alter_table("api_keys") as batch_op:
        batch_op.drop_constraint(
            "fk_api_keys_created_by_user_id_users", type_="foreignkey"
        )
        batch_op.drop_column("created_by_user_id")
        batch_op.drop_column("use_count")
        batch_op.add_column(sa.Column("user_id", sa.Integer(), nullable=False))
        batch_op.create_foreign_key(
            "fk_api_keys_user_id_users", "users", ["user_id"], ["id"]
        )
        batch_op.create_index("ix_api_keys_user_id", ["user_id"])
```

Run the same upgrade/downgrade/upgrade check as in Task 2 Step 4. If SQLite batch mode complains about the unnamed FK on `user_id`, pass `naming_convention`/`reflect_args` per the Alembic batch docs, or recreate the table. Note what you did in the commit message.

- [ ] **Step 4: Database helpers**

In `database.py`, replace the API key section:

```python
# API key CRUD operations
def create_api_key(
    db: Session,
    *,
    name: str,
    key_hash: str,
    prefix: str,
    expires_at: datetime,
    created_by_user_id: int | None,
) -> ApiKey:
    api_key = ApiKey(
        name=name,
        key_hash=key_hash,
        prefix=prefix,
        expires_at=expires_at,
        created_by_user_id=created_by_user_id,
    )
    db.add(api_key)
    db.commit()
    db.refresh(api_key)
    return api_key


def get_api_key_by_hash(db: Session, key_hash: str) -> ApiKey | None:
    return db.query(ApiKey).filter(ApiKey.key_hash == key_hash).first()


def get_api_key_by_id(db: Session, key_id: int) -> ApiKey | None:
    return db.query(ApiKey).filter(ApiKey.id == key_id).first()


def list_api_keys(db: Session) -> list[ApiKey]:
    return db.query(ApiKey).order_by(ApiKey.created_at.desc(), ApiKey.id.desc()).all()


def revoke_api_key(db: Session, api_key: ApiKey) -> ApiKey:
    if api_key.revoked_at is None:
        api_key.revoked_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(api_key)
    return api_key


def record_api_key_use(db: Session, api_key: ApiKey) -> None:
    api_key.last_used_at = datetime.now(timezone.utc)
    api_key.use_count = (api_key.use_count or 0) + 1
    db.commit()
```

Delete `list_api_keys_for_user` and `touch_api_key_last_used`.

- [ ] **Step 5: Models and `api_keys.py`**

`models.py`:

```python
class ApiKeyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    # Falls back to settings.API_KEY_EXPIRE_DAYS. Bounded so a key can't be
    # issued with effectively-infinite/no expiry.
    expires_in_days: Optional[int] = Field(None, gt=0, le=365)


class ApiKeyRead(BaseModel):
    id: int
    name: str
    prefix: str
    created_by: Optional[str] = None
    created_at: datetime
    expires_at: datetime
    revoked_at: Optional[datetime] = None
    last_used_at: Optional[datetime] = None
    use_count: int
```

(`ApiKeyCreated` stays unchanged.)

Append to `api_keys.py` (update the module docstring: keys are admin-issued for the export):

```python
def issue_api_key(
    db: Session,
    name: str,
    expires_in_days: int | None,
    created_by_user_id: int | None,
) -> tuple[ApiKey, str]:
    """Create a key; returns (record, raw key). The raw key is never stored."""
    raw_key = generate_api_key()
    days = (
        expires_in_days
        if expires_in_days is not None
        else settings.API_KEY_EXPIRE_DAYS
    )
    record = create_api_key(
        db,
        name=name,
        key_hash=hash_api_key(raw_key),
        prefix=display_prefix(raw_key),
        expires_at=datetime.now(timezone.utc) + timedelta(days=days),
        created_by_user_id=created_by_user_id,
    )
    return record, raw_key


def key_status(
    api_key: ApiKey, now: datetime
) -> Literal["active", "expired", "revoked"]:
    if api_key.revoked_at is not None:
        return "revoked"
    if api_key.expires_at < now:
        return "expired"
    return "active"


def api_key_read(api_key: ApiKey) -> ApiKeyRead:
    return ApiKeyRead(
        id=api_key.id,
        name=api_key.name,
        prefix=api_key.prefix,
        created_by=api_key.created_by.username if api_key.created_by else None,
        created_at=api_key.created_at,
        expires_at=api_key.expires_at,
        revoked_at=api_key.revoked_at,
        last_used_at=api_key.last_used_at,
        use_count=api_key.use_count or 0,
    )
```

(Imports: `datetime, timedelta, timezone`, `Literal`, `Session`, `create_api_key` from `glow_api.database`, `ApiKey` from `glow_api.metadata_models`, `ApiKeyRead` from `glow_api.models`, `settings`.)

- [ ] **Step 6: Admin routes and audit**

In `routers/admin.py`, add an "API keys" section. Follow how the existing user routes call `request_context.record_event` with actor/target fields (see `test_create_user_logs_actor_and_target` in `tests/test_request_logging.py`):

```python
@router.get("/api-keys", response_model=list[ApiKeyRead])
def list_keys(
    _: UserRead = Depends(_require_admin), db: Session = Depends(get_db)
) -> list[ApiKeyRead]:
    return [api_key_read(k) for k in list_api_keys(db)]


@router.post(
    "/api-keys", response_model=ApiKeyCreated, status_code=status.HTTP_201_CREATED
)
def create_key(
    body: ApiKeyCreate,
    admin: UserRead = Depends(_require_admin),
    db: Session = Depends(get_db),
) -> ApiKeyCreated:
    record, raw_key = issue_api_key(db, body.name, body.expires_in_days, admin.id)
    request_context.record_event(
        "api_key_created", actor=admin.username, api_key_id=record.id, name=record.name
    )
    return ApiKeyCreated(
        id=record.id,
        name=record.name,
        prefix=record.prefix,
        key=raw_key,
        created_at=record.created_at,
        expires_at=record.expires_at,
    )


@router.delete("/api-keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_key(
    key_id: int,
    admin: UserRead = Depends(_require_admin),
    db: Session = Depends(get_db),
) -> None:
    record = get_api_key_by_id(db, key_id)
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="API key not found"
        )
    revoke_api_key(db, record)
    request_context.record_event(
        "api_key_revoked", actor=admin.username, api_key_id=key_id
    )
```

`audit.py` `AUDIT_ROUTES` gets `("POST", "/admin/api-keys")` and `("DELETE", "/admin/api-keys/{key_id}")`. If `test_api_key_cannot_manage_keys` gets 403 or 422 instead of 401, check that `_require_admin` → `require_current_user` → `oauth2_scheme` 401s when no bearer is present. It should, since `auto_error` defaults to True.

- [ ] **Step 7: Contract examples**

`api/examples/contracts/admin.api-keys.list.json`:

```json
{
  "id": "admin.api-keys.list",
  "method": "GET",
  "path": "/admin/api-keys",
  "status": 200,
  "request_model": null,
  "response_model": "ApiKeyReadList",
  "request": null,
  "response": [
    {
      "id": 3,
      "name": "WRC analysis 2026",
      "prefix": "glow_Xq7bR2k",
      "created_by": "adminuser",
      "created_at": "2026-10-01T09:00:00Z",
      "expires_at": "2026-12-30T09:00:00Z",
      "revoked_at": null,
      "last_used_at": "2026-10-06T14:12:00Z",
      "use_count": 4
    },
    {
      "id": 2,
      "name": "Old pipeline",
      "prefix": "glow_a9Lm0Pq",
      "created_by": null,
      "created_at": "2026-06-01T09:00:00Z",
      "expires_at": "2026-08-30T09:00:00Z",
      "revoked_at": null,
      "last_used_at": "2026-08-01T10:00:00Z",
      "use_count": 12
    },
    {
      "id": 1,
      "name": "Leaked test key",
      "prefix": "glow_Zz81nQe",
      "created_by": "adminuser",
      "created_at": "2026-05-01T09:00:00Z",
      "expires_at": "2027-05-01T09:00:00Z",
      "revoked_at": "2026-05-02T09:00:00Z",
      "last_used_at": null,
      "use_count": 0
    }
  ]
}
```

`api/examples/contracts/admin.api-keys.created.json`:

```json
{
  "id": "admin.api-keys.created",
  "method": "POST",
  "path": "/admin/api-keys",
  "status": 201,
  "request_model": "ApiKeyCreate",
  "response_model": "ApiKeyCreated",
  "request": { "name": "New analysis key", "expires_in_days": 90 },
  "response": {
    "id": 4,
    "name": "New analysis key",
    "prefix": "glow_N3wK3yA",
    "key": "glow_N3wK3yAbCdEfGhIjKlMnOpQrStUvWxYz0123456789ab",
    "created_at": "2026-10-07T09:00:00Z",
    "expires_at": "2027-01-05T09:00:00Z"
  }
}
```

In `tests/test_contract_examples.py` `MODEL_MAP`, add `"ApiKeyReadList": list[models.ApiKeyRead]`, `"ApiKeyCreated": models.ApiKeyCreated` and `"ApiKeyCreate": models.ApiKeyCreate`.

- [ ] **Step 8: Run to verify pass**

Run: `cd api && uv run pytest -q`
Expected: all pass.

- [ ] **Step 9: Format and commit**

```bash
cd api && uv run ruff format src tests && uv run ruff check src tests
git add -A api
git commit -m "feat(api): admin-issued export API keys with usage tracking"
```

---

### Task 4: CLI `api-keys` commands with audit lines

**Files:**
- Modify: `api/src/glow_api/cli.py` (new `api-keys` group; update the module docstring usage list)
- Test: `api/tests/test_cli_api_keys.py`

**Interfaces:**
- Consumes: `issue_api_key`, `key_status` (Task 3); `list_api_keys`, `get_api_key_by_id`, `revoke_api_key` (Task 3); `audit.write_audit_line(fields: dict)`.
- Produces: `glow-api api-keys create --name NAME [--expires-in-days 1..365]`, `glow-api api-keys list`, `glow-api api-keys revoke KEY_ID`.

- [ ] **Step 1: Write the failing tests**

`api/tests/test_cli_api_keys.py`:

```python
"""glow-api api-keys: CLI issuance/listing/revocation, each audited."""

import json

import pytest
from click.testing import CliRunner
from sqlalchemy.orm import sessionmaker

import glow_api.cli as cli_module
from glow_api import audit as audit_module
from glow_api.metadata_models import ApiKey
from glow_api.settings import settings


@pytest.fixture()
def cli_env(monkeypatch, db_engine, tmp_path):
    Session = sessionmaker(autocommit=False, autoflush=False, bind=db_engine)
    monkeypatch.setattr(cli_module, "SessionLocal", Session)
    audit_path = tmp_path / "audit.jsonl"
    monkeypatch.setattr(settings, "AUDIT_LOG_PATH", str(audit_path))
    audit_module.reset_audit_sink()
    yield Session, audit_path
    audit_module.reset_audit_sink()


def _audit_lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def test_create_prints_key_once_and_audits(cli_env):
    Session, audit_path = cli_env
    result = CliRunner().invoke(
        cli_module.cli, ["api-keys", "create", "--name", "WRC", "--expires-in-days", "30"]
    )
    assert result.exit_code == 0, result.output
    raw = result.output.strip().splitlines()[-1]
    assert raw.startswith("glow_")
    with Session() as db:
        record = db.query(ApiKey).one()
        assert record.created_by_user_id is None
        assert raw not in (record.key_hash, record.prefix)
    [line] = _audit_lines(audit_path)
    assert line["actor"] == "cli"
    assert line["action"] == "api_key_created"
    assert line["api_key_id"] == record.id
    assert raw not in json.dumps(line)


def test_create_rejects_out_of_range_expiry(cli_env):
    result = CliRunner().invoke(
        cli_module.cli, ["api-keys", "create", "--name", "x", "--expires-in-days", "0"]
    )
    assert result.exit_code != 0


def test_list_shows_status_without_secret(cli_env):
    runner = CliRunner()
    created = runner.invoke(cli_module.cli, ["api-keys", "create", "--name", "WRC"])
    raw = created.output.strip().splitlines()[-1]
    result = runner.invoke(cli_module.cli, ["api-keys", "list"])
    assert result.exit_code == 0
    assert "WRC" in result.output
    assert "active" in result.output
    assert raw not in result.output


def test_revoke_marks_revoked_and_audits(cli_env):
    Session, audit_path = cli_env
    runner = CliRunner()
    runner.invoke(cli_module.cli, ["api-keys", "create", "--name", "WRC"])
    with Session() as db:
        key_id = db.query(ApiKey).one().id
    result = runner.invoke(cli_module.cli, ["api-keys", "revoke", str(key_id)])
    assert result.exit_code == 0
    with Session() as db:
        assert db.query(ApiKey).one().revoked_at is not None
    assert _audit_lines(audit_path)[-1]["action"] == "api_key_revoked"
    assert "revoked" in runner.invoke(cli_module.cli, ["api-keys", "list"]).output


def test_revoke_unknown_key_fails(cli_env):
    result = CliRunner().invoke(cli_module.cli, ["api-keys", "revoke", "999"])
    assert result.exit_code == 1
    assert "not found" in result.output
```

- [ ] **Step 2: Run to verify failure**

Run: `cd api && uv run pytest tests/test_cli_api_keys.py -q`
Expected: failures (`No such command 'api-keys'`).

- [ ] **Step 3: Implement**

Add to `cli.py`:

```python
# ---------------------------------------------------------------------------
# api-keys commands
# ---------------------------------------------------------------------------


def _audit_cli(action: str, **fields) -> None:
    # CLI actions bypass the HTTP request-logging middleware, so write the
    # audit line directly.
    audit.write_audit_line(
        {
            "actor": "cli",
            "action": action,
            "ts": datetime.now(timezone.utc).isoformat(),
            **fields,
        }
    )


@cli.group("api-keys")
def api_keys() -> None:
    """Pseudonymous data export API keys."""


@api_keys.command("create")
@click.option("--name", required=True, help="Who/what the key is for.")
@click.option(
    "--expires-in-days",
    type=click.IntRange(1, 365),
    default=None,
    help=f"Lifetime in days (default {settings.API_KEY_EXPIRE_DAYS}).",
)
def api_keys_create(name: str, expires_in_days: int | None) -> None:
    """Issue a key. The raw key is printed once and never again."""
    with SessionLocal() as db:
        record, raw_key = issue_api_key(db, name, expires_in_days, None)
        key_id, expires_at = record.id, record.expires_at
    _audit_cli("api_key_created", api_key_id=key_id, name=name)
    click.echo(f"Created API key {key_id} '{name}', expires {expires_at:%Y-%m-%d}.")
    click.echo("Copy it now - it will not be shown again:")
    click.echo(raw_key)


@api_keys.command("list")
def api_keys_list() -> None:
    """List keys (never shows the secret)."""
    now = datetime.now(timezone.utc)
    with SessionLocal() as db:
        rows = [
            (
                k.id,
                k.name,
                k.prefix,
                key_status(k, now),
                k.expires_at,
                k.last_used_at,
                k.use_count or 0,
            )
            for k in list_api_keys(db)
        ]
    if not rows:
        click.echo("No API keys.")
        return
    for key_id, name, prefix, status, expires_at, last_used_at, use_count in rows:
        last_used = f"{last_used_at:%Y-%m-%d %H:%M}" if last_used_at else "never"
        click.echo(
            f"  [{key_id}] {name} ({prefix}...) {status}, "
            f"expires {expires_at:%Y-%m-%d}, last used {last_used}, uses {use_count}"
        )


@api_keys.command("revoke")
@click.argument("key_id", type=int)
def api_keys_revoke(key_id: int) -> None:
    """Revoke a key immediately."""
    with SessionLocal() as db:
        record = get_api_key_by_id(db, key_id)
        if record is None:
            click.echo(f"API key {key_id} not found.")
            sys.exit(1)
        revoke_api_key(db, record)
    _audit_cli("api_key_revoked", api_key_id=key_id)
    click.echo(f"API key {key_id} revoked.")
```

Imports: `from datetime import datetime, timezone`, `from glow_api import audit`, `from glow_api.api_keys import issue_api_key, key_status`, and add `get_api_key_by_id, list_api_keys, revoke_api_key` to the `glow_api.database` import. Check how existing commands signal failure (`sys.exit(1)` vs `raise SystemExit`) and match it.

- [ ] **Step 4: Run to verify pass**

Run: `cd api && uv run pytest tests/test_cli_api_keys.py tests/test_cli.py -q`
Expected: all pass.

- [ ] **Step 5: Format and commit**

```bash
cd api && uv run ruff format src tests && uv run ruff check src tests
git add api/src/glow_api/cli.py api/tests/test_cli_api_keys.py
git commit -m "feat(api): glow-api api-keys create/list/revoke CLI, audited"
```

---

### Task 5: `GET /export`

**Files:**
- Create: `api/src/glow_api/export.py`
- Create: `api/src/glow_api/routers/export.py`
- Modify: `api/src/glow_api/auth.py` (add `require_api_key`)
- Modify: `api/src/glow_api/models.py` (`ExportResponse`)
- Modify: `api/src/glow_api/main.py` (include the export router)
- Modify: `api/src/glow_api/audit.py` (`("GET", "/export")`)
- Test: `api/tests/test_export.py`

**Interfaces:**
- Consumes: `Rules` (incl. `min_n`), `load_rules`, `suppress`, `label` (Task 1); `record_api_key_use`, `get_api_key_by_hash` (Task 3); `DataFrameWithWhitelists` (`df`, `categorical_whitelist`, `numerical_whitelist`) from `data.py`; `settings.DATA_DEMOGRAPHIC_PREFIXES`.
- Produces:
  - `auth.require_api_key(api_key=Security(api_key_header), db=Depends(get_db)) -> ApiKey`
  - `export.UnlistedDemographicError(RuntimeError)` with `.columns: list[str]`
  - `export.dataset_version(df) -> str`
  - `export.unlisted_demographics(frozen, rules) -> list[str]`
  - `export.build_export(frozen, rules, salt: bytes, version: str) -> dict` (threshold is `rules.min_n`; the `/query` endpoint keeps using `settings.MIN_N`)
  - `export.ExportCache` with `.get(version: str, build: Callable[[], dict]) -> dict`
  - `export.get_export_cache() -> ExportCache`, `export.get_suppression_rules() -> Rules` (FastAPI dependencies)

- [ ] **Step 1: Write the failing tests**

`api/tests/test_export.py`:

```python
"""GET /export: API-key-only, suppressed, pseudonymised, cached per data version."""

import json
from datetime import datetime, timedelta, timezone

import pytest

from glow_api import audit as audit_module
from glow_api.api_keys import issue_api_key
from glow_api.audit import AUDIT_ROUTES
from glow_api.data import get_datastore
from glow_api.database import get_api_key_by_id
from glow_api.export import ExportCache, get_export_cache, get_suppression_rules
from glow_api.main import app
from glow_api.settings import settings
from glow_api.suppression import parse_rules

# Sample data (conftest SAMPLE_CSV): 10 students, 15 rows, 5 per school.
TEST_RULES_YAML = """
min_n: 5
dimensions: [school, class, yearGroup, d_sex, d_ethnicity, d_age, d_city, d_country]
hierarchies:
  school: [{map: [{input_regex: ".*", output: "*"}]}]
  class: [{map: [{input_regex: ".*", output: "*"}]}]
  d_age: [{map: [{input_regex: ".*", output: "*"}]}]
  d_ethnicity: [{map: [{input_regex: ".*", output: "*"}]}]
  d_sex: [{map: [{input_regex: ".*", output: "*"}]}]
  yearGroup: [{map: [{input_regex: ".*", output: "*"}]}]
  d_city: [{map: [{input_regex: ".*", output: "*"}]}]
  d_country: [{map: [{input_regex: ".*", output: "*"}]}]
escalation: [class, d_age, d_ethnicity, d_sex, yearGroup, school, d_city, d_country]
"""
TEST_RULES = parse_rules(TEST_RULES_YAML)

# Same data, but d_city is not governed at all.
UNLISTED_CITY_RULES = parse_rules(
    "min_n: 5\n"
    "dimensions: [school, class, yearGroup, d_sex, d_ethnicity, d_age, d_country]\n"
    "escalation: []\n"
)


def _use_rules(rules):
    app.dependency_overrides[get_suppression_rules] = lambda: rules


def _with_min_n(n):
    return parse_rules(TEST_RULES_YAML.replace("min_n: 5", f"min_n: {n}"))


@pytest.fixture()
def export_client(auth_client, db_session):
    app.dependency_overrides[get_suppression_rules] = lambda: TEST_RULES
    cache = ExportCache()
    app.dependency_overrides[get_export_cache] = lambda: cache
    _, raw = issue_api_key(db_session, "test", None, None)
    auth_client.headers["X-API-Key"] = raw
    return auth_client


def _get(client):
    response = client.get("/export")
    assert response.status_code == 200, response.text
    return response.json()


def test_export_requires_valid_key(auth_client, db_session):
    assert auth_client.get("/export").status_code == 401
    assert (
        auth_client.get("/export", headers={"X-API-Key": "glow_nope"}).status_code
        == 401
    )
    revoked, raw_revoked = issue_api_key(db_session, "r", None, None)
    revoked.revoked_at = datetime.now(timezone.utc)
    expired, raw_expired = issue_api_key(db_session, "e", None, None)
    expired.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db_session.commit()
    for raw in (raw_revoked, raw_expired):
        assert auth_client.get("/export", headers={"X-API-Key": raw}).status_code == 401


def test_export_rejects_jwt_only(client):
    # `client` authenticates a dashboard user via JWT override; no key.
    assert client.get("/export").status_code == 401


def test_export_coarsens_until_threshold(export_client):
    body = _get(export_client)
    # Sex split within school is 2/3, so sex goes; yearGroup then clears.
    assert body["coarsening"] == {
        "school": 0,
        "class": 1,
        "yearGroup": 0,
        "d_sex": 1,
        "d_ethnicity": 1,
        "d_age": 1,
        "d_city": 0,
        "d_country": 0,
    }
    assert body["suppressed"] is False
    assert body["min_n"] == 5
    assert body["rules_sha256"] == TEST_RULES.sha256
    assert len(body["rows"]) == 15
    assert {row["d_sex"] for row in body["rows"]} == {"*"}


def test_export_columns_are_allowlisted(export_client):
    row = _get(export_client)["rows"][0]
    for raw_column in ("uid", "school", "class", "wave"):
        assert raw_column not in row
    assert {"student_id", "school_id", "class_id", "period_id"} <= set(row)
    assert {"bw_wbeing_1", "yearGroup", "d_city"} <= set(row)


def test_export_ids_are_pseudonymous_and_consistent(export_client):
    rows = _get(export_client)["rows"]
    student_ids = [r["student_id"] for r in rows]
    assert len(set(student_ids)) == 10
    assert not {"S001", "S002"} & set(student_ids)
    assert all(len(s) == 16 for s in student_ids)
    assert len({r["school_id"] for r in rows}) == 2
    # class redacted to "*": one class id per school
    assert len({r["class_id"] for r in rows}) == 2


def test_export_ids_follow_coarsened_school(export_client):
    # 5 per school: clearing 10 needs school, city and country all at "*".
    _use_rules(_with_min_n(10))
    rows = _get(export_client)["rows"]
    assert len({r["school_id"] for r in rows}) == 1
    assert len({r["class_id"] for r in rows}) == 1


def test_export_suppressed_when_escalation_exhausted(export_client):
    _use_rules(_with_min_n(11))
    body = _get(export_client)
    assert body["suppressed"] is True
    assert body["rows"] == []


def test_export_is_cached_until_data_changes(export_client):
    first = _get(export_client)
    assert _get(export_client) == first

    store = app.dependency_overrides[get_datastore]()
    store._df.loc[0, "bw_wbeing_1"] = 1
    changed = _get(export_client)
    assert changed["dataset_version"] != first["dataset_version"]
    # Fresh salt: no pseudonym survives a rebuild.
    assert not {r["student_id"] for r in first["rows"]} & {
        r["student_id"] for r in changed["rows"]
    }


def test_export_records_key_use(export_client, db_session):
    _get(export_client)
    _get(export_client)
    record = get_api_key_by_id(db_session, 1)
    db_session.refresh(record)
    assert record.use_count == 2
    assert record.last_used_at is not None


def test_export_blocks_unlisted_demographic(export_client):
    _use_rules(UNLISTED_CITY_RULES)
    response = export_client.get("/export")
    assert response.status_code == 500
    assert "d_city" in response.json()["detail"]


def test_export_is_audited_with_key_id(export_client, tmp_path, monkeypatch):
    assert ("GET", "/export") in AUDIT_ROUTES
    path = tmp_path / "audit.jsonl"
    monkeypatch.setattr(settings, "AUDIT_LOG_PATH", str(path))
    audit_module.reset_audit_sink()
    try:
        _get(export_client)
    finally:
        audit_module.reset_audit_sink()
    [line] = [json.loads(x) for x in path.read_text().splitlines()]
    assert line["path"] == "/export"
    assert any(e.get("api_key_id") == 1 for e in line["timeline"])
```

If `test_export_is_cached_until_data_changes` can't reach the store through `app.dependency_overrides[get_datastore]()` (it's a closure in `auth_client`), expose the fake store on the fixture instead. Keep the assertion the same.

- [ ] **Step 2: Run to verify failure**

Run: `cd api && uv run pytest tests/test_export.py -q`
Expected: collection error (`glow_api.export` missing).

- [ ] **Step 3: `require_api_key` in `auth.py`**

```python
async def require_api_key(
    api_key: str | None = Security(api_key_header),
    db: Session = Depends(get_db),
) -> ApiKey:
    """Auth for the pseudonymous export only. Never accepts a JWT, and no
    JWT-authenticated route accepts this."""
    record = get_api_key_by_hash(db, hash_api_key(api_key)) if api_key else None
    if (
        record is None
        or record.revoked_at is not None
        or record.expires_at < datetime.now(timezone.utc)
    ):
        request_context.record_event(
            "auth_assessed", outcome="invalid_api_key", success=False
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired API key",
            headers={"WWW-Authenticate": "ApiKey"},
        )
    record_api_key_use(db, record)
    request_context.record_event(
        "auth_assessed", outcome="success", success=True, api_key_id=record.id
    )
    return record
```

- [ ] **Step 4: `export.py`**

```python
"""Pseudonymous whole-dataset export.

Suppression (suppression.py) runs first. Then IDs are replaced with salted
hashes of their coarsened values, so a school or class that suppression
collapsed to "*" also collapses to one id. Output columns are an allowlist.
One build is cached per dataset version, and each build draws a fresh salt
that lives only in memory, so ids never match across versions or restarts.
"""

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Any, Callable

import pandas as pd

from glow_api.data import DataFrameWithWhitelists
from glow_api.settings import settings
from glow_api.suppression import Rules, label, load_rules, suppress

ID_COLUMNS = {"uid": "student_id", "school": "school_id", "class": "class_id"}


class UnlistedDemographicError(RuntimeError):
    def __init__(self, columns: list[str]):
        super().__init__(
            "demographic columns not covered by the suppression rules: "
            + ", ".join(columns)
        )
        self.columns = columns


def dataset_version(df: pd.DataFrame) -> str:
    digest = hashlib.sha256(",".join(map(str, df.columns)).encode())
    digest.update(pd.util.hash_pandas_object(df, index=False).values.tobytes())
    return digest.hexdigest()[:16]


def _is_demographic(column: str) -> bool:
    variable = column.split("__", 1)[1] if "__" in column else column
    prefix, _, rest = variable.partition("_")
    return bool(rest) and prefix in settings.DATA_DEMOGRAPHIC_PREFIXES


def unlisted_demographics(frozen: DataFrameWithWhitelists, rules: Rules) -> list[str]:
    return sorted(
        c
        for c in frozen.df.columns
        if (c in frozen.categorical_whitelist or _is_demographic(c))
        and c not in rules.dimensions
    )


def _pseudonym(salt: bytes, column: str, value: str) -> str:
    return hashlib.sha256(salt + f"{column}:{value}".encode()).hexdigest()[:16]


def build_export(
    frozen: DataFrameWithWhitelists,
    rules: Rules,
    salt: bytes,
    version: str,
) -> dict[str, Any]:
    unlisted = unlisted_demographics(frozen, rules)
    if unlisted:
        raise UnlistedDemographicError(unlisted)

    payload: dict[str, Any] = {
        "dataset_version": version,
        "rules_sha256": rules.sha256,
        "min_n": rules.min_n,
        "generated_at": datetime.now(timezone.utc),
        "suppressed": False,
        "coarsening": {},
        "rows": [],
    }
    suppressed, coarsening = suppress(frozen.df, rules, rules.min_n)
    payload["coarsening"] = coarsening
    if suppressed is None:
        payload["suppressed"] = True
        return payload
    if suppressed.empty:
        return payload

    out = pd.DataFrame(index=suppressed.index)
    out["student_id"] = suppressed["uid"].map(
        lambda v: _pseudonym(salt, "uid", label(v))
    )
    school = (
        suppressed["school"].map(label)
        if "school" in suppressed
        else pd.Series("", index=suppressed.index)
    )
    if "school" in suppressed:
        out["school_id"] = school.map(lambda v: _pseudonym(salt, "school", v))
    if "class" in suppressed:
        out["class_id"] = [
            _pseudonym(salt, "class", f"{s}\x1f{label(c)}")
            for s, c in zip(school, suppressed["class"])
        ]
    if "period_id" in suppressed:
        out["period_id"] = suppressed["period_id"]
    for column in rules.dimensions:
        if column in suppressed and column not in ID_COLUMNS:
            out[column] = suppressed[column]
    for column in frozen.numerical_whitelist:
        if column in suppressed:
            out[column] = suppressed[column]
    payload["rows"] = json.loads(out.to_json(orient="records"))
    return payload


class ExportCache:
    """One cached build, keyed by dataset version."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._version: str | None = None
        self._payload: dict[str, Any] | None = None

    def get(self, version: str, build: Callable[[], dict[str, Any]]) -> dict[str, Any]:
        # Holding the lock across build() makes concurrent requests wait for
        # one build instead of each doing (and salting) their own.
        with self._lock:
            if self._payload is None or self._version != version:
                self._payload = build()
                self._version = version
            return self._payload


_cache = ExportCache()
# Loaded at import: an invalid rules file stops the API from starting.
_rules = load_rules()


def get_export_cache() -> ExportCache:
    return _cache


def get_suppression_rules() -> Rules:
    return _rules
```

- [ ] **Step 5: Model, route, wiring**

`models.py`:

```python
class ExportResponse(BaseModel):
    dataset_version: str
    rules_sha256: str
    min_n: int
    generated_at: datetime
    suppressed: bool
    coarsening: dict[str, int]
    rows: list[dict[str, Any]]
```

`routers/export.py`:

```python
import secrets

from fastapi import APIRouter, Depends, HTTPException, status

from glow_api import request_context
from glow_api.auth import require_api_key
from glow_api.data import DataStore, get_datastore
from glow_api.export import (
    ExportCache,
    UnlistedDemographicError,
    build_export,
    dataset_version,
    get_export_cache,
    get_suppression_rules,
)
from glow_api.metadata_models import ApiKey
from glow_api.models import ExportResponse
from glow_api.suppression import Rules

router = APIRouter(tags=["export"])


@router.get("/export", response_model=ExportResponse)
def pseudonymous_export(
    _: ApiKey = Depends(require_api_key),
    datastore: DataStore = Depends(get_datastore),
    rules: Rules = Depends(get_suppression_rules),
    cache: ExportCache = Depends(get_export_cache),
) -> dict:
    """The whole dataset, suppressed and pseudonymised. No filters by design."""
    frozen = datastore.to_frozen()
    if frozen.df.empty:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Data not loaded yet",
        )
    version = dataset_version(frozen.df)
    try:
        payload = cache.get(
            version,
            lambda: build_export(frozen, rules, secrets.token_bytes(32), version),
        )
    except UnlistedDemographicError as exc:
        request_context.record_event("export_blocked", columns=exc.columns)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Export blocked: {exc}",
        )
    request_context.record_event(
        "export_served",
        dataset_version=version,
        suppressed=payload["suppressed"],
        rows=len(payload["rows"]),
    )
    return payload
```

`main.py`: `from glow_api.routers import ..., export` and `app.include_router(export.router)`. `audit.py`: add `("GET", "/export")`.

- [ ] **Step 6: Run to verify pass**

Run: `cd api && uv run pytest -q`
Expected: all pass. If the `test_export_coarsens_until_threshold` expectations differ, work through the sample data by hand before changing them. The comment in the test gives the reasoning.

- [ ] **Step 7: Format and commit**

```bash
cd api && uv run ruff format src tests && uv run ruff check src tests
git add -A api
git commit -m "feat(api): GET /export - suppressed, pseudonymised whole-dataset export"
```

---

### Task 6: Dashboard: remove WRC, add the API keys admin panel

**Files:**
- Modify: `dashboard/src/lib/api.ts` (`demoLogin` role `"admin" | "school"`; add API key types and functions)
- Modify: `dashboard/src/routes/LoginPage.tsx` (remove the WRC button; `grid-cols-2`)
- Modify: `dashboard/tests/smoke.spec.ts` (drop `wrc`)
- Modify: `dashboard/src/lib/i18n/en.ts` (drop `login.devWrc`; add an `apiKeys` section)
- Create: `dashboard/src/lib/components/ApiKeysPanel.tsx`
- Create: `dashboard/src/lib/components/ApiKeysPanel.stories.tsx`
- Modify: `dashboard/src/routes/AdminPage.tsx` (render the panel)
- Regenerate: `dashboard/src/lib/mocks/contractExamplesData.ts` (`npm run generate:examples`)
- Modify: `dashboard/package.json` (version `0.3.0`)

**Interfaces:**
- Consumes: contract examples `admin.api-keys.list`, `admin.api-keys.created` (Task 3); API routes `GET/POST /admin/api-keys`, `DELETE /admin/api-keys/{id}`.
- Produces (`api.ts`):

```ts
export interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  use_count: number;
}

export interface ApiKeyCreate {
  name: string;
  expires_in_days?: number;
}

export interface ApiKeyCreated {
  id: number;
  name: string;
  prefix: string;
  key: string;
  created_at: string;
  expires_at: string;
}

export async function listApiKeys(token: string): Promise<ApiKey[]>;
export async function createApiKey(token: string, data: ApiKeyCreate): Promise<ApiKeyCreated>;
export async function revokeApiKey(token: string, id: number): Promise<void>;
```

- `ApiKeysPanel` props: `{ token: string; locale: Locale; now?: Date }`. `now` defaults to `new Date()`. It exists so stories can pin status rendering.

- [ ] **Step 1: Regenerate examples, remove WRC**

Run `cd dashboard && npm run generate:examples`. Make the WRC removals listed under **Files**. Then `grep -rni wrc src tests` must return nothing.

- [ ] **Step 2: API client functions**

Add to the Admin section of `api.ts`, following `listUsers` / `createUser` / `deleteUser`:

```ts
export async function listApiKeys(token: string): Promise<ApiKey[]> {
  return apiFetch<ApiKey[]>("/admin/api-keys", { headers: authHeaders(token) });
}

export async function createApiKey(
  token: string,
  data: ApiKeyCreate,
): Promise<ApiKeyCreated> {
  return apiFetch<ApiKeyCreated>("/admin/api-keys", {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function revokeApiKey(token: string, id: number): Promise<void> {
  const res = await fetch(`${API_BASE}/admin/api-keys/${id}`, {
    method: "DELETE",
    headers: authHeaders(token),
  });
  if (!res.ok) throw new ApiError(res.status, "Failed to revoke API key");
}
```

- [ ] **Step 3: i18n strings**

Add to `en.ts` (and to any other locale files the i18n module type-checks against):

```ts
  apiKeys: {
    title: "Data export API keys",
    subtitle:
      "Keys for the pseudonymous data export. Each key can only download the suppressed, pseudonymised dataset.",
    newKey: "New key",
    name: "Name",
    expiresInDays: "Expires in (days)",
    create: "Create key",
    creating: "Creating…",
    prefix: "Key",
    createdBy: "Created by",
    created: "Created",
    expires: "Expires",
    lastUsed: "Last used",
    uses: "Uses",
    status: "Status",
    actions: "Actions",
    never: "Never",
    cli: "CLI",
    active: "Active",
    expired: "Expired",
    revoked: "Revoked",
    revoke: "Revoke",
    revoking: "Revoking…",
    cancel: "Cancel",
    loading: "Loading keys…",
    loadFailed: "Failed to load API keys: {error}",
    none: "No API keys yet.",
    revealTitle: "Copy your new key",
    revealWarning:
      "This is the only time the key is shown. Store it securely before closing.",
    copy: "Copy",
    copied: "Copied",
    done: "Done",
    revokeTitle: "Revoke key?",
    revokeConfirm:
      "Revoke “{name}”? Anything using it will stop working immediately.",
  },
```

- [ ] **Step 4: Write the stories (failing)**

`ApiKeysPanel.stories.tsx`. Use the contract examples for every handler response. `now` is pinned to `2026-10-07T12:00:00Z`, so the example rows render as active / expired / revoked:

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { http, HttpResponse } from "msw";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { getExample } from "../mocks/contractExamples";
import { ApiKeysPanel } from "./ApiKeysPanel";

const listExample = getExample("admin.api-keys.list")!;
const createdExample = getExample("admin.api-keys.created")!;
const NOW = new Date("2026-10-07T12:00:00Z");

const meta = {
  title: "Components/ApiKeysPanel",
  component: ApiKeysPanel,
  args: { token: "t", locale: "en", now: NOW },
} satisfies Meta<typeof ApiKeysPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

const listOk = http.get("/api/admin/api-keys", () =>
  HttpResponse.json(listExample.response),
);

export const KeyStatuses: Story = {
  parameters: { msw: { handlers: [listOk] } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const active = await canvas.findByRole("row", { name: /WRC analysis 2026/ });
    await expect(within(active).getByText("Active")).toBeVisible();
    await expect(within(active).getByText("4")).toBeVisible();
    await expect(
      within(active).getByRole("button", { name: /Revoke/ }),
    ).toBeVisible();
    const expired = canvas.getByRole("row", { name: /Old pipeline/ });
    await expect(within(expired).getByText("Expired")).toBeVisible();
    await expect(within(expired).getByText("CLI")).toBeVisible();
    const revoked = canvas.getByRole("row", { name: /Leaked test key/ });
    await expect(within(revoked).getByText("Revoked")).toBeVisible();
    await expect(within(revoked).getByText("Never")).toBeVisible();
    await expect(within(revoked).queryByRole("button")).toBeNull();
  },
};

export const Empty: Story = {
  parameters: {
    msw: { handlers: [http.get("/api/admin/api-keys", () => HttpResponse.json([]))] },
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText("No API keys yet."),
    ).toBeVisible();
  },
};

export const LoadError: Story = {
  parameters: {
    msw: {
      handlers: [
        http.get("/api/admin/api-keys", () =>
          HttpResponse.json({ detail: "Admin access required" }, { status: 403 }),
        ),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole("alert"),
    ).toHaveTextContent(/Failed to load API keys/);
  },
};

const createSpy = fn();
let created = false;

export const CreateRevealsKeyOnce: Story = {
  beforeEach: () => {
    created = false;
    createSpy.mockClear();
  },
  parameters: {
    msw: {
      handlers: [
        http.get("/api/admin/api-keys", () =>
          HttpResponse.json(
            created
              ? [
                  {
                    ...createdExample.response,
                    key: undefined,
                    created_by: "adminuser",
                    revoked_at: null,
                    last_used_at: null,
                    use_count: 0,
                  },
                  ...listExample.response,
                ]
              : listExample.response,
          ),
        ),
        http.post("/api/admin/api-keys", async ({ request }) => {
          createSpy(await request.json());
          created = true;
          return HttpResponse.json(createdExample.response, { status: 201 });
        }),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("row", { name: /WRC analysis 2026/ });
    await userEvent.type(canvas.getByLabelText("Name"), "New analysis key");
    await userEvent.clear(canvas.getByLabelText("Expires in (days)"));
    await userEvent.type(canvas.getByLabelText("Expires in (days)"), "90");
    await userEvent.click(canvas.getByRole("button", { name: "Create key" }));
    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith({
        name: "New analysis key",
        expires_in_days: 90,
      }),
    );
    const dialog = await canvas.findByRole("dialog", { name: "Copy your new key" });
    await expect(
      within(dialog).getByText(createdExample.response.key),
    ).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(canvas.queryByRole("dialog")).toBeNull());
    await expect(canvas.queryByText(createdExample.response.key)).toBeNull();
    await expect(
      await canvas.findByRole("row", { name: /New analysis key/ }),
    ).toBeVisible();
  },
};

const revokeSpy = fn();
let revoked = false;

export const RevokeConfirm: Story = {
  beforeEach: () => {
    revoked = false;
    revokeSpy.mockClear();
  },
  parameters: {
    msw: {
      handlers: [
        http.get("/api/admin/api-keys", () =>
          HttpResponse.json(
            listExample.response.map((k: { id: number }) =>
              revoked && k.id === 3
                ? { ...k, revoked_at: "2026-10-07T11:00:00Z" }
                : k,
            ),
          ),
        ),
        http.delete("/api/admin/api-keys/:id", ({ params }) => {
          revokeSpy(params.id);
          revoked = true;
          return new HttpResponse(null, { status: 204 });
        }),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = await canvas.findByRole("row", { name: /WRC analysis 2026/ });
    await userEvent.click(within(row).getByRole("button", { name: /Revoke/ }));
    let dialog = await canvas.findByRole("dialog", { name: "Revoke key?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(canvas.queryByRole("dialog")).toBeNull());
    await expect(revokeSpy).not.toHaveBeenCalled();

    await userEvent.click(within(row).getByRole("button", { name: /Revoke/ }));
    dialog = await canvas.findByRole("dialog", { name: "Revoke key?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith("3"));
    const updated = await canvas.findByRole("row", { name: /WRC analysis 2026/ });
    await waitFor(() =>
      expect(within(updated).getByText("Revoked")).toBeVisible(),
    );
  },
};
```

Run: `cd dashboard && npm run test`
Expected: ApiKeysPanel stories fail (module not found).

- [ ] **Step 5: Implement `ApiKeysPanel.tsx`**

Requirements (match `AdminPage.tsx` styling: `card`, `btn-primary`, `btn-secondary`, `btn-danger btn-sm`, `badge badge-green|badge-red|badge-yellow`, `input`, `label`):
- `<section aria-labelledby="api-keys-heading">` with `<h2 id="api-keys-heading">` = `apiKeys.title`, and a subtitle `<p>`.
- A create `<form>`: labelled `Name` text input (required) and labelled `Expires in (days)` `type="number"` input (`min=1 max=365`, default `90`), plus a submit button `Create key`. On submit, call `createApiKey(token, {name, expires_in_days})`, open the reveal dialog with the raw key, reset the form and reload the list. Show an error text if the call fails.
- Reveal `<dialog aria-labelledby>` titled `revealTitle`: the warning text, the key in a `<code>`, a `Copy` button (`navigator.clipboard.writeText`, label switches to `Copied`), and `Done`, which closes the dialog **and clears the key from state**.
- The list table has `<th scope="col">` headers: name, prefix (rendered `{prefix}…`), created by (`created_by ?? apiKeys.cli`), created, expires, last used (`apiKeys.never` if null), uses, status, actions. Format dates with `toLocaleDateString(locale)`.
- Status: `revoked_at` → `revoked` (badge-red); `new Date(expires_at) < now` → `expired` (badge-yellow); otherwise `active` (badge-green). The Revoke button only appears for active keys, with an accessible name that includes the key name (e.g. `aria-label={`${t("apiKeys.revoke")} ${key.name}`}`).
- Revoke confirm `<dialog aria-labelledby>` titled `revokeTitle`, body `revokeConfirm` with `{name}`, and `Cancel` / `Revoke` buttons. Confirm calls `revokeApiKey` and reloads.
- A load failure renders `<p role="alert">` with `loadFailed`. Loading renders `apiKeys.loading`. An empty list renders `apiKeys.none`.
- Open and close dialogs with `showModal()`/`close()` through refs and effects, as `AdminPage` does. Any animation sits behind `motion-safe:`.

- [ ] **Step 6: Mount in AdminPage**

In `AdminPage.tsx`, after the users table (inside the top-level `space-y-6` div), add `{token && <ApiKeysPanel token={token} locale={locale} />}`.

- [ ] **Step 7: Bump version and verify**

`dashboard/package.json` version → `0.3.0`. Run:

```bash
cd dashboard && npm run test && npx tsc && npm run build
```

Expected: all three succeed.

- [ ] **Step 8: Commit**

```bash
git add -A dashboard
git commit -m "feat(dashboard)!: API keys admin panel; remove WRC demo login"
```

---

### Task 7: Deploy guard against suppression-rule changes

**Files:**
- Modify: `deploy/aws/src/glow_deploy/github_api.py` (`SUPPRESSION_RULES_PATH`, `suppression_rules_changed`)
- Modify: `deploy/aws/src/glow_deploy/core.py` (`check_suppression_rules`, called in `update`)
- Modify: `deploy/aws/pyproject.toml` (version `0.0.4`)
- Test: `deploy/aws/tests/test_github_api.py`, `deploy/aws/tests/test_core.py`

**Interfaces:**
- Consumes: `core.snapshot_source_tags(instance_id, region, session) -> dict` (has `GitCommit` when the instance is tagged); `_is_demo(outputs.get("demo_mode"))`; `write_line`; `DeployError`.
- Produces:
  - `github_api.SUPPRESSION_RULES_PATH = "api/src/glow_api/suppression.yaml"`
  - `github_api.suppression_rules_changed(repo_url: str, from_ref: str, to_ref: str, timeout: float = 10.0) -> bool` (never raises; errors → True)
  - `core.check_suppression_rules(config: Config, instance_id: str, demo: bool) -> None` (raises `DeployError` on refusal)

- [ ] **Step 1: Write the failing tests (github_api)**

Add to `tests/test_github_api.py`. Read the file's existing `_FakeClient` / `_install_fake_responses` helpers first and use them. The fake must return a different `sha` per `ref` query param:

```python
def test_rules_changed_compares_blob_shas(monkeypatch):
    _install_rules_responses(monkeypatch, {"v1": "aaa", "v2": "aaa", "v3": "bbb"})
    url = "https://github.com/OxWRC/glow.git"
    assert github_api.suppression_rules_changed(url, "v1", "v2") is False
    assert github_api.suppression_rules_changed(url, "v1", "v3") is True


def test_rules_added_or_removed_counts_as_changed(monkeypatch):
    _install_rules_responses(monkeypatch, {"v1": None, "v2": "aaa"})
    url = "https://github.com/OxWRC/glow.git"
    assert github_api.suppression_rules_changed(url, "v1", "v2") is True
    assert github_api.suppression_rules_changed(url, "v1", "v1") is False


def test_rules_changed_fails_closed_when_refs_unknown(monkeypatch):
    # Every call 404s: refs (or repo) invisible. Must not read as "both absent".
    _install_rules_responses(monkeypatch, {}, known_refs=set())
    url = "https://github.com/OxWRC/glow.git"
    assert github_api.suppression_rules_changed(url, "a" * 40, "b" * 40) is True


def test_rules_changed_fails_closed_on_error(monkeypatch):
    def boom(**kwargs):
        raise RuntimeError("network down")

    monkeypatch.setattr(github_api.httpx, "Client", boom)
    assert github_api.suppression_rules_changed("https://github.com/o/r", "a", "b") is True
```

`_install_rules_responses(monkeypatch, shas_by_ref, known_refs=None)` is a helper in the test file. It fakes `httpx.Client` so that:
- `get(f"/repos/OxWRC/glow/commits/{r}")` returns 200 if `r` is in `known_refs`, else 404. `known_refs` defaults to `set(shas_by_ref)`.
- `get(f"/repos/OxWRC/glow/contents/{SUPPRESSION_RULES_PATH}", params={"ref": r})` returns 200 `{"sha": shas_by_ref[r]}`, or 404 when the value is `None` or `r` is absent.

- [ ] **Step 2: Write the failing tests (core)**

Add to `tests/test_core.py`, using the existing `_update_stubs(monkeypatch, outputs, calls)` helper. Add to that helper a default stub `monkeypatch.setattr(core.github_api, "suppression_rules_changed", lambda *a, **k: False)`, and change its `snapshot_source_tags` stub to return `{"InstanceId": "i-src", "GitCommit": "c" * 40}`:

```python
def test_update_refuses_rule_change_on_live_deployment(monkeypatch):
    calls = []
    _update_stubs(monkeypatch, {"runner_instance_id": "i-1"}, calls)
    monkeypatch.setattr(
        core.github_api, "suppression_rules_changed", lambda *a, **k: True
    )
    snapshots = []
    monkeypatch.setattr(core, "create_snapshot", lambda *a, **k: snapshots.append(a))
    with pytest.raises(DeployError, match="suppression"):
        core.update(_make_config())
    assert calls == []  # userdata never re-run
    assert snapshots == []


def test_update_refuses_rule_change_even_in_dry_run(monkeypatch):
    _update_stubs(monkeypatch, {"runner_instance_id": "i-1"}, [])
    monkeypatch.setattr(
        core.github_api, "suppression_rules_changed", lambda *a, **k: True
    )
    with pytest.raises(DeployError, match="suppression"):
        core.update(_make_config(dry_run=True))


def test_update_refuses_when_running_commit_unknown(monkeypatch):
    _update_stubs(monkeypatch, {"runner_instance_id": "i-1"}, [])
    monkeypatch.setattr(
        core, "snapshot_source_tags", lambda *a, **k: {"InstanceId": "i-src"}
    )
    with pytest.raises(DeployError, match="suppression"):
        core.update(_make_config())


def test_update_allows_rule_change_on_demo_with_note(monkeypatch, capsys):
    calls = []
    _update_stubs(monkeypatch, {"runner_instance_id": "i-1", "demo_mode": True}, calls)
    monkeypatch.setattr(
        core.github_api, "suppression_rules_changed", lambda *a, **k: True
    )
    lines = []
    monkeypatch.setattr(core, "write_line", lambda line: lines.append(line))
    core.update(_make_config())
    assert len(calls) == 1
    assert any("would be refused if demo mode were off" in line for line in lines)


def test_update_proceeds_when_rules_unchanged(monkeypatch):
    calls = []
    _update_stubs(monkeypatch, {"runner_instance_id": "i-1"}, calls)
    compared = []
    monkeypatch.setattr(
        core.github_api,
        "suppression_rules_changed",
        lambda repo, from_ref, to_ref: compared.append((from_ref, to_ref)) or False,
    )
    core.update(_make_config())
    assert compared == [("c" * 40, "deadbeef" * 5)]
    assert len(calls) == 1
```

(If `write_line` is used through a contextvar sink rather than as a plain module function, capture output the way the existing tests that assert on `write_line` text do.)

- [ ] **Step 3: Run to verify failure**

Run: `cd deploy/aws && uv run pytest tests/test_github_api.py tests/test_core.py -q`
Expected: the new tests fail (`suppression_rules_changed` missing; update not refusing).

- [ ] **Step 4: Implement `suppression_rules_changed`**

```python
SUPPRESSION_RULES_PATH = "api/src/glow_api/suppression.yaml"


def _rules_blob_sha(client: httpx.Client, owner: str, repo: str, ref: str) -> str | None:
    """Blob SHA of the rules file at ref, or None if the file is absent there.

    A contents-404 only means "absent" once the ref itself is confirmed to
    exist; otherwise (unknown ref, invisible repo) raise so the caller fails
    closed.
    """
    client.get(f"/repos/{owner}/{repo}/commits/{ref}").raise_for_status()
    response = client.get(
        f"/repos/{owner}/{repo}/contents/{SUPPRESSION_RULES_PATH}",
        params={"ref": ref},
    )
    if response.status_code == 404:
        return None
    response.raise_for_status()
    return response.json()["sha"]


def suppression_rules_changed(
    repo_url: str, from_ref: str, to_ref: str, timeout: float = 10.0
) -> bool:
    """Whether the suppression rules file differs between two refs.

    Compares git blob SHAs (no diff-size limits). Fails closed: any lookup
    error counts as changed, since a wrong "unchanged" could release the same
    data under two coarsenings.
    """
    try:
        owner, repo = _parse_owner_repo(repo_url)
        headers = {"Accept": "application/vnd.github+json"}
        with httpx.Client(
            base_url=_GITHUB_API, headers=headers, timeout=timeout
        ) as client:
            return _rules_blob_sha(client, owner, repo, from_ref) != _rules_blob_sha(
                client, owner, repo, to_ref
            )
    except Exception:
        return True
```

- [ ] **Step 5: Implement the guard in `core.py`**

```python
def check_suppression_rules(config: Config, instance_id: str, demo: bool) -> None:
    """Refuse updates that change the suppression rules on a live deployment.

    The same dataset must never be releasable under two coarsenings, so rule
    changes need a fresh deployment. Demo deployments hold fictional data and
    are allowed through with a note.
    """
    running = snapshot_source_tags(instance_id, config.aws_region, config.session).get(
        "GitCommit"
    )
    changed = running is None or github_api.suppression_rules_changed(
        config.git_repo_url, running, config.git_commit
    )
    if not changed:
        return
    if not demo:
        raise DeployError(
            f"This update changes {github_api.SUPPRESSION_RULES_PATH} (or the running "
            "version couldn't be determined). Suppression rules can't change on a "
            "live deployment: provision a new deployment instead."
        )
    write_line(
        "[deploy] Note: this update changes suppression rules. It would be "
        "refused if demo mode were off."
    )
```

In `update()`, directly after `instance_id = outputs["runner_instance_id"]` and **before** `if config.dry_run:`, add:

```python
    check_suppression_rules(config, instance_id, _is_demo(outputs.get("demo_mode")))
```

Also, in `provision()`, next to the existing "Restoring data from a snapshot is not yet supported" `DeployError`, add a comment: `# When restore is implemented, run the suppression-rules check against the snapshot's GitCommit tag (as check_suppression_rules does for updates), or a restore could re-release old data under new rules.`

- [ ] **Step 6: Fix existing update tests**

Run `cd deploy/aws && uv run pytest -q`. Existing `update` tests that don't go through `_update_stubs` will now fail, because their `snapshot_source_tags` stub has no `GitCommit` or because they hit the network. In each one, add `monkeypatch.setattr(core, "check_suppression_rules", lambda *a, **k: None)`. Don't weaken the new tests. Check the GUI route tests (`tests/gui/test_routes.py`) too. They stub `core.update` entirely, so they should be unaffected.

- [ ] **Step 7: Bump version, verify, commit**

`deploy/aws/pyproject.toml` version → `0.0.4`. Run `cd deploy/aws && uv run pytest -q && uv run ruff format src tests && uv run ruff check src tests`.

```bash
git add -A deploy/aws
git commit -m "feat(deploy): refuse updates that change suppression rules on live deployments"
```

---

### Task 8: Docs and final verification

**Files:**
- Modify: `README.md` (Admin CLI section: the `api-keys` commands; a short "Pseudonymous data export" section covering `GET /export` with `X-API-Key`, response fields, the fact that IDs change whenever data changes or the API restarts, and that rules live in `api/src/glow_api/suppression.yaml` and can't change on live deployments)
- Modify: `DEPLOYMENT.md` (one paragraph: updates that change the suppression rules are refused on non-demo deployments; re-provision instead)

- [ ] **Step 1: Write the docs** as above. Keep them short and factual, with no history.

- [ ] **Step 2: Full verification**

```bash
cd api && uv run pytest -q && uv run ruff format --check src tests && uv run ruff check src tests
cd ../dashboard && npm run test && npx tsc && npm run build
cd ../deploy/aws && uv run pytest -q
cd ../.. && grep -rni "is_wrc\|require_wrc\|/wrc/" api/src api/tests dashboard/src deploy/aws/src README.md DEPLOYMENT.md
```

Expected: all green; the final grep returns nothing.

- [ ] **Step 3: Smoke-test on real-shaped data**

The pytest fixture skips ODK-shaped frames (no `__xmlFormId`/`createdAt`, no namespaced columns), so run the real stack:

```bash
cd /home/matt/oxrse/glow/glow
docker compose up -d --build api          # api only; pyyaml is new. Don't restart the dashboard.
docker compose exec api glow-api api-keys create --name smoke   # last line = key
curl -s -H "X-API-Key: <key>" http://localhost:8000/export | python3 -c 'import json,sys; b=json.load(sys.stdin); print(b["suppressed"], b["min_n"], b["coarsening"], len(b["rows"])); print(sorted(b["rows"][0]) if b["rows"] else [])'
docker compose exec api glow-api api-keys revoke <id>
```

(Check `compose.yml`/`compose.override.yml` for the real service name and API port.) Expected: HTTP 200 (a 500 naming columns means `suppression.yaml` misses a real demographic column: add it with a hierarchy, re-run). Check the column list contains no raw `uid`/`school`/`class`, timestamps, or instance IDs. Record the `coarsening` levels in the final report; the user needs them for client sign-off.

- [ ] **Step 4: Commit**

```bash
git add README.md DEPLOYMENT.md
git commit -m "docs: pseudonymous data export, API key CLI, suppression-rule deploy guard"
```
