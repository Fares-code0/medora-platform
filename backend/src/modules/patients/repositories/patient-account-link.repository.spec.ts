import { describe, expect, it, vi } from 'vitest';

import {
  LINK_CODE_PURGE_BATCH,
  LINK_CODE_PURGE_MAX_BATCHES,
  PatientAccountLinkRepository,
} from './patient-account-link.repository';

function build(counts: readonly number[] | 'always-full') {
  const queue: number[] = counts === 'always-full' ? [] : [...counts];
  const executeRaw = vi.fn(() =>
    Promise.resolve(counts === 'always-full' ? LINK_CODE_PURGE_BATCH : (queue.shift() ?? 0)),
  );
  const repository = new PatientAccountLinkRepository({ $executeRaw: executeRaw } as never, {} as never);
  return { repository, executeRaw };
}

describe('purgeLinkCodes (#87)', () => {
  it('loops until a batch comes back short, and counts both kinds', async () => {
    const { repository, executeRaw } = build([LINK_CODE_PURGE_BATCH, 7, LINK_CODE_PURGE_BATCH, 3]);

    await expect(repository.purgeLinkCodes(30)).resolves.toEqual({
      expired: LINK_CODE_PURGE_BATCH + 7,
      spent: LINK_CODE_PURGE_BATCH + 3,
    });
    expect(executeRaw).toHaveBeenCalledTimes(4);
  });

  it('does not touch spent rows when no retention is configured', async () => {
    const { repository, executeRaw } = build([4]);

    await expect(repository.purgeLinkCodes(null)).resolves.toEqual({ expired: 4, spent: 0 });
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('caps the statements per kind, leaving the rest to the next run', async () => {
    const { repository, executeRaw } = build('always-full');

    const result = await repository.purgeLinkCodes(30);

    expect(executeRaw).toHaveBeenCalledTimes(2 * LINK_CODE_PURGE_MAX_BATCHES);
    expect(result.expired).toBe(LINK_CODE_PURGE_MAX_BATCHES * LINK_CODE_PURGE_BATCH);
  });
});
