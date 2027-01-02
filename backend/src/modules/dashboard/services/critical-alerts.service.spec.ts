import { describe, expect, it } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { criticalAlertsQuerySchema } from '../dto/critical-alerts.schema';
import type { AlertSlice, CriticalAlertsRepository } from '../repositories/critical-alerts.repository';
import type { DashboardRepository } from '../repositories/dashboard.repository';

import { CriticalAlertsService } from './critical-alerts.service';

/**
 * The banner's paging and its fail-loud rule (#282, RM M27.3) over a fake
 * repository. The SQL half — keyset order, ties, scope — is
 * `test/bounded-reads.e2e-spec.ts`.
 */
const USER = { id: 'user-1' } as AuthenticatedUser;
const AT = new Date('2026-12-01T08:00:00.000Z');
const NOW = new Date('2026-12-30T12:00:00.000Z');
const down = () => Promise.reject(new Error('source down'));

/** Every row shares one instant, so only the id tiebreaker separates them. */
function sliceOf<T>(rows: readonly T[], idOf: (row: T) => string, slice?: AlertSlice): T[] {
  const after = slice?.after?.id;
  return rows.filter((row) => after === undefined || idOf(row) > after).slice(0, slice?.take);
}

function serviceWith(
  sizes: { labs: number; conflicts: number; reschedules: number },
  overrides: Partial<Record<keyof CriticalAlertsRepository, () => Promise<never>>> = {},
): CriticalAlertsService {
  const patient = { fullName: 'Test Patient' };
  const rows = <T>(count: number, make: (n: string) => T): T[] =>
    Array.from({ length: count }, (_, index) => make(String(index).padStart(4, '0')));
  const labs = rows(sizes.labs, (n) => ({ publicId: `LAB-${n}`, requestedAt: AT, patient, test: { name: 'K' } }));
  const conflicts = rows(sizes.conflicts, (n) => ({
    id: `00000000-0000-4000-8000-00000000${n}`,
    createdAt: AT,
    message: 'conflict',
    patient,
  }));
  const reschedules = rows(sizes.reschedules, (n) => ({ publicId: `APT-${n}`, startsAt: AT, patient }));

  const alerts = {
    unreviewedCriticalLabs: (_doctor: string, slice?: AlertSlice) =>
      Promise.resolve(sliceOf(labs, (row) => row.publicId, slice)),
    todaysCriticalAlerts: (_doctor: string, _start: Date, _end: Date, slice?: AlertSlice) =>
      Promise.resolve(sliceOf(conflicts, (row) => row.id, slice)),
    urgentReschedules: (_doctor: string, _from: Date, slice?: AlertSlice) =>
      Promise.resolve(sliceOf(reschedules, (row) => row.publicId, slice)),
    countAlerts: () => Promise.resolve(sizes.labs + sizes.conflicts + sizes.reschedules),
    ...overrides,
  };
  return new CriticalAlertsService(
    alerts as unknown as CriticalAlertsRepository,
    { doctorIdFor: () => Promise.resolve('doctor-1') } as unknown as DashboardRepository,
  );
}

async function walk(service: CriticalAlertsService, pageSize: number): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const query = criticalAlertsQuerySchema.parse({ pageSize, ...(cursor === null ? {} : { cursor }) });
    const page = await service.forDoctor(USER, query, NOW);
    pages.push(page.alerts.map((alert) => alert.id));
    cursor = page.nextCursor;
  } while (cursor !== null && pages.length < 50);
  return pages;
}

describe('CriticalAlertsService (#282)', () => {
  it('answers every alert when no page is asked for, however many there are', async () => {
    const view = await serviceWith({ labs: 1500, conflicts: 3, reschedules: 2 }).forDoctor(USER, {}, NOW);

    expect(view.alerts).toHaveLength(1505);
    expect(view.totalItems).toBe(1505);
    expect(view.nextCursor).toBeNull();
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'walks all three sources in the unpaged order, each alert once, at pageSize %i',
    async (pageSize) => {
      const service = serviceWith({ labs: 3, conflicts: 2, reschedules: 2 });
      const all = (await service.forDoctor(USER, {}, NOW)).alerts.map((alert) => alert.id);
      const pages = await walk(service, pageSize);

      expect(pages.flat()).toEqual(all);
      // No trailing empty page, at an exact fit included.
      expect(pages).toHaveLength(Math.ceil(7 / pageSize));
    },
  );

  it('carries the whole total on every page', async () => {
    const service = serviceWith({ labs: 3, conflicts: 2, reschedules: 2 });
    const first = await service.forDoctor(USER, { pageSize: 2 }, NOW);
    const second = await service.forDoctor(USER, { cursor: first.nextCursor ?? '', pageSize: 2 }, NOW);

    expect([first.totalItems, second.totalItems]).toEqual([7, 7]);
  });

  it.each(['unreviewedCriticalLabs', 'todaysCriticalAlerts', 'urgentReschedules', 'countAlerts'] as const)(
    'rejects a page when %s fails, never answering without it',
    async (method) => {
      const service = serviceWith({ labs: 1, conflicts: 1, reschedules: 1 }, { [method]: down });

      await expect(service.forDoctor(USER, { pageSize: 50 }, NOW)).rejects.toThrow('source down');
    },
  );

  it.each([
    '',
    'garbage',
    'lab|2026-12-01T08:00:00.000Z',
    'lab|2026-12-01|LAB-1',
    'other|2026-12-01T08:00:00.000Z|LAB-1',
    'alert|2026-12-01T08:00:00.000Z|not-a-uuid',
    'lab|2026-12-01T08:00:00.000Z|LAB-1|x',
    'lab|2026-02-31T08:00:00.000Z|LAB-1',
  ])('refuses the cursor %j', (cursor) => {
    expect(criticalAlertsQuerySchema.safeParse({ cursor }).success).toBe(false);
  });
});
