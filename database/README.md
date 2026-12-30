# Medora — historical database export

> **Out of date. Do not create a database from this folder.** `schema.sql`
> covers the first **34 of the 126 migrations** in `backend/prisma/migrations/`
> (counted 2026-12-30). It is kept as a historical export and is not a source
> of truth. The database is defined by `backend/prisma/` only.

## Contents

- `schema.sql` — the first 34 Prisma migrations, concatenated in timestamp
  order on 2026-11-22. The last one included is
  `20261113100000_appointment_no_overlap`; everything from
  `20261121090000_session_refresh_grace` onwards is missing. A database made
  from it does not match the application.
- `manifest.json` — the inventory and SHA-256 fingerprint of that export. Its
  counts (34 migrations, 112 models, 80 enums) describe the project on that
  date, not today.

Whether this folder is retired or regenerated is not decided yet (#108). Until
then, do not edit `schema.sql` or `manifest.json` by hand.

## Source of truth

The canonical implementation is in the backend:

| Purpose | Project path |
|---|---|
| Prisma models and enums | `backend/prisma/schema/` |
| Ordered migration history | `backend/prisma/migrations/` |
| Prisma CLI configuration | `backend/prisma.config.ts` |
| Seed implementation | `backend/prisma/seed.ts` and `backend/prisma/seed/` |
| Database scripts | `backend/package.json` |

Make database changes in the Prisma schema and migrations. Do not create a
second hand-maintained schema.

## Create a new application database

Use a **new, empty PostgreSQL 16+ database**. Do not point setup at an existing
or shared `medora` database.

1. Install the backend dependencies from the repository root:

   ```bash
   npm --prefix backend install
   ```

2. Create `backend/.env` from `backend/.env.example` and set `DATABASE_URL`
   to the new database. Configure `APP_ENV=development` for local development.
   Do not commit `.env` or credentials.

3. Apply the canonical migration history:

   ```bash
   npm --prefix backend run db:deploy
   ```

4. Insert reference/catalogue/settings data and permitted development seed
   data using the project's existing idempotent TypeScript seed:

   ```bash
   npm --prefix backend run db:seed
   ```

The seed is not a SQL file. It is implemented in TypeScript because it uses
Prisma models and application services (including password hashing and
encryption). It refuses to run when `APP_ENV=production`. Demo clinical data
and demo credentials have additional environment gates. Review
`backend/prisma/seed.ts` and `backend/docs/LOCAL_DEMO_ACCOUNTS.md`.

Useful checks:

```bash
npm --prefix backend run db:status
npm --prefix backend run db:check
```

## Do not run `schema.sql`

- It stops at migration 34, so the later tables, constraints and Row-Level
  Security changes are absent.
- It does not fill Prisma's `public._prisma_migrations` table. Running
  `prisma migrate deploy` afterwards would replay every migration against
  objects that already exist.
- It was only inspected when it was made. It has no recorded run against a
  live PostgreSQL server (`live_postgresql_execution_test: false`).

## Safety

- Never run `db:reset` against a database containing data you need.
- Back up shared databases and review pending migrations before applying them.
