import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveSystemLogsSection } from './LiveSystemLogsSection';

/**
 * System Logs live (API §14): the server's events, its pivot and retention,
 * keyset "Load more", the detail drawer, and the refusal a missing
 * `logs.view` produces.
 */

const LOAD = { timeout: 5_000 };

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

function event(id: string, summary: string) {
  return {
    id,
    occurredAt: '2026-12-01T10:00:00.000Z',
    actorId: null,
    actorRole: 'system',
    category: 'system',
    eventType: 'job.completed',
    severity: 'info',
    summary,
    target: null,
    hospitalId: null,
    ipAddress: null,
    device: null,
    sessionId: null,
    incidentRef: null,
  };
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveSystemLogsSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LiveSystemLogsSection', () => {
  it('pages through the ledger by cursor and opens an event’s detail', async () => {
    const { requests } = stubApi({
      'GET /audit-events': (request) =>
        request.query.get('cursor') === 'cur-2'
          ? envelope({
              items: [event('ev-2', 'Second page event')],
              hasMore: false,
              meta: { retentionDays: 365 },
            })
          : envelope({
              items: [event('ev-1', 'First page event')],
              nextCursor: 'cur-2',
              hasMore: true,
              pivot: { byCategory: { system: 2 }, bySeverity: { info: 2 } },
              meta: { retentionDays: 365 },
            }),
      'GET /audit-events/ev-1': () =>
        envelope({
          ...event('ev-1', 'First page event'),
          payload: { job: 'sweep' },
          correlated: [],
        }),
    });
    const user = userEvent.setup();
    renderSection();

    expect(await screen.findByText('First page event', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText('The ledger keeps 365 days of events.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more events' }));
    expect(await screen.findByText('Second page event', undefined, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more events' })).not.toBeInTheDocument();
    expect(requests.filter((request) => request.path === '/audit-events')).toHaveLength(2);

    await user.click(screen.getAllByRole('button', { name: 'job.completed' })[0] as HTMLElement);
    expect(await screen.findByText(/"job": "sweep"/, undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText('No correlated events')).toBeInTheDocument();
  });

  it('re-queries the server when a filter changes', async () => {
    const { requests } = stubApi({
      'GET /audit-events': () =>
        envelope({ items: [], hasMore: false, meta: { retentionDays: 30 } }),
    });
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('No events match these filters', undefined, LOAD)).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: 'Search summaries' }), 'login');
    await vi.waitFor(() =>
      expect(requests.some((request) => request.query.get('q') === 'login')).toBe(true),
    );
  });

  it('says a missing permission is not something Retry fixes', async () => {
    stubApi({
      'GET /audit-events': () => json({ message: 'Forbidden', code: 'forbidden' }, 403),
    });
    renderSection();
    expect(await screen.findByText(/permission/i, undefined, LOAD)).toBeInTheDocument();
  });
});

/**
 * Mounted for a Hospital Admin too (#120). The SERVER confines the ledger to
 * that hospital, so the request names no hospital: a guard against a client
 * that starts asserting a scope the session already carries.
 */
describe('LiveSystemLogsSection request scope', () => {
  it('sends no hospital of its own: the server scopes the ledger', async () => {
    const { requests } = stubApi({
      'GET /audit-events': () =>
        envelope({
          items: [event('ev-1', 'Employment started')],
          hasMore: false,
          pivot: { byCategory: { system: 1 }, bySeverity: { info: 1 } },
          meta: { retentionDays: 365 },
        }),
    });
    renderSection();

    await screen.findByText('Employment started', undefined, LOAD);
    const reads = requests.filter((request) => request.path === '/audit-events');
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect([...read.query.keys()].some((key) => /hospital/i.test(key))).toBe(false);
    }
  });
});
