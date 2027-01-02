# Backup, restore and database operations runbook

**Status:** procedures rehearsed on disposable PostgreSQL 16.16, 18.4 and 19.0 clusters on 2026-11-28
(WS-F); **not yet run against any shared, staging or production database**. No backup pipeline
exists yet (`backend/docs/ROLLBACK_PROCEDURE.md` §4); this runbook is what one must implement.
Scripts: [`backend/prisma/ops/`](../../backend/prisma/ops/README.md). Role design:
[`DATABASE_ROLES.md`](DATABASE_ROLES.md).

Decisions this runbook leaves to the owner are marked **[OWNER]**.

## 1. What must be protected

| Asset | Where | Carried by `pg_dump -Fc`? |
|---|---|---|
| Schema, data, RLS policies, SECURITY DEFINER functions, triggers, audit partitions, `_prisma_migrations` | the database | yes |
| Table / function / schema / default privileges | the database | yes (needs the grantee roles to exist at restore) |
| ACL changes on `pg_catalog` functions (`harden-database.sql`: `lo_*`) | the database | yes (`pg_init_privs` tracking), **but applied only if a superuser restores**. Restored as an ordinary owner they are lost and `pg_restore` still exits 0 (#488) — re-run `harden-database.sql` |
| Roles (`medora` owner, runtime role, `medora_audit_maintenance` + its login) | the **cluster** | **no** — `pg_dumpall --roles-only`, or re-provision (§4) |
| `ALTER DATABASE … SET` (`timezone = 'UTC'`) and `ALTER ROLE … IN DATABASE … SET` | the cluster catalog | **no** (only with `pg_dump --create`) — re-apply (§5 step 4) |
| Database-level ACL (`REVOKE TEMPORARY ON DATABASE … FROM PUBLIC`) | the cluster catalog | **no** (only with `--create`) — re-run `harden-database.sql` |
| `postgresql.conf`, `pg_hba.conf`, `shared_preload_libraries` | the server | no — configuration management |
| Tenant-context signing key (`app_rls_private.context_key`) | the database | **yes — the dump contains the secret key** |
| Application secrets (`DATA_ENCRYPTION_KEY`, `DATABASE_CONTEXT_KEY`, role passwords) | the secret store | no — backed up separately; a restore without `DATA_ENCRYPTION_KEY` leaves encrypted columns unreadable |

Consequences: every backup artefact (dump, base backup, WAL) is PHI **and** contains the signing
key — encrypt at rest and in transit, restrict access to the DBA role, log access.

## 2. Logical backup (pg_dump)

Use for: pre-migration safety copies, restore drills, moving between major versions, small
databases. Not a substitute for PITR (§3).

```bash
# as the schema owner (RLS is not FORCEd, so the owner sees every row), or for a schedule as the
# read-only backup role (DATABASE_ROLES.md §5 step 3a: -U medora_backup). It has BYPASSRLS, which is
# also what FORCE RLS would need. Without it pg_dump refuses rather than silently filtering
PGTZ=UTC pg_dump -h "$HOST" -U medora -d medora -Fc -Z 6 --no-password \
  -f "medora-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_restore -l medora-….dump > medora-….toc          # proves the archive is readable
# roles (cluster-global), passwords excluded — set them again from the secret store
pg_dumpall -h "$HOST" -U postgres --roles-only --no-role-passwords > roles-….sql
# database-level settings, not in -Fc
psql -h "$HOST" -U medora -d medora -XAt -c "SELECT coalesce(r.rolname,''), c FROM pg_db_role_setting s
  LEFT JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) c
  WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())" > db-settings-….txt
```

- **Encrypt it before it is stored and keep a checksum beside it**: a dump holds every patient record and the signing key.
  `deploy/staging/staging.sh backup` shows both for the staging server. Copy it off the server; nothing here does that yet (#112).
- Always use the `pg_dump` of the **newest** server involved (PostgreSQL 19 refuses dumps made with
  `standard_conforming_strings = off` by older clients; a 19 client dumping a 16 server is supported).
- `-Fc` (custom) allows selective and parallel restore; `-Fd -j N` for large databases.
- Measured (disposable, laptop-class Windows host): seeded baseline (143 tables, 313 rows) → 0.95 MB
  in 2 s, restore 127 s (single transaction; dominated by DDL). WS2 perf dataset (143 tables,
  4 262 213 rows, 1.7 GB on disk) → 207 MB `-Fc -Z 6` in 50 s on an idle host (1 908 s while
  another bulk load ran), restore into 19 in 208 s, fingerprints 110 s.

## 3. Physical backup and point-in-time recovery

Logical dumps lose everything after the dump. The M38.2 targets (RPO ≤ 24 h, RTO ≤ 4 h) need
continuous WAL archiving. With a managed provider, enable its PITR and record the retention
window; self-hosted:

```conf
# postgresql.conf
wal_level = replica
archive_mode = on
archive_command = 'pgbackrest --stanza=medora archive-push %p'   # or wal-g wal-push %p
archive_timeout = 60s          # bounds RPO on a quiet system
max_wal_senders = 10
wal_compression = on
```

- Base backups: `pgbackrest --stanza=medora --type=full backup` weekly, `--type=diff` daily (or
  `pg_basebackup -D … -Ft -z -X stream` when no backup tool is used). A base backup is useless
  without every WAL segment from its start to the recovery target.
- **Retention period of base backups and WAL: [OWNER] decision** (clinical record-keeping rules
  and storage cost; must cover at least the longest time an undetected corruption or bad
  migration could go unnoticed). Keep at least two full backup cycles.
- Store backups off-site/another account, encrypted (`repo1-cipher-type=aes-256-cbc`), with
  immutability (object lock) against ransomware.
- Monitor `pg_stat_archiver` (`failed_count`, `last_archived_time`): a stuck archiver fills the
  disk and stops the primary.
- PITR restore: restore the base backup into an empty data directory, set
  `restore_command`, `recovery_target_time = '…+00'`, `recovery_target_action = 'promote'`, create
  `recovery.signal`, start, then §6 verification. Rehearse quarterly (§10).

## 4. Role provisioning order (fresh cluster or cross-cluster restore)

Roles are global; a dump only references them. Before `pg_restore` (or the restore fails on the
first `ALTER … OWNER TO` / `GRANT`, and without `--exit-on-error` "succeeds" with an application
that gets `permission denied`):

1. Owner role: `CREATE ROLE medora LOGIN PASSWORD …` (not SUPERUSER in production; it needs
   `CREATEROLE` only if it provisions the others).
2. Runtime role (`CREATE ROLE medora_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT`), audit
   maintenance group `medora_audit_maintenance` and its login — or apply `roles-….sql` from §2,
   which creates all of them (ignore "already exists" for `postgres`).
3. Restore the database (§5).
4. Re-run, as the owner, `prisma/roles/provision-runtime-role.sql` and
   `prisma/roles/provision-audit-maintenance-role.sql` (tokens replaced) — idempotent, re-asserts
   grants and default privileges. Both alter a role, so an owner without `CREATEROLE` stops with `permission denied
   to alter role`: as the administrator run `ALTER ROLE medora CREATEROLE;` before, and `ALTER ROLE medora NOCREATEROLE;` after.
5. `prisma/roles/harden-database.sql`, as a superuser where the server has one (the database ACL is not
   carried by the dump, and an owner's restore drops the `lo_*` revokes). It exits 3 and names what is
   still open if the role could not do all of it (`DATABASE_ROLES.md` §7).
6. Role-level settings on the runtime role (not in the dump unless `pg_dumpall --roles-only` was
   applied): `ALTER ROLE medora_app SET idle_in_transaction_session_timeout = '60s';` and, per
   §9, `statement_timeout`.
7. Passwords from the secret store: `ALTER ROLE … PASSWORD …` (SCRAM; `password_encryption =
   scram-sha-256` — MD5 is deprecated in 18 and warns on every login in 19).
8. Signing key: it comes back with the data (`app_rls_private.context_key`). If restoring into a
   different environment, install that environment's key with `prisma/roles/provision-context-key.sql`
   and retire the copied one — never let two environments share a key.

## 5. Restore procedure

Run `backend/prisma/ops/restore-drill.sh` (it implements steps 2–7 and refuses to touch an
existing database unless `DROP_DST=1`), or by hand:

1. Stop application writers to the **target** (never restore over a live database: restore into a
   new database name, verify, then switch `DATABASE_URL`).
2. Roles per §4 steps 1–2.
3. `CREATE DATABASE medora_restored OWNER medora TEMPLATE template0 ENCODING 'UTF8';`
4. Re-apply database settings first, so every later session sees them:
   `ALTER DATABASE medora_restored SET timezone = 'UTC';` (and any other line of `db-settings-….txt`).
5. Restore **in UTC, stopping at the first error, all-or-nothing**:
   ```bash
   PGTZ=UTC PGOPTIONS='-c timezone=UTC' pg_restore -h "$HOST" -U medora -d medora_restored \
     --exit-on-error --single-transaction medora-….dump
   # large databases: -j 8 instead of --single-transaction (still --exit-on-error); on failure
   # DROP the target database and start again — a partial restore is never repaired in place
   ```
   Why both: WS4-H1 — a CHECK using `timestamptz::date` evaluated under a non-UTC server zone
   rejected one row, COPY of the whole `medical_records` table failed, and without
   `--exit-on-error` pg_restore printed only a warning: the restored database silently had **no
   medical records**. WS-D's `20261205141000_utc_date_checks` makes those CHECKs zone-independent;
   the two flags stay mandatory (other expressions may still depend on the zone, see §8).
6. `vacuumdb --analyze-only -d medora_restored` (a restore leaves no statistics; the planner is
   blind until ANALYZE).
7. The catalogue and row fingerprints of §6, **now**: each script of §4 steps 4–8 adds a row to
   `app_rls_private.privileged_operations`, which would show as a difference. Then §4 steps 4–8, then preflight and the
   smoke test of §6.
8. **Prove that the restored server is still verified** (#488). A restore can succeed while the address,
   certificate or CA of the new server is wrong. As the application connects
   (`APP_ENV`, `DATABASE_SSL_MODE=verify-full`, `DATABASE_SSL_CA_FILE`), start the API against the restored
   database three times, and keep the output:

   | Start with | Expected |
   |---|---|
   | the right CA and host | starts |
   | a CA file that did not sign the server certificate | staging: `… (TLS: the server certificate is not signed by the CA in DATABASE_SSL_CA_FILE)` |
   | a name or IP for the same server that its certificate does not list | staging: `… (TLS: the server certificate does not name the host in DATABASE_URL)` |

   In staging the line begins `Staging boot checks failed: could not connect to the database`. Without a
   `TLS:` reason the failure is something else (address, port, firewall) and proves nothing. Outside staging
   the driver's own error is shown. `restore-drill.sh` refuses the same two cases on either side (`FAIL: cannot connect to …`).
   `backend/test/restore-drill-tls.e2e-spec.ts` runs all of this against a local TLS server; it does not
   replace the check on the real one.

Every `psql`, `pg_dump` and `pg_restore` command in this runbook that leaves the machine needs
`export PGSSLMODE=verify-full PGSSLROOTCERT=<CA>` first: libpq does not verify the server by default
(`backend/docs/PRODUCTION_SETUP.md` §5).

## 6. Post-restore (and post-upgrade) verification

All three must pass before the application is pointed at the copy:

```bash
psql "$SRC" -XqAt -f backend/prisma/ops/catalog-fingerprint.sql > src-catalog.txt   # before the dump
psql "$DST" -XqAt -f backend/prisma/ops/catalog-fingerprint.sql > dst-catalog.txt
diff <(grep -v ^extension_versions src-catalog.txt) <(grep -v ^extension_versions dst-catalog.txt)
psql "$SRC" -XqAt -f backend/prisma/ops/row-fingerprint.sql > src-rows.txt          # -v counts_only=1 if huge
psql "$DST" -XqAt -f backend/prisma/ops/row-fingerprint.sql > dst-rows.txt
diff src-rows.txt dst-rows.txt
psql "$DST" -X -v ON_ERROR_STOP=1 -v runtime_role=medora_app -v target_major=19 -v expected_latest=<newest migration> \
  -f backend/prisma/ops/preflight.sql
```

- Catalog: identical except `extension_versions` (after a major-version move) and *expression
  deparse*: pg_dump re-renders some CHECK/policy expressions (`(ARRAY['a'::varchar])::text[]`
  becomes `ARRAY[('a'::varchar)::text]`, 38 constraints + 1 policy in the baseline). The drill
  script compares again with those casts/parentheses stripped and reports "equal modulo
  expression deparse"; anything else is a real difference.
- Rows: per-table count and content md5 (UTC rendering) identical. The source must be quiescent
  (a replica, or writers stopped) or the comparison is meaningless.
- Preflight: exit 0.
- Then a smoke test as the runtime role (log in, read one patient in one hospital, confirm a
  cross-hospital read returns nothing).

## 7. Failed or half-applied migration (`prisma migrate resolve`)

Prisma 7 does not wrap a PostgreSQL migration file in a transaction. A file without its own
`BEGIN; … COMMIT;` that fails mid-way leaves a **partial** schema and a `_prisma_migrations` row
with `finished_at IS NULL`; every later `migrate deploy` refuses (P3009/P3018). Recipe:

1. Stop. Do not re-run `migrate deploy`; do not edit the migration file (applied files are
   immutable; checksums are verified).
2. `SELECT migration_name, started_at, logs FROM _prisma_migrations WHERE finished_at IS NULL;`
3. Decide which statements ran. For a file with `BEGIN/COMMIT` nothing did (verify one object it
   creates is absent). Otherwise compare the database with the file statement by statement
   (`catalog-fingerprint.sql -v detail=1` against a scratch database built to the previous
   migration helps).
4. Bring the database to exactly the **before** state (drop what the partial run created) — or,
   only if every statement is verifiably present, the **after** state.
5. Mark it:
   - before state: `npx prisma migrate resolve --rolled-back <migration_name>`, fix the cause
     (usually data), then `npm run db:deploy`;
   - after state: `npx prisma migrate resolve --applied <migration_name>` (never to skip
     something that did not run).
6. `preflight.sql` (it fails on any unfinished or rolled-back-but-not-reapplied row).

**Known case WS4-M1** — `20261124100000_multi_hospital_enforcement` on an environment still
below it, with a user holding active role assignments at two hospitals: fails creating
`hospital_role_assignments_one_active_per_user_key` (23505) after having added
`users.authz_version`, `ownership_assignments`, `hospitals.exceptional_access_requires_approval`
and others. Gate before deploying any environment below that migration:
```sql
SELECT user_id, count(*) FROM public.hospital_role_assignments
 WHERE revoked_at IS NULL GROUP BY user_id HAVING count(*) > 1;   -- must return 0 rows
```
If it already failed: resolve the duplicates (**[OWNER]**: which assignment survives; revoking
fires `revoke_ended_hospital_affiliation_roles`), drop the objects the partial run created
(`hospitals.exceptional_access_requires_approval`, `roles.hospital_id`, `users.authz_version`,
`exceptional_access_grants`, `information_requests`, `ownership_assignments`, and that file's
indexes), `npx prisma migrate resolve --rolled-back 20261124100000_multi_hospital_enforcement`,
redeploy. Rehearse on a restored copy first.

## 8. Migration safety checklist (every new migration)

- [ ] Wrapped in `BEGIN; … COMMIT;` (Prisma adds none) — unless it contains `CREATE INDEX
      CONCURRENTLY` / `VALIDATE` that must run outside a transaction; then **one statement per file**.
- [ ] Deployed with `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy`: DDL
      fails fast instead of queueing behind a long transaction and blocking every request behind it.
      Retry in a quieter moment; never raise the timeout blindly.
- [ ] Lock level known for every statement: `ADD COLUMN` with a constant default, `CREATE POLICY`,
      `ENABLE ROW LEVEL SECURITY`, `ADD CONSTRAINT … NOT VALID` take ACCESS EXCLUSIVE but are
      instant; `CREATE INDEX` (non-concurrent) blocks writes for the whole build; `VALIDATE
      CONSTRAINT` takes SHARE UPDATE EXCLUSIVE (writes continue); `ALTER TYPE`/`SET NOT NULL`
      rewrite or scan under ACCESS EXCLUSIVE.
- [ ] New UNIQUE/CHECK/FK on an existing table: data pre-check (a `DO` block that counts violators
      and raises a readable message), then `NOT VALID` + `VALIDATE` in a later statement/file.
- [ ] Indexes on large tables: `CREATE INDEX CONCURRENTLY IF NOT EXISTS` in a file of its own; after a
      failure drop the INVALID index (`pg_index.indisvalid = false`) before retrying.
- [ ] No expression whose result depends on the session (`timestamptz::date`, `now()::date`,
      `to_char(timestamptz)`, date → timestamptz casts in partition bounds): pin `AT TIME ZONE 'UTC'`.
- [ ] Idempotent where reasonable (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP … IF EXISTS`).
- [ ] New `app_rls` / SECURITY DEFINER functions: `SET search_path = pg_catalog`, schema-qualified
      references, `REVOKE ALL … FROM PUBLIC`, explicit `GRANT EXECUTE`.
- [ ] Rehearsed on a restored production-sized copy with timings and `pg_locks` observed.
- [ ] `npm --prefix backend run db:check` reports no difference; preflight passes after deploy.
- [ ] Verified backup (§2/§3) taken immediately before.

## 9. Monitoring and maintenance

- **`pg_stat_statements`**: `shared_preload_libraries = 'pg_stat_statements'`, `CREATE EXTENSION
  pg_stat_statements` (as a superuser, not a migration). Review top `total_exec_time` and
  `mean_exec_time` weekly; reset after each release (`pg_stat_statements_reset()`) to compare.
- **Timeouts**: `idle_in_transaction_session_timeout = '60s'` on the runtime role (required by
  preflight). Role-level `statement_timeout` on the runtime role: **[OWNER]** — preflight requires it
  by default; `DATABASE_ARCHITECTURE.md` (shadow query resource safety) argues against a global
  limit because the application, migrations and seeds used to share one role. With role separation
  the runtime role can carry a generous limit (e.g. `30s`) without touching migrations; long exports
  would then need their own role. Run preflight with `-v allow_no_statement_timeout=1` if the
  owner decides against it.
- **Autovacuum / ANALYZE**: defaults are fine to start. For the append-heavy `audit_events`
  partitions and `notifications`, `messages`: `autovacuum_vacuum_insert_scale_factor = 0.05` per
  table if insert-only tables lag. Run `ANALYZE` after bulk loads, restores and `pg_upgrade`.
- **Bloat**: watch `pg_stat_user_tables.n_dead_tup` vs `n_live_tup` and table/index size growth;
  PostgreSQL 19's `REPACK (CONCURRENTLY)` reclaims space without blocking (until then pg_repack).
- **Partition maintenance**: `npm run audit:retention` (as the maintenance role, scheduled daily)
  creates the months ahead and drops whole months past the window. Preflight fails when the
  current or next month's partition is missing **or when partitions are not contiguous** —
  `create_audit_events_partition()` converts its date into timestamptz bounds in the *session*
  time zone (WS-F finding F1), so partitions created under different zones leave gaps (rows go to
  the DEFAULT partition) or fail with "would overlap". Run every partition job with `PGTZ=UTC`
  and pin `ALTER DATABASE … SET timezone = 'UTC'` before the first deploy. Alert on any row in
  `audit_events_default`.
- **The checks below as one command**: `backend/prisma/ops/health-check.sql` (`docs/runbooks/ALERTS.md`), except disk space.
- **Connections and locks**: alert when `count(*) FROM pg_stat_activity` > 80 % of
  `max_connections`; on sessions `idle in transaction` > 60 s; on `wait_event_type = 'Lock'` > 30 s
  (`pg_blocking_pids()` shows the blocker); on `age(datfrozenxid)` > 1.5 billion; on replication /
  archive lag; on disk > 80 %. PostgreSQL 19 renamed wait events (`BUFFERPIN` → `BUFFER`,
  `BufferPin` → `BufferCleanup`, `BufferContent` split): update dashboards when upgrading.
- **Checksums**: initialise new clusters with data checksums (default from PostgreSQL 18;
  `initdb --data-checksums` on 16); `pg_upgrade` requires both clusters to match.

### 9.1 Lessons from the 2026-11-28 drills (disposable clusters)

- **Never run with `fsync = off` (or `full_page_writes = off`) outside a throwaway cluster you are
  willing to lose.** The shared disposable 18.4 cluster ran with `fsync=off`, was shut down
  uncleanly, and came back corrupt; it had to be recreated empty. With `fsync=off` a crash is not
  recoverable by WAL replay — only a backup helps. Preflight-equivalent check for production:
  `SHOW fsync; SHOW full_page_writes;` must both be `on`.
- **Never delete `postmaster.pid` of a running server.** A cleanup step that removed it made the
  postmaster perform an immediate shutdown ("data directory lock file is invalid") — crash recovery
  on the next start. Stop the server with `pg_ctl stop -m fast` first.
- **Data loaded with constraints bypassed makes the backup unrestorable.** The WS2 synthetic
  dataset was bulk-loaded with `session_replication_role = replica` (FK checks off) and contained
  60 595 `lab_orders` rows violating two composite FKs. `pg_dump` succeeded; `pg_restore
  --exit-on-error` stopped at `ADD CONSTRAINT lab_orders_doctor_employment_fkey` (post-data, after
  20 minutes of COPY) — exactly as it should. Never use `session_replication_role = replica` or
  `ALTER TABLE … DISABLE TRIGGER` on production data; if it ever happened, audit with an FK check
  (the WS-F `fk-audit.sql` approach: for every FK, count child rows without a parent) before
  trusting backups.
- **pg_dump speed depends heavily on load**: the same 4.3 M-row database dumped in 1 908 s while
  another bulk load ran on the machine and in 50 s on an idle one. Schedule dumps off-peak and
  size the window from a measured run on production hardware.
- **Data checksums must match for pg_upgrade**: PostgreSQL 18+ `initdb` enables checksums by
  default; a 16 cluster initialised without them cannot be upgraded into it
  (`old cluster does not use data checksums but the new one does`). Initialise the target with
  `--no-data-checksums`, or enable checksums on the old cluster first (`pg_checksums --enable`,
  offline).
- **Session time zone**: `@prisma/adapter-pg` sends offset-less timestamp literals, so on a
  non-UTC session every timestamptz the application writes is stored shifted by the offset (WS-G).
  The application and the seeds now pin `-c TimeZone=UTC` on their connections; pin the database
  too (`ALTER DATABASE … SET timezone = 'UTC'`) so psql, cron jobs and BI tools agree. Data written
  before the pin on a non-UTC server is shifted — check `SHOW TimeZone` on every environment before
  deciding on a backfill **[OWNER]**.

## 10. Restore drill (scheduled)

Quarterly, and after any change to backup tooling: restore the latest backup into a disposable
database with `restore-drill.sh` (logical) and, for PITR, to a target time one hour ago; keep
`drill.log`, the fingerprints and preflight output as evidence; record restore duration against
RTO. The 2026-11-28 drill evidence is in the WS-F report. A local rehearsal of the logical, `pg_upgrade` and
point-in-time paths on PostgreSQL 19 is in [`audit-reports/2026-12-31-postgresql-19-rehearsal.md`](../../audit-reports/2026-12-31-postgresql-19-rehearsal.md).

## 11. Major-version upgrade (16 → 19)

Rehearsed 2026-11-28 (WS-F): both paths preserved catalog and rows.

- **pg_upgrade** (minutes of downtime, recommended for large databases): new cluster initialised
  with the same encoding, locale and data-checksum setting; same extensions available;
  `pg_upgrade --check` first; `--link` (fast, old cluster unusable after start) or `--copy`/`--clone`.
  Measured 16.16 → 19.0, `--link`, 1.7 GB perf database + 5 others: `--check` 16 s, upgrade 7 min 56 s
  (mostly schema dump/restore of ~2 100 objects per database and the final sync). PostgreSQL 19's
  pg_upgrade carried the planner statistics: `vacuumdb --all --analyze-in-stages --missing-stats-only`
  took 14 s; still run `vacuumdb --all --analyze-only` afterwards. Extension versions are **kept**
  (btree_gist 1.7, citext 1.6, pgcrypto 1.3) — run `ALTER EXTENSION … UPDATE` for each
  (→ 1.9 / 1.8 / 1.4) in every database. On Windows, pg_upgrade 19 hung indefinitely at
  "Checking names of databases, roles, and tablespaces" while the clusters' `listen_addresses` was
  `'127.0.0.1'` (it connects to `localhost`, tried `::1` first); with `listen_addresses = 'localhost'` it
  completed. Its `--check` against a *live* old server also hung the same way.
  Afterwards: `vacuumdb --all --analyze-in-stages`,
  `ALTER EXTENSION … UPDATE` for each extension,
  REINDEX of `pg_trgm` / full-text indexes if the database uses an ICU or builtin locale provider
  (19 release notes), **the collation step (§11.1)**, preflight, fingerprints.
- **dump/restore** (§5 with the 19 client): simplest; downtime proportional to size. It builds every index
  again, so it needs no collation step.
- PostgreSQL 19 notes relevant here: `max_locks_per_transaction` default 64 → 128 and lock sizing
  changed (an explicitly set value must be doubled — the RLS migrations lock ~90 tables in one
  transaction); JIT off by default; MD5 password logins warn; `standard_conforming_strings`
  always on; btree_gist `inet`/`cidr` indexes block pg_upgrade (none in this schema).

### 11.1 Collation step: when the operating system changed under the same data files

Text indexes are sorted by the operating system's C library (or ICU). Another version of it can sort differently.
`pg_upgrade`, a physical copy, a base backup or a replica keep the **old** index files, so on a new operating system
image the database can miss rows that exist and accept duplicates in a unique index, without an error.

Do this with the application stopped, before it is started again:

1. In **every** database, as a superuser, run this on the **old** server before the upgrade and keep the output. Run it again on the
   new one:

   ```sql
   SELECT datname, datlocprovider, datcollate, datcollversion AS recorded,
          pg_database_collation_actual_version(oid) AS in_use
     FROM pg_database WHERE datallowconn ORDER BY datname;
   SELECT collname, collversion AS recorded, pg_collation_actual_version(oid) AS in_use
     FROM pg_collation
    WHERE collprovider <> 'd' AND collversion IS DISTINCT FROM pg_collation_actual_version(oid);
   ```

   Compare the new server's `recorded` with its `in_use` first, and then its `in_use` with the old one's:

   | Result | Do |
   |---|---|
   | All three are the same version, and the second query returns nothing | Nothing. Go on with §11 |
   | New `recorded` and new `in_use` are two different versions (PostgreSQL usually also warns `collation version mismatch` at each connection) | Steps 2 to 4 |
   | On the new server **only one** of the two is empty, for example data files of a Debian image under an Alpine one, or the reverse | Not steps 2 to 4: PostgreSQL refuses step 3 here. Follow "Only one side has a version" below |
   | New `recorded` and new `in_use` are equal (or both empty), but the old `in_use` is not the same | Steps 2 and 4. There is no version to correct |
   | All three are empty: that C library reports no version (Alpine images) | Nothing if the image is unchanged, otherwise steps 2 and 4 |

   The new server alone does not prove anything: after a `pg_upgrade` from an Alpine image to a Debian one, `recorded` and `in_use`
   were equal, there was no warning, and an index lookup missed 1,611 of 1,880 rows (2026-12-31 rehearsal).
2. Rebuild every index of the database. It stops on a duplicate that the old order had let in: resolve that row
   with its owner, never drop the constraint.

   ```bash
   reindexdb -U "$SUPERUSER" -d medora --jobs 4
   ```

3. Record the version in use, for each database (and collation) where step 1 showed two different versions:

   ```sql
   ALTER DATABASE medora REFRESH COLLATION VERSION;
   -- ALTER COLLATION "<schema>"."<name>" REFRESH VERSION;
   ```

   **Never run step 3 without step 2.** It removes the warning and leaves the damaged index.
4. Prove it: `pg_amcheck -U "$SUPERUSER" -d medora --install-missing --heapallindexed` prints no error and exits 0. Then
   `DROP EXTENSION amcheck;`, which the first command installed and the fingerprints (§6) would show as a difference.

**Only one side has a version.** `REFRESH` then stops with `ERROR: invalid collation version change`, for a database and for a
collation, on PostgreSQL 16 and 19. `preflight.sql` keeps failing also after a correct REINDEX, and that is intended: the server
can no longer notice a later change. The way forward is a logical dump and restore:

- Dump the old server if it still runs, otherwise the new one (§2). `pg_dump` copies the rows of a table without reading its
  indexes, so a damaged index hides none.
- Restore into a **new, empty cluster** that the new image itself initialised (§4 and §5). Do not use a copy of the old
  data files. The restore builds every index again and records the version in use.
- A unique index that cannot be built shows a duplicate which the old index had let in. Resolve that row with its owner on the source, then
  dump again.
- Then continue with step 4 and the `preflight.sql` of the restore.

`preflight.sql` fails while the two versions of the new server differ or only one of them exists. It cannot see an upgrade from or to an
image that reports no version when both sides look equal, or step 3 run without step 2.

## 12. Production deployment prerequisites

1. PostgreSQL major version = the agreed target (preflight `-v target_major`), data checksums on,
   `shared_preload_libraries = 'pg_stat_statements'`, TLS (`ssl = on`, `hostssl` only in
   `pg_hba.conf`), `password_encryption = scram-sha-256`.
2. `ALTER DATABASE medora SET timezone = 'UTC'` **before** the first `db:deploy` (F1, H1, and the
   adapter timestamp shift of §9.1); the application's own connections also pin `TimeZone=UTC`.
   The Prisma CLI (`db:deploy`, `migrate status`, `db:check`) pins `-c TimeZone=UTC` on its own
   connections too (`withUtcSession`, G-9), so migration-created audit partitions are bounded at
   UTC month starts even if this step was missed; a URL whose `options` asks for another zone is
   refused. The database-level pin is still required for every other client (psql, cron, BI), and
   preflight warns about partitions already bounded off UTC (`test/audit-partition-utc-bounds`).
   `fsync`, `full_page_writes` on.
3. Owner role not SUPERUSER; runtime role per §4; audit maintenance role; harden-database.sql.
4. Backups per §2/§3 configured and one restore drill passed **before** go-live.
5. Deploy: verified backup → `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy` (owner URL) →
   provision scripts → signing key → `preflight.sql` exit 0 → start the application (whose own boot
   check refuses an unsafe runtime role).
6. Monitoring and alerts of §9 in place; on-call knows §5 and §7.

## 13. FUTURE production upgrade to PostgreSQL 19 — NOT EXECUTED; REQUIRES OWNER APPROVAL

**Status: plan only.** PostgreSQL 19 is the target for development, test, CI and staging. The production
upgrade is **postponed** by owner decision; nothing in this section has been run against production, and no
production configuration is changed by it. Do not start any step without the owner's written approval of
the date, the maintenance window and the rollback criteria.

**Note, 2026-12-30:** the owner has now approved **19 as the production version**, subject to Shamail; see section 14. The approvals
named above are still needed.

### 13.1 Backup and restore tooling compatibility (what this runbook already establishes)

- Dump with the `pg_dump` of the **newest** major involved. A 19 client can dump a 16 server; an older client
  cannot dump a newer server. `pg_restore` must be the same or a newer major than the `pg_dump` that wrote the
  archive (it refuses an archive format newer than itself); restoring a 16-written archive into 19 with the
  19 `pg_restore` is the rehearsed path (§5, 208 s for the 1.7 GB perf set).
- A dump is logical and portable across majors; a physical base backup/WAL archive (§3) is **not**: it restores
  only to the same major, so after an upgrade a fresh base backup must be taken before the old archive is
  retired, and PITR across the upgrade point is not possible.
- Roles, `ALTER DATABASE … SET` and `ALTER ROLE … IN DATABASE` settings are not in `-Fc`; re-apply (§4, §5).
- Migration compatibility: every migration in `prisma/migrations` applies to a fresh PostgreSQL 19 database and
  `npm run db:check` reports no difference. CI checks both on every backend change (`postgres:19-alpine`).

### 13.2 Plan (each step is a gate; stop and roll back at the first failed gate)

1. **Compatibility validation.** Re-run on a *restored copy of production* (not production): migrations
   status, `db:check`, preflight, the backend suite as the runtime role, and the §11 PostgreSQL 19 notes
   (`max_locks_per_transaction`, MD5 logins, extension updates, locale-provider REINDEX) and the collation step (§11.1). Record versions of
   `pg_dump`, `pg_restore`, the server and each extension.
2. **Backup verification.** Take a verified logical backup and a base backup immediately before the window;
   `pg_restore -l` the archive, restore it to a scratch 19 cluster, compare row and catalog fingerprints (§6).
   A backup that has not been restored is not a backup.
3. **Restore testing.** Time a full restore and a PITR restore on the same hardware class; the measured time
   must fit the agreed RTO, otherwise the window is extended or the method changed (pg_upgrade vs dump/restore).
4. **Maintenance window.** Owner-approved date and duration; applications drained (API and jobs stopped, so
   no writes), connection poolers paused, monitoring silenced for the window only. Choose `pg_upgrade --check`
   then `--link`/`--copy`, or dump/restore (§11).
5. **Rollback plan.** Before the cut-over keep the old cluster untouched (`--copy`/`--clone`, or do not start
   it after `--link` until the go/no-go; with `--link` the old cluster is unusable once the new one has been
   started — then rollback is restore of the pre-window backup). Rollback triggers: failed fingerprint
   comparison, failed preflight, failed boot check, or error rate above the owner-set threshold; decision
   owner named in advance. After rollback, writes made on the new cluster are lost unless replayed — so the
   go/no-go point is before any application traffic.
6. **Post-upgrade.** `ALTER EXTENSION … UPDATE`, the collation step (§11.1), `vacuumdb --all --analyze-in-stages`, preflight, boot checks
   of the application (runtime role, signed context), fresh base backup, restore drill (§10) within the week.

Open owner decisions: go-live date, window length, RTO/RPO, upgrade method, rollback decision owner, whether
managed-service constraints apply. None is decided here.

## 14. PostgreSQL 19 approved as the production version (2026-12-30)

**Decision (#267).** The owner approved PostgreSQL **19** for production on 2026-12-30
([record](../DECISIONS.md#owner-decision-record--approval-of-2026-12-30)). **Shamail (Database) must still agree.** No date, window or
provider was approved, and nothing has been run.

**Which path.** This repository documents no production database. If there is none, 19 is a first installation: use section 12 and skip
13.2. If one exists on an older major, use section 13.2.

### 14.1 Check before choosing a provider

| Check | Why | Pass |
|---|---|---|
| Major version 19 is generally available, not a preview, and gets minor updates | The approved version | Written in the provider's own documentation |
| Extensions `pgcrypto`, `citext`, `pg_trgm`, `btree_gist` | The migrations create them, and preflight fails without them | `CREATE EXTENSION` works for the owner role on a test instance |
| `pg_stat_statements` can be preloaded | Monitoring (section 9). Preflight only warns | Present, or the gap is accepted in writing |
| TLS with a CA file we can download, and a certificate that names the host | The API starts only with `DATABASE_SSL_MODE=verify-full` | A connection with the wrong CA is refused |
| Roles without `SUPERUSER` and `BYPASSRLS`, and `ALTER DATABASE … SET timezone` | Row-Level Security and section 12 | Preflight exits 0 |
| Each statement of `backend/prisma/roles/harden-database.sql` | A managed service may have no superuser (#488) | A result for every statement; Security accepts any gap |
| Point-in-time recovery and restore into a new instance | Section 3 | One restore done and timed |

### 14.2 Verification steps

Run them on a disposable 19 instance at the chosen provider, with no real data. Stop at the first failure.
Run every command from the repository root, on a machine with a checkout and `npm --prefix backend ci` done.

1. **Client tools.** `pg_dump`, `pg_restore` and `psql` are major 19 on every machine that runs a backup, a restore or a migration
   (`pg_dump --version`). An older client cannot dump a 19 server.
2. **Connections.** Three URLs, without a TLS parameter. For a remote server also export the TLS variables of
   `backend/docs/PRODUCTION_SETUP.md` section 5: `PGSSLMODE` and `PGSSLROOTCERT` for `psql`, and `APP_ENV`,
   `DATABASE_SSL_MODE` and `DATABASE_SSL_CA_FILE` for `npm`. Keep the passwords in `~/.pgpass` or the secret store.

   ```bash
   export ADMIN_URL='postgresql://<administrator>@<host>:5432/postgres'      # the provider's administrator
   export ADMIN_DB_URL='postgresql://<administrator>@<host>:5432/medora'
   export OWNER_URL='postgresql://medora:<password>@<host>:5432/medora'
   ```

3. **Owner role, empty database, UTC.** UTC comes before the first migration (section 12, step 2).

   ```bash
   psql "$ADMIN_URL" -X -v ON_ERROR_STOP=1 <<'SQL'
   CREATE ROLE medora LOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE;
   GRANT medora TO CURRENT_USER;
   CREATE DATABASE medora OWNER medora TEMPLATE template0 ENCODING 'UTF8';
   ALTER DATABASE medora SET timezone = 'UTC';
   GRANT pg_read_all_settings TO medora;
   SQL
   psql "$ADMIN_URL" -X -c '\password medora'
   ```

   `pg_read_all_settings` lets the owner run preflight, which reads server settings.
4. **Migrations.** `db:check` also needs a shadow database, so run that one in CI or locally, not on the provider.

   ```bash
   DATABASE_URL="$OWNER_URL?schema=public" PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm --prefix backend run db:deploy
   DATABASE_URL="$OWNER_URL?schema=public" npm --prefix backend run db:status      # nothing pending or failed
   ```

5. **Roles, hardening and signing key.** Preflight fails without them. What each script does: `DATABASE_ROLES.md` sections 5 to 7.

   ```bash
   set -o pipefail
   R=backend/prisma/roles
   sed -e 's/__RUNTIME_ROLE__/medora_app/g' -e 's/__OWNER_ROLE__/medora/g' $R/provision-runtime-role.sql \
     | psql "$OWNER_URL" -X -v ON_ERROR_STOP=1
   sed -e 's/__MAINTENANCE_LOGIN__/medora_audit_retention/g' $R/provision-audit-maintenance-role.sql \
     | psql "$OWNER_URL" -X -v ON_ERROR_STOP=1
   psql "$OWNER_URL" -X -v ON_ERROR_STOP=1 -c "ALTER ROLE medora_app LOGIN" \
     -c "ALTER ROLE medora_app SET idle_in_transaction_session_timeout = '60s'"
   psql "$OWNER_URL" -X -c '\password medora_app'
   sed -e 's/__DATABASE__/medora/g' $R/harden-database.sql | psql "$ADMIN_DB_URL" -X
   printf "\\set context_key '%s'\n" "$DATABASE_CONTEXT_KEY" | cat - $R/provision-context-key.sql | psql "$OWNER_URL" -X -v ON_ERROR_STOP=1
   psql "$ADMIN_URL" -X -c 'ALTER ROLE medora NOCREATEROLE'
   ```

   `harden-database.sql` must print `database hardening complete`. If it exits 3, the provider does not allow all of it: record the
   gap (`DATABASE_ROLES.md` section 7) and stop until Security has answered. A role-level `statement_timeout` is not set here, because its
   value is not decided (#57); that is why step 6 passes `allow_no_statement_timeout=1`. Remove that argument once the value is set.
6. **Preflight.** `target_major` is 16 unless it is given.

   ```bash
   M=backend/prisma/migrations
   psql "$OWNER_URL" -X -v ON_ERROR_STOP=1 -v runtime_role=medora_app -v target_major=19 -v allow_no_statement_timeout=1 \
     -v expected_latest="$(ls $M | grep -E '^[0-9]{14}_' | sort | tail -1)" \
     -v expected_count="$(ls $M | grep -cE '^[0-9]{14}_')" -f backend/prisma/ops/preflight.sql; echo "exit $?"
   ```

   Exit 0 and `preflight PASSED`. Read each `WARN` line and keep the output.
7. **Extensions.** `psql "$OWNER_URL" -X -c 'SELECT extname, extversion FROM pg_extension'` and keep the output. After an upgrade from 16
   without dump and restore, also run `ALTER EXTENSION … UPDATE` (section 11) and the collation step (section 11.1).
8. **Backup and restore.** Reference data first, or the comparison proves little. The seed says that no cache was cleared; that is
   right here, because no API runs yet.

   ```bash
   DATABASE_URL="$OWNER_URL?schema=public" npm --prefix backend run db:seed:production
   SRC_HOST=<host> SRC_DB=medora DST_HOST=<host> DST_DB=medora_drill OWNER=medora SUPERUSER=<administrator> \
     RUNTIME_ROLE=medora_app PREFLIGHT_ARGS='-v target_major=19 -v allow_no_statement_timeout=1' \
     OUT="$PWD/../medora-drill" bash backend/prisma/ops/restore-drill.sh
   ```

   It must end with `DRILL PASSED`. Without `RUNTIME_ROLE` it does not run preflight. Then do one point-in-time restore through the
   provider. Record both times, and drop `medora_drill`.
9. **Application.** Start the API as `medora_app` and check `GET /api/v1/ready`, then the section 6 smoke test.

Steps 1 to 8 were followed as written on 2026-12-31, on disposable local servers with a non-superuser owner
([record](../../audit-reports/2026-12-31-postgresql-19-rehearsal.md)). No provider was tested.

### 14.3 CI versions

| Job | PostgreSQL today |
|---|---|
| `backend` (owner suite, `db:check`), in `ci.yml` | 19 |
| `backend-image`, in `ci.yml` | **16** |
| `backend-runtime-role` (restricted role and hospital isolation), in `ci.yml` | **16** |
| `perf-nightly.yml` | 19 |

All are pinned by digest. **CI does not yet run the restricted-role suite on the approved production version.** Recommended, but not done
here: run `backend-runtime-role` and `backend-image` on 19 before production, and keep a 16 run only while something uses 16. This is a
CI change for DevOps and Database to approve. Keep #267 open until it is decided.

### 14.4 If the provider only offers an older major

Do not lower the version quietly. In this order:

1. Choose a provider that offers 19.
2. Wait, if it has a published date for 19 that fits the plan.
3. Run 19 on our own server. Backups, updates and failover are then ours (section 3).
4. Start on the older major, only with a written decision from the owner **and** Shamail. Then:
   - that major must run in CI for all three backend jobs first. Only 16 and 19 are tested there today; 17 and 18 are not;
   - never below 16: the staging boot check refuses it;
   - run preflight with that major as `target_major`;
   - set the date for the move to 19, and follow section 13.2.

A dump from 19 is not meant to be restored into an older major, so data does not move back.
