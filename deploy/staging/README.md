# Staging on one server

What to prepare, who supplies it and the full list of checks: [`backend/docs/STAGING_PREPARATION.md`](../../backend/docs/STAGING_PREPARATION.md).

Staging only, **fictional data only**. Nothing here is for production, and a working staging does not approve a production release.

The owner approved starting staging on 2026-12-30 and chose one Hetzner server in Germany. Everything runs on it in containers:
Caddy (HTTPS, the web app, the proxy), the API, PostgreSQL 19, Redis, file storage (MinIO) and the virus scanner (ClamAV).
Only ports 80 and 443 are published. The Vercel demo is not touched.

## Before you start

| Needed | Detail |
|---|---|
| Code | #522, #523, #524 and #525: merged on 2026-12-30. Use `main` |
| Server | Ubuntu 24.04, x86, 8 GB of memory or more, 80 GB of disk, an SSH key |
| Domain | Three DNS **A** records to the server: `app.`, `api.` and `files.` in front of your staging name. No AAAA record: IPv6 visitors would share one address, and so one sign-in limit |
| Mail | A provider's SMTP login (port 465 or 587) and a sender domain verified there with SPF, DKIM and DMARC |

## First installation

1. Create the server and paste [`cloud-init.yaml`](cloud-init.yaml) into **User data**. It holds no secret. Wait about five minutes.
2. Create the DNS records. Certificates cannot be issued before they work.
3. On the server, as root:

   ```bash
   cloud-init status --wait
   nano /etc/medora-staging/site.env      # domain, contact address, mail login
   cd /opt/medora/deploy/staging
   ./staging.sh up                        # builds, migrates, hardens, checks, starts
   ./staging.sh admin you@your-domain     # mails the first administrator an invitation
   ./staging.sh seed /root/testers.txt    # fictional data; one tester address per line
   ./staging.sh restore-check             # proves that a backup restores
   ./staging.sh schedule                  # nightly backup
   ```

**`up` needs the reference of the signed clinical decision on critical laboratory results** (`CRITICAL_ROUTING_CLINICAL_APPROVAL` in
`site.env`, ADR-065), here as in production. There is none today: **PENDING CLINICAL APPROVAL**. Until there is, `up` stops before it
builds or changes anything, and a release that already runs goes on as it is, with its backups.

`up` stops at the first failed step and is safe to run again. The other secrets are generated on the server, in
`/etc/medora-staging/secrets/`, and are never printed. Never paste them, or `site.env`, into Git, an issue or a chat.

Keep a protected copy of `/etc/medora-staging/secrets/` away from the server. Without it, backups and encrypted columns cannot be read.

## Later

| Task | Command |
|---|---|
| Deploy a newer `main` | `git pull --ff-only && ./staging.sh up` (backs up first) |
| Go back to the previous release | `./staging.sh rollback`. The database keeps its migrations |
| Is it running? | `./staging.sh status` |
| Is anything wrong (backup age, locks, connections, audit partitions)? | `./staging.sh health`. Exit 1 means yes: [`ALERTS.md`](../../docs/runbooks/ALERTS.md) |
| Read logs or metrics | `./staging.sh logs api`, `./staging.sh metrics` |
| New appointment slots after 14 days | `./staging.sh seed` |
| Set the oldest allowed patient app version, or the announced staff two-factor date | Fill in the optional line in `site.env`, then `./staging.sh up`. An edit of `api.env` is lost: every run writes that file again |

## Choices to know about

- **Jobs:** one API instance with inline schedules (option b of `PRODUCTION_SETUP.md` section 3.1). It decides nothing about #138 for production.
- **Database limits:** no connection limit or statement timeout for the API's role. #57 is still open, and the preflight prints a warning for each.
- **Traffic when unhealthy:** a deploy counts as good only when `/api/v1/ready` answers 200. Later on, Caddy keeps sending traffic while a
  dependency is down, because there is no second instance and one slow mail provider would otherwise take everything offline.
- **Certificates between containers** come from a private authority made on the server, last 825 days and are renewed by `up` in their last 30 days.
  Restart `postgres` and `redis` after a renewal.
- **AI and SMS** are off.

## Not covered

- **Backups stay on the server.** Losing it loses them. Turn on Hetzner's own backups or copy `/var/backups/medora-staging` elsewhere.
  Uploaded files are not in the nightly backup.
- **No alerting.** Nothing tells a person when staging is down (#150). Run `./staging.sh health` by hand until a route is chosen.
- **No test banner** in the web app. It is closed to search engines, but #493 also asks for a visible mark. That is a frontend change, for its own pull request.
- **The disk is not encrypted** by this setup. Files are encrypted by the storage service, with a key on the same server.
