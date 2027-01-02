/**
 * The daily summary of a hospital and the notice to the platform (ADR-065), on
 * stand-ins. Who works where, and what a hospital cannot see of another, is
 * proved against the database in `test/critical-lab-alerts.e2e-spec.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import type { TransactionalAuditWriter } from '../../../shared/audit';
import type { PrismaService } from '../../../shared/database';
import type { OutboxPort } from '../../../shared/outbox';
import type { CriticalLabRecipientRepository } from '../repositories/critical-lab-recipient.repository';
import type { DomainEventRepository } from '../repositories/domain-event.repository';
import type { NotificationRecipientRepository } from '../repositories/notification-recipient.repository';
import type { CriticalLabRoutingService } from './critical-lab-routing.service';
import type { PublishedEvent } from './daily-tries';
import { HospitalEscalationService } from './hospital-escalation.service';

const TX = { tx: true };
const WAITING: PublishedEvent = { told: false, toldNobody: false };
const TOLD: PublishedEvent = { told: true, toldNobody: false };
const TOLD_NOBODY: PublishedEvent = { told: false, toldNobody: true };
const at = (iso: string) => new Date(`${iso}:00.000Z`);
const NOW = at('2026-12-31T09:00');

interface Open {
  readonly id: string;
  readonly reviewed?: boolean;
  readonly reviewable?: boolean;
  readonly patientRemoved?: boolean;
  readonly doctor?: boolean;
}

function harness(
  given: {
    waiting?: readonly { hospitalId: string; timeZone: string; since: Date }[];
    administrators?: Readonly<Record<string, readonly string[]>>;
    open?: readonly Open[];
    platform?: readonly string[];
    pageSize?: number;
    inService?: boolean;
    timeZone?: string;
  } = {},
) {
  const open = given.open ?? [];
  const administrators = new Map(Object.entries(given.administrators ?? { h1: ['admin'] }));
  const results = {
    hospitalsWaiting: vi.fn(() => Promise.resolve(given.waiting ?? [])),
    hospitalAdministrators: vi.fn(() => Promise.resolve(administrators)),
    hospital: vi.fn((id: string) =>
      Promise.resolve(
        id === 'gone'
          ? null
          : {
              id, publicId: `hsp_${id}`, name: 'General Hospital',
              timeZone: given.timeZone ?? 'UTC', inService: given.inService ?? true,
            },
      ),
    ),
    unreviewed: vi.fn((after: string | undefined) => {
      const from = after === undefined ? 0 : open.findIndex(({ id }) => id === after) + 1;
      const page = open.slice(from, from + (given.pageSize ?? 500));
      const last = page.at(-1)?.id;
      return Promise.resolve({
        orders: page.map(({ id, reviewed = false, reviewable = true, patientRemoved = false }) => ({
          id, reviewed, reviewable, patientRemoved,
        })),
        next: from + page.length < open.length ? last : undefined,
      });
    }),
  };
  const labs = {
    recipientsOfAll: vi.fn((orders: readonly { id: string }[]) =>
      Promise.resolve(
        new Map(
          orders.map(({ id }) => [id, { available: open.find((order) => order.id === id)?.doctor === true ? ['d'] : [] }]),
        ),
      ),
    ),
  };
  /** The events there are, by key, and what became of each. */
  const published = new Map<string, PublishedEvent>();
  const outbox = {
    publishWithin: vi.fn((_tx: unknown, { dedupeKey }: { dedupeKey: string }) => {
      published.set(dedupeKey, WAITING);
      return Promise.resolve();
    }),
  };
  const audit = { recordWithin: vi.fn(() => Promise.resolve()) };
  const service = new HospitalEscalationService(
    { $transaction: (work: (tx: unknown) => unknown) => work(TX) } as unknown as PrismaService,
    results as unknown as CriticalLabRecipientRepository,
    { administratorsFor: vi.fn(() => Promise.resolve(given.platform ?? ['platform'])) } as unknown as NotificationRecipientRepository,
    labs as unknown as CriticalLabRoutingService,
    { published: (keys: readonly string[]) => Promise.resolve(new Map([...published].filter(([key]) => keys.includes(key)))) } as unknown as DomainEventRepository,
    audit as unknown as TransactionalAuditWriter,
    outbox as unknown as OutboxPort,
  );

  return { service, outbox, audit, results, published };
}

describe('when a summary is due', () => {
  const waiting = (timeZone = 'UTC', since = at('2026-12-30T20:00')) => ({ waiting: [{ hospitalId: 'h1', timeZone, since }] });
  const published = async (given: Parameters<typeof harness>[0], now: string) =>
    (await harness(given).service.publishSummaries(at(now))).published;

  it('comes from 08:00 on the hospital’s clock, and not before', async () => {
    expect(await published(waiting(), '2026-12-31T07:59')).toBe(0);
    expect(await published(waiting(), '2026-12-31T08:00')).toBe(1);
    expect(await published(waiting('Asia/Tokyo'), '2026-12-30T22:59')).toBe(0);
    expect(await published(waiting('Asia/Tokyo'), '2026-12-30T23:00')).toBe(1);
    expect(await published(waiting('no such zone'), '2026-12-31T08:00'), 'read as UTC').toBe(1);
  });

  it('comes once per hospital and day, however often the job runs', async () => {
    const { service, outbox } = harness({
      waiting: ['h1', 'h2'].map((hospitalId) => ({ hospitalId, timeZone: 'UTC', since: at('2026-12-30T20:00') })),
      administrators: { h1: ['admin'], h2: ['other'] },
    });
    const run = async (now: string) => (await service.publishSummaries(at(now))).published;
    expect([await run('2026-12-31T08:00'), await run('2026-12-31T08:15'), await run('2026-12-31T23:59')]).toEqual([2, 0, 0]);
    expect([await run('2027-01-01T07:59'), await run('2027-01-01T08:00')]).toEqual([0, 2]);
    expect(outbox.publishWithin.mock.calls[0]).toEqual([
      TX,
      {
        topic: 'hospital.lab_review_summary',
        payload: { hospitalId: 'h1', day: '2026-12-31' },
        dedupeKey: 'hospital.lab_review_summary:h1:2026-12-31',
      },
    ]);
  });

  it('leaves a value that was entered after 08:00 to the next day: its own alert went out at once', async () => {
    const given = waiting('UTC', at('2026-12-31T08:30'));
    expect(await published(given, '2026-12-31T09:00')).toBe(0);
    expect(await published(given, '2027-01-01T08:00')).toBe(1);
  });

  it('waits for an administrator where there is none, and sends it on the same day when one comes', async () => {
    const administrators: Record<string, readonly string[]> = {};
    const given = { ...waiting(), administrators };
    expect(await published(given, '2026-12-31T08:00')).toBe(0);
    administrators['h1'] = ['new'];
    expect(await published(given, '2026-12-31T15:00')).toBe(1);
  });

  it('comes again the same day only after one that told nobody, and three times at most', async () => {
    const { service, published: events } = harness(waiting());
    const run = async (now: string) => (await service.publishSummaries(at(now))).published;
    const key = 'hospital.lab_review_summary:h1:2026-12-31';
    expect(await run('2026-12-31T08:00')).toBe(1);
    expect(await run('2026-12-31T08:15'), 'the first is still waiting, or was sent').toBe(0);
    events.set(key, TOLD_NOBODY);
    expect([await run('2026-12-31T08:30'), await run('2026-12-31T08:45')]).toEqual([1, 0]);
    events.set(`${key}:2`, TOLD_NOBODY);
    expect([await run('2026-12-31T09:00'), await run('2026-12-31T09:15')]).toEqual([1, 0]);
    events.set(`${key}:3`, TOLD_NOBODY);
    expect(await run('2026-12-31T09:30')).toBe(0);
    expect([...events.keys()]).toEqual([key, `${key}:2`, `${key}:3`]);
    expect(await run('2027-01-01T08:00'), 'the next day').toBe(1);
  });

  it('stops when its run is cancelled', async () => {
    const { service } = harness(waiting());
    expect(await service.publishSummaries(at('2026-12-31T08:00'), AbortSignal.abort())).toEqual({ published: 0 });
  });
});

describe('the summary', () => {
  const body = async (open: readonly Open[], pageSize?: number) =>
    (await harness({ open, ...(pageSize === undefined ? {} : { pageSize }) }).service.summary('h1', '2026-12-31', NOW)).targets[0]?.notice?.body;

  it('has the numbers of everything that is open, and names nobody', async () => {
    expect(await body([{ id: 'a', doctor: true }])).toBe('1 critical lab result at your hospital waits for a doctor’s review.');
    expect(await body([{ id: 'a', doctor: true }, { id: 'b' }, { id: 'c' }, { id: 'd', doctor: true, reviewable: false }])).toBe(
      '4 critical lab results at your hospital wait for a doctor’s review. 2 have no available treating doctor. Assign one now. ' +
        '1 cannot be marked as reviewed: the patient was removed, or the value came after a review.',
    );
  });

  it('asks for no doctor where the patient was removed: nobody can be assigned', async () => {
    expect(await body([{ id: 'a', reviewable: false, patientRemoved: true }])).toBe(
      '1 critical lab result at your hospital waits for a doctor’s review. ' +
        '1 cannot be marked as reviewed: the patient was removed, or the value came after a review.',
    );
    expect(await body([{ id: 'a', reviewable: false }])).toContain('1 has no available treating doctor. Assign one now.');
  });

  it('counts every page, and not a value that was corrected', async () => {
    const many = Array.from({ length: 7 }, (_, n) => ({ id: `o${String(n)}`, reviewed: n === 3 }));
    expect(await body(many, 3)).toMatch(/^6 critical lab results .* 6 have no available/);
  });

  it('goes to the administrators in office, as a notice of the hospital, and is filed with them', async () => {
    const { service, audit } = harness({ open: [{ id: 'a' }], administrators: { h1: ['first', 'second'] } });
    const routing = await service.summary('h1', '2026-12-31', NOW);
    expect(routing.targets).toEqual(
      ['first', 'second'].map((userId) => ({
        userId,
        patientId: null,
        labOrderId: null,
        appointmentId: null,
        hospitalId: 'h1',
        notice: { body: expect.any(String) as string },
      })),
    );
    await routing.record(TX as never);
    expect(audit.recordWithin).toHaveBeenCalledExactlyOnceWith(TX, {
      action: 'lab_result.critical_summary_sent',
      actor: { userId: null, role: null },
      entityType: 'hospital',
      entityId: 'hsp_h1',
      hospitalId: 'h1',
      metadata: { day: '2026-12-31', waiting: 1, withoutDoctor: 1, blocked: 0, recipients: 'first,second' },
    });
  });

  it('is not sent twice for one day, also when a failed one is requeued after another try arrived', async () => {
    const key = 'hospital.lab_review_summary:h1:2026-12-31';
    const sent = async (events: readonly (readonly [string, PublishedEvent])[]) => {
      const { service, published } = harness({ open: [{ id: 'a' }] });
      for (const [of, event] of events) published.set(of, event);
      return (await service.summary('h1', '2026-12-31', NOW)).targets.length;
    };
    expect(await sent([[key, WAITING]]), 'its own event').toBe(1);
    expect(await sent([[key, TOLD_NOBODY], [`${key}:2`, WAITING]])).toBe(1);
    expect(await sent([[key, WAITING], [`${key}:2`, TOLD]])).toBe(0);
    expect(await sent([[key, WAITING], ['hospital.lab_review_summary:h1:2026-12-30', TOLD]]), 'another day').toBe(1);
  });

  it('is not sent after its day, on the clock of the hospital: the next one has the same results', async () => {
    const sent = async (timeZone: string, now: string) =>
      (await harness({ open: [{ id: 'a' }], timeZone }).service.summary('h1', '2026-12-31', at(now))).targets.length;
    expect([await sent('UTC', '2026-12-31T23:59'), await sent('UTC', '2027-01-01T00:00')]).toEqual([1, 0]);
    expect([await sent('Asia/Tokyo', '2026-12-31T14:59'), await sent('Asia/Tokyo', '2026-12-31T15:00')]).toEqual([1, 0]);
  });

  it('is not sent, and not filed, once nothing waits or nobody administers the hospital', async () => {
    for (const given of [{}, { open: [{ id: 'a', reviewed: true }] }, { open: [{ id: 'a' }], administrators: {} }]) {
      const { service, audit } = harness(given);
      const routing = await service.summary('h1', '2026-12-31', NOW);
      await routing.record(TX as never);
      expect(routing.targets).toEqual([]);
      expect(audit.recordWithin).not.toHaveBeenCalled();
    }
  });
});

describe('the notice to the platform', () => {
  it('names the hospital and the problem, and nothing it could be followed to', async () => {
    const { service, audit } = harness({ platform: ['one', 'two'], administrators: {} });
    const routing = await service.staffing('h1');
    expect(routing.targets).toEqual(
      ['one', 'two'].map((userId) => ({
        userId,
        patientId: null,
        labOrderId: null,
        appointmentId: null,
        notice: {
          body: 'General Hospital · No treating doctor is available and there is no Hospital Admin. Appoint a Hospital Admin now.',
        },
      })),
    );
    await routing.record(TX as never);
    expect(audit.recordWithin).toHaveBeenCalledExactlyOnceWith(TX, {
      action: 'hospital.staffing_escalated',
      actor: { userId: null, role: null },
      entityType: 'hospital',
      entityId: 'hsp_h1',
      hospitalId: 'h1',
      metadata: { problem: 'no_available_doctor_and_no_hospital_admin', recipients: 'one,two' },
    });
  });

  it('is not sent, and not filed, when it is no longer true', async () => {
    for (const given of [{ administrators: { h1: ['new'] } }, { administrators: {}, inService: false }]) {
      const { service, audit } = harness(given);
      const routing = await service.staffing('h1');
      await routing.record(TX as never);
      expect(routing.targets).toEqual([]);
      expect(audit.recordWithin).not.toHaveBeenCalled();
    }
  });

  it('fails, so that it is tried again, when nobody can be told or the event names no hospital', async () => {
    await expect(harness({ platform: [], administrators: {} }).service.staffing('h1')).rejects.toThrow(/No Platform Admin/);
    await expect(harness().service.staffing(null)).rejects.toThrow(/names no hospital/);
    await expect(harness().service.staffing('gone')).rejects.toThrow(/names no hospital/);
    await expect(harness().service.summary(null, null)).rejects.toThrow(/names no hospital/);
  });
});
