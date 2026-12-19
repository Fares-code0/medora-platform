/**
 * `assign-room` takes only a room of the operator's own hospital (D-02, #56):
 * the entry is confined first (404), then the room (422), and nothing is
 * written for a room outside the hospital.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import type { HospitalOperationalAccess, TenantContextResolver } from '../../../shared/authz';
import type { OperationsRepository } from '../repositories/operations.repository';
import { OperationsService } from './operations.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const ENTRY = '33333333-3333-4333-8333-333333333333';
const ROOM = '44444444-4444-4444-8444-444444444444';
const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

function setupShifts(readFilter: ReturnType<typeof vi.fn>) {
  const repo = {
    shifts: vi.fn().mockResolvedValue([{ id: 'sh-1', staffId: 'st-1', kind: 'MORNING', days: [true] }]),
  };
  const service = new OperationsService(
    repo as unknown as OperationsRepository,
    {} as unknown as TenantContextResolver,
    { readFilter } as unknown as HospitalOperationalAccess,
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
    expect(repo.assignRoom).toHaveBeenCalledWith(ENTRY, ROOM, HOSPITAL_A);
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
    expect(repo.updateAnnouncement).toHaveBeenCalledWith('an-1', HOSPITAL, { pinned: true });
    await service.deleteAnnouncement(actor, 'an-1');
    expect(repo.deleteAnnouncement).toHaveBeenCalledWith('an-1', HOSPITAL);

    repo.updateAnnouncement.mockResolvedValue(null);
    repo.deleteAnnouncement.mockResolvedValue(0);
    expect((await failureOf(service.updateAnnouncement(actor, 'an-1', { pinned: true }))).getStatus()).toBe(404);
    expect((await failureOf(service.deleteAnnouncement(actor, 'an-1'))).getStatus()).toBe(404);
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
    expect(repo.updatePolicy).toHaveBeenCalledWith('po-1', HOSPITAL, { summary: 'x', version: '5' });

    repo.policyById.mockResolvedValue(null);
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
