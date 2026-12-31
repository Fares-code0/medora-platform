import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PinoLogger } from 'nestjs-pino';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { claimTotpStep } from '../src/modules/auth/services/totp-claim';
import { TwoFactorService } from '../src/modules/auth/services/two-factor.service';
import { EnvelopeService } from '../src/shared/crypto';
import { PrismaService, runAsSystem } from '../src/shared/database';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as, PASSWORD } from './support/hospital-admin-fixture';
import { closeThenDrop, createIsolatedDatabase } from './support/isolated-database';
import { raceOnRow } from './support/row-race';
import { forgetUsedCode, totpCode } from './support/totp';

/**
 * #413 (RFC 6238 §5.2): an authenticator code is accepted once per account,
 * wherever it is given, and a clock that is a step off still works.
 */
let harness: AuthHarness;

const V1 = '/api/v1';
const post = (path: string, body: object, token?: string) =>
  request(harness.server)
    .post(`${V1}${path}`)
    .set(token === undefined ? {} : as(token))
    .send(body);
const answer = (response: request.Response) => [response.status, errorBody(response).code];

beforeAll(async () => {
  harness = await createAuthHarness('code-single-use');
}, 120_000);

beforeEach(async () => {
  await harness.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await harness.reset();
  await harness.close();
});

async function signedIn(local: string): Promise<{ email: string; token: string }> {
  const email = testEmail(local);
  await post('/auth/register', registrationBody({ email })).expect(201);
  await markVerified(harness.prisma, email);
  const login = await post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200);
  return { email, token: dataOf<{ accessToken: string }>(login).accessToken };
}

const setup = async (token: string) =>
  dataOf<{ secret: string; recoveryCodes: string[] }>(
    await post('/me/2fa/setup', { password: PASSWORD }, token).expect(200),
  );
const secretFrom = async (token: string): Promise<string> => (await setup(token)).secret;

/** An account with two-factor on, and the code that turned it on. */
async function enrolled(local: string) {
  const { email, token } = await signedIn(local);
  const { secret, recoveryCodes } = await setup(token);
  const code = totpCode(secret);
  await post('/me/2fa/enable', { code }, token).expect(204);
  return { email, token, secret, code, recoveryCodes };
}

async function challenge(email: string): Promise<string> {
  const login = await post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200);
  return dataOf<{ otpToken: string }>(login).otpToken;
}
const verify = (otpToken: string, code: string) => post('/auth/otp/verify', { otpToken, code });
const redeem = (otpToken: string, recoveryCode: string) => post('/auth/otp/recovery', { otpToken, recoveryCode });
const credentialOf = (email: string) =>
  harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } });
const failedAttempts = async (email: string) => (await credentialOf(email)).failedAttempts;
const sessionsOf = (email: string) => harness.prisma.session.count({ where: { user: { email } } });
const challenges = async (email: string, count: number): Promise<string[]> => {
  const tokens: string[] = [];
  while (tokens.length < count) tokens.push(await challenge(email));
  return tokens;
};
const statusesOf = async (calls: PromiseLike<request.Response>[]) => (await Promise.all(calls)).map((r) => r.status);
/** The guess budget (its own rule, `auth-otp-budget`) must not be what refuses a request here. */
const withoutBudget = () => {
  harness.policy.overrides = { loginAttemptLimit: 100 };
};

describe('a code is accepted once', () => {
  it('the code that turned two-factor on does not also sign in; the next one does', async () => {
    const { email, secret, code } = await enrolled('amelia');

    expect(answer(await verify(await challenge(email), code))).toEqual([401, 'otp_invalid']);
    // Counted like any wrong code.
    expect(await failedAttempts(email)).toBe(1);

    await verify(await challenge(email), totpCode(secret, 1)).expect(200);
    expect(await failedAttempts(email)).toBe(0);
  });

  it('a code seen at one sign-in opens no second one', async () => {
    const { email, secret } = await enrolled('amelia');
    await forgetUsedCode(harness, email);
    const code = totpCode(secret);

    await verify(await challenge(email), code).expect(200);
    expect(answer(await verify(await challenge(email), code))).toEqual([401, 'otp_invalid']);
  });

  it('of requests that arrive together with one code, one signs in', async () => {
    const { email, secret } = await enrolled('amelia');
    await forgetUsedCode(harness, email);
    const challenges = [await challenge(email), await challenge(email), await challenge(email)];
    const code = totpCode(secret);

    const statuses = (await Promise.all(challenges.map((token) => verify(token, code)))).map((r) => r.status);

    expect(statuses.sort()).toEqual([200, 401, 401]);
  });

  it('of claims that all wait for the account, the first one wins', async () => {
    const { email, token } = await signedIn('amelia');
    await setup(token);
    const { userId, totpSecretEnc } = await credentialOf(email);
    const prisma = harness.app.get(PrismaService);
    const claim = () => runAsSystem(async () => await claimTotpStep(prisma, userId, totpSecretEnc!, 1_000));

    // Each claim is queued on the row, so it has read all that it reads before it writes.
    const won = await raceOnRow(
      harness.prisma,
      'user_credentials',
      userId,
      [claim, claim, claim, claim],
      undefined,
      'user_id',
    );

    expect(won).toEqual([true, false, false, false]);
  });

  it('of ten requests that arrive together with one code, one signs in', async () => {
    withoutBudget();
    const { email, secret } = await enrolled('amelia');
    await forgetUsedCode(harness, email);
    const open = await challenges(email, 10);
    const before = await sessionsOf(email);
    const code = totpCode(secret);

    const statuses = await statusesOf(open.map((token) => verify(token, code)));

    expect(statuses.sort()).toEqual([200, ...Array<number>(9).fill(401)]);
    expect(await sessionsOf(email)).toBe(before + 1);
  });

  it('of different routes given one code together, one accepts it', async () => {
    withoutBudget();
    const { email, token, secret } = await enrolled('amelia');
    const accepted: number[] = [];
    for (let round = 0; round < 6; round += 1) {
      await forgetUsedCode(harness, email);
      const otpToken = await challenge(email);
      const code = totpCode(secret);
      const statuses = await statusesOf([
        verify(otpToken, code),
        post('/me/2fa/reenroll', { password: PASSWORD, code }, token),
        post('/me/2fa/enable', { code }, token),
      ]);
      expect(statuses.filter((status) => status === 401)).toHaveLength(2);
      accepted.push(statuses.filter((status) => status === 200 || status === 204).length);
    }
    expect(accepted).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('one sign-in takes one proof: a code and a recovery code together open one session', async () => {
    withoutBudget();
    const { email, secret, recoveryCodes } = await enrolled('amelia');
    const otpToken = await challenge(email);
    const before = await sessionsOf(email);

    const statuses = await statusesOf([verify(otpToken, totpCode(secret, 1)), redeem(otpToken, recoveryCodes[0]!)]);

    expect(statuses.sort()).toEqual([200, 401]);
    expect(await sessionsOf(email)).toBe(before + 1);
  });

  it('a recovery code given ten times together opens one session', async () => {
    withoutBudget();
    const { email, recoveryCodes } = await enrolled('amelia');
    const open = await challenges(email, 10);

    const statuses = await statusesOf(open.map((token) => redeem(token, recoveryCodes[0]!)));

    expect(statuses.sort()).toEqual([200, ...Array<number>(9).fill(401)]);
  });

  it('a code stays used when the sign-in it was given to is refused', async () => {
    const { email, secret } = await enrolled('amelia');
    const code = totpCode(secret, 1);
    const otpToken = await challenge(email);
    await harness.prisma.user.update({ where: { email }, data: { status: 'SUSPENDED' } });
    expect(answer(await verify(otpToken, code))).toEqual([403, 'account_inactive']);

    await harness.prisma.user.update({ where: { email }, data: { status: 'ACTIVE' } });
    expect(answer(await verify(await challenge(email), code))).toEqual([401, 'otp_invalid']);
  });

  it('a secret replaced after the check takes no code of the one before it', async () => {
    const { email, secret } = await enrolled('amelia');
    await forgetUsedCode(harness, email);
    const { userId } = await credentialOf(email);
    const twoFactor = harness.app.get(TwoFactorService);
    const totpSecretEnc = harness.app.get(EnvelopeService).encrypt('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');

    // The code is right for the secret read, and the claim then waits for the row.
    const accepted = await raceOnRow(
      harness.prisma,
      'user_credentials',
      userId,
      [() => runAsSystem(async () => await twoFactor.useCode(userId, totpCode(secret)))],
      (tx) => tx.userCredential.update({ where: { userId }, data: { totpSecretEnc, totpLastStep: null } }),
      'user_id',
    );

    expect(accepted).toEqual([false]);
    expect((await credentialOf(email)).totpLastStep).toBeNull();
  });

  it('replacing the authenticator uses up both codes', async () => {
    const { email, token, secret } = await enrolled('amelia');
    const current = totpCode(secret, 1);
    const started = await post('/me/2fa/reenroll', { password: PASSWORD, code: current }, token).expect(200);
    expect(answer(await post('/me/2fa/reenroll', { password: PASSWORD, code: current }, token))).toEqual([
      401,
      'otp_invalid',
    ]);

    const next = dataOf<{ secret: string; enrolmentToken: string }>(started);
    const proof = totpCode(next.secret);
    await post('/me/2fa/reenroll/confirm', { enrolmentToken: next.enrolmentToken, code: proof }, token).expect(200);
    expect(answer(await verify(await challenge(email), proof))).toEqual([401, 'otp_invalid']);
    await verify(await challenge(email), totpCode(next.secret, 1)).expect(200);
  });
});

describe('what still works', () => {
  it('a phone clock one step slow or fast', async () => {
    const { email, secret } = await enrolled('amelia');
    await forgetUsedCode(harness, email);

    await verify(await challenge(email), totpCode(secret, -1)).expect(200);
    await verify(await challenge(email), totpCode(secret, 1)).expect(200);
    // Not backwards: an older code may have been read from the screen earlier.
    expect(answer(await verify(await challenge(email), totpCode(secret)))).toEqual([401, 'otp_invalid']);
  });

  it('a new secret starts afresh, in the same half minute', async () => {
    const { email, token, secret } = await enrolled('amelia');
    // The furthest step the server accepts, so every code of this half minute is behind it.
    await verify(await challenge(email), totpCode(secret, 1)).expect(200);
    await post('/me/2fa/disable', { password: PASSWORD }, token).expect(204);

    const again = dataOf<{ accessToken: string }>(
      await post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200),
    ).accessToken;
    const replacement = await secretFrom(again);
    await post('/me/2fa/enable', { code: totpCode(replacement) }, again).expect(204);
  });
});

describe('what no longer works', () => {
  it('the codes and recovery codes of a factor that was removed', async () => {
    const { email, token, secret, recoveryCodes } = await enrolled('amelia');
    const open = await challenge(email);
    await post('/me/2fa/disable', { password: PASSWORD }, token).expect(204);
    expect(answer(await verify(open, totpCode(secret, 1)))).toEqual([401, 'otp_invalid']);

    const again = dataOf<{ accessToken: string }>(
      await post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200),
    ).accessToken;
    const replacement = await secretFrom(again);
    await post('/me/2fa/enable', { code: totpCode(replacement) }, again).expect(204);
    expect(answer(await verify(await challenge(email), totpCode(secret, 1)))).toEqual([401, 'otp_invalid']);
    expect(answer(await redeem(await challenge(email), recoveryCodes[0]!))).toEqual([401, 'otp_invalid']);
    await verify(await challenge(email), totpCode(replacement, 1)).expect(200);
  });

  it('the tokens between two steps are no access tokens', async () => {
    const { email, token, secret } = await enrolled('amelia');
    const started = dataOf<{ enrolmentToken: string }>(
      await post('/me/2fa/reenroll', { password: PASSWORD, code: totpCode(secret, 1) }, token).expect(200),
    );
    for (const pending of [await challenge(email), started.enrolmentToken]) {
      expect((await request(harness.server).get(`${V1}/me/2fa`).set(as(pending))).status).toBe(401);
    }
  });
});

describe('what a refusal gives away', () => {
  /** The answer without the id of the request itself. */
  const body = (response: request.Response) => [
    response.status,
    JSON.stringify(response.body).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'id'),
  ];

  it('nothing: a used, a wrong, an expired and a future code have one answer', async () => {
    withoutBudget();
    const { email, token, secret, code } = await enrolled('amelia');
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    // Two steps back is outside the window, and stays there as time passes.
    const refused = [code, wrong, totpCode(secret, -2), totpCode(secret, 4)];

    const signIn = [];
    const replace = [];
    for (const [index, given] of refused.entries()) {
      signIn.push(body(await verify(await challenge(email), given)));
      expect(await failedAttempts(email)).toBe(index + 1);
    }
    for (const given of refused) {
      replace.push(body(await post('/me/2fa/reenroll', { password: PASSWORD, code: given }, token)));
    }

    expect(signIn[0]).toEqual([401, expect.stringContaining('otp_invalid')]);
    expect(new Set(signIn.map(String)).size).toBe(1);
    expect(replace[0]).toEqual([401, expect.stringContaining('otp_invalid')]);
    expect(new Set(replace.map(String)).size).toBe(1);
  });

  it('no code, secret or token is in a log line or a stored event', async () => {
    const lines = captureLogs();
    const { email, token, secret, code, recoveryCodes } = await enrolled('amelia');
    const next = totpCode(secret, 1);
    const otpToken = await challenge(email);
    await verify(otpToken, code).expect(401);
    await verify(otpToken, next).expect(200);
    await verify(await challenge(email), next).expect(401);
    await redeem(await challenge(email), recoveryCodes[0]!).expect(200);
    await redeem(await challenge(email), recoveryCodes[0]!).expect(401);
    await post('/me/2fa/reenroll', { password: PASSWORD, code: next }, token).expect(401);

    const log = lines.join('\n');
    for (const path of ['/auth/otp/verify', '/auth/otp/recovery', '/me/2fa/reenroll']) expect(log).toContain(path);

    const { id } = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    const events = async () => [
      ...(await harness.prisma.auditEvent.findMany({ where: { actorId: id } })),
      ...(await harness.prisma.userActivityLog.findMany({ where: { userId: id } })),
      ...(await harness.prisma.loginEvent.findMany({ where: { userId: id } })),
    ];
    // Audit rows are written behind the answer.
    await expect.poll(async () => JSON.stringify(await events(), plain), { timeout: 5_000 }).toContain('auth.recovery_code_used');
    const stored = JSON.stringify(await events(), plain);

    for (const given of [secret, recoveryCodes[0]!, otpToken]) {
      expect(log).not.toContain(given);
      expect(stored).not.toContain(given);
    }
    for (const digits of [code, next]) {
      expect(log).not.toContain(`"${digits}"`);
      expect(stored).not.toContain(`"${digits}"`);
    }
  });

  const plain = (_key: string, value: unknown) => (typeof value === 'bigint' ? value.toString() : value);

  /** What the application's logger and the process write from now on. */
  function captureLogs(): string[] {
    interface Destination {
      write(...args: unknown[]): unknown;
    }
    const targets: Destination[] = [process.stdout, process.stderr] as Destination[];
    for (let owner: object | null = PinoLogger.root; owner !== null; owner = Object.getPrototypeOf(owner) as object | null) {
      const key = Object.getOwnPropertySymbols(owner).find((symbol) => symbol.description === 'pino.stream');
      if (key !== undefined) targets.push((PinoLogger.root as unknown as Record<symbol, Destination>)[key]!);
    }
    const lines: string[] = [];
    for (const target of new Set(targets)) {
      const write = target.write.bind(target);
      vi.spyOn(target, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
        lines.push(chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : String(chunk));
        return write(chunk, ...rest);
      });
    }
    return lines;
  }
});

describe('the migration', () => {
  const NAME = '20261231010000_totp_last_step';
  const file = (path: string) => readFileSync(join(__dirname, '../prisma', path), 'utf8');

  it('refuses a negative step, rolls back and applies again, and keeps the credentials', async () => {
    const isolated = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'totpstep');
    const db = new Client({ connectionString: isolated.url });
    await db.connect();
    try {
      const user = randomUUID();
      await db.query(
        `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                            terms_accepted_at, privacy_accepted_at, updated_at)
         SELECT $1, $2, 'Code', 'Once', 'Code Once', $3, '+1 555 000 0000', r.id, now(), now(), now()
           FROM roles r WHERE r.code = 'patient'`,
        [user, `usr_ts_${user.slice(0, 8)}`, `${user.slice(0, 8)}@totp-step.e2e.test`],
      );
      await db.query(
        `INSERT INTO user_credentials (user_id, password_hash, totp_secret_enc, totp_last_step, updated_at)
         VALUES ($1, 'hash', '\\x01', 5, now())`,
        [user],
      );
      const stored = async () =>
        (await db.query('SELECT to_jsonb(c) - \'updated_at\' AS row FROM user_credentials c WHERE user_id = $1', [user]))
          .rows[0] as { row: Record<string, unknown> };
      await expect(
        db.query('UPDATE user_credentials SET totp_last_step = -1 WHERE user_id = $1', [user]),
      ).rejects.toMatchObject({ code: '23514' });

      const before = (await stored()).row;
      expect(before['totp_last_step']).toBe(5);
      await db.query(file(`rollbacks/${NAME}.down.sql`));
      const { totp_last_step: _step, ...rest } = before;
      expect((await stored()).row).toEqual(rest);
      await db.query(file(`migrations/${NAME}/migration.sql`));
      expect((await stored()).row).toEqual({ ...rest, totp_last_step: null });
    } finally {
      await closeThenDrop(db, isolated);
    }
  }, 120_000);
});
