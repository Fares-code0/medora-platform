import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveScheduleSection } from './LiveScheduleSection';
import { WEEKDAYS, type WorkingDay } from './schedule';

/**
 * Working schedule live (API §18, M23.3): loading, error with retry, the 403
 * wording, a day saved as a whole-week PUT built from the server's latest
 * week, client validation mirroring the server, and refusals without a fake
 * success.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function week(overrides: Record<string, Partial<WorkingDay>> = {}): WorkingDay[] {
  return WEEKDAYS.map((day) => ({
    day,
    open: day !== 'Sun',
    startTime: '08:00',
    endTime: '16:00',
    breakLabel: null,
    ...overrides[day],
  }));
}

function renderSection(scope: 'platform' | 'hospital' = 'hospital') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveScheduleSection
          {...(scope === 'hospital' ? { scope, ownHospitalId: 'h1' } : { scope })}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  toast.mockReset();
});

describe('LiveScheduleSection', () => {
  it('shows the server week, with a closed day marked closed', async () => {
    stubApi({ 'GET /administration/working-days': () => envelope(week()) });
    renderSection();

    expect(await screen.findByText('Monday', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByLabelText('Opening time on Monday')).toHaveValue('08:00');
    expect(screen.getByText('Clinic closed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();
  });

  it('lets the first week be set where none has been saved, inventing no hours', async () => {
    const user = userEvent.setup();
    let saved: WorkingDay[] = [];
    const { requests } = stubApi({
      'GET /administration/working-days': () => envelope(saved),
      'PUT /administration/working-days': (request) => {
        saved = request.body as WorkingDay[];
        return envelope(saved);
      },
    });
    renderSection();

    expect(
      await screen.findByText('No working hours have been saved yet', {}, LOAD),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Not set')).toHaveLength(7);
    await user.click(screen.getByRole('switch', { name: 'Open on Monday' }));
    fireEvent.change(screen.getByLabelText('Opening time on Monday'), { target: { value: '09:00' } });
    await user.click(screen.getByRole('button', { name: 'Save Monday' }));

    await waitFor(() => expect(toast).toHaveBeenCalled(), LOAD);
    const body = requests.find((request) => request.method === 'PUT')?.body as WorkingDay[];
    expect(body).toHaveLength(7);
    expect(body.filter((day) => day.open)).toEqual([
      expect.objectContaining({ day: 'Mon', startTime: '09:00' }),
    ]);
    expect(await screen.findAllByText('Clinic closed')).toHaveLength(6);
    expect(screen.queryByText('No working hours have been saved yet')).toBeNull();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/working-days': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope(week());
      },
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Monday', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ 'GET /administration/working-days': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('saves a day by PUTting all seven rows built from the latest server week', async () => {
    let reads = 0;
    const api = stubApi({
      'GET /administration/working-days': () => {
        reads += 1;
        // The second read is another administrator's change to Friday.
        return envelope(reads === 1 ? week() : week({ Fri: { endTime: '14:00' } }));
      },
      'PUT /administration/working-days': () =>
        envelope(week({ Fri: { endTime: '14:00' }, Tue: { endTime: '17:30' } })),
    });
    renderSection();

    const end = await screen.findByLabelText('Closing time on Tuesday', {}, LOAD);
    fireEvent.change(end, { target: { value: '17:30' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save Tuesday' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'success' })),
    );
    const put = api.requests.find((request) => request.method === 'PUT');
    const body = put?.body as WorkingDay[];
    expect(body).toHaveLength(7);
    expect(body.find((row) => row.day === 'Tue')?.endTime).toBe('17:30');
    // Friday is the server's latest, not what this screen loaded first.
    expect(body.find((row) => row.day === 'Fri')?.endTime).toBe('14:00');
    expect(screen.queryByRole('button', { name: 'Save Tuesday' })).not.toBeInTheDocument();
  });

  it('saves a closed day, keeping its times', async () => {
    const api = stubApi({
      'GET /administration/working-days': () => envelope(week()),
      'PUT /administration/working-days': () => envelope(week({ Wed: { open: false } })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('switch', { name: 'Open on Wednesday' }, LOAD));
    await userEvent.click(screen.getByRole('button', { name: 'Save Wednesday' }));

    await waitFor(() => expect(api.requests.some((r) => r.method === 'PUT')).toBe(true));
    const body = api.requests.find((r) => r.method === 'PUT')?.body as WorkingDay[];
    expect(body.find((row) => row.day === 'Wed')).toMatchObject({
      open: false,
      startTime: '08:00',
      endTime: '16:00',
    });
  });

  it('refuses a close time before the open time without sending anything', async () => {
    const api = stubApi({ 'GET /administration/working-days': () => envelope(week()) });
    renderSection();

    const end = await screen.findByLabelText('Closing time on Monday', {}, LOAD);
    fireEvent.change(end, { target: { value: '07:00' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save Monday' }));

    expect(await screen.findByText('The day must open before it closes.')).toBeInTheDocument();
    expect(api.requests.filter((request) => request.method === 'PUT')).toHaveLength(0);
  });

  it('reports a refused save in the server words, re-reads the week and keeps the draft', async () => {
    let reads = 0;
    stubApi({
      'GET /administration/working-days': () => {
        reads += 1;
        return envelope(week());
      },
      'PUT /administration/working-days': () =>
        json({ code: 'validation_failed', detail: 'The day must start before it ends' }, 422),
    });
    renderSection();

    const end = await screen.findByLabelText('Closing time on Thursday', {}, LOAD);
    fireEvent.change(end, { target: { value: '18:00' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save Thursday' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'error' })),
    );
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'success' }));
    // Initial read, the read-modify-write read, and the refetch after the failure.
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));
    expect(screen.getByLabelText('Closing time on Thursday')).toHaveValue('18:00');
  });
});

describe('whose week the screen says it edits (#261)', () => {
  it.each([
    ['hospital', /your hospital’s own week/, /platform-wide default/],
    ['platform', /platform-wide default/, /your hospital’s own week/],
  ] as const)('%s', async (scope, says, never) => {
    stubApi({ 'GET /administration/working-days': () => envelope(week()) });
    renderSection(scope);
    expect(await screen.findByText(says)).toBeInTheDocument();
    expect(screen.queryByText(never)).not.toBeInTheDocument();
  });
});
