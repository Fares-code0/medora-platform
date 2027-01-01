/**
 * Who a critical laboratory result is routed to (ADR-065), on stand-ins. The
 * rules that need rows (live care, hospitals, accounts) are proved against the
 * database in `test/critical-lab-alerts.e2e-spec.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import { NotificationPriority } from '../../../generated/prisma/enums';
import type { TransactionalAuditWriter } from '../../../shared/audit';
import type { PermissionResolver } from '../../../shared/authz';
import type { PrismaService } from '../../../shared/database';
import type { OutboxPort } from '../../../shared/outbox';
import {
  type CriticalLabNotice,
  type CriticalLabOrder,
  type CriticalLabRecipientRepository,
  ESCALATION_TITLE,
  type TreatingDoctor,
} from '../repositories/critical-lab-recipient.repository';
import type { DomainEventRepository } from '../repositories/domain-event.repository';
import { CriticalLabRoutingService } from './critical-lab-routing.service';
import { NOTIFICATION_RULES } from './notification-rules';

const NOW = new Date('2026-12-31T10:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const ORDER: CriticalLabOrder = {
  id: 'o1',
  publicId: 'LAB-1',
  patientId: 'p1',
  patientPublicId: 'PT-1',
  hospitalId: 'h1',
  orderedBy: 'doctor-row',
  ordererUserId: 'orderer',
  criticalSince: ago(3),
  reviewed: false,
  reviewable: true,
  notices: [],
};
const alerted = (userId: string, hours: number): CriticalLabNotice => ({ userId, at: ago(hours), escalation: false });
const asked = (userId: string, hours: number): CriticalLabNotice => ({ userId, at: ago(hours), escalation: true });
const doctor = (userId: string, available = true): TreatingDoctor => ({ userId, authzVersion: 1, available });
const TX = { tx: true };

function harness(
  given: {
    order?: Partial<CriticalLabOrder> | null;
    doctors?: readonly TreatingDoctor[];
    administrators?: readonly string[];
    withoutReview?: readonly string[];
    pending?: readonly string[];
    failed?: readonly string[];
    published?: readonly string[];
    unreviewed?: readonly CriticalLabOrder[];
    /** Deleted between the read of the ids and the read of the rows. */
    gone?: string;
  } = {},
) {
  const order = given.order === null ? null : { ...ORDER, ...given.order };
  const recipients = {
    order: vi.fn(() => Promise.resolve(order)),
    awaitingAlert: vi.fn(() =>
      Promise.resolve({
        pending: new Set(given.pending ?? []),
        failed: new Set(given.failed ?? [order, ...(given.unreviewed ?? [])].flatMap((row) => (row === null ? [] : [row.publicId]))),
      }),
    ),
    unreviewed: vi.fn((after: string | undefined, take: number) => {
      const rows = given.unreviewed ?? (order === null ? [] : [order]);
      const from = after === undefined ? 0 : rows.findIndex(({ id }) => id === after) + 1;
      const page = rows.slice(from, from + take);
      return Promise.resolve({
        orders: page.filter(({ id }) => id !== given.gone),
        next: page.length < take ? undefined : page.at(-1)?.id,
      });
    }),
    treatingDoctors: vi.fn((orders: readonly CriticalLabOrder[]) =>
      Promise.resolve(new Map(orders.map(({ id }) => [id, given.doctors ?? []]))),
    ),
    hospitalAdministrators: vi.fn(() => Promise.resolve(new Map([['h1', given.administrators ?? []]]))),
  };
  const published = new Set(given.published ?? []);
  const events = {
    published: vi.fn((keys: readonly string[]) => Promise.resolve(new Set(keys.filter((key) => published.has(key))))),
  };
  const permissions = {
    can: vi.fn(({ userId }: { userId: string }, capability: string) =>
      Promise.resolve(capability === 'labs.review' && !(given.withoutReview ?? []).includes(userId)),
    ),
  };
  const audit = { recordWithin: vi.fn(() => Promise.resolve()) };
  const outbox = {
    publishWithin: vi.fn((_tx: unknown, event: { dedupeKey?: string }) => {
      published.add(event.dedupeKey ?? '');
      return Promise.resolve();
    }),
  };
  const service = new CriticalLabRoutingService(
    { $transaction: (work: (tx: unknown) => unknown) => work(TX) } as unknown as PrismaService,
    recipients as unknown as CriticalLabRecipientRepository,
    events as unknown as DomainEventRepository,
    permissions as unknown as PermissionResolver,
    audit as unknown as TransactionalAuditWriter,
    outbox as unknown as OutboxPort,
  );
  const told = async (reraised = false) => (await service.route('LAB-1', reraised, NOW)).targets.map(({ userId }) => userId);

  return { service, recipients, audit, outbox, told };
}

describe('the rule of the topic', () => {
  it('is addressed to the treating doctors and stays critical', () => {
    expect(NOTIFICATION_RULES['lab_result.critical']).toMatchObject({
      audiences: ['treating-doctors'],
      priority: NotificationPriority.CRITICAL,
    });
  });
});

describe('route', () => {
  it('tells every treating doctor, and not the orderer who is none of them', async () => {
    const { told } = harness({ doctors: [doctor('a'), doctor('b')], administrators: ['admin'] });
    expect(await told()).toEqual(['a', 'b']);
  });

  it('leaves out a doctor who may not review laboratory results, and does not count them as available', async () => {
    const some = harness({ doctors: [doctor('a'), doctor('b')], withoutReview: ['a'], administrators: ['admin'] });
    expect(await some.told()).toEqual(['b']);
    const none = harness({ doctors: [doctor('a')], withoutReview: ['a'], administrators: ['admin'] });
    expect(await none.told()).toEqual(['admin']);
  });

  it('tells the administrators too while every doctor is away, in words without a result', async () => {
    const { service } = harness({ doctors: [doctor('a', false)], administrators: ['admin'] });
    const { targets } = await service.route('LAB-1', false);
    expect(targets.map(({ userId, notice }) => [userId, notice?.title])).toEqual([
      ['a', undefined],
      ['admin', ESCALATION_TITLE],
    ]);
  });

  it('fails when nobody can be told, also for an order of no hospital', async () => {
    await expect(harness().service.route('LAB-1', false)).rejects.toThrow(/can be alerted/);
    const legacy = harness({ order: { hospitalId: null }, administrators: ['admin'] });
    await expect(legacy.service.route('LAB-1', false)).rejects.toThrow(/can be alerted/);
  });

  it('fails for an event that names no order, and tells nobody of one that is gone', async () => {
    await expect(harness().service.route(null, false)).rejects.toThrow(/names no order/);
    const gone = harness({ order: null });
    const routing = await gone.service.route('LAB-1', false);
    await routing.record({} as never);
    expect(routing.targets).toEqual([]);
    expect(gone.audit.recordWithin).not.toHaveBeenCalled();
  });

  it('tells only the others when it is raised again, and everybody when it is a new event', async () => {
    const given = { order: { notices: [alerted('a', 1)] }, doctors: [doctor('a'), doctor('b')] };
    expect(await harness(given).told(true)).toEqual(['b']);
    expect(await harness(given).told(false)).toEqual(['a', 'b']);
  });

  it('tells nobody again once the result was reviewed', async () => {
    const reviewed = { order: { reviewed: true }, doctors: [doctor('a')] };
    expect(await harness(reviewed).told(true)).toEqual([]);
    expect(await harness({ order: { reviewed: true } }).told(true)).toEqual([]);
  });

  it('tells a doctor who is away, and fails afterwards, while nobody is available', async () => {
    const away = { doctors: [doctor('a', false)] };
    expect(await harness(away).told()).toEqual(['a']);
    await expect(harness({ ...away, order: { notices: [alerted('a', 1)] } }).told(true)).rejects.toThrow(/can be alerted/);
  });

  it('records the ordering doctor and who was told, in the transaction it is given', async () => {
    const { service, audit } = harness({ doctors: [doctor('a'), doctor('b')] });
    await (await service.route('LAB-1', false)).record(TX as never);
    expect(audit.recordWithin).toHaveBeenCalledExactlyOnceWith(TX, {
      action: 'lab_result.critical_alert_sent',
      actor: { userId: null, role: null },
      entityType: 'lab_order',
      entityId: 'LAB-1',
      hospitalId: 'h1',
      metadata: {
        orderingDoctorId: 'doctor-row',
        orderingDoctorUserId: 'orderer',
        orderingDoctorTold: false,
        recipients: 'a,b',
        doctorAvailable: true,
        escalated: false,
        reraised: false,
      },
    });
  });
});

describe('reraise', () => {
  const many = (count: number): CriticalLabOrder[] =>
    Array.from({ length: count }, (_, i) => ({ ...ORDER, id: `o${String(i)}`, publicId: `LAB-${String(i)}` }));

  const reraised = async (given: Parameters<typeof harness>[0], now = NOW) =>
    (await harness(given).service.reraise(now)).reraised;

  it('does nothing while everybody who should know was told, or an event is waiting', async () => {
    expect(await reraised({ order: { notices: [alerted('a', 1)] }, doctors: [doctor('a')] })).toBe(0);
    expect(await reraised({ doctors: [doctor('a')], pending: ['LAB-1'] })).toBe(0);
  });

  it('does not start an alert for an order that never raised one', async () => {
    expect(await reraised({ doctors: [doctor('a')], failed: [] })).toBe(0);
    expect(await reraised({ doctors: [doctor('a')], failed: ['LAB-1'] })).toBe(1);
  });

  it('does not take a notice from before the newest critical value for one about it', async () => {
    expect(await reraised({ order: { notices: [alerted('a', 4)] }, doctors: [doctor('a')] })).toBe(1);
  });

  it('asks an administrator again when the doctor who came after them is gone too', async () => {
    const administrators = ['admin'];
    expect(await reraised({ order: { notices: [alerted('a', 2), asked('admin', 1)] }, administrators })).toBe(0);
    expect(await reraised({ order: { notices: [asked('admin', 2), alerted('b', 1)] }, administrators })).toBe(1);
  });

  it('tells a doctor who is back from vacation once more, and then the administrator when they go again', async () => {
    const administrators = ['admin'];
    const away = [alerted('a', 2), asked('admin', 2)];
    expect(await reraised({ order: { notices: away }, doctors: [doctor('a', false)], administrators })).toBe(0);
    expect(await harness({ order: { notices: away }, doctors: [doctor('a')], administrators }).told(true)).toEqual(['a']);
    const back = [...away, alerted('a', 1)];
    expect(await reraised({ order: { notices: back }, doctors: [doctor('a')], administrators })).toBe(0);
    expect(await harness({ order: { notices: back }, doctors: [doctor('a', false)], administrators }).told(true)).toEqual(['admin']);
  });

  it('asks a new administrator, and not the one who was asked already', async () => {
    const given = { order: { notices: [asked('admin', 1)] }, administrators: ['admin', 'new'] };
    expect(await harness(given).told(true)).toEqual(['new']);
  });

  it('reminds an administrator once a day, as long as the result can be reviewed', async () => {
    const order = { criticalSince: ago(60), notices: [asked('admin', 25)] };
    const administrators = ['admin'];
    expect(await reraised({ order, administrators })).toBe(1);
    expect(await reraised({ order: { ...order, notices: [asked('admin', 23)] }, administrators })).toBe(0);
    expect(await reraised({ order: { ...order, reviewable: false }, administrators })).toBe(0);
    // Somebody is there: a doctor is told once, and the administrator not at all.
    expect(await reraised({ order: { ...order, notices: [alerted('a', 50)] }, doctors: [doctor('a')], administrators })).toBe(0);
  });

  it('publishes once for one situation, and again the next hour if that failed', async () => {
    const { service, outbox } = harness({ doctors: [doctor('a')] });
    expect((await service.reraise(NOW)).reraised).toBe(1);
    expect((await service.reraise(new Date('2026-12-31T10:55:00.000Z'))).reraised).toBe(0);
    expect((await service.reraise(new Date('2026-12-31T11:00:00.000Z'))).reraised).toBe(1);
    expect(outbox.publishWithin).toHaveBeenCalledWith(TX, {
      topic: 'lab_result.critical',
      payload: { labOrderId: 'LAB-1', patientId: 'PT-1', reraised: true },
      dedupeKey: expect.stringMatching(/^lab_result\.critical:LAB-1:reraised:[0-9a-f]{16}:2026-12-31T10$/) as string,
    });
  });

  it('raises the alarm once a day while there is nobody, also when a doctor who is away was told', async () => {
    for (const given of [{}, { order: { notices: [alerted('a', 1)] }, doctors: [doctor('a', false)] }]) {
      const { service } = harness(given);
      expect((await service.reraise(NOW)).reraised).toBe(1);
      expect((await service.reraise(new Date('2026-12-31T23:59:00.000Z'))).reraised).toBe(0);
      expect((await service.reraise(new Date('2027-01-01T00:04:00.000Z'))).reraised).toBe(1);
    }
  });

  it('tells people before it repeats alarms', async () => {
    const { service, outbox, recipients } = harness({ unreviewed: many(150) });
    recipients.treatingDoctors.mockImplementation((orders) =>
      Promise.resolve(new Map(orders.map(({ id }) => [id, id === 'o149' ? [doctor('a')] : []]))),
    );
    expect(await service.reraise(NOW)).toEqual({ unreviewed: 150, reraised: 100 });
    expect(outbox.publishWithin.mock.calls[0]?.[1]).toMatchObject({ payload: { labOrderId: 'LAB-149' } });
  });

  it('tells people who never heard of it before it reminds anybody', async () => {
    const reminded = many(150).map((order, n) =>
      n === 149 ? { ...order, notices: [] } : { ...order, criticalSince: ago(60), notices: [asked('admin', 25)] },
    );
    const { service, outbox } = harness({ unreviewed: reminded, administrators: ['admin'] });
    expect((await service.reraise(NOW)).reraised).toBe(100);
    expect(outbox.publishWithin.mock.calls[0]?.[1]).toMatchObject({ payload: { labOrderId: 'LAB-149' } });
  });

  it('reminds before it repeats alarms', async () => {
    const mixed = many(101).map((order, n) => ({
      ...order,
      criticalSince: ago(60),
      hospitalId: n === 100 ? 'h1' : 'nobody-there',
      notices: [n === 100 ? asked('admin', 25) : alerted('left', 50)],
    }));
    const { service, outbox } = harness({ unreviewed: mixed, administrators: ['admin'] });
    expect((await service.reraise(NOW)).reraised).toBe(100);
    expect(outbox.publishWithin.mock.calls[0]?.[1]).toMatchObject({ payload: { labOrderId: 'LAB-100' } });
  });

  it('keeps what it published before it was cancelled', async () => {
    const given = many(601).map((order, n) => (n === 0 ? order : { ...order, notices: [alerted('a', 0)] }));
    const { service, recipients } = harness({ unreviewed: given, doctors: [doctor('a')] });
    const run = new AbortController();
    const page = recipients.unreviewed.getMockImplementation()!;
    recipients.unreviewed.mockImplementation((after, take) => {
      if (after !== undefined) run.abort();
      return page(after, take);
    });
    expect((await service.reraise(NOW, run.signal)).reraised).toBe(1);
  });

  it('reads every page, and publishes a bounded number per run until all are done', async () => {
    const { service } = harness({ unreviewed: many(601), doctors: [doctor('a')] });
    const runs: number[] = [];
    for (let run = 0; run < 8; run += 1) runs.push((await service.reraise(NOW)).reraised);
    expect(runs).toEqual([100, 100, 100, 100, 100, 100, 1, 0]);
  });

  it('reads on when an order of a full page was deleted meanwhile', async () => {
    const told = [alerted('a', 0)];
    const unreviewed = many(601).map((order, n) => (n < 600 ? { ...order, notices: told } : order));
    const { service } = harness({ unreviewed, doctors: [doctor('a')], gone: 'o10' });
    expect(await service.reraise(NOW)).toEqual({ unreviewed: 600, reraised: 1 });
  });

  it('stops when its run is cancelled', async () => {
    const { service, recipients } = harness({ doctors: [doctor('a')] });
    expect(await service.reraise(NOW, AbortSignal.abort())).toEqual({ unreviewed: 0, reraised: 0 });
    expect(recipients.unreviewed).not.toHaveBeenCalled();
  });
});
