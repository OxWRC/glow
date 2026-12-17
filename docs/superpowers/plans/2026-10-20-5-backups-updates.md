# Backups, Restore, Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Encrypted hourly backups with a weekly automated restore test, `glowctl backup`/`restore`/`update` with automatic rollback, an end-to-end CI run of the whole lifecycle, and operator docs.

**Architecture:** A `backup` compose service (own image: Postgres 16 client + restic) runs an hourly loop writing a restic snapshot of logical DB dumps and state files to `GLOW_BACKUP_PATH`, and a weekly restore test into a throwaway Postgres inside the same container; it writes a status JSON that `glowctl status` reads. `glowctl` drives on-demand backup, restore onto a fresh install, and updates between side-by-side release directories.

**Tech Stack:** restic (Alpine package), Postgres 16 client tools (dump 14 and 16 servers), POSIX sh for the in-container scripts, Go for `glowctl`, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-10-20-portable-core-deployment-design.md` (sections "Backups", "Updates", "Testing", "Docs", "Time handling")

## Global Constraints

- Repo `/home/matt/oxrse/glow/glow`, commit directly to `main`; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; TDD; `go test ./... && go vet ./...` in `glowctl/`; never touch the developer's `./docker-mount-data`.
- Backup key: `GLOW_BACKUP_KEY` in `<state>/secrets.env` (32 random bytes hex, created with the other secrets). `glowctl install` prints it **once** with: "Store this backup key somewhere other than this server. Without it, backups cannot be restored." It is never printed again (no command reveals it).
- Snapshot contents (restic, one snapshot per run, tag `glow`): `pg_dump -Fc` of the GLOW DB (`api-db`) and ODK DB (`postgres14`), `<state>/odk-secrets/`, `<state>/secrets.env`, `<release>/glow.env`, `<state>/api-audit-logs/`, `<state>/vintages/` (excluding `.tmp-*`), `<state>/odk-forms-state.json`, `<state>/deployment.json`.
- Schedule: hourly, always (container loop; first run 5 min after start). Restore test weekly (and on demand). Retention: `restic forget --prune --keep-hourly 48 --keep-daily 30 --keep-monthly 12` after each backup.
- Status file `<state>/backup-status/backup-status.json` (atomic write; the backup service mounts `<state>` read-only and only `<state>/backup-status/` read-write): `{"last_backup_at","last_backup_ok","last_backup_error","last_verify_at","last_verify_ok","last_verify_error"}` timestamps UTC `Z`.
- `glowctl status` fails (exit 1) if last successful backup is older than **2 hours** (after the first 2 hours of an install) or the last restore test failed. Demo mode: backups disabled (no `backup` service in `compose.demo.yml` overlay result), status skips backup checks.
- Updates: release dirs side by side under a common parent, `glowctl` itself lives in each release dir; `glow.env` copied from the running release into the new one. Order exactly as the spec "Updates" section (fetch/load → pull → validate config with new image → suppression-rules guard → refuse downgrade → backup → recreate changed containers → health → rollback on failure: previous images + restore DBs of services whose images changed from the step backup).
- Release download URL: `https://github.com/OxWRC/glow/releases/download/<version>/glow-<version>.tar.gz` plus `SHA256SUMS`; verify checksum before unpacking. `--bundle <file>` (offline): verify against `SHA256SUMS` in the bundle dir, `docker load` the image tarball(s), unpack the archive.
- Suppression guard: `glow-api suppression-hash` run in the running API image and the new API image (`docker run --rm <image> glow-api suppression-hash` with `GLOW_DEMO_MODE=true` env so settings validate); differ (or running unknown) → refuse unless demo (demo: note and continue).
- Downgrade: refuse if new version < running version (semver on `vX.Y.Z`); same version → allowed (re-apply).

- Carried from Plan 4 final review: (1) `state.EnsureSecrets` errors on any missing key — split keys into the original required set and later additions (`GLOW_BACKUP_KEY`) that are generated if missing and appended atomically, never regenerating existing ones; (2) move `install.Targets`/`install.ProxyGet` and the loopback/SNI transport duplicated in `odk.NewClient` into a shared `glowctl/internal/proxy` package before update/status reuse them; (3) `<state>/deployment.json` is the source of the running version for update's downgrade/suppression checks and for `status`; (4) add a global `<state>/.glowctl.lock` (flock) held by install/update/backup/restore so two runs can't interleave (also closes the first-run secrets race); (5) `bundle.Load` is reusable as-is for `update --bundle`, but update must unpack `glow-<tag>.tar.gz` into the new release dir itself; (6) when Plan 5 writes into the backup path, ignore EINVAL/ENOTSUP/ENOSYS from directory fsync (NFS/FUSE).

## Review Focus

- A restore onto a fresh server with the wrong key must fail clearly before touching any data — Task 4.
- A backup taken while ODK is receiving submissions must be internally consistent (`pg_dump` is transactionally consistent per DB; document that the two DBs are dumped seconds apart) — Task 1 docs.
- A failed update must leave the previous version running and serving, with GLOW data restored only if the GLOW image changed — Task 5.
- Backups must not silently stop: a failing backup run (e.g. backup path unmounted/full) must surface in `glowctl status` within one cycle — Tasks 1 and 3.
- Stale `.tmp-*` vintage dirs (unsuppressed data from a crashed cut) must not end up in backups — Task 1 (exclude) — and are swept at the start of each vintage cut (small API change in Task 1).

---

### Task 1: Backup image and hourly service

**Files:** Create `backup/Dockerfile` (FROM `postgres:16-alpine`, `apk add --no-cache restic`, non-root not required), `backup/glow-backup.sh` (subcommands `run-loop`, `backup`, `verify`), `backup/test/` (a compose-based test: `backup/test/run.sh`); modify `compose.yml` (service `backup`: image `${GLOW_REGISTRY:-ghcr.io/oxwrc}/glow-backup:${GLOW_VERSION:-dev}`, build `./backup`, env `RESTIC_REPOSITORY=/backup`, `RESTIC_PASSWORD=${GLOW_BACKUP_KEY}`, DB connection env from runtime vars, mounts: `${GLOW_BACKUP_PATH}:/backup`, state dir read-only except `backup-status.json` path, release `glow.env` read-only, networks `api_db` + `odk_internal`, `depends_on` both DBs healthy), `compose.demo.yml` (backup service disabled via profile), `scripts/check_compose.sh` (backup service present in prod, absent in demo), `api/src/glow_api/vintages.py` (sweep `.tmp-*` dirs older than the cut lock at cut start; test in `api/tests/test_vintages.py`), `.github/workflows/release.yml` (build/push `glow-backup`).

- [ ] **Step 1: Tests first.** `backup/test/run.sh` brings up `api-db`, `postgres14` (base target) and `backup` with a temp state dir and temp backup path, seeds one row in each DB, then asserts: `glow-backup.sh backup` exits 0; `restic snapshots --json` shows 1 snapshot tagged `glow` containing both dump files, `secrets.env`, `odk-secrets/`; `backup-status.json` has `last_backup_ok: true` and a `Z` timestamp; with `/backup` made read-only, `backup` exits non-zero and the status file records `last_backup_ok: false` with an error; vintage `.tmp-x` dir is excluded. API test: `test_cut_sweeps_stale_tmp_dirs`.
- [ ] **Step 2: Run** `bash backup/test/run.sh` and `cd api && TZ=UTC uv run pytest tests/test_vintages.py -q` — FAIL.
- [ ] **Step 3: Implement.** `restic init` if the repo is uninitialised (detect via `restic cat config`). Dumps to a temp dir under `/tmp` in the container, removed after the snapshot.
- [ ] **Step 4: Run** both — PASS; `bash scripts/check_compose.sh` PASS.
- [ ] **Step 5: Commit** `feat(backup): hourly encrypted restic backups`.

### Task 2: Weekly restore test

**Files:** modify `backup/glow-backup.sh` (`verify`: restore latest snapshot to a temp dir, `initdb` a throwaway cluster in `/tmp` as the `postgres` user, `pg_restore` both dumps, assert key tables exist and are non-empty when the source had rows (`users`, `schools` in GLOW; `forms` in ODK), tear down; `run-loop` runs `verify` every 7 days and on first start if never verified), `backup/test/run.sh`.

- [ ] **Step 1: Tests first**: after one backup, `verify` exits 0 and status `last_verify_ok: true`; corrupt the GLOW dump inside a test snapshot (create a snapshot with a truncated dump) → `verify` exits non-zero, `last_verify_ok: false`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(backup): weekly automated restore test`.

### Task 3: glowctl backup key, `backup`, status checks

**Files:** modify `glowctl/internal/state/secrets.go` (add `GLOW_BACKUP_KEY`; `EnsureSecrets` currently errors on a missing key — change to: generate keys missing from a fixed allow-list, never regenerate an existing key; existing installs without `GLOW_BACKUP_KEY` get one generated and printed once on next `install`), `glowctl/internal/state/runtimeenv.go` (`GLOW_BACKUP_KEY`, `GLOW_BACKUP_PATH`), `glowctl/internal/install/install.go` (print key once on first creation; first backup at end of production install via `glowctl backup` logic), `glowctl/internal/status/status.go` (backup age / verify checks per Global Constraints), create `glowctl/internal/backup/backup.go` (`backup.Now(ctx, cmp) error` → `compose exec -T backup glow-backup.sh backup`; `backup.Verify` likewise), `glowctl/main.go` (`glowctl backup [--verify]`).

- [ ] **Step 1: Tests first** (fakes): key generated once and printed exactly once across two installs; `status` fails when `last_backup_at` is 3h old, passes at 30 min, fails when `last_verify_ok` false, skips in demo; `backup` maps to the exact compose argv.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(glowctl): backup command, backup key and status checks`.

### Task 4: `glowctl restore`

**Files:** create `glowctl/internal/restore/restore.go` (+ tests), `backup/glow-backup.sh` (`restore-files <snapshot> <target>` restoring into a staging dir), modify `glowctl/main.go`.

**Interfaces:** `glowctl restore --from <restic repo path> [--snapshot ID|latest] [--key-file F | prompt]` on a server where the same version's release dir is unpacked and `glow.env` present, before or after `install`. Steps: verify the key (`restic cat config`; wrong key → error, nothing touched) → refuse if the stack has live data unless `--force` (warn that current data will be replaced) → `compose down` → restore files to staging → put `secrets.env`, `odk-secrets/`, audit logs, vintages, forms state into the state dir (atomic per file/dir swap) → start only `api-db` and `postgres14` → drop+recreate DBs and `pg_restore` the dumps (`compose exec -T` / `compose run` with the backup image) → `compose up -d` → health checks via proxy → print the restored snapshot id/time.

- [ ] **Step 1: Tests first** (fakes): wrong key aborts before any compose call; existing data without `--force` refuses; command order exact; `glow.env` from snapshot written to `glow.env.restored` (operator merges; never overwrite the live one silently).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(glowctl): restore from backup`.

### Task 5: `glowctl update` with rollback

**Files:** create `glowctl/internal/update/update.go`, `glowctl/internal/update/semver.go` (+ tests), modify `glowctl/main.go`.

**Interfaces:** `glowctl update <vX.Y.Z> [--bundle FILE] [--yes]` run from the current release dir. Implements Global Constraints "Updates", "Release download URL", "Suppression guard", "Downgrade". Changed services = services whose image ref (digest) differs between old and new `compose config --format json`. On any failure after the swap: `compose up -d` from the old release dir, then restore from the pre-update snapshot only the DB dumps of changed DB-backed services (`api` → GLOW DB; `odk-service`/`postgres14` → ODK DB), then health check; exit 1 with a clear message either way. On success, print the new release dir path and the old one (kept for rollback; never deleted automatically).

- [ ] **Step 1: Tests first** (fakes + httptest for download): checksum mismatch aborts before unpack; downgrade refused; suppression hash differs → refused (prod) / allowed with note (demo); `config check` failure on new image aborts with no downtime (no `up` issued); health failure after swap → old release `up` issued + only GLOW DB restored when only `api` changed; success path argv order matches the spec; semver compare table tests.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(glowctl): updates with automatic rollback`.

### Task 6: End-to-end lifecycle in CI

**Files:** create `scripts/e2e_lifecycle.sh`, `.github/workflows/e2e.yml` (on push to main + workflow_dispatch; ubuntu runner).

The script: build all images locally tagged `e2e`; stage a release dir (render with local image refs; `VERSION=v0.0.0-e2e`); `glow.env` production mode with `GLOW_TLS_MODE=files` + self-signed cert, a fake OIDC issuer is not reachable — use demo mode for the first pass, then production mode with an `https://` issuer stub served by a tiny container (or accept that `config check` only needs the issuer value, not reachability); temp state dir and backup path; then: `glowctl install` → checks via proxy → `glowctl backup` → `glowctl status` exit 0 → stop and wipe state → `glowctl restore --from <path> --key-file` → data present (schools count equal) → `glowctl update` to a second staged release (`v0.0.1-e2e`, same images) succeeds → `glowctl update` to a staged release whose API image fails health (built with a broken `CMD`) rolls back and the old version still serves. Clean up containers, volumes, temp dirs on exit.

- [ ] **Step 1:** Write the script; run it locally (proxy build args; prune build cache if disk is short). Expected: PASS. If the sandbox can't fit it, run the parts that fit and rely on CI; record exactly what ran.
- [ ] **Step 2: Commit** `ci: end-to-end install/backup/restore/update lifecycle`.

### Task 7: Operator docs

**Files:** rewrite `DEPLOYMENT.md`; create `docs/hosting.md`; update `README.md` (deployment pointer), `AGENTS.md` (Deployment section: glowctl, release tags `v*.*.*` build images + archive + bundle + glowctl binaries).

`DEPLOYMENT.md`: requirements; download/verify; `glow.env` (every key, from `glow.env.example`); OIDC setup and the trust model (email pre-registration, `email_verified`, Entra note, `sub` binding); `glowctl install`; DNS records; TLS modes; first admin; users; backups (what, when, off-site copy is **required**, backup key custody, restore drill); updates (security flags in release notes, GLOW-only vs ODK-touching releases, rollback behaviour, forms changes not undone); `status`/`doctor` for monitoring; time handling (UTC, `GLOW_PERIOD_TIMEZONE`); troubleshooting. `docs/hosting.md`: per the spec's "Docs" bullet (local/on-prem VM, AWS/Azure/GCP/Tencent/Alibaba VMs incl. firewall/disk/object-storage for off-site copies, AWS without SSH via SSM, demo+prod on one host with port remapping, offline/China mainland (ICP, registry mirrors, offline bundle), managed container platforms unsupported and why), each with a stack sketch and added risks.

- Also remove stale `--profile odk` references (README.md ~55, 70, 199) and drop the pre-glowctl manual-proxy instructions; the release archive ships DEPLOYMENT.md, so it must be accurate before the first `v*` tag.
- [ ] **Step 1:** Write; every command in the docs is one that exists (`glowctl <cmd> --help` output matches).
- [ ] **Step 2: Commit** `docs: deployment and hosting guides for the portable stack`.
