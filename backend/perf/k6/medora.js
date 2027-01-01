/**
 * Medora load suite (RM M32.1 / M32.2) — k6.
 *
 *   k6 run -e BASE_URL=http://localhost:3200/api/v1 -e PERF_PASSWORD=… \
 *          -e PROFILE=smoke|load|stress|badge-herd|soak|compare  perf/k6/medora.js
 *
 * It signs in the synthetic doctors `perf/dataset/generate.ts` creates
 * (`perf-doctor-NNN@perf.medora.test`) and drives the API the way the
 * clinic's clients do. Requests are tagged `kind` (read | badge | write |
 * auth) and `endpoint`, and the thresholds are the roadmap's targets
 * (M32.2), per kind:
 *
 *   reads p95 < 200 ms · badge p95 < 50 ms · writes p95 < 500 ms
 *
 * A breached threshold fails the run (non-zero exit), which is what
 * makes the nightly workflow fail.
 *
 * ## Configuration (all `-e NAME=value`)
 *
 * | Name | Default | |
 * |---|---|---|
 * | `BASE_URL` | `http://localhost:3200/api/v1` | The API under test — never production |
 * | `PERF_PASSWORD` | *(required)* | The synthetic doctors' password |
 * | `PROFILE` | `smoke` | `smoke`, `load`, `stress`, `badge-herd`, `soak`, `compare` |
 * | `DOCTORS` | `40` | How many synthetic doctors to sign in |
 * | `VUS` | per profile | Readers (load / stress peak) |
 * | `DURATION` | per profile | e.g. `3m` |
 * | `SOAK_RATE` | `1` | `soak`: reader iterations started per second |
 * | `BADGE_CLIENTS` | `100` | Polling clients in the badge herd |
 * | `READ_P95`, `BADGE_P95`, `WRITE_P95` | `200`, `50`, `500` | ms |
 * | `MAX_ERROR_RATE` | `0.01` | Fraction of failed requests allowed |
 * | `RESULTS_DIR` | `perf/results` | Where the summaries are written |
 * | `REQUEST_TIMEOUT` | `10s` | Per request; timeouts also count in `medora_timeouts` |
 * | `ACCEPT_ENCODING` | `gzip, deflate, br` | `identity` measures the uncompressed path |
 * | `STAGGER` | `1` (`0` for stress) | Spread each poller's first poll over its interval |
 * | `STRICT` | `0` | `1` enforces the latency budgets on smoke and soak too |
 *
 * `perf/README.md` has the profiles and how to run it.
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3200/api/v1';
const PASSWORD = __ENV.PERF_PASSWORD;
const PROFILE = __ENV.PROFILE || 'smoke';
const DOCTORS = Number(__ENV.DOCTORS || 40);
const BADGE_CLIENTS = Number(__ENV.BADGE_CLIENTS || 100);
const RESULTS_DIR = __ENV.RESULTS_DIR || 'perf/results';
const TIMEOUT = __ENV.REQUEST_TIMEOUT || '10s';
/** What a browser offers. `identity` measures the uncompressed path. */
const ACCEPT_ENCODING = __ENV.ACCEPT_ENCODING || 'gzip, deflate, br';

const READ_P95 = Number(__ENV.READ_P95 || 200);
const BADGE_P95 = Number(__ENV.BADGE_P95 || 50);
const WRITE_P95 = Number(__ENV.WRITE_P95 || 500);
const MAX_ERROR_RATE = Number(__ENV.MAX_ERROR_RATE || 0.01);

if (!PASSWORD) throw new Error('PERF_PASSWORD is required (the synthetic doctors’ password)');

/** Requests that ran out of time, counted apart from other failures. */
const timeouts = new Counter('medora_timeouts');

const ENDPOINTS = [
  'patients',
  'patients-search',
  'patient-profile',
  'appointments-list',
  'appointments-week',
  'medical-records',
  'lab-orders',
  'prescriptions',
  'notifications',
  'conversations',
  'formulary',
  'lab-catalogue',
  'audit-events',
  'dashboard',
  'badge-counts',
  'message-send',
  'notification-read',
  'patient-create',
  'login',
];

/** The kinds `soak` reports for the first and the last quarter of the run. */
const SOAK_KINDS = ['read', 'badge', 'write'];

/**
 * The baseline comparison (perf/README.md): a fixed 65 requests/s, however
 * fast the API answers, so two versions get the same work. The mix is the
 * `load` profile's, with fewer list reads; one iteration is one request, and
 * its content depends only on its number. 15 s of warm-up are tagged apart
 * from the 60 s that count.
 */
function compareScenarios() {
  const result = {};
  for (const [phase, startTime, duration] of [
    ['warmup', '0s', '15s'],
    ['measure', '15s', '60s'],
  ])
    for (const [name, exec, rate, timeUnit, vus] of [
      ['reads', 'compareRead', 507, '10s', 100],
      ['dashboard', 'compareDashboard', 4, '5s', 10],
      ['badge', 'compareBadge', 8, '1s', 20],
      ['writes', 'compareWrite', 5, '1s', 20],
      ['auth', 'compareLogin', 1, '2s', 4],
    ])
      result[`${name}_${phase}`] = {
        executor: 'constant-arrival-rate',
        exec,
        rate,
        timeUnit,
        startTime,
        duration,
        preAllocatedVUs: vus,
        maxVUs: vus,
        tags: { phase },
      };
  return result;
}

/** Each profile's scenarios. Readers loop with think time; pollers poll. */
function scenarios() {
  const duration = __ENV.DURATION;
  const vus = __ENV.VUS ? Number(__ENV.VUS) : undefined;

  const reads = (count, length) => ({
    executor: 'constant-vus',
    exec: 'reader',
    vus: count,
    duration: length,
  });
  const herd = (count, length) => ({
    executor: 'constant-vus',
    exec: 'badgePoller',
    vus: count,
    duration: length,
  });
  const dashboards = (count, length) => ({
    executor: 'constant-vus',
    exec: 'dashboardPoller',
    vus: count,
    duration: length,
  });
  const writes = (rate, length) => ({
    executor: 'constant-arrival-rate',
    exec: 'writer',
    rate,
    timeUnit: '1s',
    duration: length,
    preAllocatedVUs: Math.max(4, rate * 2),
    maxVUs: Math.max(8, rate * 4),
  });
  const logins = (length) => ({
    executor: 'constant-arrival-rate',
    exec: 'signer',
    rate: 1,
    timeUnit: '2s',
    duration: length,
    preAllocatedVUs: 2,
    maxVUs: 4,
  });

  switch (PROFILE) {
    case 'smoke': {
      const d = duration || '30s';
      return {
        reads: reads(vus || 2, d),
        badge: herd(5, d),
        dashboard: dashboards(2, d),
        writes: writes(1, d),
        auth: logins(d),
      };
    }
    case 'load': {
      const d = duration || '3m';
      return {
        reads: reads(vus || 20, d),
        badge: herd(BADGE_CLIENTS, d),
        dashboard: dashboards(DOCTORS, d),
        writes: writes(5, d),
        auth: logins(d),
      };
    }
    case 'stress': {
      const peak = vus || 80;
      return {
        reads: {
          executor: 'ramping-vus',
          exec: 'reader',
          startVUs: 1,
          stages: [
            { duration: '1m', target: Math.round(peak / 4) },
            { duration: '1m', target: Math.round(peak / 2) },
            { duration: '1m', target: peak },
            { duration: '1m', target: peak },
            { duration: '30s', target: 0 },
          ],
        },
        badge: herd(BADGE_CLIENTS, duration || '4m30s'),
        writes: writes(10, duration || '4m30s'),
      };
    }
    case 'badge-herd': {
      const d = duration || '3m';
      return { badge: herd(BADGE_CLIENTS, d) };
    }
    // Steady, and at a fixed arrival rate, so an API that gets slower over the
    // run is not sent less work.
    case 'soak': {
      const d = duration || '30m';
      const rate = Number(__ENV.SOAK_RATE || 1);
      if (!Number.isInteger(rate) || rate < 1)
        throw new Error('SOAK_RATE must be a whole number of iterations per second, 1 or more');
      return {
        reads: {
          executor: 'constant-arrival-rate',
          exec: 'reader',
          rate,
          timeUnit: '1s',
          duration: d,
          preAllocatedVUs: rate * 10,
          maxVUs: rate * 40,
        },
        audit: { executor: 'constant-vus', exec: 'auditReader', vus: 1, duration: d },
        badge: herd(BADGE_CLIENTS, d),
        dashboard: dashboards(DOCTORS, d),
        writes: writes(1, d),
        auth: logins(d),
      };
    }
    case 'compare':
      return compareScenarios();
    default:
      throw new Error(`Unknown PROFILE "${PROFILE}"`);
  }
}

/**
 * The roadmap's targets per kind, plus a threshold per endpoint that
 * cannot fail (`p(95)<1e9`) — k6 reports percentiles only for metrics a
 * threshold names, and the per-endpoint table is what finds the slowest.
 */
function thresholds() {
  // Smoke proves the suite and the API work; its handful of samples are
  // mostly cold cache misses, so it gates on correctness only unless
  // STRICT=1. Every other profile gates on the roadmap's latency targets.
  // `compare` is judged against the baseline, not against the budgets, which
  // the `load` profile enforces. `soak` has no approved targets yet (#151).
  const latency = !['smoke', 'compare', 'soak'].includes(PROFILE) || __ENV.STRICT === '1';
  const result = {
    http_req_failed: [`rate<${MAX_ERROR_RATE}`],
    'http_req_failed{kind:setup}': ['rate<0.01'],
    checks: ['rate>0.99'],
  };
  for (const [kind, budget] of [
    ['read', READ_P95],
    ['badge', BADGE_P95],
    ['write', WRITE_P95],
  ]) {
    result[`http_req_duration{kind:${kind}}`] = [latency ? `p(95)<${budget}` : 'p(95)<1000000000'];
  }
  if (PROFILE === 'compare') {
    for (const kind of ['read', 'badge', 'write'])
      result[`http_req_duration{kind:${kind},phase:measure}`] = ['p(95)<1000000000'];
    result['http_reqs{phase:measure}'] = ['count>0'];
  }
  if (PROFILE === 'soak')
    for (const kind of SOAK_KINDS)
      for (const window of ['first', 'last'])
        result[`http_req_duration{kind:${kind},window:${window}}`] = ['p(95)<1000000000'];
  for (const endpoint of ENDPOINTS)
    result[`http_req_duration{endpoint:${endpoint}}`] = ['p(95)<1000000000'];
  return result;
}

export const options = {
  scenarios: scenarios(),
  thresholds: thresholds(),
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  setupTimeout: '5m',
  discardResponseBodies: false,
};

const json = { 'Content-Type': 'application/json', 'Accept-Encoding': ACCEPT_ENCODING };

function call(method, path, kind, endpoint, token, body) {
  const params = {
    headers: Object.assign(
      { Authorization: `Bearer ${token}`, 'Accept-Encoding': ACCEPT_ENCODING },
      body ? json : {},
    ),
    tags: { kind, endpoint },
    timeout: TIMEOUT,
  };
  const response = http.request(
    method,
    `${BASE_URL}${path}`,
    body ? JSON.stringify(body) : null,
    params,
  );
  if (response.error_code === 1050) timeouts.add(1, { kind, endpoint });
  return response;
}

function signIn(email, kind) {
  const response = http.post(
    `${BASE_URL}/auth/login`,
    JSON.stringify({ email, password: PASSWORD, rememberMe: false }),
    { headers: json, tags: { kind, endpoint: 'login' }, timeout: TIMEOUT },
  );
  check(response, { 'signed in': (r) => r.status === 200 });
  return response.status === 200 ? response.json('data.accessToken') : null;
}

const doctorEmail = (n) => `perf-doctor-${String(n).padStart(3, '0')}@perf.medora.test`;

/**
 * The current TOTP code (RFC 6238: SHA-1, six digits, 30 s) for the perf
 * admin, whose key the dataset generator derives from PERF_PASSWORD the
 * same way (`perfTotpKey` in `perf/dataset/generate.ts`).
 */
function perfTotp() {
  const key = crypto.sha256(`medora-perf-totp:${PASSWORD}`, 'binary').slice(0, 20);
  const step = Math.floor(Date.now() / 1000 / 30);
  const counter = new Uint8Array(8);
  for (let i = 7, rest = step; i >= 0; i -= 1, rest = Math.floor(rest / 256))
    counter[i] = rest % 256;
  const mac = new Uint8Array(crypto.hmac('sha1', key, counter.buffer, 'binary'));
  const offset = mac[19] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(binary % 1000000).padStart(6, '0');
}

/**
 * The audit-log reader. The ledger is administrator-only (T6) and an
 * administrator signs in only with a second factor (ADR-035 §7), so this
 * is the generator's TOTP-enrolled Platform Admin: password, then code.
 */
function signInAuditor() {
  const first = http.post(
    `${BASE_URL}/auth/login`,
    JSON.stringify({ email: 'perf-admin@perf.medora.test', password: PASSWORD, rememberMe: false }),
    { headers: json, tags: { kind: 'setup', endpoint: 'login' }, timeout: TIMEOUT },
  );
  const otpToken = first.status === 200 ? first.json('data.otpToken') : null;
  if (!otpToken) {
    check(first, { 'auditor challenged': () => false });
    return null;
  }
  const second = http.post(
    `${BASE_URL}/auth/otp/verify`,
    JSON.stringify({ otpToken, code: perfTotp() }),
    { headers: json, tags: { kind: 'setup', endpoint: 'login' }, timeout: TIMEOUT },
  );
  check(second, { 'auditor signed in': (r) => r.status === 200 });
  return second.status === 200 ? second.json('data.accessToken') : null;
}

/**
 * The lists the readers page through. The dataset gives every doctor but the
 * last a share of each (`skewed()` in `perf/dataset/generate.ts` never picks
 * the last one), so at most one signed-in doctor may see an empty list.
 */
const DATA_CHECKS = {
  appointments: '/appointments?view=list&page=1&pageSize=20',
  'medical-records': '/medical-records?pageSize=20',
  'lab-orders': '/lab-orders?pageSize=20',
  prescriptions: '/prescriptions?pageSize=20',
};

/** The same for every reader, so never legitimately empty. */
const SHARED_CHECKS = {
  formulary: '/medications?q=Am&pageSize=20',
  'lab-catalogue': '/lab-tests/catalogue?pageSize=20',
};

/**
 * The scenarios check status codes only, and Row-Level Security answers a
 * wrong tenant context with 200 and no rows: fast, green and meaningless. So
 * the run stops here unless the doctors see their data. Setup traffic is
 * tagged `kind:setup`, which no latency budget covers.
 */
function requireData(doctors, auditorToken) {
  const items = (path, token) => {
    const response = call('GET', path, 'setup', 'setup', token);
    return response.status === 200 ? (response.json('data.items') || []).length : 0;
  };
  const problems = [];
  const expect = (name, empty, allowed) => {
    if (empty.length > allowed) problems.push(`${name}: empty for doctor(s) ${empty.join(', ')}`);
    else if (empty.length > 0) console.log(`${name}: empty for doctor ${empty[0]}, as expected`);
  };
  const without = (test) => doctors.filter((doctor) => !test(doctor)).map((doctor) => doctor.n);

  if (doctors.length < DOCTORS)
    problems.push(`only ${doctors.length} of ${DOCTORS} doctors signed in`);
  expect(
    'patients',
    without((d) => d.patientIds.length > 0),
    1,
  );
  expect(
    'unread notifications',
    without((d) => d.notificationIds.length > 0),
    0,
  );
  expect(
    'conversations',
    without((d) => d.threadId !== null),
    0,
  );
  for (const [name, path] of Object.entries(DATA_CHECKS))
    expect(
      name,
      without((d) => items(path, d.token) > 0),
      1,
    );
  for (const [name, path] of Object.entries(SHARED_CHECKS))
    if (items(path, doctors[0].token) === 0) problems.push(`${name}: empty`);
  if (auditorToken === null || items('/audit-events?pageSize=50', auditorToken) === 0)
    problems.push('audit-events: empty for the auditor');

  if (problems.length > 0)
    throw new Error(`The workload would measure empty answers — ${problems.join('; ')}`);
}

/** Signs every doctor in once, and gathers the ids the scenarios act on. */
export function setup() {
  const doctors = [];
  for (let n = 1; n <= DOCTORS; n += 1) {
    const token = signIn(doctorEmail(n), 'setup');
    if (token === null) continue;

    const patients =
      call('GET', '/patients?pageSize=20', 'setup', 'setup', token).json('data.items') || [];
    const unread =
      call('GET', '/notifications?status=unread&pageSize=50', 'setup', 'setup', token).json(
        'data.items',
      ) || [];
    // A thread the doctor is already in (the dataset creates them), for the
    // message writes — so the suite never needs another account's id.
    const threads =
      call('GET', '/conversations?pageSize=1', 'setup', 'setup', token).json('data.items') || [];
    doctors.push({
      n,
      token,
      patientIds: patients.map((p) => p.id),
      notificationIds: unread.map((item) => item.id),
      threadId: threads.length > 0 ? threads[0].id : null,
    });
  }
  if (doctors.length === 0)
    throw new Error('No synthetic doctor could sign in — is the dataset generated?');
  const auditorToken = signInAuditor();
  requireData(doctors, auditorToken);
  if (PROFILE === 'compare') return { doctors, auditorToken, auditPages: auditPages(auditorToken) };
  return { doctors, auditorToken };
}

/** The first three audit pages, as paths: `compare` reads them out of order. */
function auditPages(token) {
  const pages = ['/audit-events?pageSize=50'];
  while (pages.length < 3) {
    const cursor = call('GET', pages[pages.length - 1], 'setup', 'setup', token).json(
      'data.nextCursor',
    );
    if (!cursor) throw new Error('The audit log has fewer than three pages');
    pages.push(`/audit-events?pageSize=50&cursor=${encodeURIComponent(cursor)}`);
  }
  return pages;
}

function doctorFor(data) {
  const doctor = data.doctors[(__VU - 1) % data.doctors.length];
  if (PROFILE !== 'soak') return doctor;
  tagWindow();
  const token = soakToken(doctor.token, () => signIn(doctorEmail(doctor.n), 'auth'));
  return Object.assign({}, doctor, { token });
}

/** Tags what this iteration sends with its quarter of the run: `first`, `last` or `middle`. */
function tagWindow() {
  const { progress } = exec.scenario;
  exec.vu.metrics.tags.window = progress < 0.25 ? 'first' : progress >= 0.75 ? 'last' : 'middle';
}

/**
 * `soak` outlives an access token (15 minutes by default), so each VU signs in
 * again once 50 to 80% of its token's life is over; the spread keeps the VUs
 * from doing it together. The other profiles are shorter than one token.
 */
const RENEW_AFTER = 0.5 + Math.random() * 0.3;
let vuToken = null;

function soakToken(fromSetup, renew) {
  if (vuToken === null) vuToken = fromSetup;
  const { iat, exp } = JSON.parse(encoding.b64decode(vuToken.split('.')[1], 'rawurl', 's'));
  if (Date.now() / 1000 > iat + (exp - iat) * RENEW_AFTER) vuToken = renew() || vuToken;
  return vuToken;
}

const think = (low, high) => sleep(low + Math.random() * (high - low));

/**
 * Real clients do not open the app in the same millisecond. A poller's
 * first request is delayed by a random part of its interval, so the herd
 * is spread the way a clinic's is. `STAGGER=0` (and the stress profile)
 * keep the synchronized start, which measures the cold-restart herd — a
 * real event, reported separately, not hidden.
 */
const STAGGER = (__ENV.STAGGER || (PROFILE === 'stress' ? '0' : '1')) === '1';

function staggerFirst(interval) {
  if (STAGGER && exec.vu.iterationInScenario === 0) sleep(Math.random() * interval);
}

/** A clinician working through lists, charts and the formulary. */
export function reader(data) {
  const doctor = doctorFor(data);
  const t = doctor.token;
  const ok = (r) => r.status === 200;

  check(call('GET', '/patients?page=1&pageSize=20', 'read', 'patients', t), { patients: ok });
  check(call('GET', '/patients?q=Haddad&pageSize=20', 'read', 'patients-search', t), {
    search: ok,
  });
  if (doctor.patientIds.length > 0) {
    const id = doctor.patientIds[Math.floor(Math.random() * doctor.patientIds.length)];
    check(call('GET', `/patients/${id}/profile`, 'read', 'patient-profile', t), { profile: ok });
  }
  check(call('GET', '/appointments?view=list&page=1&pageSize=20', 'read', 'appointments-list', t), {
    apts: ok,
  });
  check(call('GET', '/appointments?view=week', 'read', 'appointments-week', t), { week: ok });
  check(call('GET', '/medical-records?pageSize=20', 'read', 'medical-records', t), { records: ok });
  check(call('GET', '/lab-orders?pageSize=20', 'read', 'lab-orders', t), { labs: ok });
  check(call('GET', '/prescriptions?pageSize=20', 'read', 'prescriptions', t), { rx: ok });
  check(call('GET', '/notifications?pageSize=20', 'read', 'notifications', t), { feed: ok });
  check(call('GET', '/conversations?pageSize=20', 'read', 'conversations', t), { threads: ok });
  check(call('GET', '/medications?q=Am&pageSize=20', 'read', 'formulary', t), { formulary: ok });
  check(call('GET', '/lab-tests/catalogue?pageSize=20', 'read', 'lab-catalogue', t), {
    catalogue: ok,
  });

  // Audit pagination (keyset): one reader iteration in five, as the
  // auditor (the perf Platform Admin; see `signInAuditor`), walks three
  // pages. A failed auditor sign-in already failed a setup check. In `soak`
  // that is `auditReader`'s work.
  if (PROFILE !== 'soak' && data.auditorToken && Math.random() < 0.2) walkAudit(data.auditorToken);
  think(1, 3);
}

/** Three keyset pages of the audit log. */
function walkAudit(token) {
  let cursor = null;
  for (let page = 0; page < 3; page += 1) {
    const response = call(
      'GET',
      `/audit-events?pageSize=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      'read',
      'audit-events',
      token,
    );
    check(response, { audit: (r) => r.status === 200 });
    cursor = response.status === 200 ? response.json('data.nextCursor') : null;
    if (!cursor) break;
  }
}

/**
 * The auditor of `soak`: one VU of its own, so that a single VU renews the
 * auditor's two-step sign-in, not every reader.
 */
export function auditReader(data) {
  tagWindow();
  walkAudit(soakToken(data.auditorToken, signInAuditor));
  think(3, 6);
}

/** The shell's badge poll, every 10–15 s (the M32.1 herd). */
export function badgePoller(data) {
  staggerFirst(15);
  const doctor = doctorFor(data);
  check(call('GET', '/notifications/badge-counts', 'badge', 'badge-counts', doctor.token), {
    badge: (r) => r.status === 200,
  });
  think(10, 15);
}

/** The doctor Overview's poll, every 10–15 s (M27.1's budget). */
export function dashboardPoller(data) {
  staggerFirst(15);
  const doctor = doctorFor(data);
  check(call('GET', '/dashboard/doctor', 'read', 'dashboard', doctor.token), {
    dashboard: (r) => r.status === 200,
  });
  think(10, 15);
}

/** Writes: a message, a notification read, now and then a registration. */
export function writer(data) {
  const doctor = doctorFor(data);
  const t = doctor.token;
  const roll = Math.random();

  if (roll < 0.5 && doctor.threadId) {
    check(
      call('POST', `/conversations/${doctor.threadId}/messages`, 'write', 'message-send', t, {
        body: 'Load-suite message',
      }),
      {
        sent: (r) => r.status === 201,
      },
    );
  } else if (roll < 0.9 && doctor.notificationIds.length > 0) {
    const id = doctor.notificationIds[Math.floor(Math.random() * doctor.notificationIds.length)];
    check(call('POST', `/notifications/${id}/read`, 'write', 'notification-read', t), {
      read: (r) => r.status === 204,
    });
  } else {
    registerPatient(t);
  }
}

function registerPatient(token) {
  check(
    call('POST', '/patients', 'write', 'patient-create', token, {
      fullName: 'Load Suite Patient',
      dateOfBirth: '1990-01-01',
      gender: 'female',
      bloodType: 'A+',
      phone: '+20 109 555 0000',
      allergies: [],
      chronicConditions: [],
    }),
    { registered: (r) => r.status === 201 },
  );
}

/** Sign-in under load: Argon2id is deliberately expensive. */
export function signer() {
  signIn(doctorEmail(1 + Math.floor(Math.random() * DOCTORS)), 'auth');
}

/**
 * The `compare` profile's requests. Request number i is the same request for
 * both versions; `Math.random` appears nowhere below.
 */
const nth = (items, i) => items[i % items.length];

/** One `reader` iteration's lists, in its order; a null path is a patient's profile. */
const COMPARE_READS = [
  ['patients', '/patients?page=1&pageSize=20'],
  ['patients-search', '/patients?q=Haddad&pageSize=20'],
  ['patient-profile', null],
  ['appointments-list', '/appointments?view=list&page=1&pageSize=20'],
  ['appointments-week', '/appointments?view=week'],
  ['medical-records', '/medical-records?pageSize=20'],
  ['lab-orders', '/lab-orders?pageSize=20'],
  ['prescriptions', '/prescriptions?pageSize=20'],
  ['notifications', '/notifications?pageSize=20'],
  ['conversations', '/conversations?pageSize=20'],
  ['formulary', '/medications?q=Am&pageSize=20'],
  ['lab-catalogue', '/lab-tests/catalogue?pageSize=20'],
];

/** `reader`'s proportions: five times its lists, then three audit pages. */
export function compareRead(data) {
  const i = exec.scenario.iterationInTest;
  const cycle = COMPARE_READS.length * 5 + data.auditPages.length;
  const at = i % cycle;
  const ok = { read: (r) => r.status === 200 };
  if (at >= COMPARE_READS.length * 5) {
    const page = data.auditPages[at - COMPARE_READS.length * 5];
    check(call('GET', page, 'read', 'audit-events', data.auditorToken), ok);
    return;
  }
  const doctor = nth(data.doctors, i);
  const [endpoint, path] = nth(COMPARE_READS, at);
  if (path !== null) {
    check(call('GET', path, 'read', endpoint, doctor.token), ok);
    return;
  }
  // The dataset's last doctor may have no patients: use the first doctor's.
  const owner = doctor.patientIds.length > 0 ? doctor : data.doctors[0];
  const id = nth(owner.patientIds, Math.floor(i / cycle));
  check(call('GET', `/patients/${id}/profile`, 'read', endpoint, owner.token), ok);
}

export function compareDashboard(data) {
  const doctor = nth(data.doctors, exec.scenario.iterationInTest);
  check(call('GET', '/dashboard/doctor', 'read', 'dashboard', doctor.token), {
    dashboard: (r) => r.status === 200,
  });
}

export function compareBadge(data) {
  const doctor = nth(data.doctors, exec.scenario.iterationInTest);
  check(call('GET', '/notifications/badge-counts', 'badge', 'badge-counts', doctor.token), {
    badge: (r) => r.status === 200,
  });
}

/** `writer`'s proportions: of 20 writes, 10 messages, 8 notification reads, 2 patients. */
export function compareWrite(data) {
  const i = exec.scenario.iterationInTest;
  const turn = Math.floor(i / 20);
  const at = i % 20;
  const doctor = nth(data.doctors, i + turn);
  if (at % 2 === 0) {
    const path = `/conversations/${doctor.threadId}/messages`;
    check(
      call('POST', path, 'write', 'message-send', doctor.token, { body: 'Load-suite message' }),
      { sent: (r) => r.status === 201 },
    );
  } else if (at % 10 !== 9) {
    const path = `/notifications/${nth(doctor.notificationIds, i)}/read`;
    check(call('POST', path, 'write', 'notification-read', doctor.token), {
      read: (r) => r.status === 204,
    });
  } else {
    registerPatient(doctor.token);
  }
}

export function compareLogin() {
  signIn(doctorEmail(1 + (exec.scenario.iterationInTest % DOCTORS)), 'auth');
}

/** A readable table plus the raw JSON, under `RESULTS_DIR`. */
export function handleSummary(summary) {
  const rows = [];
  const pick = (name) => summary.metrics[name] && summary.metrics[name].values;
  const ms = (value) => (value === undefined ? '—' : value.toFixed(1));
  const line = (label, values) =>
    rows.push(
      `${label.padEnd(22)} ${String(values.count || 0).padStart(7)} ${ms(values.avg).padStart(8)} ${ms(values.med).padStart(8)} ${ms(values['p(90)']).padStart(8)} ${ms(values['p(95)']).padStart(8)} ${ms(values['p(99)']).padStart(8)} ${ms(values.max).padStart(9)}`,
    );

  rows.push(`Medora k6 — profile "${PROFILE}" against ${BASE_URL}`);
  rows.push(
    `${'metric (ms)'.padEnd(22)} ${'count'.padStart(7)} ${'avg'.padStart(8)} ${'p50'.padStart(8)} ${'p90'.padStart(8)} ${'p95'.padStart(8)} ${'p99'.padStart(8)} ${'max'.padStart(9)}`,
  );
  for (const kind of ['read', 'badge', 'write', 'auth']) {
    const values = pick(`http_req_duration{kind:${kind}}`);
    if (values && values.count) line(`kind:${kind}`, values);
  }
  if (PROFILE === 'soak')
    for (const kind of SOAK_KINDS)
      for (const window of ['first', 'last']) {
        const values = pick(`http_req_duration{kind:${kind},window:${window}}`);
        if (values && values.count) line(`${kind}, ${window} quarter`, values);
      }
  rows.push('');
  for (const endpoint of ENDPOINTS) {
    const values = pick(`http_req_duration{endpoint:${endpoint}}`);
    if (values && values.count) line(endpoint, values);
  }
  const requests = pick('http_reqs') || {};
  const failed = pick('http_req_failed') || {};
  const timedOut = pick('medora_timeouts') || {};
  const received = pick('data_received') || {};
  const dropped = pick('dropped_iterations') || {};
  rows.push('');
  rows.push(
    `requests ${String(requests.count || 0)} · ${(requests.rate || 0).toFixed(1)} req/s · failed ${((failed.rate || 0) * 100).toFixed(2)}% · timeouts ${String(timedOut.count || 0)} · dropped iterations ${String(dropped.count || 0)}`,
  );
  rows.push(
    `received ${((received.count || 0) / 1048576).toFixed(1)} MiB (${((received.rate || 0) / 1024).toFixed(1)} KiB/s) · Accept-Encoding "${ACCEPT_ENCODING}"`,
  );
  const breached = Object.entries(summary.metrics)
    .filter(
      ([, metric]) => metric.thresholds && Object.values(metric.thresholds).some((t) => !t.ok),
    )
    .map(([name]) => name);
  rows.push(
    breached.length === 0 ? 'thresholds: all met' : `thresholds BREACHED: ${breached.join(', ')}`,
  );

  const text = `${rows.join('\n')}\n`;
  return {
    stdout: text,
    [`${RESULTS_DIR}/summary-${PROFILE}.txt`]: text,
    [`${RESULTS_DIR}/summary-${PROFILE}.json`]: JSON.stringify(summary, null, 2),
  };
}
