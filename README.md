# glow-core

API and Dashboard for GLOW longitudinal questionnaire data.

## Overview

This project has two components:

- **API** (`/api`) — a read-only FastAPI service that provides suppression-safe access to student questionnaire data
- **Dashboard** (`/dashboard`) — a Vite + React SPA for authenticated users to view and query data via interactive charts

In local compose, the Glow services are exposed directly:
- Dashboard → `http://localhost:3000`
- API → `http://localhost:8000`

The self-hosted ODK Central stack is part of the compose stack.
Its public entrypoint defaults to `http://localhost:8080` and `https://localhost:8443`.

## Quick Start

### Option 1: Devcontainer (Recommended)

For the most consistent development experience:

1. Install [Docker](https://www.docker.com/products/docker-desktop) and [VS Code](https://code.visualstudio.com/) with the [Dev Containers extension](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers)
2. Open this repo in VS Code
3. Click "Reopen in Container" when prompted (or use Command Palette → "Dev Containers: Reopen in Container")
4. Wait for the devcontainer to build and app services to start
5. Generate and seed test data (see [Data Collection & Format](#data-collection--format) section below)
6. Log in: local dev has `GLOW_DEMO_MODE` on by default (`compose.override.yml`), so the dashboard's login page shows a role picker (Admin / School) — no user needs to be created manually. Against a real deployment, create the first admin by email (they are linked to their identity provider account on first login; see [Admin CLI](#admin-cli) below):
   ```bash
   docker compose exec api glow-api users create admin@example.org --admin
   ```

The dashboard will be available at <http://localhost:3000> and the API at <http://localhost:8000>.

The devcontainer provides:
- Python 3.12 + Node 22 pre-installed
- `uv` for fast Python package management
- Playwright with browser dependencies
- All app services running through the production-like compose base plus dev overrides

### Option 2: Docker Compose (Host-Based)

`compose.yml` now defines the production-like core stack: Glow dashboard, Glow API, Glow Postgres, and ODK Central. Local development layers on `compose.override.yml`, which switches the API and dashboard into reload/watch mode and bind-mounts the workspace.

```bash
# Set a strong JWT secret
export GLOW_SECRET_KEY="your-strong-secret-here"

# Set a Postgres password for the local stack
export POSTGRES_PASSWORD="your-local-postgres-password"

# Start the full stack including ODK Central
docker compose up --build

# In a separate terminal: Generate and seed test data
# (see "Data Collection & Format" section below for detailed steps)

# Local dev has GLOW_DEMO_MODE on by default, so sign in via the
# dashboard's role picker — no user needs to be created manually. Against a
# real deployment, create the first admin by email:
docker compose exec api glow-api users create admin@example.org --admin
```

The dashboard will be available at <http://localhost:3000>.

### ODK Central

The compose stack includes a self-hosted ODK Central stack using the official Central service/nginx images plus the supporting Postgres, Redis, Enketo, SMTP, and secrets services they require.

Network boundaries in the compose setup are:

- ODK Central internal services talk only on the `odk_internal` network.
- Glow Dashboard can only reach Glow API on `dashboard_api`.
- Glow API can only reach its own Postgres on `api_db`.
- The only shared route between ODK Central and Glow is `service` ↔ `api` on `odk_api`.

This keeps ODK Central isolated from the dashboard while still allowing API-mediated data flow.

## API

### Configuration (environment variables)

| Variable | Default | Description |
|---|---|---|
| `GLOW_ODK_API_URL` | `http://localhost:8383` | ODK Central API base URL |
| `GLOW_ODK_API_EMAIL` | `test@example.com` | ODK Central admin email |
| `GLOW_ODK_API_PASSWORD` | `test-password` | ODK Central admin password |
| `GLOW_ODK_PROJECT_ID` | `1` | ODK Central project ID |
| `GLOW_ODK_PUBLIC_URL` | `http://localhost:8080` | Browser-facing ODK Central origin used in the public survey links on `/surveys` (compose: `https://odk.<GLOW_DOMAIN>:<ODK_PUBLIC_HTTPS_PORT>`) |
| `GLOW_ODK_PUBLIC_LINKS_FILE` | empty | JSON `{form_id: {title, token}}` of student link tokens written by `glowctl` (compose: `/var/lib/glow-odk-public-links/links.json`); the API reads each form's `enketoId` live to build the link. A form missing from it shows as unavailable; only with no file (dev) does the API look links up live, which needs a Project Manager account |
| `GLOW_SURVEY_FORM_IDS` | `demographics_questionnaire,bewell_questionnaire,phq9_questionnaire` | ODK form IDs offered to students on `/surveys`, in order |
| `GLOW_ODK_FORM_ID` | `bewell_questionnaire` | ODK form ID |
| `GLOW_DATA_CACHE_PATH` | *(none)* | Optional path for the live-counts cache (e.g., `/data/cache.parquet`); `glow-api demo reset` seeds demo schools from it |
| `GLOW_DATA_REFRESH_HOURS` | `1` | How often to poll ODK Central for live collection counts (`uid`/`school`/date only). The full dataset is fetched only when a vintage is cut |
| `GLOW_MIN_N` | `5` | Minimum distinct student count for suppression |
| `GLOW_SECRET_KEY` | *(insecure default)* | JWT signing secret — **must be set in production** |
| `GLOW_ALGORITHM` | `HS256` | JWT algorithm |
| `GLOW_ACCESS_TOKEN_EXPIRE_MINUTES` | `480` | Token lifetime (8 hours) |
| `GLOW_METADATA_DATABASE_URL` | `sqlite:///./metadata.db` | SQLAlchemy metadata database URL |
| `GLOW_OIDC_ISSUER` | *(none)* | OIDC issuer URL (endpoints discovered from `/.well-known/openid-configuration`) |
| `GLOW_OIDC_CLIENT_ID` | *(none)* | OIDC client ID the dashboard signs in with and the API validates as audience |
| `GLOW_VINTAGES_DIR` | *(none)* | Directory where cut vintages are stored |
| `GLOW_DEMO_MODE` | `false` | Enable `POST /demo/login` and skip OIDC (dev/demo only) |
| `GLOW_CORS_ORIGINS` | `["*"]` | JSON list of allowed CORS origins |

### Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | — | Health check |
| `GET` | `/schools` | User | List schools with query options |
| `POST` | `/schools/{id}/student-id-prefixes` | School user | Reserve the next student ID prefix for a school (admins and API keys are refused) |
| `GET` | `/surveys?school=` | — | Public survey links for a school ID |
| `GET` | `/admin/unknown-schools` | Admin | Submissions dropped because their school is unknown |
| `POST` | `/query` | User | Execute query with blanket suppression |
| `GET` | `/admin/users` | Admin | List users |
| `POST` | `/admin/users` | Admin | Create user |
| `PUT` | `/admin/users/{id}` | Admin | Update user |
| `DELETE` | `/admin/users/{id}` | Admin | Delete user |
| `GET` | `/admin/me` | User | Current user info |
| `GET` | `/export` | API key | Pseudonymous, suppressed whole-dataset export |
| `GET` / `POST` | `/admin/api-keys` | Admin | List / issue export API keys |
| `DELETE` | `/admin/api-keys/{id}` | Admin | Revoke an API key |

Interactive documentation is available at `/docs` (Swagger UI) and `/redoc`.

### Authentication

Sign-in uses any OpenID Connect provider (`GLOW_OIDC_ISSUER`, `GLOW_OIDC_CLIENT_ID`). The dashboard discovers endpoints from `<issuer>/.well-known/openid-configuration`, runs the authorization-code flow with PKCE, and sends the returned `id_token` to the API (`GET /admin/me` etc.). There is no password-grant endpoint. For local dev, set `GLOW_DEMO_MODE`/`VITE_PUBLIC_DEMO_MODE` (on by default via `compose.override.yml`) to skip login and use `POST /demo/login` with the dashboard's role picker instead. The first admin is created with `glow-api users create <email> --admin`.

**Trust model.** Users are pre-registered by email. On first sign-in the API links the account only when the token's `email_verified` claim is true; the provider is trusted to have verified the email. Microsoft Entra ID omits `email_verified` by default, so it must be configured to emit it or users will not link. Linked users are bound to the provider's `sub`: switching provider means re-creating users.

### Admin CLI

```bash
# Initialise the database
glow-api db init

# List users
glow-api users list

# Create a regular user
glow-api users create alice@example.org

# Create an admin user
glow-api users create --admin bob@example.org

# Update a user
glow-api users update alice@example.org --schools "Greenwood" --admin

# Delete a user
glow-api users delete alice@example.org

# Create a school (the API generates its school ID); list schools
glow-api schools create "Greenwood" --size medium --category academy
glow-api schools list

# Top up neighbour links and grant admins access to all schools
# (never creates schools; --create-users adds a login user per school)
glow-api schools sync

# Validate configuration (OIDC, vintages dir, etc.)
glow-api config check

# Print the suppression config hash
glow-api suppression-hash

# Issue an export API key directly (the key is printed once; omit
# --expires-in-days for a key that never expires), list keys, revoke one
glow-api api-keys create --name "partner-x" --expires-in-days 90
glow-api api-keys list
glow-api api-keys revoke 3
```

Key creation and revocation are audited, whether done here or on the dashboard's admin page.

### Pseudonymous data export

`GET /export` returns the whole dataset, suppressed and pseudonymised. Authenticate with an admin-issued key: `curl -H "X-API-Key: glow_..." http://localhost:8000/export`. No other credential is accepted.

Admins never see keys. On the dashboard's admin page an admin issues a key to an email address (with an optional name, notes and expiry); GLOW emails that address a one-time claim link (valid `GLOW_API_KEY_CLAIM_HOURS`, default 24) that reveals the key once. Keys are `unclaimed`, `active`, `expired` or `revoked`. Admins can revoke a key, or regenerate it (revokes it and emails a fresh claim link with the same details). A key holder can revoke their own key: `curl -X DELETE -H "X-API-Key: glow_..." http://localhost:8000/api-keys/self`. Sending claim links needs SMTP (`GLOW_SMTP_*`, see `DEPLOYMENT.md`); without it, issuing a key fails with 503.

The response has `dataset_version`, `rules_sha256`, `min_n`, `generated_at`, `suppressed`, `coarsening` (the level reached for each dimension) and `rows`. If no coarsening reaches `min_n`, `suppressed` is true and `rows` is empty. Rows carry only allowlisted columns, with `student_id`, `school_id` and `class_id` as salted hashes of the coarsened values; raw identifiers, timestamps and instance ids are not included.

Each build uses a fresh in-memory salt and is cached per dataset version, so every id changes whenever the data changes or the API restarts. Ids can't be joined across exports.

Suppression is driven by `api/src/glow_api/suppression.yaml`. A demographic column missing from it makes `/export` fail with a 500 naming the column. The rules can't change on a live deployment: changing them requires a fresh deployment.

### Suppression

N is counted as **distinct students (uid)**, not rows. 
Any materialized result cell where the contributing student count is less than `GLOW_MIN_N` is suppressed
(set to empty in the CSV output) and recorded in the `suppressions` field of the response.

## Dashboard

The dashboard provides:

- **Login** — OIDC sign-in (PKCE), with a dev-only role picker when dev-auth-bypass is enabled (see [Authentication](#authentication) above)
- **Home** — pre-built overview charts
- **Query Builder** — a step-based analytical query builder with built-in suppression
- **Admin** — user, school, API key and vintage management (admin users only)
- **Claim key** — one-time reveal of an API key from an emailed link
- **API playground** — demo only: try API keys against the export endpoints; demo email lands in a Mailpit inbox (`http://127.0.0.1:8025` in dev, `<domain>/mail/` on a demo deployment)

## Development

### Configuration Files

This repo uses a centralized approach to minimize drift between dev/test/prod:

- **`compose.yml`** — production-like core stack (dashboard, API, Postgres, ODK Central)
  - Used by: CI smoke tests and as the base for local development
  - Defines runtime topology and network boundaries
  - Includes the self-hosted ODK Central services
- **`compose.override.yml`** — local development overrides
  - Enables source bind mounts, Vite/Uvicorn reload, and dev-friendly defaults
  - The dashboard's `node_modules` lives in a named `dashboard_node_modules` volume, not the bind mount; if you switch dashboard toolchains (or hit confusing dependency errors after a pull), clear it with `docker volume rm glow_dashboard_node_modules` (or whatever `docker compose config --format json | grep dashboard_node_modules`/`docker volume ls` shows it resolved to) and let it rebuild
  - Applied automatically by `docker compose up`
- **`compose.test.yml`** — test-specific overrides
  - Deterministic secrets, tighter healthchecks, no restart policies
  - Usage: `docker compose -f compose.yml -f compose.test.yml up`
- **`.devcontainer/`** — VS Code devcontainer configuration
  - Provides tooling shell (Python 3.12, Node 22, uv, Playwright)
  - Delegates app services to `compose.yml` (no duplication)
  - Mounts Docker socket for "Docker outside of Docker"
- **`.env.example`** — documented environment variable defaults

### Devcontainer (Recommended)

The devcontainer provides a fully configured development environment. After opening in the devcontainer:

**API development:**
```bash
cd api
uv pip install -e ".[test]"
uv run pytest
```

**Dashboard development:**
```bash
cd dashboard
npm install
npm run check    # Type checking
npm run lint     # Linting
```

**Running smoke tests:**
```bash
bash scripts/smoke_compose.sh
```

### Manual Setup (without devcontainer)

**API:**
```bash
cd api
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e ".[test]"
glow-api db init
uvicorn glow_api.main:app --reload
pytest
```

**Dashboard:**
```bash
cd dashboard
npm install
npm run dev
npm run check
```

## Deployment

Production and demo installs use the release package and the `glowctl` binary: see [`DEPLOYMENT.md`](DEPLOYMENT.md) (install, backups, updates, monitoring) and [`docs/hosting.md`](docs/hosting.md) (where to host it). Nothing in this README is a deployment procedure.

## Data Collection & Format

### Production Data Flow

In production, data is collected via [ODK Central](https://docs.getodk.org/central-intro/):

```
Real users → ODK Collect app → ODK Central → Glow API → Dashboard
```

The current BeWell questionnaire form is included in this repo at `odk-forms/bewell_questionnaire_v2.xml`. The historical v1 form, PHQ-9 form, and demographics form also live under `odk-forms/`.

- `uid` — student identifier (used for N counting in suppression)
- `school` — school identifier carried on each questionnaire form
- Questionnaire items from the [#BeeWell GM Survey](https://beewellprogramme.org) (e.g. `bw_wbeing_1`–`bw_wbeing_7` for SWEMWBS wellbeing, `bw_emodies_1`–`bw_emodies_10` for emotional difficulties, and ~120 further items)

The form is automatically uploaded to ODK Central at deployment.

### Development/Testing Data Flow

For local development and testing, synthetic data is generated and seeded into ODK Central:

```
glow-dummies → glow_base.csv → transform_mock_data.py → mock_seed/*.csv + manifest.csv → seed_odk_test_data.py → rewrite_odk_submission_timestamps.py → ODK Central → Glow API → Dashboard
```

#### Step 1: Generate Synthetic Data

Use [glow-dummies](https://github.com/OxfordRSE/glow-dummies) (a Julia CLI, requires Julia ≥ 1.10) to generate realistic base test data. Clone it as a sibling checkout and run it locally — its `examples/glow_model.toml` config is not published anywhere, so point `--config` at the local file:

```bash
# Install glow-dummies (sibling checkout to this repo)
git clone https://github.com/OxfordRSE/glow-dummies.git ../glow-dummies
cd ../glow-dummies && julia --project=. -e 'import Pkg; Pkg.instantiate()' && cd -

# Generate canonical base data
julia ../glow-dummies/bin/glow_dummies \
  --config ../glow-dummies/examples/glow_model.toml \
  --seed 42 \
  --output csv \
  > data/glow_base_raw.csv

# Slim mock data to ~12k submissions (from ~60k) to reduce seeding time
python scripts/odk/slim_mock_data.py \
  --input data/glow_base_raw.csv --output data/glow_base.csv
```

The first command generates ~60k raw submissions; the slimming step reduces this to ~12k (preserving test diversity per school) to cut ODK seeding time from ~5-6 hours down to ~15-30 minutes. Both outputs are clean wide CSVs with BeeWell v2, demographics, PHQ-9, and a synthetic overlap-control item.

### Step 2: Transform Base Data Into Per-Form Seed CSVs

```bash
python scripts/odk/transform_mock_data.py \
  --input data/glow_base.csv \
  --output-dir data/mock_seed \
  --forms-dir odk-forms
```

This produces deterministic per-form CSVs and a manifest describing school wave patterns, BeeWell version usage, missingness, and intended submission timestamps.

#### Step 3: Seed ODK Central

Upload the generated data to your local ODK Central instance:

```bash
uv run scripts/odk/seed_odk_test_data.py \
  --seed-dir data/mock_seed \
  --manifest data/mock_seed/manifest.csv \
  --forms-dir odk-forms \
  --odk-url https://localhost:8443 \
  --email admin@example.com \
  --password your-odk-password \
  --project-id 1

# Or limit each phase for faster testing
uv run scripts/odk/seed_odk_test_data.py \
  --seed-dir data/mock_seed \
  --manifest data/mock_seed/manifest.csv \
  --forms-dir odk-forms \
  --odk-url https://localhost:8443 \
  --email admin@example.com \
  --password your-odk-password \
  --project-id 1 \
  --limit 100
```

#### Step 4: Rewrite Submission Timestamps

```bash
python scripts/odk/rewrite_odk_submission_timestamps.py \
  --manifest data/mock_seed/manifest.csv
```

The seeding workflow is idempotent at the submission level and uses the
generated `instance_id` values from the transformed per-form CSVs.

#### Step 5: Verify Data Ingestion

The Glow API fetches the full dataset from ODK Central only when a vintage is cut; until the first cut, the dashboard shows a "waiting for data" notice with live counts. Between cuts the API polls only the fields behind those counts, hourly by default (`GLOW_DATA_REFRESH_HOURS`). Local dev's `glow-init` cuts the first vintage for you. To pull fresh data, cut another (Admin page, or `glow-api vintages cut`), or restart the API to re-poll the counts:

```bash
docker compose restart api

# Check the API logs
docker compose logs -f api
```

You should see logs showing data being fetched from ODK Central and cached.

### Minimal Demo Data

For quick smoke testing, the checked-in demo dataset still exists, but the main
development/demo workflow now uses the canonical base-data plus transform flow
described above.
