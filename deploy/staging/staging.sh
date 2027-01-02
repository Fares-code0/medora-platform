#!/usr/bin/env bash
# Operates the one-server staging environment. Run as root on the server.
# STAGING ONLY, fictional data only. See README.md.
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
export MEDORA_ETC="${MEDORA_ETC:-/etc/medora-staging}"
BACKUPS="${MEDORA_BACKUPS:-/var/backups/medora-staging}"
KEEP_BACKUPS=7
SITE="$MEDORA_ETC/site.env"

say() { printf '\n== %s\n' "$*"; }
die() { printf 'staging: %s\n' "$*" >&2; exit 1; }
# Reads one value as text. The files are never sourced, so no value is ever run.
value() { sed -n "s/^$2=//p" "$1" | tail -n 1; }
compose() {
  local args=(-f "$HERE/compose.yaml")
  [ -z "${MEDORA_COMPOSE_EXTRA:-}" ] || args+=(-f "$MEDORA_COMPOSE_EXTRA")
  docker compose "${args[@]}" "$@"
}
# psql inside the database container, over its socket.
sql() { compose exec -T -u postgres postgres psql -X -q -v ON_ERROR_STOP=1 "$@"; }
owner_sql() { sql -U medora_owner -d medora "$@"; }
ops() { compose run --rm -T "$@"; }

load() {
  [ -f "$SITE" ] || die "$SITE is missing. Copy site.env.example there and fill it in."
  local key
  for key in STAGING_DOMAIN ACME_EMAIL SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD SMTP_FROM; do
    [ -n "$(value "$SITE" "$key")" ] || die "$key is empty in $SITE"
  done
  STAGING_DOMAIN="$(value "$SITE" STAGING_DOMAIN)"; ACME_EMAIL="$(value "$SITE" ACME_EMAIL)"
  [[ "$STAGING_DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || die "STAGING_DOMAIN must be a plain lower-case name"
  [ "$STAGING_DOMAIN" != staging.example.com ] || die "STAGING_DOMAIN is still the example"
  MEDORA_TAG="$(cat "$MEDORA_ETC/release" 2>/dev/null || echo none)"
  export STAGING_DOMAIN ACME_EMAIL MEDORA_TAG
}

# ── Secrets and certificates: made on this server, once, and never printed ──
random() { openssl rand -hex 24; }
once() { if [ -s "$1" ]; then cat > /dev/null; else cat > "$1"; fi; }

certificate() { # name uid
  local pki="$MEDORA_ETC/pki"
  # Also on files put back from a copy, which may have lost their owner.
  if [ -s "$pki/$1.key" ]; then chown "$2" "$pki/$1.key" "$pki/$1.crt"; fi
  if [ -s "$pki/$1.crt" ] && openssl x509 -checkend 2592000 -noout -in "$pki/$1.crt" > /dev/null; then return; fi
  openssl req -new -newkey rsa:3072 -nodes -subj "/CN=$1" -keyout "$pki/$1.key" 2> /dev/null |
    openssl x509 -req -CA "$pki/ca.crt" -CAkey "$pki/ca.key" -days 825 -sha256 \
      -extfile <(printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$1") -out "$pki/$1.crt" 2> /dev/null
  chown "$2" "$pki/$1.key" "$pki/$1.crt"
}

configure() {
  local s="$MEDORA_ETC/secrets" pki="$MEDORA_ETC/pki"
  # The folder is root's alone; the containers get single files.
  install -d -m 700 "$MEDORA_ETC" "$BACKUPS" "$s" "$pki"
  if [ ! -s "$pki/ca.key" ]; then
    openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 3650 -subj '/CN=Medora staging private CA' \
      -addext keyUsage=critical,keyCertSign,cRLSign -keyout "$pki/ca.key" -out "$pki/ca.crt" 2> /dev/null
  fi
  chmod 644 "$pki/ca.crt"
  certificate postgres 70; certificate redis 999
  [ -e "$MEDORA_ETC/tls.caddy" ] || echo "# Empty: certificates come from Let's Encrypt." > "$MEDORA_ETC/tls.caddy"

  random | once "$s/postgres-superuser"; random | once "$s/backup-key"
  once "$s/app.env" << S
OWNER_PASSWORD=$(random)
RUNTIME_PASSWORD=$(random)
REDIS_PASSWORD=$(random)
S3_SECRET_ACCESS_KEY=$(random)
JWT_SECRET=$(openssl rand -hex 48)
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)
DATABASE_CONTEXT_KEY=$(openssl rand -base64 32)
METRICS_TOKEN=$(random)
S
  once "$s/minio.env" << S
MINIO_ROOT_USER=medora-root
MINIO_ROOT_PASSWORD=$(random)
MINIO_KMS_SECRET_KEY=medora-staging:$(openssl rand -base64 32)
MINIO_BROWSER=off
S
  local app="$s/app.env" redis_password; redis_password="$(value "$app" REDIS_PASSWORD)"
  cat > "$s/redis.conf" << S
port 0
tls-port 6379
tls-cert-file /run/medora/redis.crt
tls-key-file /run/medora/redis.key
tls-ca-cert-file /run/medora/ca.crt
tls-auth-clients no
requirepass $redis_password
maxmemory 256mb
maxmemory-policy noeviction
appendonly yes
dir /data
S
  chown 999 "$s/redis.conf"
  cat > "$s/bucket.env" << S
S3_BUCKET=medora-staging
S3_ACCESS_KEY_ID=medora-api
S3_SECRET_ACCESS_KEY=$(value "$app" S3_SECRET_ACCESS_KEY)
S
  local common="APP_ENV=staging
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA_FILE=/run/medora/ca.crt
NODE_EXTRA_CA_CERTS=/run/medora/ca.crt
REDIS_URL=rediss://:$redis_password@redis:6379"
  cat > "$MEDORA_ETC/ops.env" << S
$common
DATABASE_URL=postgresql://medora_owner:$(value "$app" OWNER_PASSWORD)@postgres:5432/medora?schema=public
PGOPTIONS=-c lock_timeout=5s -c statement_timeout=0
S
  { echo "$common"
    cat "$s/bucket.env"
    grep -E '^SMTP_(HOST|PORT|USER|PASSWORD|FROM)=' "$SITE"
    grep -E '^CRITICAL_ROUTING_CLINICAL_APPROVAL=' "$SITE" || true
    # Optional. An empty or missing line leaves the setting off, so nothing is passed.
    grep -E '^(PATIENT_APP_MINIMUM_VERSION|SECURITY_STAFF_TWO_FACTOR_START)=.' "$SITE" || true
    grep -E '^(JWT_SECRET|DATA_ENCRYPTION_KEY|DATABASE_CONTEXT_KEY|METRICS_TOKEN)=' "$app"
    cat << S
PORT=3000
DATABASE_URL=postgresql://medora_app:$(value "$app" RUNTIME_PASSWORD)@postgres:5432/medora?schema=public
DATABASE_TENANT_CONTEXT=true
S3_ENDPOINT=https://files.$STAGING_DOMAIN
S3_REGION=us-east-1
S3_FORCE_PATH_STYLE=true
CLAMAV_HOST=clamav
APP_PUBLIC_URL=https://app.$STAGING_DOMAIN
CORS_ORIGINS=https://app.$STAGING_DOMAIN
COOKIE_DOMAIN=api.$STAGING_DOMAIN
TRUST_PROXY=172.30.0.10
RATE_LIMIT_ENABLED=true
JOBS_ENABLED=true
JOBS_DRIVER=inline
JOBS_INLINE_SINGLE_INSTANCE=true
S
  } > "$MEDORA_ETC/api.env"
}

# ── Release ────────────────────────────────────────────────────────────────
build() {
  [ -z "$(git -C "$REPO" status --porcelain)" ] || die "the checkout has local changes; staging runs a known commit"
  MEDORA_TAG="$(git -C "$REPO" rev-parse --short=12 HEAD)"; export MEDORA_TAG
  say "Building $MEDORA_TAG"
  docker build -t "medora-staging-api:$MEDORA_TAG" "$REPO/backend"
  docker build -t "medora-staging-ops:$MEDORA_TAG" -f "$HERE/ops.Dockerfile" "$REPO/backend"
  docker build -t "medora-staging-web:$MEDORA_TAG" -f "$HERE/web.Dockerfile" \
    --build-arg "VITE_API_BASE_URL=https://api.$STAGING_DOMAIN/api/v1" "$REPO/frontend"
}

# The API's own check of its settings, before the database is changed: a release
# that would not start must not migrate first. Prints names and rules, no value.
settings() {
  say "Checking the settings of the API"
  docker run --rm --network none --env-file "$MEDORA_ETC/api.env" -v "$MEDORA_ETC/pki/ca.crt:/run/medora/ca.crt:ro" \
    "medora-staging-api:$MEDORA_TAG" node -e \
    'try { require("./dist/config/env").loadEnv() } catch (error) { console.error(error.message); process.exit(1) }' ||
    die "the API would not start with these settings. Nothing was changed. Correct $SITE and run up again"
}

# Follows docs/multi-hospital/DATABASE_ROLES.md section 5. Safe to run again.
database() {
  local app="$MEDORA_ETC/secrets/app.env"
  say "Database roles, migrations and hardening"
  # Passwords go through standard input, never on a command line.
  sql -d postgres << S
SELECT 'CREATE ROLE medora_owner LOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medora_owner') \gexec
ALTER ROLE medora_owner PASSWORD '$(value "$app" OWNER_PASSWORD)' CREATEROLE;
SELECT 'CREATE DATABASE medora OWNER medora_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'medora') \gexec
ALTER DATABASE medora SET timezone = 'UTC';
-- preflight.sql reads server settings that only this role, or a superuser, may see.
GRANT pg_read_all_settings TO medora_owner;
S
  ops ops npm run --silent db:deploy
  ops ops npm run --silent db:status
  sed -e 's/__RUNTIME_ROLE__/medora_app/g' -e 's/__OWNER_ROLE__/medora_owner/g' \
    "$REPO/backend/prisma/roles/provision-runtime-role.sql" | owner_sql
  sed -e 's/__MAINTENANCE_LOGIN__/medora_audit_retention/g' \
    "$REPO/backend/prisma/roles/provision-audit-maintenance-role.sql" | owner_sql
  sql -d medora << S
ALTER ROLE medora_app LOGIN PASSWORD '$(value "$app" RUNTIME_PASSWORD)';
ALTER ROLE medora_app SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE medora_owner NOCREATEROLE;
S
  sed -e 's/__DATABASE__/medora/g' "$REPO/backend/prisma/roles/harden-database.sql" | sql -d medora
  { printf "%s '%s'\n" '\set context_key' "$(value "$app" DATABASE_CONTEXT_KEY)"
    cat "$REPO/backend/prisma/roles/provision-context-key.sql"; } | owner_sql

  say "Database checks"
  # No statement_timeout is set for the runtime role: that limit is undecided (#57).
  owner_sql -v runtime_role=medora_app -v target_major=19 -v allow_no_statement_timeout=1 \
    -v expected_latest="$(find "$REPO/backend/prisma/migrations" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | tail -n 1)" \
    -f /prisma/ops/preflight.sql
  compose exec -T -u postgres -e RUNTIME_ROLE=medora_app -e OWNER_ROLE=medora_owner \
    -e 'OWNER_URL=postgresql://medora_owner@/medora?host=/var/run/postgresql' \
    postgres bash /prisma/roles/verify-patient-scope-deploy.sh post
}

start() {
  say "Starting the API and the web app"
  compose up -d --wait --wait-timeout 300 api caddy ||
    { compose logs --tail 40 api; die "the API is not ready; see the lines above"; }
}

up() {
  load
  # Only here: backups and health go on without it.
  [ -n "$(value "$SITE" CRITICAL_ROUTING_CLINICAL_APPROVAL)" ] ||
    die "CRITICAL_ROUTING_CLINICAL_APPROVAL is empty in $SITE: staging does not start without the reference of the signed clinical decision (ADR-065)"
  configure; build; settings
  say "Starting the services"
  compose up -d --wait --wait-timeout 900 postgres redis minio clamav
  ops bucket
  # Before anything changes, keep a copy of a database that already exists.
  if [ -n "$(sql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'medora'")" ]; then backup; fi
  database
  ops ops npm run --silent db:seed:production
  local before; before="$(cat "$MEDORA_ETC/release" 2> /dev/null || true)"
  if [ -n "$before" ] && [ "$before" != "$MEDORA_TAG" ]; then echo "$before" > "$MEDORA_ETC/release.previous"; fi
  echo "$MEDORA_TAG" > "$MEDORA_ETC/release"
  start
  status
}

rollback() {
  load
  local tag="${1:-$(cat "$MEDORA_ETC/release.previous" 2> /dev/null || true)}"
  [ -n "$tag" ] || die "no earlier release is recorded"
  docker image inspect "medora-staging-api:$tag" "medora-staging-web:$tag" > /dev/null || die "no images for $tag"
  echo "$tag" > "$MEDORA_ETC/release"; MEDORA_TAG="$tag"; export MEDORA_TAG
  say "Back to $tag. The database keeps its migrations (backend/docs/ROLLBACK_PROCEDURE.md)"
  start; status
}

status() {
  compose ps --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.Ports}}'
  say "Readiness of $MEDORA_TAG"
  compose exec -T api node -e "fetch('http://localhost:3000/api/v1/ready').then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"
}

# ── Data ───────────────────────────────────────────────────────────────────
seed() { # [testers file] [--accept-tester-rows]
  local cmd=(npm run --silent db:seed:staging -- --confirm-database postgres:5432/medora) testers='' arg
  for arg; do
    case "$arg" in
      # The seed stops when it finds records it did not make. Once testers register themselves
      # that is expected, and this is how the operator says so. It never lifts the first-run check.
      --accept-tester-rows) cmd+=("$arg") ;;
      '') ;;
      -*) die "unknown option; usage: staging.sh seed [testers-file] [--accept-tester-rows]" ;;
      *) [ -z "$testers" ] || die "one testers file at a time"
         [ -f "$arg" ] || die "no such file: $arg"
         testers="$arg" ;;
    esac
  done
  if [ -z "$testers" ]; then ops ops "${cmd[@]}"; return; fi
  # Through standard input, so the addresses are never copied on the server.
  ops ops sh -c 'umask 077; cat > /tmp/testers.txt; exec "$@" --testers-file /tmp/testers.txt' sh "${cmd[@]}" < "$testers"
}

# Gives the four fictional doctors addresses that can receive mail: staging-doctor-1@<domain> and so on.
# Only at the staging domain, so never at a stranger's or a personal address. Not at the sender's domain:
# with a Gmail sender that would be gmail.com, where anyone can own these addresses.
# Links already mailed to them stop working, so running it again also shuts out whoever could read the old inbox.
doctor_mail() { # <domain>
  local domain="$1"
  [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "usage: staging.sh doctor-mail <domain>"
  [ "$domain" = "$STAGING_DOMAIN" ] || die "the domain must be STAGING_DOMAIN"
  owner_sql -v "domain=$domain" << 'S'
BEGIN;
SELECT count(*) = 4 AS seeded FROM users u JOIN doctors d ON d.user_id = u.id WHERE u.public_id ~ '^usr_staging_doctor_[1-4]$' \gset
\if :seeded
\else
  \warn 'the four fictional doctors are not all there; run ./staging.sh seed first'
  ROLLBACK;
  SELECT 1/0 AS stopped;
\endif
UPDATE users SET email = 'staging-doctor-' || right(public_id, 1) || '@' || :'domain', updated_at = now()
 WHERE public_id ~ '^usr_staging_doctor_[1-4]$';
UPDATE doctors d SET contact_email = u.email, updated_at = now()
  FROM users u WHERE u.id = d.user_id AND u.public_id ~ '^usr_staging_doctor_[1-4]$';
UPDATE verification_tokens t SET used_at = now()
  FROM users u WHERE u.id = t.user_id AND u.public_id ~ '^usr_staging_doctor_[1-4]$' AND t.used_at IS NULL;
COMMIT;
SELECT display_name AS doctor, email AS address FROM users WHERE public_id ~ '^usr_staging_doctor_[1-4]$' ORDER BY public_id;
S
  echo "Each doctor sets a password with \"Forgot password\". Nobody was given one."
}

backup() {
  local file old; file="$BACKUPS/medora-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
  # A dump holds the context signing key, so it is encrypted before it reaches the disk.
  compose exec -T -u postgres postgres pg_dump -Fc -d medora < /dev/null |
    openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$MEDORA_ETC/secrets/backup-key" -out "$file.part"
  # The checksum shows a file that was cut short or changed later, before anybody relies on it.
  (cd "$BACKUPS" && sha256sum "$(basename "$file").part" | sed 's/\.part$//' > "$file.sha256")
  mv "$file.part" "$file"
  find "$BACKUPS" -name 'medora-*.dump.enc' | sort | head -n "-$KEEP_BACKUPS" |
    while read -r old; do rm -f -- "${old:?}" "${old:?}.sha256"; done
  echo "Backup: $file"
}

matches_checksum() { (cd "$BACKUPS" && sha256sum -c "$(basename "$1").sha256"); }
newest_backup() { find "$BACKUPS" -name 'medora-*.dump.enc' | sort | tail -n 1; }

# Read-only. Exit status 1 when something needs a person; docs/runbooks/ALERTS.md says what.
health() {
  local file rc=0
  file="$(newest_backup)"
  # Nightly, so 26 hours leaves room for a slow run.
  if [ -z "$file" ]; then echo "ALERT backup: there is none"; rc=1
  elif [ -n "$(find "$file" -mmin +1560)" ]; then echo "ALERT backup: the newest is over 26 hours old ($(basename "$file"))"; rc=1
  else echo "OK    backup: $(basename "$file")"; fi
  sql -d medora -f /prisma/ops/health-check.sql 2>&1 | sed 's/^psql:[^ ]* NOTICE:  //' || rc=1
  status || rc=1
  return "$rc"
}

restore_check_cleanup() {
  compose exec -T -u postgres postgres rm -rf /tmp/check.dump /tmp/restore-check
  sql -d postgres -c 'DROP DATABASE IF EXISTS medora_restore_check WITH (FORCE)'
}

# Restores the newest backup into a second database, compares every table, drops it.
restore_check() {
  local file rc=0
  file="$(newest_backup)"
  # The nightly file is checked first, while everything still runs.
  if [ -n "$file" ]; then
    matches_checksum "$file" || die "the newest backup does not match its checksum, or has none. The API was not stopped. Find out why, then run: staging.sh backup"
  fi
  say "Restore check. The API stops while it runs"
  # Whatever fails from here on, the API comes back and no readable copy stays behind.
  trap 'restore_check_cleanup || true; start' EXIT
  compose stop api
  # The comparison needs a dump of the database as it is now, so it is made after the stop.
  backup; file="$(newest_backup)"
  matches_checksum "$file"
  openssl enc -d -aes-256-cbc -pbkdf2 -pass "file:$MEDORA_ETC/secrets/backup-key" -in "$file" |
    compose exec -T -u postgres postgres sh -c 'umask 077; cat > /tmp/check.dump'
  compose exec -T -u postgres -e SRC_HOST=/var/run/postgresql -e DST_HOST=/var/run/postgresql \
    -e SRC_DB=medora -e DST_DB=medora_restore_check -e DROP_DST=1 -e OWNER=medora_owner -e SUPERUSER=postgres \
    -e RUNTIME_ROLE=medora_app -e 'PREFLIGHT_ARGS=-v target_major=19 -v allow_no_statement_timeout=1' \
    -e DUMP=/tmp/check.dump -e OUT=/tmp/restore-check postgres bash /prisma/ops/restore-drill.sh || rc=$?
  restore_check_cleanup
  trap - EXIT
  start
  [ "$rc" = 0 ] || die "the restore check FAILED"
  echo "The backup restores and matches."
}

schedule() {
  cat > /etc/cron.d/medora-staging << S
# Nightly encrypted backup, 02:15 server time.
15 2 * * * root $HERE/staging.sh backup >> /var/log/medora-staging-backup.log 2>&1
S
  chmod 644 /etc/cron.d/medora-staging; echo "Nightly backup scheduled."
}

case "${1:-}" in
  up) up ;;
  check) load; configure; echo "Settings and secrets are ready." ;;
  status) load; status ;;
  health) load; health ;;
  rollback) rollback "${2:-}" ;;
  admin)
    load; [ -n "${2:-}" ] || die "usage: staging.sh admin <email>"
    compose exec -T api node dist/cli/bootstrap-admin.js --email "$2" --confirm ;;
  seed) load; seed "${@:2}" ;;
  remove-tester)
    load; [ -n "${2:-}" ] || die "usage: staging.sh remove-tester <account id>"
    ops ops npm run --silent db:seed:staging -- --confirm-database postgres:5432/medora --accept-tester-rows --remove-tester "$2" ;;
  doctor-mail) load; doctor_mail "${2:-}" ;;
  backup) load; backup ;;
  restore-check) load; restore_check ;;
  schedule) load; schedule ;;
  metrics) load; compose exec -T api node -e "fetch('http://localhost:3000/api/v1/metrics',{headers:{authorization:'Bearer '+process.env.METRICS_TOKEN}}).then(async r=>console.log(await r.text()))" ;;
  logs) load; compose logs --tail 200 "${2:-api}" ;;
  *) echo "usage: staging.sh check | up | status | health | admin <email> | seed [testers-file] [--accept-tester-rows] | remove-tester <account id> | doctor-mail <domain> | backup | restore-check | schedule | rollback [tag] | logs [service] | metrics"; exit 2 ;;
esac
