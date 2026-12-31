# Portable core deployment

Date: 2026-10-20
Status: draft for review

## Intent

GLOW must deploy anywhere Docker Compose runs: AWS, Azure, GCP, Asian providers
(including mainland China), and custom/virtual servers. Today's deployment is
AWS-only (Packer, Terraform, SSM, Cognito, S3, CloudWatch, EBS snapshots, plus a
desktop GUI). We replace it with one portable package that a capable local team
can install themselves.

Restrictions in some regions (registry access, ICP filing, data residency) are
part of *why* deployment is local: the local team owns the server and the
deployment; we ship them an easy package and clear docs. We do not hand-hold.

Project is pre-alpha. No existing deployment needs migrating or preserving. No
backwards compatibility.

### Primary target and extensions

The design is biased towards one case: **a Linux VM (local, on-prem, or remote)
running Docker Compose.** Everything else is treated as an extension of it:

- **Cloud VMs** (AWS EC2, Azure VMs, GCP Compute Engine, Tencent CVM, Alibaba
  ECS, etc.) are the primary case on someone else's hardware. Operators add
  their provider's firewall/security group, block storage, DNS, and object
  storage (as the off-site backup copy). Cloud-specific remote access (e.g.
  AWS SSM with SSH disabled) is the operator's choice and documented, not
  tooled.
- **Custom/virtual server setups** (on-prem hypervisors, bare metal, private
  clouds) are the primary case directly.
- **Managed container platforms and cloud packaging** (ECS, Azure Container
  Apps, Cloud Run, Kubernetes, marketplace images, per-cloud IaC modules) are
  **not supported in this project**. Operators may try them; the hosting doc
  names them and the risks/gaps (no `glowctl`, persistent volumes, backups).
  The core should not add host assumptions beyond Compose that would make
  them harder later, but no work targets them now.

## The operator

A local team with: a Linux server (one or two), a domain they control, an OIDC
provider they trust, and someone comfortable at a shell.

**Success:** by the end of day one they have a demo site and a production site
running, and production has a proven backup.

## Goals

1. One release package per version, runnable with only Docker (Compose v2) and
   the `glowctl` binary on the host.
2. Secure by default: only the reverse proxy publishes ports; TLS on.
3. Reliable, usable backups, restorable onto a fresh server.
4. Safe updates the local team triggers when they choose, with automatic
   rollback.
5. Works without reliable internet access to GitHub/GHCR (offline bundle).
6. Ships centrally managed ODK forms with each release.

## Non-goals

- Deployment GUI (deleted).
- Cloud-specific infrastructure tooling (Terraform/Packer modules for any cloud).
  The hosting doc describes what to provision; teams provision it.
- High availability, multiple servers, scalable/orchestrated components (k8s
  etc.). One server per install. Possibly revisited in a later project.
- Creating users inside the operator's identity provider. OIDC has no standard
  user-creation API.
- Bundling an identity provider.
- Monitoring/alerting. We expose signals; teams wire them into their own
  observability.
- Changes to the dashboard admin role. Its future is an open question handled
  separately; this project keeps the current permission model.
- Tooling for running demo and production on the same server. Supported, but
  the operator adjusts ports/proxying by hand (documented).

## Anti-goals (would make this a failure even if it works)

- Anything that needs AWS (or any single provider) to function.
- Services other than the proxy reachable from outside the host.
- Backups that exist but haven't been shown to restore.
- A backup encryption key that dies with the server.
- Compiling/building images on the operator's server.

## Constraints

- Host needs only: Linux, Docker Engine + Compose v2 plugin, the `glowctl`
  binary, outbound internet *or* an offline bundle. Operators are expected to be
  able to install a given toolchain version; no constraint beyond that.
- Must work where GHCR/GitHub are unreachable (offline bundle path is
  first-class, not a fallback).
- Personal data rules from `AGENTS.md` still hold; vintages are unsuppressed and
  identifiable, so they get the same protection as the databases.
- `AGENTS.md` dev rules apply (TDD, ruff, SemVer, dashboard DoD).

## Decided design

### Time handling

All times are UTC internally (storage, logs, schedulers, API payloads with
`Z`/offset). The host/container timezone must not affect behaviour (a
POSIX `TZ` like `BST-1` must not crash anything). The dashboard shows
instants in the viewer's own timezone with the zone labelled, so it works for
users anywhere. The one deliberate local-time concept is `PERIOD_TIMEZONE`:
academic-period bucketing follows the school calendar, converted explicitly
from UTC.

### Package

Each release `vX.Y.Z` publishes:

- **Public** container images on GHCR for every service we build (api,
  dashboard, ODK postgres, enketo, plus any `glowctl` helper image), pinned
  **by digest** in the release compose file. No registry credentials needed.
- A release archive: compose file, `glow.env.example`, `glowctl` static
  binaries (linux amd64/arm64), central ODK forms (`odk-forms/`), hosting docs.
- An offline bundle: the release archive plus `docker save` of every image
  (ours and third-party), with a SHA-256 checksum file. We publish the file and
  checksum; getting it to a team that can't reach GitHub happens out of band
  (not our tooling's concern). Splitting into parts to fit hosting limits is
  fine.

The host never runs `docker build` and never needs `git`.

### Configuration

One file, `glow.env`, about ten settings an operator must fill:

- `GLOW_DOMAIN` (serves `<domain>`, `api.<domain>`, `odk.<domain>`, as today)
- `GLOW_OIDC_ISSUER`, `GLOW_OIDC_CLIENT_ID` (dashboard is a public PKCE client;
  no secret)
- `GLOW_TLS_MODE`: `acme` (default, Let's Encrypt), `files` (operator-provided
  cert/key paths), `off` (operator terminates TLS in their own proxy)
- `GLOW_HTTP_PORT` / `GLOW_HTTPS_PORT` (default 80/443)
- `GLOW_DEMO_MODE` (default `false`)
- `GLOW_BACKUP_PATH` (host path for the backup repository)
- SMTP settings for ODK (optional; without them ODK can't send email)

Everything else (DB passwords, secret keys, backup encryption key) is generated
by `glowctl install` into a state directory, never typed by the operator.

### Network exposure

- A reverse proxy container (Caddy, my call: built-in ACME, small config) is the
  **only** service publishing ports.
- api, dashboard, ODK nginx publish nothing; reached over internal networks.
- ODK's nginx runs with `SSL_TYPE=upstream` behind the proxy.

### Login (bring your own OIDC)

- Every hosting approach requires a reputable OIDC provider (Entra ID, Google,
  Keycloak, Cognito, a home-rolled one; any compliant issuer) for production.
  Demo mode keeps its existing no-login behaviour and needs no OIDC settings
  (my call: `install` requires `GLOW_OIDC_*` unless `GLOW_DEMO_MODE=true`;
  existing settings validation already forbids both together). The demo login
  is open by design; demo data is fictional.
- API verifies tokens via OIDC discovery (`<issuer>/.well-known/openid-configuration`
  then JWKS), checking `iss` and `aud`. No provider-specific code.
- Dashboard uses discovery for authorize/token endpoints instead of the
  Cognito-shaped URL.
- **Users are created by email address**, by an admin (dashboard and
  `glowctl users add <email> [--school <id>]... [--admin]`). The account starts
  unlinked. `glowctl install` (production) asks for the first admin's email
  and pre-registers it (my call).
- On first sign-in, if the token's `email` matches an unlinked user **and**
  `email_verified` is `true`, GLOW links the token's `sub` to that user.
  After linking, `sub` is the identity; email is only display.
- Signed-in users with no matching pre-registered email get a "no access" page.
  GLOW never auto-creates users.
- **Trust model** (documented in deployment docs): GLOW trusts the operator's
  provider to verify email ownership. A provider that issues
  `email_verified: true` for unverified addresses lets anyone claim a
  pre-registered account.
- Rename `cognito_sub` to `oidc_sub`; drop `cognito:username` handling and the
  boto3 bootstrap path.

### Vintages

Stored on the local filesystem inside the state directory (covered by backups).
S3 support and `boto3` are removed.

### Backups

- Tool: restic (encrypted, deduplicated). Repository at `GLOW_BACKUP_PATH`.
- Contents: `pg_dump` of the GLOW and ODK databases, ODK secrets, `glow.env`
  plus generated secrets, audit logs, vintages.
- Schedule: **hourly, always**. No "collection wave mode"; dedup makes quiet
  periods nearly free. Runs as a service in the compose stack (my call: so it
  works on any compose host without systemd/cron setup).
- **Off-site copy is the operator's job** (rclone/rsync/their cloud's sync on
  `GLOW_BACKUP_PATH`). Docs mark it as required.
- **Encryption key:** generated at install. `glowctl install` prints it once and
  tells the operator to store it off the server. Without it, off-site backups
  are useless after disk loss.
- Verification: a scheduled restore test (weekly, my call) restores the latest
  snapshot into a throwaway Postgres and checks it loads. Result feeds
  `glowctl status`.
- `glowctl backup` takes an on-demand snapshot.
- `glowctl restore [snapshot]` onto a fresh install of the same version:
  restores databases, secrets, config, vintages, then health-checks.

### Updates

`glowctl update <version>` (or `--bundle <file>` offline), in this order:

1. Fetch release (or `docker load` the bundle) and pull images.
2. Validate config against the **new** version (see Config validation); abort
   with zero downtime if rejected.
   Also refuse (non-demo) if the new version's suppression rules differ from
   the running version's (carried over from the AWS tool's
   `check_suppression_rules`: the same dataset must never be releasable under
   two coarsenings; rule changes need a fresh deployment). Compare a hash of
   `suppression.yaml` read from the running and new API images (e.g.
   `glow-api suppression-hash`). Unknown running version also refuses. Demo
   mode: allowed with a note.
3. Take a backup (as late as possible, to minimise loss on rollback).
4. Recreate containers whose image changed (Compose does this natively).
   GLOW-only releases don't touch ODK, so collection continues.
5. Migrations run on API start (existing behaviour).
6. Health checks.
7. On failure: restore previous images **and**, from the step-3 backup, the
   databases of the services whose images changed (my call: always restore
   rather than detect whether a migration ran). A GLOW-only release restores
   only the GLOW database, so ODK submissions taken during the update survive.
   A release touching ODK has ODK down during the swap anyway, so restoring
   its database loses only submissions from before the swap started.

Refuses downgrades. Release notes flag security releases and list which
services changed (GLOW-only vs ODK).

### `glowctl`

Written in **Go** (decided): one static binary per arch, no host runtime,
standard library for HTTP/JSON/subprocess, `go test`. Native on the host, not
containerised. It shells out to `docker compose`; restic and `pg_dump` run in
containers. The ODK setup logic in `activate-stack.sh` and
`scripts/odk/odk-api-helper.sh` is ported to Go. `glowctl users ...` delegates
to the API's own CLI via `docker compose exec api glow-api users ...` (extend
`api/src/glow_api/cli.py` as needed), so user logic stays in Python. Commands:

- `install`: validate `glow.env`, generate secrets, start stack, run the ODK
  setup formerly in `deploy/aws/runtime/activate-stack.sh` (now `glow-deploy-aws/deploy/aws/runtime/activate-stack.sh`, or `git show 6d6048b:deploy/aws/runtime/activate-stack.sh`) (ODK users, project,
  forms, demo seed), health-check, take first backup, print backup key.
- `update`, `backup`, `restore`: as above.
- `status`: service health, last backup age, last restore-test result. Exits
  non-zero if unhealthy, last backup older than 2 hours, or last restore test
  failed. Meant for the operator's monitoring.
- `doctor`: warns on backup path on the same filesystem as data, TLS off without
  a note, default ports clashing, missing SMTP.
- `users add|list|disable|grant` (`grant` sets schools and/or admin).

### Config validation

Two layers, each validating what it owns (decided):

1. **`glowctl` (Go) validates `glow.env`**: typed struct plus explicit checks
   (TLS mode enum, port ranges, backup path exists and writable, OIDC issuer is
   HTTPS, required keys present unless demo mode). Errors per key, before
   anything runs. `glowctl` then derives the API's settings (internal ODK URL,
   CORS origins from domain, generated secrets).
2. **The API image validates its own settings**: new command
   `glow-api config check` instantiates `Settings()` and exits non-zero with
   pydantic's error. `glowctl` runs it via `docker compose run --rm api ...`
   with the derived env, on `install`, and on `update` using the *new* image
   before any downtime. Same code that runs in production: coercion and
   cross-field validators intact, no drift.

No JSON Schema in the validation path. Exporting one from pydantic for docs or
editor support is optional extra, not required.

### ODK forms

Centrally managed (decision may be revisited):

- Releases ship the central forms. `install` and `update` publish any central
  form that is new or changed, reusing the existing change tracking in
  `activate-stack.sh` (`odk-forms-state.json`).
- `glowctl` only touches forms it ships. Teams may add their own local forms in
  ODK; those are never modified or removed.
- A form publish is not undone on rollback (ODK can't cleanly un-publish).
  Release notes flag releases that change forms, so teams can time them outside
  collection waves.

### ODK accounts

Unchanged from today (my call): ODK web users use ODK's local passwords;
`install` generates the ODK admin and API credentials into the state directory
and `glowctl` prints where to find them. ODK OIDC is not configured.

### Logs

Docker `json-file` driver with size rotation on every service. Audit log stays
on disk (backed up). CloudWatch agent removed.

### Docs

- `DEPLOYMENT.md`: install, configure, day-two operations, OIDC trust model,
  off-site backup requirement, backup key custody.
- One hosting-approaches doc covering, each with a stack sketch and added
  risks: local/on-prem VM or bare metal; remote VM on AWS, Azure, GCP, and
  Asian providers (Tencent, Alibaba), including provider firewalls, disks, and
  object storage for off-site backups; AWS without SSH (SSM-only access); demo
  + production on one host; offline/China-mainland considerations (ICP,
  registry mirrors); managed container platforms (unsupported, with why).

### AWS spin-out (first step)

AWS deployment continues in a **sibling repository**, so its context isn't
lost. Spin it out *before* deleting anything here:

1. Extract with history preserved (`git filter-repo` or `git subtree split`)
   into a new repo (name my call: `glow-aws-deploy`, same GitHub org):
   `deploy/aws/`, `.github/workflows/gui-release.yml`,
   `.github/workflows/deploy-aws-tests.yml`, `.github/workflows/terraform.yml`,
   `.github/scripts/build-appimage.sh`, and the AWS/GUI sections of
   `AGENTS.md` and `DEPLOYMENT.md` as its README context.
2. Its README records that it targets this repo's last pre-portable tag
   (Cognito/S3/`activate-stack.sh` era) and will not work against the portable
   core until reworked.
3. Reworking it to consume the portable release package (provision VM,
   SSM-only access, run `glowctl`) is **out of scope** here; the GUI may be
   dropped there too.

Creating the repo is outward-facing: confirm with the project owner at
execution time.

### Deletions (after spin-out)

`deploy/aws/` entirely, `gui-release.yml`, `deploy-aws-tests.yml`,
`terraform.yml`, `.github/scripts/build-appimage.sh`, the `gui-v*` tag
namespace, Cognito/S3/boto3 code and settings, AWS/GUI sections and references
in `AGENTS.md`, `DEPLOYMENT.md`, `README.md`, `CONTRIBUTING.md`,
`odk-forms/README.md`, `development/agents/MOCK_DATA.md`, and comments in
`compose*.yml` that point at `deploy/aws`; `mailpit` from the production
compose (dev only).

### Testing

CI end-to-end on a plain Linux runner: install from the release artifacts
(demo mode), backup, restore onto a clean state, update from previous version,
forced-failure update rolls back. Existing `scripts/smoke_compose.sh` is the
starting point.

## Left to the builder

- Exact compose structure: whether the dev `compose.yml` gains `image:` keys and
  CI renders a digest-pinned release file, or a separate release compose file.
- How the dev workflow (`compose.override.yml`, local builds) coexists with
  image-based releases.
- Image architectures (amd64 at minimum; arm64 if every upstream image,
  including ODK's, supports it).
- restic invocation details, retention policy (sensible default, e.g. 48
  hourly / 30 daily / 12 monthly), and helper-image contents.
- Discovery caching and JWKS refresh in the API verifier.
- Dashboard UX for the "no access" page and email-based user creation.
- Version-to-version compatibility checks beyond "no downgrades".
