import { describe, expect, it, vi } from 'vitest';

import { AuditRetentionService } from './audit-retention.service';

/**
 * Owner decision (ADR-058): audit partitions are NOT dropped by default. The drop needs the explicit
 * config AND a database approval, and any doubt means "keep". The clock is a parameter.
 */
const NOW = new Date('2026-12-06T03:10:00Z');
// 2025-06 ended 2025-07-01 (more than 365 days before NOW); 2026-09 ended 2026-10-01 (inside the window).
const PARTITIONS = [
  { name: 'audit_events_2025_06', from: new Date('2025-06-01T00:00:00Z'), to: new Date('2025-07-01T00:00:00Z') },
  { name: 'audit_events_2025_12', from: new Date('2025-12-01T00:00:00Z'), to: new Date('2026-01-01T00:00:00Z') },
  { name: 'audit_events_2026_09', from: new Date('2026-09-01T00:00:00Z'), to: new Date('2026-10-01T00:00:00Z') },
];

function build(opts: { enabled: unknown; approved: number | null | Error; entitled?: boolean; held?: boolean }) {
  const dropped: string[] = [];
  const audit = {
    ensurePartition: vi.fn(() => Promise.resolve()),
    partitions: () => Promise.resolve(PARTITIONS),
    retentionEntitled: () => Promise.resolve(opts.entitled ?? true),
    retentionHeld: () => Promise.resolve(opts.held ?? false),
    dropApprovedDays: () =>
      opts.approved instanceof Error ? Promise.reject(opts.approved) : Promise.resolve(opts.approved),
    dropPartition: (name: string) => {
      dropped.push(name);
      return Promise.resolve();
    },
  };
  const policy = { current: () => Promise.resolve({ auditLogDays: 365 }) };
  const config = { env: { AUDIT_PARTITION_DROP_ENABLED: opts.enabled } };
  const service = new AuditRetentionService(audit as never, policy as never, config as never);
  return { service, dropped, audit };
}

describe('AuditRetentionService — partition deletion is paused by default', () => {
  it('drops NOTHING by default and reports what would have been dropped', async () => {
    const { service, dropped } = build({ enabled: false, approved: 365 });
    const result = await service.sweep(NOW);
    expect(dropped).toEqual([]);
    expect(result.dropped).toEqual([]);
    expect(result.dropEnabled).toBe(false);
    expect(result.dropPausedBy).toBe('config');
    expect(result.wouldHaveDropped).toEqual(['audit_events_2025_06']);
    expect(result.approaching).toEqual(['audit_events_2025_12']);
    expect(result.created).toHaveLength(12); // creation is unaffected
  });

  it.each([undefined, null, 'true', 1, 'yes', 0, {}])('treats the config value %j as OFF (only boolean true enables)', async (value) => {
    const { service, dropped } = build({ enabled: value, approved: 365 });
    expect((await service.sweep(NOW)).dropEnabled).toBe(false);
    expect(dropped).toEqual([]);
  });

  it.each([null, 0, -5, 1.5, new Error('db unreachable')])('stays paused when the database approval is %j', async (approved) => {
    const { service, dropped } = build({ enabled: true, approved });
    const result = await service.sweep(NOW);
    expect(result.dropPausedBy).toBe('not_approved');
    expect(dropped).toEqual([]);
    expect(result.wouldHaveDropped).toContain('audit_events_2025_06');
  });

  it('drops only months wholly past BOTH the window and the approved period when both gates are open', async () => {
    const { service, dropped } = build({ enabled: true, approved: 365 });
    const result = await service.sweep(NOW);
    expect(result.dropEnabled).toBe(true);
    expect(dropped).toEqual(['audit_events_2025_06']);
    expect(result.dropped).toEqual(['audit_events_2025_06']);
  });

  it('never drops earlier than the approved period when it is longer than the window', async () => {
    const { service, dropped } = build({ enabled: true, approved: 3650 });
    const result = await service.sweep(NOW);
    expect(dropped).toEqual([]);
    expect(result.wouldHaveDropped).toContain('audit_events_2025_06');
  });

  it('still defers every drop while a legal hold is active, even with both gates open', async () => {
    const { service, dropped } = build({ enabled: true, approved: 365, held: true });
    const result = await service.sweep(NOW);
    expect(dropped).toEqual([]);
    expect(result.deferred).toEqual(['audit_events_2025_06']);
  });
});

describe('AuditRetentionService — missing months and the dry run (#118)', () => {
  // PARTITIONS holds no month at or after NOW, so all twelve months ahead are missing.
  const AHEAD = Array.from({ length: 12 }, (_, i) => {
    const month = new Date(Date.UTC(2026, 11 + i, 1));
    return `audit_events_${String(month.getUTCFullYear())}_${String(month.getUTCMonth() + 1).padStart(2, '0')}`;
  });

  it('reports the months ahead that were missing before a real sweep created them', async () => {
    const { service, audit } = build({ enabled: false, approved: null });
    const result = await service.sweep(NOW);
    expect(result.dryRun).toBe(false);
    expect(result.missingAhead).toEqual(AHEAD);
    expect(result.created).toEqual(AHEAD);
    expect(audit.ensurePartition).toHaveBeenCalledTimes(12);
    expect(result.wouldDrop).toEqual([]);
  });

  it('lists no missing month when the months ahead exist', async () => {
    const { service } = build({ enabled: false, approved: null });
    const existing = AHEAD.map((name) => ({
      name,
      from: new Date(`${name.slice(13, 17)}-${name.slice(18, 20)}-01T00:00:00Z`),
      to: new Date(Date.UTC(Number(name.slice(13, 17)), Number(name.slice(18, 20)), 1)),
    }));
    (service as unknown as { audit: { partitions: () => Promise<unknown> } }).audit.partitions = () =>
      Promise.resolve([...PARTITIONS, ...existing]);
    expect((await service.sweep(NOW)).missingAhead).toEqual([]);
  });

  it('a dry run creates nothing and drops nothing, and says what a real sweep would do', async () => {
    const { service, dropped, audit } = build({ enabled: true, approved: 365 });
    const result = await service.sweep(NOW, undefined, { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(audit.ensurePartition).not.toHaveBeenCalled();
    expect(dropped).toEqual([]);
    expect(result.created).toEqual([]);
    expect(result.dropped).toEqual([]);
    expect(result.missingAhead).toEqual(AHEAD);
    // The month a real sweep with both gates open drops.
    expect(result.wouldDrop).toEqual(['audit_events_2025_06']);
  });

  it('a dry run with deletion paused (the default) reports the paused months, never wouldDrop', async () => {
    const { service, dropped } = build({ enabled: false, approved: 365 });
    const result = await service.sweep(NOW, undefined, { dryRun: true });
    expect(dropped).toEqual([]);
    expect(result.wouldDrop).toEqual([]);
    expect(result.wouldHaveDropped).toEqual(['audit_events_2025_06']);
  });

  it('a dry run under a legal hold still reports the month as deferred, not as wouldDrop', async () => {
    const { service } = build({ enabled: true, approved: 365, held: true });
    const result = await service.sweep(NOW, undefined, { dryRun: true });
    expect(result.deferred).toEqual(['audit_events_2025_06']);
    expect(result.wouldDrop).toEqual([]);
  });
});

describe('AuditRetentionService — a month cut at local midnight ends at its own bound (#118)', () => {
  // Before migration 20261205128000 a month created on a UTC+2 session starts
  // and ends at local midnight; that migration does not move it. Its start is
  // in the previous UTC month.
  const LOCAL_DECEMBER = {
    name: 'audit_events_2025_12',
    from: new Date('2025-11-30T22:00:00Z'),
    to: new Date('2025-12-31T22:00:00Z'),
  };

  function withPartitions(partitions: unknown[], approved: number) {
    const dropped: string[] = [];
    const audit = {
      ensurePartition: vi.fn(() => Promise.resolve()),
      partitions: () => Promise.resolve(partitions),
      retentionEntitled: () => Promise.resolve(true),
      retentionHeld: () => Promise.resolve(false),
      dropApprovedDays: () => Promise.resolve(approved),
      dropPartition: (name: string) => {
        dropped.push(name);
        return Promise.resolve();
      },
    };
    const service = new AuditRetentionService(
      audit as never,
      { current: () => Promise.resolve({ auditLogDays: 365 }) } as never,
      { env: { AUDIT_PARTITION_DROP_ENABLED: true } } as never,
    );
    return { service, dropped };
  }

  it('keeps it while it still holds events inside the window (it was dropped a month early)', async () => {
    // Cutoff 2025-12-15: December's events after the 15th are still retained.
    const now = new Date('2026-12-15T00:00:00Z');
    const { service, dropped } = withPartitions([LOCAL_DECEMBER], 365);
    const result = await service.sweep(now);
    expect(dropped).toEqual([]);
    expect(result.dropped).toEqual([]);
    expect(result.approaching).toEqual(['audit_events_2025_12']);
  });

  it('drops it once its own upper bound is past the window', async () => {
    const now = new Date('2027-01-02T00:00:00Z'); // cutoff 2026-01-02, after 2025-12-31T22:00Z
    const { service, dropped } = withPartitions([LOCAL_DECEMBER], 365);
    await service.sweep(now);
    expect(dropped).toEqual(['audit_events_2025_12']);
  });
});
