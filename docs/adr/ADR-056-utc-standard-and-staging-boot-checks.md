# ADR-056 — UTC time standard and staging boot checks

- **Status:** Accepted (owner decision 10, 2026-12-05) — number to be registered in `docs/DECISIONS.md` by the lead
- **Scope:** `backend/src/config/env.schema.ts`, `config.service.ts`, `src/shared/database/boot-checks.ts`,
  `prisma.service.ts`, `prisma/ops/utc-backfill-dryrun.sql`, `docs/multi-hospital/UTC_MIGRATION_PLAN.md`

## Decision

1. **UTC is the standard.** Instants are stored and compared in UTC (`timestamptz`); the server's local
   timezone is never business truth; conversion to the hospital's or user's configured IANA zone happens only
   at presentation boundaries. Appointment rules stated against a wall clock use the **hospital** zone
   (`hospitals.timezone`), which already holds in the code (see the plan's verified table). PR #181 pinned
   `TimeZone=UTC` on every connection and fixed two CHECKs and the audit partition bounds; this ADR verifies
   that and adds the dry-run detector and migration plan. **No backfill and no partition change is performed.**
2. **Staging enforces what production enforces.** `APP_ENV=staging` now runs every production rule
   (`productionRules`: placeholders, DATABASE_TENANT_CONTEXT, DATABASE_CONTEXT_KEY, CLAMAV_HOST, localhost
   cookie/CORS/public URL, SMTP_USER, JOBS topology) with the environment name in the message, the runtime-role
   and signed-context boot checks (refuse instead of warn), and staging-only rules.

## Staging-only rules (production unchanged)

- Env contract (`stagingRules`): `APP_PUBLIC_URL` and every `CORS_ORIGINS` entry are https (the refresh cookie
  is `Secure`), bare origins, no wildcard, no loopback; `COOKIE_DOMAIN` not loopback; `SMTP_HOST` not loopback or
  a development mail sink; `S3_ENDPOINT` not loopback; `AI_PROVIDER` / `SMS_PROVIDER` not a mock name;
  `AI_API_KEY` present when `AI_PROVIDER` is; `DATABASE_URL` password not an example placeholder.
- Boot (`checkStagingReadiness`): PostgreSQL >= 16 (refuse), < 19 (warn: 19 is the dev/test/staging target);
  the session `TimeZone` is UTC (refuse otherwise); `_prisma_migrations` exists, is non-empty and has no
  unfinished or un-reapplied rolled-back rows. A failed connection is rethrown without the driver message.
- Messages name the variable and the rule, never a value; verified by the unit and e2e specs.

## Why production is not changed

The owner asked that production behaviour stay identical. The staging-only rules (https, mock providers, version,
migration readiness) are good production candidates; proposing them is a follow-up, not part of this change.

## Consequences / limitations

- **CI**: `.github/workflows/ci.yml` `backend-image` boots the image with development values (localhost
  CORS and cookie, loopback mail and S3, no tenant context), which staging now refuses; the job therefore
  boots it with `APP_ENV=test` (changed in #191).
- Pending (not yet applied) migrations cannot be seen from the image (it ships no `prisma/`); that remains a
  deploy-pipeline check (`prisma migrate status`).
- Demo credentials are not probed at boot (RLS hides the rows); see the plan, step 5.
- `SMS_PROVIDER` has no consumer in the code; its mock-name rule only guards the declaration.
- Sections 9-10 of the dry-run are heuristics: they find clusters, not every shifted row.

## Tests

`src/config/env.staging.spec.ts`, `src/config/env.spec.ts` (topology matrix), `src/shared/database/boot-checks.spec.ts`,
`test/staging-boot-checks.e2e-spec.ts` (unreachable DB, owner role, runtime-role positive control).

## Verification of the storage and presentation claims (follow-up, 2026-12-06)

* **Storage**: every instant column in `prisma/schema/*.prisma` is `@db.Timestamptz` (a grep for `DateTime` fields without
  `Timestamptz` finds only `@db.Date` and `@db.Time(0)`). The `Time(0)` columns (`start_time` / `end_time` of doctor and facility
  schedules, notification `quiet_from` / `quiet_to`) are deliberate wall-clock times, interpreted in the hospital zone, not instants.
* **Display and scheduling**: `hospitals.timezone` (IANA, default `UTC`) holds the zone used for appointment wall-clock rules; instants are
  converted only at presentation boundaries (verified table in `docs/multi-hospital/UTC_MIGRATION_PLAN.md`).
* **Staging boot checks** exist: `checkStagingReadiness` (`boot-checks.ts`), `env.staging.spec.ts`, `boot-checks.spec.ts`,
  `test/staging-boot-checks.e2e-spec.ts`.

## Unresolved decision: reporting and dashboard timezone

The doctor dashboard "today", week and 14-day trend bucket by **UTC day** (`dashboard.service.ts` `windowFor`,
`date_trunc('day', starts_at)`). Whether a dashboard or report follows the **hospital** zone or the **viewer's** zone is a product
decision that no source answers; it is **not decided here** and the current UTC behaviour is unchanged. Until decided, report and
dashboard day boundaries must not be described as local days.

## No historical backfill, no guessing

No stored timestamp is rewritten by this ADR. Historical rows that may have been written on a non-UTC session are **not** corrected
and no historical timezone is assumed or guessed: the offset and window depend on deployment history only the owner has (see the plan,
step 3). Audit rows are append-only and are never rewritten. Detection is read-only (`prisma/ops/utc-backfill-dryrun.sql`).

## Rationale

One unambiguous storage standard avoids per-row zone interpretation; presentation-time conversion lets each hospital show its own wall
clock; staging running the production rules catches configuration errors before production.

## Implementation status

Merged (PR #191): UTC pin on every connection, staging env rules and boot checks, dry-run detector, migration plan. Nothing further
implemented in this follow-up (documentation only).

## Security implications

Staging refusing placeholder secrets, loopback origins, mock providers and a non-restricted runtime role reduces the chance of a
development configuration reaching a public environment. A wrong blanket timestamp correction would corrupt clinical and audit timing,
which is why none is done. Boot-check messages name the rule, never a value.

## Outstanding owner decisions

Dashboard/report zone (hospital vs viewer); which environments ever wrote on a non-UTC session and from when; whether the audit ledger
may be re-partitioned (ADR-058 legal-hold interaction); whether the staging-only rules become production rules.

## Production rollout pending

Production behaviour is unchanged. The production `ALTER DATABASE … SET timezone = 'UTC'` check, the dry-run on a restored production copy,
and any backfill or partition re-alignment need owner sign-off. CI `backend-image` boots with `APP_ENV=test` (see Consequences).

