import type { ReactNode } from 'react';

import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAppointmentListState } from './useAppointmentListState';

/**
 * #101: `?date=` is dropped only for the clinic's today, and only once the
 * clinic zone is known. While it loads, a picked date is always written, so
 * the view cannot move by itself when the zone arrives near midnight.
 */

afterEach(() => {
  vi.useRealTimers();
});

function renderState(zone: string | null, ready: boolean) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={['/doctor/appointments?view=day']}>{children}</MemoryRouter>
  );
  return renderHook(
    () => ({ list: useAppointmentListState(zone, ready), location: useLocation() }),
    { wrapper },
  );
}

describe('useAppointmentListState — today and the clinic zone', () => {
  // 22:30 UTC on 5 Oct: 6 Oct in Riyadh (UTC+3), still 5 Oct in UTC.
  const NOW = new Date('2099-10-05T22:30:00.000Z');

  it("defaults to the clinic's today and drops ?date= for it once the zone is ready", () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const { result } = renderState('Asia/Riyadh', true);
    expect(result.current.list.date).toBe('2099-10-06');

    act(() => result.current.list.setDate('2099-10-07'));
    expect(new URLSearchParams(result.current.location.search).get('date')).toBe('2099-10-07');
    act(() => result.current.list.setDate('2099-10-06'));
    expect(new URLSearchParams(result.current.location.search).has('date')).toBe(false);
  });

  it('always writes the picked date while the zone is still loading', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    // Not ready: `null` stands in for the device zone (UTC in this case).
    const { result } = renderState('UTC', false);

    act(() => result.current.list.setDate('2099-10-05'));
    expect(new URLSearchParams(result.current.location.search).get('date')).toBe('2099-10-05');
  });
});
