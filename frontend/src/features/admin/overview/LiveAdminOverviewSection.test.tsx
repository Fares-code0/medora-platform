import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveAdminOverviewSection } from './LiveAdminOverviewSection';

/**
 * The live Overview, over the real query hooks and HTTP adapters with only
 * the network stubbed. The stub answers as the API does for a Platform Admin:
 * `GET /doctors` and `GET /admin/message-flags` serve it, and appointment
 * oversight (`GET /admin/appointments`) refuses it with 403
 * `hospital_scope_required`. Stubbing the hooks instead hid that refusal.
 */

vi.mock('../doctors/api/service', async () => {
  const { httpDoctorsService } = await import('../doctors/http/http-doctors-service');
  return { doctorsService: httpDoctorsService };
});
vi.mock('../appointments/api/service', async () => {
  const { httpOversightService } = await import('../appointments/http/http-oversight-service');
  return { oversightService: httpOversightService };
});

afterEach(() => vi.unstubAllGlobals());

const LOAD = { timeout: 5_000 };
const DAY = 86_400_000;

function doctorView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'doc-1',
    fullName: 'Dr. Laila Mansour',
    title: null,
    specialty: 'Cardiology',
    departmentName: 'Cardiology',
    licenseNumber: 'CA-1',
    licenseExpiresOn: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10),
    professionalCategory: null,
    verificationStatus: 'pending',
    practiceStatus: 'active',
    ratingAvg: null,
    lastActiveAt: null,
    joinedAt: '2026-01-01T00:00:00.000Z',
    patientsCount: 0,
    appointments30d: 0,
    ...overrides,
  };
}

const openFlags = (totalItems: number) =>
  envelope({ items: [], page: 1, pageSize: 20, totalItems, totalPages: totalItems === 0 ? 0 : 1 });

function platformApi(overrides: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  const refused = () =>
    json({ code: 'hospital_scope_required', message: 'Appointment oversight is a hospital function' }, 403);
  return stubApi({
    'GET /doctors': () => pageOf([doctorView()]),
    'GET /admin/message-flags': () => openFlags(3),
    'GET /admin/appointments': refused,
    'GET /admin/appointments/summary': refused,
    ...overrides,
  });
}

function renderSection() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <MemoryRouter>
        <LiveAdminOverviewSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const verifications = () =>
  screen.findByRole('link', { name: /Doctor verifications pending/ }, LOAD);
const flags = () => screen.findByRole('link', { name: /Open safety flags in conversations/ }, LOAD);

describe('LiveAdminOverviewSection', () => {
  it('counts the work a Platform Admin can read, and links to it', async () => {
    platformApi();
    renderSection();

    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    expect(await verifications()).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: /Licences expiring soon/ })).toHaveTextContent('1');
    const open = await flags();
    expect(open).toHaveTextContent('3');
    expect(open).toHaveAttribute('href', '/admin/communications?tab=flags&status=open');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('never asks for appointment oversight, which the API refuses to the platform tier', async () => {
    const api = platformApi();
    renderSection();
    await verifications();
    await flags();

    expect(api.requests.map((request) => request.path).sort()).toEqual([
      '/admin/message-flags',
      '/doctors',
    ]);
    expect(screen.queryByText(/Appointments pending/)).not.toBeInTheDocument();
  });

  it('says what is not shown, rather than drawing zeros', async () => {
    platformApi();
    renderSection();
    await verifications();

    expect(screen.getByText('Not available at platform level')).toBeInTheDocument();
    expect(screen.getByText(/the API gives no figures across hospitals/)).toBeInTheDocument();
    expect(screen.getByText(/the platform has no patient roster/)).toBeInTheDocument();
    expect(
      screen.getByText(/Appointments waiting on a doctor are not counted/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Accounts with open issues/)).not.toBeInTheDocument();
  });

  it('shows no count while a source loads', () => {
    platformApi();
    renderSection();
    expect(screen.queryByRole('link', { name: /Doctor verifications/ })).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('keeps the other rows when one source fails, and retries only that source', async () => {
    let calls = 0;
    const api = platformApi({
      'GET /admin/message-flags': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'internal', ref: 'E' }, 500) : openFlags(2);
      },
    });
    renderSection();

    expect(await verifications()).toHaveTextContent('1');
    const retry = await screen.findByRole(
      'button',
      { name: 'Retry: Open safety flags in conversations' },
      LOAD,
    );
    const row = retry.closest('li') as HTMLElement;
    expect(within(row).getByText("This count couldn't be loaded.")).toBeInTheDocument();
    // A failed source has no number, and in particular not a zero.
    expect(row.textContent).not.toMatch(/\d/);
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();

    await userEvent.click(retry);
    await waitFor(async () => expect(await flags()).toHaveTextContent('2'));
    expect(api.requests.filter((request) => request.path === '/doctors')).toHaveLength(1);
  });

  it('marks both roster rows unavailable when the doctor roster fails', async () => {
    platformApi({ 'GET /doctors': () => json({ code: 'internal', ref: 'E' }, 500) });
    renderSection();

    expect(await flags()).toHaveTextContent('3');
    expect(
      await screen.findByRole('button', { name: 'Retry: Doctor verifications pending' }, LOAD),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Retry: Licences expiring soon' }),
    ).toBeInTheDocument();
  });

  it('names a missing permission as the reason, on its own row', async () => {
    platformApi({ 'GET /admin/message-flags': () => json({ code: 'forbidden' }, 403) });
    renderSection();

    expect(await verifications()).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
  });
});
