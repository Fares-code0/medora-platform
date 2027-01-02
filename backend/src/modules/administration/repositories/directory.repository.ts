/**
 * Staff, departments, rooms and resources (API §18, DB §K1–K4, RM M23.2).
 *
 * ## Derived fields are computed, never read back from the row
 *
 * `Department.staffCount` is a `_count` on the relation and
 * `Resource.status` comes from `resourceStatus()`. Neither is taken from
 * a column on the read path, so a stale stored value cannot reach a
 * client — which is what M23.2's verify step means by "derived fields
 * are computed, never stored".
 *
 * ## Soft delete is the module's, not this file's invention
 *
 * Every table here carries `deleted_at` and the shared soft-delete
 * extension hides those rows from `prisma.db`. A delete is therefore an
 * update, and a "restore" is possible later without a second table.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { lockHospitalRooms, PrismaService } from '../../../shared/database';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STAFF_SELECT = {
  id: true,
  name: true,
  role: true,
  title: true,
  departmentId: true,
  status: true,
  phone: true,
  email: true,
  workingHours: true,
  permissions: true,
  department: { select: { name: true } },
} as const;

const DEPARTMENT_SELECT = {
  id: true,
  name: true,
  description: true,
  status: true,
  headStaffId: true,
  _count: { select: { staff: true } },
} as const;

const ROOM_SELECT = {
  id: true,
  name: true,
  kind: true,
  status: true,
  capacity: true,
  note: true,
  departmentId: true,
  hospitalDepartmentId: true,
} as const;

const RESOURCE_SELECT = {
  id: true,
  name: true,
  category: true,
  location: true,
  quantity: true,
  reorderLevel: true,
} as const;

/** The transaction a room and its department are read and written in (#287). */
export type RoomTx = Prisma.TransactionClient;

@Injectable()
export class DirectoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /* ── Staff ─────────────────────────────────────────────────── */

  listStaff(page: number, pageSize: number) {
    return Promise.all([
      this.prisma.db.staffMember.findMany({
        select: STAFF_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.staffMember.count(),
    ]);
  }

  createStaff(data: Prisma.StaffMemberUncheckedCreateInput) {
    return this.prisma.db.staffMember.create({ data, select: STAFF_SELECT });
  }

  async updateStaff(id: string, data: Prisma.StaffMemberUncheckedUpdateInput) {
    if (!UUID.test(id)) return null;

    const moved = await this.prisma.db.staffMember.updateMany({ where: { id, deletedAt: null }, data });

    return moved.count === 0
      ? null
      : this.prisma.db.staffMember.findUnique({ where: { id }, select: STAFF_SELECT });
  }

  async softDeleteStaff(id: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.staffMember.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  staffById(id: string) {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.db.staffMember.findUnique({ where: { id }, select: STAFF_SELECT });
  }

  /* ── Departments ───────────────────────────────────────────── */

  listDepartments() {
    return this.prisma.db.department.findMany({
      select: DEPARTMENT_SELECT,
      orderBy: { name: 'asc' },
    });
  }

  createDepartment(data: Prisma.DepartmentUncheckedCreateInput) {
    return this.prisma.db.department.create({ data, select: DEPARTMENT_SELECT });
  }

  async updateDepartment(id: string, data: Prisma.DepartmentUncheckedUpdateInput) {
    if (!UUID.test(id)) return null;

    const moved = await this.prisma.db.department.updateMany({ where: { id, deletedAt: null }, data });

    return moved.count === 0
      ? null
      : this.prisma.db.department.findUnique({ where: { id }, select: DEPARTMENT_SELECT });
  }

  /** M23.2's verify step: deleting a department with staff → 409. */
  staffCountFor(departmentId: string): Promise<number> {
    if (!UUID.test(departmentId)) return Promise.resolve(0);

    return this.prisma.db.staffMember.count({ where: { departmentId } });
  }

  async softDeleteDepartment(id: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.department.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  /** Inside a transaction, pass it: a second connection would be taken while the first is held. */
  departmentExists(id: string, tx?: RoomTx): Promise<number> {
    if (!UUID.test(id)) return Promise.resolve(0);

    const where = { id, deletedAt: null };

    return tx === undefined ? this.prisma.db.department.count({ where }) : tx.department.count({ where });
  }

  /* ── Rooms ─────────────────────────────────────────────────── */

  /*
   * Rooms and resources are hospital-owned (D-02, #56). Every read and write
   * here names the hospital it is confined to; `null` (a Platform Admin's
   * unfiltered read) is the one way to see every hospital's rows, legacy
   * unassigned ones included, and it is a read-only path. A row of another
   * hospital — or a legacy row with no hospital — matches nothing, so the
   * caller answers it exactly as it answers an unknown id.
   */

  listRooms(hospitalId: string | null) {
    return this.prisma.db.room.findMany({
      ...(hospitalId === null ? {} : { where: { hospitalId } }),
      select: ROOM_SELECT,
      orderBy: { name: 'asc' },
    });
  }

  /**
   * One transaction for a room write and the reads its department pair is
   * derived from (#287). The hospital's room lock is taken first, then the
   * department, then the room: the order a relink of the department takes them
   * in. `softDeleteRoom` needs no turn: it locks its one room and then waits
   * for nothing.
   */
  writeRoom<T>(hospitalId: string, work: (tx: RoomTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await lockHospitalRooms(tx, hospitalId);
      return work(tx);
    });
  }

  createRoom(data: Prisma.RoomUncheckedCreateInput & { hospitalId: string }, tx: RoomTx) {
    return tx.room.create({ data, select: ROOM_SELECT });
  }

  async updateRoom(
    id: string,
    hospitalId: string,
    data: Prisma.RoomUncheckedUpdateInput,
    tx: RoomTx,
  ) {
    if (!UUID.test(id)) return null;

    const moved = await tx.room.updateMany({ where: { id, hospitalId, deletedAt: null }, data });

    return moved.count === 0
      ? null
      : tx.room.findFirst({ where: { id, hospitalId, deletedAt: null }, select: ROOM_SELECT });
  }

  /** The room, held until the transaction ends: its department pair cannot change under the caller. */
  async lockRoom(id: string, hospitalId: string, tx: RoomTx) {
    if (!UUID.test(id)) return null;

    await tx.$queryRaw`
      SELECT id FROM rooms
       WHERE id = ${id}::uuid AND hospital_id = ${hospitalId}::uuid AND deleted_at IS NULL
         FOR NO KEY UPDATE`;

    return tx.room.findFirst({ where: { id, hospitalId, deletedAt: null }, select: ROOM_SELECT });
  }

  /**
   * A live department of this hospital, with its catalogue link; `null` for any
   * other id. `FOR SHARE` keeps the link as read until the room is written: a
   * relink waits, then finds the room and moves it; one already under way is
   * waited for, and its result is what is read.
   */
  async lockHospitalDepartment(id: string, hospitalId: string, tx: RoomTx) {
    await tx.$queryRaw`
      SELECT id FROM hospital_departments
       WHERE id = ${id}::uuid AND hospital_id = ${hospitalId}::uuid AND deleted_at IS NULL
         FOR SHARE`;

    return tx.hospitalDepartment.findFirst({
      where: { id, hospitalId, deletedAt: null },
      select: { id: true, catalogue: { select: { id: true, deletedAt: true } } },
    });
  }

  async softDeleteRoom(id: string, hospitalId: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.room.updateMany({
      where: { id, hospitalId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  /* ── Resources ─────────────────────────────────────────────── */

  listResources(hospitalId: string | null) {
    return this.prisma.db.resource.findMany({
      ...(hospitalId === null ? {} : { where: { hospitalId } }),
      select: RESOURCE_SELECT,
      orderBy: { name: 'asc' },
    });
  }

  createResource(data: Prisma.ResourceUncheckedCreateInput & { hospitalId: string }) {
    return this.prisma.db.resource.create({ data, select: RESOURCE_SELECT });
  }

  /** Updates the row from its own locked state, so `change` never works from a stale count. */
  updateResource(
    id: string,
    hospitalId: string,
    change: (current: ResourceRow) => Prisma.ResourceUncheckedUpdateInput,
  ): Promise<ResourceRow | null> {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM resources
         WHERE id = ${id}::uuid AND hospital_id = ${hospitalId}::uuid AND deleted_at IS NULL
           FOR NO KEY UPDATE`;
      const current = await tx.resource.findFirst({
        where: { id, hospitalId, deletedAt: null },
        select: RESOURCE_SELECT,
      });
      if (current === null) return null;

      await tx.resource.updateMany({
        where: { id, hospitalId, deletedAt: null },
        data: change(current),
      });
      return tx.resource.findFirst({ where: { id, hospitalId, deletedAt: null }, select: RESOURCE_SELECT });
    });
  }

  async softDeleteResource(id: string, hospitalId: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.resource.updateMany({
      where: { id, hospitalId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }
}

export type StaffRow = Prisma.StaffMemberGetPayload<{ select: typeof STAFF_SELECT }>;
export type DepartmentRow = Prisma.DepartmentGetPayload<{ select: typeof DEPARTMENT_SELECT }>;
export type RoomRow = Prisma.RoomGetPayload<{ select: typeof ROOM_SELECT }>;
export type ResourceRow = Prisma.ResourceGetPayload<{ select: typeof RESOURCE_SELECT }>;
