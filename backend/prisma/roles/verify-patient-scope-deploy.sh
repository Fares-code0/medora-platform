#!/usr/bin/env bash
# Read-only deployment verification for the patient-scope migrations (#235) and PR-68 (#70).
#
#   OWNER_URL=postgresql://<owner>@<host>/<db>  RUNTIME_ROLE=<runtime role>  OWNER_ROLE=<owner role> \
#     bash backend/prisma/roles/verify-patient-scope-deploy.sh pre|post  > run-<env>-<pre|post>.txt
#
# What it does:
#   pre  - records the migration ledger, then runs ONLY the pre-apply checks whose migration is still
#          pending AND whose prerequisites are already applied (a pre-apply check validates the state
#          right before its own migration; see DATABASE_ROLES.md section 5, step 6b). Checks that do
#          not apply yet are listed as SKIPPED with the reason.
#   post - records the migration ledger, then runs the post-apply checks (patient-scope, R-02).
#
# Safety:
#   * Every session runs with default_transaction_read_only=on, statement_timeout=60s and
#     lock_timeout=5s, set by the server for the session: the scripts cannot write, even by mistake.
#   * Nothing here reads patient data. Output is the migration ledger, pass/fail lines, catalog facts
#     (policy text, function names) and counts. The only identifiers ever printed are internal UUIDs
#     of offending rows (PR-68 duplicate slots). Keep the output inside the environment's access
#     boundary anyway, and attach it to the run record.
#   * It never runs migrations. Applying is a separate, approved `db:deploy`.
set -euo pipefail
MODE=${1:-}
[[ "$MODE" == pre || "$MODE" == post ]] || { echo "usage: $0 pre|post" >&2; exit 2; }
: "${OWNER_URL:?set OWNER_URL (owner connection, read-only use)}"
: "${RUNTIME_ROLE:?set RUNTIME_ROLE (the application runtime role name)}"
OWNER_ROLE=${OWNER_ROLE:-}
DIR=$(cd "$(dirname "$0")" && pwd)
export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=60s -c lock_timeout=5s ${PGOPTIONS:-}"
psql_q() { psql "$OWNER_URL" -X -qAt -v ON_ERROR_STOP=1 "$@"; }

applied() { # migration name -> 0 if applied and finished
  [[ "$(psql_q -c "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '$1' AND finished_at IS NOT NULL AND rolled_back_at IS NULL")" == 1 ]]
}
run_check() { # script label
  local out rc=0 sql
  sql=$(sed -e "s/__RUNTIME_ROLE__/${RUNTIME_ROLE}/g" -e "s/__OWNER_ROLE__/${OWNER_ROLE:-$(psql_q -c 'SELECT current_user')}/g" "$DIR/$1")
  out=$(printf '%s\n' "$sql" | psql "$OWNER_URL" -X -qAt -v ON_ERROR_STOP=1 2>&1) || rc=$?
  if [[ $rc -eq 0 ]]; then echo "PASS  $2"; else echo "FAIL  $2"; fi
  printf '%s\n' "$out" | grep -E 'NOTICE|WARNING|ERROR' | sed 's/^/      /'
  return 0
}

echo "== #235 / #70 deployment verification ($MODE), read-only"
echo "time (UTC):     $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "server:         $(psql_q -c 'SHOW server_version')"
echo "database/user:  $(psql_q -c "SELECT current_database()||' as '||current_user")"
echo "read-only:      $(psql_q -c 'SHOW default_transaction_read_only')"
echo "ledger:         $(psql_q -c "SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)||' applied, '||count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)||' FAILED/unfinished, '||count(*) FILTER (WHERE rolled_back_at IS NOT NULL)||' rolled back' FROM _prisma_migrations")"
echo "latest applied: $(psql_q -c "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1")"
echo "migrations in scope:"
for m in 20261126100000_patient_appointment_actions 20261127120000_r02_patient_clinical_files_deny \
         20261204130000_rls_clinical_write_policies 20261204140000_rls_patient_cancel_attribution \
         20261205191000_rls_policies_initplan 20261208100000_patient_scope_clinical_read_deny \
         20261208110000_reschedule_request_patient_guards; do
  if applied "$m"; then echo "  applied  $m"; else echo "  PENDING  $m"; fi
done

if [[ "$MODE" == pre ]]; then
  echo "== pre-apply checks"
  if applied 20261126100000_patient_appointment_actions; then echo "SKIP  PR-68 R-14 (20261126100000 already applied)"; else run_check pr68-preapply-check.sql "PR-68 R-14 duplicate preflight"; fi
  if applied 20261127120000_r02_patient_clinical_files_deny; then echo "SKIP  R-02 pre-apply (already applied)"; else run_check r02-preapply-check.sql "R-02 pre-apply"; fi
  if applied 20261204130000_rls_clinical_write_policies; then echo "SKIP  #85 pre-apply (already applied)"; else run_check rls-clinical-write-preapply-check.sql "#85 clinical write pre-apply"; fi
  if applied 20261208100000_patient_scope_clinical_read_deny; then echo "SKIP  #84 pre-apply (already applied)"
  elif ! applied 20261205191000_rls_policies_initplan; then echo "SKIP  #84 pre-apply: prerequisites (#85 and the InitPlan rewrite 20261205191000) are still pending, so it cannot be validated before this db:deploy; the post-apply check covers the end state"
  else run_check patient-read-deny-preapply-check.sql "#84 patient read deny pre-apply"; fi
  if applied 20261208110000_reschedule_request_patient_guards; then echo "SKIP  #86 pre-apply (already applied)"; else run_check reschedule-request-guards-preapply-check.sql "#86 reschedule guards pre-apply"; fi
else
  echo "== post-apply checks"
  run_check patient-scope-postapply-check.sql "#84 #85 #86 post-apply"
  run_check r02-postapply-check.sql "R-02 post-apply"
fi
echo "== end (no statement in this run could write: default_transaction_read_only=on)"
