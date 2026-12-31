import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { claimTotpStep } from '../src/modules/auth/services/totp-claim';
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

const secretFrom = async (token: string): Promise<string> =>
  dataOf<{ secret: string }>(await post('/me/2fa/setup', { password: PASSWORD }, token).expect(200)).secret;

/** An account with two-factor on, and the code that turned it on. */
async function enrolled(local: string) {
  const { email, token } = await signedIn(local);
  const secret = await secretFrom(token);
  const code = totpCode(secret);
  await post('/me/2fa/enable', { code }, token).expect(204);
  return { email, token, secret, code };
}

async function challenge(email: string): Promise<string> {
  const login = await post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200);
  return dataOf<{ otpToken: string }>(login).otpToken;
}
const verify = (otpToken: string, code: string) => post('/auth/otp/verify', { otpToken, code });
const failedAttempts = async (email: string) =>
  (await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } })).failedAttempts;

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
    const { email } = await signedIn('amelia');
    const { userId } = await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } });
    const prisma = harness.app.get(PrismaService);
    const claim = () => runAsSystem(async () => await claimTotpStep(prisma, userId, 1_000));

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
