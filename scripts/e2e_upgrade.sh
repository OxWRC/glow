#!/usr/bin/env bash
# Upgrade from the last published release (#62): install the real archive of
# the latest GitHub release (its GHCR images, production mode), write data
# (a user, a school, an API key, ODK submissions, a vintage), then
# `glowctl update` - with that release's glowctl, as an operator would - to a
# release built from this checkout, and check the data came through.
#
# Usage: scripts/e2e_upgrade.sh
# Needs what scripts/e2e_lifecycle.sh needs, plus gh (to find and download the
# release; set GH_TOKEN in CI) and network access to GitHub and GHCR.
# Runs as GLOW_INSTANCE=upgrade (compose project glow-upgrade).
#
# E2E_UPGRADE_FROM=vX.Y.Z upgrades from that release instead of the latest.
# E2E_SKIP_BUILD=1 reuses glow-e2e/glow-*:<next> images already built.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

# Upgrades from releases at or below this tag are a documented reset (v0.3.0
# reset v0.2.x data). When a breaking change documents a reset, set this to
# the latest release: the check is skipped until the next release ships.
RESET_UPTO=v0.2.3

REG=glow-e2e DOMAIN=glow.test ADMIN=admin@example.org EXTRA_USER=upgrade-user@example.org
SCHOOL="E2E Upgrade School"
SUBMISSIONS=$ROOT/scripts/e2e_upgrade_submissions.xml
SUDO=""
[ "$(id -u)" = 0 ] || SUDO="sudo -n"

CURRENT="setup"
step() { CURRENT="$*"; printf '\n[upgrade] ===== %s =====\n' "$*"; }
die() { echo "[upgrade] FAIL [$CURRENT]: $*" >&2; exit 1; }
older_or_same() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n1)" = "$1" ]; }

LAST=${E2E_UPGRADE_FROM:-$(gh release view --json tagName -q .tagName)}
[[ $LAST =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || die "last release '$LAST' is not vX.Y.Z"
NEXT=v${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))
if older_or_same "$LAST" "$RESET_UPTO"; then
  echo "::notice::upgrade check skipped: upgrading from $LAST is a documented reset (RESET_UPTO=$RESET_UPTO)"
  exit 0
fi
echo "[upgrade] $LAST (published) -> $NEXT (this checkout)"

docker image inspect busybox:1.36 >/dev/null 2>&1 || docker pull -q busybox:1.36 >/dev/null ||
  die "cannot get busybox:1.36"

# Who holds 80/443 (a GitHub runner has failed to bind 443 on the proxy's
# first start, cause unknown): printed on a busy port and on any failure.
port_owners() { $SUDO ss -ltnp '( sport = :80 or sport = :443 )' 2>&1 || ss -ltn '( sport = :80 or sport = :443 )'; }
if [ -n "$(ss -ltnH '( sport = :80 or sport = :443 )')" ]; then
  port_owners >&2
  die "host port 80 or 443 is already in use (listeners above)"
fi
PROJECT=glow-upgrade
if [ -n "$(docker ps -aq --filter label=com.docker.compose.project=$PROJECT)" ]; then
  die "a compose project named $PROJECT already exists on this host; refusing to touch it"
fi

WORK=$(mktemp -d "${TMPDIR:-/tmp}/glow-upgrade.XXXXXX")
VOLS_BEFORE=$(docker volume ls -q)
PARENT=$WORK/releases STATE=$WORK/state BACKUPS=$WORK/backups CERTS=$WORK/certs
DL=$WORK/download BUNDLE=$WORK/bundle SNAP=$WORK/snap
mkdir -p "$PARENT" "$STATE" "$BACKUPS" "$CERTS" "$DL" "$BUNDLE" "$SNAP"
OLD=$PARENT/glow-$LAST

cleanup() {
  local status=$?
  set +e
  if [ "$status" -ne 0 ]; then
    echo "[upgrade] FAILED in step: $CURRENT (exit $status) -- container logs follow" >&2
    echo "----- listeners on 80/443 -----" >&2
    port_owners >&2
    for c in $(docker ps -aq --filter label=com.docker.compose.project=$PROJECT); do
      echo "----- $(docker inspect --format '{{.Name}} {{.Config.Image}} {{.State.Status}}' "$c") -----" >&2
      docker logs --tail 60 "$c" 2>&1 | sed 's/^/    /' >&2
    done
  fi
  echo "[upgrade] cleaning up"
  local f=label=com.docker.compose.project=$PROJECT
  docker ps -aq --filter "$f" | xargs -r docker rm -f -v >/dev/null
  docker volume ls -q --filter "$f" | xargs -r docker volume rm >/dev/null
  docker network ls -q --filter "$f" | xargs -r docker network rm >/dev/null
  docker volume ls -q --filter dangling=true --filter label=com.docker.volume.anonymous |
    grep -vxF -e "$VOLS_BEFORE" -e '' | xargs -r docker volume rm >/dev/null
  docker run --rm -v "$WORK:/d" busybox:1.36 sh -c 'rm -rf /d/* /d/.[!.]*' >/dev/null 2>&1
  rm -rf "$WORK"
  [ "$status" -eq 0 ] && echo "[upgrade] PASS: $LAST -> $NEXT kept its data"
  exit "$status"
}
trap cleanup EXIT

gc() { # <release dir> <glowctl args...>
  local rel=$1; shift
  $SUDO "$rel/glowctl" "$@" --dir "$rel"
}
svc() { docker ps -q --filter label=com.docker.compose.project=$PROJECT --filter label=com.docker.compose.service="$1"; }
api() { docker exec "$(svc api)" glow-api "$@"; }
psql_in() { # <service> <sql>: runs as the container's own POSTGRES_USER/DB
  docker exec "$(svc "$1")" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "$0"' "$2"
}
via_proxy() { # <host> <path> [curl args...]
  local h=$1 p=$2; shift 2
  curl -fsS -k --noproxy '*' --max-time 60 --resolve "$h:443:127.0.0.1" "$@" "https://$h$p"
}
proxy_checks() {
  local h p
  for t in "$DOMAIN /en/login" "api.$DOMAIN /health" "odk.$DOMAIN /"; do
    read -r h p <<<"$t"
    via_proxy "$h" "$p" -o /dev/null || die "https://$h$p did not answer 200 through the proxy"
    echo "[upgrade] ok https://$h$p"
  done
}
deployed() { jq -r ".$1" "$STATE/deployment.json"; }

# Everything that must survive the update, one file each: identity fields
# only, as the two releases may format their listings differently. (Key use
# counts change: /export records each use.)
snapshot() { # <dir>
  local d=$1
  mkdir -p "$d"
  gc "$PARENT/current" users list | grep -o '[[:alnum:]._+-]*@[[:alnum:].-]*' | sort -u >"$d/users"
  psql_in api-db "select name || '|' || coalesce(odk_school_id, '') from schools order by 1" >"$d/schools"
  psql_in api-db "select coalesce(name, '') || '|' || coalesce(prefix, '') from api_keys order by 1" >"$d/api-keys"
  api vintages list | grep -o 'vintages/[^ ]*' >"$d/vintages"
  psql_in postgres14 "select (select count(*) from projects), (select count(*) from forms), (select count(*) from users), (select count(*) from submissions)" >"$d/odk-counts"
  psql_in postgres14 'select "instanceId" from submissions order by 1' >"$d/odk-instances"
  via_proxy "api.$DOMAIN" /query/vintage | jq -r .created_at >"$d/vintage-created"
}

# ---------------------------------------------------------------- download
step "download $LAST"
gh release download "$LAST" -D "$DL" -p "glow-$LAST.tar.gz" -p SHA256SUMS
(cd "$DL" && grep " glow-$LAST.tar.gz\$" SHA256SUMS | sha256sum -c -) || die "checksum mismatch for glow-$LAST.tar.gz"
tar xzf "$DL/glow-$LAST.tar.gz" -C "$PARENT"
[ -x "$OLD/glowctl" ] || die "glow-$LAST.tar.gz has no glowctl"

openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
  -keyout "$CERTS/privkey.pem" -out "$CERTS/fullchain.pem" -subj "/CN=$DOMAIN" \
  -addext "subjectAltName=DNS:$DOMAIN,DNS:api.$DOMAIN,DNS:odk.$DOMAIN" 2>/dev/null
chmod 0644 "$CERTS"/*.pem
# Production mode, as in e2e_lifecycle.sh: the OIDC issuer is never reached.
cat >"$OLD/glow.env" <<EOF
GLOW_DOMAIN=$DOMAIN
GLOW_OIDC_ISSUER=https://issuer.invalid/realms/glow
GLOW_OIDC_CLIENT_ID=glow-dashboard
GLOW_TLS_MODE=files
GLOW_TLS_CERT_DIR=$CERTS
GLOW_DEMO_MODE=false
GLOW_STATE_DIR=$STATE
GLOW_BACKUP_PATH=$BACKUPS
GLOW_INSTANCE=upgrade
EOF

# ---------------------------------------------------------------- 1 install
step "1 install $LAST (production, images from GHCR)"
$SUDO "$OLD/glowctl" install --dir "$OLD" --admin-email "$ADMIN"
[ "$(deployed version)" = "$LAST" ] || die "deployment.json version is $(deployed version), want $LAST"
proxy_checks

# ---------------------------------------------------------------- 2 data
step "2 write data: user, school, API key, ODK submissions, vintage"
gc "$OLD" users add "$EXTRA_USER"
# GLOW keeps only submissions from schools it knows, by the ID it generates.
SCHOOL_ID=$(api schools create "$SCHOOL" | sed -n 's/.*school ID=\([^)]*\)).*/\1/p')
[ -n "$SCHOOL_ID" ] || die "schools create printed no school ID"
# /query takes no anonymous callers in production; /export, with this key,
# reads the same pinned vintage.
API_KEY=$(api api-keys create --name e2e-upgrade | tail -n1)
[[ $API_KEY == glow_* ]] || die "api-keys create printed no key"
export_version() { via_proxy "api.$DOMAIN" /export -H "X-API-Key: $API_KEY" | jq -er .dataset_version; }
# runtime.env single-quotes values compose would mangle.
ODK_EMAIL=$($SUDO sed -n "s/^ODK_SYSADMIN_EMAIL=//p" "$STATE/runtime.env" | tr -d "'")
ODK_PW=$($SUDO sed -n "s/^ODK_ADMIN_PASSWORD=//p" "$STATE/secrets.env" | tr -d "'")
[ -n "$ODK_EMAIL" ] && [ -n "$ODK_PW" ] || die "no ODK admin credentials in $STATE"
ODK_TOKEN=$(jq -n --arg e "$ODK_EMAIL" --arg p "$ODK_PW" '{email: $e, password: $p}' |
  via_proxy "odk.$DOMAIN" /v1/sessions -H 'Content-Type: application/json' --data-binary @- | jq -r .token)
[ -n "$ODK_TOKEN" ] && [ "$ODK_TOKEN" != null ] || die "ODK login failed"
# shortcut: releases up to v0.3.2 gave the API's ODK user the wrong role (id 2,
# app-user), so it could not read forms; grant viewer as their fix (rerunning a
# fixed glowctl install) would. Delete once the last release is newer.
if older_or_same "$LAST" v0.3.2; then
  viewer=$(via_proxy "odk.$DOMAIN" /v1/roles -H "Authorization: Bearer $ODK_TOKEN" | jq -r '.[] | select(.system == "viewer") | .id')
  actor=$(via_proxy "odk.$DOMAIN" /v1/users -H "Authorization: Bearer $ODK_TOKEN" | jq -r '.[] | select(.email == "glow-api@'"$DOMAIN"'") | .id')
  [ -n "$viewer" ] && [ -n "$actor" ] || die "cannot find the viewer role or the API's ODK user"
  via_proxy "odk.$DOMAIN" "/v1/projects/1/assignments/$viewer/$actor" -X POST -o /dev/null -H "Authorization: Bearer $ODK_TOKEN" ||
    die "cannot grant the API's ODK user the viewer role"
fi
# The fixture targets the forms (and versions) the release publishes: a form
# version bump makes this step fail; regenerate the fixture then.
n=0
while IFS= read -r xml; do
  form=$(sed -n 's/^<data id="\([^"]*\)".*/\1/p' <<<"$xml")
  printf '%s' "${xml//<school>VBUG<\/school>/<school>$SCHOOL_ID</school>}" | via_proxy "odk.$DOMAIN" "/v1/projects/1/forms/$form/submissions" -o /dev/null \
    -H "Authorization: Bearer $ODK_TOKEN" -H 'Content-Type: application/xml' --data-binary @- ||
    die "submission $((n + 1)) to $form was refused"
  n=$((n + 1))
done <"$SUBMISSIONS"
echo "[upgrade] $n ODK submissions"
api vintages cut | tee "$WORK/cut.log"
grep -q ' ([1-9][0-9]* rows)' "$WORK/cut.log" || die "the vintage has no rows"
export_version >"$WORK/export.before" || die "/export failed before the update"
gc "$OLD" backup
snapshot "$SNAP/before"
grep -qx "$EXTRA_USER" "$SNAP/before/users" || die "$EXTRA_USER missing from users list"
grep -qF "$SCHOOL" "$SNAP/before/schools" || die "$SCHOOL missing from schools list"
[ "$(wc -l <"$SNAP/before/odk-instances")" -eq "$n" ] || die "ODK holds $(wc -l <"$SNAP/before/odk-instances") submissions, want $n"

# ---------------------------------------------------------------- 3 build
step "3 build $NEXT from this checkout"
if [ "${E2E_SKIP_BUILD:-}" != 1 ]; then
  BUILD_ARGS=()
  for v in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy NO_PROXY no_proxy; do
    [ -n "${!v:-}" ] && BUILD_ARGS+=(--build-arg "$v=${!v}")
  done
  b() { docker build "${BUILD_ARGS[@]}" -t "$REG/$1:$NEXT" "${@:2}"; }
  b glow-api api
  b glow-dashboard dashboard
  b glow-odk-postgres --target base odk-central/postgres
  b glow-enketo odk-central/enketo
  b glow-backup backup
fi
(cd glowctl && CGO_ENABLED=0 go build -trimpath -ldflags "-X main.version=$NEXT" -o "$WORK/glowctl" .)

# ---------------------------------------------------------------- 4 bundle
step "4 stage the $NEXT bundle"
# Our images get fake digests, which bundle.Load rewrites back to the local
# tags; third-party images get their real digests, pulled now, so services
# whose image did not change keep their containers as in a real update.
echo '{}' >"$WORK/digests.json"
{ GLOW_REGISTRY=$REG GLOW_VERSION=$NEXT GLOW_OIDC_ISSUER=x GLOW_OIDC_CLIENT_ID=x \
    docker compose --profile '*' -f compose.yml config --images
  GLOW_REGISTRY=$REG GLOW_VERSION=$NEXT GLOW_OIDC_ISSUER=x GLOW_OIDC_CLIENT_ID=x \
    docker compose --profile '*' -f compose.yml -f compose.demo.yml config --images
} | sort -u | while read -r ref; do
  case "$ref" in
    "$REG"/*) d="${ref%:*}@sha256:$(printf %s "$ref" | sha256sum | cut -c1-64)" ;;
    *)
      d="${ref%:*}@$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest.Digest}}' | tr -d '"')"
      docker pull -q "$d" >/dev/null || die "cannot pull $d"
      ;;
  esac
  jq --arg a "$ref" --arg d "$d" '.[$a] = $d' "$WORK/digests.json" >"$WORK/digests.tmp"
  mv "$WORK/digests.tmp" "$WORK/digests.json"
done
uv run -q --with pyyaml bash scripts/release/stage_release.sh "$WORK/stage/glow-$NEXT" "$NEXT" "$REG" "$WORK/digests.json"
install -m 0755 "$WORK/glowctl" "$WORK/stage/glow-$NEXT/glowctl"
tar czf "$BUNDLE/glow-$NEXT.tar.gz" -C "$WORK/stage" "glow-$NEXT"
docker save busybox:1.36 | gzip >"$BUNDLE/glow-images-$NEXT.tar.gz.part-00"
cp "$WORK/digests.json" "$BUNDLE/digests.json"
(cd "$BUNDLE" && sha256sum ./* | sed 's, \./, ,' >SHA256SUMS)

# ---------------------------------------------------------------- 5 update
step "5 update $LAST -> $NEXT with the $LAST glowctl"
set +e
gc "$PARENT/current" update "$NEXT" --bundle "$BUNDLE" --yes 2>&1 | tee "$WORK/update.log"
rc=${PIPESTATUS[0]}
set -e
[ "$rc" -eq 0 ] || die "update to $NEXT failed (exit $rc)"
# A rollback serves the old data too: only the version proves the update held.
[ "$(deployed version)" = "$NEXT" ] || die "deployment.json version is $(deployed version), want $NEXT"
[ "$(readlink "$PARENT/current")" = "glow-$NEXT" ] || die "current does not point at glow-$NEXT"
api_img=$(docker inspect --format '{{.Config.Image}}' "$(svc api)")
[ "$api_img" = "$REG/glow-api:$NEXT" ] || die "api runs $api_img, want $REG/glow-api:$NEXT"

# ---------------------------------------------------------------- 6 data
step "6 data intact, migrations at head, /export answers from the old vintage"
snapshot "$SNAP/after"
diff -r "$SNAP/before" "$SNAP/after" || die "data differs after the update (before/after above)"
for f in "$SNAP"/after/*; do echo "[upgrade] ok $(basename "$f") unchanged"; done
head=$(docker run --rm --entrypoint alembic "$REG/glow-api:$NEXT" heads | awk '{print $1}')
db=$(psql_in api-db 'select version_num from alembic_version')
[ -n "$head" ] && [ "$db" = "$head" ] || die "GLOW DB is at migration '$db', want head '$head'"
echo "[upgrade] ok GLOW DB at migration head $head"
export_version | diff "$WORK/export.before" - || die "/export does not serve the pre-update vintage"
echo "[upgrade] ok /export serves dataset $(cat "$WORK/export.before") from the pre-update vintage"
proxy_checks
gc "$PARENT/current" status || die "glowctl status failed after the update"
CURRENT="done"
