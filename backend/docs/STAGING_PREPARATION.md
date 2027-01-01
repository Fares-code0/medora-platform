# Staging preparation (#235, #149)

**Status, 2026-12-31: prepared, not deployed.** No staging environment is recorded as running, and no run record is in `audit-reports/`.
Nothing on this page creates, configures or deploys anything.

**The chosen way is one server:** [`deploy/staging/README.md`](../../deploy/staging/README.md), merged on 2026-12-30, says that the owner chose one
Hetzner server in Germany, and holds the scripts that set it up. That page is the way to install staging. This page is the list of what
to decide, prepare and check around it, and the guide if separate providers are used later. If the two differ, the scripts win.

The owner approved starting staging **with fictional data, once #522, #523, #524 and #525 are merged**
([record](../../docs/DECISIONS.md#owner-decision-record--approval-of-2026-12-30)). All four are merged since 2026-12-30. The decision record
itself names no provider, region, domain or budget; the server choice is written only in `deploy/staging/README.md`.
Each deployment and each `db:deploy` on a shared database still needs its own go-ahead (#235).

This page says what to choose, who supplies it, and in which order to check it. The detailed steps stay in the existing guides.
Paths such as `prisma/ops/` and `src/` are under `backend/`.

| Topic | Guide |
|---|---|
| **Install and operate the one staging server** | [deploy/staging/README.md](../../deploy/staging/README.md) |
| Migrations, first administrator, jobs, TLS, key rotation | [PRODUCTION_SETUP.md](PRODUCTION_SETUP.md) |
| Database roles, signed context, deploy checks | [DATABASE_ROLES.md](../../docs/multi-hospital/DATABASE_ROLES.md) sections 5 to 7 |
| Backup, restore, monitoring, PostgreSQL 19 | [BACKUP_RESTORE_RUNBOOK.md](../../docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md) |
| Mail, file storage, virus scanner | [EXTERNAL_INTEGRATIONS.md](EXTERNAL_INTEGRATIONS.md) |
| Proxy address and rate limits | [RATE_LIMITING_RUNBOOK.md](RATE_LIMITING_RUNBOOK.md) |
| Rollback | [ROLLBACK_PROCEDURE.md](ROLLBACK_PROCEDURE.md) |
| Incidents | [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md), [DATABASE_INCIDENTS.md](../../docs/runbooks/DATABASE_INCIDENTS.md) |
| Web app | [frontend/DEPLOYMENT.md](../../frontend/DEPLOYMENT.md) |
| Patient app test build | [patient-app/docs/RELEASE.md](../../patient-app/docs/RELEASE.md) section 3.1 |

## 1. Values to supply

The last column says what the one-server setup already answers. Everything else is still missing.

| # | Value | Who | Needed for | One-server setup |
|---|---|---|---|---|
| 1 | Hosting provider for the API | Owner, with DevOps | #492 | One Hetzner server |
| 2 | Region, for every service and for backups | Owner, with Privacy | all | Germany. Backups stay on the same server: a copy elsewhere is still missing |
| 3 | Domain and who manages its DNS. The examples use `medora.health`: confirm that we own it | Owner | #491, #492, #493 | — |
| 4 | Monthly budget, and who gets the cost alert | Owner | all | — |
| 5 | PostgreSQL 19 provider and connection limits | Owner, Shamail, DevOps | #488, #57 | PostgreSQL 19 on the server. Limits are not set (#57) |
| 6 | Redis provider, and the job setup: broker or one scheduler | DevOps, Backend | #489, #138 | Redis on the server; one API instance with inline schedules. Decides nothing for production |
| 7 | Mail provider and sender address | Owner, DevOps | #491 | — |
| 8 | File storage provider and bucket, and where the virus scanner runs | DevOps | #490 | MinIO and ClamAV on the server |
| 9 | Secret store, and who may read it | DevOps, Security | all | Made on the server, readable by root only. A protected copy elsewhere is still missing |
| 10 | Backup retention, and how much data loss and downtime is acceptable in staging | Owner, Shamail | #488 | 7 nightly database backups. The accepted loss and downtime are not decided |
| 11 | Number of API instances, and the proxy in front of them | DevOps | `TRUST_PROXY`, `RATE_LIMIT_MAX_INSTANCES` | One API instance behind Caddy |
| 12 | Where logs, metrics and alerts go, and who receives them | DevOps | section 7 | No alerting |
| 13 | Operator, rollback owner and date for each run | Owner | section 8 | — |
| 14 | Tester list, and how long their data is kept | Owner, Privacy | #494 | — |

## 2. Choosing providers

For separate or later providers. The one-server setup needs only the server, the domain and the mail provider.

Compare at least two offers per row. Ask for a written price for the same size and region; no price is given here.

| Service | It must | Ask or test |
|---|---|---|
| **API host** | Run a container image (`backend/Dockerfile`, Node 24, non-root user, port from `PORT`). HTTPS with automatic renewal. Count a deploy as good only when `GET /api/v1/ready` answers 200; a single instance should keep its traffic afterwards, because `/ready` also answers 503 when only the mail relay is down. Allow uploads of 25 MB. Pass event streams without buffering. Mount a file (the database CA). Run a one-off command in the image. Go back to an earlier image | Does it suspend idle instances? That stops the job schedules. Which proxies add `X-Forwarded-For`? Is the container reachable without the proxy? It must not be |
| **PostgreSQL** | Version 19 and everything in [runbook section 14.1](../../docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md#141-check-before-choosing-a-provider) | `max_connections`; whether a pooler is forced on us (ADR-057); result of each statement in `harden-database.sql` |
| **Redis** | TLS with a verifiable certificate (`rediss://`), a password, no public access. Shared by all instances | Persistence, and an eviction setting that never drops queued jobs, if BullMQ is used. CI tests Redis 7 |
| **Mail (SMTP)** | A login, and port 465 or STARTTLS with a certificate that names the host | SPF, DKIM and DMARC on our domain; sending limits; can we see bounces? A sender separate from production |
| **File storage (S3)** | HTTPS with a certificate that phones and browsers trust, because downloads go there directly. Private bucket, encryption at rest | A key limited to one bucket (put, get, delete); path-style or not |
| **Virus scanner (clamd)** | Reachable by the API only. `StreamMaxLength` of 25 MB or more. Can download new signatures | Memory needed; how the age of the signatures is watched |
| **All** | Same region as the data; access for named people with two-factor sign-in | Data processing terms, sub-processors, cost of outgoing traffic, how to leave |

**Region.** Keep the API, database, Redis, files and backups together. Staging holds fictional data only, but choose a region that production
could also use, so that the rehearsal is real. Privacy decides which regions are allowed.

**Domain.** The web app and the API must share one registrable domain, for example `app.staging.<domain>` and `api.staging.<domain>`. The refresh
cookie is `SameSite=Strict` (`src/modules/auth/http/refresh-cookie.ts`), so sessions do not refresh across unrelated domains.

## 3. Environment variables

On the one server, `staging.sh` writes these settings itself from `site.env`; use the tables to check the result or to set up other hosts.

Names only; never write a value in Git, an issue or a chat. The source is `src/config/env.schema.ts`; `.env.example` explains each one.
With `APP_ENV=staging` the API applies the production rules plus stricter ones (ADR-056), and names the variable that is wrong.

### 3.1 The API does not start without these

| Variable | Rule in staging | Supplied by |
|---|---|---|
| `APP_ENV` | `staging`. Always set it: unset means development | DevOps |
| `DATABASE_URL` | The **restricted** role, not the owner. No TLS setting in the URL, no placeholder password | DevOps, Shamail |
| `DATABASE_SSL_MODE` | `verify-full` | DevOps |
| `DATABASE_SSL_CA_FILE` | Path to the CA file | DevOps |
| `DATABASE_TENANT_CONTEXT` | `true` | DevOps |
| `DATABASE_CONTEXT_KEY` | Generated secret; the same key is installed in the database | DevOps, Shamail |
| `REDIS_URL` | `rediss://…` | DevOps |
| `JWT_SECRET` | Generated secret, 32 characters or more | DevOps |
| `DATA_ENCRYPTION_KEY` | Generated secret, base64 of exactly 32 bytes. **If it is lost, encrypted data is lost** | DevOps |
| `COOKIE_DOMAIN` | A real host, not this machine | Owner (domain), DevOps |
| `APP_PUBLIC_URL` | `https://` address of the **web app**; mail links use it | Owner (domain), DevOps |
| `CORS_ORIGINS` | Exact `https://` origins, no `*` and no path | Owner (domain), DevOps |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | `https://` endpoint, not this machine | DevOps |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | A key for this bucket only | DevOps |
| `SMTP_HOST` | A real relay, not a test mailbox. Host name only | Owner (provider), DevOps |
| `SMTP_USER`, `SMTP_PASSWORD` | Both | DevOps |
| `SMTP_FROM` | Sender on our own domain | Owner (domain) |
| `CLAMAV_HOST` | Host name only | DevOps |
| `JOBS_DRIVER`, `JOBS_ENABLED`, `JOBS_INLINE_SINGLE_INSTANCE` | One supported combination: `PRODUCTION_SETUP.md` section 3.1. The defaults are refused | DevOps, Backend |

### 3.2 Set these too: the API starts without them, but works wrongly or less safely

| Variable | Why | Supplied by |
|---|---|---|
| `SMTP_PORT` | The default is 1025, for local tests. Use 465, or 587 with STARTTLS | DevOps |
| `S3_FORCE_PATH_STYLE` | The default `true` suits MinIO. Use what the provider needs | DevOps |
| `TRUST_PROXY` | Without it every client looks like the proxy. Check it before the next row | DevOps |
| `RATE_LIMIT_ENABLED` | `true`. **In staging only the assistants are limited without it** | DevOps |
| `PATIENT_APP_MINIMUM_VERSION` | The oldest patient app version still allowed to run, such as `1.4.0`; older apps are blocked. Unset, no version is blocked, and an app with a known fault cannot be stopped. A value that is not a version stops the API from starting. How to use it: `patient-app/docs/RELEASE.md` section 4.1 | Owner (version), DevOps |
| `METRICS_TOKEN` | Without it `GET /api/v1/metrics` answers 404 | DevOps |
| `RATE_LIMIT_MAX_INSTANCES` or `RATE_LIMIT_PROTECTED_FALLBACK` | With more than one instance. The choice is open (#100) | DevOps, Security |
| `DATABASE_POOL_MAX`, `DATABASE_STATEMENT_TIMEOUT_MS` and the other `DATABASE_*` limits | From the provider's connection limit (#57). The defaults work for a first start | Shamail, DevOps |
| `CLAMAV_PORT`, `CLAMAV_TIMEOUT_MS`, `PORT`, `LOG_LEVEL` | Only if the default does not fit | DevOps |

### 3.3 Leave unset or at the default

| Variable | Reason |
|---|---|
| `AI_PROVIDER`, `AI_API_KEY` | AI stays off (ADR-064). `AI_GATEWAY_*` and `AI_DOCTOR_MAX_CONCURRENT_GENERATIONS` then have no effect |
| `SMS_PROVIDER`, `SMS_API_KEY` | No SMS provider is chosen. `stub` is the default |
| `NODE_TLS_REJECT_UNAUTHORIZED` | `0` is refused |
| `AUDIT_PARTITION_DROP_ENABLED` | Off by owner decision (ADR-058) |
| `DATA_ENCRYPTION_KEY_PREVIOUS`, `DATA_ENCRYPTION_WRITE_FORMAT` | Only for a key rotation |
| `LINK_CODE_HMAC_SECRET` | Optional. Unset, it is derived from `JWT_SECRET` |
| `COMMUNICATION_GRANT_TTL_MINUTES`, `LINK_CODE_SPENT_RETENTION_DAYS` | Waiting for an owner or privacy decision. Without the first, message-access grants are refused |
| `SECURITY_STAFF_TWO_FACTOR_START` | Unset means staff two-factor is not mandatory. Set it only to the date the owner announced, on every instance: [STAFF_TWO_FACTOR.md](STAFF_TWO_FACTOR.md) |
| The other `SECURITY_*`, `MAINTENANCE_*`, `RETENTION_AUDIT_LOG_DAYS`, `DEAD_LETTER_RETENTION_DAYS`, `COMMUNICATION_REQUIRE_SECOND_ADMIN_APPROVAL`, `JWT_ACCESS_TTL`, `REFRESH_*`, `HOSPITAL_SCOPE_SHADOW_*`, the `RATE_LIMIT_*_MAX` and `RATE_LIMIT_*_WINDOW_SECONDS` values | The defaults are the documented values |

### 3.4 For the operator only, never in the API's environment

| Variable | Used by |
|---|---|
| `DATABASE_URL` of the **owner** role | `db:deploy`, `db:status` and the seeds, for that one command |
| `AUDIT_MAINTENANCE_DATABASE_URL` | The daily `npm run audit:retention` |
| `PGSSLMODE`, `PGSSLROOTCERT` | `psql`, `pg_dump`, the restore drill |
| `SHADOW_DATABASE_URL` | Development and CI only. Not used in staging |

`NODE_EXTRA_CA_CERTS` is read by Node itself. Set it for the API and the commands only if a service uses a private CA.

### 3.5 Web app and patient app

These are built into the app and public. No secret may go here.

| App | Values |
|---|---|
| Web | `VITE_API_BASE_URL` (ends in `/api/v1`), `VITE_APP_ENV=staging`, `VITE_ENABLE_MOCKS=false`, build command `npm run build`. `frontend/vercel.json` forces the demo build today, so a second deployment needs a small Frontend change (#493) |
| Patient app | Profile `preview` in `patient-app/eas.json`. Set `EXPO_PUBLIC_API_BASE_URL` in the EAS preview environment. Emergency numbers wait for Clinical (#499) |

## 4. Secrets

- Generate new secrets for staging. Never copy one from development, and never use a staging secret in production.
- `openssl rand -base64 32` for `DATA_ENCRYPTION_KEY` and `DATABASE_CONTEXT_KEY`; `openssl rand -base64 48` for `JWT_SECRET` and `METRICS_TOKEN`. Write them straight into the secret store.
- Only the API and named operators may read them, and each read is logged by the store.
- Keep a second, protected copy of `DATA_ENCRYPTION_KEY`. A database backup is useless for encrypted columns without it.
- A database dump **contains** the context signing key. Encrypt every backup.
- Rotation: `PRODUCTION_SETUP.md` section 2 and `DATABASE_ROLES.md` section 6. After a leak: `INCIDENT_RESPONSE.md` section 3.

## 5. Fictional data only

- No real patient, staff member or document, and no copy of a production database, not even a masked one.
- `npm run db:seed:staging` is the guarded command for it ([STAGING_SEED.md](STAGING_SEED.md), #525). It creates fictional hospitals, doctors, slots, patients and tester accounts.
- Do not run `npm run db:seed` in staging: its demo administrator would block `admin:bootstrap`.
- Tell testers in writing to enter invented data only. Tester email addresses are real personal data: keep the list outside Git.
- The web site must be marked as a test and closed to search engines (#493).

## 6. Backup and restore

1. Turn on the provider's daily backup and point-in-time recovery. Record how long they are kept.
2. Before testers start, take one logical backup and restore it into a **new** database with `prisma/ops/restore-drill.sh`. Keep `drill.log` and the time it took.
3. Do one point-in-time restore through the provider.
4. Check that the restored server still refuses a wrong CA and a wrong host name (#488).
5. Files in object storage are not in the database backup. Decide with DevOps whether staging needs them.

Production is planned for at most 24 hours of lost data and 4 hours of downtime (roadmap M38.2). Staging may accept less; the owner decides.

## 7. Monitoring

There is no monitoring backend today. The minimum before testers start:

| Watch | Source | Alert when |
|---|---|---|
| API is up | `GET /api/v1/health`, from outside | It does not answer |
| Dependencies | `GET /api/v1/ready` | It answers 503. The response names what is down |
| Errors and slow requests | `GET /api/v1/metrics` with `METRICS_TOKEN`; JSON logs | The error rate rises. Agree the threshold after the first week |
| Rate limits | `RATE_LIMITING_RUNBOOK.md` sections 4 and 5 | As listed there |
| Jobs and failed emails | Metrics, `GET /administration/jobs`, log events | A job stops, or a delivery is given up |
| Database | Backup runbook, section 9 | As listed there |
| Backups | Provider | One is missing or failed |
| Virus signatures | Scanner | They stop updating |
| Certificates and cost | Provider | 14 days before expiry; at the budget limit |

The numbers in the last row are suggestions. Mail reported as `up` only means that the relay can be reached; send a real message to be sure.

## 8. Deployment and verification, in order

On the one server, `staging.sh up` does the work of steps 2 to 10 and deploys the web app (step 13), `admin` does step 11, `seed` step 12, and
`restore-check` the restore of step 18. The checks in the last column are still yours, and so are all the other steps.

Each run needs the approval in #235. Record it with `audit-reports/TEMPLATE-235-deploy-run.md`. Stop at the first step that fails.

| # | Step | Pass when |
|---|---|---|
| 1 | Note the exact `main` commit; use it for every step | CI is green on that commit |
| 2 | Create the services of section 2. Close public access | Wrong CA and wrong host are refused |
| 3 | Create the owner role and an empty database. `ALTER DATABASE … SET timezone = 'UTC'` (runbook sections 4 and 12) | `SHOW TimeZone` gives UTC |
| 4 | As the owner, from a checkout, with `APP_ENV=staging` and the TLS variables: `npm run db:deploy`, then `npm run db:status` (`PRODUCTION_SETUP.md` section 5) | Nothing pending or failed |
| 5 | In `prisma/roles/`: `provision-runtime-role.sql`, `provision-audit-maintenance-role.sql`, `harden-database.sql`. Then the timeouts and passwords of the roles (runbook section 4, steps 6 and 7) | No error, or a gap that Security accepted in writing |
| 6 | `prisma/roles/provision-context-key.sql` with the staging key | It prints the key id |
| 7 | `prisma/ops/preflight.sql` with `-v target_major=19`, and `prisma/roles/verify-patient-scope-deploy.sh post` | Exit 0 for both |
| 8 | `npm run db:seed:production` (reference data, no accounts) | Exit 0 |
| 9 | Build the image from the noted commit. Start **one** instance with the restricted role | It starts, with no unexplained warning. The key id in the log is the one from step 6 |
| 10 | `GET /api/v1/health` and `GET /api/v1/ready` through the public address | 200 for both; `db`, `redis`, `storage` and `mail` are `up` |
| 11 | `npm run admin:bootstrap -- --email <address> --confirm` inside the image | The mail arrives and the administrator signs in with a second factor |
| 12 | Fictional data with `npm run db:seed:staging` | Two hospitals, slots and testers exist |
| 13 | Deploy the web app, then the preview build of the patient app | Mail links open the staging web app, with no sample data |
| 14 | Proxy and limits: `RATE_LIMITING_RUNBOOK.md` section 7 | 429 with `Retry-After`; a second network is not affected |
| 15 | Files: upload a clean file and the harmless EICAR test file | The first can be downloaded after its scan; the second never |
| 16 | Isolation, with fictional accounts: staff and patients of hospital A look for data of hospital B | Nothing is shown or changed |
| 17 | Jobs: book, and wait for the notice and the email. Restart the API during a job. Then add the other instances | Everything arrives once |
| 18 | Backup and restore (section 6), then a rollback to the earlier image | Both done, times recorded |
| 19 | Stop Redis for a short time, then start it | `ready` answers 503, then 200 again |

If a migration fails, follow section 7 of the backup runbook. For the application, see section 3 of the rollback procedure.

## 9. Go or no-go

All must be true before the first tester signs in.

- [ ] The owner approved this run, its date, the operator and the rollback owner.
- [ ] Every value in section 1 is known.
- [ ] Shamail approved the database setup. Security accepted any hardening gap.
- [ ] Steps 1 to 19 passed, and the run record is attached to #235.
- [ ] A backup was restored successfully.
- [ ] Alerts reach a named person.
- [ ] Only fictional data is present. AI is off.
- [ ] No secret is in Git, an issue, a log or a chat.
- [ ] Testers know that it is a test system and whom to contact.

**No-go:** the API runs as the database owner, a cross-hospital check fails, any TLS check is switched off, or there is no tested restore.

A successful staging run does not approve production.
