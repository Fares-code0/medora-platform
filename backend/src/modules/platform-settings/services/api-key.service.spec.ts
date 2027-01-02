import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import type { TransactionalAuditWriter } from '../../../shared/audit';
import { API_KEY_MAX_LIFETIME_DAYS } from '../dto/platform-settings.schema';
import type {
  ApiKeyRow,
  PlatformSettingsRepository,
} from '../repositories/platform-settings.repository';

import { ApiKeyService } from './api-key.service';

/**
 * Two rules of #411 checked without a database: one says what may reach it, the
 * other cannot be reached through the API. Everything else about keys is in
 * `api-key-rotation.e2e-spec.ts` and `api-key-hospital-binding.e2e-spec.ts`.
 */
const DAY = 24 * 60 * 60 * 1000;
const SECRET = 'A'.repeat(43);

function serviceOver(settings: Partial<PlatformSettingsRepository>): ApiKeyService {
  return new ApiKeyService(
    settings as PlatformSettingsRepository,
    { record: vi.fn() },
    { recordWithin: vi.fn() } as unknown as TransactionalAuditWriter,
  );
}

describe('verify: the format is checked before the database is asked', () => {
  const credentialFor = vi.fn().mockResolvedValue(null);
  const keys = serviceOver({ credentialFor });

  it.each([
    ['nothing', ''],
    ['a dot', '.'],
    ['no secret', 'mdra_live_0a1b2c.'],
    ['no dot', `mdra_live_0a1b2c${SECRET}`],
    ['no prefix', `.${SECRET}`],
    ['a NUL byte in the prefix', `mdra_live_0a1b\0c.${SECRET}`],
    ['a NUL byte in place of a digit', `mdra_live_0a1b2\0.${SECRET}`],
    ['a NUL byte in the secret', `mdra_live_0a1b2c.${SECRET.slice(1)}\0`],
    ['half a surrogate pair', `mdra_live_0a1b2\ud800.${SECRET}`],
    ['a short prefix', `mdra_live_0a1b2.${SECRET}`],
    ['a long prefix', `mdra_live_0a1b2c3.${SECRET}`],
    ['capital digits', `mdra_live_0A1B2C.${SECRET}`],
    ['a digit that is not hexadecimal', `mdra_live_0a1b2g.${SECRET}`],
    ['another namespace', `mdra_test_0a1b2c.${SECRET}`],
    ['text before the key', ` mdra_live_0a1b2c.${SECRET}`],
    ['a line end after the key', `mdra_live_0a1b2c.${SECRET}\n`],
    ['a short secret', `mdra_live_0a1b2c.${SECRET.slice(1)}`],
    ['a long secret', `mdra_live_0a1b2c.${SECRET}A`],
    ['two million characters', `mdra_live_${'a'.repeat(2_000_000)}.${SECRET}`],
  ])('answers null to %s', async (_case, presented) => {
    credentialFor.mockClear();

    expect(await keys.verify(presented)).toBeNull();
    expect(credentialFor).not.toHaveBeenCalled();
  });

  it('asks for a well-formed key by its prefix', async () => {
    expect(await keys.verify(`mdra_live_0a1b2c.${SECRET}`)).toBeNull();
    expect(credentialFor).toHaveBeenCalledWith('mdra_live_0a1b2c');
  });
});

describe('rotate: the inherited lifetime', () => {
  const actor = { id: '1', role: 'admin', sessionId: '2' } as unknown as AuthenticatedUser;

  /** The lifetime in days that a replacement gets from a key issued for `days`. */
  async function inherited(days: number): Promise<number> {
    const createdAt = new Date(Date.now() - DAY);
    const row: ApiKeyRow = {
      id: '3',
      label: 'unit',
      prefix: 'mdra_live_0a1b2c',
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
      hospitalId: '4',
      owner: { publicId: 'usr_unit' },
      scopes: ['unit.read'],
      expiresAt: new Date(createdAt.getTime() + days * DAY),
      rotatedFrom: null,
      rotatedTo: null,
    };
    const keys = serviceOver({
      rotateApiKey: (_id, plan) => {
        const { expiresAt } = plan({ row, hospitalActive: true, ownerActive: true });
        return Promise.resolve({ previous: row, next: { ...row, expiresAt } });
      },
    });

    const before = Date.now();
    const { expiresAt } = await keys.rotate(actor, row.id, { overlapMinutes: 60 });
    return Math.round((Date.parse(expiresAt ?? '') - before) / DAY);
  }

  it('is the one the replaced key was given', async () => {
    expect(await inherited(30)).toBe(30);
  });

  it('is never longer than the longest allowed, whatever the replaced key was given', async () => {
    expect(await inherited(API_KEY_MAX_LIFETIME_DAYS + 200)).toBe(API_KEY_MAX_LIFETIME_DAYS);
  });
});
