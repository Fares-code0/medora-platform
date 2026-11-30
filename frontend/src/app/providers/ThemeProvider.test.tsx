import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider, useTheme } from './ThemeProvider';

/**
 * The provider's contract with the OS: with no stored choice it follows
 * `prefers-color-scheme` live; once the user picks light or dark, that choice
 * holds even when the OS setting changes afterwards.
 */

const THEME_KEY = 'medora.theme';
let osDark = false;
const listeners = new Set<(event: MediaQueryListEvent) => void>();

function setOsDark(next: boolean) {
  osDark = next;
  for (const listener of listeners) listener({ matches: next } as MediaQueryListEvent);
}

function Probe() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <>
      <output data-testid="theme">{`${theme}/${resolvedTheme}`}</output>
      <button type="button" onClick={() => setTheme('light')}>
        choose light
      </button>
    </>
  );
}

const isDark = () => document.documentElement.classList.contains('dark');

beforeEach(() => {
  osDark = false;
  listeners.clear();
  window.localStorage.clear();
  document.documentElement.classList.remove('dark');
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        get matches() {
          return query.includes('dark') ? osDark : false;
        },
        media: query,
        onchange: null,
        addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) =>
          listeners.delete(fn),
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ThemeProvider', () => {
  it('follows the OS while no theme has been chosen, including live changes', () => {
    osDark = true;
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('theme')).toHaveTextContent('system/dark');
    expect(isDark()).toBe(true);

    act(() => setOsDark(false));
    expect(screen.getByTestId('theme')).toHaveTextContent('system/light');
    expect(isDark()).toBe(false);
  });

  it('keeps an explicit choice when the OS setting changes afterwards', async () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'choose light' }));
    expect(window.localStorage.getItem(THEME_KEY)).toBe(JSON.stringify('light'));

    act(() => setOsDark(true));
    expect(screen.getByTestId('theme')).toHaveTextContent('light/light');
    expect(isDark()).toBe(false);
  });

  it('restores a stored choice on mount over the OS preference', () => {
    window.localStorage.setItem(THEME_KEY, JSON.stringify('dark'));
    osDark = false;
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('theme')).toHaveTextContent('dark/dark');
    expect(isDark()).toBe(true);
  });
});
