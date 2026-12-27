import type { ReactNode } from 'react';

import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { LOCALE_CODES, LOCALES, loadAllCatalogues, translate, type Locale } from '@/i18n';
import { LocaleContext } from '@/i18n/locale-context';

import { BottomTabBar } from './BottomTabBar';
import {
  adminNavigation,
  bottomTabLabelKey,
  doctorNavigation,
  laboratoryNavigation,
  pharmacyNavigation,
  receptionNavigation,
  type NavigationConfig,
} from './navigation';

/**
 * The phone's bottom tab bar: a label never truncates. Headless QA at 390px
 * showed the doctor's Appointments tab as "Appoint…": a fifth of the bar is
 * ~69px at 360px and ~75px at 390px, and "Appointments" is ~81px in Open
 * Sans at the 12px touch caption. The fix has two parts, both pinned here:
 *
 * 1. a label wraps to a second line instead of truncating (the bar keeps its
 *    48px-high targets, and its inline padding went to the label); and
 * 2. a label whose single word cannot fit even so gets a short form for the
 *    tab only (`shortLabelKey`) — English "Bookings" for "Appointments".
 *
 * Widths were measured in headless Chrome at 360px and 390px, 11px and 12px,
 * for every role and every locale. The character budgets below are the
 * measured limit expressed as a count, so a new or retranslated tab label
 * that would truncate fails here rather than on a phone.
 */

vi.mock('@/app/providers', () => ({ useCan: () => () => true }));

const ROLES: ReadonlyArray<readonly [string, NavigationConfig]> = [
  ['doctor', doctorNavigation],
  ['admin', adminNavigation],
  ['reception', receptionNavigation],
  ['laboratory', laboratoryNavigation],
  ['pharmacy', pharmacyNavigation],
];

/**
 * The longest unbreakable run, in characters, that fits a tab of a bar with
 * this many slots (tabs + More) at 360px. Measured: French "d’ensemble"
 * (10 characters) is 65px of a five-slot tab's 69px; English "Appointments"
 * (12) is 81px of a four-slot tab's 86px.
 */
const WORD_BUDGET: Readonly<Record<number, number>> = { 5: 10, 4: 12, 3: 17 };

const slotsOf = (config: NavigationConfig) => Math.min(config.bottomTabIds.length, 4) + 1;

/** Runs a line cannot break inside: split at spaces and after a hyphen. */
const segments = (label: string) =>
  label
    .replace(/‌/g, '')
    .split(/\s+|(?<=-)/)
    .filter(Boolean);

const longestRun = (label: string) =>
  Math.max(...segments(label).map((segment) => Array.from(segment).length));

function tabLabels(config: NavigationConfig, locale: Locale): string[] {
  const items = config.sections
    .flatMap((section) => section.items)
    .filter((item) => config.bottomTabIds.includes(item.id))
    .slice(0, 4);
  return [
    ...items.map((item) => translate(locale, bottomTabLabelKey(item))),
    translate(locale, 'shell.more'),
  ];
}

function renderBar(config: NavigationConfig, locale: Locale, path = '/') {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <LocaleContext.Provider
      value={{
        locale,
        dir: locale === 'ar' || locale === 'fa' ? 'rtl' : 'ltr',
        setLocale: () => undefined,
        locales: LOCALES,
      }}
    >
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </LocaleContext.Provider>
  );
  render(<BottomTabBar config={config} onMore={() => undefined} />, { wrapper: Wrapper });
  return screen.getByRole('navigation');
}

beforeAll(async () => {
  await loadAllCatalogues();
});

describe('BottomTabBar labels', () => {
  it('shows the short label on the doctor’s Appointments tab, still linking to the book', () => {
    const bar = renderBar(doctorNavigation, 'en', '/doctor/appointments');
    const tab = within(bar).getByRole('link', { name: 'Bookings' });
    expect(tab).toHaveAttribute('href', '/doctor/appointments');
    expect(tab).toHaveAttribute('aria-current', 'page');
    expect(within(bar).queryByText('Appointments')).toBeNull();
  });

  it('wraps every label to at most two lines instead of truncating it', () => {
    const bar = renderBar(adminNavigation, 'en');
    const targets = [...within(bar).getAllByRole('link'), within(bar).getByRole('button')];
    // Overview, Doctors, System Logs and More.
    expect(targets).toHaveLength(4);
    // Large text: a tab is never narrower than its longest word, and the bar
    // takes a second row instead of splitting one ("Overv-iew").
    expect(targets[0]?.parentElement).toHaveClass('flex-wrap');
    for (const target of targets) {
      // ≥44px targets (UX §5.3): min-h-12 is 48px; the label never shrinks it.
      expect(target).toHaveClass('min-h-12', 'flex-1', 'min-w-[min-content]');
      // Top-aligned, so a two-line label never lifts its icon above the others'.
      expect(target).toHaveClass('justify-start', 'py-1.5');
      expect(target).not.toHaveClass('justify-center');
      const label = target.querySelector('span:last-child');
      expect(label, target.textContent ?? '').toHaveClass('line-clamp-2', 'break-words');
      // The clamp clips at two line boxes; caption's 1rem cuts Arabic/Persian marks.
      expect(label).toHaveClass('leading-[1.25rem]');
      expect(label).not.toHaveClass('truncate');
    }
  });

  it.each([
    ['en', 'Bookings'],
    ['ar', 'المواعيد'],
    ['fr', 'Rendez-vous'],
    ['fa', 'نوبت‌ها'],
    ['tr', 'Randevular'],
  ] as const)('labels the Appointments tab in %s in its own language', (locale, label) => {
    const bar = renderBar(doctorNavigation, locale);
    expect(within(bar).getByRole('link', { name: label })).toHaveAttribute(
      'href',
      '/doctor/appointments',
    );
  });

  it('keeps the full label on the sidebar and on a bar with room for it', () => {
    const bar = renderBar(receptionNavigation, 'en');
    expect(within(bar).getByRole('link', { name: 'Appointments' })).toBeInTheDocument();
    const short = ROLES.flatMap(([role, config]) =>
      config.sections
        .flatMap((section) => section.items)
        .filter((item) => item.shortLabelKey !== undefined)
        .map((item) => `${role}:${item.id}`),
    );
    // Only a five-slot bar that carries Appointments needs the short form.
    expect(short).toEqual(['doctor:appointments']);
  });
});

describe.each(ROLES)('the %s bottom bar fits every locale at 360px', (_role, config) => {
  const budget = WORD_BUDGET[slotsOf(config)] as number;

  it.each(LOCALE_CODES)('%s: no word is wider than a tab, no label longer than two lines', (locale) => {
    for (const label of tabLabels(config, locale)) {
      expect(longestRun(label), `${locale}: "${label}"`).toBeLessThanOrEqual(budget);
      expect(Array.from(label).length, `${locale}: "${label}"`).toBeLessThanOrEqual(2 * budget);
    }
  });
});

describe('the budget is real', () => {
  it('rejects the full English "Appointments" in a five-slot bar — the reason for the short label', () => {
    expect(longestRun(translate('en', 'nav.appointments'))).toBeGreaterThan(WORD_BUDGET[5] as number);
  });
});
