# App Portability (API + Dashboard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove every AWS dependency from the API and dashboard: generic OIDC login with email-based user linking, filesystem vintages, and `glow-api config check` / `suppression-hash` commands for `glowctl`.

**Architecture:** API verifies OIDC ID tokens via the issuer's discovery document + JWKS. Users are pre-registered by email; first sign-in links the token's `sub` when `email_verified` is true. Vintages move from S3 to a directory. Dashboard discovers authorize/token/end-session endpoints from the issuer.

**Tech Stack:** Python 3.12, FastAPI, SQLAlchemy/Alembic, PyJWT, click, pytest; React/TypeScript/Vite, Vitest, Storybook/MSW.

**Spec:** `docs/superpowers/specs/2026-10-20-portable-core-deployment-design.md` (sections "Login (bring your own OIDC)", "Vintages", "Config validation", "Updates" step 2)

## Global Constraints

- Repo `/home/matt/oxrse/glow/glow`, commit directly to `main`. Follow `AGENTS.md` (TDD, ruff format, remove unused imports/orphaned functions, dashboard a11y/i18n, Storybook DoD).
- No backwards compatibility needed (pre-alpha); breaking changes bump minor: API `0.4.0` → `0.5.0`, dashboard `0.3.2` → `0.4.0` (Task 7 bumps both).
- API settings (env prefix `GLOW_`): `OIDC_ISSUER: Optional[str]`, `OIDC_CLIENT_ID: Optional[str]`, `VINTAGES_DIR: Optional[str]`. Remove `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_REGION`, `VINTAGES_S3_BUCKET`, `AWS_REGION`.
- Dashboard runtime config keys: `PUBLIC_OIDC_ISSUER`, `PUBLIC_OIDC_CLIENT_ID` (replace `PUBLIC_COGNITO_DOMAIN`, `PUBLIC_COGNITO_CLIENT_ID`, `PUBLIC_COGNITO_REGION`).
- Linking rule (exact): token `email` (lower-cased, stripped) equals an existing user's `email`, that user's `oidc_sub` is NULL, and token `email_verified` is `True` or the string `"true"`. Otherwise no link. GLOW never auto-creates users.
- Emails stored lower-cased and stripped; valid iff they match `^[^@\s]+@[^@\s]+\.[^@\s]+$`. No new dependency for email validation.
- Accepted signing algorithms for OIDC tokens: `["RS256", "ES256"]` only.
- `boto3` and `moto` removed from `api/pyproject.toml`; no `cognito`/`Cognito`/`COGNITO`/`s3`/`boto` identifiers left in `api/src`, `api/tests`, `dashboard/src`, `dashboard/docker`, `compose*.yml` (alembic history files excepted).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Test commands: API `cd api && TZ=Europe/London uv run pytest -q` (sandbox TZ=BST-1 breaks tzlocal) (format `uv run ruff format --check src tests`); dashboard `cd dashboard && npm run test && npx tsc && npm run build`.

## Review Focus

- A token whose email matches a pre-registered user but lacks `email_verified` (Entra ID omits it by default) must get "no access", never a link — tested in Task 2.
- Email case/whitespace differences (`" Teacher@School.org"` vs `teacher@school.org`) must still link — tested in Task 2.
- A second identity (different `sub`) presenting an already-linked user's email must not relink or log in as that user — tested in Task 2.
- Issuer unreachable at API startup must not crash the API; discovery is fetched lazily and auth fails closed with 401 until reachable — tested in Task 1.
- A vintage cut that dies mid-write must never become the "latest" vintage — tested in Task 4.

---

### Task 1: Generic OIDC token verifier

**Files:**
- Modify: `api/src/glow_api/settings.py`, `api/src/glow_api/auth.py:1-100`, `compose.yml` (api env: replace `GLOW_COGNITO_*` passthroughs with `GLOW_OIDC_ISSUER: ${GLOW_OIDC_ISSUER}`, `GLOW_OIDC_CLIENT_ID: ${GLOW_OIDC_CLIENT_ID}`, keeping the existing comment's reasoning)
- Test: `api/tests/test_auth_verifier.py` (rewrite Cognito parts), `api/tests/conftest.py` if it references Cognito

**Interfaces:**
- Produces: `class _OidcVerifier(issuer: str, client_id: str)` with `decode(token: str) -> dict[str, Any]`; `_build_verifier() -> _OidcVerifier | _DevVerifier`; `Settings.validate_auth_config()` (same name, new rules); module-level `verifier` unchanged.

- [ ] **Step 1: Write failing tests** in `test_auth_verifier.py` (self-signed RSA key, discovery + JWKS fetch monkeypatched; no network):
  - `test_accepts_validly_signed_id_token` — claims `iss=TEST_ISSUER`, `aud=TEST_CLIENT_ID` decode.
  - `test_rejects_wrong_audience`, `test_rejects_wrong_issuer`, `test_rejects_untrusted_key`, `test_rejects_expired_token`.
  - `test_rejects_hs256_token_signed_with_public_key` and `test_rejects_alg_none` — `jwt.PyJWTError` raised.
  - `test_discovery_is_lazy` — constructing `_OidcVerifier` performs no HTTP call (fetch spy call count 0).
  - `test_discovery_failure_raises_pyjwt_error_and_retries` — first decode with failing fetch raises `jwt.PyJWTError` (so callers return 401); a later decode after fetch recovers succeeds.
  - `test_discovery_issuer_mismatch_rejected` — discovery doc `issuer` ≠ configured issuer → `jwt.PyJWTError`.
  - Config: `test_issuer_and_demo_mode_both_set_raises`, `test_issuer_without_client_id_raises`, `test_issuer_must_be_https` (`http://idp.example` raises `RuntimeError`), `test_no_issuer_and_demo_off_refuses_to_start`, `test_issuer_with_client_id_builds_oidc_verifier`. Keep the existing `_DevVerifier` tests.

- [ ] **Step 2: Run** `cd api && uv run pytest tests/test_auth_verifier.py -q` — Expected: FAIL (`_OidcVerifier` missing).

- [ ] **Step 3: Implement.** Settings fields per Global Constraints. `validate_auth_config` raises `RuntimeError` for: demo + issuer both set; issuer without client id; issuer not starting `https://`. `_OidcVerifier` fetches `<issuer stripped of trailing />/.well-known/openid-configuration` with `requests` (timeout 5s) on first `decode`, caches the doc, builds `jwt.PyJWKClient(doc["jwks_uri"])`; wraps fetch failures in `jwt.PyJWTError` and retries on the next call; decodes with `algorithms=["RS256","ES256"]`, `issuer=issuer`, `audience=client_id`. Remove `_CognitoVerifier`; update the module docstring.

- [ ] **Step 4: Run** the test file — Expected: PASS. Then `uv run pytest -q` — anything failing only because of Cognito-named settings in other tests is fixed here (rename to OIDC); identity-linking failures belong to Task 2 and may remain only if they are `cognito:username`/`cognito_sub` related — list them in the report.

- [ ] **Step 5: Commit** `feat(api): verify tokens against any OIDC issuer`.

### Task 2: Email-based identity linking

**Files:**
- Create: `api/alembic/versions/<rev>_oidc_sub_and_unique_email.py` (rename `users.cognito_sub` → `oidc_sub`; lower-case existing emails; unique constraint on `users.email`; use `batch_alter_table` for SQLite)
- Modify: `api/src/glow_api/metadata_models.py:72`, `api/src/glow_api/database.py:109-160` (rename `cognito_sub` params/columns to `oidc_sub`; add lookup by email), `api/src/glow_api/auth.py` (single resolver used by `_authenticate_token`, `get_optional_school_user`, and `routers/me.py`), `api/src/glow_api/routers/me.py`, `api/src/glow_api/routers/demo.py:83` (mint `{"sub", "email"}` only)
- Test: `api/tests/test_identity_linking.py` (new), update `api/tests/test_demo_login.py`, `api/tests/test_database.py`

**Interfaces:**
- Consumes: Task 1 `verifier.decode`.
- Produces: `resolve_user(db: Session, claims: dict[str, Any]) -> User | None` in `auth.py` — returns the active linked user, linking first if the rule in Global Constraints holds; `None` otherwise. `get_user_by_sub(db, oidc_sub)`, `upsert_user_by_sub(db, oidc_sub, ...)`, `get_unlinked_user_by_email(db, email: str) -> User | None` in `database.py`. `create_user(..., email: str | None = None)` gains the `email` parameter here (stored normalised) so Task 2's tests can pre-register users; Task 3 builds on it. `/me` returns **403** `{"detail": "no_access"}` when the token verifies but `resolve_user` returns `None`; 401 stays for invalid tokens.

- [ ] **Step 1: Write failing tests** in `test_identity_linking.py` (dev verifier tokens via `create_access_token`, which carries arbitrary claims):
  - `test_first_login_links_preregistered_email` — user created with email `teacher@school.org`, token `{sub:"s1", email:"teacher@school.org", email_verified:True}` → `/me` 200, row's `oidc_sub == "s1"`.
  - `test_email_verified_string_true_links` — `email_verified: "true"` links.
  - `test_unverified_email_is_no_access` — `email_verified` missing → `/me` 403 `no_access`, row still unlinked; same for `False`.
  - `test_email_match_is_case_and_space_insensitive` — token email `" Teacher@School.org"` links.
  - `test_unknown_email_is_no_access_and_creates_nothing` — user count unchanged.
  - `test_second_sub_with_linked_email_is_no_access` — after `s1` linked, token `{sub:"s2", same email, verified}` → 403, `oidc_sub` still `s1`.
  - `test_linked_user_found_by_sub_even_if_email_changes` — `{sub:"s1", email:"new@x.org"}` → 200.
  - `test_inactive_user_is_rejected` — 403 on `/me` for inactive linked user.
  - `test_school_scoped_query_uses_same_resolver` — a pre-registered, verified first token on a school-scoped endpoint links and is authorised exactly like `/me`.

- [ ] **Step 2: Run** `uv run pytest tests/test_identity_linking.py -q` — Expected: FAIL.

- [ ] **Step 3: Implement** migration, model rename, `get_unlinked_user_by_email`, `resolve_user`; make `/me` and both auth paths call `resolve_user`; in `sync_user_claims` drop the `cognito:username` branch (email sync stays; a colliding email rolls back as today). Demo login token carries `sub` and `email` only.

- [ ] **Step 4: Run** `uv run pytest -q` — Expected: PASS except vintage/S3 and CLI-bootstrap tests owned by Tasks 3–4 (list any in the report).

- [ ] **Step 5: Commit** `feat(api): link pre-registered users by verified email`.

### Task 3: Users created by email (API + CLI)

**Files:**
- Modify: `api/src/glow_api/models.py:21-24` (`UserCreate`: `email: str`, `school_ids`, `is_admin`; validator normalises and checks the regex → 422), `api/src/glow_api/routers/admin.py:78-120` (create sets `username=email`, `email=email`; 409 on existing email), `api/src/glow_api/database.py` (`create_user` already takes `email` from Task 2), `api/src/glow_api/cli.py` (`users create EMAIL [--schools] [--admin]`; remove `--bootstrap`, `--password`, `--permanent-password`, `_get_cognito_client`, `_bootstrap_cognito_user`, `boto3` import; `users update` gains `--admin/--no-admin`)
- Delete: `api/tests/test_cli_bootstrap.py`
- Test: `api/tests/test_cli_users.py` (new or extend existing CLI users tests), admin user-creation tests

**Interfaces:**
- Produces: CLI `glow-api users create <email> [--schools "A,B"] [--admin]`, `glow-api users update <email> [--schools ...] [--active/--inactive] [--admin/--no-admin]`, `glow-api users list`. Plan 4's `glowctl users` calls exactly these.

- [ ] **Step 1: Write failing tests:**
  - `test_admin_create_user_by_email` — POST `/admin/users` `{"email":" New@School.org"}` → 201, `username == email == "new@school.org"`.
  - `test_admin_create_user_rejects_invalid_email` — `"not-an-email"` → 422.
  - `test_admin_create_user_duplicate_email_conflicts` → 409.
  - `test_cli_users_create_by_email` — `CliRunner` → exit 0, row has email, `oidc_sub is None`.
  - `test_cli_users_update_admin_flag` — `--admin` then `--no-admin` toggles `is_admin`.
  - `test_cli_has_no_bootstrap_option` — `users create x@y.org --bootstrap` exits non-zero ("No such option").

- [ ] **Step 2: Run** the new tests — Expected: FAIL.
- [ ] **Step 3: Implement** per Files.
- [ ] **Step 4: Run** `uv run pytest -q` — Expected: PASS except Task 4's vintage tests.
- [ ] **Step 5: Commit** `feat(api): create users by email, drop Cognito bootstrap`.

### Task 4: Filesystem vintages

**Files:**
- Modify: `api/src/glow_api/vintages.py` (replace `s3_client`/`bucket` parameters with `root: Path`; `get_s3_client` → `get_vintages_dir() -> Path` raising `VintageStorageNotConfigured` when `settings.VINTAGES_DIR` unset), `api/src/glow_api/main.py:46-60`, `api/src/glow_api/routers/admin.py:405-421`, `api/src/glow_api/cli.py` (vintage commands), `api/pyproject.toml` (remove `boto3`, `moto[s3]`; run `uv lock`), `compose.yml` (api: `GLOW_VINTAGES_DIR: /var/lib/glow-vintages`, volume `./docker-mount-data/vintages:/var/lib/glow-vintages`; remove S3/AWS env), `compose.test.yml` (remove `s3mock` service, its network and env), `compose.override.yml` (remove the `dev-vintages-s3` env anchor, `s3mock` service/network/depends_on; dev api gets `GLOW_VINTAGES_DIR` like base compose), any other `compose*.yml` mentioning `s3mock`/`S3`
- Test: `api/tests/test_vintages.py`, `test_vintage_pinning.py`, `test_admin_vintages.py`, `test_cli_vintages.py`, `test_export.py`, `test_counts_endpoints.py`, `test_main_lifespan.py`, `conftest.py` (replace moto with `tmp_path`)

**Interfaces:**
- Produces: `cut_vintage(datastore, root: Path, created_by=None) -> VintageInfo`, `list_vintages(root: Path) -> list[VintageInfo]`, `get_latest_vintage_prefix(root: Path) -> Optional[str]`, `load_vintage_frame(prefix: str, root: Path)`, `get_vintages_dir() -> Path` (FastAPI dependency). Layout: `<root>/vintages/<prefix>/frame.parquet` + `meta.json` (prefix format unchanged). Directories created `0o700`, files `0o600`.

- [ ] **Step 1: Write failing tests** (convert existing moto tests to `tmp_path`; keep their assertions) plus:
  - `test_partial_cut_is_never_latest` — simulate a crash after `frame.parquet` is written (monkeypatch the meta write to raise) → `get_latest_vintage_prefix` returns the previous prefix and `list_vintages` excludes the partial one.
  - `test_vintage_files_are_private` — modes `0o700` dir / `0o600` files.
  - `test_unset_vintages_dir_returns_503` — existing 503 behaviour with `VINTAGES_DIR=None`.

- [ ] **Step 2: Run** the vintage tests — Expected: FAIL.

- [ ] **Step 3: Implement.** Atomic publish: write both files into `<root>/vintages/.tmp-<prefix>/`, then `os.rename` to `<root>/vintages/<prefix>/`; listing ignores names starting with `.`. Keep `_LatestPrefixCache`/`VintageCache` behaviour.

- [ ] **Step 4: Run** `uv run pytest -q` — Expected: all PASS. Run `git grep -nEi 'cognito|boto|s3' -- api/src api/tests compose*.yml` — Expected: no output (alembic excluded by path).

- [ ] **Step 5: Commit** `feat(api): store vintages on the filesystem`.

### Task 5: `config check` and `suppression-hash` commands

**Files:**
- Modify: `api/src/glow_api/cli.py`, `api/pyproject.toml` (`[project.scripts] glow-api = "glow_api.cli:main"` if a wrapper is needed)
- Test: `api/tests/test_cli_config.py`

**Interfaces:**
- Produces: `glow-api config check` → exit 0 and prints `Config OK`; on invalid settings exit 1 with one line per problem naming the `GLOW_*` variable, no Python traceback. `glow-api suppression-hash` → prints the lowercase hex SHA-256 of the canonical JSON (`json.dumps(yaml.safe_load(...), sort_keys=True, separators=(',',':'))`) of `glow_api/suppression.yaml` (the packaged file the API loads) — so comment/whitespace edits don't change the hash but any rule change does and exits 0. Plan 4/5's `glowctl` calls both via `docker compose run --rm api ...`.

- [ ] **Step 1: Write failing tests** (run as subprocess `uv run glow-api ...` with a controlled env so import-time settings errors are covered):
  - `test_config_check_ok_in_demo_mode` — env `GLOW_DEMO_MODE=true` → rc 0, stdout `Config OK`.
  - `test_config_check_reports_bad_type` — `GLOW_MIN_N=abc` → rc 1, output contains `GLOW_MIN_N`, `"Traceback"` not in output.
  - `test_config_check_reports_auth_rule` — `GLOW_DEMO_MODE=true GLOW_OIDC_ISSUER=https://idp.example GLOW_OIDC_CLIENT_ID=x` → rc 1, output mentions `GLOW_OIDC_ISSUER`.
  - `test_config_check_requires_auth_when_not_demo` — no issuer, demo off → rc 1.
  - `test_suppression_hash_matches_canonical_rules` — output equals the SHA-256 of the canonical JSON of the parsed packaged file.
  - `test_suppression_hash_ignores_comments` — hashing a copy with an extra comment line gives the same value; changing one rule value gives a different value (test the hashing function directly with temp files).

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** `config check` builds `Settings()` itself and calls `validate_auth_config()`; import-time `Settings()` failures must be caught so the command can format them (e.g. a `main()` that catches `pydantic.ValidationError`, or lazy imports).
- [ ] **Step 4: Run** `uv run pytest -q` — Expected: all PASS.
- [ ] **Step 5: Commit** `feat(api): add config check and suppression-hash commands`.

### Task 6: Dashboard OIDC via discovery

**Files:**
- Create: `dashboard/src/lib/oidc.ts`, `dashboard/src/lib/oidc.test.ts`
- Modify: `dashboard/src/runtimeConfig.ts` (+ test), `dashboard/docker/config.json.template`, `dashboard/src/routes/LoginPage.tsx`, `dashboard/src/routes/AuthCallbackPage.tsx`, `dashboard/src/routes/Layout.tsx` (logout), `dashboard/src/App.tsx:16` comment, `dashboard/src/lib/api.ts` (`CognitoTokens` → `OidcTokens`; `exchangeCodeForToken` posts to the discovered `token_endpoint`; `me()` returns `{kind:"no_access"}` on 403 `no_access`), `dashboard/src/lib/i18n/en.ts` (`login.noAccess`), `compose.yml` (dashboard env `PUBLIC_OIDC_ISSUER: ${GLOW_OIDC_ISSUER}`, `PUBLIC_OIDC_CLIENT_ID: ${GLOW_OIDC_CLIENT_ID}`; remove `PUBLIC_COGNITO_*`), existing tests `oauthCallback.test.tsx`, `Layout.test.tsx`, `runtimeConfig.test.ts`, MSW handlers/stories touching login

**Interfaces:**
- Consumes: Task 2's `/me` 403 `{"detail":"no_access"}`.
- Produces: `RuntimeConfig { apiBase; oidcIssuer; oidcClientId; demoMode }`; `getOidcEndpoints(issuer: string): Promise<{ authorization_endpoint: string; token_endpoint: string; end_session_endpoint?: string }>` (cached per page load); `MeResponse = MeAnonymous | MeAuthenticated | MeNoAccess` with `MeNoAccess { kind: "no_access" }`.

- [ ] **Step 1: Write failing tests:**
  - `oidc.test.ts`: fetches `${issuer}/.well-known/openid-configuration` (trailing `/` on issuer handled), returns the three endpoints, second call doesn't refetch; rejects when the document's `issuer` ≠ configured issuer.
  - `oauthCallback.test.tsx`: code exchange POSTs to the discovered `token_endpoint`; on `/me` 403 `no_access` the page shows the `login.noAccess` text and a sign-out/back link (accessible selectors only).
  - `Layout.test.tsx`: logout navigates to `end_session_endpoint` with `client_id` and `post_logout_redirect_uri=<origin>/<locale>/login` when present; with no `end_session_endpoint` it clears auth and goes to `/<locale>/login`.
  - `runtimeConfig.test.ts`: reads `PUBLIC_OIDC_ISSUER`/`PUBLIC_OIDC_CLIENT_ID`.
- [ ] **Step 2: Run** `cd dashboard && npm run test` — Expected: FAIL.
- [ ] **Step 3: Implement.** Login builds the authorize URL from `authorization_endpoint` (same PKCE/state/locale handling as today, scope `openid email profile`). Config error shown when issuer/client id missing (existing `login.configError`).
- [ ] **Step 4: Run** `npm run test && npx tsc && npm run build` — Expected: PASS. `git grep -ni cognito -- dashboard compose*.yml` — Expected: no output.
- [ ] **Step 5: Commit** `feat(dashboard): sign in with any OIDC provider`.

### Task 7: Dashboard user creation by email + versions

**Files:**
- Modify: `dashboard/src/routes/AdminPage.tsx` (create-user form field becomes an email input, `type="email"`, label via i18n), `dashboard/src/lib/api.ts` (`UserCreate { email; school_ids; is_admin }`), `dashboard/src/lib/i18n/en.ts`, MSW handlers and stories touching `/admin/users` (`src/lib/mocks/*`, `src/stories/**`) so they exactly match the Task 3 API surface, `dashboard/package.json` version `0.4.0`, `api/pyproject.toml` version `0.5.0`
- Test: the AdminPage story interaction test / existing AdminPage tests

- [ ] **Step 1: Write failing test** — AdminPage story/interaction test: typing `teacher@school.org` into the field labelled by the i18n email label and submitting sends `{"email":"teacher@school.org", ...}` (assert via MSW handler capture); an invalid email is blocked by the native `type="email"` constraint (form not submitted).
- [ ] **Step 2: Run** `npm run test` — Expected: FAIL.
- [ ] **Step 3: Implement** per Files.
- [ ] **Step 4: Run** `npm run test && npx tsc && npm run build` and `cd ../api && uv run pytest -q && uv run ruff format --check src tests` — Expected: all PASS.
- [ ] **Step 5: Commit** `feat(dashboard): create users by email; bump versions`.
