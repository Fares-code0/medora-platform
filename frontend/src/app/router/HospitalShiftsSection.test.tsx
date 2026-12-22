import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import { envelope, pageOf, stubApi } from '@/test/api-stub';

import { HospitalShiftsSection } from './HospitalShiftsSection';

/**
 * The composed Hospital Admin planner (#120, #261), end to end over the stub:
 * the writable scope, named and assigned from this hospital's affiliations,
 * never from the platform staff roster a Hospital Admin is refused.
 */

const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';

vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => ({
    status: 'ready',
    scope: { type: 'hospital', hospital: { id: HOSPITAL_ID, name: 'Al Noor' } },
  }),
  useInvalidateAdminScope: () => () => undefined,
}));
vi.mock('@/app/providers', () => ({
  useCan: () => () => true,
  useToast: () => ({ toast: () => undefined }),
}));

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('assigns a shift to an affiliated person and sends no hospital', async () => {
  const days = [true, false, false, false, false, false, false];
  const api = stubApi({
    'GET /administration/shifts': () => envelope([]),
    'POST /administration/shifts': () =>
      envelope({ id: 'n1', staffId: 's1', kind: 'morning', days }),
    [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: () =>
      pageOf([
        {
          id: 'a1',
          staffId: 's1',
          displayName: 'Amira Khalil',
          role: 'nurse',
          department: null,
          startedAt: '2026-10-01T08:00:00.000Z',
          endedAt: null,
          active: true,
        },
      ]),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <MemoryRouter>
        <HospitalShiftsSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  await userEvent.click(
    await screen.findByRole('button', { name: 'Assign shift' }, { timeout: 3_000 }),
  );
  const drawer = await screen.findByRole('dialog', { name: 'Assign shift' });
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mon' }));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Assign shift' }));

  await waitFor(() =>
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      staffId: 's1',
      kind: 'morning',
      days,
    }),
  );
  expect(api.requests.some((request) => request.path === '/administration/staff')).toBe(false);
});
