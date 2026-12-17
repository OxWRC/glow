# Student Logins Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Apply the product owner's post-review decisions: 4-character school IDs, capped prefixes, per-survey async links with "currently unavailable", and the deferred minors.

**Architecture:** Same stack as `2026-12-17-student-logins.md`. glowctl records link tokens; the API resolves URLs lazily and caches; the dashboard fetches each survey's link separately.

**Spec:** `docs/superpowers/specs/2026-12-17-student-logins-design.md` (see Addendum)

## Global Constraints

- All constraints of `2026-12-17-student-logins.md` still hold, except: **School ID = 3 random + 1 check (4 total)**, replacing 5+1.
- Student ID length stays 6..9; prefix length at most 4.
- The API's ODK account stays Project Viewer. Never widen it.
- Student IDs never reach the API. Link endpoints take only the school ID and form ID.
- No version bump (0.7.0 / 0.6.0 unreleased). Seed dump regeneration stays a user to-do.
- TDD; ruff format; dashboard test/tsc/lint/build; glowctl `go test ./...` (Go is not on the host: use `docker run --rm -v "$PWD":/src -w /src/glowctl -v glowctl-gocache:/root/.cache golang:1.26 go test ./...`).

## Review Focus

1. A student who types their student ID in the school field (or the reverse) gets a clear "invalid" message on `/surveys`, never a survey list.
2. One survey's form not yet registered with Enketo: the other surveys still show working links; that one shows "currently unavailable" with Try again.
3. ODK down entirely: `/surveys` still lists every survey title, each "currently unavailable".
4. A second view within the cache window makes no ODK calls; a failed lookup is retried after the short failure TTL, not on every view.
5. Reserving a prefix beyond the cap returns a clear error and does not insert a row.

---

### Task 1: 4-character school IDs, prefix cap, schools list

**Files:** `api/src/glow_api/database.py` (create_school, reserve_student_id_prefix), `api/src/glow_api/routers/schools.py` (409 on cap), `api/src/glow_api/cli.py` (`schools list` prints odk_school_id), `scripts/odk/check_digit_xform.py` (add `min_len` param; school uses min=max=4), the 4 `odk-forms/*.xml` (regenerate school constraint/nodes for length 4), `scripts/odk/transform_mock_data.py` + `api/src/glow_api/demo_schools.py` (4-char school codes), `api/examples/contracts/*` with school IDs, `dashboard/src/routes/SurveysPage.tsx` (school exactly 4), README/DEPLOYMENT mentions, tests alongside each.

- [ ] Tests first: `create_school` codes match `^[0-9A-Z]{4}$` and `is_valid`; xform school constraint rejects 3 and 5 chars, accepts a valid 4 (extend the existing forms/xform tests; re-run the openrosa-xpath-evaluator spike if it is still runnable, else the Python shape tests); reserving when the next prefix would be 5 chars raises and the endpoint returns 409 `{"detail": "prefixes_exhausted"}` with no row inserted (test by seeding the count, not by inserting 1.7M rows); `schools list` output contains the ID; SurveysPage rejects a 6-char school as invalid.
- [ ] Implement; regenerate dashboard mocks (`npm run generate:examples`) if examples change.
- [ ] Run API pytest, `api/.venv/bin/python -m pytest -q scripts/odk`, dashboard suites.
- [ ] Commit `feat: 4-character school IDs and capped student ID prefixes`.

### Task 2: Per-survey async links

**Files:** `glowctl/internal/odk/publiclinks.go` (+ test; install.go/update.go callers), `api/src/glow_api/odk_client.py`, `api/src/glow_api/routers/surveys.py`, `api/src/glow_api/models.py`, contract examples + `MODEL_MAP`, `dashboard/src/lib/api.ts`, `dashboard/src/routes/SurveysPage.tsx` (+ test, stories), `en.ts`, DEPLOYMENT.md.

Interfaces:
- glowctl `EnsurePublicLinks(ctx, c, token, project, formIDs, path, out) error`: for each form ensure a "GLOW students" link with a token (reuse or create), write `{"<form_id>": {"title": "<form name>", "token": "<token>"}}` atomically. No Enketo polling; drop the `wait`/`publicURL` params. Exercised by an update-path test too (previous gap).
- `GET /surveys?school=` → 200 `{school, surveys: [{form_id, title}]}` for every `SURVEY_FORM_IDS` entry, in order. Title from the links file, else the form_id. No ODK call; 404 `unknown_school` only.
- `GET /surveys/{form_id}/link?school=` → 200 `{form_id, title, url}`; 404 `unknown_school`; 404 `unknown_form` (not in SURVEY_FORM_IDS); 503 `link_unavailable`. URL = `{ODK_PUBLIC_URL}/-/{enketoId}?st={token}`. Token from links file, else (dev, no file) existing live reuse/create. enketoId and title from the live form read (Viewer). Missing enketoId → 503.
- Cache in `ODKClient`: success per form for 1 hour, failure per form for 30 seconds (`shortcut:` comment on the in-memory, per-process limit).
- Dashboard: SurveysPage renders the list as soon as it arrives, one row per survey with its title; each row fetches its link in parallel: loading state, then a Start link (prefill appended as now), or the i18n text "This link is currently unavailable." with a per-row Try again. Remove the whole-page `surveys_unavailable` path.

- [ ] Tests first: Go (no polling; file has title+token; update path writes it); API (list never calls ODK; link success; unknown form; unknown school; missing enketoId → 503; success cached — second call no HTTP; failure cached 30s then retried, using an injectable clock); dashboard (one row unavailable while others link; Try again recovers; ODK-down → all rows unavailable, titles shown; student ID never in any request URL).
- [ ] Implement; update contract examples (remove `surveys.unavailable`, add link examples) and regenerate mocks.
- [ ] DEPLOYMENT: replace the "rerun install if a link is missing" advice — links now resolve on first view.
- [ ] Run all suites incl. glowctl in Docker.
- [ ] Commit `feat: load survey links per survey and show unavailable ones`.

### Task 3: Remaining minors

**Files:** `api/src/glow_api/database.py` (seed_demo), `api/src/glow_api/counts_store.py`, DEPLOYMENT.md, tests.

- [ ] seed_demo creates only planned demo schools (`demo_schools.py`); rows with other codes are left to the unknown-school drop. Test.
- [ ] CountsStore `reapply` race: a reapply must never overwrite a newer combined frame from a concurrent poll (lock or generation counter). Test that a poll landing during reapply wins.
- [ ] DEPLOYMENT step 9 (`vintages cut`): add the demo `-f compose.yml -f compose.demo.yml` note as step 2 has.
- [ ] Run API pytest. Commit `fix: demo seeds planned schools only; counts reapply race; demo note`.
