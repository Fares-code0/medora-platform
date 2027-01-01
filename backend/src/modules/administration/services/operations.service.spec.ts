/**
 * `assign-room` takes only a room of the operator's own hospital (D-02, #56):
 * the entry is confined first (404), then the room (422), and nothing is
 * written for a room outside the hospital.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { Prisma } from '../../../generated/prisma/client';
import type { MandatoryAuditWriter } from '../../../shared/audit';
import type { AdminScopeService, HospitalOperationalAccess, TenantContextResolver } from '../../../shared/authz';
import type { OperationsRepository } from '../repositories/operations.repository';
import { OperationsService } from './operations.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const ENTRY = '33333333-3333-4333-8333-333333333333';
const ROOM = '44444444-4444-4444-8444-444444444444';
const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;
const audit = {} as unknown as MandatoryAuditWriter;

function setupShifts(readFilter: ReturnType<typeof vi.fn>) {
  const repo = {
    shifts: vi.fn().mockResolvedValue([{ id: 'sh-1', staffId: 'st-1', kind: 'MORNING', days: [true] }]),
  };
  const service = new OperationsService(
    repo as unknown as OperationsRepository,
    {} as unknown as TenantContextResolver,
    { readFilter } as unknown as HospitalOperationalAccess,
    {} as unknown as AdminScopeService,
    audit,
  );
  return { service, repo };
}

function setup(entryExists: boolean, roomInHospital: boolean) {
  const repo = {
    queueEntry: vi.fn().mockResolvedValue(entryExists ? { id: ENTRY } : null),
    roomInHospital: vi.fn().mockResolvedValue(roomInHospital),
    assignRoom: vi.fn().mockResolvedValue(null),
  };
  const tenants = {
    resolve: vi.fn().mockResolvedValue({ scope: 'hospital', hospitalId: HOSPITAL_A }),
  };
  const service = new OperationsService(
    repo as unknown as OperationsRepository,
    tenants as unknown as TenantContextResolver,
    {} as unknown as HospitalOperationalAccess,
    {} as unknown as AdminScopeService,
    audit,
  );
  return { service, repo };
}

async function failureOf(promise: Promise<unknown>): Promise<AppException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppException) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('OperationsService.assignRoom', () => {
  it('refuses a room outside the operator’s hospital with 422 roomId, writing nothing', async () => {
    const { service, repo } = setup(true, false);
    const error = await failureOf(service.assignRoom(actor, ENTRY, ROOM));
    expect(error.getStatus()).toBe(422);
    expect(repo.roomInHospital).toHaveBeenCalledWith(ROOM, HOSPITAL_A);
    expect(repo.assignRoom).not.toHaveBeenCalled();
  });

  it('answers another hospital’s entry 404 before looking at the room', async () => {
    const { service, repo } = setup(false, true);
    expect((await failureOf(service.assignRoom(actor, ENTRY, ROOM))).getStatus()).toBe(404);
    expect(repo.roomInHospital).not.toHaveBeenCalled();
    expect(repo.assignRoom).not.toHaveBeenCalled();
  });

  it('assigns a room of the operator’s own hospital, confined to that hospital', async () => {
    const { service, repo } = setup(true, true);
    // The repository's re-read answers null here, so the call ends 404; what
    // matters is the scoped write.
    await failureOf(service.assignRoom(actor, ENTRY, ROOM));
    expect(repo.assignRoom).toHaveBeenCalledWith(ENTRY, ROOM, HOSPITAL_A, expect.any(Function));
  });
});

describe('OperationsService.shifts audit (OD-07, #283)', () => {
  it('records one all-hospitals read of staff_shift_assignment before reading the rota', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: null });
    const { service, repo } = setupShifts(readFilter);

    const rows = await service.shifts(actor);

    expect(readFilter).toHaveBeenCalledTimes(1);
    expect(readFilter).toHaveBeenCalledWith(actor, undefined, 'staff_shift_assignment');
    expect(readFilter.mock.invocationCallOrder[0]).toBeLessThan(repo.shifts.mock.invocationCallOrder[0]!);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'sh-1', staffId: 'st-1', days: [true] });
  });

  it('reads nothing when the caller is refused', async () => {
    const { service, repo } = setupShifts(vi.fn().mockRejectedValue(AppException.forbidden()));
    await expect(service.shifts(actor)).rejects.toBeInstanceOf(AppException);
    expect(repo.shifts).not.toHaveBeenCalled();
  });
});

describe('OperationsService.recentAuditEvents', () => {
  const ROW = {
    id: 'ev-1',
    occurredAt: new Date(0),
    actorId: 'u-2',
    actorRole: 'doctor',
    category: 'USER_ACTION',
    eventType: 'patient.view',
    severity: 'INFO',
    summary: 'Patient viewed',
    target: 'patient:PT-9',
  };

  function setupFeed(record: ReturnType<typeof vi.fn>) {
    return new OperationsService(
      { recentAuditEvents: vi.fn().mockResolvedValue([ROW]) } as unknown as OperationsRepository,
      {} as unknown as TenantContextResolver,
      {} as unknown as HospitalOperationalAccess,
      {} as unknown as AdminScopeService,
      { record } as unknown as MandatoryAuditWriter,
    );
  }

  it('records the read with its size and nothing of its rows', async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    expect(await setupFeed(record).recentAuditEvents(actor, 5)).toHaveLength(1);
    expect(record.mock.calls).toEqual([
      [
        {
          action: 'audit_ledger.read',
          actor: { userId: 'u-1', role: 'admin', sessionId: 's-1' },
          entityType: 'audit_ledger',
          entityId: 'recent',
          hospitalId: null,
          metadata: { limit: 5, count: 1 },
        },
      ],
    ]);
  });

  it('hands out nothing when the read cannot be recorded', async () => {
    const refused = new AppException(503, { message: 'not recorded', code: 'audit_unavailable' });
    await expect(setupFeed(vi.fn().mockRejectedValue(refused)).recentAuditEvents(actor, 5)).rejects.toBe(refused);
  });
});

/* ── #261, D-261-01 (ADR-062): announcements are hospital-owned ── */

describe('OperationsService announcements are hospital-owned (#261)', () => {
  const HOSPITAL = '22222222-2222-4222-8222-222222222222';
  const ROW = {
    id: 'an-1',
    hospitalId: HOSPITAL,
    title: 't',
    body: 'b',
    authorId: 'u-1',
    priority: 'NORMAL',
    pinned: false,
    archived: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    expiresAt: null,
    deletedAt: null,
  };

  function setupAnnouncements(access: { readFilter?: ReturnType<typeof vi.fn>; writeHospital?: ReturnType<typeof vi.fn> }) {
    const repo = {
      announcements: vi.fn().mockResolvedValue([ROW]),
      announcementById: vi.fn().mockResolvedValue(ROW),
      createAnnouncement: vi.fn().mockResolvedValue(ROW),
      updateAnnouncement: vi.fn().mockResolvedValue(ROW),
      deleteAnnouncement: vi.fn().mockResolvedValue(1),
    };
    const service = new OperationsService(
      repo as unknown as OperationsRepository,
      {} as unknown as TenantContextResolver,
      {
        readFilter: access.readFilter ?? vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL }),
        writeHospital: access.writeHospital ?? vi.fn().mockResolvedValue(HOSPITAL),
      } as unknown as HospitalOperationalAccess,
      {} as unknown as AdminScopeService,
      audit,
    );
    return { service, repo };
  }

  it('lists through the audited filter, confined to its hospital, keeping includeExpired', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL });
    const { service, repo } = setupAnnouncements({ readFilter });
    const now = new Date(1_000);
    await service.announcements(actor, true, { hospitalId: HOSPITAL }, now);
    expect(readFilter).toHaveBeenCalledWith(actor, HOSPITAL, 'announcement');
    expect(repo.announcements).toHaveBeenCalledWith(HOSPITAL, true, now);
  });

  it('reads nothing for an empty filter', async () => {
    const { service, repo } = setupAnnouncements({ readFilter: vi.fn().mockResolvedValue({ kind: 'empty' }) });
    expect(await service.announcements(actor, false)).toEqual([]);
    expect(repo.announcements).not.toHaveBeenCalled();
  });

  it('creates at the caller’s own hospital with the caller as author', async () => {
    const { service, repo } = setupAnnouncements({});
    await service.createAnnouncement(actor, { title: 't', body: 'b', priority: 'normal', pinned: false, expiresAt: null } as never);
    expect(repo.createAnnouncement).toHaveBeenCalledWith(expect.objectContaining({ hospitalId: HOSPITAL, authorId: 'u-1' }));
  });

  it('confines edit and delete to the caller’s hospital; another hospital’s row is 404', async () => {
    const { service, repo } = setupAnnouncements({});
    await service.updateAnnouncement(actor, 'an-1', { pinned: true });
    expect(repo.announcementById).toHaveBeenCalledWith('an-1', HOSPITAL);
    expect(repo.updateAnnouncement).toHaveBeenCalledWith(ROW, HOSPITAL, { pinned: true });
    await service.deleteAnnouncement(actor, 'an-1');
    expect(repo.deleteAnnouncement).toHaveBeenCalledWith('an-1', HOSPITAL);

    repo.announcementById.mockResolvedValue(null);
    repo.deleteAnnouncement.mockResolvedValue(0);
    expect((await failureOf(service.updateAnnouncement(actor, 'an-1', { pinned: true }))).getStatus()).toBe(404);
    expect((await failureOf(service.deleteAnnouncement(actor, 'an-1'))).getStatus()).toBe(404);
  });

  it('answers an edit that wrote nothing 409 stale_write, or 404 when the announcement is gone', async () => {
    const { service, repo } = setupAnnouncements({});
    repo.updateAnnouncement.mockResolvedValue(null);
    const stale = await failureOf(service.updateAnnouncement(actor, 'an-1', { pinned: true }));
    expect(stale.getStatus()).toBe(409);
    expect(stale.code).toBe('stale_write');

    repo.announcementById.mockResolvedValueOnce(ROW).mockResolvedValueOnce(null);
    expect((await failureOf(service.updateAnnouncement(actor, 'an-1', { pinned: true }))).getStatus()).toBe(404);
  });

  it('refuses a writer without a hospital (Platform Admin) before any write', async () => {
    const { service, repo } = setupAnnouncements({ writeHospital: vi.fn().mockRejectedValue(AppException.forbidden()) });
    expect((await failureOf(service.createAnnouncement(actor, { title: 't', body: 'b' } as never))).getStatus()).toBe(403);
    expect((await failureOf(service.updateAnnouncement(actor, 'an-1', {}))).getStatus()).toBe(403);
    expect((await failureOf(service.deleteAnnouncement(actor, 'an-1'))).getStatus()).toBe(403);
    expect(repo.createAnnouncement).not.toHaveBeenCalled();
    expect(repo.updateAnnouncement).not.toHaveBeenCalled();
    expect(repo.deleteAnnouncement).not.toHaveBeenCalled();
  });
});

/* ── #261, D-261-02 (ADR-062): policies are hospital-owned ── */

describe('OperationsService policies are hospital-owned (#261)', () => {
  const HOSPITAL = '22222222-2222-4222-8222-222222222222';
  const ROW = {
    id: 'po-1',
    hospitalId: HOSPITAL,
    title: 't',
    category: 'c',
    summary: 's',
    version: '4',
    body: null,
    effectiveDate: null,
    authorId: null,
    active: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    deletedAt: null,
  };

  function setupPolicies(access: { readFilter?: ReturnType<typeof vi.fn>; writeHospital?: ReturnType<typeof vi.fn> }) {
    const repo = {
      policies: vi.fn().mockResolvedValue([ROW]),
      policyById: vi.fn().mockResolvedValue(ROW),
      createPolicy: vi.fn().mockResolvedValue({ ...ROW, version: '1' }),
      updatePolicy: vi.fn().mockResolvedValue({ ...ROW, version: '5' }),
      deletePolicy: vi.fn().mockResolvedValue(1),
    };
    const service = new OperationsService(
      repo as unknown as OperationsRepository,
      {} as unknown as TenantContextResolver,
      {
        readFilter: access.readFilter ?? vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL }),
        writeHospital: access.writeHospital ?? vi.fn().mockResolvedValue(HOSPITAL),
      } as unknown as HospitalOperationalAccess,
      {} as unknown as AdminScopeService,
      audit,
    );
    return { service, repo };
  }

  it('lists through the audited filter, confined to its hospital; an empty filter reads nothing', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL });
    const { service, repo } = setupPolicies({ readFilter });
    await service.policies(actor, { hospitalId: HOSPITAL });
    expect(readFilter).toHaveBeenCalledWith(actor, HOSPITAL, 'policy');
    expect(repo.policies).toHaveBeenCalledWith(HOSPITAL);

    const empty = setupPolicies({ readFilter: vi.fn().mockResolvedValue({ kind: 'empty' }) });
    expect(await empty.service.policies(actor)).toEqual([]);
    expect(empty.repo.policies).not.toHaveBeenCalled();
  });

  it('publishes at version 1 at the caller’s own hospital', async () => {
    const { service, repo } = setupPolicies({});
    await service.createPolicy(actor, { title: 't', category: 'c', summary: 's' });
    expect(repo.createPolicy).toHaveBeenCalledWith(expect.objectContaining({ hospitalId: HOSPITAL, version: '1' }));
  });

  it('revises only its own hospital’s policy, bumping the stored version; another hospital’s is 404', async () => {
    const { service, repo } = setupPolicies({});
    await service.updatePolicy(actor, 'po-1', { summary: 'x' });
    expect(repo.policyById).toHaveBeenCalledWith('po-1', HOSPITAL);
    expect(repo.updatePolicy).toHaveBeenCalledWith(ROW, HOSPITAL, { summary: 'x', version: '5' });

    repo.policyById.mockResolvedValue(null);
    expect((await failureOf(service.updatePolicy(actor, 'po-1', { summary: 'x' }))).getStatus()).toBe(404);
  });

  it('answers a revision that wrote nothing 409 stale_write, or 404 when the policy is gone', async () => {
    const { service, repo } = setupPolicies({});
    repo.updatePolicy.mockResolvedValue(null);
    const stale = await failureOf(service.updatePolicy(actor, 'po-1', { summary: 'x' }));
    expect(stale.getStatus()).toBe(409);
    expect(stale.code).toBe('stale_write');

    repo.policyById.mockResolvedValueOnce(ROW).mockResolvedValueOnce(null);
    expect((await failureOf(service.updatePolicy(actor, 'po-1', { summary: 'x' }))).getStatus()).toBe(404);
  });

  it('retires only within its hospital; anything else is 404', async () => {
    const { service, repo } = setupPolicies({});
    await service.deletePolicy(actor, 'po-1');
    expect(repo.deletePolicy).toHaveBeenCalledWith('po-1', HOSPITAL);
    repo.deletePolicy.mockResolvedValue(0);
    expect((await failureOf(service.deletePolicy(actor, 'po-1'))).getStatus()).toBe(404);
  });

  it('refuses a writer without a hospital (Platform Admin) before any read or write', async () => {
    const { service, repo } = setupPolicies({ writeHospital: vi.fn().mockRejectedValue(AppException.forbidden()) });
    expect((await failureOf(service.createPolicy(actor, { title: 't', category: 'c', summary: 's' }))).getStatus()).toBe(403);
    expect((await failureOf(service.updatePolicy(actor, 'po-1', { summary: 'x' }))).getStatus()).toBe(403);
    expect((await failureOf(service.deletePolicy(actor, 'po-1'))).getStatus()).toBe(403);
    expect(repo.policyById).not.toHaveBeenCalled();
    expect(repo.createPolicy).not.toHaveBeenCalled();
    expect(repo.updatePolicy).not.toHaveBeenCalled();
    expect(repo.deletePolicy).not.toHaveBeenCalled();
  });
});

/* ── #261 (D-02): shifts and the working week are hospital-owned ── */

const HOSPITAL_B = '22222222-2222-4222-8222-222222222222';
const STAFF = '55555555-5555-4555-8555-555555555555';
const AFFILIATION = '66666666-6666-4666-8666-666666666666';
const WEEK_ROW = {
  id: 'wd-1',
  hospitalId: null,
  day: 'MON',
  open: true,
  startTime: new Date(Date.UTC(1970, 0, 1, 8, 0)),
  endTime: new Date(Date.UTC(1970, 0, 1, 17, 0)),
  breakLabel: null,
};
const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });

function setupOwned(options: {
  scope?: { kind: 'platform' } | { kind: 'hospital'; hospitalId: string } | { kind: 'none' };
  readFilter?: ReturnType<typeof vi.fn>;
  writeHospital?: ReturnType<typeof vi.fn>;
  affiliation?: string | null;
  createShift?: ReturnType<typeof vi.fn>;
  weeks?: Record<string, unknown[]>;
}) {
  const repo = {
    shifts: vi.fn().mockResolvedValue([]),
    activeAffiliation: vi.fn().mockResolvedValue(options.affiliation ?? null),
    createShift:
      options.createShift ??
      vi.fn().mockResolvedValue({ id: 'sh-2', staffId: STAFF, kind: 'MORNING', days: [true] }),
    deleteShift: vi.fn().mockResolvedValue(1),
    workingDays: vi.fn((hospitalId: string | null) => Promise.resolve(options.weeks?.[String(hospitalId)] ?? [])),
    replaceWorkingWeek: vi.fn().mockResolvedValue(undefined),
  };
  const access = {
    readFilter: options.readFilter ?? vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL_A }),
    writeHospital: options.writeHospital ?? vi.fn().mockResolvedValue(HOSPITAL_A),
  };
  const scopes = { scopeOf: vi.fn().mockResolvedValue(options.scope ?? { kind: 'hospital', hospitalId: HOSPITAL_A }) };
  const service = new OperationsService(
    repo as unknown as OperationsRepository,
    {} as unknown as TenantContextResolver,
    access as unknown as HospitalOperationalAccess,
    scopes as unknown as AdminScopeService,
    audit,
  );
  return { service, repo, access };
}

const SHIFT_BODY = { staffId: STAFF, kind: 'morning', days: [true, true, true, true, true, false, false] } as const;
const WEEK_BODY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({
  day,
  open: true,
  startTime: '08:00',
  endTime: '17:00',
  breakLabel: null,
})) as never;

describe('OperationsService shifts are hospital-owned (#261)', () => {
  it('lists only the filtered hospital’s rows, and reads nothing for an empty filter', async () => {
    const { service, repo } = setupOwned({});
    await service.shifts(actor, { hospitalId: HOSPITAL_A });
    expect(repo.shifts).toHaveBeenCalledWith(HOSPITAL_A);

    const empty = setupOwned({ readFilter: vi.fn().mockResolvedValue({ kind: 'empty' }) });
    expect(await empty.service.shifts(actor, { hospitalId: HOSPITAL_B })).toEqual([]);
    expect(empty.repo.shifts).not.toHaveBeenCalled();
  });

  it('creates the shift at the caller’s own hospital under its active affiliation', async () => {
    const { service, repo } = setupOwned({ affiliation: AFFILIATION });
    const view = await service.createShift(actor, SHIFT_BODY as never);

    expect(repo.activeAffiliation).toHaveBeenCalledWith(STAFF, HOSPITAL_A);
    expect(repo.createShift).toHaveBeenCalledWith(
      expect.objectContaining({ hospitalId: HOSPITAL_A, hospitalStaffAffiliationId: AFFILIATION, staffId: STAFF }),
    );
    expect(view).toEqual({ id: 'sh-2', staffId: STAFF, kind: 'morning', days: [true] });
  });

  it('refuses a staff member without an active affiliation here with 422 staffId, writing nothing', async () => {
    const { service, repo } = setupOwned({ affiliation: null });
    const error = await failureOf(service.createShift(actor, SHIFT_BODY as never));
    expect(error.getStatus()).toBe(422);
    expect(repo.createShift).not.toHaveBeenCalled();
  });

  it('answers a duplicate kind 409, not 500', async () => {
    const { service } = setupOwned({
      affiliation: AFFILIATION,
      createShift: vi.fn().mockRejectedValue(uniqueViolation()),
    });
    expect((await failureOf(service.createShift(actor, SHIFT_BODY as never))).getStatus()).toBe(409);
  });

  it('refuses a caller without a hospital (Platform Admin) before any lookup or write', async () => {
    const { service, repo } = setupOwned({ writeHospital: vi.fn().mockRejectedValue(AppException.forbidden()) });
    expect((await failureOf(service.createShift(actor, SHIFT_BODY as never))).getStatus()).toBe(403);
    expect((await failureOf(service.deleteShift(actor, 'sh-1'))).getStatus()).toBe(403);
    expect(repo.activeAffiliation).not.toHaveBeenCalled();
    expect(repo.createShift).not.toHaveBeenCalled();
    expect(repo.deleteShift).not.toHaveBeenCalled();
  });

  it('deletes only within the caller’s hospital; anything else is 404', async () => {
    const { service, repo } = setupOwned({});
    await service.deleteShift(actor, 'sh-1');
    expect(repo.deleteShift).toHaveBeenCalledWith('sh-1', HOSPITAL_A);

    repo.deleteShift.mockResolvedValue(0);
    expect((await failureOf(service.deleteShift(actor, 'sh-1'))).getStatus()).toBe(404);
  });
});

describe('OperationsService working week is hospital-owned (#261)', () => {
  it('gives a Hospital Admin its own week', async () => {
    const own = { ...WEEK_ROW, hospitalId: HOSPITAL_A, open: false };
    const { service, repo } = setupOwned({ weeks: { [HOSPITAL_A]: [own], null: [WEEK_ROW] } });
    expect(await service.workingDays(actor)).toEqual([
      { day: 'Mon', open: false, startTime: '08:00', endTime: '17:00', breakLabel: null },
    ]);
    expect(repo.workingDays).toHaveBeenCalledTimes(1);
  });

  it('falls back to the platform-wide default while the hospital has no week of its own', async () => {
    const { service, repo } = setupOwned({ weeks: { null: [WEEK_ROW] } });
    expect(await service.workingDays(actor)).toHaveLength(1);
    expect(repo.workingDays.mock.calls).toEqual([[HOSPITAL_A], [null]]);
  });

  it('gives a Platform Admin the default without a cross-hospital audit, and a hospital’s week through the audited filter', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL_B });
    const { service, repo } = setupOwned({ scope: { kind: 'platform' }, readFilter, weeks: { null: [WEEK_ROW] } });

    await service.workingDays(actor);
    expect(readFilter).not.toHaveBeenCalled();
    expect(repo.workingDays).toHaveBeenCalledWith(null);

    await service.workingDays(actor, { hospitalId: HOSPITAL_B });
    expect(readFilter).toHaveBeenCalledWith(actor, HOSPITAL_B, 'clinic_working_day');
    expect(repo.workingDays).toHaveBeenCalledWith(HOSPITAL_B);
  });

  it('refuses an administrator without scope', async () => {
    const { service } = setupOwned({ scope: { kind: 'none' } });
    expect((await failureOf(service.workingDays(actor))).getStatus()).toBe(403);
  });

  it('saves a Hospital Admin’s week to its own hospital and a Platform Admin’s to the default', async () => {
    const hospital = setupOwned({});
    await hospital.service.replaceWorkingWeek(actor, WEEK_BODY);
    expect(hospital.repo.replaceWorkingWeek).toHaveBeenCalledWith(HOSPITAL_A, expect.any(Array));

    const platform = setupOwned({ scope: { kind: 'platform' } });
    await platform.service.replaceWorkingWeek(actor, WEEK_BODY);
    expect(platform.repo.replaceWorkingWeek).toHaveBeenCalledWith(null, expect.any(Array));
    expect(platform.access.writeHospital).not.toHaveBeenCalled();
  });

  it('refuses a save without a hospital or platform scope, writing nothing', async () => {
    const { service, repo } = setupOwned({
      scope: { kind: 'none' },
      writeHospital: vi.fn().mockRejectedValue(AppException.forbidden()),
    });
    expect((await failureOf(service.replaceWorkingWeek(actor, WEEK_BODY))).getStatus()).toBe(403);
    expect(repo.replaceWorkingWeek).not.toHaveBeenCalled();
  });

  it('answers a concurrent first save 409', async () => {
    const { service, repo } = setupOwned({});
    repo.replaceWorkingWeek.mockRejectedValue(uniqueViolation());
    expect((await failureOf(service.replaceWorkingWeek(actor, WEEK_BODY))).getStatus()).toBe(409);
  });
});

/* ── #261, owner decisions 2026-12-20 (ADR-062 §8a): holidays are hospital-owned ── */

describe('OperationsService holidays are hospital-owned (#261)', () => {
  const ROW = {
    id: 'ho-1',
    hospitalId: HOSPITAL_A,
    name: 'n',
    date: new Date('2031-05-01T00:00:00Z'),
    kind: 'PUBLIC',
    recurring: false,
  };
  const BODY = { name: 'n', date: '2031-05-01', kind: 'public', recurring: false } as never;

  function setupHolidays(access: { readFilter?: ReturnType<typeof vi.fn>; writeHospital?: ReturnType<typeof vi.fn> }) {
    const repo = {
      holidays: vi.fn().mockResolvedValue([ROW]),
      createHoliday: vi.fn().mockResolvedValue(ROW),
      deleteHoliday: vi.fn().mockResolvedValue(1),
    };
    const service = new OperationsService(
      repo as unknown as OperationsRepository,
      {} as unknown as TenantContextResolver,
      {
        readFilter: access.readFilter ?? vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL_A }),
        writeHospital: access.writeHospital ?? vi.fn().mockResolvedValue(HOSPITAL_A),
      } as unknown as HospitalOperationalAccess,
      {} as unknown as AdminScopeService,
      audit,
    );
    return { service, repo };
  }

  it('lists through the audited filter, confined to its hospital; an empty filter reads nothing', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: HOSPITAL_A });
    const { service, repo } = setupHolidays({ readFilter });
    expect(await service.holidays(actor, { hospitalId: HOSPITAL_A })).toEqual([
      { id: 'ho-1', name: 'n', date: '2031-05-01', kind: 'public', recurring: false },
    ]);
    expect(readFilter).toHaveBeenCalledWith(actor, HOSPITAL_A, 'holiday');
    expect(repo.holidays).toHaveBeenCalledWith(HOSPITAL_A);

    const empty = setupHolidays({ readFilter: vi.fn().mockResolvedValue({ kind: 'empty' }) });
    expect(await empty.service.holidays(actor)).toEqual([]);
    expect(empty.repo.holidays).not.toHaveBeenCalled();
  });

  it('gives a Platform Admin’s unfiltered read (null) every row, legacy included', async () => {
    const { service, repo } = setupHolidays({ readFilter: vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: null }) });
    await service.holidays(actor);
    expect(repo.holidays).toHaveBeenCalledWith(null);
  });

  it('creates at the caller’s own hospital, and answers a duplicate within it 409', async () => {
    const { service, repo } = setupHolidays({});
    await service.createHoliday(actor, BODY);
    expect(repo.createHoliday).toHaveBeenCalledWith(expect.objectContaining({ hospitalId: HOSPITAL_A, name: 'n' }));

    repo.createHoliday.mockRejectedValue(uniqueViolation());
    expect((await failureOf(service.createHoliday(actor, BODY))).getStatus()).toBe(409);
  });

  it('removes only within the caller’s hospital; anything else is 404', async () => {
    const { service, repo } = setupHolidays({});
    await service.deleteHoliday(actor, 'ho-1');
    expect(repo.deleteHoliday).toHaveBeenCalledWith('ho-1', HOSPITAL_A);
    repo.deleteHoliday.mockResolvedValue(0);
    expect((await failureOf(service.deleteHoliday(actor, 'ho-1'))).getStatus()).toBe(404);
  });

  it('refuses a writer without a hospital (Platform Admin) before any write', async () => {
    const { service, repo } = setupHolidays({ writeHospital: vi.fn().mockRejectedValue(AppException.forbidden()) });
    expect((await failureOf(service.createHoliday(actor, BODY))).getStatus()).toBe(403);
    expect((await failureOf(service.deleteHoliday(actor, 'ho-1'))).getStatus()).toBe(403);
    expect(repo.createHoliday).not.toHaveBeenCalled();
    expect(repo.deleteHoliday).not.toHaveBeenCalled();
  });
});

/* ── #261, owner decision 2026-12-20 (ADR-062 §8a item 6): duplicate policy → 409 ── */

describe('OperationsService answers a duplicate policy 409, not 500 (#261)', () => {
  const ROW = {
    id: 'po-1',
    hospitalId: HOSPITAL_A,
    title: 't',
    category: 'c',
    summary: 's',
    version: '1',
    updatedAt: new Date(0),
  };

  function setupPolicyWrites() {
    const repo = {
      policyById: vi.fn().mockResolvedValue(ROW),
      createPolicy: vi.fn().mockRejectedValue(uniqueViolation()),
      updatePolicy: vi.fn().mockRejectedValue(uniqueViolation()),
    };
    const service = new OperationsService(
      repo as unknown as OperationsRepository,
      {} as unknown as TenantContextResolver,
      { writeHospital: vi.fn().mockResolvedValue(HOSPITAL_A) } as unknown as HospitalOperationalAccess,
      {} as unknown as AdminScopeService,
      audit,
    );
    return { service, repo };
  }

  it('maps a unique violation on publish and on revision to 409 conflict', async () => {
    const { service } = setupPolicyWrites();
    const published = await failureOf(service.createPolicy(actor, { title: 't', category: 'c', summary: 's' }));
    expect(published.getStatus()).toBe(409);
    const revised = await failureOf(service.updatePolicy(actor, 'po-1', { summary: 'x' }));
    expect(revised.getStatus()).toBe(409);
  });

  it('rethrows any other failure unchanged', async () => {
    const { service, repo } = setupPolicyWrites();
    const boom = new Error('connection lost');
    repo.createPolicy.mockRejectedValue(boom);
    await expect(service.createPolicy(actor, { title: 't', category: 'c', summary: 's' })).rejects.toBe(boom);
  });
});
