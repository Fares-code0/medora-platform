import { describe, expect, it } from 'vitest';

import { ConfigService, type Env } from '../../config';

import { EnvelopeService } from './envelope.service';
import {
  openPolicyNumber,
  policyNumberDigests,
  PolicyNumberUnreadableError,
  sealPolicyNumber,
} from './insurance-policy-number';

const key = (byte: number): string => Buffer.alloc(32, byte).toString('base64');
const envelope = (current: string, ...previous: string[]): EnvelopeService =>
  new EnvelopeService(
    new ConfigService({
      DATA_ENCRYPTION_KEY: current,
      DATA_ENCRYPTION_KEY_PREVIOUS: previous,
      DATA_ENCRYPTION_WRITE_FORMAT: 'keyed',
    } as unknown as Env),
  );

const K1 = envelope(key(1));
const K2 = envelope(key(2));
const OWNER = { insuranceId: 'insurance-1', patientId: 'patient-1' };
const NUMBER = 'POL-7741-9982';

const stored = (patch: Partial<Parameters<typeof openPolicyNumber>[1]> = {}) => ({
  id: OWNER.insuranceId,
  patientId: OWNER.patientId,
  policyNumber: null,
  policyNumberEnc: sealPolicyNumber(K1, OWNER, NUMBER).policyNumberEnc,
  ...patch,
});

describe('the insurance number at rest (#410)', () => {
  it('opens to the exact number, and only for its own row and patient', () => {
    expect(openPolicyNumber(K1, stored())).toBe(NUMBER);
    for (const patch of [{ id: 'insurance-2' }, { patientId: 'patient-2' }]) {
      expect(() => openPolicyNumber(K1, stored(patch))).toThrow(PolicyNumberUnreadableError);
    }
  });

  it('never falls back to the plain number when a ciphertext does not open', () => {
    const row = stored({ policyNumber: 'POL-OTHER' });
    expect(openPolicyNumber(K1, row)).toBe(NUMBER);
    try {
      openPolicyNumber(K2, row);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(PolicyNumberUnreadableError);
      expect(String(error)).toContain(OWNER.insuranceId);
      expect(String(error)).not.toContain('POL-');
      expect((error as Error).cause).toBeUndefined();
    }
  });

  it('reads the plain number of a row that has no ciphertext, and refuses an empty row', () => {
    expect(openPolicyNumber(K1, stored({ policyNumberEnc: null, policyNumber: NUMBER }))).toBe(NUMBER);
    expect(() => openPolicyNumber(K1, stored({ policyNumberEnc: null }))).toThrow(
      PolicyNumberUnreadableError,
    );
  });

  it('digests the patient and the exact number under a key of its own', () => {
    const [digest] = policyNumberDigests(K1, 'patient-1', NUMBER);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(sealPolicyNumber(K1, OWNER, NUMBER).policyNumberHash).toBe(digest);
    expect(policyNumberDigests(K1, 'patient-2', NUMBER)[0]).not.toBe(digest);
    expect(policyNumberDigests(K1, 'patient-1', `${NUMBER} `)[0]).not.toBe(digest);
    expect(policyNumberDigests(K2, 'patient-1', NUMBER)[0]).not.toBe(digest);
    // During a rotation both are known, the current one first.
    expect(policyNumberDigests(envelope(key(2), key(1)), 'patient-1', NUMBER)).toEqual([
      policyNumberDigests(K2, 'patient-1', NUMBER)[0],
      digest,
    ]);
  });

  it('keeps the old limit of 60 characters, without quoting the number', () => {
    expect(() => sealPolicyNumber(K1, OWNER, '٧'.repeat(60))).not.toThrow();
    expect(() => sealPolicyNumber(K1, OWNER, '7'.repeat(61))).toThrow(/^(?!.*777)/);
  });
});
