#!/usr/bin/env bash
# Medora logical backup/restore drill (WS-F). DISPOSABLE TARGETS ONLY.
#
# Dumps SRC_DB with pg_dump -Fc, restores it into a NEW database DST_DB with
# pg_restore --exit-on-error --single-transaction under PGTZ=UTC, re-applies the
# database-level settings that -Fc does not carry, ANALYZEs, and proves the copy
# equal with catalog-fingerprint.sql and row-fingerprint.sql. Optionally runs
# preflight.sql on the restored copy. Exit status 0 only if every step passed and
# both fingerprints match.
#
# Usage (from anywhere; bash, also Git Bash on Windows):
#   PGBIN=/usr/lib/postgresql/19/bin \           # client tools >= the NEWER server; into a server before 17, use 16 (17+ sends a setting it refuses)
#   SRC_HOST=127.0.0.1 SRC_PORT=5432 SRC_DB=medora \
#   DST_HOST=127.0.0.1 DST_PORT=5433 DST_DB=medora_restore_drill \
#   OWNER=medora SUPERUSER=postgres RUNTIME_ROLE=medora_app \
#   OUT=/var/tmp/medora-drill-$(date +%Y%m%d) \
#   bash backend/prisma/ops/restore-drill.sh
#
# Environment:
#   PGBIN          directory holding pg_dump/pg_restore/psql (default: from PATH)
#   SRC_*/DST_*    source and destination host/port/database (DST_DB must not exist,
#                  or DROP_DST=1 to drop it first — never point DST at production)
#   OWNER          schema owner role (default medora); SUPERUSER (default postgres)
#   ROLES          1 = also copy global roles (pg_dumpall --roles-only, no passwords)
#                  from the source cluster to the destination cluster first (default 0:
#                  the destination must already have the roles — see the runbook §4)
#   RUNTIME_ROLE   if set, preflight.sql runs on the restored database for this role
#   PREFLIGHT_ARGS extra psql -v args for preflight (e.g. "-v target_major=19"); nothing else
#   COUNTS_ONLY    1 = row fingerprint without content md5 (large databases)
#   JOBS           >1 = parallel pg_restore -j N (drops --single-transaction)
#   DUMP           reuse an existing dump file instead of dumping SRC
#   Passwords: use ~/.pgpass or PGPASSWORD; nothing is written to argv.
#
# TLS (#398): a host other than localhost, 127.0.0.1, ::1 or a socket directory is refused,
# before connecting, unless PGSSLMODE=verify-full and PGSSLROOTCERT=<PEM CA bundle> are
# exported. They apply to BOTH sides: reach a local cluster without TLS by its socket
# directory (DST_HOST=/var/run/postgresql). PGSERVICE is refused.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/require-verified-tls.sh"
bin() { if [ -n "${PGBIN:-}" ]; then echo "$PGBIN/$1"; else echo "$1"; fi; }
PSQL="$(bin psql)"; PG_DUMP="$(bin pg_dump)"; PG_RESTORE="$(bin pg_restore)"; PG_DUMPALL="$(bin pg_dumpall)"; VACUUMDB="$(bin vacuumdb)"

: "${SRC_HOST:=127.0.0.1}" "${SRC_PORT:=5432}" "${SRC_DB:?SRC_DB is required}"
: "${DST_HOST:=127.0.0.1}" "${DST_PORT:=5432}" "${DST_DB:?DST_DB is required}"
: "${OWNER:=medora}" "${SUPERUSER:=postgres}" "${ROLES:=0}" "${COUNTS_ONLY:=0}" "${JOBS:=1}" "${DROP_DST:=0}"
: "${OUT:=./restore-drill-$(date +%Y%m%dT%H%M%S)}"

# Every connection below goes to one of these two hosts. Checked before anything is created.
tls_require_host SRC_HOST "$SRC_HOST"
tls_require_host DST_HOST "$DST_HOST"
# libpq reads a database name holding `=` or a URL as a connection string, which overrides -h.
case "$SRC_DB$DST_DB" in *=* | *://*) tls_refuse "SRC_DB and DST_DB must be plain database names." ;; esac
# A later -h or -d would redirect the preflight; only variables may be added.
expect_variable=
for arg in ${PREFLIGHT_ARGS:-}; do
  if [ -n "$expect_variable" ]; then expect_variable=; continue; fi
  case "$arg" in
    -v | --set | --variable) expect_variable=1 ;;
    -v?* | --set=* | --variable=*) ;;
    *) tls_refuse "PREFLIGHT_ARGS may only hold psql variables (-v name=value)." ;;
  esac
done
# A trailing -v would swallow the preflight's own -f, and nothing would be checked.
[ -z "$expect_variable" ] || tls_refuse "PREFLIGHT_ARGS ends with -v but no name=value."

mkdir -p "$OUT"
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$OUT/drill.log"; }
fail() { log "FAIL: $*"; exit 1; }
# psql on Windows writes CRLF; strip CR so captured values and diffs are portable.
src() { "$PSQL" -X -h "$SRC_HOST" -p "$SRC_PORT" "$@" | tr -d '\015'; }
dst() { "$PSQL" -X -h "$DST_HOST" -p "$DST_PORT" "$@" | tr -d '\015'; }

if [ "$SRC_HOST:$SRC_PORT:$SRC_DB" = "$DST_HOST:$DST_PORT:$DST_DB" ]; then fail "source and destination are the same database"; fi
log "drill: $SRC_HOST:$SRC_PORT/$SRC_DB -> $DST_HOST:$DST_PORT/$DST_DB (out $OUT)"
log "client: $("$PG_DUMP" --version)"
# A failed TLS check, login or address stops here, with the reason psql printed above it.
src_version=$(src -U "$OWNER" -d "$SRC_DB" -qAt -c 'show server_version') || fail "cannot connect to the source $SRC_HOST:$SRC_PORT/$SRC_DB"
dst_version=$(dst -U "$SUPERUSER" -d postgres -qAt -c 'show server_version') || fail "cannot connect to the destination $DST_HOST:$DST_PORT"
log "source server: $src_version  destination server: $dst_version"

# The client tools must be at least the newest server major involved: pg_dump
# refuses an older-client/newer-server pair, and pg_restore of a newer archive
# format fails mid-way. Checked up front so a drill never half-runs (PostgreSQL
# 19 is the development/test/staging target; use the 19 client utilities).
client_major="$("$PG_DUMP" --version | sed -E 's/.* ([0-9]+)(\.[0-9]+)?.*/\1/')"
src_major=$(( $(src -U "$OWNER" -d "$SRC_DB" -qAt -c 'show server_version_num') / 10000 ))
dst_major=$(( $(dst -U "$SUPERUSER" -d postgres -qAt -c 'show server_version_num') / 10000 ))
need_major=$(( src_major > dst_major ? src_major : dst_major ))
if [ "$client_major" -lt "$need_major" ]; then
  fail "client tools are PostgreSQL $client_major but a server is $need_major: use the $need_major (or newer) pg_dump/pg_restore (PGBIN)"
fi

# 1. Source fingerprints (before the dump, so the comparison is against what was dumped
#    only if the source is quiescent — run against a stopped-writes copy or a replica).
src -U "$OWNER" -d "$SRC_DB" -qAt -f "$here/catalog-fingerprint.sql" > "$OUT/src-catalog.txt"
src -U "$OWNER" -d "$SRC_DB" -qAt -v detail=1 -f "$here/catalog-fingerprint.sql" > "$OUT/src-catalog-detail.txt"
src -U "$OWNER" -d "$SRC_DB" -qAt -v counts_only="$COUNTS_ONLY" -f "$here/row-fingerprint.sql" > "$OUT/src-rows.txt"
# Database-level settings (ALTER DATABASE … SET): not in a -Fc archive.
src -U "$OWNER" -d "$SRC_DB" -qAt -c "SELECT coalesce(r.rolname, ''), c FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) c WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database()) ORDER BY 1, 2" | tr -d '\015' > "$OUT/src-db-settings.txt"
log "source: $(wc -l < "$OUT/src-rows.txt") tables, $(awk -F'|' '{s+=$2} END {print s}' "$OUT/src-rows.txt") rows, db settings: $(tr '\n' ';' < "$OUT/src-db-settings.txt")"

# 2. Dump (custom format; as the owner — works because RLS is not FORCEd; if FORCE is
#    ever enabled pg_dump must run as a BYPASSRLS role, it refuses rather than filtering).
if [ -z "${DUMP:-}" ]; then
  DUMP="$OUT/$SRC_DB.dump"
  t0=$(date +%s)
  PGTZ=UTC "$PG_DUMP" -h "$SRC_HOST" -p "$SRC_PORT" -U "$OWNER" -d "$SRC_DB" -Fc -Z 6 --no-password -f "$DUMP" 2> "$OUT/pg_dump.err" || fail "pg_dump (see pg_dump.err)"
  log "dump: $DUMP $(wc -c < "$DUMP") bytes in $(( $(date +%s) - t0 ))s"
fi
"$PG_RESTORE" -l "$DUMP" > "$OUT/dump.toc"
log "dump TOC entries: $(grep -vc '^;' "$OUT/dump.toc")"

# 3. Roles (global objects) — optional copy, passwords excluded (re-provision them).
if [ "$ROLES" = "1" ]; then
  "$PG_DUMPALL" -h "$SRC_HOST" -p "$SRC_PORT" -U "$SUPERUSER" --roles-only --no-role-passwords > "$OUT/roles.sql" 2> "$OUT/roles.err" || fail "pg_dumpall --roles-only"
  # "already exists" errors for roles present on the destination are expected and harmless.
  dst -U "$SUPERUSER" -d postgres -q -f "$OUT/roles.sql" > "$OUT/roles-apply.out" 2>&1 || true
  log "roles: applied $(grep -c '^CREATE ROLE' "$OUT/roles.sql") CREATE ROLE statements ($(grep -c 'already exists' "$OUT/roles-apply.out" || true) already existed)"
fi
# Every role the archive names (owners, grantees, default-privilege and policy roles).
"$PG_RESTORE" --schema-only -f "$OUT/schema.sql" "$DUMP"
{
  grep -oE '^ALTER [A-Z ]+ .* OWNER TO "?[A-Za-z_][A-Za-z0-9_]*"?;' "$OUT/schema.sql" | sed -E 's/.* OWNER TO "?([A-Za-z0-9_]+)"?;/\1/' || true
  grep -E '^(GRANT|REVOKE) ' "$OUT/schema.sql" | sed -E 's/.* (TO|FROM) (.*);$/\2/' | tr ',' '\n' || true
  grep -oE '^ALTER DEFAULT PRIVILEGES FOR ROLE "?[A-Za-z0-9_]+"?' "$OUT/schema.sql" | awk '{print $NF}' || true
  grep -A3 -E '^CREATE POLICY ' "$OUT/schema.sql" | grep -oE '^  TO .*' | sed -E 's/^  TO //' | tr ',' '\n' || true
} | sed -E 's/ WITH GRANT OPTION//; s/^ +| +$//g; s/"//g' | grep -vE '^(PUBLIC|public|CURRENT_USER|SESSION_USER|CURRENT_ROLE)?$' | sort -u > "$OUT/roles-referenced.txt"
missing_roles=$(while read -r r; do
  [ "$(dst -U "$SUPERUSER" -d postgres -qAt -c "SELECT 1 FROM pg_roles WHERE rolname = '$r'")" = "1" ] || echo "$r"
done < "$OUT/roles-referenced.txt")
log "roles referenced by the archive: $(tr '\n' ' ' < "$OUT/roles-referenced.txt")"
[ -z "$missing_roles" ] || fail "destination cluster lacks role(s) referenced by the dump: $(echo $missing_roles) — provision them first (runbook §4) or ROLES=1"

# 4. Destination database.
exists=$(dst -U "$SUPERUSER" -d postgres -qAt -c "SELECT 1 FROM pg_database WHERE datname = '$DST_DB'")
if [ "$exists" = "1" ]; then
  [ "$DROP_DST" = "1" ] || fail "destination database $DST_DB exists (DROP_DST=1 to replace it)"
  dst -U "$SUPERUSER" -d postgres -qAt -v ON_ERROR_STOP=1 -c "DROP DATABASE \"$DST_DB\" WITH (FORCE)"
fi
dst -U "$SUPERUSER" -d postgres -qAt -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$DST_DB\" OWNER \"$OWNER\" TEMPLATE template0 ENCODING 'UTF8'"
while IFS='|' read -r role setting; do
  [ -n "$setting" ] || continue
  name=${setting%%=*}; value=${setting#*=}
  if [ -z "$role" ]; then
    dst -U "$SUPERUSER" -d postgres -qAt -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DST_DB\" SET $name = '$value'"
  else
    dst -U "$SUPERUSER" -d postgres -qAt -v ON_ERROR_STOP=1 -c "ALTER ROLE \"$role\" IN DATABASE \"$DST_DB\" SET $name = '$value'"
  fi
  log "re-applied database setting: ${role:-*} $setting"
done < "$OUT/src-db-settings.txt"

# 5. Restore: UTC session (WS4-H1), stop at the first error, all-or-nothing.
t0=$(date +%s)
if [ "$JOBS" -gt 1 ]; then mode=(-j "$JOBS"); else mode=(--single-transaction); fi
PGTZ=UTC PGOPTIONS='-c timezone=UTC' "$PG_RESTORE" -h "$DST_HOST" -p "$DST_PORT" -U "$OWNER" -d "$DST_DB" \
  --exit-on-error "${mode[@]}" --no-password "$DUMP" 2> "$OUT/pg_restore.err" \
  || fail "pg_restore (see $OUT/pg_restore.err): $(head -3 "$OUT/pg_restore.err" | tr '\n' ' ')"
log "restore: ok in $(( $(date +%s) - t0 ))s ($(wc -l < "$OUT/pg_restore.err") stderr lines)"
"$VACUUMDB" -h "$DST_HOST" -p "$DST_PORT" -U "$OWNER" -d "$DST_DB" --analyze-only -q 2>> "$OUT/drill.log" || log "WARN: vacuumdb --analyze-only failed"

# 6. Verify.
dst -U "$OWNER" -d "$DST_DB" -qAt -f "$here/catalog-fingerprint.sql" > "$OUT/dst-catalog.txt"
dst -U "$OWNER" -d "$DST_DB" -qAt -v detail=1 -f "$here/catalog-fingerprint.sql" > "$OUT/dst-catalog-detail.txt"
dst -U "$OWNER" -d "$DST_DB" -qAt -v counts_only="$COUNTS_ONLY" -f "$here/row-fingerprint.sql" > "$OUT/dst-rows.txt"
rc=0
# extension_versions legitimately differs when the destination is a newer major version.
if diff <(grep -v '^extension_versions|' "$OUT/src-catalog.txt") <(grep -v '^extension_versions|' "$OUT/dst-catalog.txt") > "$OUT/catalog.diff"; then
  log "catalog fingerprint: identical ($(wc -l < "$OUT/src-catalog.txt") classes)"
else
  diff "$OUT/src-catalog-detail.txt" "$OUT/dst-catalog-detail.txt" > "$OUT/catalog-detail.diff" || true
  # pg_dump re-renders some expressions (e.g. `(ARRAY['a'::varchar])::text[]` becomes
  # `ARRAY[('a'::varchar)::text]`): equal meaning, different text. Compare again with
  # parentheses, spaces and the casts that differ stripped; if that matches, the
  # difference is deparse-only and is reported but does not fail the drill.
  norm() { grep -v '^extension_versions|' "$1" | sed -E 's/::(text|character varying)(\[\])?//g; s/[() ]//g' | sort; }
  if diff <(norm "$OUT/src-catalog-detail.txt") <(norm "$OUT/dst-catalog-detail.txt") > "$OUT/catalog-normalised.diff"; then
    log "catalog fingerprint: equal modulo expression deparse ($(grep -c '^<' "$OUT/catalog-detail.diff" || true) re-rendered object(s); see catalog-detail.diff)"
  else
    log "catalog fingerprint: DIFFERS — $(grep -c '^[<>]' "$OUT/catalog-normalised.diff" || true) line(s) after normalisation; see catalog-normalised.diff"
    rc=1
  fi
fi
if diff "$OUT/src-rows.txt" "$OUT/dst-rows.txt" > "$OUT/rows.diff"; then
  log "row fingerprint: identical ($(wc -l < "$OUT/dst-rows.txt") tables, $(awk -F'|' '{s+=$2} END {print s}' "$OUT/dst-rows.txt") rows)"
else
  log "row fingerprint: DIFFERS — see rows.diff"; rc=1
fi
if [ -n "${RUNTIME_ROLE:-}" ]; then
  # shellcheck disable=SC2086
  if dst -U "$OWNER" -d "$DST_DB" -v ON_ERROR_STOP=1 -v runtime_role="$RUNTIME_ROLE" ${PREFLIGHT_ARGS:-} \
       -f "$here/preflight.sql" > "$OUT/preflight.out" 2>&1; then
    log "preflight: PASSED"
  else
    log "preflight: FAILED — $(grep -E 'FAIL ' "$OUT/preflight.out" | sed 's/.*FAIL //' | tr '\n' ';')"; rc=1
  fi
fi
[ "$rc" = "0" ] && log "DRILL PASSED" || log "DRILL FAILED"
exit "$rc"
