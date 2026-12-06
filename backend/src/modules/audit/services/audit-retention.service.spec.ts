import { describe, expect, it, vi } from 'vitest';

import { AuditRetentionService } from './audit-retention.service';

/**
 * Owner decision (ADR-058): audit partitions are NOT dropped by default. The drop needs the explicit
 * config AND a database approval, and any doubt means "keep". The clock is a parameter.
 */
const NOW = new Date('2026-12-06T03:10:00Z');
// 2025-06 ended 2025-07-01 (more than 365 days before NOW); 2026-09 ended 2026-10-01 (inside the window).
const PARTITIONS = [
  { name: 'audit_events_2025_06', from: new Date('2025-06-01T00:00:00Z') },
  { name: 'audit_events_2025_12', from: new Date('2025-12-01T00:00:00Z') },
  { name: 'audit_events_2026_09', from: new Date('2026-09-01T00:00:00Z') },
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
