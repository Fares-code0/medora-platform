# Staging seed (`npm run db:seed:staging`, #494)

Fills a **staging** database with fictional data so testers can try the patient app and the web
console: two hospitals, doctors, bookable slots, patients, and one patient account per tester.

> **Running it needs the owner's go-ahead.** The command existing is not permission to use it on
> the shared staging system: staging itself waits for #235, #488 and #492. How long tester data may
> be kept is also an **open owner decision**; until it is made, nothing here deletes data by itself.

## Order of operations

From a checkout with dev dependencies (steps 1, 2 and 4; the production image has no `prisma/`),
connected as the **owner** role that runs migrations, with the staging environment exported:

| #   | Step                | Command                                                                                                                         |
| --- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Migrations          | `npm run db:deploy`, then the runtime role and context key ([`DATABASE_ROLES.md`](../../docs/multi-hospital/DATABASE_ROLES.md)) |
| 2   | Reference data      | `npm run db:seed:production`                                                                                                    |
| 3   | First administrator | `npm run admin:bootstrap -- --email <address> --confirm` ([`PRODUCTION_SETUP.md`](PRODUCTION_SETUP.md))                         |
| 4   | This seed           | below                                                                                                                           |

Do not run `npm run db:seed` on that database: its demo patients and administrator are not this
seed's, so step 4 refuses. This seed creates no administrator, so steps 3 and 4 also work in the other order.

```bash
APP_ENV=staging DATABASE_SSL_MODE=verify-full DATABASE_SSL_CA_FILE=/run/secrets/medora-db-ca.pem \
  DATABASE_URL='postgresql://<owner>@<host>:5432/<db>?schema=public' \
  npm run db:seed:staging -- --confirm-database <host>:5432/<db> --testers-file /secure/testers.txt
```

## What it refuses

Every refusal comes before the first write, and the whole run is one transaction.

- **Any `APP_ENV` but `staging`**, unset included. `NODE_ENV=production` is accepted next to
  `APP_ENV=staging`, because the staging container runs the production image; alone it is refused.
- **A connection without verified TLS**, by the rules of `PRODUCTION_SETUP.md` §5 and §6.
- **A missing or different `--confirm-database`.** It must be the `host:port/database` the driver
  will really use: `host`/`port` parameters in the URL and `PGHOST`/`PGPORT` count.
- **A role that Row-Level Security applies to** (the application's), which could not see what is there.
- **A database holding anything the seed did not create**: a hospital, patient, account or staff
  member without its markers, or a second administrator. After the first run testers add such records
  through the app; if you know they did, add `--accept-tester-rows`. The first run has no override.

**What it cannot detect:** a new production database with no hospital, patient or account yet looks
exactly like a new staging one. There, `APP_ENV` and the confirmation are the only protection.

## What it creates

|           |                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Hospitals | 2 (`hosp_staging_…`; Africa/Cairo and Europe/London), each with a location, a clinic, 2 departments and working days            |
| Doctors   | 2 per hospital, verified, employed there, 09:00–17:00 with a break; 30-minute slots for the next 14 days                        |
| Patients  | 2 per hospital (`STG-P-…`): medical record, a past and an upcoming appointment, one result in the middle of its reference range |
| Testers   | one account per address (`usr_staging_t_…`), linked to its own patient record (`STG-T-…`) with a past appointment and a result  |

Names are "Fictional …", telephone numbers are 555-01xx, and addresses end in `.test`, except the
testers' own. The command is create-only: it never updates a row, so testers' changes survive a rerun.

## Tester accounts

- **No password is set, printed or shared.** The tester chooses _Forgot password_, opens the mailed
  link and sets one. Staging mail must therefore reach them. The seeded doctors have `.test`
  addresses, so signing in as one needs a staging mail catcher.
- The address is stored as verified. Nobody can sign in before a password exists, and setting one
  takes the link sent to that address.
- **`--testers-file`** holds one address per line; `#` starts a comment. Keep it outside the
  repository, and delete it afterwards. The output names the line and the account id, never the address.
- Without the file, the first run, and only that one, makes two placeholder testers at `staging.medora.test`.
- Tell testers to enter fictional data only.

## When the slots run out

Run the same command again (`--testers-file` is not needed). It fills the next 14 days from tomorrow:
start times that were ever published are skipped, booked and withdrawn slots stay as they are, and
current working hours, time off and appointments are respected. A second run on the same day changes nothing.

## Removing one tester

```bash
npm run db:seed:staging -- --confirm-database <host>:5432/<db> --remove-tester usr_staging_t_<id>
```

It has the same guards, and deletes the account, its patient record with everything recorded on it,
and its sign-in history (found by the account and by its current address), in one transaction. Only an
account and a record that both carry the seed's markers qualify.

- **It stays:** the audit ledger, which is append-only and is not bypassed, and the event outbox.
  Mail already sent, logs and backups are outside the database.
- **It stays, without the tester's name on it:** rows on others that the tester created, changed or
  decided. The column naming the account becomes empty, for example `created_by` or `cancelled_by` on
  someone else's appointment, `recorded_by` on an allergy, or `user_id` on a staff member.
  A column without a foreign key, such as `created_by` on a queue entry, keeps the account's internal id.
- **It refuses, changing nothing,** when the account is linked to another record than its own, when its
  record was relinked to another account, when the tester or a hospital holding their
  record, a queue entry or a waiting-room entry is under a legal hold, when any retention category has
  `legal_hold` set (whatever the category), when a file was uploaded by the tester
  or attached to their record or messages (the content is in object storage), when the account is also a
  doctor, sent an administrator invitation or has messages, notifications, AI conversations or access about another patient, or when PostgreSQL will not
  release a row, such as an access grant the tester gave. Use a full reset then.
- **"Being changed right now"** means the application was writing to the tester's data. Run it again.

## Resetting all staging data

There is no command for this, on purpose. It destroys the database, so it needs the owner's go-ahead.

1. Stop the staging API and its jobs.
2. Drop and recreate the staging database, checking the host and name first.
3. Flush the staging Redis and empty the staging object-storage bucket.
4. Repeat _Order of operations_.

This also removes the audit ledger. Backups keep their own retention.

## Tests

`src/shared/database/staging-seed.guard.spec.ts` covers the guards that need no database.
`test/staging-seed.e2e-spec.ts` runs the real command through a TLS front on a database of its own,
then the reset link, a booking and hospital isolation through the API.
