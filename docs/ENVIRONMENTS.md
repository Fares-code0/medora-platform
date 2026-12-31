# Environments and releases (#149)

**Status, 2026-12-31.** A description of what the repository contains. It starts, approves and changes nothing. "Not named" means that the owner
has not named anybody yet.

## 1. The environments

| | Local | CI | Web demo | Staging | Production |
|---|---|---|---|---|---|
| Purpose | Development | Tests of every change | Shows the web app | Rehearsal with testers | Real patients |
| Runs | `backend/docker-compose.yml` | GitHub Actions | Vercel | One server: [`deploy/staging/`](../deploy/staging/README.md) | **Does not exist** |
| State | In use | In use | Configured in `frontend/vercel.json` | Prepared; no run is recorded | No provider, no approval |
| Backend | Yes | Yes | **None.** The browser holds invented data | API, PostgreSQL 19, Redis, MinIO, ClamAV | Not designed |
| Data | Invented | Invented | Invented | Invented only | — |
| `APP_ENV` / `VITE_APP_ENV` | `development` | `test` | `staging`, with mocks on | `staging` | `production` |
| Secrets | `.env`, never committed | Throwaway values | None | Made on the server | Secret store: not chosen |
| Who operates it | Each developer | DevOps | Not named | Not named | Not named |

Staging and production never share a secret, a database, a bucket or a mail login. The API refuses to start in staging or production with
placeholder secrets, without verified TLS, or with a database role that can bypass the hospital checks
([`PRODUCTION_SETUP.md`](../backend/docs/PRODUCTION_SETUP.md)).

The patient app is built with EAS: profile `preview` for testers, `production` for the stores ([`RELEASE.md`](../patient-app/docs/RELEASE.md)).

## 2. What happens when a pull request is merged into `main`

| What | Automatic? |
|---|---|
| CI runs on `main` | Yes |
| **The Vercel web demo is rebuilt and published, if a file under `frontend/` changed** | **Yes.** `frontend/vercel.json` allows it for `main`; `frontend/scripts/vercel-ignore-build.sh` skips it when `frontend/` did not change |
| Staging, production, any database migration, the patient app | No. Each is started by hand, with its own approval |

So **merging a change under `frontend/` is also a publication of the demo.** Whoever merges decides both. No document in this repository records an
approval for that publication as such. The demo has invented data and no backend, but it is public to whoever can open its address.
`frontend/vercel.json` lists more branches that may deploy than [`frontend/DEPLOYMENT.md`](../frontend/DEPLOYMENT.md) describes; the file is what counts.

To merge without publishing, `deploymentEnabled` for `main` must be turned off first. That is the owner's decision.

## 3. Before a release

| Gate | Where |
|---|---|
| CI is green on the exact commit, and an independent person reviewed it | `CLAUDE.md`, "Merge policy". GitHub does not enforce it (#315) |
| Migrations: safe order, no blocking rewrite, tested on a copy | [`MIGRATION_RISK_POLICY.md`](../backend/docs/MIGRATION_RISK_POLICY.md) |
| A fresh backup that was restored successfully | [Backup runbook](multi-hospital/BACKUP_RESTORE_RUNBOOK.md) sections 2 to 6 |
| `preflight.sql` and `verify-patient-scope-deploy.sh` pass | [`DATABASE_ROLES.md`](multi-hospital/DATABASE_ROLES.md) section 5 |
| Staging passed first, on the same commit | [`STAGING_PREPARATION.md`](../backend/docs/STAGING_PREPARATION.md) sections 8 and 9 |
| The owner approved this deployment, by name and date | Issue #235 |

## 4. After a release: smoke test

With invented accounts only. In production, who may do this and with which account is not decided.

1. `GET /api/v1/health` and `GET /api/v1/ready` answer 200, with `db`, `redis`, `storage` and `mail` as `up`.
2. An administrator and a doctor sign in; a patient signs in on a phone.
3. A doctor opens a patient of the own hospital. The same doctor gets nothing for a patient of another hospital.
4. A test appointment is booked and cancelled, and the notice arrives.
5. A file is uploaded, scanned and downloaded.
6. No new error, dead letter or alert ([`ALERTS.md`](runbooks/ALERTS.md)).

## 5. When to go back

Go back to the earlier image, without waiting for the cause, when one of these is true after a release:

- a person can see or change data of another hospital: stop the service first, then follow [`INCIDENT_RESPONSE.md`](../backend/docs/INCIDENT_RESPONSE.md);
- people cannot sign in, or `ready` stays 503 because of the release;
- clinical data is written wrongly or lost;
- a step of the smoke test fails and no fix is ready.

First check that the earlier image works with the migrated schema: [`ROLLBACK_PROCEDURE.md`](../backend/docs/ROLLBACK_PROCEDURE.md). Migrations are not undone.
An error-rate limit is not set yet: agree it after the first week of staging.

## 6. Still open

- The owner: names for the "not named" rows, the production provider, region and budget, and whether a merge may keep publishing the demo.
- DevOps: a real run of `deploy/staging`, with a rollback, recorded with `audit-reports/TEMPLATE-235-deploy-run.md`.
