/**
 * `ROLE_REPOSITORY` against the real tables (RM M7.1, M5.1, M5.2).
 *
 * Replaces `SeededRoleRepository`, which served the catalogue's own
 * constants because there were no `roles`, `role_permissions` or
 * `user_permissions` rows to read. There are now, so this reads them.
 *
 * ## Codes, not ids, all the way out
 *
 * Every method speaks role and permission **codes**. The uuids stay
 * inside this file. The resolver works against the capability union and
 * the matrix, both of which are keyed by code, and a uuid escaping into
 * that layer would be a value nothing else can interpret.
 *
 * ## `currentMatrix` returns `unknown`, deliberately
 *
 * The port types it that way and `normalizeMatrix` repairs whatever
 * arrives. That is not defensive habit: the `permissions` table is
 * administrator-editable from M7.4 onward, so a code that is not in the
 * 23-capability union can genuinely appear in it. Normalising at the
 * boundary means the resolver never has to think about that, and a bad
 * row degrades to "that capability is not granted" rather than to a
 * token advertising something no guard can check.
 */

import { Injectable } from '@nestjs/common';

import { PrismaService } from '../database';
import { handOverPolicySlices, POLICY_SLICES, type StoredPolicySlices } from '../platform-policy/guard-policy-rows';
import { Prisma } from '../../generated/prisma/client';
import { type DoctorPracticeStatus, DoctorVerificationStatus } from '../../generated/prisma/enums';
import type {
  PermissionOverrides,
  RoleRepository,
  Standing,
  StandingKind,
} from './authz.types';
import { type DoctorStaffing, readDoctorStaffing } from './doctor-staffing';
import { ACTIVE_HOSPITAL_FILTER, CLINICAL_PRACTICE_STATUSES } from './prisma-hospital-context.repository';
import { isPermission, type Permission } from './permission-catalogue';

/**
 * A `role_permissions` row as `currentMatrix` must treat it: the generated
 * type says the relations are never null, which holds for the foreign key
 * but not for a read that races a delete.
 */
/** One row of `doctorStanding`'s read: the doctor, joined to one employment (or none). */
interface DoctorStandingRow {
  readonly deletedAt: Date | null;
  readonly verificationStatus: string;
  readonly practiceStatus: string;
  readonly endedAt: Date | null;
  readonly recent: boolean | null;
  readonly hospitalId: string | null;
  readonly hospitalName: string | null;
  readonly hospitalStatus: string | null;
  readonly hospitalDeletedAt: Date | null;
  /** Only when the guard asks: the policy slices, the same on every row. */
  readonly policySlices?: StoredPolicySlices | null;
}

interface MatrixRow {
  readonly role: { readonly code: string } | null;
  readonly permission: { readonly code: string } | null;
}

@Injectable()
export class PrismaRoleRepository implements RoleRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The stored matrix as `{ roleCode: [permissionCode, …] }`.
   *
   * One query rather than one per role: the whole grid is five or six
   * rows by twenty-three columns, and this runs on a cache miss, so a
   * round trip per role would be six round trips to rebuild something
   * that fits in a few kilobytes.
   */
  async currentMatrix(): Promise<unknown> {
    const rows = await this.prisma.db.rolePermission.findMany({
      select: {
        role: { select: { code: true } },
        permission: { select: { code: true } },
      },
    });

    const matrix: Record<string, Permission[]> = {};
    for (const row of rows as readonly MatrixRow[]) {
      // A grant whose role or permission was deleted *during* this read.
      // The relations load in a second query, so a role removed between
      // the two (a custom role deleted; its grants cascade) comes back
      // null despite the foreign key. The grant no longer exists, so it
      // contributes nothing — dereferencing it answered 500 for whichever
      // request happened to miss the cache at that moment. Shared-cache
      // invalidation makes such read-throughs routine, not rare.
      if (row.role === null || row.permission === null) continue;
      // Unknown codes are dropped here rather than passed on. See the
      // header: the table is editable and the union is not.
      if (!isPermission(row.permission.code)) continue;
      (matrix[row.role.code] ??= []).push(row.permission.code);
    }

    return matrix;
  }

  /**
   * One user's overrides (DB §A5, API §15.5).
   *
   * `user_permissions.allowed` is a boolean rather than a presence flag
   * precisely so a row can *remove* a capability the role grants, which
   * is why this splits into two lists rather than one.
   */
  async overridesFor(userId: string): Promise<PermissionOverrides> {
    const rows = await this.prisma.db.userPermission.findMany({
      where: { userId },
      select: { allowed: true, permission: { select: { code: true } } },
    });

    const granted: Permission[] = [];
    const revoked: Permission[] = [];

    for (const row of rows) {
      if (!isPermission(row.permission.code)) continue;
      (row.allowed ? granted : revoked).push(row.permission.code);
    }

    return { granted, revoked };
  }

  /**
   * Every user holding a role — what `forgetRole` invalidates after a
   * matrix edit (API §15.3).
   *
   * Soft-deleted users are excluded by the middleware of M4.2, so a
   * departed account does not keep a cache entry alive.
   */
  async baseRoleCodeOf(roleCode: string): Promise<string | null> {
    const row = await this.prisma.db.role.findUnique({
      where: { code: roleCode },
      select: { baseRole: { select: { code: true } } },
    });

    return row?.baseRole?.code ?? null;
  }

  async userIdsWithRole(roleCode: string): Promise<readonly string[]> {
    const rows = await this.prisma.db.user.findMany({
      where: { role: { code: roleCode } },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  /** See `RoleRepository.standingOf`. Two indexed reads at most. */
  async standingOf(userId: string, kind: StandingKind, hospitalId?: string): Promise<Standing> {
    return kind === 'doctor' ? this.doctorStanding(userId, hospitalId) : this.staffStanding(userId, hospitalId);
  }

  /** See `RoleRepository.roleHospitalOf`. */
  async roleHospitalOf(roleCode: string): Promise<string | null> {
    const row = await this.prisma.db.role.findUnique({ where: { code: roleCode }, select: { hospitalId: true } });
    return row?.hospitalId ?? null;
  }

  /**
   * One statement (#175). This runs on every clinical request (the F-09
   * standing check), and the same read written as a nested Prisma select
   * is three statements — the doctor, then the employments, then their
   * hospitals — each a round trip, and under tenant context each its own
   * `BEGIN` / `set_config` / `COMMIT`. The rows and the decision below are
   * the same: the doctor whatever its `deleted_at` (`findUnique` is not
   * soft-delete filtered, so the check is explicit), and their two latest
   * employments by `started_at`, newest first, each with its hospital.
   *
   * Any other open employment is read too, marked not `recent`: standing
   * ignores it, but the guard's hospital context, answered from this same
   * read (`doctor-staffing.ts`), must see every open one.
   *
   * The two doctor enums are stored under lower-case labels (`@map`), and
   * `upper()` turns a label back into the Prisma enum name the checks below
   * compare against. A label that ever stopped following that convention
   * would compare unequal to `VERIFIED` / `ACTIVE` / `VACATION` and so fail
   * closed (restricted), never open; the standing e2e suites
   * would see every clinical doctor refused.
   *
   * In the guard it also returns the platform policy slices, which the
   * maintenance guard needs next (`guard-policy-rows.ts`). The subquery is
   * uncorrelated, so PostgreSQL runs it once, and `platform_settings` keeps
   * its own Row-Level Security policies and signature check. If those rows
   * cannot be read the statement fails and the request is refused. Sign-in
   * asks outside the guard and does not read them, so it does not depend on
   * them here.
   */
  private async doctorStaffing(userId: string, withPolicy: boolean): Promise<DoctorStaffing | null> {
    const policySlices = withPolicy
      ? Prisma.sql`, (SELECT jsonb_object_agg(s.key, s.value)
                 FROM platform_settings s
                WHERE s.key IN (${Prisma.join([...POLICY_SLICES])})) AS "policySlices"`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<DoctorStandingRow[]>`
      SELECT d.deleted_at AS "deletedAt",
             upper(d.verification_status::text) AS "verificationStatus",
             upper(d.practice_status::text) AS "practiceStatus",
             e.ended_at AS "endedAt",
             e.recency <= 2 AS "recent",
             e.hospital_id::text AS "hospitalId",
             h.name AS "hospitalName",
             h.status::text AS "hospitalStatus",
             h.deleted_at AS "hospitalDeletedAt"${policySlices}
        FROM doctors d
        LEFT JOIN LATERAL (
          SELECT ended_at, hospital_id, started_at,
                 row_number() OVER (ORDER BY started_at DESC) AS recency
            FROM doctor_employments
           WHERE doctor_id = d.id
        ) e ON e.recency <= 2 OR e.ended_at IS NULL
        LEFT JOIN hospitals h ON h.id = e.hospital_id
       WHERE d.user_id = ${userId}::uuid
       ORDER BY e.started_at DESC`;
    const first = rows[0];
    if (first === undefined) return null;
    if (withPolicy) handOverPolicySlices(first.policySlices ?? {});
    return {
      deletedAt: first.deletedAt,
      verificationStatus: first.verificationStatus,
      practiceStatus: first.practiceStatus as DoctorPracticeStatus,
      employments: rows
        .filter((row): row is DoctorStandingRow & { hospitalId: string } => row.hospitalId !== null)
        .map((row) => ({
          endedAt: row.endedAt,
          recent: row.recent === true,
          hospitalId: row.hospitalId,
          hospital: {
            name: row.hospitalName ?? '',
            status: row.hospitalStatus ?? '',
            deletedAt: row.hospitalDeletedAt,
          },
        })),
    };
  }

  private async doctorStanding(userId: string, hospitalId?: string): Promise<Standing> {
    const doctor = await readDoctorStaffing(userId, (inGuard) => this.doctorStaffing(userId, inGuard));
    if (doctor === null || doctor.deletedAt !== null) return 'restricted';

    const recent = doctor.employments.filter((employment) => employment.recent);
    const active = recent.find((employment) => employment.endedAt === null);
    // Ever employed and nothing active: terminated (§2.6). Never employed
    // follows the unverified policy instead — restricted, not terminated.
    if (active === undefined) return recent.length > 0 ? 'terminated' : 'restricted';

    const hospitalActive =
      active.hospital.status === ACTIVE_HOSPITAL_FILTER.status && active.hospital.deletedAt === null;
    // A hospital-bound custom role (F-17): only at its own hospital.
    const atRoleHospital = hospitalId === undefined || active.hospitalId === hospitalId;
    const clinical =
      hospitalActive &&
      atRoleHospital &&
      doctor.verificationStatus === DoctorVerificationStatus.VERIFIED &&
      CLINICAL_PRACTICE_STATUSES.includes(doctor.practiceStatus);

    return clinical ? 'clinical' : 'restricted';
  }

  private async staffStanding(userId: string, hospitalId?: string): Promise<Standing> {
    const affiliations = await this.prisma.db.hospitalStaffAffiliation.findMany({
      where: { staff: { is: { userId, deletedAt: null } } },
      select: { endedAt: true, hospitalId: true, hospital: { select: { status: true, deletedAt: true } } },
      orderBy: { startedAt: 'desc' },
      take: 2,
    });
    const active = affiliations.find((affiliation) => affiliation.endedAt === null);
    if (active === undefined) return affiliations.length > 0 ? 'terminated' : 'restricted';

    return active.hospital.status === ACTIVE_HOSPITAL_FILTER.status &&
      active.hospital.deletedAt === null &&
      (hospitalId === undefined || active.hospitalId === hospitalId)
      ? 'clinical'
      : 'restricted';
  }
}
