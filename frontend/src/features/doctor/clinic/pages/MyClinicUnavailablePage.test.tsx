import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubApi } from '@/test/api-stub';

import { clinicRoutes } from '../routes';

import { MyClinicUnavailablePage } from './MyClinicUnavailablePage';

/**
 * "My clinic" in a live build (#34, WEB-5). Every seam here selects its HTTP
 * side, as a live build does. The seeded board must not load: the API gives a
 * doctor no queue read and a live session has no `clinicId`. The page says so
 * and fetches nothing. (The seeded board itself: `MyClinicPage.test.tsx`.)
 */

vi.mock('@/api/seam', () => ({
  selectService: <T,>(implementations: { readonly mock: T; readonly http: T }) =>
    implementations.http,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('My clinic in a live build', () => {
  it('loads the honest unavailable state, not the seeded board', async () => {
    const lazy = clinicRoutes[0]?.lazy;
    if (typeof lazy !== 'function') throw new Error('route is not lazy');
    const loaded = (await lazy()) as { Component?: unknown };
    expect(loaded.Component).toBe(MyClinicUnavailablePage);
  });

  it('names the missing API instead of blaming the session, and sends no request', () => {
    const api = stubApi({});
    render(<MyClinicUnavailablePage />);

    expect(screen.getByRole('heading', { name: 'My clinic' })).toBeInTheDocument();
    expect(screen.getByText('Your clinic board is not available yet')).toBeInTheDocument();
    expect(screen.getByText(/only administrators and reception/)).toBeInTheDocument();
    expect(screen.queryByText(/does not name a clinic/)).not.toBeInTheDocument();
    expect(api.requests).toEqual([]);
  });
});
