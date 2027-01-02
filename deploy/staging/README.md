# Staging on one server

What to prepare, who supplies it and the full list of checks: [`backend/docs/STAGING_PREPARATION.md`](../../backend/docs/STAGING_PREPARATION.md).

Staging only, **fictional data only**. Nothing here is for production, and a working staging does not approve a production release.

Prerequisites that are still open, and the evidence for the rest: [`READINESS.md`](READINESS.md). **Do not create the server until the owner says so.**

On 2026-12-30 the owner approved preparing staging and chose one Hetzner server in Germany. Everything runs on it in containers:
Caddy (HTTPS, the web app, the proxy), the API, PostgreSQL 19, Redis, file storage (MinIO) and the virus scanner (ClamAV).
Only ports 80 and 443 are published. The Vercel demo is not touched.

## Before you start

| Needed | Detail |
|---|---|
| Code | #522, #523, #524 and #525: merged on 2026-12-30. Use `main` |
| Server | See below |
| DNS | See below |
| Mail | A provider's SMTP login on port **587**, and a sender domain verified there. See _Mail_ |

**Server.** Hetzner Cloud, Falkenstein or Nuremberg, one server of **x86** type (not Arm) with 4 vCPU, **8 GB** of memory and 80 GB of disk or more:
CX33 if it is in stock, otherwise CPX32. Image **Ubuntu 24.04**. Public IPv4 **on**, IPv6 off. Your SSH key selected. No Volume: everything is on the
server's own disk, and Hetzner's backups leave Volumes out. Backups **on**. `cloud-init.yaml` opens ports 22, 80 and 443 in the server's own firewall;
if you add a Hetzner firewall too, allow TCP 22 (from your address only, if it is fixed), TCP 80, TCP 443 and UDP 443.

**DNS**, for `STAGING_DOMAIN=staging.example.com` and the server's address `203.0.113.10`:

| Type | Name | Value | Why |
|---|---|---|---|
| A | `app.staging.example.com` | `203.0.113.10` | web app |
| A | `api.staging.example.com` | `203.0.113.10` | API |
| A | `files.staging.example.com` | `203.0.113.10` | signed downloads |
| TXT, CNAME | as the mail provider shows them | | SPF and DKIM of the sender domain |
| TXT | `_dmarc.` + sender domain | `v=DMARC1; p=none; rua=mailto:<your address>` | DMARC; tighten it later |
| MX | domain of the doctor mailboxes | as the forwarding service shows them | only for _Doctor accounts_ |

No **AAAA** record: IPv6 visitors would share one address, and so one sign-in limit. If the domain has **CAA** records, they must allow
`letsencrypt.org`. If DNS is at Cloudflare, set the three A records to "DNS only": behind its proxy every visitor would share a few addresses.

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
   ./staging.sh doctor-mail <domain>      # optional; see Doctor accounts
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
| New appointment slots after 14 days | `./staging.sh seed --accept-tester-rows` |
| Add testers | `./staging.sh seed /root/more.txt --accept-tester-rows` |
| Remove a tester the seed created | `./staging.sh remove-tester usr_staging_t_<id>` |
| Set the oldest allowed patient app version, or the announced staff two-factor date | Fill in the optional line in `site.env`, then `./staging.sh up`. An edit of `api.env` is lost: every run writes that file again |

## Fictional data after testers have signed up

The seed stops when it finds accounts or records it did not create, because they could be real people's. A tester who registers in the app
creates exactly that. When the seed stops, read the counts it prints. If testers explain all of them, add `--accept-tester-rows`.

- It adds missing slots for the next 14 days, missing fictional records, and new testers. It never changes or deletes a row that exists.
- Slots that are booked, withdrawn or already there stay as they are, so running it twice adds nothing the second time.
- An address whose owner already registered in the app cannot be added as a tester: the whole run stops and names the line. Leave it out.
- The option does not lift the first-run check: a database this seed never filled is still refused if it holds anyone's data.

## Doctor accounts

The four fictional doctors start with `.test` addresses, which no mail can reach. No password exists for them, so nobody can sign in as one yet.

1. In the staging domain (`STAGING_DOMAIN`), create four addresses that forward to **one inbox the project owns**:
   `staging-doctor-1@`, `-2@`, `-3@` and `-4@`. Never a personal address, and never a real clinician's. At Cloudflare Email Routing,
   a subdomain needs the four addresses written out; its catch-all works on the main domain only.
2. `./staging.sh doctor-mail <that domain>` moves the four doctors to those addresses. It refuses any other domain, so a doctor cannot be
   pointed at a stranger. It sets no password and prints none.
3. Whoever tests as a doctor chooses _Forgot password_ in the web app, opens the link in the project inbox and sets a password.

| Doctor | Hospital | Field |
|---|---|---|
| `staging-doctor-1` Alder, `staging-doctor-2` Birch | Staging North | Internal Medicine, Cardiology |
| `staging-doctor-3` Cedar, `staging-doctor-4` Dogwood | Staging South | Endocrinology, Neurology |

| Problem | What to do |
|---|---|
| Password forgotten, or a tester leaves | _Forgot password_ again. It ends every session of that doctor. A new mail at most every 30 seconds; a link works for one hour |
| The inbox is lost or someone else can read it | Forward the addresses elsewhere, run `doctor-mail` again (it cancels links already mailed), then reset all four passwords |
| Two-step sign-in was turned on and its codes are lost | No recovery on staging except its recovery codes. Do not turn it on for these shared accounts |
| The domain changes | Run `doctor-mail` again with the new one |

Keep the passwords in a password manager, not in Git, an issue or a chat. Tester (patient) accounts recover the same way, through their own address.

## Mail

- Use port **587**. Hetzner blocks 25 and 465 on new accounts. The API refuses a mail server without a valid certificate.
- **Turn link tracking off** at the provider, or choose one that lets you. Tracking rewrites every link, so password reset links would pass through,
  and stay in, the provider's click log. Check it on the first mail: the link must start with `https://app.<your staging domain>/`.
- Restrict the login to sending, if the provider can.
- Some providers hold a new account back until they have reviewed it, or send only to your own domain until then.

## Backups and restore

| Copy | Holds | Where |
|---|---|---|
| Nightly, after `./staging.sh schedule` | the database, encrypted; the last 7 | on the server only |
| Hetzner Backups, once turned on (20% of the server price, 7 daily copies) | the whole disk: database, uploaded files, secrets | at Hetzner, away from the server |
| `/etc/medora-staging/`, copied once by you | domain, mail login, every key | your own encrypted storage |

Without the third, a nightly backup cannot be opened. Hetzner's copy is taken while the server runs, so its database is as after a power cut.
PostgreSQL is made to recover from that, but try it once on staging before you rely on it.

`./staging.sh restore-check` proves that the newest backup restores and matches. **If the server is lost** and only a nightly backup is left:

1. Create a new server and point DNS at it, as in _First installation_. Put your copy of `/etc/medora-staging/` back, without `release` and
   `release.previous`, and the backup at `/root/medora.dump.enc`. Check out the commit that was running.
2. `./staging.sh up`. It creates an empty staging with the old keys.
3. Replace the empty database, then run `up` again to repeat the hardening and the checks:

   ```bash
   (
   set -euo pipefail
   PG=medora-staging-postgres-1
   # Fails here, before anything is dropped, if the key and the backup do not belong together.
   openssl enc -d -aes-256-cbc -pbkdf2 -pass file:/etc/medora-staging/secrets/backup-key -in /root/medora.dump.enc |
     docker exec -i -u postgres $PG pg_restore --list > /dev/null
   docker stop medora-staging-api-1
   docker exec -u postgres $PG psql -v ON_ERROR_STOP=1 -c 'DROP DATABASE medora' \
     -c "CREATE DATABASE medora OWNER medora_owner TEMPLATE template0 ENCODING 'UTF8'"
   openssl enc -d -aes-256-cbc -pbkdf2 -pass file:/etc/medora-staging/secrets/backup-key -in /root/medora.dump.enc |
     docker exec -i -u postgres -e PGTZ=UTC $PG pg_restore --exit-on-error --single-transaction -d medora
   ./staging.sh up
   )
   ```

Uploaded files are not in the nightly backup. After this restore their entries exist but the files do not.

## Alerts

Nothing on the server can report that the server is down, so an outside monitor has to. Any service that requests an address every five minutes
and sends mail will do:

| Address | Healthy | Means |
|---|---|---|
| `https://api.<staging domain>/api/v1/ready` | 200 | API, database, Redis, storage and mail login work. 503 names the part that does not |
| `https://app.<staging domain>/` | 200 | web app and certificate work |

Send alerts to an address that does not depend on this server. A failed nightly backup is only in `/var/log/medora-staging-backup.log`; look there weekly.

## Choices to know about

- **Jobs:** one API instance with inline schedules (option b of `PRODUCTION_SETUP.md` section 3.1). It decides nothing about #138 for production.
- **Database limits:** no connection limit or statement timeout for the API's role. #57 is still open, and the preflight prints a warning for each.
  The recommendation for staging is in [`READINESS.md`](READINESS.md); it is not applied.
- **Traffic when unhealthy:** a deploy counts as good only when `/api/v1/ready` answers 200. Later on, Caddy keeps sending traffic while a
  dependency is down, because there is no second instance and one slow mail provider would otherwise take everything offline.
- **Certificates between containers** come from a private authority made on the server, last 825 days and are renewed by `up` in their last 30 days.
  Restart `postgres` and `redis` after a renewal.
- **AI and SMS** are off.

## Not covered

- **The nightly backup stays on the server**, without uploaded files. See _Backups and restore_.
- **No alerting is set up.** See _Alerts_, and #150 for the platform. Run `./staging.sh health` by hand until a route is chosen.
- **No test banner** in the web app. It is closed to search engines, but #493 also asks for a visible mark. That is a frontend change, for its own pull request.
- **The disk is not encrypted** by this setup. Files are encrypted by the storage service, with a key on the same server.
