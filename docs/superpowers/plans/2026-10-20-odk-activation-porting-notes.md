# ODK activation porting notes (from `git show 6d6048b:deploy/aws/runtime/activate-stack.sh` + `scripts/odk/odk-api-helper.sh`)

Source of truth for exact SQL/commands: `git show 6d6048b:deploy/aws/runtime/activate-stack.sh` and `scripts/odk/odk-api-helper.sh`. These notes capture behaviour, bugs, and what changes under the portable design.

## Generated secrets (once; never rotated on rerun)
- `GLOW_SECRET_KEY`, `POSTGRES_PASSWORD`, `ODK_POSTGRES_PASSWORD` (32 bytes), ODK admin password (48), ODK API password (24). Old script used base64 with `/`/`+` that is unescaped inside `GLOW_METADATA_DATABASE_URL` (bug) — use hex or URL-safe alphabet.
- Emails: `glow-admin@<domain>`, `glow-api@<domain>`; demo: `admin@glow.local`, `api@glow.local` (baked into demo seed).

## Runtime env (old values; all still relevant unless noted)
`GLOW_MIN_N=5`, `GLOW_ODK_API_URL=http://nginx`, `GLOW_ODK_HOST_HEADER=odk.<d>`, `GLOW_ODK_VERIFY_SSL=false`, `GLOW_ODK_API_EMAIL/PASSWORD`, `GLOW_ODK_PROJECT_ID=1`, `GLOW_ODK_FORM_ID=bewell_questionnaire`, `GLOW_DATA_CACHE_PATH=.cache.parquet`, `GLOW_DATA_REFRESH_HOURS=1`, `GLOW_METADATA_DATABASE_URL=postgresql+psycopg://glow:<pg>@api-db:5432/glow`, `GLOW_CORS_ORIGINS=["https://<d>","https://api.<d>"]` (JSON, unquoted in env file), `PUBLIC_API_BASE=//api.<d>`, `POSTGRES_DB/USER=glow`, `ODK_DOMAIN=odk.<d>`, `ODK_SYSADMIN_EMAIL`, `ODK_SSL_TYPE=upstream`, `ODK_POSTGRES_DB/USER=odk`, `ODK_CENTRAL_TAG`, `ODK_PUBLIC_HTTPS_PORT=443`. Obsolete: Cognito vars, S3 vars, `ODK_HTTP_PORT/ODK_HTTPS_PORT` host ports (proxy now), `/etc/glow-runner.env`, `docker-mount-data` symlink (use `GLOW_STATE_DIR`).

## Steps (execution order) and porting decisions
1. Demo only: refuse if `odk-central/postgres/seed/dev-seed.dump` starts with `version https://git-lfs` (only relevant when building from source; release images contain the seed).
2. Demo only — rotate seeded ODK passwords before ODK is reachable: stop nginx; `up -d odk-service`; poll `compose exec -T odk-service node -e "fetch('http://127.0.0.1:8383/').then(()=>process.exit(0),()=>process.exit(1))"` 60×5s; then for admin and API user: password on stdin to `compose exec -T odk-service node /usr/odk/lib/bin/cli.js -u <email> user-set-password`.
3. `up -d` everything.
4. Wait for ODK: GET `/` on ODK nginx with `Host: odk.<d>`, 60×10s.
5. Non-demo ODK config:
   - Admin: password on stdin to `cli.js -u <admin> user-create`; output containing `already exists` → `user-set-password` (reconcile); other `error|failed` → fail. Then `cli.js -u <admin> user-promote` (failure = already promoted).
   - `POST /v1/sessions {"email","password"}` → `.token` (Bearer). Old script never logged out — DELETE the session at the end.
   - Project "GLOW Data Collection": `GET /v1/projects` exact name match, else `POST /v1/projects {"name"}`. Its id must equal `GLOW_ODK_PROJECT_ID` (1) or fail loudly.
   - API user: `GET /v1/users` match `.email`, else `POST /v1/users {"email","password"}`. Bug: existing user's password never reconciled → reconcile via `cli.js user-set-password`.
   - Role: `GET /v1/projects/<pid>/assignments` has actor with `roleId==2` (Project Viewer)? else `POST /v1/projects/<pid>/assignments/2/<actorId>`; 200 ok, 409 already assigned. Use HTTP status, not body sniffing.
6. Demo ODK config: login as admin; project "GLOW Development" must have id 1. Reset Enketo ids via `compose exec -T postgres14 psql -v ON_ERROR_STOP=1 -q -U odk -d odk` with the SQL from activate-stack.sh lines ~339-350 (copy verbatim): null `forms.enketoId/enketoOnceId`, `form_defs.enketoId`, insert `upgrade.process.form` / `.draft` audits.
7. Forms (project from step 5/6), for each XML in `odk-forms/` **sorted by filename**:
   - `xmlFormId` from `<data id="...">` (regex/xml parse); `version` attribute likewise.
   - Hash = sha256 of file content with trailing newlines trimmed (compatible with old state); state file `<state>/odk-forms-state.json` `{ "<xmlFormId>": {"hash": "..."} }`; skip unchanged; write state after each successful form.
   - Upload: `POST /v1/projects/<pid>/forms?publish=true` (`Content-Type: application/xml`, `X-XmlFormId-Fallback: true`). **Bug in old script:** 409 (form exists) was treated as success, so new versions were never published. Port as: on 409 → `POST /v1/projects/<pid>/forms/<id>/draft` (same body, `?ignoreWarnings=true`) then `POST /v1/projects/<pid>/forms/<id>/draft/publish` (version comes from the XML; if the version equals the published one, skip). Multiple files with the same `xmlFormId` (e.g. `bewell_questionnaire_v1.xml`, `_v2.xml`): process in sorted order so the latest wins; state is keyed by id, so the last file's hash is recorded.
   - XLSForm (`.xls/.xlsx`) conversion is not needed at install time: release archives ship XML (convert in CI if ever needed).
8. Demo seed: `compose exec -T api rm -f /cache/data.parquet /cache/data.etag`; `compose restart api`; `compose run --rm glow-init` (waits for `/cache/data.parquet`, then `glow-api demo reset`). No vintage cut.
9. Verify with retries: api `/health`, dashboard `/en/login`, ODK `/` — all via the proxy.
10. Metadata `<state>/deployment.json`: version, deployed_at (UTC `Z`), demo flag — written atomically (`json.Marshal`, temp file + rename).
