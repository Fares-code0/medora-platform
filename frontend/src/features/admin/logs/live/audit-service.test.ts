import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { EMPTY_AUDIT_FILTERS, auditParams, auditService } from './audit-service';

/** The audit adapter's contract with API §14.1–§14.2 (`audit.controller.ts`). */

function auditEventView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ev-1',
    occurredAt: '2026-12-01T10:00:00.000Z',
    actorId: '11111111-1111-4111-8111-111111111111',
    actorRole: 'admin',
    category: 'admin_activity',
    eventType: 'doctor.suspend',
    severity: 'warning',
    summary: 'Suspended Dr. Example',
    target: 'doctor:42',
    hospitalId: null,
    ipAddress: '10.0.0.1',
    device: 'Firefox',
    sessionId: null,
    incidentRef: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('auditService', () => {
  it('sends only the filters that are set, and reads the cursor, pivot and retention', async () => {
    const { requests } = stubApi({
      'GET /audit-events': () =>
        envelope({
          items: [auditEventView()],
          nextCursor: 'cur-2',
          hasMore: true,
          pivot: { byCategory: { admin_activity: 3 }, bySeverity: { warning: 3 } },
          meta: { retentionDays: 365 },
        }),
    });
    const page = await auditService.list(
      { ...EMPTY_AUDIT_FILTERS, q: 'suspend', severity: 'warning' },
      'cur-1',
    );
    expect(page).toMatchObject({
      nextCursor: 'cur-2',
      retentionDays: 365,
      pivot: { byCategory: { admin_activity: 3 }, bySeverity: { warning: 3 } },
    });
    expect(page.items[0]).toMatchObject({ eventType: 'doctor.suspend', severity: 'warning' });
    const query = requests[0]?.query;
    expect(query?.get('q')).toBe('suspend');
    expect(query?.get('severity')).toBe('warning');
    expect(query?.get('cursor')).toBe('cur-1');
    expect(query?.has('category')).toBe(false);
    expect(query?.has('actorRole')).toBe(false);
  });

  it('holds a one-character search back — the API needs two', () => {
    expect(auditParams({ ...EMPTY_AUDIT_FILTERS, q: 'a' })).toEqual({});
  });

  it('sends a date window as ISO instants', () => {
    const params = auditParams({ ...EMPTY_AUDIT_FILTERS, from: '2026-12-01T08:00' });
    expect(params['from']).toBe(new Date('2026-12-01T08:00').toISOString());
  });

  it('ends at the last page and carries no pivot on a page that did not compute one', async () => {
    stubApi({
      'GET /audit-events': () =>
        envelope({ items: [], hasMore: false, meta: { retentionDays: 90 } }),
    });
    await expect(auditService.list(EMPTY_AUDIT_FILTERS)).resolves.toEqual({
      items: [],
      nextCursor: null,
      pivot: null,
      retentionDays: 90,
    });
  });

  it('refuses an unknown category rather than mislabelling an event', async () => {
    stubApi({
      'GET /audit-events': () =>
        envelope({
          items: [auditEventView({ category: 'billing' })],
          hasMore: false,
          meta: { retentionDays: 90 },
        }),
    });
    await expect(auditService.list(EMPTY_AUDIT_FILTERS)).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('reads an event’s payload and correlated events, and passes a 404 through', async () => {
    stubApi({
      'GET /audit-events/ev-1': () =>
        envelope({
          ...auditEventView(),
          payload: { before: 'active', after: 'suspended' },
          correlated: [auditEventView({ id: 'ev-0', eventType: 'auth.login' })],
        }),
      'GET /audit-events/ev-x': () =>
        json({ message: 'Audit event not found', code: 'not_found' }, 404),
    });
    await expect(auditService.detail('ev-1')).resolves.toMatchObject({
      payload: { before: 'active', after: 'suspended' },
      correlated: [{ id: 'ev-0', eventType: 'auth.login' }],
    });
    await expect(auditService.detail('ev-x')).rejects.toMatchObject({ kind: 'not_found' });
  });
});
