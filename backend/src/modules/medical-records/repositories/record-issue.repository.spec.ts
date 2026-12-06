import { describe, expect, it, vi } from 'vitest';

import { currentTenantContext, type PrismaService } from '../../../shared/database';

import { RecordIssueRepository } from './record-issue.repository';

/**
 * The record-issue queue's three statements run under signed `system` scope
 * (ADR-053: a Hospital Admin's own scope sees no `medical_records` row), so
 * Row-Level Security no longer confines them to a hospital — the explicit
 * `record.hospitalId` in each WHERE does. This pins that filter, and the
 * scope each statement runs in, for list (both the page and the count),
 * find and transition: dropping it would turn the queue cross-hospital.
 */

const HOSPITAL = '22222222-2222-4222-8222-222222222222';
const ISSUE = '33333333-3333-4333-8333-333333333333';
const ACTOR = '11111111-1111-4111-8111-111111111111';

/** The `where` of a mock's first call. */
function whereOf(mock: { mock: { calls: unknown[][] } }): unknown {
  return (mock.mock.calls[0]?.[0] as { where: unknown } | undefined)?.where;
}

function harness() {
  const scopes: (string | undefined)[] = [];
  const seen = <T>(value: T) =>
    vi.fn(() => {
      scopes.push(currentTenantContext()?.scope);
      return Promise.resolve(value);
    });
  const recordIssueReport = {
    findMany: seen([]),
    count: seen(0),
    findFirst: seen(null),
    updateMany: seen({ count: 1 }),
  };
  const prisma = { db: { recordIssueReport } } as unknown as PrismaService;
  return { repository: new RecordIssueRepository(prisma), recordIssueReport, scopes };
}

describe('RecordIssueRepository — the server-derived hospital filter', () => {
  it('confines the page and the count of list() to the caller’s hospital', async () => {
    const { repository, recordIssueReport, scopes } = harness();
    await repository.list({ status: 'open', sort: 'reportedAt:desc', page: 1, pageSize: 20, hospitalId: HOSPITAL });

    const pageWhere = { where: whereOf(recordIssueReport.findMany) };
    const countWhere = { where: whereOf(recordIssueReport.count) };
    expect(pageWhere.where).toEqual({ record: { hospitalId: HOSPITAL }, status: 'open' });
    expect(countWhere.where).toEqual({ record: { hospitalId: HOSPITAL }, status: 'open' });
    expect(scopes).toEqual(['system', 'system']);
  });

  it('keeps the filter when no status is asked for', async () => {
    const { repository, recordIssueReport } = harness();
    await repository.list({ status: undefined, sort: 'reportedAt:asc', page: 2, pageSize: 5, hospitalId: HOSPITAL });
    const pageWhere = { where: whereOf(recordIssueReport.findMany) };
    expect(pageWhere.where).toEqual({ record: { hospitalId: HOSPITAL } });
  });

  it('confines find() to the caller’s hospital', async () => {
    const { repository, recordIssueReport, scopes } = harness();
    await repository.find(ISSUE, HOSPITAL);
    const call = { where: whereOf(recordIssueReport.findFirst) };
    expect(call.where).toEqual({ id: ISSUE, record: { hospitalId: HOSPITAL } });
    expect(scopes).toEqual(['system']);
  });

  it('confines transition() to the caller’s hospital', async () => {
    const { repository, recordIssueReport, scopes } = harness();
    await repository.transition({ id: ISSUE, from: 'open', to: 'resolved', actorId: ACTOR, hospitalId: HOSPITAL });
    const call = { where: whereOf(recordIssueReport.updateMany) };
    expect(call.where).toEqual({ id: ISSUE, status: 'open', record: { hospitalId: HOSPITAL } });
    expect(scopes).toEqual(['system']);
  });
});
