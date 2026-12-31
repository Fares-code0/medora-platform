/**
 * The full insurance number (#410, OD-001).
 *
 * Everywhere else the number is masked (`maskPolicyNumber`). It leaves whole
 * from two places, each a request of its own:
 *
 * - **Staff**, holding `patients.insurance.view_full` and passing the same
 *   patient check as a chart, which only a doctor can. No role is seeded with
 *   the permission; who receives it is still to be decided (#410).
 * - **The patient**, for their own number, after re-entering their password
 *   in the same request.
 *
 * The number is read and the audit row is written in one transaction, by the
 * writer that throws. If the row cannot be written the answer is 503
 * `audit_unavailable` and the number is not returned.
 *
 * The routes are not `@Idempotent()`: a stored replay would keep the number in
 * the idempotency table.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { TransactionalAuditWriter } from '../../../shared/audit';
import { PatientScopeService, principalOf, ReauthenticationPort } from '../../../shared/authz';
import type { InsuranceNumberView } from '../dto/patient-account-link.dto';
import type { RevealIdentityInput } from '../dto/patient.schema';
import { PatientAccountLinkRepository } from '../repositories/patient-account-link.repository';

import { assertPatientRole } from './patient-account-link.service';

@Injectable()
export class InsuranceRevealService {
  constructor(
    private readonly links: PatientAccountLinkRepository,
    private readonly scope: PatientScopeService,
    private readonly audit: TransactionalAuditWriter,
    private readonly reauth: ReauthenticationPort,
  ) {}

  /**
   * `POST /patients/:patientId/insurance/reveal`. The reach check runs first
   * and for every holder: another hospital's patient and an unknown id are the
   * same 404. As for an identity reveal, the category is recorded and the
   * free-text reason is not, because it can name the patient.
   */
  async forStaff(
    user: AuthenticatedUser,
    publicId: string,
    input: RevealIdentityInput,
  ): Promise<InsuranceNumberView> {
    const reach = await this.scope.reachAt(principalOf(user), publicId);
    return this.reveal(user, reach.patientId, reach.hospitalId, input.category);
  }

  /** `POST /me/insurance/reveal`. 401 / 429 from the password check, as on every step-up. */
  async forPatient(user: AuthenticatedUser, password: string): Promise<InsuranceNumberView> {
    assertPatientRole(user);
    const own = await this.links.ownRecordId(user.id);
    if (own === null) {
      throw AppException.conflict(
        'This account is not linked to a patient record yet',
        'patient_not_linked',
      );
    }
    await this.reauth.verify(user, password);
    return this.reveal(user, own, null, 'self-access');
  }

  private async reveal(
    user: AuthenticatedUser,
    patientId: string,
    hospitalId: string | null,
    category: string,
  ): Promise<InsuranceNumberView> {
    const revealedAt = new Date();
    const policyNumber = await this.links.revealInsuranceWithin(patientId, (tx, patientPublicId) =>
      this.audit.recordWithin(tx, {
        action: 'patient_insurance.reveal',
        actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
        entityType: 'patient',
        entityId: patientPublicId,
        hospitalId,
        occurredAt: revealedAt,
        metadata: { category },
      }),
    );
    if (policyNumber === null) throw AppException.notFound('No insurance on file');

    return { policyNumber, revealedAt: revealedAt.toISOString() };
  }
}
