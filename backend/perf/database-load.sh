#!/usr/bin/env bash
# What the database does while k6 runs (#119): connections, lock waits, cache, commits.
#
#   OUT=perf/results/database-load bash perf/database-load.sh "<connection URL>" <seconds>
#
# Start it just before k6 and give it the same time. The login needs pg_monitor, or it
# sees only its own sessions. Read-only: it takes one sample a second from PostgreSQL's
# statistics, which hold no query text here, and writes OUT.csv and OUT.txt.
# Never against a real database, like everything else in perf/.
set -euo pipefail

url="${1:?usage: database-load.sh <connection URL> <seconds>}"
seconds="${2:?usage: database-load.sh <connection URL> <seconds>}"
out="${OUT:-perf/results/database-load}"
mkdir -p "$(dirname "$out")"

{
  echo 'second,active,lock_waits,lwlock_waits,io_waits,idle_in_transaction,longest_lock_wait_ms,commits,rollbacks,blocks_hit,blocks_read,deadlocks,temp_bytes'
  # One session for the whole run, so the sampling itself costs one connection.
  for ((i = 0; i <= seconds; i++)); do
    [ "$i" = 0 ] || echo 'SELECT pg_sleep(1) \g /dev/null'
    cat << SQL
SELECT $i, a.*, d.xact_commit, d.xact_rollback, d.blks_hit, d.blks_read, d.deadlocks, d.temp_bytes
  FROM (SELECT count(*) FILTER (WHERE state = 'active'),
               count(*) FILTER (WHERE state = 'active' AND wait_event_type = 'Lock'),
               count(*) FILTER (WHERE state = 'active' AND wait_event_type = 'LWLock'),
               count(*) FILTER (WHERE state = 'active' AND wait_event_type = 'IO'),
               count(*) FILTER (WHERE state LIKE 'idle in transaction%'),
               (SELECT coalesce(max(extract(epoch FROM clock_timestamp() - waitstart) * 1000), 0)::int FROM pg_locks WHERE NOT granted)
          FROM pg_stat_activity
         WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()) a,
       pg_stat_database d
 WHERE d.datname = current_database();
SQL
  done | psql "$url" -X -q -A -t -F, -v ON_ERROR_STOP=1
} > "$out.csv"

awk -F, '
  NR == 1 { next }
  NR == 2 { for (i = 8; i <= 13; i++) first[i] = $i }
  { n++; active[n] = $2; locks += ($3 > 0); if ($2 > maxA) maxA = $2; if ($3 > maxL) maxL = $3; if ($4 > maxW) maxW = $4
    if ($5 > maxI) maxI = $5; if ($6 > maxT) maxT = $6; if ($7 > wait) wait = $7; for (i = 8; i <= 13; i++) last[i] = $i; time = $1 }
  END {
    if (n < 2 || time == 0) { print "no samples"; exit 1 }
    for (i = 1; i < n; i++) for (j = i + 1; j <= n; j++) if (active[j] < active[i]) { t = active[i]; active[i] = active[j]; active[j] = t }
    p = int(0.95 * n + 0.999999); hit = last[10] - first[10]; read = last[11] - first[11]
    printf "samples                      %d over %d s\n", n, time
    printf "active sessions              median %d, p95 %d, max %d\n", active[int((n + 1) / 2)], active[p], maxA
    printf "waiting for a lock           max %d at once, in %.1f%% of samples, longest %d ms\n", maxL, 100 * locks / n, wait
    printf "waiting inside the server    max %d (LWLock), max %d (IO)\n", maxW, maxI
    printf "idle in transaction          max %d\n", maxT
    printf "commits per second           %.1f\n", (last[8] - first[8]) / time
    printf "rollbacks                    %d\n", last[9] - first[9]
    printf "deadlocks                    %d\n", last[12] - first[12]
    printf "cache hit                    %s\n", (hit + read > 0 ? sprintf("%.2f%%", 100 * hit / (hit + read)) : "no reads")
    printf "temporary files              %d bytes\n", last[13] - first[13]
  }' "$out.csv" | tee "$out.txt"
