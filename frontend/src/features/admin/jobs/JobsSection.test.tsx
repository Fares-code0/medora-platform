import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpJobsService, jobsService, type JobsOverview, type QueueHealth } from './jobs';
import { JobsSection } from './JobsSection';

/**
 * The jobs screen keeps three areas apart (#137, criterion 5): this
 * instance's counters, the queue/broker, and the durable failed jobs — and a
 * broker outage (reported by the API, inside a 200) never looks like the API
 * itself failing.
 */

const LOAD = { timeout: 10_000 };

function queue(overrides: Partial<QueueHealth> = {}): QueueHealth {
  return {
    driver: 'bullmq',
    status: 'ok',
    reasons: [],
    brokerReachable: true,
    brokerLatencyMs: 2,
    counts: { waiting: 3, active: 1, delayed: 7, failed: 2, completed: 40 },
    workers: 2,
    oldestWaitingAgeMs: 4_000,
    ...overrides,
  };
}

function overview(q: QueueHealth): JobsOverview {
  return {
    driver: q.driver,
    enabled: true,
    processLocal: true,
    queue: q,
    jobs: [
      {
        name: 'audit.retention-sweep',
        state: 'runnable',
        started: 5,
        succeeded: 4,
        failedAttempts: 1,
        deadLettered: 0,
        lastRunAt: null,
      },
    ],
  };
}

function renderWith(service: {
  overview: () => Promise<JobsOverview>;
  deadLetters?: () => Promise<readonly never[]>;
}) {
  vi.spyOn(jobsService, 'overview').mockImplementation(service.overview);
  vi.spyOn(jobsService, 'deadLetters').mockImplementation(
    service.deadLetters ?? (() => Promise.resolve([])),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <JobsSection />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const region = (name: string) => screen.getByRole('region', { name });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('JobsSection (#137)', () => {
  it('shows the three areas separately when everything is healthy', async () => {
    renderWith({ overview: () => Promise.resolve(overview(queue())) });

    expect(await screen.findByRole('region', { name: 'This instance' }, LOAD)).toBeInTheDocument();
    expect(within(region('This instance')).getByText('audit.retention-sweep')).toBeInTheDocument();

    const broker = region('Queue and broker');
    expect(within(broker).getByText('Healthy')).toBeInTheDocument();
    expect(within(broker).getByText('Workers').nextSibling).toHaveTextContent('2');
    expect(within(broker).getByText('Waiting').nextSibling).toHaveTextContent('3');
    expect(within(broker).queryByRole('alert')).toBeNull();

    expect(await screen.findByText('No failed jobs', {}, LOAD)).toBeInTheDocument();
    expect(region('Failed jobs')).toBeInTheDocument();
  });

  it('shows "broker unavailable" as an infrastructure state, with the rest of the screen intact', async () => {
    renderWith({
      overview: () =>
        Promise.resolve(
          overview(
            queue({
              status: 'unavailable',
              reasons: ['broker_unreachable'],
              brokerReachable: false,
              brokerLatencyMs: null,
              counts: null,
              workers: null,
              oldestWaitingAgeMs: null,
            }),
          ),
        ),
    });

    const broker = await screen.findByRole('region', { name: 'Queue and broker' }, LOAD);
    expect(within(broker).getByText('Broker unavailable')).toBeInTheDocument();
    expect(within(broker).getByRole('alert')).toHaveTextContent('The job broker is unavailable');
    expect(within(broker).getByText('Waiting').nextSibling).toHaveTextContent('Unknown');

    // Not the API-failure state: the other two areas still render.
    expect(screen.queryByText("Couldn't load this section")).toBeNull();
    expect(region('This instance')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Failed jobs' }, LOAD)).toBeInTheDocument();
  });

  it('shows the API failing as an application error, not as a broker outage', async () => {
    renderWith({ overview: () => Promise.reject(new Error('network down')) });

    expect(await screen.findByText("Couldn't load this section", {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('The job broker is unavailable')).toBeNull();
    expect(screen.queryByText('Broker unavailable')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Queue and broker' })).toBeNull();
    // The durable failed jobs are a separate request, and still shown.
    expect(await screen.findByRole('region', { name: 'Failed jobs' }, LOAD)).toBeInTheDocument();
  });

  it('lists why the queue is degraded', async () => {
    renderWith({
      overview: () =>
        Promise.resolve(
          overview(queue({ status: 'degraded', reasons: ['no_workers'], workers: 0 })),
        ),
    });

    const broker = await screen.findByRole('region', { name: 'Queue and broker' }, LOAD);
    expect(within(broker).getByText('Degraded')).toBeInTheDocument();
    expect(
      within(broker).getByText('No worker is connected, so queued jobs are not being processed.'),
    ).toBeInTheDocument();
  });

  it('says there is no broker on the inline driver', async () => {
    renderWith({
      overview: () =>
        Promise.resolve(
          overview(
            queue({
              driver: 'inline',
              status: 'not_applicable',
              brokerReachable: null,
              brokerLatencyMs: null,
              counts: null,
              workers: null,
              oldestWaitingAgeMs: null,
            }),
          ),
        ),
    });

    const broker = await screen.findByRole('region', { name: 'Queue and broker' }, LOAD);
    expect(within(broker).getByText('No broker')).toBeInTheDocument();
    expect(within(broker).getByText(/no broker to report on/)).toBeInTheDocument();
  });
});

describe('httpJobsService (#137)', () => {
  it('reads a broker outage from a 200, and dead letters from their own route', async () => {
    const { requests } = stubApi({
      'GET /administration/jobs': () =>
        envelope({
          driver: 'bullmq',
          enabled: false,
          processLocal: true,
          deadLettersDurable: true,
          scheduler: { driver: 'bullmq', firingEnabled: false, topology: 'disabled' },
          queue: {
            driver: 'bullmq',
            status: 'unavailable',
            reasons: ['broker_unreachable'],
            broker: { reachable: false, latencyMs: null },
            counts: null,
            workers: null,
            oldestWaitingAgeMs: null,
            checkedAt: '2026-12-04T12:00:00.000Z',
          },
          jobs: [],
        }),
      'GET /administration/jobs/dead-letters': () =>
        envelope([
          {
            id: 'd-1',
            job: 'files.orphan-sweep',
            failedAt: '2026-12-04T11:00:00.000Z',
            attempts: 3,
            error: 'Error',
            correlationId: 'c-1',
            trigger: 'schedule',
            replayedAt: null,
            replayedBy: null,
            replayCorrelationId: null,
          },
        ]),
    });

    const view = await httpJobsService.overview();
    expect(view.queue).toMatchObject({
      status: 'unavailable',
      brokerReachable: false,
      counts: null,
    });
    expect((await httpJobsService.deadLetters())[0]).toMatchObject({ job: 'files.orphan-sweep' });
    expect(requests.map((r) => r.path)).toEqual([
      '/administration/jobs',
      '/administration/jobs/dead-letters',
    ]);
  });

  it('rejects a 403 as an API error, which the screen shows as an error state', async () => {
    stubApi({
      'GET /administration/jobs': () =>
        json({ error: { code: 'forbidden', message: 'Forbidden' } }, 403),
    });

    await expect(httpJobsService.overview()).rejects.toMatchObject({ kind: 'forbidden' });
  });
});
