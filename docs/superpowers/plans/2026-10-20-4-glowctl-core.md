# glowctl Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Go `glowctl` binary that validates `glow.env`, generates secrets, installs the stack (production and demo) from an unpacked release archive, configures ODK and its forms, and offers `status`, `doctor` and `users`.

**Architecture:** Standard-library Go CLI in `glowctl/`. It shells out to `docker compose` through one small `Runner` interface (fakeable in tests) and talks to ODK over HTTP through the local Caddy proxy using the `odk.<domain>` Host/SNI. API-side validation and user management run inside the API image (`glow-api config check`, `glow-api users ...`). Backups/restore/update are Plan 5.

**Tech Stack:** Go (installed toolchain, `go 1.26` in go.mod), stdlib only (`flag`, `net/http`, `os/exec`, `encoding/json`, `crypto/rand`, `crypto/sha256`), `go test`.

**Spec:** `docs/superpowers/specs/2026-10-20-portable-core-deployment-design.md` (sections "Configuration", "Config validation", "`glowctl`", "ODK forms", "ODK accounts", "Login", "Time handling"). Porting notes for the ODK setup: `docs/superpowers/plans/2026-10-20-odk-activation-porting-notes.md`.

## Global Constraints

- Repo `/home/matt/oxrse/glow/glow`, commit directly to `main`; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. TDD for all logic (`go test ./...` from `glowctl/`), `gofmt` clean, `go vet` clean.
- Module: `glowctl/go.mod`, module path `github.com/oxwrc/glow/glowctl`. No third-party Go dependencies.
- Release dir = `--dir` flag, default the directory containing the `glowctl` binary if it contains `compose.yml`, else the working directory. It holds the Plan 3 archive layout: `compose.yml`, `compose.demo.yml`, `glow.env`, `proxy/`, `odk-central/`, `odk-forms/`, `VERSION`.
- Operator config `glow.env` keys (validated by Task 1): `GLOW_DOMAIN` (required, hostname), `GLOW_OIDC_ISSUER` (required unless demo; `https://`), `GLOW_OIDC_CLIENT_ID` (required unless demo), `GLOW_TLS_MODE` (`acme`|`files`|`off`, default `acme`), `GLOW_TLS_CERT_DIR` (required and must contain `fullchain.pem` and `privkey.pem` when `files`), `GLOW_HTTP_PORT`/`GLOW_HTTPS_PORT` (1–65535, defaults 80/443), `GLOW_DEMO_MODE` (`true`|`false`, default `false`), `GLOW_STATE_DIR` (default `/var/lib/glow`), `GLOW_BACKUP_PATH` (required unless demo; existing writable directory), `GLOW_PERIOD_TIMEZONE` (IANA name, default `Europe/London`), `GLOW_ACME_EMAIL` (optional; passed to runtime.env as-is — compose derives the Caddy directive), `GLOW_SMTP_HOST/PORT/SECURE/USER/PASSWORD/FROM` (optional), `GLOW_REGISTRY`/`GLOW_VERSION` (optional overrides, normally from the archive). Unknown keys are an error (catch typos).
- Generated, never typed by operators: `<state>/secrets.env` (mode 0600, created once, never rotated by reruns) holding `GLOW_SECRET_KEY`, `POSTGRES_PASSWORD`, `ODK_POSTGRES_PASSWORD`, `ODK_ADMIN_PASSWORD`, `ODK_API_PASSWORD` — 32 random bytes hex-encoded (URL-safe; the old base64 broke `GLOW_METADATA_DATABASE_URL`).
- Runtime env `<state>/runtime.env` (0600) is regenerated on every command from `glow.env` + `secrets.env` (see porting notes "Runtime env" for the full list; add `GLOW_OIDC_ISSUER`, `GLOW_OIDC_CLIENT_ID`, `GLOW_VINTAGES_DIR=/var/lib/glow-vintages`, `GLOW_PERIOD_TIMEZONE`, `GLOW_STATE_DIR`, `GLOW_VERSION`, `GLOW_REGISTRY`, `GLOW_TLS_*`, ports; `GLOW_CORS_ORIGINS=["https://<d>"]`; `PUBLIC_API_BASE=https://api.<d>`; no Cognito/S3 keys).
- Compose argv (exact): `docker compose --project-name glow --project-directory <release> --env-file <state>/runtime.env -f <release>/compose.yml [-f <release>/compose.demo.yml when demo] <args...>`.
- ODK HTTP: dial `127.0.0.1:<GLOW_HTTPS_PORT>` with TLS SNI and `Host` = `odk.<domain>` (`InsecureSkipVerify: true` — loopback to our own proxy; ACME may not have issued yet), or plain HTTP to `127.0.0.1:<GLOW_HTTP_PORT>` in `off` mode. HTTP client timeout 30s. Use status codes, never body sniffing.
- First admin: `install` takes `--admin-email` or prompts on a TTY (no TTY and no flag → error) for production; it runs `glow-api users create <email> --admin`.
- Output: one line per step `[glowctl] <step>`; errors to stderr; exit 1 on failure. Secrets never printed except where Plan 5 prints the backup key once.

- Carried from Plan 3: (1) runtime.env must set `GLOW_STATE_DIR` and `GLOW_TLS_CERT_DIR` (default `<state>/certs` when not `files`, so Docker never creates a root-owned dir in the release dir); (2) offline bundle contract — a bundle is a directory with `glow-<tag>.tar.gz`, `glow-images-<tag>.tar.gz.part-NN`, `digests.json` (tag ref → digest ref) and `SHA256SUMS`; `install --bundle <dir>` verifies SHA256SUMS, `cat parts | docker load`, and if the compose files' `repo@sha256` refs are missing from the image store, writes `compose.local.yml`-style rewritten copies (or rewrites the release compose files in place) to the tag refs from `digests.json` before `up` (Plan 5's `update --bundle` reuses this — put it in `glowctl/internal/bundle`); (3) `off` TLS mode requires the server to reach its own `https://odk.<domain>` — `doctor` checks it (HTTPS GET with a 5s timeout) and warns.

## Review Focus

- Rerunning `install` on an installed system must be idempotent: no secret rotation, no duplicate ODK users/projects/assignments, forms unchanged → no uploads — tested in Tasks 3–5.
- A typo key in `glow.env` (e.g. `GLOW_DOMIAN`) must be reported, not silently ignored — Task 1.
- An updated form version must actually be published (old script's 409 bug) — Task 4.
- `secrets.env`, `runtime.env` and the forms state file must be 0600 and written atomically (temp + rename) so a crash never leaves a half-written file — Task 2.
- `install` without network access to GHCR but with images already loaded must work (no forced pull) — Task 5 (`--pull=missing` semantics).

---

### Task 1: Module skeleton and `glow.env` validation

**Files:** Create `glowctl/go.mod`, `glowctl/main.go` (subcommand dispatch: `install`, `status`, `doctor`, `users`, `version`; unknown → usage, exit 2), `glowctl/internal/config/config.go`, `glowctl/internal/config/config_test.go`

**Interfaces:**
- Produces: `config.Load(path string) (*Config, error)` parsing `KEY=VALUE` lines (blank lines and `#` comments allowed, optional matching single/double quotes stripped, no interpolation); `(*Config).Validate() []error` (all problems, each naming the key); `Config` fields `Domain, OIDCIssuer, OIDCClientID, TLSMode, TLSCertDir string; HTTPPort, HTTPSPort int; Demo bool; StateDir, BackupPath, PeriodTimezone string; SMTP SMTPConfig; Registry, Version string`.

- [ ] **Step 1: Write failing tests** (table-driven): valid minimal production config; demo config without OIDC/backup passes; each rule in Global Constraints fails with the key named; unknown key `GLOW_DOMIAN` fails naming it; quotes stripped; `#` comments ignored; `GLOW_PERIOD_TIMEZONE=Mars/Base` fails (`time.LoadLocation`); multiple errors all reported.
- [ ] **Step 2: Run** `cd glowctl && go test ./...` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `go test ./... && go vet ./... && gofmt -l .` (empty) — Expected: PASS.
- [ ] **Step 5: Commit** `feat(glowctl): add CLI skeleton and glow.env validation`.

### Task 2: Secrets, runtime env, compose runner

**Files:** Create `glowctl/internal/state/secrets.go`, `glowctl/internal/state/runtimeenv.go`, `glowctl/internal/state/atomic.go`, `glowctl/internal/compose/compose.go`, tests alongside.

**Interfaces:**
- Produces: `state.EnsureSecrets(stateDir string) (Secrets, error)` (create once, 0600, atomic; reread if present; error if present but missing a key); `state.WriteRuntimeEnv(cfg *config.Config, s Secrets, releaseDir, path string) error` (reads `VERSION` from releaseDir); `state.WriteFileAtomic(path string, data []byte, mode os.FileMode) error`; `compose.Runner` interface `{ Run(ctx context.Context, args []string, stdin io.Reader) (stdout string, err error) }`, `compose.New(releaseDir, stateDir string, demo bool) *Compose` with `(*Compose).Argv(args ...string) []string` and `(*Compose).Run(ctx, stdin, args...) (string, error)`; `compose.Exec` real runner using `os/exec`.

- [ ] **Step 1: Write failing tests**: secrets created with 0600 and 64-hex values; second call returns identical values; runtime env contains every key in Global Constraints with expected values for a sample config, no `COGNITO`/`S3` keys, `GLOW_CORS_ORIGINS` JSON unquoted, mode 0600; atomic write leaves no temp files and original intact if rename target dir unwritable; `Argv` exact for prod and demo.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `go test ./... && go vet ./...` — PASS.
- [ ] **Step 5: Commit** `feat(glowctl): generate secrets and runtime env; compose runner`.

### Task 3: ODK client and account/project configuration

**Files:** Create `glowctl/internal/odk/client.go`, `glowctl/internal/odk/configure.go`, tests with `httptest` and a fake `compose.Runner`.

**Interfaces:**
- Consumes: `compose.Runner`/`*Compose`, `config.Config`, `state.Secrets`.
- Produces: `odk.NewClient(cfg *config.Config) *Client` (transport per Global Constraints; `NewClientForBase(baseURL, host string)` for tests); `(*Client).Login(ctx, email, password) (token string, err error)`, `Logout(ctx, token)`, `ProjectByName`, `CreateProject`, `UserByEmail`, `CreateUser`, `HasAssignment`, `Assign` (exact endpoints in porting notes §5); `odk.WaitReady(ctx, c *Client, attempts int, interval time.Duration) error`; `odk.ConfigureProduction(ctx, cmp *compose.Compose, c *Client, adminEmail, adminPw, apiEmail, apiPw string) (projectID int, err error)`; `odk.ConfigureDemo(ctx, cmp, c, ...) error` (project "GLOW Development" must be id 1, Enketo reset SQL verbatim from `git show 6d6048b:deploy/aws/runtime/activate-stack.sh`).
- CLI user ops via compose: `node /usr/odk/lib/bin/cli.js -u <email> user-create|user-set-password|user-promote` with the password on stdin (`compose exec -T odk-service ...`).

- [ ] **Step 1: Write failing tests**: requests carry `Host: odk.<domain>`; login parses token, non-2xx → error with status; project found by exact name, created when absent, error when found id ≠ 1; existing API user gets password reconciled via `user-set-password` (assert fake runner argv + stdin); assignment POST only when absent; 409 on assign is success; 500 is an error; session deleted at end; admin `user-create` "already exists" → `user-set-password`.
- [ ] **Step 2–4:** FAIL → implement → `go test ./...` PASS.
- [ ] **Step 5: Commit** `feat(glowctl): configure ODK accounts and project`.

### Task 4: Form sync

**Files:** Create `glowctl/internal/odk/forms.go`, `glowctl/internal/odk/forms_test.go`

**Interfaces:**
- Produces: `odk.SyncForms(ctx, c *Client, token string, projectID int, formsDir, statePath string) (uploaded []string, err error)`; state file JSON `{ "<xmlFormId>": {"hash": "<sha256 hex>"} }`, hash = sha256 of content with trailing newlines trimmed (compatible with old state files).

- [ ] **Step 1: Write failing tests** (httptest ODK): new form → `POST /v1/projects/1/forms?publish=true` with `Content-Type: application/xml` and `X-XmlFormId-Fallback: true`; unchanged hash → no request; 409 on create → `POST .../forms/<id>/draft?ignoreWarnings=true` then `POST .../forms/<id>/draft/publish`; files processed in sorted filename order and two files with the same `xmlFormId` end with the later file's hash; state written after each form (simulate failure on the 2nd form: 1st form's hash persisted); non-XML files ignored; state file 0600.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(glowctl): sync ODK forms and publish new versions`.

### Task 5: `install`

**Files:** Create `glowctl/internal/install/install.go`, `glowctl/internal/install/install_test.go`; modify `glowctl/main.go`.

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: `install.Run(ctx, opts Options) error` where `Options{ReleaseDir, AdminEmail string; Runner compose.Runner; ODK func(*config.Config) *odk.Client; Stdin io.Reader; IsTTY bool; Out io.Writer}`. Step order (each prints `[glowctl] <step>`): load+validate config → ensure state dirs (`glow-postgres`, `odk-postgres`, `odk-secrets`, `odk-transfer`, `odk-enketo-redis-main`, `odk-enketo-redis-cache`, `api-audit-logs`, `vintages`, `caddy`) → secrets → runtime env → `compose run --rm --no-deps api glow-api config check` (abort on non-zero, print its output) → `compose pull --ignore-pull-failures` only for images not present (use `compose up --pull missing`) → demo: password rotation (porting notes §2) → `compose up -d --pull missing` → `WaitReady` → production: `ConfigureProduction` + `users create <admin email> --admin` (skip if exists) / demo: `ConfigureDemo` → `SyncForms` → demo: seed (porting notes §8) → verify via proxy (api `/health`, dashboard `/en/login`, ODK `/`; 30×5s) → write `<state>/deployment.json` (`{"version","deployed_at" (UTC Z),"demo"}`, atomic).
- `glowctl install [--dir D] [--admin-email E]`.

- [ ] **Step 1: Write failing tests** with fake runner + httptest ODK: production happy path issues compose argv in the exact order above; `config check` failure aborts before `up` and prints the API's message; missing `--admin-email` without TTY → error before any compose call; second run creates no secrets, users, projects, or uploads (idempotent); demo path runs rotation, Enketo reset and seed, and skips admin creation.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Manual check (recorded in report):** build images locally (`docker compose -f compose.yml -f compose.demo.yml build`, proxy build args if needed), stage a release dir with the repo's compose files, `glow.env` in demo mode with `GLOW_TLS_MODE=files` and a self-signed cert, `GLOW_STATE_DIR` a temp dir, then `go run . install --dir <stage>` and confirm `status`-style checks pass via curl `--resolve`. If Docker disk space prevents it, record that and rely on Plan 5's CI e2e.
- [ ] **Step 6: Commit** `feat(glowctl): install command`.

### Task 6: `status`, `doctor`, `users`; ship the binary

**Files:** Create `glowctl/internal/status/status.go`, `glowctl/internal/doctor/doctor.go`, `glowctl/internal/users/users.go` (+ tests); modify `glowctl/main.go`, `.github/workflows/release.yml` (build `GOOS=linux GOARCH=amd64` and `arm64` static binaries with `CGO_ENABLED=0 -trimpath -ldflags "-s -w -X main.version=<tag>"`, put the matching one in the archive as `glowctl`, upload both as release assets), `.github/workflows/ci.yml` (`go test ./...` + `go vet` in `glowctl/`), `glow.env.example` (all keys from Task 1 with comments).

**Interfaces:**
- `glowctl status` — prints each compose service's state/health (`compose ps --format json`), deployed version, and (Plan 5 will add) last backup age; exit 1 if any service unhealthy/not running. Implemented so Plan 5 can add checks: `status.Check` struct `{Name string; OK bool; Detail string}`, `status.Run(...) ([]Check, error)`.
- `glowctl doctor` — warnings (exit 0) / errors (exit 1): config validation errors; `GLOW_BACKUP_PATH` on the same filesystem as `GLOW_STATE_DIR` (compare `stat` device ids) → warning; `GLOW_TLS_MODE=off` → warning reminding TLS must terminate upstream; ports 80/443 already bound by another process before install → warning; no SMTP → warning (ODK can't send email); Docker or Compose v2 missing → error.
- `glowctl users add <email> [--school NAME]... [--admin]`, `users list`, `users disable <email>`, `users grant <email> [--school NAME]... [--admin|--no-admin]` → `compose exec -T api glow-api users create|list|update ...` (`disable` = `update --inactive`; schools joined with commas for `--schools`).

- [ ] **Step 1: Write failing tests** (fakes): status exit codes from sample `compose ps` JSON; each doctor rule; users subcommands map to the exact `glow-api` argv.
- [ ] **Step 2–4:** FAIL → implement → `go test ./... && go vet ./...` PASS; validate workflow YAML (actionlint if available).
- [ ] **Step 5: Commit** `feat(glowctl): status, doctor and users; ship binaries in releases`.
