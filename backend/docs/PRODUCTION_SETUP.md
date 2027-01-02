# Production setup — database, first administrator, credential rotation

**Scope.** What a new production deployment of the backend needs, in order, before anyone
can sign in, and which credentials must be rotated and how. RM **M38.4**.

> **Nothing in this file has been run against a production environment.** Every command
> below was verified against a freshly created, empty PostgreSQL 16 database on
> 2026-10-30 (`test/admin-bootstrap.e2e-spec.ts`, plus the compiled command run by
> hand — see *Evidence*). Running it in production needs the owner's authorization and a
> production environment, neither of which this repository has.

---

## 1. Order of operations

| # | Step | Command | Where it runs |
|---|---|---|---|
| 1 | Apply migrations | `npm run db:deploy` | A checkout with dev dependencies (the CI job or an operator machine), `DATABASE_URL` → production |
| 2 | Reference data | `npm run db:seed:production` | Same, with the deployment's `REDIS_URL` too: the seed invalidates the API's reference-data caches on exit and **exits 1 if it cannot** (RM M31.1, `docs/CACHING.md`) |
| 3 | Start the API | `node dist/main.js` (the image's `CMD`) | The production image. It sets only `NODE_ENV=production`, so the deployment must set `APP_ENV`: with `NODE_ENV=production` the API and the CLI commands refuse to start when `APP_ENV` is missing, and always when it is not a known value (#398). Boot refuses `APP_ENV=production` without `CLAMAV_HOST`: a clamd the API can reach on `CLAMAV_PORT` (3310), whose `StreamMaxLength` is at least 25 MB (the largest upload limit). Without one no upload could ever be downloaded (M25.3, `docs/EXTERNAL_INTEGRATIONS.md`). Boot also refuses `JOBS_ENABLED=true` with `JOBS_DRIVER=inline` unless `JOBS_INLINE_SINGLE_INSTANCE=true` is declared: see §3.1 |
| 4 | First administrator | `npm run admin:bootstrap -- --email <address> --confirm` | Anywhere with the deployment's full environment and the build — inside the production image is the intended place |
| 5 | The invitee completes it | Opens the link, sets a password, enrols an authenticator app, signs in | Their browser |

Steps 1 and 2 need `prisma/`, which the production image does not contain (`Dockerfile`
copies `dist/`, `node_modules/` and `package.json` only). That is the existing arrangement
for migrations, not something this file introduces.

### Releasing the changes of 2026-12-31 to an environment that already runs

This order matters once, for the first release that contains the migrations `20261231010000` to `20261231110500`:

1. Give patient app testers the new build ([RELEASE.md](../../patient-app/docs/RELEASE.md) §4.1). Older builds refuse `bloodType: null`.
2. In the days before, count the critical laboratory results that nobody has reviewed, per hospital, as the owner (ADR-065). The new
   API raises each of them again for the patient's doctors of today who were not told, at most 100 in 5 minutes, and once
   for the Hospital Admins where there is no such doctor; after that they get one summary a day per hospital. A hospital with neither is
   named to the Platform Admins. Have a long list reviewed first: nobody can once traffic has stopped.

   ```sql
   SELECT h.public_id, count(*) FROM lab_orders o JOIN hospitals h ON h.id = o.hospital_id
    WHERE o.has_critical_result AND o.deleted_at IS NULL
      AND (o.reviewed_at IS NULL OR EXISTS (
        SELECT 1 FROM lab_results r WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL
           AND r.flag IN ('critical-low', 'critical-high') AND r.resulted_at > o.reviewed_at))
    GROUP BY 1 ORDER BY 2 DESC;
   ```

   Count, too, the care assignments that an earlier version left open when a doctor moved away. Nothing ends them by itself. They give
   neither alerts nor messages, but a doctor who came back has those patients on their lists. To end one, a Hospital Admin
   assigns the doctor anew, and then ends that.

   ```sql
   SELECT h.public_id, a.role, count(*) FROM patient_doctor_assignments a
     JOIN doctor_employments e ON e.id = a.doctor_employment_id JOIN hospitals h ON h.id = a.hospital_id
    WHERE a.revoked_at IS NULL AND e.ended_at IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC;
   ```

3. Stop all traffic and the background jobs, staff traffic too. After `20261231100000` an earlier API cannot change a patient's status or removal, and an earlier API shows patients an empty lab list on the new database ([ROLLBACK_PROCEDURE.md](ROLLBACK_PROCEDURE.md) §3).
4. `npm run db:deploy`, then `npm run db:seed:production`.
5. **Mandatory:** `psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f prisma/ops/rows-without-hospital.sql`, as the owner. It fails while an
   older chronic condition, emergency contact, conversation between colleagues or medical note waits for a decision. Those are kept but **shown to no
   hospital, so a diagnosis or a contact is missing from the chart**, and `db:deploy` does not say so. Decide each, before you open
   traffic ([LEGACY_RECORDS.md](../../docs/multi-hospital/LEGACY_RECORDS.md)). Do this first on a restored copy, so that
   the list is known and decided before the day.
   **Release blocker, not corrected yet:** for older chronic conditions and emergency contacts this step does not find a row that the migration
   gave to the wrong hospital ([LEGACY_RECORDS.md](../../docs/multi-hospital/LEGACY_RECORDS.md#not-corrected-yet-a-release-blocker)).
6. Start the new API on every instance, and release the web application with it: an earlier one cannot show a patient whose risk is
   not assessed. Boot refuses `APP_ENV=production` and `APP_ENV=staging` without `CRITICAL_ROUTING_CLINICAL_APPROVAL`, or with a word in its place
   (`none`, `PENDING`, `test`). It is the reference of the signed decision on whom a critical
   laboratory result goes to (ADR-065). **PENDING CLINICAL APPROVAL: there is none today, and nobody may make one up to get past it.**
7. Run the patient-scope check ([DATABASE_ROLES.md](../../docs/multi-hospital/DATABASE_ROLES.md), steps 13 and 14).
8. Open traffic.
9. Later, and only when no earlier build will serve again: encrypt the insurance numbers (§2.2). Its last step cannot be undone.

Rotate `DATA_ENCRYPTION_KEY` (§2.1) only with this build or a later one: an earlier build does not know the insurance numbers.

### Building the image (#135)

From the repository root, on a clean checkout:

```bash
docker build -t medora-backend:<tag> backend
```

- The deps stage copies `package.json`, `package-lock.json`, `prisma.config.ts` and
  `prisma/schema/` before `npm ci`, because `npm ci` runs `postinstall: prisma generate`.
  Before #135 the schema was missing there and the build failed on every clean machine.
- The build stage runs `npx prisma generate` again after copying the source: the client is
  generated into `src/generated/prisma` (gitignored, and excluded by `.dockerignore`), not
  into `node_modules`, so the deps stage's copy never reached `nest build`.
- Node 24 (`node:24-alpine`), the lockfile (`npm ci`), and a non-root `node` user at
  runtime. The runtime stage holds `dist/`, production `node_modules/` and `package.json`
  only: no `prisma/`, no dev dependencies, and building or starting the image never runs a
  migration.
- CI builds and starts the image in the `backend-image` job of `.github/workflows/ci.yml`
  against a disposable, separately migrated PostgreSQL 16 and checks liveness, the user and
  the absence of `prisma/` and dev dependencies.
- Verified 2026-12-04 from a clean `git archive` export: the build succeeds; started with
  `APP_ENV=staging` against a disposable migrated PostgreSQL 16, Redis, MinIO and MailHog,
  `GET /api/v1/ready` answered 200 (`db`, `redis`, `storage`, `mail` up) and the image's
  `HEALTHCHECK` reported `healthy`.

### Node.js runtime: 24

Node 24 is the baseline for the image, CI and `engines` in all three packages (owner-approved;
it replaces Node 20, which is past its end of life). `file-type@22` and
`@prisma/streams-local` declare `node >=22`, so Node 20 no longer satisfies the lockfile.

**Operator checklist**

1. Rebuild the image from this revision and deploy it to staging first. Check
   `node -v` in the container (24.x), `GET /api/v1/health` and `GET /api/v1/ready` (200).
2. Move every machine that runs `db:deploy`, the seeds or `admin:bootstrap` from a checkout to
   Node 24, then run a fresh `npm ci` there. Do not reuse a `node_modules` from another major.
3. If anything runs `node dist/main.js` outside the image, upgrade that host as well.
4. Vercel (frontend): set the project's Node.js version to 24.x.
5. EAS (patient app): `eas.json` pins no Node version. Confirm the build image provides
   Node 24.3 or later, or pin `node` in the build profiles, before the next store build.
6. Watch memory, latency and error rate against the previous image; the figures in
   `docs/PERFORMANCE.md` were not measured on Node 24.

**Rollback**

1. Redeploy the previous image tag; keep it until Node 24 has run through a normal load
   period. The runtime change carries no migration and no data format change, so nothing
   needs to be undone in PostgreSQL, Redis or object storage.
2. To return the repository to the old baseline, revert the commit that introduced this
   section, in a pull request. It moves no package version.
3. Run `npm ci` again in every checkout after switching Node back.

### PostgreSQL version: 19

Approved by the owner for production on 2026-12-30, **subject to Shamail (Database)** (#267). Nothing has been installed or upgraded. Run
preflight with `-v target_major=19`. Where this file says a check was made on PostgreSQL 16, that is what was tested then.
Provider checks, verification steps, CI versions and what to do if only an older major is offered:
[runbook, section 14](../../docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md#14-postgresql-19-approved-as-the-production-version-2026-12-30).

### Step 2 — `db:seed:production`

Creates the permissions, roles and role bundles, the departments and other vocabularies,
the lab, medication and AI-prompt catalogues, and the eleven platform-settings slices.

- **No account and no credential of any kind.** The demo layer (`prisma/seed/demo.ts`) is
  not imported by `prisma/seed/production.ts`, so no demo patient, doctor or administrator
  can reach the database through it, whatever `APP_ENV` says.
- **Create-only.** A row that exists is left exactly as it is (`prisma/seed/seed-mode.ts`):
  a role an administrator renamed, a catalogue entry they corrected and a settings slice
  they edited all survive a rerun. A grant an administrator revoked stays revoked
  (`prisma/seed/reference-data.ts`). Rerun it after a release that adds a role, a
  capability or a catalogue entry; it adds those and changes nothing else.
- `npm run db:seed` still **refuses** `APP_ENV=production`, because it carries the demo
  layer. The two are separate entry points on purpose.

### Step 4 — `admin:bootstrap`

ADR-035 closed public administrator registration and recorded the consequence: *"The first
administrator of a deployment must be seeded, because every route that creates one requires
one … a bootstrap endpoint would be the hole this ADR closes, reopened under another name."*
This command is that seeding. It is **not an HTTP route**; it needs a shell with the
deployment's environment.

What it does: issues **one ordinary administrator invitation** with no sender
(`admin_invitations.invited_by` NULL), valid once for seven days (ADR-035 §5), and mails it
to `--email`. The invitee then goes through the same two phases every invited administrator
does — set a password (phase 1, account INACTIVE), prove a TOTP code (phase 2, account
ACTIVE). The command never writes a password, a credential or an ACTIVE status, so
ADR-035's invariant — *the only code path that makes an administrator ACTIVE is the one that
just verified a second factor* — is unchanged.

| Situation | Result | Exit |
|---|---|---|
| No `--confirm` | Explains itself, does nothing | 2 |
| Bad or missing `--email`, unknown flag | Usage, does nothing | 2 |
| Roles not seeded (step 2 skipped) | `Refused (roles_not_seeded)` | 1 |
| **Any** administrator account exists, in any status | `Refused (administrator_exists)` — later administrators are invited from the Administration Center (ADR-017 §3) | 1 |
| The address already has an account | `Refused (email_taken)` | 1 |
| None of the above | One invitation issued, earlier unaccepted ones for that address revoked, one audit row (`admin.invitation_created`, system actor, `bootstrap: true`) | 0 |

Options:

- `--print-link` — print the acceptance link instead of mailing it, for a deployment whose
  mail is not working yet. **The link is a credential**: whoever opens it first can set the
  password and enrol their own authenticator. Do not use it where output is captured (CI
  logs, shared terminals, shell history of a shared account). Prefer the default, which also
  proves the invitee controls the address.
- `--reissue` — first removes an earlier bootstrap that was **accepted but never completed**:
  an INACTIVE administrator account, created by a sender-less invitation, that never proved
  a second factor and so never signed in. Without it, an invitee who set a password and
  abandoned the TOTP step would leave the deployment with no administrator and no way to
  make one. It removes nothing else: an administrator of any other shape still refuses.

It runs from the **build**: `npm run admin:bootstrap` is `node dist/cli/bootstrap-admin.js`.
Nest's dependency injection needs the decorator metadata `tsc` emits; running the source
with `tsx` fails at boot.

### If a bootstrap link leaks

There is no API route that revokes an invitation. Before it is accepted, either:

- rerun `admin:bootstrap` for the **same address** — issuing supersedes every unaccepted
  invitation for it; or
- `UPDATE admin_invitations SET revoked_at = now() WHERE invited_by IS NULL AND accepted_at IS NULL;`

If it was accepted by someone else, the account is INACTIVE until a TOTP code is proved;
`--reissue` removes it. If it was **completed** by someone else, that is an administrator
account in the wrong hands: deactivate it from the database
(`UPDATE users SET status = 'inactive' WHERE email = '<address>';`), revoke its sessions
(`DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = '<address>');`),
treat it as an incident (M37.4), and bootstrap again with `--reissue` only if no other
administrator exists.

---

## 2. Credentials and their rotation

| Credential | Where | Rotation | What rotating it does |
|---|---|---|---|
| **First administrator's password** | `user_credentials.password_hash` (Argon2id) | The invitee sets it; change it from Settings → Security (`/me/password`). The platform's expiry policy is `SECURITY_PASSWORD_EXPIRY_DAYS` (default 180) under the security slice | Changing it revokes every other session of that account |
| **First administrator's second factor** | `user_credentials.totp_secret_enc`, recovery codes `recovery_codes_enc` (AES-256-GCM under `DATA_ENCRYPTION_KEY`) | Shown once at phase 1. Store the recovery codes offline | — |
| **Bootstrap invitation link** | `admin_invitations.token_hash` (SHA-256; the raw token exists only in the mail or the printed output) | Single use, seven days. Superseded by reissuing; see *If a bootstrap link leaks* | — |
| `JWT_SECRET` | Environment (≥ 32 characters; production refuses the example placeholder) | Rotate on a schedule and on suspicion. Generate with `openssl rand -base64 48` | Every **access token** signed with the old value is refused at once. Refresh tokens are opaque random values stored hashed, not JWTs, so sessions continue: the next refresh mints an access token under the new key. Rotate on every instance at once |
| `DATA_ENCRYPTION_KEY` | Environment (base64 of exactly 32 bytes) | **Rotate with the procedure in §2.1**, never by replacing the value alone. Generate with `openssl rand -base64 32` | Encrypts every stored TOTP secret, recovery-code set and integration credential, and the insurance numbers that §2.2 has encrypted. Replacing it without §2.1 makes all of them undecryptable: every account with two-factor authentication — every administrator — is locked out, and an insurance number whose plain copy was removed is lost. With §2.1 there is no lockout window |
| Database, SMTP, S3, Redis credentials | Environment | Per provider | Restart the API with the new values |

Generate secrets on the deployment's own machine, never commit them, and never reuse the
development or `.env.example` values — production boot refuses the example placeholders
(`env.schema.ts`, `productionRules`).

### 2.1 Rotating `DATA_ENCRYPTION_KEY`

The envelope service holds a keyring (`shared/crypto/envelope.service.ts`). The current key
is the only one that encrypts. The keys in `DATA_ENCRYPTION_KEY_PREVIOUS` may decrypt. GCM
authentication decides which key opens a value, so nothing is guessed. Two envelope layouts
are always **read**: the legacy one every earlier build uses, and a keyed one that names its
key. `DATA_ENCRYPTION_WRITE_FORMAT` decides which one is **written**.

#### Before any rotation: the two-phase rollout of this build

A build from before the keyring reads only the legacy layout, under one key. If it meets a
keyed envelope, that user's second factor fails on it.

- **Phase 1, the default (`DATA_ENCRYPTION_WRITE_FORMAT=legacy`).** Deploy this build. It
  reads both layouts and writes only legacy, so a rolling deploy is safe, and so is a
  rollback to an earlier build that has the same `DATA_ENCRYPTION_KEY`.
- **Phase 2 (`keyed`), optional and explicit.** Set this only once no earlier build will
  serve again. The keyed layout is not needed for rotation; it only names the key.
- **Leaving phase 2.** Set `legacy` on every instance, then run
  `npm run crypto:reencrypt -- --confirm` until it exits 0. Every keyed envelope is rewritten
  into the legacy layout. Only then deploy an earlier build.

Rotate only while **every** instance runs this build or later: an earlier build ignores
`DATA_ENCRYPTION_KEY_PREVIOUS`.

#### The rotation, safe under a rolling restart

Each step is one configuration change rolled out to every instance, and the next step starts
only when the rollout is finished. At every moment, every instance can read what every other
instance writes. The old instruction, "deploy with both keys on every instance at once", left a
window: an instance not yet restarted held only the old key and could not read what restarted
instances wrote.

| Step | `DATA_ENCRYPTION_KEY` | `DATA_ENCRYPTION_KEY_PREVIOUS` | Why it is safe mid-rollout |
|---|---|---|---|
| 0. Generate | — | — | `openssl rand -base64 32` → K2 (old key: K1) |
| 1. Pre-stage | K1 | K2 | Everyone still writes K1; K2 is only *accepted* |
| 2. Swap | K2 | K1 | Instances on step 1 read K2 (pre-staged); instances on step 2 read K1 |
| 3. Preview | — | — | `npm run crypto:reencrypt -- --dry-run`. Writes nothing |
| 4. Re-seal | — | — | `npm run crypto:reencrypt -- --confirm` until **exit 0** |
| 5. Retire | K2 | *(empty)* | Only when every precondition below holds |

#### Before step 5: the retirement preconditions (R1)

A clean `--confirm` (exit 0) is a **point-in-time** result. It means every envelope conformed
when its verification pass read it. It cannot see a write made after the pass read a row,
and it does not prevent future stale writes. The review reproduced exactly that: a K1 write
landed after verification and the run still exited 0. So the command's exit 0 is one
precondition for step 5, never permission on its own. **All** of these must hold:

1. **Before the verifying `--confirm` run started**, every process that writes envelopes was
   on step 2's configuration (K2 current, this build or later), and every old instance had
   **drained**, not just been told to stop. That covers:
   - API replicas, including canaries and blue/green standbys;
   - background workers and scheduled jobs;
   - autoscaling groups and launch templates;
   - old task definitions, deployments or images that an orchestrator could start again;
   - other regions or clusters on the same database;
   - one-off scripts and anything else that writes envelopes.

   The run prints its start time. That instant is the one that matters.
2. Nothing configured with K1 as current can start again. Remove or update every template
   and definition in the list above, not just the running instances.
3. The verifying `--confirm` run exited **0**, and the ledger holds both its
   `reencrypt_started` and its `reencrypted (complete)` rows (`--status` shows them). A dry
   run never counts.
4. **In-flight re-enrolment tokens have expired.** `POST /me/2fa/reenroll` returns an
   enrolment token that carries the new TOTP secret sealed under the key that was current
   when it was issued. The token is valid for **ten minutes**
   (`OTP_CHALLENGE_TTL_SECONDS = 10 * 60`, `otp-challenge.service.ts`; signed in
   `two-factor.service.ts`). Such a token lives in the user's client, not in the database,
   so no scan sees it. Retire K1 only when at least ten minutes have passed since the last
   instance that could seal with K1 drained. A token sealed under K1 and confirmed after
   K1 is gone cannot be opened, and that user has to start re-enrolment again.
5. **Keep K1 offline after retirement.** If a stale write slipped through despite (1)–(2),
   K1 is the only way to read that row, and the rollback table below assumes it is still
   held.

If any of these is uncertain, fix it and run `--confirm` again. A clean run that started
after the fix is what counts.

Boot refuses a previous key equal to the current one, a repeated entry, and an entry that is
not base64 for 32 bytes.

#### What the command checks before it exits 0

`--confirm` makes two passes:

- **Re-seal pass.** Every value is rewritten with a compare-and-set on the bytes it read.
  The compare-and-set runs **on the advisory lock's own database session, and is guarded
  in the same statement**: the UPDATE runs only if that exact server backend still holds the
  lock. When the compare-and-set loses, the row is **re-read and classified**:
  - removed concurrently: the row is gone, or its value was cleared;
  - rewritten concurrently (current): another instance wrote a value that already conforms;
  - unreadable: no configured key opens it;
  - a **stale concurrent write**: a readable value still under an old key or in the other
    format. The row is retried. A stale write means some instance still runs an old
    configuration, so the run can never count as clean.
- **Verification pass.** A read-only pass over every column starts only after every write of
  this run. Pages advance on the query that drives them, and a walk stops only when that
  query returns nothing.

Exit codes:

| Code | Meaning | What to do |
|---|---|---|
| **0** | `--confirm`: the verification pass found every value conforming (current key, configured format), no stale writer was seen, and both audit rows were written. **Point-in-time** — see the preconditions above | Step 5 only if every precondition holds |
| 1 | Values remain, a stale writer was seen, or the run failed part-way. Everything re-sealed so far stays readable | Fix the cause it names, then rerun |
| 2 | Usage error; nothing was done | — |
| 3 | Another re-encryption holds the lock (PostgreSQL advisory lock); nothing was done | Wait for it to finish (`--status`) |
| 4 | The audit ledger could not record the run. If the start could not be recorded, nothing was written. If the outcome could not be recorded, the rewrites stand but are unverified on record | Restore the ledger, then rerun |
| 5 | Stopped by SIGTERM or SIGINT, between rows. The outcome is recorded as `reencrypt_failed` with status `interrupted` and its counts, where the ledger allowed it | Rerun |
| 6 | The connection behaves like a transaction-mode pooler, or Row-Level Security would hide rows from it; nothing was done | Use a direct or session-mode `DATABASE_URL`, and the API's own `DATABASE_TENANT_CONTEXT` and `DATABASE_CONTEXT_KEY` |

**A dry run never authorizes retiring a key (R4).** It exits 0 when its own read-only pass
found every value conforming, writes nothing, is not audited, and tells you to run `--confirm`
once the preconditions hold.

`npm run crypto:reencrypt -- --status` lists recent runs from the ledger. It pairs each
`reencrypt_started` row with its outcome by `runId`, and names the run that holds the lock
right now. The lock session announces its run id and mode (`confirm` or `dry-run`) in its
`application_name`, before it takes the lock, and `--status` reads it from
`pg_stat_activity`. The newest `started` row is never assumed to be the lock holder: a dry
run writes no `started` row, and a confirm run holds the lock briefly before writing it. A
holder that does not identify itself is assumed to be none of the listed runs. A run that
started and never recorded an outcome stays listed permanently; the ledger is append-only.
It makes `--status` exit 1 only until a later run completes, because that run's
verification pass has re-read every value since.

#### Which database role it runs as

Run it with the API's own environment, so as the runtime role: production and staging refuse to
start as the owner. Row-Level Security filters that role, so the command reads and writes under
the signed `system` context, on the Prisma connections and on the lock's own (there for the
transaction of one write only). It checks first that no row of an encrypted table is hidden from it,
and stops with exit 6 if one could be. It never reports a table it cannot see as clean.

#### Locking, connections and timeouts (R2, R3, R8)

- **One at a time; no write after the lock is lost.** Every run, dry runs included, holds a
  session advisory lock on one dedicated connection, and every envelope write runs on that
  connection. A session lock is lost only when its session ends, and then there is no session
  left to write through. Each write is also guarded in-statement by the lock and the exact
  backend pid. So once the lock is gone, the run writes nothing more and stops (exit 1). A
  successor that takes the lock meanwhile cannot overlap it. A crash releases the lock with
  the session.
- **Connection poolers.** Use a **direct connection or a session-mode pooler** for this
  command's `DATABASE_URL`.
  - **Transaction-mode pooling is detected and refused** (exit 6) when the connection shows
    any of three signs:
    - consecutive statements land on different server backends;
    - a fresh connection already holds the lock;
    - a later connection is handed the lock holder's backend.
  - **Detection is best effort.** A pooler that keeps giving this session the same backend can
    pass it. Such a run is still safe, because every write is admitted only on the backend
    that took the lock and any change of backend stops the run. But it is not supported.
  - **Verified 2026-11-07 against a local PgBouncer 1.22**, in transaction mode and session
    mode. Transaction mode: every run refused, nothing written, no lock left behind. Session
    mode: runs completed, and a concurrent second run got exit 3.
  - **Orphaned locks.** When a refusal cannot undo a lock it took through a pooler, the error
    names the server backend pid that keeps it. End that backend with
    `SELECT pg_terminate_backend(<pid>)`, or let the pooler recycle the connection.
- **Timeouts.** The lock connection is bounded:
  - connect 10 s;
  - client-side query timeout 30 s;
  - server `statement_timeout` 25 s;
  - server `lock_timeout` 10 s, so a write waits that long on a row live traffic holds;
  - TCP keepalive after 10 s idle;
  - a bounded close.

  Any timeout or failure on the lock connection stops the run (fail closed) and closes the
  connection, which ends the session and its lock. A blackholed network ends the lock only
  when the server's own TCP keepalive gives up; until then new runs are refused, which is the
  safe direction.

#### Audit trail, interrupts and partial counts (R5, R6, R7)

- **The rows.** A real run writes `encryption_key.reencrypt_started` before its first write,
  and refuses to start if that row cannot be written. Then it writes one outcome row:
  - `encryption_key.reencrypted`: `status` `complete` or `incomplete`, with every count;
  - or `encryption_key.reencrypt_failed`: `status` `failed` or `interrupted`, with every
    counter (scanned, already current, re-sealed, rewritten concurrently, removed
    concurrently, stale writes, unreadable, unresolved) and the error's class.

  All three are security warnings, keyed by the current key's fingerprint and sharing a
  `runId`. They go through the strict ledger writer, so the command reports whether each row
  was actually written.
- **Interrupts.** SIGTERM or SIGINT stops the run before its next write and records the
  outcome. A second signal, or 60 s without stopping, exits at once. **SIGKILL, power loss and
  machine failure cannot record anything**: that run keeps only its `started` row, which
  `--status` lists as having no outcome. Its rewrites stand and stay readable, and the next
  run counts them as already current.
- **Lower bounds.** A write whose connection failed before it was acknowledged may still have
  committed: a statement abandoned by a client-side timeout can commit later, once live
  traffic releases the row. Such writes are counted as `uncertainWrites`, the failure record
  sets `countsAreLowerBounds: true`, and the command reports "at least N re-sealed". A
  write is counted as **definitely unwritten** only on reliable evidence that PostgreSQL
  rejected it before commit: an error response with severity `ERROR` and a SQLSTATE outside
  classes `08` and `57`, for example `55P03` from `lock_timeout`. All of these count as
  uncertain:
  - `FATAL` and `PANIC`, since a termination can arrive after the commit;
  - SQLSTATE class `08`, connection exceptions;
  - SQLSTATE class `57`, operator intervention, including `57014` from `statement_timeout`,
    so a timed-out write is over-reported as uncertain rather than reasoned about;
  - a failure with no server response;
  - a severity that is not the literal `ERROR`. The driver exposes only the localized
    severity, so on a server with translated messages every error counts as uncertain.

  The FATAL-after-commit ordering is handled conservatively, not reproduced: the tests
  classify each kind of failure, but no test times a termination to land after a commit.
- **Durability (R7, documented, not changed).** "Recorded" means PostgreSQL acknowledged the
  commit. With `synchronous_commit = off`, or an asynchronous replica promoted after a crash,
  an acknowledged row can still be lost. Run rotations on a primary with synchronous commit.

#### Rollback

Never roll back by putting the old value back into `DATA_ENCRYPTION_KEY` alone. Values
already re-sealed under K2 would open under no configured key. A rollback is the same
procedure in reverse, and every state it passes through is readable:

| Situation | Set | Then |
|---|---|---|
| During or after step 2, before step 4 | K1 current, K2 previous (back to step 1) | Run `--confirm` until exit 0: it re-seals anything already written under K2 back to K1. Then empty the previous key |
| After a partial or completed step 4 | K1 current, K2 previous | The same. Every value opens under one of the two keys. Re-seal until exit 0, then retire K2 |
| After step 5 (K1 already retired) | K1 current, K2 previous, provided K1 is still held | As above. If K1 was destroyed, there is nothing to roll back to: stay on K2 |
| Code rollback to a build before the keyring | All values legacy (phase 1, or leave phase 2 as above) **and** no rotation in progress: one key, the earlier build's | A `--confirm` exit 0 with no previous key configured shows it at that moment (point-in-time; stop any keyed writer first) |

**Unreadable values** (opened by no configured key) are never overwritten, and their row ids
are printed. One usually means a key that was rotated away without step 4. Find that key
before you drop anything, because it may be the only way to read them. If no key can read
them, the account's second factor has to be cleared and enrolled again. Both self-service
routes need a signed-in session, which an unreadable factor prevents (`/me/2fa/disable` is
also refused to administrators, ADR-035 §7), and **no administrator route clears another
account's factor today**. That leaves direct database access, doing what `/me/2fa/disable`
does: `users.two_factor_enabled = false`, both `user_credentials` envelope columns `NULL`,
the account's sessions revoked. The user then enrols afresh. For an **administrator** that
state is refused at sign-in (`two_factor_required`, ADR-035 §7) and there is no supported
way back today. That is an open gap, not a procedure, so escalate to the owner.

**After a leak, rotation is not enough on its own.** Re-sealing protects the *same* secrets
under a new key. If only the key leaked, that is the containment. If the database leaked as
well, the TOTP secrets and recovery-code digests must be treated as disclosed: users
re-enrol and receive new recovery codes (`INCIDENT_RESPONSE.md` §3.3).

**Insurance numbers move with the key.** `patient_insurance.policy_number_hash` is derived from the
same key as `policy_number_enc`, and the re-seal writes both in one statement. Rotate only with a
build that has this column: an earlier one leaves the insurance numbers under the old key and still
exits 0. The first `insurance:encrypt` (§2.2) and a rotation exclude each other; finish one first.

The column list is in `EnvelopeReencryptionService`, and
`test/envelope-key-rotation.e2e-spec.ts` fails if the schema gains a `bytea` column that the
list does not cover. The regressions for the review's findings F1–F7 are in
`test/envelope-key-rotation-hardening.e2e-spec.ts`.

### 2.2 Encrypting the stored insurance numbers (#410)

`patient_insurance.policy_number` was plain text. The number now belongs in `policy_number_enc`
(AES-256-GCM under `DATA_ENCRYPTION_KEY`, bound to its row and patient), with a keyed digest in
`policy_number_hash` so the database still refuses the same number twice for one patient.

**The migration encrypts nothing, because the database has no key. Until an operator has run the
command below, existing numbers are still plain text.** The API reads both forms, the encrypted one
first. If a stored ciphertext does not open, the request fails and the log names the row; the plain
column is not used in its place.

`npm run insurance:encrypt` runs from the build, with the API's own environment and as the runtime
role. No environment had been encrypted when this was written (2026-12-31).

| Step | Do | Going back |
|---|---|---|
| 1. Migrate | `db:deploy`. Adds the columns; the previous build still works | The rollback file loses nothing |
| 2. Deploy | This build on every instance | The previous build still works |
| 3. Preview | `npm run insurance:encrypt`. Writes nothing | — |
| 4. Encrypt | `npm run insurance:encrypt -- --confirm` until **exit 0**. The plain numbers stay | The previous build still works, and the rollback file loses nothing |
| 5. Check | Open an insurance number that step 4 encrypted through the API, and compare it with the plain one. Take a backup, and store `DATA_ENCRYPTION_KEY` apart from it | — |
| 6. Clear | `npm run insurance:encrypt -- --confirm --clear-plain` until **exit 0**. Add `--number-read-through-api` only if the run says that it could not check the key and step 5 was right | **None.** The previous build cannot read these rows, and the rollback file refuses to run. Only a fix forward |
| 7. Clean up | As the owner of the table: `VACUUM (FULL, ANALYZE, VERBOSE) public.patient_insurance;`, again until it reports **`0 dead row versions cannot be removed yet`**. Writes the table's file again without the plain numbers and renews the planner statistics. Any other number means that an older transaction was still open on the server, also in another database, and that **plain numbers are still in the file**. It locks the table while it runs. The runtime role may not run it | — |

Take step 6 only when no earlier build will serve again. After it, `DATA_ENCRYPTION_KEY` is the only
way to read the numbers: if it is lost, they are lost.

What the command does:

- **Encrypt.** One row at a time, each in its own transaction: encrypt, store, read back, open and
  compare. If the result differs, that row is rolled back and the run stops.
- **Clear**, only with both flags, only if no row needs a person, and only under a proven key.
  Each ciphertext is opened and compared again before the plain number next to it is removed.
- **It leaves alone, counts and names by `patient_insurance.id`:** a number the patient already has on
  another live policy, a ciphertext no configured key opens, and a ciphertext that says something
  other than the plain number. A person has to correct these rows; then run it again.
- **It refuses to start (exit 4)** if `DATA_ENCRYPTION_KEY` opens none of the encrypted values already
  stored, or if Row-Level Security would hide rows from it. The insurance numbers it wrote itself
  do not prove the key, because a wrong key opens them too.
- **It clears nothing under a key that nothing proves.** That is so when no other encrypted value is
  stored (no second factor, no integration secret). It says so. Step 5 is then the only check, and
  `--number-read-through-api` states that it was made. The first run never clears in this case,
  whatever the flags.
- **If step 5 fails,** the command had another key than the API. Do not clear. Add the command's key to
  the API's `DATA_ENCRYPTION_KEY_PREVIOUS` and run `crypto:reencrypt -- --confirm` (§2.1).
- **Nobody else changes an encrypted number.** The database refuses a change of the ciphertext or its
  digest outside scope `system`, except by the owner. A later feature that replaces a number has to
  change that rule (migration `20261231090200`).
- **Safe to stop and to rerun.** SIGTERM and SIGINT stop it between two rows. It does not touch
  `updated_at`. It holds the lock of §2.1, so it never overlaps a rotation or another run.
- **Output and audit are counts and row ids, never a number.** A real run writes
  `patient_insurance.encrypt_started` before its first write, then `patient_insurance.encrypted` or
  `patient_insurance.encrypt_failed`.

| Code | Meaning |
|---|---|
| **0** | Every number is encrypted and was opened; with `--clear-plain`, no plain number is left. True when the run ended |
| 1 | Work remains (always so for a dry run that finds plain rows), rows need a person, or the run failed |
| 2 | Usage error; nothing was done |
| 3 | A re-encryption or another run holds the lock; nothing was done |
| 4 | Refused: wrong key, hidden rows, or a transaction-mode pooler. Nothing was written |
| 5 | Stopped by a signal. What was written is complete |

Clearing the column does not reach copies made before it. The table's file and the planner statistics
(`pg_stats`, visible to the owner) hold plain numbers until step 7. A `VACUUM` without `FULL` frees that space
but does not overwrite it, so a file-level backup made later would still contain them. Backups, WAL archives and replicas' files hold them
until they expire.

The rules above are held by `test/insurance-encryption.e2e-spec.ts`, as the owner and as the runtime
role. It has never been run against a real environment.

---

## 3. Background jobs topology (#138)

Source: `src/shared/jobs/` (kernel), `src/config/env.schema.ts` (`productionRules`),
ADR-041 in `PENDING_ADRS.md`. Everything below is read from the code unless it says
**unverified**.

### 3.1 The three supported topologies

The `inline` driver runs schedules on process-local timers, so **every process with
`JOBS_ENABLED=true` fires every schedule**. With `APP_ENV=production`, `JOBS_ENABLED=true` and
`JOBS_DRIVER=inline`, the API refuses to boot unless `JOBS_INLINE_SINGLE_INSTANCE=true` is set.
Supported configurations:

| | Topology | Settings |
|---|---|---|
| (a) | Broker | `JOBS_DRIVER=bullmq` on **every** replica (needs `REDIS_URL`) |
| (b) | One scheduler | The one scheduler instance: `JOBS_ENABLED=true`, `JOBS_DRIVER=inline`, `JOBS_INLINE_SINGLE_INSTANCE=true`. Every other instance: `JOBS_ENABLED=false` |
| (c) | No scheduled jobs | `JOBS_ENABLED=false` everywhere |

`JOBS_INLINE_SINGLE_INSTANCE` is an **attestation**. Nothing in the process can see its peers, so
the platform cannot verify that exactly one instance sets it. Since ADR-052 the inline driver no
longer depends on it to avoid duplicate *scheduled* runs: every timer fire claims its slot in
`job_schedule_leases` first and only the claimant runs (§3.4), so a rolling deploy that briefly
runs the old and new scheduler side by side, or a second instance that was never switched to
`JOBS_ENABLED=false`, runs each slot once. The boot guard is **unchanged** and still requires the
attestation in production; whether the lease should let the guard accept multi-replica inline is
an owner decision (§3.4, "Boot guard"). The flag has no effect under `bullmq` or with
`JOBS_ENABLED=false`, and non-production environments are unchanged.

`GET /administration/jobs` reports `scheduler: { driver, firingEnabled, topology }`, where
`topology` is `broker`, `single-instance-declared`, `disabled` or `unsafe-unknown` (inline,
firing, undeclared: only reachable outside production). The same object is logged once at boot
by `JobsBootstrap` (a warning for `unsafe-unknown`). It is **this instance's** configuration,
not a fleet-wide view.

### 3.2 BullMQ behaviour (bullmq 6.7.16)

- **One logical schedule.** `registerSchedulers` calls `upsertJobScheduler(job.name, …)`, keyed
  by the job name, with `startDate = nextRunAfter(…)` for interval jobs. N replicas upserting
  the same key update one scheduler, and BullMQ holds one pending occurrence per scheduler.
  `bullmq-job-queue.spec.ts` ("two replicas started together…") shows this against a real
  Redis: two queues, one scheduler key, one pending occurrence. **Tested over many intervals**
  (#138): two replicas on a 400 ms schedule ran 15 consecutive occurrences, each exactly once
  ("two replicas over many short intervals…").
- **Retries.** Each job is added with `attempts = retry.attempts` and a custom backoff computed
  by `backoffDelayMs`. The broker owns the retry loop; only the final failure writes the
  kernel's dead letter, a PostgreSQL row that every replica lists (ADR-051).
- **Redis down mid-run.** The worker and queue use ioredis, which reconnects. The `error`
  listener logs `The job broker reported an error` and the API keeps serving requests. **Tested**
  (#138, against a private `redis-server` killed with SIGKILL for four 250 ms intervals and
  restarted from its append-only file): nothing ran during the outage; on reconnect **one**
  overdue occurrence ran, the other missed occurrences were skipped, and the schedule resumed on
  the grid. With Redis started without persistence the schedulers themselves would be lost until
  the next deploy re-registers them (not tested).
- **Every worker down (deploy gap, crash of all replicas).** **Tested**: after five 200 ms
  intervals with no worker, a restarted replica ran exactly one overdue occurrence at once and
  then resumed on the grid; the other missed slots never ran. So BullMQ catches up **one**
  occurrence, not all of them and not none.
- **Redis down at boot.** **Tested** (#138): with Redis unreachable, `upsertJobScheduler` neither
  resolves nor rejects (still pending after 20 s, measured on bullmq 6.3.8), so before #138 the
  API never finished `onApplicationBootstrap`. `BullmqJobQueue.start()` now waits at most
  `BROKER_START_WAIT_MS` (10 s), logs `The job broker did not answer at boot…` and lets the API
  boot; the registration stays pending and completes when Redis comes up (the test starts Redis
  afterwards and sees the scheduler appear). Redis being unreachable is also visible on `/health`.
- **Redis down at shutdown.** **Tested** (#138): BullMQ's `close()` does not settle while Redis is
  unreachable. `BullmqJobQueue.stop()` checks the broker every `BROKER_STOP_WAIT_MS` (2 s); after
  two checks in a row without an answer (at most 7 s) it logs `The job broker did not answer at
  shutdown…` and lets the shutdown go on. A job cut off this way counts as stalled once Redis is
  back with its data (below). While Redis answers, `stop()` still waits for the running job.
- **Manual runs and replays.** **Tested** (#138): `POST …/jobs/{name}/run` and `…/replay` answer 503
  `service_unavailable` while Redis is down, and on an instance with `JOBS_ENABLED=false`; a replay
  stays available. Send them to an instance that runs jobs.
- **Lock expiry and stalled jobs.** The worker uses BullMQ's defaults (`lockDuration` 30 s,
  renewed at half that, `stalledInterval` 30 s, `maxStalledCount` 1). A worker that dies or
  whose event loop stalls beyond the lock has its job treated as stalled and re-delivered to
  another worker, so **a job can execute twice** (once partially). Handlers must therefore be
  safe under duplicate execution; see 3.3. **Tested** with `lockDuration` 500 ms and
  `stalledInterval` 250 ms: replica A's worker was force-closed mid-job, replica B received the
  same job id after the lock expired, the handler ran twice, and the job completed once (not
  failed).
- **Stalled more than `maxStalledCount` times.** **Tested**: a manual run or replay whose worker
  died twice does not run a third time; the next worker fails it (`job stalled more than allowable
  limit`) into the broker's failed set and writes one dead letter, whatever retries were left. A
  **scheduled** occurrence is never failed for stalling: it is re-delivered every time.
- **Per-attempt timeout.** At `timeoutMs`, `JobRunner.withTimeout` fails the attempt and aborts its
  `signal`. With `DATABASE_TENANT_CONTEXT=true` (required in production) every further database
  statement of the handler is refused and an open transaction rolls back; without it the handler
  keeps its database access. Work outside the database (a mail being sent) goes on either way unless
  the handler watches the signal, and can overlap the retry under either driver.
- **Overlap guard.** Inline has a per-job, per-process overlap guard (`InlineJobQueue.running`),
  and since ADR-052 a cross-replica one for scheduled runs (the slot lease, §3.4).
  BullMQ runs one job at a time per worker (`concurrency` 1), but different replicas' workers
  can run different occurrences of one job concurrently if a run outlasts its interval.
- **Metrics are process-local** under both drivers (`processLocal: true`); dead letters are not (ADR-051).

### 3.3 Idempotence under duplicate execution

Fourteen schedules are runnable; four are registered but blocked and run nothing
(`ai.usage-log-retention`, `appointments.satisfaction-survey-dispatch`,
`platform-settings.backup-run`, `reports.scheduled-run`). "Safe" means a duplicate or concurrent
second execution leaves the same end state, judged from the code; it is not a tested
property, except where a spec is cited elsewhere in the repository.

| Job | Duplicate / concurrent run | Why (code) |
|---|---|---|
| `appointments.reschedule-request-sweep` | Safe | `PatientBookingRepository.retire` flips `pending` to `superseded` with a compare-and-set on `status='pending'` under a row lock, and writes the patient's in-app notice (`appointment.reschedule_request.expired` / `.superseded`, deduped per request) in the same transaction; the repository documents it as idempotent. The staff queue GET no longer writes: it lists stale rows as the sweep will store them (#83). Bounded batch |
| `audit.retention-sweep` | Safe; a truly concurrent pair can fail one attempt, no data loss | `drop_audit_events_partition` returns silently when the partition is already gone (migration `20261125100000_audit_retention_maintenance_role`), so a repeat run is a no-op. `create_audit_events_partition` checks `to_regclass` and then creates (`20261125090000_audit_partition_hardening`), a check-then-create race: two concurrent creates can make one fail with "relation already exists", and a concurrent DROP after both passed the check can fail one too. The failed attempt is retried and then finds the work done. In production the runtime role is not entitled to drop, so drops are deferred to the maintenance CLI (`AuditRetentionService.sweep`) and the job mostly creates partitions |
| `auth.mail-run` | Safe; no mail twice | Idle unless `AUTH_MAIL_QUEUE_ENABLED` is or was on (#537). `claimNext` takes one due row with `FOR UPDATE SKIP LOCKED`; the row is spent in the transaction that creates the link, before the relay is contacted, and only by the worker whose attempt is the current one. A crash before that is retried, a crash after it is recorded as `failed` and not sent again. See `AUTH_MAIL_QUEUE.md` |
| `auth.refresh-successor-sweep` | Safe | One `UPDATE … FOR UPDATE SKIP LOCKED` that re-checks the predicate; clearing an already-NULL column is a no-op (`SessionService.clearLapsedSuccessors`) |
| `doctors.license-expiry-warning` | Safe | Publishes to the outbox with `dedupeKey = license-expiry:<doctor>:<band>:<expiresOn>` and `createMany … skipDuplicates` (`LicenseExpiryService`, `PrismaOutbox`). Result counts are reported per run, not per distinct warning |
| `idempotency.expiry-sweep` | Safe | Deletes stored `Idempotency-Key` responses past their window; the predicate is the time, so a repeat finds nothing (`IdempotencyStore.purgeExpired`, ADR-014) |
| `jobs.dead-letter-retention-sweep` | Safe | Deletes `job_dead_letters` rows older than `DEAD_LETTER_RETENTION_DAYS` in bounded batches; the predicate is the age (ADR-051) |
| `patients.link-code-purge` | Safe | Deletes expired codes, and spent ones when a retention is set, by age, so a repeat finds nothing (`PatientAccountLinkRepository.purgeLinkCodes`) |
| `jobs.schedule-lease-retention-sweep` | Safe | Deletes finished or expired `job_schedule_leases` rows older than 7 days in bounded batches; the predicate is the age, so a repeat deletes nothing twice, and a live lease is never deleted (ADR-052) |
| `files.malware-scan` | Safe, with wasted work | `markScanned` is `updateMany … WHERE scanResult IS NULL`, so the first verdict wins and a concurrent scan of the same file is discarded. The batch cursor is in-process, so two processes can scan the same batch |
| `files.orphan-sweep` | Safe | Object removal is idempotent on S3 (`DeleteObject` of an absent key succeeds, per `s3-file-storage.ts`); `markObjectRemoved` blanks `storageKey`, which drops the row from `sweepable` |
| `notifications.event-drain` | Safe against concurrent runs; at-least-once on crash or timeout, one notification per (event, recipient) (#270) | `claimNext` spends an attempt on one `pending` row (`FOR UPDATE SKIP LOCKED`) and leaves it `pending`; the fan-out (notifications and delivery rows) and the `delivered` flip are then one transaction holding the row lock, so a crash, deploy or timeout rolls the whole fan-out back and a later run retries it, and a concurrent drain skips the locked row or finds it no longer `pending`. A failed attempt keeps the masked `last_error` and stays `pending` until `OUTBOX_MAX_ATTEMPTS` (5), then `failed` (dead letter, error log with `alert`, `deadLettered` in the job outcome). Retry spacing is the 1-minute interval; no column was added. See `NOTIFICATION_OUTBOX.md` |
| `notifications.critical-lab-reraise` | Safe | Publishes `lab_result.critical` again for an unreviewed result when somebody who should have the alert was not told, or as an alarm when there is nobody. The `dedupeKey` names the order, its last notice, those people and the hour or day, so a concurrent pair publishes once. At most 100 per run. Also asked for when a treating doctor is assigned or ended (ADR-065) |
| `notifications.critical-lab-summary` | Safe | Publishes `hospital.lab_review_summary` for a hospital with open critical results and an administrator. The `dedupeKey` is the hospital and its calendar day, so a concurrent pair publishes once; a day whose event told nobody gets a second and a third (ADR-065) |
| `notifications.delivery-run` | Safe against concurrent runs; at-least-once on a crash, or when the relay answers too late | `claimNext` takes one row with `SKIP LOCKED`, sends it, records the outcome, then takes the next, up to 50 per run; `last_attempt_at` is stamped per row, and a `sending` row is re-claimable after `DELIVERY_LEASE_SECONDS` (600 s). No row is claimed later than 85 s into the 120 s job (`DELIVERY_CLAIM_WINDOW_MS`), so an email the run does not reach keeps its attempts. A worker that dies after the provider accepted a send but before recording it re-sends after the lease. **No crash is needed**: one email may take up to 150 s (`SmtpMailer`, #491: 30 s until the relay has the message, 120 s for its answer), so a relay that has the message but answers after the job ended can receive it again. That concerns the one email in hand, not the rest of the queue. Attempts are capped (`DELIVERY_MAX_ATTEMPTS` = 5). See `NOTIFICATION_OUTBOX.md` |
| `pharmacy.prescription-expiry-sweep` | Safe | `expirePast` updates with a compare-and-set on the status it read; `markRefillsDue` updates `WHERE refillStatus = 'AVAILABLE'`. A concurrent pair can report overlapping counts in their results; the state change happens once |

`auth.refresh-successor-sweep` also runs on every instance regardless of topology: `SuccessorRetentionService` (ADR-045, RA-045.2) performs the same sweep independently of `JOBS_ENABLED` and `JOBS_DRIVER`, which is why the job's own duplicate runs are harmless (`auth.jobs.ts` header).

No handler was found whose duplicate execution corrupts state. The double send of
`notifications.delivery-run` after a crash exists with a single instance too and is not caused by
the topology.

### 3.4 Inline slot leases (#138, ADR-052)

Source: `src/shared/jobs/schedule-lease.ts`, `prisma-schedule-lease.store.ts`,
`inline-job-queue.ts`; migration `20261204160000_job_schedule_leases`; tests
`test/schedule-lease.e2e-spec.ts` (PostgreSQL) and `inline-job-queue.spec.ts` (outages, on a
simulated clock with a simulated store).

Each inline timer fire is for a **slot**: the instant on the epoch grid that `nextRunAfter`
computed, which every replica computes identically. Before running, the replica inserts
`(job_name, slot_start)` into `job_schedule_leases` with `ON CONFLICT DO NOTHING RETURNING`; only
the replica that got a row back runs. Rules:

| Rule | Behaviour |
|---|---|
| One winner per slot | The primary key. A slot is never run twice, whether its owner finished, is still running or crashed. |
| No overlap | A claim is refused while another lease of the same job is unfinished and unexpired. A run that outlasts its interval makes the next slot(s) **skip**. |
| No late catch-up | A claim is refused for a slot older than one already claimed for that job. |
| Crash detection | The owner renews `expires_at` every 10 s (TTL 30 s, database clock) and sets `finished_at` at the end. A crashed owner's lease stops blocking at most 30 s after its last renewal; the first slot after that runs. |
| Missed slots | A slot nobody claimed (every scheduler down, or refused by the rules above) is **skipped, not caught up**. Every registered sweep selects its work by predicate, so the next run picks it up; for a daily job that is the next day. |
| Expired lease | It belongs to whoever takes it first, never to both. Its owner takes it again by renewing (every 10 s, and once before each retry) as long as nobody claimed a newer slot. So a database outage alone ends no run, and the retries of §3.2 can still ride it out. |
| Lost lease | Another replica claimed a newer slot after the lease expired. The run ends as it does at a timeout (§3.2): `signal` aborts, further database statements are refused, no retry, and a dead letter `JobLeaseLostError job_lease_lost` if it can be stored (otherwise only the log line and the metric remain). |
| Database unreachable | The claim throws and the replica runs nothing (fail closed). |
| Manual runs and replays | No slot, no lease; unchanged (per-process guard only). |

Claims and renewals of one job are serialized by a transaction-scoped advisory lock (released at
commit, never held during a run) so that the overlap, late-slot and newer-slot checks see each
other's rows. All of them read through the primary key `(job_name, slot_start)`.

**What can still overlap.** A run overlaps a newer one when all of its replica's renewals fail until
the lease expires (30 s after the last good one), another replica can reach the database, and a
newer slot falls due. The other replica then runs that slot, and the first one cannot know it yet:

- while its renewals fail, the older run goes on. If the database is out of reach for that replica,
  its statements fail too, but work outside the database (an email, a stored file, a call to a
  provider) can happen beside the newer run. If only the renewals fail, for example because every
  pooled connection is busy, its statements can overlap too;
- the first renewal that gets an answer ends the older run. Renewals start every 10 s, so after the
  database is reachable again this takes at most 10 s plus the time of that renewal. A retry asks
  first, and starts beside the newer run only without an answer within 10 s.

If no replica can reach the database, none can claim a slot, so nothing overlaps. With one replica
this cannot happen at all. §3.3 says why a second run of each job is safe.

**Behaviour matrix** (what is proven by a test, what is documented from the code or BullMQ's
documentation, and what is unknown):

| Scenario | Inline + lease | BullMQ |
|---|---|---|
| Two or more schedulers, many intervals | **Tested**: 3 schedulers on 2 connection pools × 100 slots, each slot executed exactly once; 2 schedulers on real 150 ms timers, ≥ 12 slots, none twice | **Tested**: 2 replicas × 15 consecutive 400 ms occurrences, each exactly once, none skipped. An occurrence processed later than the next slot makes BullMQ skip that slot (the outage rows). An earlier 200 ms version of this test failed once under parallel load without its details being captured; whether that was a skip or a duplicate is unknown |
| Crash mid-job | **Tested**: the slot is not re-run (a late timer for it is refused); the next slot runs once the dead lease expires. The partial run is not repeated | **Tested**: the job is re-delivered after lock expiry and executes **twice** (at-least-once) |
| Rolling deploy (old and new overlap) | **Tested**: 30 slots, 10 old-only, 10 overlapped, 10 new-only: each exactly once, none lost | One scheduler key (tested); occurrences each once across replicas (tested above). Not tested with a real deploy |
| Missed interval (outage) | **Tested**: slots during a gap are skipped; a late fire for one is refused | **Tested**: one overdue occurrence runs on recovery (worker gap and broker SIGKILL); the rest are skipped |
| Long run past its interval | **Tested**: lease renewed past 3 TTLs; the next slot is skipped on every replica (no overlap); the slot after runs once | Documented: different replicas can run consecutive occurrences concurrently; not tested |
| Broker or database down at boot | Documented, not tested here: `PrismaService` connects eagerly at boot, so with the database down the API does not boot (unchanged). Database down later: claims throw and nothing runs | **Tested**: boot continues after 10 s; schedules register when Redis returns |
| Handler timeout | **Tested** (`job-runner.spec.ts`, `tenant-context.spec.ts`): the run ends at `timeoutMs`, `signal` aborts and further database statements are refused. Work outside the database can go on, and the lease no longer covers it | The same code runs the attempt |
| Database outage longer than the lease, nobody else took it | **Tested**: the run continues, takes its lease again and completes; a failed attempt is retried (outages of 4 to 19, 9 to 21, 4 to 25, 4 to 40 and 4 to 60 s) | Not applicable; see "Lock expiry" in §3.2 |
| Lease taken by another replica during an outage | **Tested**: the older run ends at its first renewal after the outage, or before its next retry; a renewal and a claim that race have exactly one winner | Not applicable |

**Retention.** `jobs.schedule-lease-retention-sweep` (hourly) deletes finished or expired leases
whose slot is older than 7 days, in batches of 1000 (at most 100 per run). A live lease is never
deleted.

**Privileges and RLS.** Platform operations data (job name, slot time, an instance label of host
name, pid and a random suffix): Internal/system, no RLS policy, like `job_dead_letters`. The
runtime role reaches it through the schema's default privileges and needs exactly those four:
INSERT and SELECT (claim, `RETURNING`), UPDATE (renew, finish), DELETE (retention). The
runtime-role run of `test/schedule-lease.e2e-spec.ts` proves the role holds those four and not
TRUNCATE, REFERENCES or TRIGGER, and that every lease operation works as that role.

**Boot guard (owner decision, not changed).** With the lease, two or more inline schedulers no
longer run a scheduled slot twice, within the limits above. The recommendation (ADR-052) is that
the production guard could accept `JOBS_DRIVER=inline` on several replicas without the
`JOBS_INLINE_SINGLE_INSTANCE` attestation. It still refuses today; until the owner decides,
topology (b) or (a) is required in production.

**Operator queries.**

```sql
-- Who ran the last slots of a job, and did they finish?
SELECT slot_start, owner_instance, acquired_at, expires_at, finished_at
FROM job_schedule_leases WHERE job_name = 'files.orphan-sweep' ORDER BY slot_start DESC LIMIT 10;
```

---

## 4. Rate limiting and the trusted proxy (#78)

**Required in production: `RATE_LIMIT_ENABLED=true`, with `TRUST_PROXY` verified first.**
Boot refuses without it only when an AI provider is named (`AI_PROVIDER` set, with or without a
key, #269). Otherwise the schema default is `false`, so a deployment that never sets it
runs with the credential routes (login, OTP, registration, recovery)
**unlimited**. Only the per-user protected buckets (the four patient booking buckets, `account_link`,
the four assistant buckets, `patient_directory_search`, `patient_message`) are enforced regardless of the flag in `APP_ENV=production`. A production
boot with the flag off logs a warning, `event=rate_limit_general_disabled`; treat it as a
deployment defect.

`two_factor_reenroll` (`POST /me/2fa/reenroll`) is a protected bucket too, with a fixed limit and no variables.

| Variable | Production value | Notes |
|---|---|---|
| `TRUST_PROXY` | From the real proxy topology (hop count or CIDR list; `true` is refused) | Verify before enabling the limit: `RATE_LIMITING.md`, "`TRUST_PROXY` - what the deployment must establish" |
| `RATE_LIMIT_ENABLED` | `true` | After `TRUST_PROXY` is verified |
| `REDIS_URL` | The shared Redis | The counters live there; if it is down the protected buckets fall back to per-instance memory, then 503 |
| `RATE_LIMIT_MAX_INSTANCES` | An upper bound on processes serving one user in one window (pods + rolling-deploy surge), or leave unset and set `RATE_LIMIT_PROTECTED_FALLBACK=refuse` | Optional; **owner/Security decision pending** on partition versus refuse (#100). At most the smallest protected `*_MAX` (5 with the defaults, after #314), or boot fails. Unset in production logs a boot warning |
| `METRICS_TOKEN` | A secret of 32+ characters | Without it `GET /api/v1/metrics` answers 404, so the rate-limit metrics cannot be scraped |

Only `APP_ENV=production` forces every protected bucket on; in `staging` a flag left unset counts
only the four assistant buckets, so set `RATE_LIMIT_ENABLED=true` there before a Redis or rate-limit drill. `RATE_LIMIT_ENABLED`
accepts `true`, `false`, `1`, `0` only (anything else refuses boot). Apart from the AI provider rule above, boot never refuses for a missing
flag, proxy setting or instance bound: the log warnings are the only signal.

The operator procedure (required values, how to choose `TRUST_PROXY` from the topology, the two
pending options for the Redis-outage fallback mode, the startup log events to check, the metrics
and alerts, rollback and the post-deployment checklist) is
[`RATE_LIMITING_RUNBOOK.md`](RATE_LIMITING_RUNBOOK.md). The full behaviour (buckets, defaults,
Redis-failure order, 429 and 503 bodies) is in [`RATE_LIMITING.md`](RATE_LIMITING.md). Nothing in
this repository places a gateway limit in front of the API, and nothing in it proves these values are
set in production.

## 5. Database transport TLS (#342)

Every PostgreSQL connection is encrypted and verified in production and staging, under **one policy**: the application pool, the audit-retention CLI, the re-encryption lock, **the Prisma CLI that runs migrations** (`db:deploy`, `db:status`, `db:check`) and the scripts that open their own connection (`db:seed:production`, `db:seed`, `legacy:dry-run`, `db:backfill:dry-run`; #395). The exceptions are listed at the end of this section.

| Variable | Production / staging | Local / CI |
|---|---|---|
| `DATABASE_SSL_MODE` | **`verify-full`** (anything else refuses to start) | `disable` (default): `DATABASE_URL` used as-is |
| `DATABASE_SSL_CA_FILE` | **required**: path to the PEM CA bundle that signs the server certificate | unused |

- **What is verified:**
  - the certificate chain against `DATABASE_SSL_CA_FILE`;
  - the **host in `DATABASE_URL`** (a DNS name or an IP) against the certificate's subjectAltName.

  An IP host is checked as the IP, not as `localhost`, which is what node-postgres alone would do (`src/config/database-tls.ts`).
- **TLS goes in these variables, never in the URL.** Production and staging refuse a `DATABASE_URL` that carries `sslmode`, `ssl`, `sslrootcert`, `sslcert`, `sslkey`, `sslnegotiation` or `uselibpqcompat`. node-postgres lets URL parameters override the configured TLS, so `?sslmode=no-verify` would silently disable verification. With `verify-full`, such parameters are also stripped before connecting, and a URL that repeats the `host` parameter is refused.
- **CA provisioning:**
  - a managed database: its published CA bundle;
  - otherwise: the CA you issued the server certificate from.

  Mount it read-only, for example `/run/secrets/medora-db-ca.pem`. It is not a secret, but it is a trust anchor: only the operator may change it.
- **Rotation:**
  1. Put the old and new CA in one bundle and restart.
  2. Rotate the server certificate to the new CA.
  3. Remove the old CA and restart.

  A server certificate renewal from the same CA needs no change here.
- **Failure behaviour (closed):** each of these stops the API from starting:
  - a missing, unreadable or non-PEM CA file;
  - an untrusted certificate (`UNABLE_TO_VERIFY_LEAF_SIGNATURE` or similar);
  - a hostname mismatch (`ERR_TLS_CERT_ALTNAME_INVALID`);
  - a server that declines TLS ("does not support SSL").

  There is no plaintext fallback. The messages name the variable or the TLS reason, never the URL or its password.
- **Migrations (the Prisma CLI):**
  - The CLI reads the same `DATABASE_SSL_MODE` and `DATABASE_SSL_CA_FILE`, through `prisma.config.ts`.
  - It does not use node-postgres. Its engine reads TLS from the URL, in its own vocabulary, which was measured against a TLS-only PostgreSQL 19:
    - `sslmode=require` alone encrypts **without verifying**;
    - `sslaccept=accept_invalid_certs` turns verification off;
    - the libpq spelling `sslmode=verify-full&sslrootcert=…` is **silently not honoured**: an untrusted certificate and a wrong host both connect.
  - So with `verify-full`, `prisma.config.ts` removes every TLS parameter from the URL. It appends the engine's verifying form, `sslmode=require&sslcert=<CA, absolute>&sslaccept=strict`, which checks both the chain and the host.
  - In production and staging every CLI command **refuses to start**, before connecting, unless:
    - `DATABASE_SSL_MODE=verify-full`;
    - the CA file is set and readable;
    - neither `DATABASE_URL` nor `SHADOW_DATABASE_URL` carries a TLS parameter.

    Set `APP_ENV` to the target environment when running `db:deploy`. An `APP_ENV` outside `development`, `test`, `staging` and `production` is refused; an unset one is treated as not production (`prisma generate` in `npm ci` and the image build has none). `NODE_ENV=production` with no `APP_ENV` counts as production once there is a database URL (#398).
  - The operator runs migrations with the **owner** URL in `DATABASE_URL` and the same two TLS variables:

    ```bash
    APP_ENV=production DATABASE_SSL_MODE=verify-full DATABASE_SSL_CA_FILE=/run/secrets/medora-db-ca.pem       DATABASE_URL='postgresql://<owner>@<host>:5432/<db>?schema=public'       PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy
    ```
  - **A CLI failure** is `P1011 Error opening a TLS connection: …` (untrusted certificate, host mismatch), or a `DatabaseTlsError` naming the setting. Neither ever shows the URL or the password.
- **Standalone scripts (#395):** the four scripts above apply the same refusal rules before they connect, then connect as the application does.
  - Set `APP_ENV` to the target environment. `NODE_ENV=production` alone also counts as production for them. The Prisma CLI does the same, and the application refuses to start in that case (#398).
  - An `APP_ENV` outside `development`, `test`, `staging` and `production` is refused.
  - With neither set, or with `APP_ENV=development` from a local `.env`, a script cannot know the target is production and uses `DATABASE_SSL_MODE` as given (`disable` by default). Always export `APP_ENV`.

    ```bash
    APP_ENV=production DATABASE_SSL_MODE=verify-full DATABASE_SSL_CA_FILE=/run/secrets/medora-db-ca.pem \
      DATABASE_URL='postgresql://<owner>@<host>:5432/<db>?schema=public' REDIS_URL='<the deployment Redis>' \
      npm run db:seed:production
    ```
- **Shell scripts that use libpq (#398):** `prisma/ops/restore-drill.sh` and `prisma/roles/verify-patient-scope-deploy.sh` do not read these variables. libpq does not verify the server by default, so both refuse, before connecting, any host other than `localhost`, `127.0.0.1`, `::1` or a socket directory unless libpq's own settings are exported:

    ```bash
    export PGSSLMODE=verify-full PGSSLROOTCERT=/run/secrets/medora-db-ca.pem
    ```

  - `OWNER_URL` must be a `postgresql://` URL. For a remote host it must not carry a TLS parameter (`sslmode`, `sslrootcert`, …), which would override the two variables.
  - `PGSERVICE` and `service=` are refused: a service file can change the host and the TLS mode.
  - The two variables apply to both sides of a drill. Reach a local destination without TLS by its socket directory.
  - A tunnel to a remote server on `localhost` looks local and is not refused. Export the two variables there too; the certificate must then name `localhost`, or set `PGHOSTADDR=127.0.0.1` and give the server's real name as the host.
- **Not covered by these variables:**
  - `psql` and `pg_dump` run by hand, including the commands in the runbooks. Nothing enforces verification there: export `PGSSLMODE=verify-full` and `PGSSLROOTCERT=<CA>` first, and keep `sslmode` out of the URL, which would override them.
  - `db:dictionary`, `db:seed:multihospital` and `perf/dataset/generate.ts`, which are for disposable databases only (`db:seed:multihospital` refuses anything but the loopback test database the driver will really use). Never point them at staging or production.

## 6. Redis, object storage and mail TLS (#341, #496)

Production and staging refuse to start unless the Redis and object-storage connections use TLS with
certificate and hostname verification (`src/config/service-tls.ts`), and they send mail only over such a
connection. Development, test and CI keep cleartext Redis, MinIO and mail.

| Variable | Production / staging | Local / CI |
|---|---|---|
| `REDIS_URL` | **`rediss://…`**, lower case, no query parameter except `family` | `redis://localhost:6379` |
| `S3_ENDPOINT` | **`https://…`** | `http://localhost:9000` |
| `SMTP_PORT` | `465` for implicit TLS; any other port (`587`) must offer STARTTLS | `1025` |
| `SMTP_USER`, `SMTP_PASSWORD` | both required; the server refuses to start with only the user (#491) | unset |
| `NODE_TLS_REJECT_UNAUTHORIZED` | unset; `0` is refused | unset |
| `NODE_EXTRA_CA_CERTS` | only for a private CA: path to its PEM bundle | unset |

- **What it covers:** the cache, the permission cache, the rate limiter, the job queue and its worker, the
  health checks, uploads and downloads, and the cache invalidation at the end of `db:seed:production` and
  `db:seed`. The seeds refuse before they write anything, and `NODE_ENV=production` alone counts as production
  for them. The CLI commands (`admin:bootstrap`, `crypto:reencrypt`, `insurance:encrypt`, `audit:retention`, `retention:dry-run`)
  validate the whole environment, so they need these values too.
- **Mail (#496):** the relay is not contacted at boot. One that offers no TLS, or whose certificate is untrusted or
  does not name `SMTP_HOST`, receives neither credentials nor a message: each email fails, the readiness check
  reports mail as `down`, and the log names the cause under `smtp`: `failureReason` for a refused certificate (for
  example `ERR_TLS_CERT_ALTNAME_INVALID`), `errorCode: ETLS` for a relay that offers no STARTTLS. Implicit TLS on a
  port other than 465 is not supported.
- **The certificate must name the host** in the URL (DNS name, or IP address if the URL uses one). With
  `S3_FORCE_PATH_STYLE=false` the client connects to `<bucket>.<endpoint host>`, so the storage certificate must
  cover that name too.
- **Private CA:** a certificate from a public CA needs nothing. For any other, mount the CA bundle read-only
  and set `NODE_EXTRA_CA_CERTS` in the container environment. Node reads it once, at process start: it does
  nothing in a `.env` file, and Node only prints a warning if the file is unreadable. Set it for the seeds and
  the CLI commands as well. It adds to the public CAs; it does not replace them.
- **Presigned downloads:** browsers use `S3_ENDPOINT` directly, so its certificate must be one they trust.
- **Failure behaviour:**
  - A wrong setting stops the boot. The message names the variable, never its value.
  - An untrusted certificate, a wrong host or a server without TLS does **not** stop the boot: as with any
    outage, the connection is refused, nothing is sent in cleartext, and `GET /api/v1/ready` reports `redis`
    or `storage` as `down`. Check it before sending traffic.
- **Order of a rollout:** enable TLS on Redis and the object store first, then change the URLs, then deploy
  this version. A deployment still using `redis://` or `http://` does not start on it.

## Evidence

- `test/admin-bootstrap.e2e-spec.ts` — 7 cases on a database created empty for the file:
  usage without `--confirm`; refusal before roles exist; `seedProduction` creates roles and
  catalogues and **zero** users and credentials; a rerun keeps an administrator's role
  rename; a mailed invitation with no sender and a system-actor audit row; an accepted but
  abandoned bootstrap blocks a new one, and `--reissue` removes exactly it; the printed link
  completes through accept → login refused → activate → TOTP sign-in as `admin` holding
  `roles.manage`; a second bootstrap is refused once an administrator exists, `--reissue`
  included.
- The **compiled** command (`node dist/cli/bootstrap-admin.js`) and `npm run
  db:seed:production`, run by hand against a scratch database on 2026-10-30 with
  `.env.example`'s values: no `--confirm` → exit 2; unseeded → `Refused (roles_not_seeded)`,
  exit 1; production seed → "No account was created", 0 users; bootstrap with
  `--print-link` → one invitation, `invited_by` NULL, exit 0.
- **Not exercised:** mail delivery through a real SMTP provider (the e2e uses the suite's
  SMTP sink), and any of this under `APP_ENV=production` against a production database.
