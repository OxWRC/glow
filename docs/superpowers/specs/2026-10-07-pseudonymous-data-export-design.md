# Pseudonymous Data Export

The WRC needs the full GLOW dataset for analysis, in a form where individuals are not identifiable. This adds one key-authenticated export endpoint that returns the entire dataset, after coarsening-hierarchy suppression and with salted-hash IDs. It also removes the WRC user role, which existed only to reach this endpoint.

## 1. Roles, keys, audit

### Remove the WRC role

Delete: `User.is_wrc` (Alembic migration drops the column), `require_wrc`, `routers/wrc.py` (`/wrc/ping`, `/wrc/keys*`), CLI `--wrc` / `--wrc/--no-wrc` flags, the WRC dev-login button and `login.devWrc` string, the `wrc` role in `/demo/login`, `is_wrc` in admin user listings, and the related tests and fixtures (`wrc_user`, `wrc_client`). The `is_wrc` → clear-schools logic in `update_user` goes too.

This is a breaking change for the API and the dashboard: bump minor (API 0.2.0 → 0.3.0, dashboard 0.2.1 → 0.3.0).

### API keys

The keys are admin-issued and not owned by any user. Every key has the single purpose `pseudonymous_data_export`. There is no scope column. Add one when a second key type exists.

`api_keys` table (migration alters the existing one):

| column | notes |
|---|---|
| id, name, prefix, key_hash, created_at, expires_at, revoked_at, last_used_at | as today |
| created_by_user_id | FK users.id, nullable (CLI-created keys have no user) |
| use_count | int, default 0; incremented with last_used_at on each successful export |

`user_id` is dropped. Existing rows are deleted by the migration. They belonged to WRC users and can't be reassigned.

Key format, hashing, view-once display and the 1–365 day expiry bounds are unchanged (`api_keys.py`, `ApiKeyCreate`).

`require_api_key` (in `auth.py`) is the only dependency that accepts `X-API-Key`. It is used only on `GET /export`. Key management routes use the existing admin JWT dependency, so **a key can never create, list or revoke keys**.

### Admin API

- `POST /admin/api-keys` `{name, expires_in_days?}` → 201 `ApiKeyCreated` (raw key, once)
- `GET /admin/api-keys` → `ApiKeyRead[]` (id, name, prefix, created_by username, created_at, expires_at, revoked_at, last_used_at, use_count)
- `DELETE /admin/api-keys/{id}` → 204, sets `revoked_at`; 404 if unknown

### CLI

New `glow-api api-keys` group:
- `create --name X [--expires-in-days N]` prints the raw key once
- `list`
- `revoke ID`

### Dashboard admin

An "API keys" section on `AdminPage`:
- A create form (name, expiry days). The raw key is shown once in a `<dialog>` with a copy button and a "you won't see this again" note.
- A table of keys: name, prefix, created by, created, expires, last used, use count, status (active/expired/revoked).
- A revoke button per active key, confirmed through a `<dialog>`.

All strings go through i18n. There are Storybook stories and interaction tests for create, the reveal-once dialog, the list states and revoke. MSW handlers match the API shapes exactly.

### Audit

Add to `AUDIT_ROUTES`: `POST /admin/api-keys`, `DELETE /admin/api-keys/{key_id}`, `GET /export`. Export request log lines carry `api_key_id` (set on the request context by `require_api_key`), so each export is attributable to a key. The CLI create/revoke commands call `audit.write_audit_line` directly with `{"actor": "cli", "action": ..., "api_key_id": ...}`, because they don't go through the HTTP middleware.

## 2. Export

### Endpoint

`GET /export`, `X-API-Key` required. 401 if the key is missing, unknown, revoked or expired. No query parameters: always the whole dataset.

Response:

```json
{
  "dataset_version": "<content hash of the DataStore frame>",
  "rules_sha256": "<sha256 of api/src/glow_api/suppression.yaml>",
  "min_n": 5,
  "generated_at": "<iso8601>",
  "suppressed": false,
  "suppressed_periods": ["2026-W03"],
  "coarsening": {"ethnicity": 1, "school": 0},
  "rows": [{"student_id": "…", "school_id": "…", "class_id": "…", "period_id": "…", "d_ethnicity": "White", "…": 3}]
}
```

`suppressed_periods` lists every period dropped because it couldn't clear `min_n` on its own, even when the rest of the release ships fine (see Suppression, below). If no period can ever clear `min_n`, the response is 200 with `suppressed: true`, `rows: []`, and `suppressed_periods` naming every period in the dataset.

### Column allowlist

The output contains only:
1. hashed IDs: `uid` → `student_id`, `school` → `school_id`, `class` → `class_id`
2. `period_id`
3. every column listed in the rules file's `dimensions` (coarsened)
4. the DataStore's numerical whitelist (the `DATA_PREFIXES` data columns)

Everything else is dropped (timestamps, instance IDs, submitter, form metadata).

**Fail-closed check:** if the frame contains a demographic-looking column (any `DATA_DEMOGRAPHIC_PREFIXES` column, `yearGroup`, `sex`, `ethnicity`, or anything else in the categorical whitelist) that is not in `dimensions`, or `school`/`class` are present but not in `dimensions`, the export returns 500 and logs the offending column. It never releases that column raw.

### Suppression

`api/src/glow_api/suppression.yaml` uses the format in `2026-09-07-coarsening-hierarchy-suppression-design.md` (`dimensions`, `hierarchies`, `escalation`). The new module `glow_api/suppression.py` ports `glow-suppressor/src/engine.ts`:

- `load_rules(path) -> Rules` validates that every escalation name is in `dimensions`, that no dimension escalates more often than it has levels, and that every regex compiles. Raises on invalid config. The API loads the file at startup and fails to start if it's invalid.
- `apply_level(value, levels, n) -> str` stringifies the value, walks levels 1..n, takes the first rule that matches (case-insensitive, whole value), and passes the value through unchanged if nothing matches.
- `suppress(df, rules, min_n) -> (df | None, coarsening, suppressed_periods)` — see below for the per-period escalation walk.

The cross-tab counts students (distinct `uid`), not rows. `period_id` joins every combination but is never itself coarsened, so each released per-period cell covers at least `min_n` students, matching `/query`'s per-period rule — but unlike a single global cross-tab check, a period's smallest cell is evaluated **independently of every other period**: escalating a dimension (merging categories) only ever grows a period's cell sizes, so the set of periods that clear `min_n` only grows as the shared escalation level advances. One sparse period (e.g. a collection still in progress) therefore can't exhaust the whole escalation ladder and suppress periods that were already fine on their own. Instead: the engine first walks the full escalation ladder once to find the maximum set of periods recoverable at all (the final, fully-escalated level), then re-walks from level 0 only until that same set of periods clears — usually only a few steps — and releases exactly those periods, all coarsened to that one shared level (periods never get their own independent coarsening; the same rules apply to all of them). Periods outside that set are dropped and listed in the response's `suppressed_periods`, even when the rest of the release isn't suppressed. The threshold is a required top-level `min_n` (positive int) in the rules file, not an env setting, so changing it is a rules change covered by `rules_sha256` and the deploy guard. `/query` keeps `settings.MIN_N`.

The checked-in `suppression.yaml` is a first draft covering the current demographic columns (school, class, yearGroup, sex, ethnicity, age, city, country, gender identity, sexual orientation) and needs client sign-off before production use.

### Pseudonymisation

`student_id`, `school_id` and `class_id` are `sha256(salt + column_name + ":" + value)`, hex, truncated to 16 characters. `class_id` hashes `school + class` so identical class names in different schools don't collide.

The salt is `secrets.token_bytes(32)`, generated per build and held only in memory. It is never logged or persisted.

### Cache

`ExportCache` holds a single entry `(dataset_version, payload)` behind a lock. When a request arrives:
- If a content hash of the DataStore frame (`pd.util.hash_pandas_object`) matches the cached version, serve the cached payload.
- Otherwise, rebuild with a fresh salt.

Concurrent requests during a rebuild wait for that build. An API restart empties the cache, so the next export uses a new salt. IDs therefore never match across dataset versions or restarts.

### Known risk: differencing across repeated exports (flagged, not solved here)

Each export is suppressed independently against the dataset at that moment — nothing compares a new release to what was previously released. IDs are re-salted on every rebuild, so a row in one export can't be linked to a row in another by ID, but the coarsened dimension values and `period_id` mean the same thing across calls: diffing two exports' row counts for the same (school, coarsened dimensions, period) can still isolate a single student who was added or changed between calls, the same way it always could from any two suppressed aggregates taken before/after an event. `suppressed_periods` adds a coarser, period-level version of the same signal (a period flipping from suppressed to released between calls). Not designed here; flagging so it isn't lost. Mitigating it would mean rate-limiting or otherwise coordinating repeated exports, or pinning suppression decisions to a snapshot that advances on a slower cadence than requests can be made.

Accepted for now because:
- it's only actionable against whatever changed since the last export, so in practice it bears almost entirely on the current, still-filling-up period — closed historical periods aren't being added to and so aren't diffable;
- within that current period, submissions are typically administered to a whole class/cohort in one sitting rather than trickling in one student at a time, which narrows the window where a diff would catch just one student's data appearing rather than several at once;
- `/export` is audit-tier (`AUDIT_ROUTES`), durably logged with the calling key's id and timestamp beyond the 14-day CloudWatch retention, so a pattern of repeated exports timed to catch small changes is reviewable after the fact;
- export keys are admin-issued to a named purpose, not self-serve, so holders are semi-trusted by construction;
- those holders (the WRC) are external researchers, not people with an existing relationship to individual schools or students that repeated-export disambiguation would let them exploit.

## 3. Deploy guard

The rules can't change on a live (non-demo) deployment, so the same dataset can't be released under two different coarsenings.

`glow_deploy/github_api.py`: `suppression_rules_changed(repo_url, from_ref, to_ref) -> bool` compares the git blob SHA of `api/src/glow_api/suppression.yaml` at each ref (GitHub contents API). A missing file counts as "absent" only after the ref is confirmed to exist (`/commits/{ref}` returns 200). Any other failure returns True (fail closed).

`core.update`, after reading Terraform outputs and before its dry-run early return and the pre-update snapshot:
1. The running commit is the instance's `GitCommit` tag (`snapshot_source_tags`). If it's missing, treat the rules as changed.
2. If the rules changed and the deployment is not demo (`outputs["demo_mode"]`): abort with a `DeployError` saying suppression rules can't change on a live deployment and that a new deployment should be provisioned. Nothing on the instance is touched.
3. If the rules changed and the deployment is demo: print "Note: this update changes suppression rules. It would be refused if demo mode were off." and continue.

Snapshot restore isn't implemented yet (provision refuses it). A comment marks that it must apply the same check against the snapshot's `GitCommit` tag once it is.

Because the check is in `core.update` (and runs before its dry-run early return), the CLI and the GUI both go through it. The GUI's update "plan" step is already a dry-run `core.update` job, so the refusal or the demo note appears in the plan job's output before the user applies. The update/upgrade classification in `versions.py` is unchanged.

## Testing

API (pytest, TDD):
- suppression engine:
  - rule matching (literal/regex, case, anchoring, passthrough)
  - chained levels
  - config validation errors
  - escalation loop: passes at level 0, passes after coarsening, exhausts and suppresses
  - zero groups ignored
  - students counted, not rows
- export:
  - key auth (missing/revoked/expired/valid)
  - JWT not accepted
  - allowlist drops other columns
  - fail-closed on an unlisted demographic column
  - IDs hashed and consistent within one payload
  - cache hit on the same version
  - new salt (different IDs) after a version change
  - `use_count` / `last_used_at` updated on success only (not on 500/503)
  - suppressed payload shape
- admin key routes:
  - admin-only
  - API key rejected
  - create/list/revoke
- audit: export and key routes appear in `AUDIT_ROUTES`; CLI writes audit lines
- CLI: `api-keys create/list/revoke`
- WRC removal: `/wrc/*` returns 404; `is_wrc` gone from the user payloads

Deploy (pytest):
- `suppression_rules_changed`: changed, unchanged, API error → treated as changed
- `core.update`: refuses on non-demo when changed (no snapshot taken); continues with the note on demo; continues when unchanged

Dashboard: stories and interaction tests as above; `npm run test`, `npx tsc`, `npm run build`.
