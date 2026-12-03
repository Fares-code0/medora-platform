import { describe, expect, it } from 'vitest';

import { planSlots, publishRefusal, withdrawRefusal, type SlotDraft } from './published-slots';

/** The publish form's pure logic: the series it describes, and what a refusal means. */

const NOW = new Date('2099-10-01T00:00:00.000Z');
const ZONE = 'Asia/Riyadh'; // UTC+3, no daylight saving.

const DRAFT: SlotDraft = {
  date: '2099-10-06',
  firstStart: '09:00',
  mode: 'single',
  lastStart: '12:00',
  count: '4',
  durationMin: '30',
};

const plan = (patch: Partial<SlotDraft>, bufferMin = 0) =>
  planSlots({ ...DRAFT, ...patch }, { timeZone: ZONE, bufferMin, now: NOW });

describe('planSlots', () => {
  it('reads a single slot as a clinic wall clock', () => {
    expect(plan({}).slots).toEqual([
      { time: '09:00', endTime: '09:30', startsAt: '2099-10-06T06:00:00.000Z', durationMin: 30 },
    ]);
  });

  it('steps a series by duration plus buffer, up to the last start', () => {
    const { slots } = plan({ mode: 'until', lastStart: '10:30' }, 15);
    expect(slots.map((slot) => slot.time)).toEqual(['09:00', '09:45', '10:30']);
  });

  it('makes a series of a set number', () => {
    expect(plan({ mode: 'count', count: '3' }).slots.map((slot) => slot.time)).toEqual([
      '09:00',
      '09:30',
      '10:00',
    ]);
  });

  it('allows exactly 100 and refuses 101, saying how many were described', () => {
    const hundred = plan({ firstStart: '00:00', durationMin: '5', mode: 'count', count: '100' });
    expect(hundred.slots).toHaveLength(100);
    const over = plan({ firstStart: '00:00', durationMin: '5', mode: 'count', count: '101' });
    expect(over.slots).toEqual([]);
    expect(over.overCap).toBe(101);
  });

  it('applies the server bounds and the midnight rule', () => {
    expect(plan({ durationMin: '4' }).issues.durationMin).toBe('publishedSlots.issue.duration');
    expect(plan({ durationMin: '481' }).issues.durationMin).toBe('publishedSlots.issue.duration');
    expect(plan({ firstStart: '23:45' }).issues.durationMin).toBe(
      'publishedSlots.issue.pastMidnight',
    );
    // Ending exactly at midnight is still the same day.
    expect(plan({ firstStart: '23:30' }).slots).toHaveLength(1);
    expect(plan({ mode: 'count', count: '40' }).issues.count).toBe(
      'publishedSlots.issue.pastMidnight',
    );
  });

  it('converts clinic wall clocks across a daylight-saving change', () => {
    const ny = (patch: Partial<SlotDraft>) =>
      planSlots(
        { ...DRAFT, ...patch },
        { timeZone: 'America/New_York', bufferMin: 0, now: new Date('2027-01-01T00:00:00Z') },
      );
    // 2027-03-14: 02:00 EST jumps to 03:00 EDT.
    expect(ny({ date: '2027-03-13' }).slots[0]?.startsAt).toBe('2027-03-13T14:00:00.000Z');
    expect(ny({ date: '2027-03-15' }).slots[0]?.startsAt).toBe('2027-03-15T13:00:00.000Z');
    expect(ny({ date: '2027-03-14', firstStart: '01:30' }).slots[0]?.startsAt).toBe(
      '2027-03-14T06:30:00.000Z',
    );
    expect(ny({ date: '2027-03-14', firstStart: '03:00' }).slots[0]?.startsAt).toBe(
      '2027-03-14T07:00:00.000Z',
    );
    expect(ny({ date: '2027-03-14', firstStart: '02:30' }).issues.firstStart).toBe(
      'publishedSlots.issue.skippedTime',
    );
  });

  it('refuses a slot that is not in the future, and a last start before the first', () => {
    expect(plan({ date: '2099-09-30' }).issues.firstStart).toBe('publishedSlots.issue.past');
    expect(plan({ mode: 'until', lastStart: '08:00' }).issues.lastStart).toBe(
      'publishedSlots.issue.lastBeforeFirst',
    );
  });
});

describe('publishRefusal', () => {
  const conflict = (
    reason: string | undefined,
    slotIndex?: string,
    extra: { code?: string; detail?: string } = {},
  ) => ({
    kind: 'conflict',
    code: extra.code ?? 'slot_conflict',
    detail: extra.detail ?? 'whatever the server words today',
    fieldErrors: {
      ...(reason === undefined ? {} : { reason: [reason] }),
      ...(slotIndex === undefined ? {} : { slotIndex: [slotIndex] }),
    },
  });

  it.each([
    ['past_midnight', 'publishedSlots.conflict.pastMidnight'],
    ['time_off', 'publishedSlots.conflict.timeOff'],
    ['overlaps_appointment', 'publishedSlots.conflict.otherAppointment'],
    ['overlaps_slot', 'publishedSlots.conflict.ownSlot'],
    ['overlaps_in_batch', 'publishedSlots.conflict.withinRequest'],
    ['outside_working_hours', 'publishedSlots.conflict.outsideWorkingHours'],
  ])('words reason %s without reading the detail', (reason, key) => {
    expect(publishRefusal(conflict(reason, '2')).key).toBe(key);
    expect(publishRefusal(conflict(reason, '2'))).toMatchObject({ slotIndex: 2, slotNumber: 3 });
  });

  it('points an outside_working_hours refusal at the availability page', () => {
    expect(publishRefusal(conflict('outside_working_hours', '0')).linkToAvailability).toBe(true);
    expect(publishRefusal(conflict('time_off', '0')).linkToAvailability).toBeUndefined();
  });

  it('is 0-based: a single-object body names slot 0, shown as slot 1', () => {
    expect(publishRefusal(conflict('time_off', '0'))).toEqual({
      key: 'publishedSlots.conflict.timeOff',
      slotIndex: 0,
      slotNumber: 1,
    });
  });

  it('ignores an English sentence that used to be matched, when a reason is present', () => {
    expect(
      publishRefusal(
        conflict('overlaps_slot', '1', { detail: 'The doctor is unavailable at that time' }),
      ).key,
    ).toBe('publishedSlots.conflict.ownSlot');
  });

  it('keeps the detail only as the fallback for a reason it has no copy for', () => {
    expect(publishRefusal(conflict('brand_new_reason', '4', { detail: 'Something new' }))).toEqual({
      key: 'publishedSlots.conflict.generic',
      slotIndex: 4,
      slotNumber: 5,
      detail: 'Something new',
    });
    // No reason at all (an older server) never parses the sentence.
    expect(
      publishRefusal(
        conflict(undefined, undefined, { detail: 'An appointment cannot run past midnight' }),
      ).key,
    ).toBe('publishedSlots.conflict.generic');
  });

  it('reads employment_ended by reason and by code, with no slot index', () => {
    const byReason = publishRefusal(
      conflict('employment_ended', undefined, { code: 'employment_ended' }),
    );
    expect(byReason).toEqual({
      key: 'publishedSlots.error.employmentEnded',
      employmentEnded: true,
    });
    expect(
      publishRefusal(conflict(undefined, undefined, { code: 'employment_ended' })).employmentEnded,
    ).toBe(true);
  });

  it('reads a missing employment and a 422', () => {
    expect(publishRefusal({ kind: 'not_found' }).key).toBe('publishedSlots.error.noEmployment');
    expect(
      publishRefusal({
        kind: 'validation',
        fieldErrors: { '2.startsAt': ['A slot must start in the future'], durationMin: ['x'] },
      }),
    ).toEqual({
      key: 'publishedSlots.error.fields',
      fields: {
        firstStart: 'publishedSlots.issue.past',
        durationMin: 'publishedSlots.issue.duration',
      },
      slotNumber: 3,
      slotIndex: 2,
    });
  });
});

describe('publishRefusal — a schedule being changed', () => {
  it('reads 503 service_unavailable as "try again in a moment"', () => {
    expect(
      publishRefusal({ kind: 'server', ref: 'HTTP-503', code: 'service_unavailable' }).key,
    ).toBe('appointments.error.scheduleBusy');
  });
});

describe('withdrawRefusal', () => {
  it('reads 409 slot_booked and 404', () => {
    expect(withdrawRefusal({ kind: 'conflict', code: 'slot_booked', detail: 'x' })).toBe(
      'publishedSlots.error.booked',
    );
    expect(withdrawRefusal({ kind: 'not_found' })).toBe('publishedSlots.error.withdrawNotFound');
  });
});
