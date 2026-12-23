import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { LiveHolidaysSection } from '@/features/admin/holidays/LiveHolidaysSection';
import { LiveScheduleSection } from '@/features/admin/schedule/LiveScheduleSection';
import { envelope, stubApi } from '@/test/api-stub';

import { OwnHospital } from './OwnHospital';

/**
 * A hospital-owned list is cached under the hospital it belongs to, so a cache
 * that outlived a change of hospital could not show the previous one's rows.
 */

const session = vi.hoisted(() => ({ hospitalId: 'h1' }));
vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => ({
    status: 'ready',
    scope: { type: 'hospital', hospital: { id: session.hospitalId, name: 'Any' } },
  }),
  useInvalidateAdminScope: () => () => undefined,
}));
vi.mock('@/app/providers', () => ({
  useCan: () => () => true,
  useToast: () => ({ toast: () => undefined }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps each hospital’s lists under its own key and sends no hospital', async () => {
  const api = stubApi({
    'GET /administration/holidays': () => envelope([]),
    'GET /administration/working-days': () => envelope([]),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const show = (hospitalId: string) => {
    session.hospitalId = hospitalId;
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OwnHospital>
            {(id) => (
              <>
                <LiveHolidaysSection scope="hospital" ownHospitalId={id} />
                <LiveScheduleSection scope="hospital" ownHospitalId={id} />
              </>
            )}
          </OwnHospital>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return view;
  };

  const first = show('h1');
  await screen.findByText(/No holidays/i, {}, { timeout: 3_000 });
  first.unmount();
  show('h2');
  await screen.findByText(/No holidays/i, {}, { timeout: 3_000 });

  const keys = client
    .getQueryCache()
    .getAll()
    .map((query) => query.queryKey.join('/'));
  for (const id of ['h1', 'h2']) {
    expect(keys).toContain(`admin/holidays/live/${id}`);
    expect(keys).toContain(`admin/schedule/live/${id}`);
  }
  expect(api.requests.some((request) => request.query.has('hospitalId'))).toBe(false);
});
