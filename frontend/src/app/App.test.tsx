import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { LocaleProvider } from '@/i18n';

import { App } from './App';

vi.mock('./providers', () => ({
  AppProviders: ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  ),
  useAuth: () => ({ lockingSoon: true, keepWorking: vi.fn() }),
}));
vi.mock('./router', () => ({ AppRouter: () => <p>The page</p> }));

it('shows the idle warning beside whatever page is open (#405)', () => {
  render(<App />);
  expect(screen.getByText('The page')).toBeInTheDocument();
  expect(screen.getByText('This session is about to lock')).toBeInTheDocument();
});
