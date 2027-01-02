# `prisma/ops/` — operational database scripts

Read-only checks and the restore drill for the Medora database. None of these
files is a migration and none changes a schema. The procedures they belong to
are in [`docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`](../../../docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md).

| File | What it does | Writes? |
|---|---|---|
| `preflight.sql` | Go/no-go gate before the application starts on a database: migrations, extensions, time zone, runtime-role safety, RLS, constraints, timeouts, schema privileges, signing key, audit partitions, server version | No (READ ONLY transaction, rolled back) |
| `health-check.sql` | For a schedule, not a gate: connections, idle transactions, lock waits, transaction-id age, WAL archive, audit partitions, unfinished migrations. Exit 3 on an alert; meaning and limits in [`docs/runbooks/ALERTS.md`](../../../docs/runbooks/ALERTS.md) | No (READ ONLY transaction, rolled back) |
| `catalog-fingerprint.sql` | One line per object class (count + md5) or, with `-v detail=1`, one line per object; comparable across PostgreSQL 16 → 19 | No |
| `row-fingerprint.sql` | Per table / leaf partition: row count and content md5 (UTC rendering) | No |
| `restore-drill.sh` | `pg_dump -Fc` → new database → `pg_restore --exit-on-error` under `PGTZ=UTC` → fingerprints compared → preflight | Creates the destination database only |
| `prescription-text-inventory.sql` | Aggregate counts, for the one hospital named in `-v hospital=`, of the existing prescriptions whose dose is not the chosen strength or whose frequency is not in the catalogue (#483). Prints no patient or prescription data. Run by an authorised schema owner; refuses a role under Row-Level Security | No (READ ONLY transaction, rolled back) |
| `rows-without-hospital.sql` | After the migrations `20261231100000` to `20261231100200` and `20270102100300`: how many of the older chronic conditions, emergency contacts, conversations between colleagues and medical notes are in which state, and the ids of those that wait for a decision and are shown to nobody. Exit 3 while one waits; mandatory release step ([`PRODUCTION_SETUP.md`](../../docs/PRODUCTION_SETUP.md)). Deciding: [`LEGACY_RECORDS.md`](../../../docs/multi-hospital/LEGACY_RECORDS.md). Run as the schema owner; refuses a role under Row-Level Security | No (READ ONLY transaction) |
| `require-verified-tls.sh` | Sourced by `restore-drill.sh` and `../roles/verify-patient-scope-deploy.sh`: refuses a remote target without verified TLS (#398) | No |

## preflight.sql

Run as the schema owner (the role that runs `prisma migrate deploy`):

```bash
psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -v runtime_role=medora_app \
  -v expected_latest="$(ls backend/prisma/migrations | grep -E '^[0-9]{14}_' | sort | tail -1)" \
  -v expected_count="$(ls backend/prisma/migrations | grep -cE '^[0-9]{14}_')" \
  -v target_major=19 \
  -f backend/prisma/ops/preflight.sql
```

Exit status `0` = passed (WARN lines may be printed), `3` = at least one FAIL
(the final `ERROR: preflight FAILED: N check(s)` and its DETAIL list them).
Each check prints `OK`, `INFO`, `WARN`, `SKIP` or `FAIL` as a NOTICE.

| Variable | Default | Meaning |
|---|---|---|
| `runtime_role` | required | Role the application logs in as |
| `expected_latest` | empty | Newest migration directory of the release; FAIL unless applied. Without it (and without `expected_count`) only failed/rolled-back rows are detected — a WARN says so |
| `expected_count` | empty | Number of migration directories in the release |
| `target_major` | `16` | Minimum PostgreSQL major version. Pass the agreed one, `19` (runbook §14): the default is only the oldest the API accepts |
| `allow_no_statement_timeout` | `0` | `1` downgrades "no role-level `statement_timeout` on the runtime role" to WARN (owner decision, see the runbook §9) |

FAIL conditions: server major < target; `fsync` or `full_page_writes` off; `_prisma_migrations` missing, a failed /
unfinished / rolled-back-and-not-reapplied migration, `expected_latest` not
applied, count mismatch; `pgcrypto`, `citext`, `pg_trgm` or `btree_gist` missing;
time zone not UTC (database-level `ALTER DATABASE … SET timezone='UTC'` is the
accepted fix; a non-UTC role-level override also fails); runtime role missing,
SUPERUSER, BYPASSRLS, CREATEROLE/CREATEDB/REPLICATION, owns tables, member of any
role that owns tables or is SUPERUSER/BYPASSRLS, may CREATE in `public`, has no
`idle_in_transaction_session_timeout` or no `statement_timeout`; PUBLIC holds
CREATE on schema `public`; a table has policies but RLS disabled; a NOT VALID
constraint never validated; an INVALID index; the recorded collation version differs from the one in use, or only one of the two exists (runbook §11.1); signed tenant context installed
(`app_rls_private.context_key`) but no active key; audit partition for the
current or next UTC month missing; audit partitions not contiguous (bounds are
computed in the session time zone, so partitions made under different zones
leave gaps).

Time zone is a hard gate because `@prisma/adapter-pg` sends offset-less
timestamp literals: on a non-UTC session every timestamptz the application
writes is stored shifted. The application and seeds pin `TimeZone=UTC` on their
connections; preflight requires the database pin too, and warns when its own
session is not UTC or when audit partitions were bounded at non-UTC midnights.

WARN only: `pg_stat_statements` not preloaded / not created; connected as a
superuser; runtime-readable tables with `hospital_id`/`patient_id` and no RLS
(heuristic, review list); database time zone UTC only through the server
default; runtime role NOLOGIN or without a `CONNECTION LIMIT` (#57); PUBLIC may
create temporary tables or use large objects (`harden-database.sql`). SKIP: signed tenant context not installed yet.

## Fingerprints

```bash
psql "$URL" -X -qAt -f backend/prisma/ops/catalog-fingerprint.sql > catalog.txt
psql "$URL" -X -qAt -v detail=1 -f backend/prisma/ops/catalog-fingerprint.sql > catalog-detail.txt
psql "$URL" -X -qAt -f backend/prisma/ops/row-fingerprint.sql > rows.txt          # -v counts_only=1 on big DBs
```

`extension_versions` differs between server major versions until
`ALTER EXTENSION … UPDATE`; every other line must be identical between a source
and its restore or upgrade. The catalog fingerprint excludes PostgreSQL 18+'s
catalogued NOT NULL constraints (fingerprinted from `attnotnull` instead) and
PostgreSQL 17+'s `MAINTAIN` privilege (separate class), and renders in UTC.
Function bodies are hashed with carriage returns removed (G-6), so a database
deployed from a Windows (CRLF) checkout and one deployed from LF compare equal
on `functions`. The `migrations` line hashes the checksums Prisma stored, which
are of the bytes actually applied: two databases deployed from checkouts with
different line endings differ there, and only there. Since `.gitattributes`
pins `eol=lf`, every new checkout applies the same bytes.

## restore-drill.sh

```bash
PGBIN=/path/to/newest/bin SRC_HOST=… SRC_PORT=… SRC_DB=medora \
DST_HOST=… DST_PORT=… DST_DB=medora_drill_$(date +%Y%m%d) \
OWNER=medora SUPERUSER=postgres RUNTIME_ROLE=medora_app \
PREFLIGHT_ARGS="-v target_major=19" OUT=/var/tmp/drill \
bash backend/prisma/ops/restore-drill.sh
```

Never point `DST_*` at a database anyone uses: it creates (with `DROP_DST=1`,
drops and recreates) `DST_DB`. Use client binaries of the newest server
involved (dumping 16 for a restore into 19: use 19's `pg_dump`). Everything it
produced (dump, TOC, fingerprints, diffs, preflight output, `drill.log`) is in
`OUT`. Exit 0 only if restore, both fingerprints and preflight passed.

Every `SRC_HOST`/`DST_HOST` other than `localhost`, `127.0.0.1`, `::1` or a
socket directory is refused, before connecting, unless
`PGSSLMODE=verify-full` and `PGSSLROOTCERT=<PEM CA bundle>` are exported. Both
apply to both sides, so with a remote source reach a local destination that has
no TLS by its socket directory (`DST_HOST=/var/run/postgresql`). `PGSERVICE` is
refused, and `PREFLIGHT_ARGS` may only hold `-v name=value`.

The dump contains every row, including `app_rls_private.context_key` (the
tenant-context signing key) once installed: store and transfer it encrypted.
