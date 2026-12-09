import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../generated/prisma/client';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import type { PatientAccountLinkRepository } from '../repositories/patient-account-link.repository';

import { maskPolicyNumber, PatientAccountLinkService } from './patient-account-link.service';

const user = { id: 'u1', publicId: 'pu1', role: 'patient', sessionId: 's1' } as unknown as AuthenticatedUser;

const codeCollision = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { modelName: 'PatientAccountLinkCode', target: ['code_hash'] },
  });

function build(replaceCode: ReturnType<typeof vi.fn>) {
  const record = vi.fn(() => Promise.resolve());
  const links = {
    ownRecord: vi.fn(() => Promise.resolve(null)),
    replaceCode,
  } as unknown as PatientAccountLinkRepository;
  const service = new PatientAccountLinkService(
    links,
    {} as never,
    {} as never,
    { record },
    { env: { JWT_SECRET: 'j'.repeat(40), LINK_CODE_HMAC_SECRET: undefined } } as never,
  );
  return { service, record };
}

describe('maskPolicyNumber (R-23)', () => {
  it.each(['', '1', '1234', '12345', '1234567'])('reveals nothing of the short number %j', (value) => {
    expect(maskPolicyNumber(value)).toBe('****');
  });

  it.each([
    ['12345678', '5678'],
    ['AB-1234-9876', '9876'],
  ])('shows only the last four of %s', (value, last4) => {
    expect(maskPolicyNumber(value)).toBe(last4);
  });
});

describe('issueCode digest collision (#87)', () => {
  it('retries with a fresh code and succeeds instead of failing', async () => {
    const replaceCode = vi
      .fn()
      .mockRejectedValueOnce(codeCollision())
      .mockRejectedValueOnce(codeCollision())
      .mockResolvedValueOnce(undefined);
    const { service, record } = build(replaceCode);

    const view = await service.issueCode(user);

    expect(replaceCode).toHaveBeenCalledTimes(3);
    const hashes = replaceCode.mock.calls.map((call) => call[1] as string);
    expect(new Set(hashes).size).toBe(3);
    expect(view.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('is bounded: persistent collisions end in a 503 service_unavailable, not a 500', async () => {
    const replaceCode = vi.fn().mockRejectedValue(codeCollision());
    const { service } = build(replaceCode);

    await expect(service.issueCode(user)).rejects.toMatchObject({
      status: 503,
      code: 'service_unavailable',
    });
    expect(replaceCode).toHaveBeenCalledTimes(3);
  });

  it('retries a one_live_per_user violation (a concurrent issue for the same account) and then succeeds', async () => {
    const replaceCode = vi
      .fn()
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
          meta: { modelName: 'PatientAccountLinkCode', target: ['user_id'] },
        }),
      )
      .mockResolvedValue(undefined);
    const { service } = build(replaceCode);

    const view = await service.issueCode(user);
    expect(view.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(replaceCode).toHaveBeenCalledTimes(2);
  });

  it('does not retry an error that is not a unique violation', async () => {
    const replaceCode = vi.fn().mockRejectedValue(new Error('connection lost'));
    const { service } = build(replaceCode);

    await expect(service.issueCode(user)).rejects.toThrow('connection lost');
    expect(replaceCode).toHaveBeenCalledTimes(1);
  });
});
