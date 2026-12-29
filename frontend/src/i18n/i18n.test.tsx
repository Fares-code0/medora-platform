import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from './LocaleProvider';
import { LOCALES, LOCALE_CODES, directionOf, isLocale, localeMeta } from './locales';
import { LocaleSwitcher } from './LocaleSwitcher';
import {
  loadAllCatalogues,
  type MessageKey,
  type MessageValue,
  type PartialMessages,
  type PluralForms,
} from './messages';
import { en } from './messages/en';
import {
  interpolate,
  interpolateNodes,
  selectPluralForm,
  translate,
  useT,
  useTx,
} from './useT';

/**
 * Keys whose Arabic is, correctly, the same text as the English: a sample
 * address, a demo code, a brand or language name written in its own script.
 */
const AR_IDENTICAL_ALLOWED: readonly MessageKey[] = [
  // A sample address: an email is Latin in every language.
  'common.emailPlaceholder',
  // The product name, kept in Latin script in the Arabic shell as well.
  'nav.assistant',
];

/**
 * F-19's contract.
 *
 * Most of the guarantees here are enforced by the typechecker — a catalogue
 * missing a key does not compile — so these tests cover the two things types
 * cannot see: that the *values* are real translations rather than copied
 * English, and that direction actually reaches the document.
 */

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
});

afterEach(() => {
  window.localStorage.clear();
});

describe('the locale set', () => {
  it('carries metadata for every code in the union', () => {
    for (const code of LOCALE_CODES) {
      expect(localeMeta(code).code).toBe(code);
    }
    expect(LOCALES).toHaveLength(LOCALE_CODES.length);
  });

  it('is English and Arabic, and nothing else', () => {
    // Owner decision, 2026-12-29. Adding a language is a new decision.
    expect(LOCALE_CODES).toEqual(['en', 'ar']);
    expect(LOCALES.map((meta) => meta.label)).toEqual(['English', 'العربية']);
    for (const retired of ['fr', 'fa', 'tr']) expect(isLocale(retired), retired).toBe(false);
  });

  it('marks Arabic right-to-left and English left-to-right', () => {
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('en')).toBe('ltr');
  });

  it('rejects a code that is not a supported locale', () => {
    // The old type was `Locale = string`, so `'klingon'` was a valid locale
    // that silently fell back. The guard is what replaced that.
    expect(isLocale('en')).toBe(true);
    expect(isLocale('klingon')).toBe(false);
    expect(isLocale(undefined)).toBe(false);
    expect(isLocale('EN')).toBe(false);
  });
});

describe('the catalogues', () => {
  /*
   * English is the source and Arabic is complete. The kept French, Persian and
   * Turkish files are not loaded, so nothing here reads them.
   */
  const keys = Object.keys(en) as MessageKey[];
  // Loaded on demand in the app (NEW-21); every assertion reads both.
  let catalogues: Record<(typeof LOCALE_CODES)[number], PartialMessages>;
  beforeAll(async () => {
    catalogues = await loadAllCatalogues();
  });

  /** Every form of a message: the string itself, or each plural form. */
  const forms = (value: MessageValue | undefined): string[] =>
    value === undefined ? [] : typeof value === 'string' ? [value] : Object.values(value);

  /** The keys a catalogue actually carries. */
  const carried = (code: (typeof LOCALE_CODES)[number]) =>
    keys.filter((key) => catalogues[code][key] !== undefined);

  it('covers every key in Arabic, and nothing English does not have', () => {
    expect(Object.keys(catalogues.ar).sort()).toEqual(keys.slice().sort());
  });

  it('leaves no message empty', () => {
    for (const code of LOCALE_CODES) {
      for (const key of carried(code)) {
        for (const form of forms(catalogues[code][key])) {
          expect(form.trim(), `${code}:${key}`).not.toBe('');
        }
      }
    }
  });

  it('translates Arabic in full: identical to English only where allowed', () => {
    /*
     * The failure a type system cannot catch: a catalogue that satisfies
     * `Messages` by pasting the English in. Arabic must differ on every key
     * except the few where the same text is correct — a placeholder email,
     * a demo code, a language's own name. Each is listed by name, so a new
     * one is a reviewed decision rather than a slipped string.
     */
    const identical = keys.filter(
      (key) => JSON.stringify(catalogues.ar[key]) === JSON.stringify(en[key]),
    );
    expect(identical.sort()).toEqual([...AR_IDENTICAL_ALLOWED].sort());
  });

  it('keeps every interpolation placeholder that English declares', () => {
    /*
     * A dropped `{count}` is invisible until the number it was carrying
     * disappears from a live screen. The placeholder *set* has to survive
     * translation even though word order does not.
     *
     * For a plural message the set is taken over all its forms: Arabic's
     * `one` and `two` forms («موعد واحد», «موعدان») legitimately say the
     * number in the word, so no single form has to carry `{count}` — but
     * between them the forms must use exactly English's placeholders.
     */
    const slots = (texts: string[]) =>
      [...new Set(texts.flatMap((text) => text.match(/\{\w+\}/g) ?? []))].sort();
    for (const code of LOCALE_CODES) {
      for (const key of carried(code)) {
        expect(slots(forms(catalogues[code][key])), `${code}:${key}`).toEqual(
          slots(forms(en[key])),
        );
      }
    }
  });

  it('keeps a plural message plural, with every category the language uses', () => {
    for (const key of keys) {
      if (typeof en[key] === 'string') continue;
      for (const code of LOCALE_CODES) {
        const value = catalogues[code][key];
        if (value === undefined) continue;
        expect(typeof value, `${code}:${key} is not plural`).toBe('object');
        const categories = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
        expect(Object.keys(value).sort(), `${code}:${key}`).toEqual([...categories].sort());
      }
    }
  });
});

describe('before a catalogue has loaded', () => {
  it('answers in English, with the plural form chosen by English rules', async () => {
    // A fresh module, so no other test has loaded Arabic yet.
    vi.resetModules();
    const fresh = await import('./useT');
    expect(fresh.translate('ar', 'login.submit')).toBe(en['login.submit']);
    expect(fresh.translate('ar', 'shell.unreadCount', { count: 0 })).toBe(
      translate('en', 'shell.unreadCount', { count: 0 }),
    );
  });
});

describe('plurals', () => {
  const english: PluralForms = { one: '{count} appointment', other: '{count} appointments' };
  const arabic: PluralForms = {
    zero: 'لا مواعيد',
    one: 'موعد واحد',
    two: 'موعدان',
    few: '{count} مواعيد',
    many: '{count} موعدًا',
    other: '{count} موعد',
  };

  it('selects English one/other', () => {
    expect(selectPluralForm('en', english, 1)).toBe('{count} appointment');
    expect(selectPluralForm('en', english, 0)).toBe('{count} appointments');
    expect(selectPluralForm('en', english, 2)).toBe('{count} appointments');
  });

  it('selects all six Arabic forms', () => {
    expect(selectPluralForm('ar', arabic, 0)).toBe('لا مواعيد');
    expect(selectPluralForm('ar', arabic, 1)).toBe('موعد واحد');
    expect(selectPluralForm('ar', arabic, 2)).toBe('موعدان');
    expect(selectPluralForm('ar', arabic, 3)).toBe('{count} مواعيد');
    expect(selectPluralForm('ar', arabic, 10)).toBe('{count} مواعيد');
    expect(selectPluralForm('ar', arabic, 11)).toBe('{count} موعدًا');
    expect(selectPluralForm('ar', arabic, 99)).toBe('{count} موعدًا');
    expect(selectPluralForm('ar', arabic, 100)).toBe('{count} موعد');
    expect(selectPluralForm('ar', arabic, 102)).toBe('{count} موعد');
  });

  it('falls back to other for a missing category or a missing count', () => {
    expect(selectPluralForm('ar', { other: 'x' }, 2)).toBe('x');
    expect(selectPluralForm('en', english, undefined)).toBe('{count} appointments');
    expect(selectPluralForm('en', english, Number.NaN)).toBe('{count} appointments');
  });

  it('runs through t() for a catalogue plural key in English and Arabic', async () => {
    await loadAllCatalogues();
    expect(translate('en', 'ui.resultCount', { count: 1 })).toBe('1 result');
    expect(translate('en', 'ui.resultCount', { count: 5 })).toBe('5 results');
    const arabicForms = [0, 1, 2, 3, 11, 100].map((count) =>
      translate('ar', 'ui.resultCount', { count }),
    );
    // Six counts, six categories, six different sentences.
    expect(new Set(arabicForms).size).toBe(6);
    expect(arabicForms.every((text) => !text.includes('{'))).toBe(true);
  });
});

describe('interpolateNodes', () => {
  it('returns a plain string when every value is a primitive', () => {
    expect(interpolateNodes('Step {step} of {total}', { step: 2, total: 4 })).toBe('Step 2 of 4');
  });

  it('slots elements into the translated order', () => {
    const node = interpolateNodes('سيتم إيقاف {name} وإلغاء {count} مواعيد', {
      name: <strong>Dr. Lina</strong>,
      count: 3,
    });
    render(<p data-testid="rich">{node}</p>);
    const rich = screen.getByTestId('rich');
    expect(rich).toHaveTextContent('سيتم إيقاف Dr. Lina وإلغاء 3 مواعيد');
    expect(rich.querySelector('strong')).toHaveTextContent('Dr. Lina');
  });

  it('leaves a missing slot visible', () => {
    render(<p data-testid="rich">{interpolateNodes('Hello {name} {who}', { who: <b>x</b> })}</p>);
    expect(screen.getByTestId('rich')).toHaveTextContent('Hello {name} x');
  });

  it('is what useTx renders, in the active language', () => {
    function RichProbe() {
      const tx = useTx();
      return <p data-testid="rich">{tx('flow.stepOf', { step: <b>2</b>, total: 4 })}</p>;
    }
    render(<RichProbe />);
    expect(screen.getByTestId('rich')).toHaveTextContent('Step 2 of 4');
    expect(screen.getByTestId('rich').querySelector('b')).toHaveTextContent('2');
  });
});

describe('interpolate', () => {
  it('substitutes named parameters', () => {
    expect(interpolate('Step {step} of {total}', { step: 2, total: 4 })).toBe('Step 2 of 4');
  });

  it('leaves an unmatched placeholder visible rather than blanking it', () => {
    // "Step {step} of 4" is a bug someone fixes; "Step  of 4" is a bug
    // someone reads past.
    expect(interpolate('Step {step} of {total}', { total: 4 })).toBe('Step {step} of 4');
  });

  it('does not touch a message with no placeholders', () => {
    expect(interpolate('Sign in')).toBe('Sign in');
  });
});

function Probe() {
  const t = useT();
  return (
    <>
      <p data-testid="msg">{t('login.submit')}</p>
      <p data-testid="interp">{t('flow.stepOf', { step: 2, total: 4 })}</p>
      <LocaleSwitcher />
    </>
  );
}

function renderProbe() {
  return render(
    <LocaleProvider>
      <Probe />
    </LocaleProvider>,
  );
}

/**
 * `Select` is the DS combobox (a button plus a listbox), not a native
 * `<select>`, so options exist only while it is open.
 */
async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('combobox'));
  await user.click(await screen.findByRole('option', { name }));
}

describe('LocaleProvider', () => {
  it('starts in English and sets both lang and dir', () => {
    renderProbe();
    expect(screen.getByTestId('msg')).toHaveTextContent('Sign in');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('switches the document to RTL when Arabic is chosen', async () => {
    const user = userEvent.setup();
    renderProbe();

    await choose(user, 'العربية');

    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByTestId('msg')).toHaveTextContent('تسجيل الدخول');
  });

  it('sets dir back to ltr when leaving an RTL locale', async () => {
    /*
     * The bug this catches: setting `dir` on the way in and never on the way
     * out leaves an English UI laid out right-to-left. Positive-then-negative,
     * so the assertion cannot pass on a document that was never RTL.
     */
    const user = userEvent.setup();
    renderProbe();

    await choose(user, 'العربية');
    expect(document.documentElement.dir).toBe('rtl');

    await choose(user, 'English');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('en');
  });

  it('translates an interpolated message in every locale', async () => {
    const user = userEvent.setup();
    renderProbe();

    for (const meta of LOCALES) {
      await choose(user, meta.label);
      const rendered = screen.getByTestId('interp').textContent ?? '';
      expect(rendered, meta.code).toContain('2');
      expect(rendered, meta.code).toContain('4');
      expect(rendered, meta.code).not.toContain('{');
    }
  });

  it('persists the choice and restores it on the next mount', async () => {
    const user = userEvent.setup();
    const { unmount } = renderProbe();

    await choose(user, 'العربية');
    unmount();
    renderProbe();

    expect(screen.getByTestId('msg')).toHaveTextContent('تسجيل الدخول');
    expect(document.documentElement.lang).toBe('ar');
  });

  it.each(['fr', 'fa', 'tr'])(
    'starts in English for a browser that stored %s, and can switch to Arabic',
    async (retired) => {
      const user = userEvent.setup();
      window.localStorage.setItem('medora.locale', JSON.stringify(retired));
      renderProbe();
      expect(screen.getByTestId('msg')).toHaveTextContent('Sign in');
      expect(document.documentElement.lang).toBe('en');
      expect(document.documentElement.dir).toBe('ltr');

      await choose(user, 'العربية');
      expect(screen.getByTestId('msg')).toHaveTextContent('تسجيل الدخول');
    },
  );

  it('falls back to English for a stored value that is not a locale', () => {
    // Storage is user-writable and survives a release that drops a language.
    window.localStorage.setItem('medora.locale', JSON.stringify('klingon'));
    renderProbe();
    expect(screen.getByTestId('msg')).toHaveTextContent('Sign in');
  });
});

describe('LocaleSwitcher', () => {
  it('labels each option with its endonym', async () => {
    const user = userEvent.setup();
    renderProbe();
    await user.click(screen.getByRole('combobox'));

    for (const meta of LOCALES) {
      expect(await screen.findByRole('option', { name: meta.label })).toBeInTheDocument();
    }
  });

  it('offers exactly the supported locales and nothing else', async () => {
    const user = userEvent.setup();
    renderProbe();
    await user.click(screen.getByRole('combobox'));

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'English',
      'العربية',
    ]);
  });
});
