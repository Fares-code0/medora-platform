/**
 * Staff, departments, rooms and resources — API §18, RM M23.2.
 *
 * > ✅ Verify: derived fields are computed, never stored; capacity ≤ 0 →
 * > 422; deleting a department with staff → 409.
 *
 * All three are enforced here or in the schema, and each in the place it
 * belongs: `capacity` is a request-shape rule so it lives in Zod;
 * `staffCount` and `Resource.status` are projections so they live in the
 * view builders; and the department guard is a state rule, so it is a
 * 409 rather than a validation error — the request is well-formed and
 * the *world* refuses it.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { HospitalOperationalAccess } from '../../../shared/authz';
import { isUniqueViolation } from '../../../shared/database';
import {
  ACTIVE_STATUS_FROM_WIRE,
  ACTIVE_STATUS_TO_WIRE,
  PRESENCE_FROM_WIRE,
  PRESENCE_TO_WIRE,
  resourceStatus,
  ROOM_KIND_FROM_WIRE,
  ROOM_KIND_TO_WIRE,
  ROOM_STATUS_FROM_WIRE,
  ROOM_STATUS_TO_WIRE,
  STAFF_ROLE_FROM_WIRE,
  STAFF_ROLE_TO_WIRE,
} from '../dto/administration-enums';
import type {
  DepartmentBody,
  DepartmentPatchBody,
  OperationalListQuery,
  ResourceBody,
  ResourcePatchBody,
  RoomBody,
  RoomPatchBody,
  StaffBody,
  StaffPatchBody,
} from '../dto/administration.schema';
import {
  DirectoryRepository,
  type RoomTx,
  type DepartmentRow,
  type ResourceRow,
  type RoomRow,
  type StaffRow,
} from '../repositories/directory.repository';

@Injectable()
export class DirectoryService {
  constructor(
    private readonly directory: DirectoryRepository,
    private readonly access: HospitalOperationalAccess,
  ) {}

  /* ── Staff ─────────────────────────────────────────────────── */

  async listStaff(page: number, pageSize: number) {
    const [rows, totalItems] = await this.directory.listStaff(page, pageSize);

    return {
      items: rows.map(toStaffView),
      page,
      pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / pageSize),
    };
  }

  async createStaff(body: StaffBody) {
    await this.requireDepartment(body.departmentId);

    return toStaffView(
      await staffEmailConflict(() =>
        this.directory.createStaff({
          name: body.name,
          role: STAFF_ROLE_FROM_WIRE[body.role]!,
          title: body.title,
          departmentId: body.departmentId,
          status: PRESENCE_FROM_WIRE[body.status]!,
          phone: body.phone,
          email: body.email,
          workingHours: body.workingHours,
          permissions: body.permissions,
        }),
      ),
    );
  }

  async updateStaff(id: string, body: StaffPatchBody) {
    if (body.departmentId !== undefined) await this.requireDepartment(body.departmentId);

    const row = await staffEmailConflict(() =>
      this.directory.updateStaff(id, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.role === undefined ? {} : { role: STAFF_ROLE_FROM_WIRE[body.role]! }),
        ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.departmentId === undefined ? {} : { departmentId: body.departmentId }),
        ...(body.status === undefined ? {} : { status: PRESENCE_FROM_WIRE[body.status]! }),
        ...(body.phone === undefined ? {} : { phone: body.phone }),
        ...(body.email === undefined ? {} : { email: body.email }),
        ...(body.workingHours === undefined ? {} : { workingHours: body.workingHours }),
        ...(body.permissions === undefined ? {} : { permissions: body.permissions }),
      }),
    );

    if (row === null) throw AppException.notFound('Staff member not found');

    return toStaffView(row);
  }

  async deleteStaff(id: string): Promise<void> {
    if ((await this.directory.softDeleteStaff(id)) === 0) {
      throw AppException.notFound('Staff member not found');
    }
  }

  /* ── Departments ───────────────────────────────────────────── */

  async listDepartments() {
    return (await this.directory.listDepartments()).map(toDepartmentView);
  }

  async createDepartment(body: DepartmentBody) {
    await this.requireHeadStaff(body.headStaffId);

    return toDepartmentView(
      await uniqueOr409(DEPARTMENT_NAME_TAKEN, () =>
        this.directory.createDepartment({
          name: body.name,
          ...(body.description === undefined ? {} : { description: body.description }),
          status: ACTIVE_STATUS_FROM_WIRE[body.status]!,
          ...(body.headStaffId === null ? {} : { headStaffId: body.headStaffId }),
        }),
      ),
    );
  }

  async updateDepartment(id: string, body: DepartmentPatchBody) {
    await this.requireHeadStaff(body.headStaffId);

    const data = {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.status === undefined ? {} : { status: ACTIVE_STATUS_FROM_WIRE[body.status]! }),
      ...(body.headStaffId === undefined ? {} : { headStaffId: body.headStaffId }),
    };
    const row = await uniqueOr409(DEPARTMENT_NAME_TAKEN, () =>
      this.directory.updateDepartment(id, data),
    );

    if (row === null) throw AppException.notFound('Department not found');

    return toDepartmentView(row);
  }

  /**
   * M23.2's verify step: deleting a department with staff → **409**.
   *
   * A 409 and not a 422: the request is well-formed and would be legal
   * on an empty department. What refuses it is the state of the world,
   * which is exactly the distinction ADR-013 draws. The message names
   * the count so an administrator knows how much work reassignment is.
   */
  async deleteDepartment(id: string): Promise<void> {
    const staff = await this.directory.staffCountFor(id);

    if (staff > 0) {
      throw AppException.conflict(
        `This department still has ${staff} staff member${staff === 1 ? '' : 's'}. Reassign them first.`,
      );
    }

    if ((await this.directory.softDeleteDepartment(id)) === 0) {
      throw AppException.notFound('Department not found');
    }
  }

  /* ── Rooms ─────────────────────────────────────────────────── */

  /*
   * Rooms and resources are hospital-owned (D-02, ADR-061 §10 item 40, #56).
   *
   * | Caller | List | Create / update / delete |
   * | --- | --- | --- |
   * | Hospital Admin | its own hospital's rows only | its own hospital's rows only |
   * | Platform Admin | every hospital's, or one by `?hospitalId=`; audited | 403 — read does not imply write |
   *
   * The hospital always comes from the caller's server-side assignment
   * (`AdminScopeService`); no request field names it. A row of another
   * hospital, or a legacy row with no hospital, is answered exactly as an
   * unknown id is: the same 404 and the same body. The write refusal comes
   * first, before any validation or query.
   *
   * A room's department is a department of that hospital
   * (`hospitalDepartmentId`, #287); the catalogue `departmentId` is derived
   * from its link. Both columns are written in one statement, in the
   * transaction that read the link under a lock, so the pair is never
   * half-changed and never written from a link that has since moved. A request
   * naming only `departmentId` still works and leaves the room without a
   * hospital department.
   */

  async listRooms(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const filter = await this.access.readFilter(actor, query.hospitalId, 'room');
    if (filter.kind === 'empty') return [];

    return (await this.directory.listRooms(filter.hospitalId)).map(toRoomView);
  }

  async createRoom(actor: AuthenticatedUser, body: RoomBody) {
    const hospitalId = await this.access.writeHospital(actor);

    return toRoomView(
      await roomNameConflict(() =>
        this.directory.writeRoom(hospitalId, async (tx) =>
          this.directory.createRoom(
            {
              hospitalId,
              name: body.name,
              kind: ROOM_KIND_FROM_WIRE[body.kind]!,
              status: ROOM_STATUS_FROM_WIRE[body.status]!,
              capacity: body.capacity,
              ...(body.note === undefined ? {} : { note: body.note }),
              ...(await this.roomDepartment(tx, hospitalId, body)),
            },
            tx,
          ),
        ),
      ),
    );
  }

  async updateRoom(actor: AuthenticatedUser, id: string, body: RoomPatchBody) {
    const hospitalId = await this.access.writeHospital(actor);
    const namesDepartment = body.departmentId !== undefined || body.hospitalDepartmentId !== undefined;

    const row = await roomNameConflict(() =>
      this.directory.writeRoom(hospitalId, async (tx) =>
        this.directory.updateRoom(
          id,
          hospitalId,
          {
            ...(body.name === undefined ? {} : { name: body.name }),
            ...(body.kind === undefined ? {} : { kind: ROOM_KIND_FROM_WIRE[body.kind]! }),
            ...(body.status === undefined ? {} : { status: ROOM_STATUS_FROM_WIRE[body.status]! }),
            ...(body.capacity === undefined ? {} : { capacity: body.capacity }),
            ...(body.note === undefined ? {} : { note: body.note }),
            ...(namesDepartment ? await this.roomDepartment(tx, hospitalId, body, id) : {}),
          },
          tx,
        ),
      ),
    );

    if (row === null) throw AppException.notFound('Room not found');

    return toRoomView(row);
  }

  async deleteRoom(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.access.writeHospital(actor);

    if ((await this.directory.softDeleteRoom(id, hospitalId)) === 0) {
      throw AppException.notFound('Room not found');
    }
  }

  /* ── Resources ─────────────────────────────────────────────── */

  async listResources(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const filter = await this.access.readFilter(actor, query.hospitalId, 'resource');
    if (filter.kind === 'empty') return [];

    return (await this.directory.listResources(filter.hospitalId)).map(toResourceView);
  }

  async createResource(actor: AuthenticatedUser, body: ResourceBody) {
    const hospitalId = await this.access.writeHospital(actor);

    return toResourceView(
      await this.directory.createResource({
        hospitalId,
        name: body.name,
        category: body.category,
        location: body.location,
        quantity: body.quantity,
        reorderLevel: body.reorderLevel,
        // The column is kept in step so the value is filterable —
        // DB §14.5-6's "index use" exception — while the *response*
        // always carries the computed answer. A drifted column can
        // therefore never mislead a reader.
        status: storedStatus(body.quantity, body.reorderLevel),
      }),
    );
  }

  async updateResource(actor: AuthenticatedUser, id: string, body: ResourcePatchBody) {
    const hospitalId = await this.access.writeHospital(actor);

    // The counts are completed from the row as it is locked, not from an
    // earlier read: a rename must not write back a quantity that someone
    // else changed meanwhile.
    const row = await this.directory.updateResource(id, hospitalId, (current) => {
      const quantity = body.quantity ?? current.quantity;
      const reorderLevel = body.reorderLevel ?? current.reorderLevel;

      return {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.category === undefined ? {} : { category: body.category }),
        ...(body.location === undefined ? {} : { location: body.location }),
        quantity,
        reorderLevel,
        status: storedStatus(quantity, reorderLevel),
      };
    });

    if (row === null) throw AppException.notFound('Resource not found');

    return toResourceView(row);
  }

  async deleteResource(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.access.writeHospital(actor);

    if ((await this.directory.softDeleteResource(id, hospitalId)) === 0) {
      throw AppException.notFound('Resource not found');
    }
  }

  /**
   * Both department columns for a room write.
   *
   * - `hospitalDepartmentId` decides: `departmentId` is its catalogue link,
   *   and a `departmentId` sent beside it must agree.
   * - `departmentId` alone (the older request): the room keeps the hospital
   *   department it has while its catalogue department is unchanged, and
   *   loses it otherwise, because the two would no longer match.
   *
   * An unknown, removed or other hospital's department gets one answer.
   */
  private async roomDepartment(
    tx: RoomTx,
    hospitalId: string,
    body: Pick<RoomBody, 'departmentId' | 'hospitalDepartmentId'>,
    roomId?: string,
  ): Promise<{ departmentId: string; hospitalDepartmentId: string | null }> {
    if (body.hospitalDepartmentId === undefined) {
      // Unreachable past `roomSchema`; the type cannot say so.
      if (body.departmentId === undefined) {
        throw AppException.validation({ departmentId: ['Send hospitalDepartmentId or departmentId'] });
      }
      await this.requireDepartment(body.departmentId, tx);
      const room = roomId === undefined ? null : await this.directory.lockRoom(roomId, hospitalId, tx);

      return {
        departmentId: body.departmentId,
        hospitalDepartmentId: room?.departmentId === body.departmentId.toLowerCase() ? room.hospitalDepartmentId : null,
      };
    }

    const department = await this.directory.lockHospitalDepartment(body.hospitalDepartmentId, hospitalId, tx);
    if (department === null) {
      throw AppException.validation({
        hospitalDepartmentId: ['The department is not part of this hospital'],
      });
    }
    const { catalogue } = department;
    // `rooms.department_id` is NOT NULL, so there is nothing to store.
    if (catalogue === null || catalogue.deletedAt !== null) {
      throw AppException.validation({
        hospitalDepartmentId: ['The department is not linked to a catalogue department'],
      });
    }
    if (body.departmentId !== undefined && body.departmentId.toLowerCase() !== catalogue.id) {
      throw AppException.validation({
        departmentId: ['Does not match the hospital department’s catalogue department'],
      });
    }

    return { departmentId: catalogue.id, hospitalDepartmentId: department.id };
  }

  /** `undefined` leaves the head as it is and `null` clears it; an id must be a live staff member. */
  private async requireHeadStaff(id: string | null | undefined): Promise<void> {
    if (id === undefined || id === null) return;
    if ((await this.directory.staffById(id)) === null) {
      throw AppException.validation({ headStaffId: ['No such staff member'] });
    }
  }

  private async requireDepartment(id: string, tx?: RoomTx): Promise<void> {
    if ((await this.directory.departmentExists(id, tx)) === 0) {
      throw AppException.validation(
        { departmentId: ['No such department'] },
        'No such department',
      );
    }
  }
}

/**
 * A staff email is unique across the directory (`staff_members_email_key`),
 * and a removed member keeps theirs: an address is never reused (#271). A
 * duplicate is a 409, never a 500, and never brings the removed member back.
 * The message names that case because a removed member is not in the list.
 */
async function staffEmailConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error, 'email')) {
      throw AppException.conflict(
        'This email address is already used by a staff member, or was used by one who has been removed',
      );
    }
    throw error;
  }
}

/**
 * A room name is unique within its hospital (`rooms_hospital_name_key`): a
 * duplicate is a 409, never a 500 — the same mapping the hospital
 * organisation routes use (`orConflict`). The same name at another hospital
 * is free.
 */
async function roomNameConflict<T>(write: () => Promise<T>): Promise<T> {
  return uniqueOr409('A room with that name already exists at this hospital', write);
}

/** A removed department still holds its name, so it conflicts too. */
const DEPARTMENT_NAME_TAKEN = 'A department with that name already exists';

/** The write, with a unique-index violation answered as a 409 that says `message`. */
async function uniqueOr409<T>(message: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) throw AppException.conflict(message);
    throw error;
  }
}

function storedStatus(quantity: number, reorderLevel: number) {
  const wire = resourceStatus(quantity, reorderLevel);

  return wire === 'out' ? 'OUT' : wire === 'low' ? 'LOW' : 'IN_STOCK';
}

function toStaffView(row: StaffRow) {
  return {
    id: row.id,
    name: row.name,
    role: STAFF_ROLE_TO_WIRE[row.role],
    title: row.title,
    departmentId: row.departmentId,
    department: row.department.name,
    status: PRESENCE_TO_WIRE[row.status],
    phone: row.phone,
    email: row.email,
    workingHours: row.workingHours,
    permissions: row.permissions,
  };
}

function toDepartmentView(row: DepartmentRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: ACTIVE_STATUS_TO_WIRE[row.status],
    headStaffId: row.headStaffId,
    // Counted on the relation, never read from a column: a stored count
    // is wrong the moment someone is reassigned.
    staffCount: row._count.staff,
  };
}

function toRoomView(row: RoomRow) {
  return {
    id: row.id,
    name: row.name,
    kind: ROOM_KIND_TO_WIRE[row.kind],
    status: ROOM_STATUS_TO_WIRE[row.status],
    capacity: row.capacity,
    note: row.note,
    departmentId: row.departmentId,
    hospitalDepartmentId: row.hospitalDepartmentId,
  };
}

function toResourceView(row: ResourceRow) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    location: row.location,
    quantity: row.quantity,
    reorderLevel: row.reorderLevel,
    // Computed, always — the stored column is an index aid and is never
    // the answer a client receives.
    status: resourceStatus(row.quantity, row.reorderLevel),
  };
}
