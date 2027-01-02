# `perf/` — load suite and synthetic dataset (RM M32)

Three tools and nothing else:

| Path                  | What it is                                                             |
| --------------------- | ---------------------------------------------------------------------- |
| `dataset/generate.ts` | Fills a **disposable** database with a synthetic clinic (no real data) |
| `k6/medora.js`        | The k6 suite: smoke, load, stress, badge-herd and soak profiles        |
| `database-load.sh`    | What the database does meanwhile: sessions, lock waits, commits, cache |

What was measured with them, and on what, is in [`docs/PERFORMANCE.md`](../docs/PERFORMANCE.md).
The nightly run is [`.github/workflows/perf-nightly.yml`](../../.github/workflows/perf-nightly.yml).
Results are written to `perf/results/`, which is git-ignored.

## Never against a real database

The generator refuses, before its first write, any database that

1. is not **named** `medora_perf…` (so `medora_test`, `medora`, `postgres` and any production
   name fail);
2. is reached with `APP_ENV=production`;
3. holds a single user whose email does not end in `@perf.medora.test`;
4. already holds the synthetic dataset (rerun on a fresh database instead).

The k6 suite only signs in as `perf-doctor-NNN@perf.medora.test`, so pointed at any database the
generator did not fill, it fails at `setup()` without writing anything.

## Running it locally

Everything below uses throwaway containers on non-default ports, so nothing collides with a
developer's `docker compose` stack.

```bash
docker run -d --name medora-perf-db -p 55432:5432 -e POSTGRES_USER=perf -e POSTGRES_PASSWORD=perf \
  -e POSTGRES_DB=medora_perf_medium --shm-size=1g postgres:19-alpine \
  -c shared_buffers=1GB -c work_mem=16MB -c max_connections=200
```

```bash
docker run -d --name medora-perf-redis -p 56379:6379 redis:7-alpine
```

Then, from `backend/`, with an env file that points `DATABASE_URL` at
`postgresql://perf:perf@localhost:55432/medora_perf_medium?schema=public`, `REDIS_URL` at
`redis://localhost:56379`, `APP_ENV=test`, `PORT=3200`, `JOBS_ENABLED=false`, and freshly
generated `JWT_SECRET`, `DATA_ENCRYPTION_KEY` (`openssl rand -base64 32`) and `PERF_PASSWORD`:

```bash
npm run db:deploy && npm run db:seed:production
```

```bash
npx tsx perf/dataset/generate.ts --scale medium
```

```bash
npm run build && node dist/main.js
```

```bash
docker run --rm --network host -u "$(id -u)" -e PERF_PASSWORD \
  -v "$PWD/perf/k6:/scripts:ro" -v "$PWD/perf/results:/out" grafana/k6:1.3.0 \
  run -e PROFILE=load -e RESULTS_DIR=/out /scripts/medora.js
```

`-e PERF_PASSWORD` before the image name is docker's flag: the password reaches k6 through the
environment. Every other `-e` after `run` is k6's.

Clean up only what you created:

```bash
docker rm -f medora-perf-db medora-perf-redis
```

## The dataset

`--scale small | medium | large`, deterministic for a given `PERF_SEED` (default `32`):

|                                              |       small |      medium |       large |
| -------------------------------------------- | ----------: | ----------: | ----------: |
| Doctors                                      |          10 |          40 |         120 |
| Patients                                     |       2,000 |      20,000 |     100,000 |
| Appointments / patient (mean)                |           5 |           6 |           6 |
| Records, prescriptions, lab orders / patient | 2, 1.5, 1.5 | 2, 1.5, 1.5 | 2, 1.5, 1.5 |
| Notifications / doctor                       |       2,000 |       5,000 |       8,000 |
| Conversations × messages                     |    200 × 20 |  2,000 × 20 |  8,000 × 25 |
| Audit events                                 |      20,000 |     300,000 |   1,500,000 |

Medium generates in about three minutes and small in about 20 seconds on a 4-vCPU machine.

**Skewed, not uniform.** Patients are spread across doctors by a power law
(`⌊n^U⌋ − 1`), so a few doctors carry thousands of patients and most carry a few hundred. At
medium: min 150, median 256, max 3,792 primary patients per doctor. 15% of patients also have a
secondary doctor. Appointments run two years back and 60 days ahead, with status following time
(past ones completed, cancelled or no-show; future ones scheduled, confirmed or pending). 85% of
notifications are read, and 30% of those are archived. Prescriptions are drafts exactly when
unsigned. Audit events cover the last 60 days, so they land in both the current month's partition
and `audit_events_default`.

**Several hospitals (#119).** `--hospitals N` (default `1`, at most half the number of doctors) spreads the
same volumes over N hospitals:

```bash
npx tsx perf/dataset/generate.ts --scale medium --hospitals 4
```

Doctors take turns, one active employment each. A patient's hospital is their primary doctor's, so the
hospitals differ in size as the doctors' lists do. About 5% of patients also have a record and a primary
doctor at a second hospital, where about 30% of their visits, orders and prescriptions happen. Secondary
doctors and conversations stay inside one hospital, and audit events other than sign-ins carry the
actor's. `test/perf-dataset-hospitals.e2e-spec.ts` checks that a doctor reaches only their own
hospital's patients in it as the restricted role.

The default writes the same rows as before the option existed (`compare/fingerprint.sql`). The nightly and the
baseline comparison use it, and there is no baseline for several hospitals: do not compare a run on such a
dataset with one on the default. **No multi-hospital result has been measured yet**: take one on a quiet machine,
with 1 and with N hospitals in turn, as the restricted role, and record it in `docs/PERFORMANCE.md`.

Every doctor shares `PERF_PASSWORD`, hashed once. The audit log is read as `perf-admin@perf.medora.test`,
a Platform Admin: the ledger is administrator-only, and an administrator signs in only with a second
factor (ADR-035 §7). Its TOTP key is derived from `PERF_PASSWORD` by both the generator and the k6
script, so no credential is a constant in the repository.

## The k6 suite

| Profile      | Shape                                                                                                                 | Gates                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `smoke`      | 2 readers, 5 badge pollers, 2 dashboard pollers, 1 write/s, 30 s                                                      | Correctness: errors < 1%, checks > 99%. Latency budgets are reported, and enforced only with `STRICT=1` |
| `load`       | 20 readers, 100 badge pollers @ 10–15 s, one dashboard poller per doctor @ 10–15 s, 5 writes/s, 0.5 sign-ins/s, 3 min | Errors and the roadmap's latency budgets                                                                |
| `stress`     | Readers ramp 20 → 40 → 80 over 3 min, then hold for 1 min; the badge herd starts in lockstep; 10 writes/s             | The same: a breach marks the breaking point                                                             |
| `badge-herd` | The herd alone                                                                                                        | Badge budget                                                                                            |
| `soak`       | 1 reader iteration/s, 100 badge pollers, one dashboard poller per doctor, 1 write/s, 0.5 sign-ins/s, 30 min           | Correctness, like `smoke`: latency is reported, and enforced only with `STRICT=1`                       |
| `compare`    | A fixed 65 requests/s, 15 s of warm-up and 60 s measured; the baseline comparison runs it                             | Errors only: it is judged against the baseline                                                          |

Readers walk the doctor's day: patients (list, search, profile), appointments (list and week),
records, lab orders, prescriptions, notifications, conversations, the formulary and the lab
catalogue. On 20% of iterations the auditor pages three keyset pages of `/audit-events`.
Writes are 50% message sends, 40% notification reads and 10% patient creations.

**`soak`** holds a modest, steady load for longer than the other profiles, to show what only time
does: latency that creeps up, memory or connections that are not given back. `DURATION` and
`SOAK_RATE` (reader iterations per second, about 12 requests each) set its length and rate. The
summary also gives the latency of the first and the last quarter of the run. Watch the API's memory
and the database's connections beside it; k6 sees neither. One auditor of its own pages the audit log, and
the virtual users sign in again before their access token expires.

Its duration, its rate and any limit on it are **not approved targets**: the workload and the capacity
targets are still to be agreed (#151). A run that passes shows that nothing broke at that load for that
time, on that machine. It proves no capacity and says nothing about production. No workflow runs it.

Configuration, all as `-e NAME=value`:

| Name                                 | Default                        |                                                                    |
| ------------------------------------ | ------------------------------ | ------------------------------------------------------------------ |
| `BASE_URL`                           | `http://localhost:3200/api/v1` | Never production                                                   |
| `PERF_PASSWORD`                      | _(required)_                   |                                                                    |
| `PROFILE`                            | `smoke`                        |                                                                    |
| `DOCTORS`                            | `40`                           | How many synthetic doctors to sign in (`10` for the small dataset) |
| `VUS`, `DURATION`                    | per profile                    |                                                                    |
| `SOAK_RATE`                          | `1`                            | `soak`: reader iterations started per second, a whole number       |
| `BADGE_CLIENTS`                      | `100`                          |                                                                    |
| `READ_P95`, `BADGE_P95`, `WRITE_P95` | `200`, `50`, `500`             | ms                                                                 |
| `MAX_ERROR_RATE`                     | `0.01`                         |                                                                    |
| `REQUEST_TIMEOUT`                    | `10s`                          | A timed-out request also counts in `medora_timeouts`               |
| `ACCEPT_ENCODING`                    | `gzip, deflate, br`            | What a browser sends; `identity` measures the uncompressed path    |
| `STAGGER`                            | on (off for `stress`)          | Spread each poller's first poll over its interval                  |
| `STRICT`                             | off                            | Enforce the latency budgets on `smoke` and `soak` too              |
| `RESULTS_DIR`                        | `perf/results`                 |                                                                    |

A breached threshold makes k6 exit non-zero (99), which is what fails the nightly workflow.
`summary-<profile>.txt` holds p50, p90, p95, p99, mean and max per request kind and per endpoint;
`summary-<profile>.json` is k6's full summary.

Before the scenarios start, `setup()` checks that the signed-in doctors see their lists and that
the auditor sees the ledger. Row-Level Security answers a wrong tenant context with `200` and no
rows, which the scenarios' status checks would accept, so an unexpectedly empty list stops the run.
The dataset's last doctor has no appointments or prescriptions of their own, by construction.

## The database during a run

k6 sees only the API. Beside it, as a login with `pg_monitor`:

```bash
OUT=perf/results/database-load bash perf/database-load.sh "postgresql://perf:perf@localhost:55432/medora_perf_medium" 180
```

It takes one sample a second and prints active sessions (median, p95, maximum), lock waits and the longest one, waits inside
the server, commits per second, deadlocks, cache hits and temporary files; the samples go to a CSV file. Waits shorter than
a second can be missed. No limit is set on any of these numbers: none has been agreed (#119, #151). Processor and memory
come from the host, for example `docker stats`.

## What the nightly runs as (#246)

`APP_ENV=test`, not `staging`: staging enforces the production boot rules (ADR-056, #342), which a
runner's local values must not satisfy. The migrations, the seed and the generator use the
container's owner role. The API uses a restricted role provisioned with
[`provision-runtime-role.sql`](../prisma/roles/provision-runtime-role.sql) and a signed tenant
context, so the budgets include the Row-Level Security cost. The job stops before k6 if the API's
role is a superuser, has `BYPASSRLS` or owns a table, or if the context is not signed. Runs from
before this change (to 2026-12-05) had neither, so their numbers are not comparable. The local
recipe above runs the API as the owner; provision the role and the key the same way to compare.

## Comparing with the baseline

The budgets say whether a run was fast enough; a slow runner misses them too. So after the load
profile the nightly runs a fixed older commit and the current one **on the same runner, in turn**,
and reports how their p95 compare.

**It is report-only.** A slowdown of 20% or more, or a comparison without a conclusion, shows a warning
and the run stays as the budgets left it. Making the 20% rule fail a run needs the acceptance criteria
of the pull request that added it, and the owner's explicit approval. A failed **security check** on
either version does fail the run.

| Budgets | Comparison    | Meaning                                      |
| ------- | ------------- | -------------------------------------------- |
| Met     | No slowdown   | Healthy                                      |
| Met     | Slowdown      | Medora got slower                            |
| Missed  | Slowdown      | Medora probably got slower                   |
| Missed  | No slowdown   | No large slowdown found: look at the runner  |
| Any     | No conclusion | **Not a pass.** The summary gives the reason |

**The baseline** is the full commit SHA in [`compare/baseline.json`](compare/baseline.json). Nothing
updates it: small slowdowns would each become the new normal. It changes only in an approved pull
request that gives the reason and compares the old baseline with the new one. Reasons are that it no
longer builds, that the workload or the dataset changed, or that a new level was accepted.

**Equal conditions.** `compare/sides.sh` gives each version its own new database
(`medora_perf_cmp_*`), Redis database and process, all on the same servers, with the same Node,
settings and keys. Each version applies its own migrations, dependencies and dataset generator; the
comparison stops if the row counts or their spread over the doctors differ (`compare/fingerprint.sql`).
Both run as the restricted role with the signed tenant context, and `sides.sh verify` checks both
before and after the load.

**The work.** The `compare` profile of the one k6 script sends 65 requests/s whatever the answers
take, so a slow version cannot get less work. Request number _n_ is the same request for both. There
are 8 pairs; the first version of a pair alternates, and only one version is under load at a time.

**65 requests/s** is the `load` profile's traffic with fewer list reads: 50.7 list, chart and audit
reads, 0.8 dashboards, 8 badge polls, 5 writes and 0.5 sign-ins. It is about 80% of the lowest rate the
`load` profile reached on the 4-CPU runners after #440 (82 requests/s), so a slow runner should still
keep up. It is **not** a forecast of a clinic's traffic, a capacity limit, or the full load, and a
slowdown that appears only near saturation can be missed: the `load` profile and its budgets remain
the check for that.

**The result** per metric (general reads, badge count) is the **median** of the 8 ratios of p95,
current / baseline, so a pair in which the runner stalled during one run cannot decide it. The second
smallest and second largest ratio give a 93% interval. The verdict takes the worse of the two metrics:
from 1.10 a warning, from 1.20 a slowdown.

**A pair is unusable** if in either run requests were never sent, 1% or more failed, the request count
is unexpected, or k6 gave no result. All 8 pairs are always measured, none is repeated, and every
unusable one is listed. None is dropped either, because a slower Medora may be what spoiled it: the
result is calculated as if the current version had been infinitely fast in those pairs, and again as if
infinitely slow. If the two differ, there is **no conclusion**. With 4 or more unusable pairs there
never is one. A usable pair whose ratio is 1.5 times away from the median is listed as disturbed, and
counts like the others.

**The pairs must agree.** A warning or slowdown is reported only if the 93% interval of a metric that
reaches it is entirely above ×1. Otherwise there is no conclusion: on a busy runner, identical code
once came out at ×1.25 with an interval from ×0.78 to ×1.47. The summary then says what it looks like.
With 2 or more unusable pairs the interval has no lower end, so a slowdown can only be suspected.
"No slowdown" does not say how small a slowdown the run could have seen; the interval does.

**A slow runner or a slower Medora?** When a budget is missed, the summary also shows the badge p95 of
the baseline in the comparison. In 48 runs up to 2026-12-27 it was 9.9 to 15.7 ms where the 50 ms badge
budget was met and 15.5 to 25.8 ms where it was missed. That points to slow machines, but the ranges
touch, so a value near 15.6 ms decides nothing. The number is for information only, and the run stays
failed.

The steps "Build" and "Generate the synthetic dataset" show the same before the load starts, because
they are fixed work. Over 78 runs up to 2026-12-29, the badge budget was missed in 0 of 34 where the two
together took 28 s or less, in 9 of 23 at 29 to 35 s, and in 20 of 21 at 36 s or more.

**Validating the method.** A manual run takes `comparison`: `self` (this commit against itself; must
find nothing), `self-slowed` (every response of one side 40% slower, `compare/slow-down.ts`; must be
found) and `self-busy` (two CPU-bound loops beside both; must find nothing). On the slowest runners
`self-busy` cannot send its 65 requests/s, so it ends without a conclusion.

**How small a slowdown it finds.** Calculated, not measured: the pairs of 34 same-version runs, each
used in both directions, with one side multiplied by a known factor.

| Real slowdown | No slowdown | No conclusion | Warning | Slowdown |
| ------------: | ----------: | ------------: | ------: | -------: |
|          none |          64 |             3 |       1 |        0 |
|           10% |          19 |            10 |      37 |        2 |
|           20% |           1 |             4 |      16 |       47 |
|           25% |           0 |             2 |       2 |       64 |
|           40% |           0 |             0 |       0 |       68 |

So a false _warning_ is possible, and a slowdown of 10% can go unseen.
