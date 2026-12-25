/**
 * Rooms and resources are hospital-owned (D-02, ADR-061 §10 item 40, #56):
 * how `DirectoryService` derives the hospital from the caller's server-side
 * scope, refuses a Platform Admin's writes before touching the repository,
 * and audits a Platform Admin's cross-hospital read with metadata only.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { Prisma } from '../../../generated/prisma/client';
import type { AuditDispatcher, AuditEvent } from '../../../shared/audit';
import { HospitalOperationalAccess, type AdminScope, type AdminScopeService } from '../../../shared/authz';
import type { PrismaService } from '../../../shared/database';
import type { DirectoryRepository } from '../repositories/directory.repository';
import { DirectoryService } from './directory.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const HOSPITAL_B = '22222222-2222-4222-8222-222222222222';
const ROOM_ID = '33333333-3333-4333-8333-333333333333';
const DEPARTMENT_ID = '44444444-4444-4444-8444-444444444444';

const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

const ROOM = {
  id: ROOM_ID,
  name: 'Consult 1 — secret name',
  kind: 'CONSULTATION',
  status: 'AVAILABLE',
  capacity: 2,
  note: null,
  departmentId: DEPARTMENT_ID,
};

/** Stands for the transaction: each write must be handed it. */
const TX = { transaction: 'room write' };

function setup(scope: AdminScope) {
  const repo = {
    writeRoom: vi.fn((_hospitalId: string, work: (tx: unknown) => Promise<unknown>) => work(TX)),
    listRooms: vi.fn().mockResolvedValue([ROOM]),
    listResources: vi.fn().mockResolvedValue([]),
    createRoom: vi.fn().mockResolvedValue(ROOM),
    updateRoom: vi.fn().mockResolvedValue(ROOM),
    softDeleteRoom: vi.fn().mockResolvedValue(1),
    createResource: vi.fn(),
    updateResource: vi.fn(),
    softDeleteResource: vi.fn().mockResolvedValue(1),
    resourceById: vi.fn().mockResolvedValue(null),
    departmentExists: vi.fn().mockResolvedValue(1),
  };
  // The hospital-existence answer the real helper reads (`hospital.count`).
  const hospitalCount = vi.fn().mockResolvedValue(1);
  const scopes = {
    scopeOf: vi.fn().mockResolvedValue(scope),
    requireHospitalAdmin: vi.fn(() =>
      scope.kind === 'hospital' ? Promise.resolve(scope.hospitalId) : Promise.reject(AppException.forbidden()),
    ),
  };
  const events: AuditEvent[] = [];
  const audit: AuditDispatcher = {
    record: (event) => {
      events.push(event);
      return Promise.resolve();
    },
  };
  // The real helper over the same scope, audit sink and hospital-existence answer.
  const prisma = {
    db: { hospital: { count: () => hospitalCount() as Promise<number> } },
  } as unknown as PrismaService;
  const service = new DirectoryService(
    repo as unknown as DirectoryRepository,
    new HospitalOperationalAccess(scopes as unknown as AdminScopeService, prisma, audit),
  );
  return { service, repo, events, hospitalCount };
}

async function statusOf(promise: Promise<unknown>): Promise<number | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppException) return error.getStatus();
    throw error;
  }
}

describe('DirectoryService — room and resource lists', () => {
  it("confines a Hospital Admin's list to its own hospital, without an audit event", async () => {
    const { service, repo, events } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    await service.listRooms(actor);
    await service.listRooms(actor, { hospitalId: HOSPITAL_A });
    expect(repo.listRooms).toHaveBeenNthCalledWith(1, HOSPITAL_A);
    expect(repo.listRooms).toHaveBeenNthCalledWith(2, HOSPITAL_A);
    expect(events).toEqual([]);
  });

  it('answers a Hospital Admin naming another hospital with an empty list, never that hospital’s rows', async () => {
    const { service, repo } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    expect(await service.listRooms(actor, { hospitalId: HOSPITAL_B })).toEqual([]);
    expect(await service.listResources(actor, { hospitalId: HOSPITAL_B })).toEqual([]);
    expect(repo.listRooms).not.toHaveBeenCalled();
    expect(repo.listResources).not.toHaveBeenCalled();
  });

  it('lets a Platform Admin read every hospital, or one, and records one metadata-only audit event per read', async () => {
    const { service, repo, events } = setup({ kind: 'platform' });
    await service.listRooms(actor);
    await service.listResources(actor, { hospitalId: HOSPITAL_B });
    expect(repo.listRooms).toHaveBeenCalledWith(null);
    expect(repo.listResources).toHaveBeenCalledWith(HOSPITAL_B);

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      action: 'hospital.operations_view',
      actor: { userId: 'u-1', role: 'admin', sessionId: 's-1' },
      entityType: 'room',
      hospitalId: null,
      metadata: { resource: 'room', scope: 'all_hospitals' },
    });
    expect(events[1]).toMatchObject({ entityType: 'resource', hospitalId: HOSPITAL_B, metadata: { scope: 'one_hospital' } });
    // Nothing a row carries reaches the ledger.
    expect(JSON.stringify(events)).not.toContain('secret name');
  });

  it('gives a Platform Admin naming an unknown hospital an empty list, still audited without the foreign key', async () => {
    const { service, repo, events, hospitalCount } = setup({ kind: 'platform' });
    hospitalCount.mockResolvedValue(0);
    expect(await service.listRooms(actor, { hospitalId: HOSPITAL_B })).toEqual([]);
    expect(repo.listRooms).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    // `hospitalId` references `hospitals`: an unknown id there would void
    // the audit write, so it is kept only as the entity id.
    expect(events[0]).toMatchObject({
      entityId: HOSPITAL_B,
      hospitalId: null,
      metadata: { scope: 'unknown_hospital' },
    });
  });

  it('refuses an administrator without a resolved scope', async () => {
    const { service, repo } = setup({ kind: 'none' });
    expect(await statusOf(service.listRooms(actor))).toBe(403);
    expect(repo.listRooms).not.toHaveBeenCalled();
  });
});

describe('DirectoryService — room and resource writes', () => {
  it("creates a room in the Hospital Admin's own hospital", async () => {
    const { service, repo } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    await service.createRoom(actor, {
      name: 'Consult 1',
      kind: 'consultation',
      status: 'available',
      capacity: 2,
      departmentId: DEPARTMENT_ID,
    });
    expect(repo.createRoom).toHaveBeenCalledWith(expect.objectContaining({ hospitalId: HOSPITAL_A }), TX);
    expect(repo.departmentExists).toHaveBeenCalledWith(DEPARTMENT_ID, TX);
  });

  it('confines update and delete to the Hospital Admin’s own hospital', async () => {
    const { service, repo } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    await service.updateRoom(actor, ROOM_ID, { capacity: 3 });
    await service.deleteRoom(actor, ROOM_ID);
    expect(repo.updateRoom).toHaveBeenCalledWith(ROOM_ID, HOSPITAL_A, { capacity: 3 }, TX);
    expect(repo.softDeleteRoom).toHaveBeenCalledWith(ROOM_ID, HOSPITAL_A);
  });

  it('answers a row outside the hospital as not found', async () => {
    const { service, repo } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    repo.softDeleteRoom.mockResolvedValue(0);
    expect(await statusOf(service.deleteRoom(actor, ROOM_ID))).toBe(404);
    expect(await statusOf(service.updateResource(actor, ROOM_ID, { quantity: 1 }))).toBe(404);
  });

  it('maps a duplicate room name within the hospital to 409, and rethrows anything else', async () => {
    const { service, repo } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    const room = { name: 'x', kind: 'consultation', status: 'available', capacity: 1, departmentId: DEPARTMENT_ID } as const;
    repo.createRoom.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['hospital_id', 'name'] },
      }),
    );
    expect(await statusOf(service.createRoom(actor, room))).toBe(409);
    repo.updateRoom.mockRejectedValueOnce(new Error('boom'));
    await expect(service.updateRoom(actor, ROOM_ID, { name: 'x' })).rejects.toThrow('boom');
  });

  it('refuses every Platform Admin write with 403 before any repository call', async () => {
    const { service, repo } = setup({ kind: 'platform' });
    const room = { name: 'x', kind: 'consultation', status: 'available', capacity: 1, departmentId: DEPARTMENT_ID } as const;
    const resource = { name: 'x', category: 'x', location: 'x', quantity: 1, reorderLevel: 0 };
    for (const write of [
      service.createRoom(actor, room),
      service.updateRoom(actor, ROOM_ID, { departmentId: DEPARTMENT_ID }),
      service.deleteRoom(actor, ROOM_ID),
      service.createResource(actor, resource),
      service.updateResource(actor, ROOM_ID, { quantity: 1 }),
      service.deleteResource(actor, ROOM_ID),
    ]) {
      expect(await statusOf(write)).toBe(403);
    }
    for (const call of Object.values(repo)) expect(call).not.toHaveBeenCalled();
  });
});
