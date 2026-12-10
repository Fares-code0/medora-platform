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

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { AdminScopeService } from '../../../shared/authz';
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
  type DepartmentRow,
  type ResourceRow,
  type RoomRow,
  type StaffRow,
} from '../repositories/directory.repository';

/** A list filter that excludes every row the caller may see. */
const EMPTY = Symbol('empty');

@Injectable()
export class DirectoryService {
  constructor(
    private readonly directory: DirectoryRepository,
    private readonly scopes: AdminScopeService,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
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
      await this.directory.createStaff({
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
    );
  }

  async updateStaff(id: string, body: StaffPatchBody) {
    if (body.departmentId !== undefined) await this.requireDepartment(body.departmentId);

    const row = await this.directory.updateStaff(id, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.role === undefined ? {} : { role: STAFF_ROLE_FROM_WIRE[body.role]! }),
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.departmentId === undefined ? {} : { departmentId: body.departmentId }),
      ...(body.status === undefined ? {} : { status: PRESENCE_FROM_WIRE[body.status]! }),
      ...(body.phone === undefined ? {} : { phone: body.phone }),
      ...(body.email === undefined ? {} : { email: body.email }),
      ...(body.workingHours === undefined ? {} : { workingHours: body.workingHours }),
      ...(body.permissions === undefined ? {} : { permissions: body.permissions }),
    });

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
    return toDepartmentView(
      await this.directory.createDepartment({
        name: body.name,
        ...(body.description === undefined ? {} : { description: body.description }),
        status: ACTIVE_STATUS_FROM_WIRE[body.status]!,
        ...(body.headStaffId === null ? {} : { headStaffId: body.headStaffId }),
      }),
    );
  }

  async updateDepartment(id: string, body: DepartmentPatchBody) {
    const row = await this.directory.updateDepartment(id, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.status === undefined ? {} : { status: ACTIVE_STATUS_FROM_WIRE[body.status]! }),
      ...(body.headStaffId === undefined ? {} : { headStaffId: body.headStaffId }),
    });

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
   */

  async listRooms(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const hospitalId = await this.readScope(actor, query, 'room');
    if (hospitalId === EMPTY) return [];

    return (await this.directory.listRooms(hospitalId)).map(toRoomView);
  }

  async createRoom(actor: AuthenticatedUser, body: RoomBody) {
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);
    await this.requireDepartment(body.departmentId);

    return toRoomView(
      await roomNameConflict(() =>
        this.directory.createRoom({
          hospitalId,
          name: body.name,
          kind: ROOM_KIND_FROM_WIRE[body.kind]!,
          status: ROOM_STATUS_FROM_WIRE[body.status]!,
          capacity: body.capacity,
          ...(body.note === undefined ? {} : { note: body.note }),
          departmentId: body.departmentId,
        }),
      ),
    );
  }

  async updateRoom(actor: AuthenticatedUser, id: string, body: RoomPatchBody) {
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);
    if (body.departmentId !== undefined) await this.requireDepartment(body.departmentId);

    const row = await roomNameConflict(() =>
      this.directory.updateRoom(id, hospitalId, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.kind === undefined ? {} : { kind: ROOM_KIND_FROM_WIRE[body.kind]! }),
        ...(body.status === undefined ? {} : { status: ROOM_STATUS_FROM_WIRE[body.status]! }),
        ...(body.capacity === undefined ? {} : { capacity: body.capacity }),
        ...(body.note === undefined ? {} : { note: body.note }),
        ...(body.departmentId === undefined ? {} : { departmentId: body.departmentId }),
      }),
    );

    if (row === null) throw AppException.notFound('Room not found');

    return toRoomView(row);
  }

  async deleteRoom(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);

    if ((await this.directory.softDeleteRoom(id, hospitalId)) === 0) {
      throw AppException.notFound('Room not found');
    }
  }

  /* ── Resources ─────────────────────────────────────────────── */

  async listResources(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const hospitalId = await this.readScope(actor, query, 'resource');
    if (hospitalId === EMPTY) return [];

    return (await this.directory.listResources(hospitalId)).map(toResourceView);
  }

  async createResource(actor: AuthenticatedUser, body: ResourceBody) {
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);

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
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);
    const existing = await this.directory.resourceById(id, hospitalId);

    if (existing === null) throw AppException.notFound('Resource not found');

    const quantity = body.quantity ?? existing.quantity;
    const reorderLevel = body.reorderLevel ?? existing.reorderLevel;

    const row = await this.directory.updateResource(id, hospitalId, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.category === undefined ? {} : { category: body.category }),
      ...(body.location === undefined ? {} : { location: body.location }),
      quantity,
      reorderLevel,
      status: storedStatus(quantity, reorderLevel),
    });

    if (row === null) throw AppException.notFound('Resource not found');

    return toResourceView(row);
  }

  async deleteResource(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);

    if ((await this.directory.softDeleteResource(id, hospitalId)) === 0) {
      throw AppException.notFound('Resource not found');
    }
  }

  /**
   * The hospital a room/resource list is confined to, from the caller's
   * server-side scope:
   *
   * - Hospital Admin: its own hospital. A `hospitalId` filter only narrows,
   *   so one naming another hospital selects nothing (`EMPTY`) — never that
   *   hospital's rows.
   * - Platform Admin: every hospital (`null`), or the one the filter names.
   *   A cross-hospital read is permitted and audited (D-02), metadata only.
   * - anyone else: 403 (the guard has already refused them).
   */
  private async readScope(
    actor: AuthenticatedUser,
    query: OperationalListQuery,
    entityType: 'room' | 'resource',
  ): Promise<string | null | typeof EMPTY> {
    const scope = await this.scopes.scopeOf(actor);

    if (scope.kind === 'hospital') {
      return query.hospitalId === undefined || query.hospitalId === scope.hospitalId
        ? scope.hospitalId
        : EMPTY;
    }
    if (scope.kind !== 'platform') throw AppException.forbidden();

    const hospitalId = query.hospitalId ?? null;
    // An unknown hospital lists nothing, and is still audited: the audit row
    // keeps the requested id as `entityId` but not as `hospitalId`, which
    // references `hospitals` (an unknown id would void the audit write).
    const known = hospitalId === null || (await this.directory.hospitalExists(hospitalId)) > 0;
    await this.audit.record({
      action: 'hospital.operations_view',
      actor: { userId: actor.id, role: actor.role, sessionId: actor.sessionId },
      entityType,
      entityId: hospitalId ?? 'all',
      hospitalId: known ? hospitalId : null,
      metadata: {
        resource: entityType,
        scope: hospitalId === null ? 'all_hospitals' : known ? 'one_hospital' : 'unknown_hospital',
      },
    });

    return known ? hospitalId : EMPTY;
  }

  private async requireDepartment(id: string): Promise<void> {
    if ((await this.directory.departmentExists(id)) === 0) {
      throw AppException.validation(
        { departmentId: ['No such department'] },
        'No such department',
      );
    }
  }
}

/**
 * A room name is unique within its hospital (`rooms_hospital_name_key`): a
 * duplicate is a 409, never a 500 — the same mapping the hospital
 * organisation routes use (`orConflict`). The same name at another hospital
 * is free.
 */
async function roomNameConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw AppException.conflict('A room with that name already exists at this hospital');
    }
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
