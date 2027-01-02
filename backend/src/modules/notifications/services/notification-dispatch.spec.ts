import { describe, expect, it, vi } from 'vitest';

import {
  type AttemptOutcome,
  type ClaimedEvent,
  type DomainEventRepository,
  maskOutboxError,
  OUTBOX_MAX_ATTEMPTS,
  statusAfterFailure,
} from '../repositories/domain-event.repository';
import type { NotificationRecipientRepository } from '../repositories/notification-recipient.repository';
import { REDACTED_KEYS } from '../../../common/logging/redaction';
import type { PermissionResolver } from '../../../shared/authz';
import type { CacheService } from '../../../shared/cache';
import type { PrismaService } from '../../../shared/database';

import { type ChannelPreferences, DEFAULT_PREFERENCES } from './channel-selection';
import type { CriticalLabRoutingService } from './critical-lab-routing.service';
import type { DoctorDepartureService } from './doctor-departure.service';
import type { HospitalEscalationService } from './hospital-escalation.service';
import { isCriticalEvent, NotificationDispatchService } from './notification-dispatch.service';
import { NOTIFICATION_RULES } from './notification-rules';

/**
 * The outbox state machine (#270), without a database: the repository is a
 * scripted double, so what is asserted is which transition the drain asks
 * for. The SQL itself is exercised by `notification-outbox-at-least-once.
 * e2e-spec.ts`.
 */

describe('statusAfterFailure', () => {
  it('keeps the event pending while attempts remain', () => {
    for (let attempt = 1; attempt < OUTBOX_MAX_ATTEMPTS; attempt += 1) {
      expect(statusAfterFailure(attempt)).toBe('pending');
    }
  });

  it('dead-letters on the last allowed attempt, and after it', () => {
    expect(statusAfterFailure(OUTBOX_MAX_ATTEMPTS)).toBe('failed');
    expect(statusAfterFailure(OUTBOX_MAX_ATTEMPTS + 1)).toBe('failed');
    expect(statusAfterFailure(2, 2)).toBe('failed');
  });
});

describe('maskOutboxError (#55)', () => {
  it('withholds handles and addresses', () => {
    const masked = maskOutboxError('Fan-out failed for PT-7K2M9Q45 (someone@example.test)');
    expect(masked).toMatch(/^Fan-out failed/);
    expect(masked).not.toMatch(/7K2M9Q/);
    expect(masked).not.toContain('someone@example.test');
  });
});

describe('isCriticalEvent', () => {
  it('is true for the critical lab topics and false for routine ones', () => {
    expect(isCriticalEvent('lab_result.critical', NOTIFICATION_RULES['lab_result.critical'])).toBe(true);
    expect(isCriticalEvent('lab_order.critical_released', NOTIFICATION_RULES['lab_order.critical_released'])).toBe(
      true,
    );
    expect(isCriticalEvent('appointment.confirmed', NOTIFICATION_RULES['appointment.confirmed'])).toBe(false);
  });
});

function event(overrides: Partial<ClaimedEvent> = {}): ClaimedEvent {
  return {
    id: 'e1',
    topic: 'medical_record.note_added',
    payload: {},
    correlationId: null,
    attempts: 1,
    exhausted: false,
    ...overrides,
  };
}

interface Script {
  readonly queue: ClaimedEvent[];
  readonly failure?: AttemptOutcome;
  readonly locked?: boolean;
}

/** A dispatcher whose repository serves `queue` and records every transition. */
function harness(script: Script) {
  const queue = [...script.queue];
  /** Each claim's exclusion list, copied (the drain keeps appending to its own). */
  const excluded: string[][] = [];
  const events = {
    claimNext: vi.fn((exclude: readonly string[]) => {
      excluded.push([...exclude]);
      const next = queue.findIndex((candidate) => !exclude.includes(candidate.id));
      return Promise.resolve(next === -1 ? null : queue.splice(next, 1)[0]!);
    }),
    lockPending: vi.fn(() => Promise.resolve(script.locked ?? true)),
    markDelivered: vi.fn(() => Promise.resolve()),
    markDeliveredWithoutFanOut: vi.fn(() => Promise.resolve()),
    recordAttemptFailure: vi.fn(() => Promise.resolve(script.failure ?? 'retry')),
  };
  const tx = {
    labOrder: { findUnique: vi.fn(() => Promise.resolve(null)) },
    appointment: { findUnique: vi.fn(() => Promise.resolve(null)) },
    notification: { createMany: vi.fn(() => Promise.resolve({ count: 1 })) },
    notificationDelivery: { createMany: vi.fn(() => Promise.resolve({ count: 5 })) },
  };
  const prisma = {
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    db: {
      notificationPreference: { findUnique: vi.fn((): Promise<ChannelPreferences | null> => Promise.resolve(null)) },
    },
  };
  const recipients = {
    doctorUser: vi.fn(() => Promise.resolve('user-doctor')),
    patientRowId: vi.fn(() => Promise.resolve(null)),
    patientUser: vi.fn(() => Promise.resolve('user-patient')),
    appointmentRowId: vi.fn(() => Promise.resolve(null)),
    quietHoursZone: vi.fn(() => Promise.resolve('UTC')),
  };
  const cache = { invalidate: vi.fn(() => Promise.resolve()) };
  const routing = {
    targets: [{ userId: 'user-treating', patientId: 'p1', labOrderId: 'o1', appointmentId: null }],
    record: vi.fn(() => Promise.resolve()),
  };
  const criticalLabs = { route: vi.fn(() => Promise.resolve(routing)) };
  const hospitalNotice = (userId: string, hospitalId?: string) => ({
    targets: [{ userId, patientId: null, labOrderId: null, appointmentId: null, hospitalId, notice: { body: 'Own text' } }],
    record: routing.record,
  });
  const escalations = {
    summary: vi.fn(() => Promise.resolve(hospitalNotice('user-admin', 'h1'))),
    staffing: vi.fn(() => Promise.resolve(hospitalNotice('user-platform'))),
  };
  const departures = { route: vi.fn(() => Promise.resolve(hospitalNotice('user-reception', 'h1'))) };
  const service = new NotificationDispatchService(
    prisma as unknown as PrismaService,
    events as unknown as DomainEventRepository,
    recipients as unknown as NotificationRecipientRepository,
    cache as unknown as CacheService,
    {} as PermissionResolver,
    criticalLabs as unknown as CriticalLabRoutingService,
    escalations as unknown as HospitalEscalationService,
    departures as unknown as DoctorDepartureService,
  );
  const logger = (service as unknown as { logger: { error: () => void; warn: () => void } }).logger;
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

  return { service, events, tx, prisma, cache, logger, excluded, recipients, criticalLabs, escalations, departures, routing };
}

/** `doctor.license_expiring` addresses one doctor: one write per event. */
const LICENCE = { topic: 'doctor.license_expiring', payload: { doctorId: 'd1', expiresOn: '2031-01-01' } };

describe('NotificationDispatchService.drain transitions', () => {
  it('delivers an event with no rule without a fan-out', async () => {
    const { service, events } = harness({ queue: [event()] });

    const result = await service.drain();

    expect(events.markDeliveredWithoutFanOut).toHaveBeenCalledWith('e1');
    expect(result).toMatchObject({ claimed: 1, skippedNoRule: 1, failed: 0 });
  });

  it('writes the fan-out and the delivered flip in one transaction, then invalidates the badge', async () => {
    const { service, events, tx, cache } = harness({ queue: [event(LICENCE)] });

    const result = await service.drain();

    expect(events.lockPending).toHaveBeenCalledWith(tx, 'e1');
    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    expect(events.markDelivered).toHaveBeenCalledWith(tx, 'e1');
    expect(cache.invalidate).toHaveBeenCalledWith(expect.anything(), ['user-doctor']);
    expect(result).toMatchObject({ claimed: 1, notificationsCreated: 1, failed: 0 });
  });

  it('writes nothing when another drain holds or delivered the event', async () => {
    const { service, events, tx, cache } = harness({ queue: [event(LICENCE)], locked: false });

    const result = await service.drain();

    expect(tx.notification.createMany).not.toHaveBeenCalled();
    expect(events.markDelivered).not.toHaveBeenCalled();
    expect(cache.invalidate).not.toHaveBeenCalled();
    expect(result.notificationsCreated).toBe(0);
  });

  it('records a failed attempt with its attempt number and keeps going', async () => {
    const { service, events, tx } = harness({
      queue: [event({ ...LICENCE, attempts: 3 }), event({ ...LICENCE, id: 'e2' })],
    });
    tx.notification.createMany.mockRejectedValueOnce(new Error('boom'));

    const result = await service.drain();

    expect(events.recordAttemptFailure).toHaveBeenCalledWith('e1', 3, 'boom');
    expect(events.markDelivered).toHaveBeenCalledTimes(1);
    expect(events.markDelivered).toHaveBeenCalledWith(tx, 'e2');
    expect(result).toMatchObject({ claimed: 2, failed: 1, retried: 1, deadLettered: 0 });
  });

  it('counts and reports a dead letter on the last attempt, louder for a critical topic', async () => {
    const { service, tx, logger } = harness({
      queue: [event({ topic: 'lab_result.critical', payload: {}, attempts: OUTBOX_MAX_ATTEMPTS })],
      failure: 'dead-lettered',
    });
    tx.notification.createMany.mockRejectedValue(new Error('boom'));

    const result = await service.drain();

    expect(result).toMatchObject({ failed: 1, deadLettered: 1, criticalDeadLettered: 1, retried: 0 });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        critical: true,
        alert: 'notification-outbox-critical-dead-letter',
        failureReason: 'last-attempt-failed',
      }),
      expect.stringContaining('CRITICAL'),
    );
    // The names of the line, as they reach the log: none of them is masked there.
    for (const name of Object.keys(vi.mocked(logger.error).mock.calls.flat()[0] ?? {})) expect(REDACTED_KEYS).not.toContain(name);
  });

  it('fails a critical result that nobody can be told about, instead of delivering it to nobody (ADR-065)', async () => {
    const { service, events, criticalLabs } = harness({
      queue: [event({ topic: 'lab_result.critical', payload: { labOrderId: 'LAB-1' } })],
    });
    criticalLabs.route.mockRejectedValue(new Error('nobody'));

    const result = await service.drain();

    expect(criticalLabs.route).toHaveBeenCalledWith('LAB-1', false);
    expect(events.markDelivered).not.toHaveBeenCalled();
    expect(events.recordAttemptFailure).toHaveBeenCalledWith('e1', 1, 'nobody');
    expect(result).toMatchObject({ failed: 1, retried: 1, notificationsCreated: 0 });
  });

  it('files who was told of a critical result in the transaction that tells them (ADR-065)', async () => {
    const { service, events, tx, routing } = harness({
      queue: [event({ topic: 'lab_result.critical', payload: { labOrderId: 'LAB-1', reraised: true } })],
    });
    routing.record.mockRejectedValueOnce(new Error('audit_unavailable'));

    const result = await service.drain();

    expect(routing.record).toHaveBeenCalledWith(tx);
    expect(events.markDelivered).not.toHaveBeenCalled();
    expect(result).toMatchObject({ failed: 1, retried: 1 });
  });

  it('counts a row the claim dead-lettered without attempting it', async () => {
    const { service, events } = harness({ queue: [event({ ...LICENCE, exhausted: true })] });

    const result = await service.drain();

    expect(events.lockPending).not.toHaveBeenCalled();
    expect(result).toMatchObject({ claimed: 0, deadLettered: 1, criticalDeadLettered: 0 });
  });

  it('does not count a failure that another drain superseded', async () => {
    const { service, tx } = harness({ queue: [event(LICENCE)], failure: 'superseded' });
    tx.notification.createMany.mockRejectedValue(new Error('boom'));

    const result = await service.drain();

    // #270: the row is no longer pending (a lost COMMIT acknowledgement, or
    // another drain delivered it): nothing failed, so nothing is counted.
    expect(result).toMatchObject({ failed: 0, retried: 0, deadLettered: 0 });
  });

  it('attempts each event at most once per run, and stops at the limit', async () => {
    const { service, events, excluded } = harness({
      queue: [event({ id: 'a' }), event({ id: 'b' }), event({ id: 'c' })],
    });

    await service.drain(2);

    expect(events.claimNext).toHaveBeenCalledTimes(2);
    expect(excluded).toEqual([[], ['a']]);
  });

  it('stops claiming once the job is abandoned, and does not record the in-flight failure', async () => {
    const controller = new AbortController();
    const { service, events, tx } = harness({ queue: [event(LICENCE), event({ ...LICENCE, id: 'e2' })] });
    tx.notification.createMany.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new Error('Tenant context revoked'));
    });

    await expect(service.drain(100, controller.signal)).rejects.toThrow('Tenant context revoked');
    expect(events.recordAttemptFailure).not.toHaveBeenCalled();
    expect(events.claimNext).toHaveBeenCalledTimes(1);
  });
});

describe('an event about a hospital (ADR-065)', () => {
  it.each([
    ['hospital.lab_review_summary', 'summary', ['h1', '2026-12-31'], { recipientId: 'user-admin', hospitalId: 'h1' }],
    ['hospital.staffing_escalated', 'staffing', ['h1'], { recipientId: 'user-platform' }],
  ] as const)('%s asks who should know, and writes what they are told', async (topic, asked, args, written) => {
    const { service, tx, escalations, routing } = harness({
      queue: [event({ topic, payload: { hospitalId: 'h1', day: '2026-12-31' } })],
    });
    expect(await service.drain()).toMatchObject({ claimed: 1, failed: 0 });
    expect(escalations[asked]).toHaveBeenCalledExactlyOnceWith(...args);
    expect(tx.notification.createMany).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ data: expect.objectContaining({ ...written, body: 'Own text' }) as object }),
    );
    expect(JSON.stringify(tx.notification.createMany.mock.calls)).not.toMatch(/patientId|labOrderId/);
    expect(routing.record).toHaveBeenCalledOnce();
  });

  it('a departure is one event, about the employment that ended', async () => {
    const { service, tx, departures } = harness({
      queue: [event({ topic: 'hospital.doctor_departed', payload: { employmentId: 'emp1', hospitalId: 'h1' } })],
    });
    expect(await service.drain()).toMatchObject({ claimed: 1, failed: 0 });
    expect(departures.route).toHaveBeenCalledExactlyOnceWith('emp1');
    expect(tx.notification.createMany).toHaveBeenCalledOnce();
  });

  it.each([
    ['the Platform Admin first', ['user-platform', 'user-admin']],
    ['the Hospital Admin first', ['user-admin', 'user-platform']],
  ])('names it to those who administer it, on its own clock, and not to a Platform Admin: %s', async (_order, admins) => {
    vi.useFakeTimers({ now: new Date('2031-01-01T00:00:00.000Z'), toFake: ['Date'] });
    try {
      const { service, tx, prisma, recipients } = harness({
        queue: [event({ topic: 'medical_record.issue_reported', payload: { issueId: 'i1', recordId: 'MR-1' } })],
      });
      Object.assign(recipients, {
        recordHospital: () => Promise.resolve('h1'),
        administratorsFor: (hospitalId: string | null) =>
          Promise.resolve(hospitalId === 'h1' ? admins : ['user-platform']),
        // 09:00 at the hospital, 00:00 for the platform.
        quietHoursZone: (target: { hospitalId?: string }) =>
          Promise.resolve(target.hospitalId === 'h1' ? 'Asia/Tokyo' : 'UTC'),
      });
      // 22:00 to 07:00.
      prisma.db.notificationPreference.findUnique.mockResolvedValue({ ...DEFAULT_PREFERENCES, quietHoursEnabled: true });

      expect(await service.drain()).toMatchObject({ claimed: 1, failed: 0 });

      const notices = tx.notification.createMany.mock.calls as unknown as [
        { data: { id: string; recipientId: string; hospitalId?: string } },
      ][];
      const deliveries = (
        tx.notificationDelivery.createMany.mock.calls as unknown as [
          { data: { notificationId: string; channel: string; status: string; error?: string }[] },
        ][]
      ).flatMap(([{ data }]) => data);
      const told = Object.fromEntries(
        notices.map(([{ data }]) => {
          const email = deliveries.find((row) => row.notificationId === data.id && row.channel === 'EMAIL');
          return [data.recipientId, { hospital: data.hospitalId, email: email?.status, held: email?.error }];
        }),
      );
      expect(told).toEqual({
        'user-admin': { hospital: 'h1', email: 'pending', held: undefined },
        'user-platform': { hospital: undefined, email: 'pending', held: 'quiet-hours' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never goes before a critical result: each claim asks for that one first, and for the summary last', async () => {
    const { service, events } = harness({ queue: [] });
    await service.drain();
    expect(events.claimNext).toHaveBeenCalledWith([], expect.any(Number), {
      first: 'lab_result.critical',
      last: 'hospital.lab_review_summary',
    });
  });
});

describe('an event that names its party reaches that party alone (#416)', () => {
  const CANCELLED = 'appointment.cancelled_administratively';
  const REASSIGNED = 'appointment.reassigned';

  async function notified(topic: string, payload: Record<string, unknown>) {
    const { service, tx, recipients } = harness({ queue: [event({ topic, payload: { patientId: 'PT-1', ...payload } })] });
    await service.drain();
    const writes = tx.notification.createMany.mock.calls as unknown as [{ data: { recipientId: string } }][];
    return { users: writes.map(([{ data }]) => data.recipientId), recipients };
  }

  it('sends each half of a cancellation to one person', async () => {
    expect((await notified(CANCELLED, { doctorId: 'd1', recipient: 'patient' })).users).toEqual(['user-patient']);
    expect((await notified(CANCELLED, { doctorId: 'd1', recipient: 'doctor' })).users).toEqual(['user-doctor']);
  });

  it('sends the doctor’s half of a reassignment to the doctor receiving it', async () => {
    const doctors = { fromDoctorId: 'd1', toDoctorId: 'd2' };
    expect((await notified(REASSIGNED, { ...doctors, recipient: 'patient' })).users).toEqual(['user-patient']);

    const { users, recipients } = await notified(REASSIGNED, { ...doctors, recipient: 'receiving-doctor' });
    expect(users).toEqual(['user-doctor']);
    expect(recipients.doctorUser).toHaveBeenCalledWith('d2');
  });

  it('keeps every audience when no party, or an unknown one, is named', async () => {
    for (const party of [{}, { recipient: 'constructor' }, { recipient: 'someone' }]) {
      expect((await notified(CANCELLED, { doctorId: 'd1', ...party })).users).toEqual(['user-patient', 'user-doctor']);
    }
  });
});
