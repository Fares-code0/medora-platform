import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { compactLinkCode, formatLinkCodeInput, isLinkCode } from './account-link';
import { httpAccountLinkService } from './http/http-account-link-service';

/** Account linking (ADR-048): the code's shape and the HTTP adapter. */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the linking code', () => {
  it('groups what is typed 4-4, whatever the separators or case', () => {
    expect(formatLinkCodeInput('abcd')).toBe('ABCD');
    expect(formatLinkCodeInput('abcde')).toBe('ABCD-E');
    expect(formatLinkCodeInput('abcd efgh')).toBe('ABCD-EFGH');
    expect(formatLinkCodeInput('AB-CD-EF-GH-JK')).toBe('ABCD-EFGH');
  });

  it('accepts exactly the server’s alphabet and length', () => {
    expect(isLinkCode('ABCD-EFGH')).toBe(true);
    expect(isLinkCode('abcd efgh')).toBe(true);
    expect(isLinkCode('ABCD-EFG')).toBe(false);
    // 0/O and 1/I/L are not in the alphabet.
    expect(isLinkCode('ABCD-EFG0')).toBe(false);
    expect(isLinkCode('ABCD-EFGI')).toBe(false);
    expect(compactLinkCode('ab cd-ef gh')).toBe('ABCDEFGH');
  });
});

describe('httpAccountLinkService', () => {
  it('links with the compacted code and the in-person attestation', async () => {
    const { requests } = stubApi({
      'POST /patients/PT-1001/account-link': () =>
        envelope({ patient: { id: 'PT-1001' }, linkedAt: '2099-01-01T10:00:00.000Z' }),
    });

    const linked = await httpAccountLinkService.link('PT-1001', {
      code: 'abcd-efgh',
      documentType: 'passport',
    });

    expect(requests[0]?.body).toEqual({
      code: 'ABCDEFGH',
      verification: { method: 'in_person_id_document', documentType: 'passport' },
    });
    expect(linked).toEqual({ patientId: 'PT-1001', linkedAt: '2099-01-01T10:00:00.000Z' });
  });

  it('reports link_code_invalid with its code', async () => {
    stubApi({
      'POST /patients/PT-1001/account-link': () =>
        json(
          {
            message: 'The linking code is not valid',
            code: 'link_code_invalid',
            fieldErrors: { code: ['The code is unknown, expired or already used'] },
          },
          400,
        ),
    });

    await expect(
      httpAccountLinkService.link('PT-1001', { code: 'ABCDEFGH', documentType: 'national_id' }),
    ).rejects.toMatchObject({ kind: 'validation', code: 'link_code_invalid' });
  });

  it('unlinks with DELETE and reads the revoked sessions', async () => {
    const { requests } = stubApi({
      'DELETE /patients/PT-1001/account-link': () =>
        envelope({
          patient: { id: 'PT-1001' },
          unlinkedAt: '2099-01-01T11:00:00.000Z',
          sessionsRevoked: 2,
        }),
    });

    const unlinked = await httpAccountLinkService.unlink('PT-1001');

    expect(requests[0]?.method).toBe('DELETE');
    expect(unlinked).toEqual({
      patientId: 'PT-1001',
      unlinkedAt: '2099-01-01T11:00:00.000Z',
      sessionsRevoked: 2,
    });
  });
});
