import { beforeAll, describe, expect, it } from 'vitest';

import { loadCatalogue, type MessageKey, type PartialMessages } from '@/i18n';
import { en } from '@/i18n/messages/en';

import pageSource from './RescheduleRequestsPage.tsx?raw';

/**
 * The reschedule-request queue (doctor's and desk's, one page) in Arabic.
 *
 * The keys are read from the page's own source, so a key added to the page
 * with its English pasted in as the Arabic fails here.
 */

/** Every catalogue key the page source names, plus the queue's menu entry. */
const pageKeys = (): MessageKey[] => {
  const named = [...pageSource.matchAll(/'([a-zA-Z]+\.[\w.]+)'/g)].map((match) => match[1] ?? '');
  const keys = new Set<string>(['nav.appointmentsRescheduleRequests', ...named]);
  // Every queue message, including those the page reaches through a lookup table.
  for (const key of Object.keys(en)) if (key.startsWith('rescheduleRequests.')) keys.add(key);
  return [...keys].filter((key): key is MessageKey => Object.hasOwn(en, key)).sort();
};

/** Shared components the page renders (ErrorState, Pagination) and their messages. */
const SHARED: readonly MessageKey[] = [
  'ui.retry',
  'ui.notConnected',
  'ui.notConnectedBody',
  'ui.showingRange',
  'ui.pageNumber',
];

let ar: PartialMessages;
beforeAll(async () => {
  ar = await loadCatalogue('ar');
});

describe('the reschedule-request queue in Arabic', () => {
  it('reads the keys it checks from the page', () => {
    const keys = pageKeys();
    // PR #105's additions and the status labels, Expired among them.
    for (const key of [
      'route.rescheduleRequests',
      'rescheduleRequests.zone.device',
      'rescheduleRequests.forbidden.noHospital',
      'rescheduleRequests.error.notFoundDesk',
      'rescheduleRequests.status.expired',
      'timeOff.back',
      'appointments.error.scheduleBusy',
    ] as const) {
      expect(keys).toContain(key);
    }
  });

  it('carries every key the queue renders, translated', () => {
    const keys = [...pageKeys(), ...SHARED];
    expect(keys.filter((key) => ar[key] === undefined), 'missing in Arabic').toEqual([]);
    expect(keys.filter((key) => ar[key] === en[key]), 'copied from English').toEqual([]);
  });

  it('names the queue the same in the menu and as the page title', () => {
    expect(ar['nav.appointmentsRescheduleRequests']).toBe(ar['route.rescheduleRequests']);
  });

  it('labels every request status, Expired included', () => {
    expect([
      ar['rescheduleRequests.status.pending'],
      ar['rescheduleRequests.status.approved'],
      ar['rescheduleRequests.status.rejected'],
      ar['rescheduleRequests.status.withdrawn'],
      ar['rescheduleRequests.status.superseded'],
      ar['rescheduleRequests.status.expired'],
    ]).toEqual(['معلّق', 'مقبول', 'مرفوض', 'مسحوب', 'لم يعد ساريًا', 'منتهي الصلاحية']);
  });

  it('puts no bidi isolate in a catalogue value: the page isolates the patient name itself', () => {
    for (const key of pageKeys()) expect(ar[key], key).not.toMatch(/[\u2066-\u2069]/);
  });
});
