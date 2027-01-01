import { describe, expect, it } from 'vitest';

import { bodyDate, calendarDate } from './calendar-date';

const messageFor = (value: unknown): string | undefined => calendarDate.safeParse(value).error?.issues[0]?.message;

describe('calendarDate', () => {
  it.each(['2026-01-31', '2024-02-29', '0001-01-01', '9999-12-31'])('accepts %s', (value) => {
    expect(calendarDate.parse(value)).toBe(value);
  });

  it.each(['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '0000-01-01'])(
    'refuses %s, which is not on the calendar',
    (value) => {
      expect(messageFor(value)).toBe('Not a real date');
    },
  );

  it.each(['26-01-01', '2026-1-1', '2026-01-01T00:00:00Z', ' 2026-01-01', ''])('refuses the format of "%s"', (value) => {
    expect(messageFor(value)).toBe('Expected YYYY-MM-DD');
  });
});

describe('bodyDate', () => {
  it.each(['2026-02-28', '2024-02-29T10:00:00Z', '2026-02-28T23:30:00+03:00'])('reads %s', (value) => {
    expect(bodyDate.parse(value)).toEqual(new Date(value));
  });

  it.each(['2026-02-30', '2026-02-30T10:00:00Z', '2026-13-01', 'tomorrow', '', null, 0, true,
    '02/30/2026', '2026-2-30', '1', '2026', '+012026-01-01', '2026-01-01 10:00', '0001-01-01T00:00:00+14:00'])('refuses %s', (value) => {
    expect(bodyDate.safeParse(value).success).toBe(false);
  });
});
