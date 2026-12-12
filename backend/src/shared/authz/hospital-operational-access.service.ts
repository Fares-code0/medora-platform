/**
 * The D-02 access pattern for hospital-owned operational data (ADR-061 §10
 * item 40, #56, #283): a Platform Admin may read it across hospitals, audited
 * metadata-only; only the owning Hospital Admin may write it.
 *
 * | Caller | Read | Write |
 * | --- | --- | --- |
 * | Hospital Admin of H | H only, never audited | H only |
 * | Platform Admin | any hospital (or all), audited as `hospital.operations_view` | 403 — read does not imply write |
 * | any other administrator | 403 | 403 |
 *
 * One place owns the three things the four call sites used to copy:
 *
 * - the audit event (action, entity type, `{ resource, scope }` metadata, the
 *   `hospitalId` kept off the row when the hospital is unknown because
 *   `audit_events.hospital_id` references `hospitals` and an unknown id would
 *   void the write);
 * - the hospital-existence check behind that FK safety;
 * - the write refusal (the caller's own hospital, or 403).
 *
 * What stays with each caller is deliberately a parameter, not a divergence
 * to be hidden: whether an unknown hospital is a 404 or an audited empty read
 * (`onUnknown`), and what a Hospital Admin naming another hospital gets (403
 * from `readInHospital`, an empty filter from `readFilter`).
 */

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../audit';
import { PrismaService } from '../database';
import { AdminScopeService, type AdminScope } from './admin-scope.service';

type Actor = Pick<AuthenticatedUser, 'id' | 'role' | 'sessionId'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The hospital filter of a list read, or "selects nothing". */
export type HospitalReadFilter =
  | { readonly kind: 'hospital'; readonly hospitalId: string | null }
  | { readonly kind: 'empty' };

/** What a path-scoped read does when the hospital in the path does not exist. */
export type UnknownHospital =
  /** 404 `Hospital not found`, nothing audited. */
  | 'not_found'
  /** Audited without the foreign key (`unknown_hospital`); the read goes on and finds nothing. */
  | 'audit';

@Injectable()
export class HospitalOperationalAccess {
  constructor(
    private readonly scopes: AdminScopeService,
    private readonly prisma: PrismaService,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
  ) {}

  /**
   * A read of one hospital named by the route: 403 unless the caller is that
   * hospital's Hospital Admin or a Platform Admin, then — for a Platform
   * Admin only — the audited cross-hospital read.
   *
   * `onUnknown: 'not_found'` requires the hospital to exist (404) for every
   * caller, before anything is audited; `'audit'` leaves an unknown hospital
   * to the caller's query and records it as `unknown_hospital`.
   */
  async readInHospital(
    actor: Actor,
    hospitalId: string,
    entityType: string,
    onUnknown: UnknownHospital,
  ): Promise<AdminScope> {
    const scope = await this.scopes.requireHospital(actor, hospitalId);
    if (onUnknown === 'not_found') {
      if (!(await this.hospitalExists(hospitalId))) throw AppException.notFound('Hospital not found');
      if (scope.kind === 'platform') await this.record(actor, entityType, hospitalId, hospitalId, true);
    } else if (scope.kind === 'platform') {
      await this.auditPlatformRead(actor, hospitalId, entityType);
    }
    return scope;
  }

  /**
   * The hospital a list read is confined to, from the caller's server-side
   * scope and an optional `hospitalId` filter that only ever narrows:
   *
   * - Hospital Admin: its own hospital; a filter naming another selects
   *   nothing (`empty`), never that hospital's rows, and is not a 403.
   * - Platform Admin: every hospital (`null`) or the one named; audited. An
   *   unknown hospital selects nothing and is still audited.
   * - any other administrator: 403.
   */
  async readFilter(
    actor: Actor,
    requestedHospitalId: string | undefined,
    entityType: string,
  ): Promise<HospitalReadFilter> {
    const scope = await this.scopes.scopeOf(actor);

    if (scope.kind === 'hospital') {
      return requestedHospitalId === undefined || requestedHospitalId === scope.hospitalId
        ? { kind: 'hospital', hospitalId: scope.hospitalId }
        : { kind: 'empty' };
    }
    if (scope.kind !== 'platform') throw AppException.forbidden();

    const hospitalId = requestedHospitalId ?? null;
    const known = await this.auditPlatformRead(actor, hospitalId, entityType);
    return known ? { kind: 'hospital', hospitalId } : { kind: 'empty' };
  }

  /**
   * Records a Platform Admin's cross-hospital read, metadata only: never a
   * row's content and never a search term. `hospitalId === null` is a read of
   * every hospital. Returns whether the hospital is known (always true for
   * `null`); an unknown id is kept as the entity id but not on the row's
   * `hospitalId`, which references `hospitals`.
   *
   * The caller must already have established that the actor is a Platform
   * Admin; this does not check.
   */
  async auditPlatformRead(actor: Actor, hospitalId: string | null, entityType: string): Promise<boolean> {
    const known = hospitalId === null || (await this.hospitalExists(hospitalId));
    await this.record(actor, entityType, hospitalId, hospitalId ?? 'all', known);
    return known;
  }

  /**
   * The hospital a write acts on: the caller's own, as its Hospital Admin
   * (403 for a Platform Admin, an administrator without scope, or — when
   * `hospitalId` is given — another hospital's admin). Never a client-supplied
   * hospital: without `hospitalId` the answer is the server-side assignment.
   */
  async writeHospital(actor: Actor, hospitalId?: string): Promise<string> {
    if (hospitalId === undefined) return this.scopes.requireHospitalAdmin(actor);
    await this.scopes.requireHospitalAdminOf(actor, hospitalId);
    return hospitalId;
  }

  /** Whether a live hospital row exists. A non-UUID is never a hospital (and never reaches the column). */
  async hospitalExists(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    return (await this.prisma.db.hospital.count({ where: { id } })) > 0;
  }

  private async record(
    actor: Actor,
    entityType: string,
    hospitalId: string | null,
    entityId: string,
    known: boolean,
  ): Promise<void> {
    await this.audit.record({
      action: 'hospital.operations_view',
      actor: { userId: actor.id, role: actor.role, sessionId: actor.sessionId },
      entityType,
      entityId,
      hospitalId: known ? hospitalId : null,
      metadata: {
        resource: entityType,
        scope: hospitalId === null ? 'all_hospitals' : known ? 'one_hospital' : 'unknown_hospital',
      },
    });
  }
}
