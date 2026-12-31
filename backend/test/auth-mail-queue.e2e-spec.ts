import { Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { IdentityRepository } from '../src/modules/auth/repositories/identity.repository';
import {
  AUTH_MAIL_MAX_ATTEMPTS,
  AuthMailQueueService,
  type AuthMailRunResult,
  NOT_PREPARED,
  UNCONFIRMED,
} from '../src/modules/auth/services/auth-mail-queue.service';
import { VerificationTokenService } from '../src/modules/auth/services/verification-token.service';
import { DomainEventRepository } from '../src/modules/notifications/repositories/domain-event.repository';
import { runAsSystem } from '../src/shared/database';
import { JobRegistry } from '../src/shared/jobs';
import { type Mailer, MAILER } from '../src/shared/mail';
import { AUTH_MAIL_TOPIC } from '../src/shared/outbox';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as, cleanupAdmins, PASSWORD, seedAdminToken } from './support/hospital-admin-fixture';
import { waitUntil } from './support/barrier';
import { raceOnRow } from './support/row-race';
import { body as mailBody } from './support/smtp-sink';
import { totpCode } from './support/totp';

/**
 * #537: account mails sent by a job, not by the request. Off by default until
 * Security approves it (`docs/AUTH_MAIL_QUEUE.md`).
 *
 * Only this file publishes `AUTH_MAIL_TOPIC` events, so it may clear them all.
 */
let harness: AuthHarness;
let queue: AuthMailQueueService;

const post = (path: string, body: object, token?: string) =>
  request(harness.server)
    .post(`/api/v1${path}`)
    .set(token === undefined ? {} : as(token))
    .send(body);
const events = () =>
  harness.prisma.domainEvent.findMany({ where: { topic: AUTH_MAIL_TOPIC }, orderBy: { createdAt: 'asc' } });
const mails = (email: string) => harness.sink.messages.filter((mail) => mail.recipients.includes(email));
const tokensOf = (email: string) => harness.prisma.verificationToken.findMany({ where: { user: { email } } });
/** One run of the job, in the scope the job runner gives it. */
const run = () => runAsSystem(() => queue.run());
/** What a run did; what is not named is 0. */
const did = (counts: Partial<AuthMailRunResult>) => ({ sent: 0, skipped: 0, failed: 0, retried: 0, ...counts });
/** Ends the wait before the next attempt. */
const retryNow = () =>
  harness.prisma.domainEvent.updateMany({
    where: { topic: AUTH_MAIL_TOPIC, status: 'pending' },
    data: { nextAttemptAt: new Date(Date.now() - 1_000) },
  });
const relay = () => vi.spyOn(harness.app.get<Mailer>(MAILER), 'trySend');

function linkToken(email: string): string {
  const mail = harness.sink.lastTo(email);
  const token = mail === undefined ? undefined : /[?&]token=([A-Za-z0-9_-]+)/.exec(mailBody(mail))?.[1];
  if (token === undefined) throw new Error(`No link was sent to ${email}`);
  return token;
}

/** An account that is verified, with nothing waiting for it. */
async function account(local: string): Promise<{ id: string; email: string }> {
  const email = testEmail(local);
  await post('/auth/register', registrationBody({ email })).expect(201);
  await markVerified(harness.prisma, email);
  await harness.prisma.domainEvent.deleteMany({ where: { topic: AUTH_MAIL_TOPIC } });
  return harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true, email: true } });
}

/** Moves the last link of this account out of the resend cooldown. */
const passCooldown = (email: string) =>
  harness.prisma.verificationToken.updateMany({
    where: { user: { email } },
    data: { createdAt: new Date(Date.now() - 31_000) },
  });

beforeAll(async () => {
  harness = await createAuthHarness('mail-queue');
  queue = harness.app.get(AuthMailQueueService);
}, 120_000);

beforeEach(async () => {
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.prisma.domainEvent.deleteMany({ where: { topic: AUTH_MAIL_TOPIC } });
  vi.spyOn(queue, 'enabled', 'get').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await harness.prisma.domainEvent.deleteMany({ where: { topic: AUTH_MAIL_TOPIC } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('the switch', () => {
  it('is off by default: the request sends the mail itself and queues nothing', async () => {
    vi.restoreAllMocks();
    expect(queue.enabled).toBe(false);
    const email = testEmail('amelia');
    await post('/auth/register', registrationBody({ email })).expect(201);
    expect(mails(email)).toHaveLength(1);
    expect(await events()).toEqual([]);
  });

  it('turned off with mail still waiting: the job sends what was queued', async () => {
    const email = testEmail('amelia');
    await post('/auth/register', registrationBody({ email })).expect(201);
    vi.restoreAllMocks();

    const job = harness.app.get(JobRegistry).findRunnable('auth.mail-run');
    const context = { now: new Date(), signal: new AbortController().signal };
    expect(await runAsSystem(() => job!.handler(context as Parameters<NonNullable<typeof job>['handler']>[0]))).toEqual(did({ sent: 1 }));
    expect(mails(email)).toHaveLength(1);
  });
});

describe('registration', () => {
  it('does not wait for the relay, stores only the account and the kind, and the link works', async () => {
    const send = relay();
    const email = testEmail('amelia');
    await post('/auth/register', registrationBody({ email })).expect(201);

    expect(send).not.toHaveBeenCalled();
    const { id } = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
    expect((await events()).map((event) => event.payload)).toEqual([{ kind: 'verify_email', subjectId: id }]);
    // The secret does not exist yet, not even as a hash.
    expect(await tokensOf(email)).toEqual([]);

    expect(await run()).toEqual(did({ sent: 1 }));
    await post('/auth/verify-email', { token: linkToken(email) }).expect(204);
    await post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200);
    // The row that stays holds no secret either.
    expect(JSON.stringify(await events())).not.toContain(linkToken(email));
  });

  it('is saved together with its mail request, or not at all', async () => {
    vi.spyOn(queue, 'requestWithin').mockRejectedValue(new Error('injected'));
    const email = testEmail('amelia');
    await post('/auth/register', registrationBody({ email })).expect(500);
    expect(await harness.prisma.user.count({ where: { email } })).toBe(0);
  });
});

describe('the public routes treat every address the same', () => {
  it.each([
    ['/auth/forgot-password', 'password_reset'],
    ['/auth/verification/resend', 'verify_email'],
  ])('%s does the same work, and answers the same, with or without an account', async (path, kind) => {
    const { id, email } = await account('amelia');
    const send = relay();
    const publish = vi.spyOn(queue, 'request');

    const known = await post(path, { email });
    const again = await post(path, { email });
    const unknown = await post(path, { email: testEmail('nobody') });

    // The request decides nothing: one lookup, one record, in every case.
    for (const response of [again, unknown]) {
      expect([response.status, dataOf<unknown>(response)]).toEqual([known.status, dataOf<unknown>(known)]);
    }
    expect(publish.mock.calls).toEqual([
      [kind, id],
      [kind, id],
      [kind, null],
    ]);
    expect(await events()).toHaveLength(3);
    expect(send).not.toHaveBeenCalled();
    expect(mails(testEmail('nobody'))).toEqual([]);

    // Only the two rows of the account stay; the other address left nothing.
    await run();
    expect((await events()).map((event) => event.payload)).toEqual([
      { kind, subjectId: id },
      { kind, subjectId: id },
    ]);
  });

  it.each(['/auth/forgot-password', '/auth/verification/resend'])(
    '%s answers 503 for every address when the request cannot be stored, and logs no address',
    async (path) => {
      const { id, email } = await account('amelia');
      const unknown = testEmail('nobody');
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      await harness.prisma.$executeRawUnsafe(
        `ALTER TABLE domain_events ADD CONSTRAINT e2e_no_auth_mail CHECK (topic <> '${AUTH_MAIL_TOPIC}') NOT VALID`,
      );
      try {
        for (const address of [email, unknown]) {
          const response = await post(path, { email: address });
          expect([response.status, errorBody(response).code]).toEqual([503, 'service_unavailable']);
          expect(response.headers['retry-after']).toBe('2');
        }
      } finally {
        await harness.prisma.$executeRawUnsafe('ALTER TABLE domain_events DROP CONSTRAINT e2e_no_auth_mail');
      }

      const lines = log.mock.calls.filter((call) => call.includes('Could not store a request for an account mail'));
      expect(lines).toHaveLength(2);
      const logged = JSON.stringify(log.mock.calls);
      for (const secret of [email, unknown, id]) expect(logged).not.toContain(secret);
    },
  );

  it('one link per cooldown, also when two workers take two requests at once', async () => {
    const { id, email } = await account('amelia');
    harness.sink.clear();
    await post('/auth/forgot-password', { email }).expect(202);
    await post('/auth/forgot-password', { email }).expect(202);

    // Both workers hold a request of this account before either may go on.
    const runs = await raceOnRow(harness.prisma, 'users', id, [run, run]);

    expect(runs.map((result) => [result.sent, result.skipped]).sort()).toEqual([
      [0, 1],
      [1, 0],
    ]);
    expect(mails(email)).toHaveLength(1);
  });

  it('one link per cooldown, and an earlier link keeps working', async () => {
    const { email } = await account('amelia');
    const forgot = () => post('/auth/forgot-password', { email }).expect(202);
    harness.sink.clear();
    await forgot();
    await forgot();
    expect(await run()).toEqual(did({ sent: 1, skipped: 1 }));
    const first = linkToken(email);

    await passCooldown(email);
    await forgot();
    expect(await run()).toEqual(did({ sent: 1 }));
    expect(mails(email)).toHaveLength(2);
    expect(linkToken(email)).not.toBe(first);
    await post('/auth/reset-password', { token: first, password: 'Another-Pass-9!' }).expect(204);
  });

  it('an address already verified gets no second verification mail', async () => {
    const { email } = await account('amelia');
    harness.sink.clear();
    await post('/auth/verification/resend', { email });
    expect(await run()).toEqual(did({ skipped: 1 }));
    expect(mails(email)).toEqual([]);
  });

  it('a request older than its link would have lasted is recorded, not sent', async () => {
    const { email } = await account('amelia');
    harness.sink.clear();
    await post('/auth/forgot-password', { email });
    await harness.prisma.domainEvent.updateMany({
      where: { topic: AUTH_MAIL_TOPIC },
      data: { createdAt: new Date(Date.now() - 61 * 60_000) },
    });
    expect(await run()).toEqual(did({ failed: 1 }));
    expect(mails(email)).toEqual([]);
    expect((await events())[0]).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/older/) as string });
  });
});

describe('one attempt, with a record', () => {
  it('a refused send is recorded as failed and not repeated', async () => {
    const { email } = await account('amelia');
    const send = relay().mockResolvedValue({ ok: false, error: 'smtp-delivery-failed' });
    await post('/auth/forgot-password', { email });
    expect(await run()).toEqual(did({ failed: 1 }));
    expect((await events())[0]).toMatchObject({ status: 'failed', attempts: 1, lastError: 'smtp-delivery-failed' });

    await run();
    expect(send).toHaveBeenCalledOnce();
  });

  it('a process that stops during the send leaves a record, and no second mail', async () => {
    const { email } = await account('amelia');
    const send = relay().mockRejectedValue(new Error('stopped'));
    await post('/auth/forgot-password', { email });
    await expect(run()).rejects.toThrow('stopped');
    expect((await events())[0]).toMatchObject({ status: 'failed', attempts: 1, lastError: UNCONFIRMED });

    await run();
    expect(send).toHaveBeenCalledOnce();
  });

  it('two workers at once send each request once', async () => {
    const emails = ['amelia', 'julian', 'rory', 'sara'].map((local) => testEmail(local));
    for (const email of emails) await post('/auth/register', registrationBody({ email })).expect(201);

    const runs = await Promise.all([run(), run()]);
    expect(runs.reduce((sum, run) => sum + run.sent, 0)).toBe(4);
    for (const email of emails) expect(mails(email)).toHaveLength(1);
  });

  it('the notification drain leaves these requests alone', async () => {
    const { email } = await account('amelia');
    await post('/auth/forgot-password', { email });
    const [mine] = await events();
    // Everything else another file has waiting is excluded, so only this one could be claimed.
    const others = await harness.prisma.domainEvent.findMany({
      where: { status: 'pending', topic: { not: AUTH_MAIL_TOPIC } },
      select: { id: true },
    });
    const claimed = await harness.app.get(DomainEventRepository).claimNext(others.map((event) => event.id));
    expect(claimed?.id).not.toBe(mine?.id);
    expect((await events())[0]).toMatchObject({ status: 'pending', attempts: 0 });
  });
});

describe('an error before the relay is contacted', () => {
  it('leaves the request waiting, and a later run sends it once', async () => {
    const { email } = await account('amelia');
    harness.sink.clear();
    await post('/auth/forgot-password', { email });
    vi.spyOn(harness.app.get(IdentityRepository), 'findById').mockRejectedValueOnce(new Error('connection lost'));

    expect(await run()).toEqual(did({ retried: 1 }));
    expect((await events())[0]).toMatchObject({ status: 'pending', attempts: 1, lastError: NOT_PREPARED });
    // Not at once: the next attempt has a time.
    expect(await run()).toEqual(did({}));

    await retryNow();
    expect(await run()).toEqual(did({ sent: 1 }));
    await run();
    expect(mails(email)).toHaveLength(1);
    expect((await events())[0]).toMatchObject({ status: 'delivered', attempts: 2, lastError: null });
  });

  it('keeps no link of the attempt that failed, so the cooldown does not swallow the next one', async () => {
    const { email } = await account('amelia');
    const before = await tokensOf(email);
    harness.sink.clear();
    await post('/auth/forgot-password', { email });
    const tokens = harness.app.get(VerificationTokenService);
    const issue = tokens.issue.bind(tokens);
    vi.spyOn(tokens, 'issue').mockImplementationOnce(async (...args) => {
      await issue(...args);
      throw new Error('connection lost');
    });

    expect(await run()).toEqual(did({ retried: 1 }));
    expect(await tokensOf(email)).toHaveLength(before.length);
    await retryNow();
    expect(await run()).toEqual(did({ sent: 1 }));
    expect(mails(email)).toHaveLength(1);
  });

  it('is tried a limited number of times, then recorded as failed', async () => {
    const { email } = await account('amelia');
    const send = relay();
    await post('/auth/forgot-password', { email });
    const read = vi.spyOn(harness.app.get(IdentityRepository), 'findById').mockRejectedValue(new Error('down'));

    for (let attempt = 1; attempt < AUTH_MAIL_MAX_ATTEMPTS; attempt += 1) {
      expect(await run()).toEqual(did({ retried: 1 }));
      await retryNow();
    }
    expect(await run()).toEqual(did({ failed: 1 }));
    expect((await events())[0]).toMatchObject({ status: 'failed', attempts: AUTH_MAIL_MAX_ATTEMPTS });
    await run();
    expect(read).toHaveBeenCalledTimes(AUTH_MAIL_MAX_ATTEMPTS);
    expect(send).not.toHaveBeenCalled();
  });

  it('a worker that stops there loses nothing, and sends nothing if it wakes up later', async () => {
    const { email } = await account('amelia');
    harness.sink.clear();
    await post('/auth/forgot-password', { email });
    const identity = harness.app.get(IdentityRepository);
    const read = identity.findById.bind(identity);
    let wake!: () => void;
    const asleep = new Promise<void>((resolve) => (wake = resolve));
    const stopped = vi.spyOn(identity, 'findById').mockImplementationOnce(async (id) => {
      await asleep;
      return read(id);
    });
    const first = run();
    await waitUntil(() => (stopped.mock.calls.length > 0 ? true : undefined), 'the first worker to stop');
    expect((await events())[0]).toMatchObject({ status: 'pending', attempts: 1 });
    // Its request is not taken over at once.
    expect(await run()).toEqual(did({}));

    await retryNow();
    expect(await run()).toEqual(did({ sent: 1 }));
    // Outside the cooldown, so only the lost claim can stop the first worker.
    await passCooldown(email);
    wake();
    expect(await first).toEqual(did({}));
    expect(mails(email)).toHaveLength(1);
    expect((await events())[0]).toMatchObject({ status: 'delivered', attempts: 2 });
  });

  it('workers that stopped every time: the request ends as failed', async () => {
    const { email } = await account('amelia');
    harness.sink.clear();
    await post('/auth/forgot-password', { email });
    await harness.prisma.domainEvent.updateMany({
      where: { topic: AUTH_MAIL_TOPIC },
      data: { attempts: AUTH_MAIL_MAX_ATTEMPTS },
    });
    expect(await run()).toEqual(did({ failed: 1 }));
    expect((await events())[0]).toMatchObject({ status: 'failed' });
    expect(mails(email)).toEqual([]);
  });
});

describe('the other two mails', () => {
  it('an invitation: the link is made when it is sent, and its end date does not move', async () => {
    const { token } = await seedAdminToken(harness, 'root', { platform: true });
    await harness.prisma.domainEvent.deleteMany({ where: { topic: AUTH_MAIL_TOPIC } });
    const email = testEmail('invitee');
    const send = relay();
    await post('/auth/admin-invitations', { email, role: 'admin' }, token).expect(201);
    expect(send).not.toHaveBeenCalled();

    const before = await harness.prisma.adminInvitation.findFirstOrThrow({ where: { email } });
    expect((await events()).map((event) => event.payload)).toEqual([{ kind: 'admin_invitation', subjectId: before.id }]);
    expect(await run()).toEqual(did({ sent: 1 }));
    const after = await harness.prisma.adminInvitation.findFirstOrThrow({ where: { email } });
    expect(after.tokenHash).not.toBe(before.tokenHash);
    expect(after.expiresAt).toEqual(before.expiresAt);
    await post('/auth/admin-invitations/accept', {
      token: linkToken(email),
      password: PASSWORD,
    }).expect(200);
  });

  it('a revoked invitation is not sent', async () => {
    const { token } = await seedAdminToken(harness, 'root', { platform: true });
    const email = testEmail('invitee');
    await post('/auth/admin-invitations', { email, role: 'admin' }, token).expect(201);
    await harness.prisma.adminInvitation.updateMany({ where: { email }, data: { revokedAt: new Date() } });
    await run();
    expect(mails(email)).toEqual([]);
  });

  it('a sign-in with a recovery code does not fail because its notice cannot be stored', async () => {
    const publish = vi.spyOn(queue, 'request').mockRejectedValue(new Error('injected'));
    const { email } = await account('amelia');
    const login = () => post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200);
    const { accessToken } = dataOf<{ accessToken: string }>(await login());
    const enrolment = dataOf<{ secret: string; recoveryCodes: string[] }>(
      await post('/me/2fa/setup', { password: PASSWORD }, accessToken).expect(200),
    );
    await post('/me/2fa/enable', { code: totpCode(enrolment.secret) }, accessToken).expect(204);
    const { otpToken } = dataOf<{ otpToken: string }>(await login());
    await post('/auth/otp/recovery', { otpToken, recoveryCode: enrolment.recoveryCodes[0] }).expect(200);
    expect(publish).toHaveBeenCalledOnce();
  });

  it('the recovery-code notice gives the time of use, not of the send', async () => {
    const { email } = await account('amelia');
    const login = () => post('/auth/login', { email, password: PASSWORD, rememberMe: false }).expect(200);
    const { accessToken } = dataOf<{ accessToken: string }>(await login());
    const enrolment = dataOf<{ secret: string; recoveryCodes: string[] }>(
      await post('/me/2fa/setup', { password: PASSWORD }, accessToken).expect(200),
    );
    await post('/me/2fa/enable', { code: totpCode(enrolment.secret) }, accessToken).expect(204);
    const { otpToken } = dataOf<{ otpToken: string }>(await login());
    const send = relay();
    await post('/auth/otp/recovery', { otpToken, recoveryCode: enrolment.recoveryCodes[0] }).expect(200);
    expect(send).not.toHaveBeenCalled();

    const [event] = await events();
    expect(await run()).toEqual(did({ sent: 1 }));
    expect(mailBody(harness.sink.lastTo(email)!)).toContain(event!.createdAt.toISOString());
  });
});
