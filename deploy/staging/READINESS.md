# Staging readiness, 2026-12-31

**Not ready.** Nothing is hosted. The owner approved preparing staging on 2026-12-30, but has **not** authorized starting the server. Checked at `main` `9dc9acb`.
A check marked _local_ ran on a disposable copy of this setup with fictional data. It proves nothing about a real server.

## Checked

| Item | How |
|---|---|
| Setup scripts, database hardening, HTTPS routing, sign-in, booking, uploads, hospital isolation | Local |
| Seed after testers register, repeated, and on a partly filled database | Local, and tests in `backend/test/staging-seed.e2e-spec.ts` |
| Fictional doctors with working reset mail (`doctor-mail`) | Local, and the same tests |
| A backup restores and matches (`restore-check`) | Local |
| Rebuild from nothing but `/etc/medora-staging` and one nightly backup | Local: same accounts, slots and audit entries |

A later change to `deploy/staging/` alone does not run those tests: the CI path filter has no entry for the folder. Run them by hand until it has.

## Open before the server is created

| Item | State |
|---|---|
| Owner's go-ahead to start the server | Not given |
| Independent human review | None. See below |
| Domain and DNS access | No domain named |
| Mail provider | No account or sender domain. Only a local mail server was used, on 587 with STARTTLS |
| Hetzner account | Not confirmed |

## Open before testers are invited

| Item | State |
|---|---|
| Real certificates, live virus signatures, `cloud-init.yaml`, real mail delivery | Can only be checked on the server |
| Backup away from the server | None. Recommended: Hetzner Backups plus your own copy of `/etc/medora-staging` |
| Downtime alerts | No monitor exists |
| Visible staging label in the web app | None: `VITE_APP_ENV` does not reach the screen. Frontend change (#493). Mails show it through `SMTP_FROM` |
| Doctor mailboxes | The four addresses and a project inbox do not exist |
| Connection limit | Decision below |

## Database connection limits (#57): recommendation for staging

**Nothing here is applied, and nothing here is a production value.** The Database Lead and the owner decide. The method is the one in ADR-057.

| Input | Staging value |
|---|---|
| `max_connections` | 100 (PostgreSQL default, read from the running container) |
| Reserved for superusers | 3 |
| API processes, and extra ones during a deploy | 1 and 0: one container, jobs inside it, stopped before its replacement starts |
| Pool of each process | 10 (`DATABASE_POOL_MAX` is unset) |
| Migrations, backup, administration, one owner-role command | 2, 1, 5, 10 |
| Headroom | 1.2 (assumed; an owner decision) |

- Most the API's role could be given: `floor(100 / 1.2) - 3 - 2 - 1 - 5 - 10 = 62`.
- Most it needs: API 10 + `admin` command 10 + re-encryption command 14 = **34**.

Measured locally, about 150 requests a second on one machine, all answered 200:

| Load | API role connections, highest seen | Busy at once |
|---|---|---|
| 20 parallel requests | 10 | 7 |
| 64 parallel requests | 10 | 8 |
| 20 parallel, with a seed, a backup and an `admin` command, and a limit of 40 | 11 | 8 |

Staging expects a handful of testers, far below this.

| Setting | Recommendation for staging | What it means |
|---|---|---|
| Pool size | Keep 10 | Enough at many times the expected load. More would not help: requests waited for the processor, not for a connection |
| `medora_app` `CONNECTION LIMIT` | **40** | Above the 34 needed, below the 62 available. A runaway API then gets a retryable 503 and leaves room for migrations, backups and administration. Raise it before adding a second API process |
| `statement_timeout` for the role | None yet | Earlier evidence in #57 is against a global one, and staging is where slow queries can be found. Decide after `pg_stat_statements` has real use |
| `lock_timeout` for the role | None. Migrations already use 5 s | A migration gives up instead of blocking the API |
| Idle in a transaction | Keep 60 s, already set on the role and in the pool | Frees a leaked transaction |
| Pooler | None | One process does not need one |

If accepted, it is one line in `staging.sh` beside the 60 s setting: `ALTER ROLE medora_app CONNECTION LIMIT 40;`. These numbers hold for this one
server only. Production needs its own inputs, so #57 stays open.

## Reviews of the merged pull requests

#522, #523, #524 and #525 were each reviewed by separate **AI agents** before the merge. **No human has reviewed them**, and GitHub records no
review on any. #564, this setup, was merged with **no recorded review by anyone**. An AI review does not replace the independent human review
that `CLAUDE.md` asks for.

What a person should read first:

| Pull request | Area | Question |
|---|---|---|
| #522 | `prisma/roles/harden-database.sql`, `prisma/ops/preflight.sql` | Are the privileges taken away and left right for every role? For someone who knows PostgreSQL |
| #522 | `access-token.guard.ts`, `authorization.guard.ts`, `database-busy.interceptor.ts` | Does a database that is out of connections always give 503, and never let a request through? |
| #523 | `src/shared/mail/smtp.mailer.ts` | Is mail never sent without a verified certificate? Are the time limits right, given that giving up late can send a mail twice? |
| #524 | `src/config/env.ts` | Can any production start slip past the `APP_ENV` check? Do all real start commands set it? |
| #525 | `prisma/seed/staging-guard.ts`, `removeStagingTester` in `staging.ts` | Can the seed ever run on real data? Can removing a tester delete anyone else's? |
| #564 | `staging.sh`, `compose.yaml`, `Caddyfile`, `pg_hba.conf` | Secrets, published ports, storage access rules, backup encryption, database logins |
