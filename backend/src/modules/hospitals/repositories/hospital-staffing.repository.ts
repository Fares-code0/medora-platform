/**
 * Persistence for the hospital staffing lifecycle (multi-hospital §2.3–§2.6).
 *
 * Every write that changes what an account may do runs in one transaction
 * with the two consequences the approved decision requires:
 *
 * - `users.authz_version` is incremented, so every cached effective set is
 *   stale on the account's next request (ADR-046 rules 5–6);
 * - when access is *removed or moved* (termination, transfer, an
 *   administrative scope granted or withdrawn), every live session and
 *   refresh token is revoked in the same transaction, so no token minted
 *   under the old standing survives the change (§2.6, §2.10).
 *
 * Nothing is deleted: an employment, affiliation or assignment ends with a
 * timestamp and history is preserved.
 */

import { Inject, Injectable } from '@nestjs/common';

import { AppException } from '../../../common/errors/app.exception';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService, runAsSystemWithin } from '../../../shared/database';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import type { ListAdminsQuery, ListStaffingQuery } from '../dto/hospital-staffing.schema';

type Tx = Prisma.TransactionClient;

export interface DoctorRow {
  readonly id: string;
  readonly userId: string;
  readonly deletedAt: Date | null;
  readonly roleCode: string;
}

export interface EmploymentRow {
  readonly id: string;
  readonly doctorId: string;
  readonly hospitalId: string;
  readonly endedAt: Date | null;
  readonly userId: string;
}

/** One employment in a doctor's history (OD-12, ported from PR #63). */
export interface EmploymentHistoryRow {
  readonly id: string;
  readonly doctorId: string;
  readonly hospitalId: string;
  readonly hospitalName: string;
  readonly hospitalDepartmentId: string | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

export interface AffiliationRow {
  readonly id: string;
  readonly staffId: string;
  readonly hospitalId: string;
  readonly endedAt: Date | null;
  readonly userId: string | null;
}

/**
 * The controlled access a staffing change ended (audit XH-03): the
 * requester's grants and information requests revoked in the same
 * transaction, with the hospital each one targeted (for its audit row).
 */
export interface RevokedControlledAccess {
  readonly grants: readonly { readonly id: string; readonly hospitalId: string }[];
  readonly requests: readonly { readonly id: string; readonly hospitalId: string }[];
}

/** Writes the revocations' audit rows on the staffing transaction. */
export type RevocationAudit = (tx: Tx, revoked: RevokedControlledAccess) => Promise<void>;

export interface AdminUserRow {
  readonly id: string;
  readonly publicId: string;
  readonly roleCode: string;
  readonly status: string;
}

/** One row of a hospital's employment list (#200). */
export interface HospitalEmploymentListRow {
  readonly id: string;
  readonly doctorId: string;
  readonly doctorName: string;
  readonly department: { readonly id: string; readonly name: string } | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

/** One row of a hospital's staff-affiliation list (#200). */
export interface HospitalAffiliationListRow {
  readonly id: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly staffRole: string;
  readonly department: { readonly id: string; readonly name: string } | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

/** One row of a hospital's administrator list (#200). */
export interface HospitalAdminListRow {
  readonly userPublicId: string;
  readonly displayName: string;
  readonly grantedAt: Date;
  readonly revokedAt: Date | null;
}

/** One Platform Admin grant (#288). */
export interface PlatformAdminListRow {
  readonly userPublicId: string;
  readonly displayName: string;
  readonly grantedAt: Date;
  readonly revokedAt: Date | null;
  readonly active: boolean;
}

/** `active` → no end date; `ended` → has one; `all` → no filter. */
function endedFilter(status: 'active' | 'ended' | 'all'): { endedAt?: null | { not: null } } {
  if (status === 'active') return { endedAt: null };
  if (status === 'ended') return { endedAt: { not: null } };
  return {};
}

@Injectable()
export class HospitalStaffingRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  /**
   * A hospital's doctor employments, newest first (`startedAt` desc, `id`
   * asc as the tiebreak so pages never overlap). Explicit `select`: the
   * doctor's display name and department only.
   */
  async employmentsAt(
    hospitalId: string,
    query: ListStaffingQuery,
  ): Promise<{ items: HospitalEmploymentListRow[]; totalItems: number }> {
    const where: Prisma.DoctorEmploymentWhereInput = {
      hospitalId,
      ...endedFilter(query.status),
      // A soft-deleted doctor is gone from the roster, as from the write routes.
      doctor: {
        is: {
          deletedAt: null,
          ...(query.q === undefined ? {} : { fullName: { contains: query.q, mode: 'insensitive' } }),
        },
      },
    };
    const [rows, totalItems] = await Promise.all([
      this.prisma.db.doctorEmployment.findMany({
        where,
        select: {
          id: true,
          doctorId: true,
          startedAt: true,
          endedAt: true,
          doctor: { select: { fullName: true } },
          department: { select: { id: true, name: true } },
        },
        orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.doctorEmployment.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        doctorId: row.doctorId,
        doctorName: row.doctor.fullName,
        department: row.department,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
      })),
      totalItems,
    };
  }

  /** A hospital's staff affiliations; same order and paging as `employmentsAt`. */
  async affiliationsAt(
    hospitalId: string,
    query: ListStaffingQuery,
  ): Promise<{ items: HospitalAffiliationListRow[]; totalItems: number }> {
    const where: Prisma.HospitalStaffAffiliationWhereInput = {
      hospitalId,
      ...endedFilter(query.status),
      // `staff()` refuses a soft-deleted member, so the list never offers one.
      staff: {
        is: {
          deletedAt: null,
          ...(query.q === undefined ? {} : { name: { contains: query.q, mode: 'insensitive' } }),
        },
      },
    };
    const [rows, totalItems] = await Promise.all([
      this.prisma.db.hospitalStaffAffiliation.findMany({
        where,
        select: {
          id: true,
          staffId: true,
          startedAt: true,
          endedAt: true,
          staff: { select: { name: true, role: true } },
          department: { select: { id: true, name: true } },
        },
        orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.hospitalStaffAffiliation.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        staffId: row.staffId,
        staffName: row.staff.name,
        staffRole: row.staff.role,
        department: row.department,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
      })),
      totalItems,
    };
  }

  /**
   * A hospital's Hospital Admin assignments (role `admin`), newest grant
   * first (`grantedAt` desc, `id` asc).
   */
  async adminsAt(
    hospitalId: string,
    query: ListAdminsQuery,
  ): Promise<{ items: HospitalAdminListRow[]; totalItems: number }> {
    const where: Prisma.HospitalRoleAssignmentWhereInput = {
      hospitalId,
      role: { is: { code: 'admin' } },
      ...(query.status === 'active' ? { revokedAt: null } : {}),
      ...(query.status === 'revoked' ? { revokedAt: { not: null } } : {}),
      // The revoke route resolves the user with `deletedAt: null`; match it.
      user: {
        is: {
          deletedAt: null,
          ...(query.q === undefined ? {} : { displayName: { contains: query.q, mode: 'insensitive' } }),
        },
      },
    };
    const [rows, totalItems] = await Promise.all([
      this.prisma.db.hospitalRoleAssignment.findMany({
        where,
        select: {
          id: true,
          grantedAt: true,
          revokedAt: true,
          user: { select: { publicId: true, displayName: true } },
        },
        orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.hospitalRoleAssignment.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        userPublicId: row.user.publicId,
        displayName: row.user.displayName,
        grantedAt: row.grantedAt,
        revokedAt: row.revokedAt,
      })),
      totalItems,
    };
  }

  /**
   * Platform Admin grants, newest first (`grantedAt` desc, `id` asc). A grant
   * is in force under the rule the database's `platform_admin_count()` uses:
   * unrevoked, account ACTIVE and not deleted, role `admin`. `status=active`
   * filters by that same rule, so the filter and the row's `active` agree; an
   * unrevoked grant that is not in force appears only under `all`.
   */
  async platformAdmins(
    query: ListAdminsQuery,
  ): Promise<{ items: PlatformAdminListRow[]; totalItems: number }> {
    const where: Prisma.PlatformAdminGrantWhereInput = {
      ...(query.status === 'active' ? { revokedAt: null } : {}),
      ...(query.status === 'revoked' ? { revokedAt: { not: null } } : {}),
      // The revoke route resolves the user with `deletedAt: null`; match it.
      user: {
        is: {
          deletedAt: null,
          ...(query.status === 'active' ? { status: 'ACTIVE', role: { is: { code: 'admin' } } } : {}),
          ...(query.q === undefined ? {} : { displayName: { contains: query.q, mode: 'insensitive' } }),
        },
      },
    };
    const [rows, totalItems] = await Promise.all([
      this.prisma.db.platformAdminGrant.findMany({
        where,
        select: {
          grantedAt: true,
          revokedAt: true,
          user: {
            select: {
              publicId: true,
              displayName: true,
              status: true,
              role: { select: { code: true } },
            },
          },
        },
        orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.platformAdminGrant.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        userPublicId: row.user.publicId,
        displayName: row.user.displayName,
        grantedAt: row.grantedAt,
        revokedAt: row.revokedAt,
        active: row.revokedAt === null && row.user.status === 'ACTIVE' && row.user.role.code === 'admin',
      })),
      totalItems,
    };
  }

  /** The hospital, only when ACTIVE and not deleted. */
  async activeHospital(hospitalId: string): Promise<{ id: string; name: string } | null> {
    return this.prisma.db.hospital.findFirst({
      where: { id: hospitalId, status: 'ACTIVE', deletedAt: null },
      select: { id: true, name: true },
    });
  }

  async doctor(doctorId: string): Promise<DoctorRow | null> {
    const row = await this.prisma.db.doctor.findUnique({
      where: { id: doctorId },
      select: {
        id: true,
        userId: true,
        deletedAt: true,
        user: { select: { role: { select: { code: true } } } },
      },
    });
    return row === null
      ? null
      : { id: row.id, userId: row.userId, deletedAt: row.deletedAt, roleCode: row.user.role.code };
  }

  /**
   * A doctor's employments, active and ended, newest first; `hospitalId`
   * confines them to one hospital (a Hospital Admin's own), `null` lists all.
   */
  async employmentsOf(
    doctorId: string,
    hospitalId: string | null,
  ): Promise<EmploymentHistoryRow[]> {
    const rows = await this.prisma.db.doctorEmployment.findMany({
      where: { doctorId, ...(hospitalId === null ? {} : { hospitalId }) },
      select: {
        id: true,
        doctorId: true,
        hospitalId: true,
        hospitalDepartmentId: true,
        startedAt: true,
        endedAt: true,
        hospital: { select: { name: true } },
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map(({ hospital, ...row }) => ({ ...row, hospitalName: hospital.name }));
  }

  async activeEmploymentOf(doctorId: string): Promise<EmploymentRow | null> {
    const row = await this.prisma.db.doctorEmployment.findFirst({
      where: { doctorId, endedAt: null },
      select: {
        id: true,
        doctorId: true,
        hospitalId: true,
        endedAt: true,
        doctor: { select: { userId: true } },
      },
    });
    return row === null ? null : { ...withoutDoctor(row), userId: row.doctor.userId };
  }

  async employment(employmentId: string): Promise<EmploymentRow | null> {
    const row = await this.prisma.db.doctorEmployment.findUnique({
      where: { id: employmentId },
      select: {
        id: true,
        doctorId: true,
        hospitalId: true,
        endedAt: true,
        doctor: { select: { userId: true } },
      },
    });
    return row === null ? null : { ...withoutDoctor(row), userId: row.doctor.userId };
  }

  async startEmployment(input: {
    doctorId: string;
    userId: string;
    hospitalId: string;
    departmentId: string | undefined;
  }): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      await requireActiveDepartment(tx, input.departmentId, input.hospitalId);
      const created = await tx.doctorEmployment.create({
        data: {
          doctorId: input.doctorId,
          hospitalId: input.hospitalId,
          hospitalDepartmentId: input.departmentId ?? null,
        },
        select: { id: true },
      });
      // Gaining a clinical context changes the effective set; nothing to revoke.
      await bump(tx, input.userId);
      return created.id;
    });
  }

  /**
   * Ends the employment, its role assignments, every session, and the
   * doctor's open controlled access (grants and information requests,
   * OD-12: "grants … requested under that employment become unusable", no
   * grace period). `audit` writes the revocations' rows on this
   * transaction, so they commit together or not at all.
   */
  async endEmployment(
    employment: EmploymentRow,
    actorId: string,
    audit: RevocationAudit,
  ): Promise<{ sessionsRevoked: number; assignmentsEnded: number; revoked: RevokedControlledAccess }> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await closeEmployment(tx, employment.id, now);
      await tx.hospitalRoleAssignment.updateMany({
        where: { sourceDoctorEmploymentId: employment.id, revokedAt: null },
        data: { revokedAt: now },
      });
      const assignmentsEnded = await endCareAt(tx, employment, now);
      await this.tellReception(tx, employment);
      const revoked = await revokeControlledAccess(tx, employment.userId, actorId, now, audit);
      await bump(tx, employment.userId);
      return { sessionsRevoked: await revokeSessions(tx, employment.userId, now), assignmentsEnded, revoked };
    });
  }

  /** Ends the current employment and starts the new one, atomically. */
  async transfer(input: {
    from: EmploymentRow;
    toHospitalId: string;
    departmentId: string | undefined;
    actorId: string;
    audit: RevocationAudit;
  }): Promise<{
    employmentId: string;
    sessionsRevoked: number;
    assignmentsEnded: number;
    revoked: RevokedControlledAccess;
  }> {
    return this.prisma.$transaction(async (tx) => {
      await requireActiveDepartment(tx, input.departmentId, input.toHospitalId);
      const now = new Date();
      await closeEmployment(tx, input.from.id, now);
      await tx.hospitalRoleAssignment.updateMany({
        where: { sourceDoctorEmploymentId: input.from.id, revokedAt: null },
        data: { revokedAt: now },
      });
      const assignmentsEnded = await endCareAt(tx, input.from, now);
      await this.tellReception(tx, input.from);
      // Access approved for the care at the hospital being left does not
      // follow the doctor to the new one (OD-12, A3; audit XH-03).
      const revoked = await revokeControlledAccess(tx, input.from.userId, input.actorId, now, input.audit);
      const created = await tx.doctorEmployment.create({
        data: {
          doctorId: input.from.doctorId,
          hospitalId: input.toHospitalId,
          hospitalDepartmentId: input.departmentId ?? null,
        },
        select: { id: true },
      });
      await bump(tx, input.from.userId);
      const sessionsRevoked = await revokeSessions(tx, input.from.userId, now);
      return { employmentId: created.id, sessionsRevoked, assignmentsEnded, revoked };
    });
  }

  /** One event per departure, in its transaction; `DoctorDepartureService` lists the appointments left. */
  private tellReception(tx: Tx, { id, hospitalId }: EmploymentRow): Promise<void> {
    return this.outbox.publishWithin(tx, {
      topic: 'hospital.doctor_departed',
      payload: { employmentId: id, hospitalId },
      dedupeKey: `hospital.doctor_departed:${id}`,
    });
  }

  async staff(staffId: string): Promise<{ id: string; userId: string | null } | null> {
    return this.prisma.db.staffMember.findFirst({
      where: { id: staffId, deletedAt: null },
      select: { id: true, userId: true },
    });
  }

  async affiliation(affiliationId: string): Promise<AffiliationRow | null> {
    const row = await this.prisma.db.hospitalStaffAffiliation.findUnique({
      where: { id: affiliationId },
      select: {
        id: true,
        staffId: true,
        hospitalId: true,
        endedAt: true,
        staff: { select: { userId: true } },
      },
    });
    return row === null
      ? null
      : {
          id: row.id,
          staffId: row.staffId,
          hospitalId: row.hospitalId,
          endedAt: row.endedAt,
          userId: row.staff.userId,
        };
  }

  async hasActiveAffiliation(staffId: string): Promise<boolean> {
    const row = await this.prisma.db.hospitalStaffAffiliation.findFirst({
      where: { staffId, endedAt: null },
      select: { id: true },
    });
    return row !== null;
  }

  async startAffiliation(input: {
    staffId: string;
    userId: string | null;
    hospitalId: string;
    departmentId: string | undefined;
  }): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      await requireActiveDepartment(tx, input.departmentId, input.hospitalId);
      const created = await tx.hospitalStaffAffiliation.create({
        data: {
          staffId: input.staffId,
          hospitalId: input.hospitalId,
          hospitalDepartmentId: input.departmentId ?? null,
        },
        select: { id: true },
      });
      if (input.userId !== null) await bump(tx, input.userId);
      return created.id;
    });
  }

  async endAffiliation(affiliation: AffiliationRow): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { count } = await tx.hospitalStaffAffiliation.updateMany({
        where: { id: affiliation.id, endedAt: null },
        data: { endedAt: now },
      });
      if (count === 0) throw AppException.conflict('The affiliation has already ended');
      await tx.hospitalRoleAssignment.updateMany({
        where: { sourceStaffAffiliationId: affiliation.id, revokedAt: null },
        data: { revokedAt: now },
      });
      if (affiliation.userId === null) return 0;
      await clearUnreadAt(tx, affiliation.userId, affiliation.hospitalId);
      await bump(tx, affiliation.userId);
      return revokeSessions(tx, affiliation.userId, now);
    });
  }

  async userByPublicId(publicId: string): Promise<AdminUserRow | null> {
    const row = await this.prisma.db.user.findFirst({
      where: { publicId, deletedAt: null },
      select: { id: true, publicId: true, status: true, role: { select: { code: true } } },
    });
    return row === null
      ? null
      : { id: row.id, publicId: row.publicId, status: row.status, roleCode: row.role.code };
  }

  async hasActivePlatformGrant(userId: string): Promise<boolean> {
    const row = await this.prisma.db.platformAdminGrant.findFirst({
      where: { userId, revokedAt: null },
      select: { id: true },
    });
    return row !== null;
  }

  async activeHospitalAdminAssignment(
    userId: string,
  ): Promise<{ id: string; hospitalId: string } | null> {
    return this.prisma.db.hospitalRoleAssignment.findFirst({
      where: { userId, revokedAt: null, role: { is: { code: 'admin' } } },
      select: { id: true, hospitalId: true },
    });
  }

  async hasAnyActiveRoleAssignment(userId: string): Promise<boolean> {
    const row = await this.prisma.db.hospitalRoleAssignment.findFirst({
      where: { userId, revokedAt: null },
      select: { id: true },
    });
    return row !== null;
  }

  async countActivePlatformAdmins(): Promise<number> {
    return this.prisma.db.platformAdminGrant.count({
      where: { revokedAt: null, user: { is: { status: 'ACTIVE', deletedAt: null } } },
    });
  }

  async assignHospitalAdmin(input: {
    userId: string;
    hospitalId: string;
    actorId: string;
  }): Promise<{ id: string; sessionsRevoked: number }> {
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.role.findUniqueOrThrow({
        where: { code: 'admin' },
        select: { id: true },
      });
      const created = await tx.hospitalRoleAssignment.create({
        data: {
          userId: input.userId,
          hospitalId: input.hospitalId,
          roleId: role.id,
          grantedBy: input.actorId,
        },
        select: { id: true },
      });
      const now = new Date();
      await bump(tx, input.userId);
      return { id: created.id, sessionsRevoked: await revokeSessions(tx, input.userId, now) };
    });
  }

  async revokeHospitalAdmin(
    { id: assignmentId, hospitalId }: { readonly id: string; readonly hospitalId: string },
    userId: string,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { count } = await tx.hospitalRoleAssignment.updateMany({
        where: { id: assignmentId, revokedAt: null },
        data: { revokedAt: now },
      });
      // Another request revoked it first: the answer a later request would get.
      if (count === 0) throw AppException.notFound('Hospital Admin assignment not found');
      await clearUnreadAt(tx, userId, hospitalId);
      await bump(tx, userId);
      return revokeSessions(tx, userId, now);
    });
  }

  async grantPlatformAdmin(input: {
    userId: string;
    actorId: string;
    reason: string;
  }): Promise<{ id: string; sessionsRevoked: number }> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.platformAdminGrant.create({
        data: { userId: input.userId, grantedBy: input.actorId, reason: input.reason },
        select: { id: true },
      });
      const now = new Date();
      await bump(tx, input.userId);
      return { id: created.id, sessionsRevoked: await revokeSessions(tx, input.userId, now) };
    });
  }

  async revokePlatformAdmin(userId: string, actorId: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await tx.platformAdminGrant.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokedBy: actorId },
      });
      await bump(tx, userId);
      return revokeSessions(tx, userId, now);
    });
  }
}

function withoutDoctor<T extends { doctor: unknown }>(row: T): Omit<T, 'doctor'> {
  const { doctor: _doctor, ...rest } = row;
  return rest;
}

/**
 * Ends an employment that is still active.
 *
 * The service checked `endedAt` before this transaction; of two overlapping
 * requests (an end and a transfer, or two ends) only one may pass here, or
 * the later one would move the recorded end and act on a closed employment.
 */
async function closeEmployment(tx: Tx, employmentId: string, now: Date): Promise<void> {
  const { count } = await tx.doctorEmployment.updateMany({
    where: { id: employmentId, endedAt: null },
    data: { endedAt: now },
  });
  if (count === 0) throw AppException.conflict('The employment has already ended');
}

/**
 * Ends the doctor's care assignments at the hospital they are leaving (audit
 * F-01): those made under the ending employment, and any other live one at
 * that hospital. An assignment is a care relationship *at a hospital*; it
 * must not outlive the doctor's employment there and keep the former
 * hospital's patients on their list. Access itself never depended on it
 * (DR-05 keys on the employment), so this closes the list, not a gate.
 *
 * `system`: a Platform Admin moves a doctor too, and Row-Level Security shows
 * them no assignment, so in their own scope this ended none. The doctor could
 * then not be given the care of the same patient at the next hospital, whose
 * critical results would have missed them (ADR-065).
 *
 * Answers how many assignments ended. Throws, and so undoes the whole change,
 * when one is still open afterwards: the former doctor would keep the patient
 * and the critical results would still go to them.
 */
export async function endCareAt(
  tx: Tx,
  employment: {
    readonly id: string;
    readonly doctorId: string;
    readonly userId: string;
    readonly hospitalId: string;
  },
  now: Date,
): Promise<number> {
  const open = {
    doctorId: employment.doctorId,
    revokedAt: null,
    OR: [{ doctorEmploymentId: employment.id }, { hospitalId: employment.hospitalId }],
  };
  const { count, left } = await runAsSystemWithin(tx, async () => {
    const ended = await tx.patientDoctorAssignment.updateMany({ where: open, data: { revokedAt: now } });
    return { count: ended.count, left: await tx.patientDoctorAssignment.count({ where: open }) };
  });
  if (left > 0) throw new Error(`${String(left)} care assignments stayed open at the hospital the doctor leaves`);
  await clearUnreadAt(tx, employment.userId, employment.hospitalId);
  return count;
}

/**
 * Someone who stops working at a hospital can no longer open its
 * conversations, neither those with patients (#203) nor those with colleagues
 * (OD-12), so what was unread there must not stay on their badge. `system`:
 * the staffing caller is a party to none of them.
 */
async function clearUnreadAt(tx: Tx, userId: string, hospitalId: string): Promise<void> {
  await runAsSystemWithin(tx, () =>
    tx.conversationParticipant.updateMany({
      where: {
        userId,
        unreadCount: { gt: 0 },
        conversation: {
          is: { OR: [{ withPatient: true, hospitalId }, { withPatient: false, staffHospitalId: hospitalId }] },
        },
      },
      data: { unreadCount: 0 },
    }),
  );
}

/**
 * Revokes every open grant (PENDING / ACTIVE) and information request
 * (PENDING / APPROVED) the user requested, with the same column effect as
 * the requester's own revoke routes (`ControlledAccessRepository.revokeGrant`
 * / `revokeRequest`), and writes their audit rows on `tx` (audit XH-03).
 *
 * ## Why these statements run under `system` scope
 *
 * The staffing transaction runs under the caller's tenant context: a
 * Hospital Admin's own hospital, or `platform` for a transfer. The rows
 * revoked here target *other* hospitals (that is what makes them
 * cross-hospital), and the `exceptional_access_grants_tenant` /
 * `information_requests_tenant` policies expose them only to `system`, to
 * the requester, or to the target hospital — so under the caller's scope
 * the UPDATE would silently match nothing and the access would survive.
 * The revocation is a trusted consequence of a staffing change the service
 * has already authorized, keyed only on the departing user's id, and it
 * only *narrows* access; so the transaction's context is switched to a
 * signed `system` context for these statements alone (`runAsSystemWithin`,
 * the same elevation `runAsSystem` gives a reviewed lookup; D-01: the
 * adapter re-signs it, raw `set_config` of a context setting is refused)
 * and restored before the transaction continues. On an error the
 * transaction rolls back, and the transaction-local setting with it.
 */
async function revokeControlledAccess(
  tx: Tx,
  userId: string,
  actorId: string,
  now: Date,
  audit: RevocationAudit,
): Promise<RevokedControlledAccess> {
  return runAsSystemWithin(tx, async () => {
    const grants = await tx.exceptionalAccessGrant.updateManyAndReturn({
      where: { requesterUserId: userId, status: { in: ['PENDING', 'ACTIVE'] }, revokedAt: null },
      data: { status: 'REVOKED', revokedAt: now, revokedBy: actorId },
      select: { id: true, hospitalId: true },
    });
    const requests = await tx.informationRequest.updateManyAndReturn({
      where: { requesterUserId: userId, status: { in: ['PENDING', 'APPROVED'] }, revokedAt: null },
      data: { status: 'REVOKED', revokedAt: now },
      select: { id: true, targetHospitalId: true },
    });
    const revoked: RevokedControlledAccess = {
      grants,
      requests: requests.map((row) => ({ id: row.id, hospitalId: row.targetHospitalId })),
    };
    // Each row is attributed to the hospital it targeted, which the caller's
    // own scope could not append either (`audit_attribution_allowed`).
    await audit(tx, revoked);

    return revoked;
  });
}

/**
 * The department named by a new employment, transfer or affiliation: one of the
 * hospital's own, live and ACTIVE (#265 P4), or 422. Read on the writing
 * transaction with `FOR SHARE`, so a deactivation in progress is waited for and
 * seen, and one that starts later waits for this assignment. Whoever is already
 * in a department that is deactivated afterwards stays in it.
 */
async function requireActiveDepartment(
  tx: Tx,
  departmentId: string | undefined,
  hospitalId: string,
): Promise<void> {
  if (departmentId === undefined) return;
  const [row] = await tx.$queryRaw<{ active: boolean }[]>`
    SELECT status = 'active' AS active
      FROM hospital_departments
     WHERE id = ${departmentId}::uuid AND hospital_id = ${hospitalId}::uuid AND deleted_at IS NULL
       FOR SHARE`;
  if (row === undefined) {
    throw AppException.validation({ departmentId: ['The department is not part of this hospital'] });
  }
  if (!row.active) throw AppException.validation({ departmentId: ['The department is not active'] });
}

async function bump(tx: Tx, userId: string): Promise<void> {
  // eslint-disable-next-line local/soft-delete-write-where -- authzVersion bump after a role change; it must reach the account whatever its row state
  await tx.user.update({ where: { id: userId }, data: { authzVersion: { increment: 1 } } });
}

async function revokeSessions(tx: Tx, userId: string, now: Date): Promise<number> {
  const result = await tx.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  });
  return result.count;
}
