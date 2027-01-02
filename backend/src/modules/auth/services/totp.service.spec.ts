import { Secret, TOTP } from 'otpauth';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TotpService } from './totp.service';

/**
 * TOTP verification (RM M6.4, M8.2).
 *
 * The e2e suites drive enrolment and step-up end to end. What they cannot
 * reach is the stored secret being unreadable: `matchStep` must answer
 * `null` for a corrupt row rather than throw, because every caller turns
 * a throw into a 500 and the contract (`otp_invalid`, API §1.3) is that
 * every failure looks the same.
 */
const service = new TotpService();

afterEach(() => vi.useRealTimers());

function codeFor(secretBase32: string, at = Date.now()): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secretBase32),
  }).generate({ timestamp: at });
}

describe('TotpService.matchStep', () => {
  const { secret } = service.enrol('amelia@medora.test');

  it('accepts the current code', () => {
    const at = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    expect(service.matchStep(secret, codeFor(secret, at))).toBe(Math.floor(at / 30_000));
  });

  it('accepts one step either side, as the step it belongs to, and nothing further', () => {
    // A one-step window absorbs a phone clock thirty seconds slow or fast.
    const at = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    const step = Math.floor(at / 30_000);
    expect(service.matchStep(secret, codeFor(secret, at - 30_000))).toBe(step - 1);
    expect(service.matchStep(secret, codeFor(secret, at + 30_000))).toBe(step + 1);
    expect(service.matchStep(secret, codeFor(secret, at - 120_000))).toBeNull();
  });

  it('refuses a wrong code', () => {
    const right = codeFor(secret);
    const wrong = right === '000000' ? '111111' : '000000';
    expect(service.matchStep(secret, wrong)).toBeNull();
  });

  it('answers null, not a throw, for a stored secret that is not base32', () => {
    expect(service.matchStep('not base32 at all!', '123456')).toBeNull();
  });
});

describe('TotpService.enrol', () => {
  it('names the account in the URI and issues ten distinct recovery codes', () => {
    const enrolment = service.enrol('amelia@medora.test');

    expect(enrolment.otpauthUrl).toContain('issuer=Medora');
    expect(decodeURIComponent(enrolment.otpauthUrl)).toContain('amelia@medora.test');
    expect(new Set(enrolment.recoveryCodes).size).toBe(10);
  });
});
