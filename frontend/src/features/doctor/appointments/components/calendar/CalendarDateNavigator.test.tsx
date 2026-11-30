import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CalendarDateNavigator } from './CalendarDateNavigator';

/**
 * #101: "Today" jumps to the clinic's civil today, the day the grids are laid
 * out on — not the device's, which near midnight is a day either side of it.
 */

afterEach(() => {
  vi.useRealTimers();
});

describe('CalendarDateNavigator — Today in the clinic zone', () => {
  it("jumps to the clinic's today, not the device's", async () => {
    // 22:30 UTC on 5 Oct is 01:30 on 6 Oct in Riyadh (UTC+3, no DST).
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2099-10-05T22:30:00.000Z') });
    const onDateChange = vi.fn();
    render(
      <CalendarDateNavigator
        view="day"
        date="2099-10-01"
        onDateChange={onDateChange}
        timeZone="Asia/Riyadh"
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(onDateChange).toHaveBeenCalledWith('2099-10-06');
  });

  it('steps by one civil day across a DST change', async () => {
    const onDateChange = vi.fn();
    render(
      <CalendarDateNavigator
        view="day"
        date="2099-03-29"
        onDateChange={onDateChange}
        timeZone="Europe/Berlin"
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Next period' }));
    await userEvent.click(screen.getByRole('button', { name: 'Previous period' }));

    expect(onDateChange.mock.calls).toEqual([['2099-03-30'], ['2099-03-28']]);
  });
});
