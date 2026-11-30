import { describe, expect, it } from 'vitest';

import { formatLocal } from './notification-dispatch.service';

describe('formatLocal (#77, R-07)', () => {
  const iso = '2031-06-01T15:30:00.000Z';

  it('renders the hospital zone, not raw UTC ISO', () => {
    expect(formatLocal(iso, 'Asia/Tokyo')).toBe('2031-06-02 00:30 Asia/Tokyo');
    expect(formatLocal(iso, 'America/New_York')).toBe('2031-06-01 11:30 America/New_York');
  });

  it('labels UTC when no zone is carried or the zone is unusable', () => {
    expect(formatLocal(iso, null)).toBe('2031-06-01 15:30 UTC');
    expect(formatLocal(iso, 'Not/AZone')).toBe('2031-06-01 15:30 UTC');
  });

  it('passes a non-date through', () => {
    expect(formatLocal('soon', null)).toBe('soon');
  });
});
