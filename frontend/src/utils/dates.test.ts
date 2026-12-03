import { describe, expect, it } from 'vitest';

describe('dayDiffFromToday in a zone', () => {
  it('reads both days on that zone’s wall clock', async () => {
    const { dayDiffFromToday } = await import('./dates');
    const now = new Date().toISOString();
    expect(dayDiffFromToday(now, 'Pacific/Kiritimati')).toBe(0);
    // 26 hours ahead is always tomorrow or later in any one zone.
    const later = new Date(Date.now() + 26 * 3_600_000).toISOString();
    expect(dayDiffFromToday(later, 'Asia/Dubai')).toBeGreaterThanOrEqual(1);
  });
});
