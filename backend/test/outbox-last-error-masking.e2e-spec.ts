import { describe, expect, it } from 'vitest';

import { DomainEventRepository } from '../src/modules/notifications/repositories/domain-event.repository';
import type { PrismaService } from '../src/shared/database';

/**
 * The outbox `domain_events.last_error` column carries no patient
 * identifier and no row text (#55, ADR-061 §3 item 11).
 *
 * `NotificationDispatchService` hands `recordFailure` the raw message of
 * whatever fan-out threw, and the column is read by operators. What is
 * asserted is the value the repository writes, so the database is not
 * needed: the Prisma delegate is a recorder.
 */
function recordingRepository(): { repository: DomainEventRepository; written: unknown[] } {
  const written: unknown[] = [];
  const prisma = {
    db: {
      domainEvent: {
        update: (args: unknown) => {
          written.push(args);
          return Promise.resolve({});
        },
      },
    },
  } as unknown as PrismaService;

  return { repository: new DomainEventRepository(prisma), written };
}

describe('outbox lastError masking (#55)', () => {
  it.each([
    ['a handle and an email', 'Fan-out failed for PT-7K2M9Q45 (mona.adel@example.com)'],
    ['an encoded handle', 'Fan-out failed for PT%2D7K2M9Q45'],
    ['a driver row', 'Fan-out failed: Failing row contains (PT-7K2M9Q45, Mona Adel, +20 100 555 0142)'],
  ])('writes no identifier from %s', async (_case, message) => {
    const { repository, written } = recordingRepository();

    await repository.recordFailure('6f1c1d7e-0000-4000-8000-000000000001', message);

    expect(written).toHaveLength(1);
    const { data } = written[0] as { data: { status: string; lastError: string } };
    expect(data.status).toBe('failed');
    expect(data.lastError).toMatch(/^Fan-out failed/);
    expect(data.lastError).not.toMatch(/7K2M9Q/i);
    expect(data.lastError).not.toContain('mona.adel@example.com');
    expect(data.lastError).not.toContain('Mona Adel');
    expect(data.lastError).not.toContain('555 0142');
  });

  it('keeps a message with nothing to mask readable', async () => {
    const { repository, written } = recordingRepository();

    await repository.recordFailure('6f1c1d7e-0000-4000-8000-000000000002', 'No rule for topic lab.released');

    expect((written[0] as { data: { lastError: string } }).data.lastError).toBe(
      'No rule for topic lab.released',
    );
  });
});

/**
 * #270: the drain now records a failed attempt with `recordAttemptFailure`
 * (retry, then dead letter) rather than `recordFailure`. The same masking
 * applies to both, and is asserted on the value written.
 */
function recordingAttemptRepository(): { repository: DomainEventRepository; written: unknown[] } {
  const written: unknown[] = [];
  const prisma = {
    db: {
      domainEvent: {
        updateMany: (args: unknown) => {
          written.push(args);
          return Promise.resolve({ count: 1 });
        },
      },
    },
  } as unknown as PrismaService;

  return { repository: new DomainEventRepository(prisma), written };
}

describe('outbox lastError masking on a retried or dead-lettered attempt (#55, #270)', () => {
  it.each([
    ['a retried attempt', 1, 'pending', 'retry'],
    ['the last attempt', 5, 'failed', 'dead-lettered'],
  ])('masks %s and guards on pending', async (_case, attempt, status, outcome) => {
    const { repository, written } = recordingAttemptRepository();

    const result = await repository.recordAttemptFailure(
      '6f1c1d7e-0000-4000-8000-000000000003',
      attempt,
      'Fan-out failed: Failing row contains (PT-7K2M9Q45, Mona Adel, +20 100 555 0142) mona.adel@example.com',
    );

    expect(result).toBe(outcome);
    const { where, data } = written[0] as {
      where: { status: string };
      data: { status: string; lastError: string };
    };
    expect(where.status).toBe('pending');
    expect(data.status).toBe(status);
    expect(data.lastError).toMatch(/^Fan-out failed/);
    expect(data.lastError).not.toMatch(/7K2M9Q/i);
    expect(data.lastError).not.toContain('mona.adel@example.com');
    expect(data.lastError).not.toContain('Mona Adel');
    expect(data.lastError).not.toContain('555 0142');
  });
});
