import { beforeAll, describe, expect, it } from 'vitest';

import { loadAllCatalogues, type MessageKey, type PartialMessages } from '@/i18n';
import { en } from '@/i18n/messages/en';

import pageSource from './RescheduleRequestsPage.tsx?raw';

/**
 * The reschedule-request queue in French, Persian and Turkish. Those
 * catalogues are partial and fall back to English per key, so a queue key
 * they lack renders in English on an otherwise translated screen — which is
 * how the queue (doctor's and desk's, one page) looked before.
 *
 * The keys are read from the page's own source, so a key added to the page
 * without its translations fails here.
 */

const PARTIAL = ['fr', 'fa', 'tr'] as const;

/**
 * Owner decision of 2026-12-29: Medora supports Arabic and English only, and
 * no other translation is added or changed. A key added since then is listed
 * here by name and shows in English in these catalogues.
 */
const ENGLISH_ONLY: readonly string[] = ['rescheduleRequests.noteForDoctor'];

/** Every catalogue key the page source names, plus the queue's menu entry. */
const pageKeys = (): MessageKey[] => {
  const named = [...pageSource.matchAll(/'([a-zA-Z]+\.[\w.]+)'/g)].map((match) => match[1] ?? '');
  const keys = new Set<string>(['nav.appointmentsRescheduleRequests', ...named]);
  // Every queue message, including those the page reaches through a lookup table.
  for (const key of Object.keys(en)) if (key.startsWith('rescheduleRequests.')) keys.add(key);
  return [...keys]
    .filter((key): key is MessageKey => Object.hasOwn(en, key) && !ENGLISH_ONLY.includes(key))
    .sort();
};

/** Shared components the page renders (ErrorState, Pagination) and their messages. */
const SHARED: readonly MessageKey[] = [
  'ui.retry',
  'ui.notConnected',
  'ui.notConnectedBody',
  'ui.showingRange',
  'ui.pageNumber',
];

/** Keys whose translation is, correctly, the same text as the English. */
const SAME_AS_ENGLISH: Readonly<Record<(typeof PARTIAL)[number], readonly MessageKey[]>> = {
  // "min" is the French abbreviation too.
  fr: ['rescheduleRequests.requestedValue', 'ui.pageNumber'],
  fa: [],
  tr: [],
};

let catalogues: Record<(typeof PARTIAL)[number], PartialMessages>;
beforeAll(async () => {
  catalogues = await loadAllCatalogues();
});

describe('the reschedule-request queue in fr, fa and tr', () => {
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

  it.each(PARTIAL)('%s carries every key the queue renders, translated', (code) => {
    const catalogue = catalogues[code];
    const missing = [...pageKeys(), ...SHARED].filter((key) => catalogue[key] === undefined);
    expect(missing, `${code} falls back to English for`).toEqual([]);
    const copied = [...pageKeys(), ...SHARED].filter(
      (key) => catalogue[key] === en[key] && !SAME_AS_ENGLISH[code].includes(key),
    );
    expect(copied, `${code} copies English for`).toEqual([]);
  });

  it.each(PARTIAL)('%s names the queue the same in the menu and as the page title', (code) => {
    const catalogue = catalogues[code];
    expect(catalogue['nav.appointmentsRescheduleRequests']).toBe(
      catalogue['route.rescheduleRequests'],
    );
  });

  it('labels every request status, Expired included', () => {
    expect(
      PARTIAL.map((code) => [
        catalogues[code]['rescheduleRequests.status.pending'],
        catalogues[code]['rescheduleRequests.status.approved'],
        catalogues[code]['rescheduleRequests.status.rejected'],
        catalogues[code]['rescheduleRequests.status.withdrawn'],
        catalogues[code]['rescheduleRequests.status.superseded'],
        catalogues[code]['rescheduleRequests.status.expired'],
      ]),
    ).toEqual([
      ['En attente', 'Approuvée', 'Refusée', 'Retirée', 'Remplacée', 'Expirée'],
      ['در انتظار', 'تأییدشده', 'ردشده', 'پس‌گرفته‌شده', 'جایگزین‌شده', 'منقضی‌شده'],
      ['Beklemede', 'Onaylandı', 'Reddedildi', 'Geri çekildi', 'Geçersiz kılındı', 'Süresi doldu'],
    ]);
  });

  it('puts no bidi isolate in a catalogue value: the page isolates the patient name itself', () => {
    for (const code of PARTIAL) {
      for (const key of pageKeys()) {
        expect(catalogues[code][key], `${code}:${key}`).not.toMatch(/[⁦-⁩]/);
      }
    }
  });
});
