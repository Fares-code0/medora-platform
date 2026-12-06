# PostgreSQL 19 — compatibility evidence and production upgrade plan

Status (2026-12-05, owner decision 4):
- **Owner position:** PostgreSQL 19 is APPROVED for development, automated testing, CI and staging only.
- **Development and CI:** on 19, pinned by digest.
- **`CLAUDE.md`:** line 14 now reads "PostgreSQL 19 via Prisma (dev/test/CI/staging; production upgrade pending)".
- **Production:** unchanged; nothing executed, scheduled or configured.
- **Staging:** the repository holds no staging deployment configuration; staging must use the same pinned
  `postgres:19-alpine` image (or a managed PostgreSQL 19) and the 19 client utilities.

All evidence comes from disposable clusters on this machine. Detailed logs are in the session scratchpad
(`impl-wsf.md`, `pg19-*.out`).

## 1. Compatibility evidence

| Area | Evidence | Result |
|---|---|---|
| Server | PostgreSQL 19.0 GA (2026-11-19); tested 19.0 against 16.16 (current baseline) and 18.4 | ✔ |
| Image | `postgres:19-alpine` = `19.0-alpine`, published 2026-11-23, multi-arch index `sha256:cac45fb483caee3668946088a1c0532db89d5285c28dbfeac889b4068296e06f` (amd64 `sha256:8e81a484…`, arm64 `sha256:8de50f3a…`) | ✔ pinned in `backend/docker-compose.yml`, `.github/workflows/ci.yml`, `.github/workflows/perf-nightly.yml` |
| Node driver | `pg` 8.23.0 (protocol 3.0, SCRAM) | ✔ entire suite ran on it |
| Prisma | `prisma` / `@prisma/client` / `@prisma/adapter-pg` 7.10.1; `migrate deploy`, `migrate diff` (`db:check`) and the query engine through the adapter | ✔ 93/93 migrations deployed; "No difference detected" on 16, 18 and 19 |
| Extensions | pgcrypto 1.4, citext 1.8, pg_trgm 1.6, btree_gist 1.9, pg_stat_statements | ✔ all present; after `pg_upgrade`, the old versions remain until `ALTER EXTENSION … UPDATE` |
| Catalog | version-neutral fingerprint (policies, functions, triggers, constraints, grants, partitions) 16 vs 19, same migrations | ✔ identical except extension versions |
| RLS, SECURITY DEFINER functions, triggers, partitions | DB-level specs, 21 files / 362 tests | ✔ 358 pass on both 16 and 19, with the same 4 environment failures |
| Full backend suite | 297 files, app as the restricted runtime role, signing enforced | ✔ 4,443 passed. The 21 failures were all classified: the real ones were fixed and re-run (216/217, the last passes with a longer timeout); the rest are environmental (no Redis, Windows-only tooling issues) |
| Behaviour change found | PG 18+ reports an `ON DELETE RESTRICT` violation as **`23001`** (restrict_violation); 16 reports `23503` (verified on 18.4 and 19.0) | Application **unaffected**: it maps neither code. One spec made version-aware |
| Data checksums | 19 `initdb` enables checksums by default; a 16 cluster without them needs `pg_upgrade --no-data-checksums` (or a later offline `pg_checksums --enable`) | documented |
| Backup tooling | `pg_dump`/`pg_restore` must be the **target-or-newer major** (a 16 client cannot dump a 19 server). The CI image client is 19; operators need the 19 client | `restore-drill.sh` now refuses a client older than the newest server major (tested: 18 client vs 19 server refused before any dump; 19 client accepted) |
| Upgrade | 16 → 19 on a 4.26 M-row / 143-table / 1.7 GB dataset | ✔ dump/restore: rows identical, catalog equal modulo expression re-rendering. ✔ `pg_upgrade --link`: rows and catalog identical |
| Performance | 10 hot queries, EXPLAIN ANALYZE, runtime role under RLS | same plans; 19 equal or faster (e.g. patient-name ILIKE 14.8 s → 2.6 s; records worklist 93 → 59 ms) |
| Clients | `frontend/` and `patient-app/` have no direct database access | not affected |

**Concerns to keep in view:**
- **CI behaviour not yet seen:** the CI job has not run on 19 yet. The first push triggers it automatically; Redis-
  and Linux-dependent specs could only be confirmed there.
- **Production platform unknown:** the current production PostgreSQL version and hosting are unknown to me. A
  managed service must offer 19, and its extension list must include the five above.
- **Historical documents:** dated `docs/` records still say "verified on PostgreSQL 16". That is accurate history
  and is deliberately unchanged.

## 2. Development and CI configuration (changed on this branch)

- **`backend/docker-compose.yml`:** pinned 19 image; a new volume `postgres19-data` mounted at
  `/var/lib/postgresql` (18+ image layout). A developer's existing 16 volume is **not** reused: dump it
  first if its data matters.
- **CI workflows:** `ci.yml` (backend job service) and `perf-nightly.yml` use the same pinned image.
- **Tests:** version gates in three specs now accept "16 or newer". One RESTRICT error-code expectation is
  version-aware.

## 3. `CLAUDE.md` change — applied 2026-12-05 for dev/test/CI/staging (production pending)

```diff
-| `backend/`                   | NestJS 10 API, PostgreSQL 16 via Prisma            |
+| `backend/`                   | NestJS 10 API, PostgreSQL 19 via Prisma            |
```

## 4. Production upgrade plan — preliminary approval only (NOT executed, NOT scheduled)

**Current version:** unknown to this work. Confirm with `SELECT version();` and the hosting provider. The
repository's baseline has been 16.

**Target:** PostgreSQL 19.0, or the latest 19.x minor at the time of the upgrade.

### 4.1 Before the window
1. **Code first.** Deploy this branch's migrations and application (after the PR merges) on the **current**
   version. Every migration also runs on 16, so the database upgrade is a separate step from the code release.
2. **Preflight on current production:** run `psql -X -v ON_ERROR_STOP=1 -v runtime_role=<role> -f
   backend/prisma/ops/preflight.sql` and fix every FAIL. In particular:
   - pin the database to UTC (`ALTER DATABASE … SET timezone='UTC'`);
   - check `SHOW TimeZone` and decide the timestamp backfill question;
   - provision the signing key.
3. **Check the managed service:** 19 availability, extension versions, whether `pg_upgrade` is in-place,
   checksum policy.
4. **Rehearse on staging, or a restored copy of production:**
   - run `backend/prisma/ops/restore-drill.sh` and the chosen upgrade path;
   - record the timings and both fingerprints (`catalog-fingerprint.sql`, `row-fingerprint.sql`) before and
     after;
   - run the backend suite against it.
5. **Backups:** take a fresh verified base backup plus WAL archive (PITR), and a logical
   `pg_dump -Fc` with the 19 client. Then **restore-test that dump** before the window
   (`--exit-on-error`, `PGTZ=UTC`).

### 4.2 Choice of method and expected downtime

| Method | Downtime | Notes |
|---|---|---|
| `pg_upgrade --link` (in place) | **minutes**: measured 7 min 56 s for 1.7 GB, mostly independent of size; plus statistics | fastest. The old cluster is unusable after starting the new one, so rollback means the backup (§4.4). Needs `--no-data-checksums` if 16 has none |
| Dump and restore into a new 19 cluster | proportional to size: measured 50 s dump + 208 s restore for 1.7 GB | old cluster kept intact, so rollback is simple |
| Logical replication to a new 19 cluster, then switchover | **seconds to a minute** at switchover | most work. Sequences and DDL need care; the RLS and signing setup must be provisioned on the target first |

**Recommendation:** dump/restore, or logical replication if size or availability needs demand it. Either keeps
the old cluster intact as the rollback.

**Proposed window:** a low-traffic slot of 60–90 minutes for dump/restore at the current data size, announced
in advance. The exact slot is for the owner to set; **nothing is scheduled**.

### 4.3 During the window
1. Put the application in maintenance mode (the existing `maintenance-mode` feature) and stop job workers.
2. Take the final backup, then upgrade with the chosen method.
3. On 19, in this order:
   - `ALTER EXTENSION … UPDATE` for each extension (after `pg_upgrade`);
   - provision roles in order (runtime → audit maintenance → context key → `harden-database.sql`);
   - `ALTER DATABASE … SET timezone='UTC'`;
   - `ANALYZE` (or `vacuumdb --analyze-in-stages`).
4. Run `preflight.sql`. **Go/no-go: must PASS.** Compare row and catalog fingerprints with the pre-upgrade copies.
5. Start the application with `DATABASE_TENANT_CONTEXT=true` and the 19-provisioned key. The boot check refuses
   to start on a misconfigured role or unsigned context.
6. Run smoke tests: log in for each role; patient booking and cancel; a doctor record edit; a lab result release;
   audit rows appearing.

### 4.4 Rollback
- **Dump/restore or logical replication:** point the application back at the untouched old cluster. Any writes
  made on 19 after the switchover must be re-applied or accepted as lost; keep the window read-only until
  go/no-go.
- **`pg_upgrade --link`:** restore the pre-upgrade base backup plus WAL (PITR) to the pre-window point. Running
  `pg_upgrade` without `--link` (copy mode) keeps the old cluster startable, at the cost of disk and time.
- **Trigger for rollback:** preflight FAIL, a fingerprint mismatch, a smoke-test failure, or an error-rate or
  latency regression beyond the agreed threshold within the first hour.

### 4.5 Monitoring and post-upgrade validation (first 72 hours)
- `pg_stat_statements` top queries compared with the pre-upgrade baseline. 19 was equal or faster in testing.
- Error rates: 5xx, 503 `service_unavailable`, 409 conflicts, and authentication failures (signing key
  mismatches show up as empty results and boot refusals).
- Health and resources: connections and pool waits; autovacuum activity after the upgrade; replication and
  backup jobs on the new version.
- Audit ledger: partitions exist for the current and next months; a nightly `preflight.sql` run.

## 5. Owner confirmations needed
1. Final confirmation of PostgreSQL 19, and of the `CLAUDE.md` line in §3.
2. The production upgrade method and window. The current production version and hosting are also needed.
3. The checksum policy on the new cluster.
