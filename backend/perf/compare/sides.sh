#!/usr/bin/env bash
# The two versions of the baseline comparison (perf/README.md, "Comparing with
# the baseline"): their databases, their APIs and their security checks.
#
#   sides.sh prepare   two fresh databases with equal synthetic data
#   sides.sh start     both APIs, as the restricted role, signed context on
#   sides.sh verify    refuse unless both APIs are held by RLS (exit 1)
#   sides.sh stop
#
# Run from backend/. The databases are new ones named medora_perf_cmp_*, on
# the server PERF_PG names, so the main load test's data is never shared.
# Needs BASELINE_DIR (a built checkout of the baseline), PERF_PG (owner URL
# without a database), RUNTIME_DB_PASSWORD, REDIS_URL and the API's settings.
set -euo pipefail

: "${BASELINE_DIR:?}" "${PERF_PG:?}" "${RUNTIME_DB_PASSWORD:?}" "${DATABASE_CONTEXT_KEY:?}"
RESULTS=${COMPARE_DIR:-perf/results/comparison}
mkdir -p "$RESULTS"
RESULTS=$(cd "$RESULTS" && pwd)
CURRENT_DIR=$PWD
HERE=$CURRENT_DIR/perf/compare
ROLE=medora_perf_app

dir_of() { if [ "$1" = baseline ]; then echo "$BASELINE_DIR"; else echo "$CURRENT_DIR"; fi; }
port_of() { if [ "$1" = baseline ]; then echo 3201; else echo 3202; fi; }
owner_of() { echo "$PERF_PG/medora_perf_cmp_$1"; }
runtime_of() { echo "postgresql://$ROLE:$RUNTIME_DB_PASSWORD@${PERF_PG##*@}/medora_perf_cmp_$1"; }

prepare() {
  local side owner
  for side in baseline current; do
    owner=$(owner_of "$side")
    # Fails if it exists: the data must be new, and nothing is ever dropped here.
    psql "$PERF_PG/postgres" -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE medora_perf_cmp_$side"
    (
      cd "$(dir_of "$side")"
      export DATABASE_URL="$owner?schema=public"
      npm run -s db:deploy
      npm run -s db:seed:production
      npx tsx perf/dataset/generate.ts --scale small
      sed -e "s/__RUNTIME_ROLE__/$ROLE/g" -e 's/__OWNER_ROLE__/perf/g' \
        prisma/roles/provision-runtime-role.sql | psql "$owner" -q -v ON_ERROR_STOP=1
      psql "$owner" -q -v ON_ERROR_STOP=1 -v pw="$RUNTIME_DB_PASSWORD" \
        <<< "ALTER ROLE $ROLE LOGIN PASSWORD :'pw';"
      psql "$owner" -v ON_ERROR_STOP=1 -v context_key="$DATABASE_CONTEXT_KEY" \
        -f prisma/roles/provision-context-key.sql
    ) > "$RESULTS/prepare-$side.log" 2>&1 || {
      echo "::warning::Preparing the $side version failed"
      tail -30 "$RESULTS/prepare-$side.log"
      return 1
    }
    psql "$owner" -q -c 'VACUUM ANALYZE'
    psql "$owner" -AtF ' | ' -v ON_ERROR_STOP=1 -f "$HERE/fingerprint.sql" > "$RESULTS/data-$side.txt"
  done
  psql "$PERF_PG/postgres" -q -c CHECKPOINT
  diff "$RESULTS/data-baseline.txt" "$RESULTS/data-current.txt" || {
    echo '::warning::The two versions do not have the same data'
    return 1
  }
  echo "equal data in both databases ($(wc -l < "$RESULTS/data-current.txt") counts compared)"
}

start() {
  local side port n=0 slow
  for side in baseline current; do
    port=$(port_of "$side")
    n=$((n + 1))
    slow=()
    # Validation only (perf/compare/slow-down.ts).
    if [ "$side" = current ] && [ -n "${SLOW_FACTOR:-}" ]; then
      slow=(--import "$HERE/slow-down.ts")
    fi
    # A Redis database of its own, so neither version reads the other's cache.
    (
      cd "$(dir_of "$side")"
      PORT=$port REDIS_URL="${REDIS_URL%/}/$n" DATABASE_URL="$(runtime_of "$side")?schema=public" \
        exec nohup node "${slow[@]}" dist/main.js
    ) > "$RESULTS/api-$side.log" 2>&1 &
    echo $! > "$RESULTS/api-$side.pid"
    for _ in $(seq 1 60); do
      kill -0 "$(cat "$RESULTS/api-$side.pid")" 2> /dev/null || break
      if curl -sf "http://localhost:$port/api/v1/health" > /dev/null; then continue 2; fi
      sleep 1
    done
    echo "::warning::The $side API did not become healthy"
    tail -50 "$RESULTS/api-$side.log"
    return 1
  done
}

# The checks perf-nightly.yml makes before its own load, on both versions.
verify() {
  local side owner runtime users flags forged keys rls
  fail() { echo "::error title=Security check::$side: $1"; exit 1; }
  for side in baseline current; do
    owner=$(owner_of "$side")
    runtime=$(runtime_of "$side")
    kill -0 "$(cat "$RESULTS/api-$side.pid")" 2> /dev/null || fail 'the API is not running'
    curl -sf "http://localhost:$(port_of "$side")/api/v1/health" > /dev/null || fail 'the API is not healthy'
    grep -q 'Signed tenant context enforced' "$RESULTS/api-$side.log" || fail 'signed tenant context is not enforced'
    ! grep -q 'bypasses Row-Level Security' "$RESULTS/api-$side.log" || fail 'the API role bypasses RLS'
    users=$(psql "$owner" -Atc "SELECT string_agg(DISTINCT usename::text, ',') FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'medora-api'")
    [ "$users" = "$ROLE" ] || fail "API sessions run as '$users'"
    flags=$(psql "$runtime" -Atc "SELECT rolsuper OR rolbypassrls OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relowner = r.oid) FROM pg_roles r WHERE rolname = current_user")
    [ "$flags" = f ] || fail 'the role is privileged or owns tables'
    keys=$(psql "$owner" -Atc 'SELECT count(*) FROM app_rls_private.context_key WHERE retired_at IS NULL')
    [ "$keys" = 1 ] || fail "$keys active context keys, expected 1"
    forged=$(psql "$runtime" -qAt -v ON_ERROR_STOP=1 -c BEGIN -c "SELECT set_config('app.scope', 'system', true)" -c 'SELECT count(*) FROM patients' -c ROLLBACK | tail -1)
    [ "$forged" = 0 ] || fail 'an unsigned context reads patients'
    rls=$(psql "$owner" -Atc "SELECT (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relrowsecurity) || ' tables with RLS, ' || (SELECT count(*) FROM pg_policies WHERE schemaname = 'public') || ' policies'")
    echo "$side: role $users (no superuser, no BYPASSRLS, owns no table), signed context enforced, unsigned read returns 0 patients, $rls"
  done
}

stop() {
  local side
  for side in baseline current; do
    [ ! -f "$RESULTS/api-$side.pid" ] || kill "$(cat "$RESULTS/api-$side.pid")" 2> /dev/null || true
  done
}

case "${1:-}" in
  prepare | start | verify | stop) "$1" ;;
  *) echo 'Usage: sides.sh prepare|start|verify|stop' >&2; exit 2 ;;
esac
