# UTC standard — migration plan (PLAN ONLY, ADR-056)

Nothing in this document has been executed, and nothing in this change set
performs a backfill or a partition change. `backend/prisma/ops/utc-backfill-dryrun.sql`
is the read-only detector that decides which steps below an environment needs.

## Verified state (2026-12-05, fresh PostgreSQL 19 build, server TimeZone Europe/Bucharest)

| Check | Result |
| --- | --- |
| `timestamp without time zone` columns | none in any schema |
| `date` columns | 18, all calendar dates (birth, expiry, diagnosis, validity); none holds an instant |
| Application sessions | `TimeZone=UTC` startup option (`SESSION_OPTIONS`) and role templates; staging now refuses a session that is not UTC |
| Date CHECKs / unique index | already UTC-explicit (`AT TIME ZONE 'UTC'`), migration 20261205141000 |
| JS local-time APIs in `src/` (`getHours`, `getDate`, `toDateString`, local `setHours`) | none; all arithmetic is `getUTC*` / `Date.UTC` / `Intl` with an explicit zone |
| Hospital timezone | `hospitals.timezone` (IANA, default `UTC`, validated on write); `hospital_locations.timezone`; `user_settings.timezone`. Slot generation, weekly grid, "today", past-midnight and the slot-date completion gate resolve the hospital zone (`appointments/services/hospital-timezone.ts`, `clinic-calendar.ts`), falling back to the platform localization zone, never the server's |
| Unit tests under `TZ=America/Los_Angeles` and `TZ=Asia/Tokyo` | appointments, doctors, dashboard, notifications, audit, auth services, shared/database: all pass |
| **Audit partitions** | **MISALIGNED on any database whose migrations ran on a non-UTC session.** On the Bucharest-session build every month 2026-12 .. 2027-11 is bounded at local midnight (22:00/21:00 UTC), not 00:00 UTC. No gap, no overlap, nothing in the DEFAULT partition |

## Findings that are not fixed here

1. **Audit partitions stay misaligned.** Migration 20261205128000 makes *new* months UTC, but
   `create_audit_events_partition` snaps a new month to its neighbour's existing bound "so months abut".
   With a misaligned neighbour the chain is therefore continued, not corrected: the claim that it "converges
   to UTC as months are added" does not hold while the chain is unbroken. Re-alignment needs the operator
   procedure below.
2. **Doctor dashboard "today", week and 14-day trend are UTC days** (`dashboard.service.ts` `windowFor`,
   `dashboard.repository.ts` `date_trunc('day', starts_at)`), documented there as a deliberate limitation.
   Which zone a dashboard follows (hospital or viewer) is a product decision no source answers.
3. **Staging cannot detect demo credentials at boot** (Row-Level Security hides `users` from the runtime role);
   use the owner-side check in step 5.

## Plan (each step needs owner sign-off and a restore-drilled backup; none is automated)

1. **Detect** — run `prisma/ops/utc-backfill-dryrun.sql` as the owner on a restored copy, then on the target.
   Sections 5-8 = partition alignment; 9-10 = rows written on a non-UTC session; 2 = overrides; 11-12 = review.
2. **Pin** — confirm section 2 lists no non-UTC override and that every writer (API, jobs, seeds, scripts,
   PgBouncer `server_reset_query`/`ignore_startup_parameters`) opens sessions with `TimeZone=UTC`.
3. **Row backfill** (only if section 9 or 10 shows a cluster). Rows written by the application on a non-UTC
   session before the pin hold instants shifted by that session's offset. Per affected table and time window,
   the correction is `col + offset` (east session) or `col - offset` (west), where the offset is the one
   section 10 shows. Decide window and offset from deployment history (when the pin shipped, which server
   zone served writes); a wrong offset corrupts clinical timestamps, so run on a restored copy first,
   compare row fingerprints (`prisma/ops/row-fingerprint.sql`), and keep the old values in a side table
   for rollback. Audit rows are append-only and are **not** rewritten: record the shift as a
   documented correction instead (ledger integrity).
4. **Audit partition re-alignment** (only if section 5 lists rows). For each misaligned month, in a
   maintenance window: create a UTC-aligned replacement with the same name suffix, `ATTACH` after moving
   rows with a `DETACH PARTITION CONCURRENTLY` / copy / re-attach sequence, verify counts and section 5/6,
   then drop the detached original per the retention policy. Do the boundary month first so no row is
   uncovered; rows land in the DEFAULT partition if a window is left open. Needs the audit maintenance role.
5. **Demo credentials** — as the owner, `SELECT count(*) FROM users u JOIN user_credentials c ON c.user_id=u.id
   WHERE u.public_id LIKE 'usr\_demo\_%' ESCAPE '\'` must be 0 on staging and production.
6. **Dashboard zone** — once the product decides (hospital vs viewer), bucket with
   `date_trunc('day', starts_at AT TIME ZONE <zone>)` and compute the window from the zone.

## Blocked — owner input needed

- Which environments ever ran writers on a non-UTC session, and from when (decides step 3's windows/offsets).
- Whether the audit ledger may be re-partitioned at all (legal-hold interaction, ADR-058) and the maintenance window.
- Dashboard zone semantics (step 6).
