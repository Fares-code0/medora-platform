/**
 * Staff-mediated patient account linking (ADR-048; owner decision
 * 2026-11-26 resolving RA-030.1 / OQ-02) and the patient's own insurance
 * read (contract §4).
 *
 * ## Two proofs, two parties
 *
 * The **code** proves possession of the account: only someone signed in to
 * it can issue one, and it is shown once. The **in-person identity document
 * check** proves the person: staff at the desk look at a document and
 * attest that its holder is the patient on the record. Neither alone links —
 * a code without a desk is a string, and a desk without a code cannot name
 * an account. There is no email matching anywhere on this path (ADR-030):
 * an email address on a clinical record is not evidence that whoever holds
 * the account with that address is that patient.
 *
 * ## Hospital reach
 *
 * Staff link or unlink only records their own hospital holds **and** has a
 * genuine clinical relationship with (D4): a Hospital Medical Record at the
 * caller's hospital plus a doctor assignment, a completed appointment, an
 * encounter, a lab order or a prescription there
 * (`clinicalRelationshipAt`). A booking alone creates a Hospital Medical
 * Record and is not enough. Anything else, including a record that does not
 * exist, is the same 404. A Platform Admin holds no patient reach at all
 * (OD-07, §2.1) and gets the same 404.
 *
 * ## What is recorded
 *
 * `patient.account.link` / `patient.account.unlink`, in the same
 * transaction as the change, with the method and the document *type*. No
 * document number is accepted by the schema, so none can be stored.
 */

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { AUDIT_DISPATCHER, TransactionalAuditWriter, type AuditDispatcher } from '../../../shared/audit';
import { ConfigService } from '../../../config';
import { TenantContextResolver } from '../../../shared/authz';
import { isUniqueViolation, runAsSystem } from '../../../shared/database';
import type {
  AccountLinkedView,
  AccountUnlinkedView,
  PatientInsuranceView,
  PatientLinkCodeView,
  PatientLinkStatusView,
} from '../dto/patient-account-link.dto';
import type { AccountLinkInput } from '../dto/patient-account-link.schema';
import { PatientAccountLinkRepository } from '../repositories/patient-account-link.repository';
import {
  deriveLinkCodeKey,
  generateLinkCode,
  hashLinkCode,
  LINK_CODE_TTL_MS,
  normalizeLinkCode,
} from './link-code';

const PATIENT_ROLE = 'patient';
/** A digest collision on issue is astronomically unlikely; three tries is plenty. */
const ISSUE_ATTEMPTS = 3;

/** 403 `patient_only` — a `/me/*` patient route called by any other role. */
export function assertPatientRole(user: AuthenticatedUser): void {
  if (user.role !== PATIENT_ROLE) {
    throw AppException.forbidden('This route is available to patient accounts only', 'patient_only');
  }
}

/** What the contract's `policyNumberLast4` carries when the number is too short to show any of it. */
const MASKED_POLICY_NUMBER = '****';
/** Fewer characters than this and no part of the number is revealed. */
const MIN_POLICY_LENGTH_TO_REVEAL = 8;

/**
 * The `policyNumberLast4` the patient sees (audit R-23).
 *
 * The last four characters are shown only when the number has at least
 * eight, so what is hidden is never less than what is shown. A shorter
 * number (`slice(-4)` of a four-character number is the whole number) is
 * fully masked. Field name and type are unchanged: it stays a string, and
 * the patient app renders whatever arrives.
 */
export function maskPolicyNumber(policyNumber: string): string {
  const trimmed = policyNumber.trim();
  return trimmed.length >= MIN_POLICY_LENGTH_TO_REVEAL ? trimmed.slice(-4) : MASKED_POLICY_NUMBER;
}

const notFound = (): AppException => AppException.notFound('Patient not found');

/**
 * 422 `link_code_invalid` — the one answer for every code that cannot link
 * this record (D3): unknown, malformed, expired, used, held by a non-patient
 * account, an account or record that is already linked (possibly at another
 * hospital), or a record that vanished mid-request. Which of those it was is
 * in the audit row (`patient.account.link_failed`, `outcome`), never in the
 * response: a hospital's staff must not learn another hospital's linked
 * state, or whether a guessed code belongs to a live account.
 *
 * Residual: an unknown code is answered after one read, a matched-then-
 * refused code after the locking transaction, so a very precise timing
 * measurement could in principle tell them apart. That is bounded by the
 * 10 requests / minute / staff account `account_link` rate limit (D2) and
 * by the code's 40-bit space and 15-minute life; equalising it was judged
 * not worth a second locked read on every miss.
 */
const codeInvalid = (): AppException =>
  AppException.validation(
    { code: ['The code is unknown, expired or already used'] },
    'The linking code is not valid',
    'link_code_invalid',
  );

@Injectable()
export class PatientAccountLinkService {
  private readonly logger = new Logger(PatientAccountLinkService.name);

  private readonly codeKey: Buffer;

  constructor(
    private readonly links: PatientAccountLinkRepository,
    private readonly tenants: TenantContextResolver,
    private readonly ledger: TransactionalAuditWriter,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    config: ConfigService,
  ) {
    this.codeKey = deriveLinkCodeKey(config.env.LINK_CODE_HMAC_SECRET, config.env.JWT_SECRET);
  }

  /** `GET /me/patient-link`. */
  async status(user: AuthenticatedUser): Promise<PatientLinkStatusView> {
    assertPatientRole(user);
    const own = await this.links.ownRecord(user.id);
    return own === null
      ? { linked: false, patient: null }
      : { linked: true, patient: { id: own.publicId, fullName: own.fullName } };
  }

  /** `POST /me/patient-link/code` — a new code, invalidating any earlier one. */
  async issueCode(user: AuthenticatedUser): Promise<PatientLinkCodeView> {
    assertPatientRole(user);
    if ((await this.links.ownRecord(user.id)) !== null) {
      throw AppException.conflict(
        'This account is already linked to a patient record',
        'already_linked',
      );
    }

    for (let attempt = 1; ; attempt += 1) {
      const code = generateLinkCode();
      const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
      try {
        await this.links.replaceCode(user.id, hashLinkCode(code, this.codeKey), expiresAt);
      } catch (error) {
        // Another code (live or spent: the global unique `code_hash` index
        // keeps spent rows) shares this digest, or a concurrent issue for
        // this account won the one-live-code index. Draw again; each attempt
        // is a fresh transaction in `replaceCode`. Once the attempts are
        // spent, a retryable 503 instead of the raw unique violation (#87).
        // Nothing here logs the code or its digest.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= ISSUE_ATTEMPTS) {
          throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
            message: 'Service unavailable',
            code: 'service_unavailable',
            detail: 'A link code could not be generated. Try again.',
          });
        }
        continue;
      }

      // Never the code, never its digest: the ledger records that one was
      // issued, which is what an investigator of a disputed link needs.
      await this.audit.record({
        action: 'patient.account.link_code_issued',
        actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
        entityType: 'user',
        entityId: user.publicId,
        metadata: { expiresAt: expiresAt.toISOString() },
      });

      return { code, expiresAt: expiresAt.toISOString() };
    }
  }

  /** `POST /patients/:patientId/account-link`. */
  async link(
    user: AuthenticatedUser,
    publicId: string,
    input: AccountLinkInput,
  ): Promise<AccountLinkedView> {
    let reach;
    try {
      reach = await this.reachable(user, publicId);
    } catch (error) {
      await this.auditRefusal(user, publicId, null, 'patient_not_reachable');
      throw error;
    }
    const { hospitalId, patient } = reach;

    const code = normalizeLinkCode(input.code);
    if (code === null) {
      await this.auditRefusal(user, patient.publicId, hospitalId, 'code_invalid');
      throw codeInvalid();
    }

    const now = new Date();
    let outcome;
    try {
      outcome = await this.links.link({
        codeHash: hashLinkCode(code, this.codeKey),
        patientId: patient.id,
        hospitalId,
        actorId: user.id,
        now,
        audit: (tx) =>
          this.ledger.recordWithin(tx, {
            action: 'patient.account.link',
            actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
            entityType: 'patient',
            entityId: patient.publicId,
            hospitalId,
            occurredAt: now,
            metadata: {
              method: input.verification.method,
              documentType: input.verification.documentType,
            },
          }),
      });
    } catch (error) {
      // `patients.user_id` is UNIQUE: the account is linked to a record this
      // hospital cannot see (RLS hides the row, the constraint does not).
      // The aborted transaction rolled its own consume back; consume apart (R-17).
      if (isUniqueViolation(error)) {
        outcome = { kind: 'account_already_linked' as const };
        // Best effort: a failed consume must not skip the refusal audit
        // below or turn the refusal into a 500 (review L1). The code still
        // expires with its TTL.
        try {
          await this.links.consumeCode(hashLinkCode(code, this.codeKey), now);
        } catch (consumeError) {
          // Only the error's class is logged: never the code, its digest or ids.
          this.logger.warn(
            { accountLink: 'refused-code-consume-failed' },
            consumeError instanceof Error ? consumeError.name : 'unknown error',
          );
        }
      } else throw error;
    }

    if (outcome.kind !== 'linked') {
      await this.auditRefusal(user, patient.publicId, hospitalId, outcome.kind);
    }

    switch (outcome.kind) {
      case 'linked':
        return { patient: { id: patient.publicId }, linkedAt: outcome.linkedAt.toISOString() };
      case 'code_invalid':
      case 'account_not_patient':
      case 'account_already_linked':
      case 'patient_already_linked':
      case 'patient_gone':
      case 'no_clinical_relationship':
        throw codeInvalid();
    }
  }

  /**
   * A refused link attempt (audit R-23 / #80): who tried, against which
   * record, and an outcome category. Never the code or its digest, never
   * what the caller typed, no PHI. Best-effort like `link_code_issued`: the
   * request is being refused anyway, and a ledger outage must not turn a
   * refusal into a 500.
   */
  private async auditRefusal(
    user: AuthenticatedUser,
    patientPublicId: string,
    hospitalId: string | null,
    outcome: string,
  ): Promise<void> {
    await this.audit.record({
      action: 'patient.account.link_failed',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'patient',
      entityId: patientPublicId,
      hospitalId,
      metadata: { outcome },
    });
  }

  /** `DELETE /patients/:patientId/account-link` — unlink and end the account's sessions. */
  async unlink(user: AuthenticatedUser, publicId: string): Promise<AccountUnlinkedView> {
    const { hospitalId, patient } = await this.reachable(user, publicId);
    const now = new Date();

    // `system` scope for the transaction (R-04): it deletes the *account's*
    // personal assistant threads, which RLS admits only to their owner or to
    // `system` — never to the hospital admin calling. Reach was decided
    // above under the caller's own scope; every statement inside is keyed on
    // that record's id or the account id read from its locked row.
    const outcome = await runAsSystem(() =>
      this.links.unlink({
        patientId: patient.id,
        hospitalId,
        actorId: user.id,
        now,
        audit: (tx, facts) =>
          this.ledger.recordWithin(tx, {
            action: 'patient.account.unlink',
            actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
            entityType: 'patient',
            entityId: patient.publicId,
            hospitalId,
            occurredAt: now,
            metadata: {
              sessionsRevoked: true,
              personalAiThreadsDeleted: facts.personalAiThreadsDeleted,
            },
          }),
      }),
    );

    switch (outcome.kind) {
      case 'unlinked':
        return {
          patient: { id: patient.publicId },
          unlinkedAt: outcome.unlinkedAt.toISOString(),
          sessionsRevoked: outcome.sessionsRevoked,
        };
      case 'not_linked':
        throw AppException.conflict(
          'This patient record is not linked to an account',
          'patient_account_not_linked',
        );
      case 'patient_gone':
        throw notFound();
    }
  }

  /** `GET /me/insurance` — the policy on file, last four digits only. */
  async insurance(user: AuthenticatedUser): Promise<PatientInsuranceView> {
    assertPatientRole(user);
    const own = await this.links.ownRecordId(user.id);
    if (own === null) {
      throw AppException.conflict(
        'This account is not linked to a patient record yet',
        'patient_not_linked',
      );
    }

    const row = await this.links.insuranceOf(own);
    return {
      insurance:
        row === null
          ? null
          : {
              providerName: row.provider.name,
              plan: row.plan,
              policyNumberLast4: maskPolicyNumber(row.policyNumber),
              validUntil: row.validUntil === null ? null : row.validUntil.toISOString().slice(0, 10),
              isActive: row.isActive,
            },
      authorizations: { available: false, reason: 'authorization_workflow_undecided' },
    };
  }

  /**
   * The record, if the caller's hospital holds it — else the same 404 as a
   * record that does not exist. Resolved from the caller's own staffing
   * (`TenantContextResolver`), never from the request.
   */
  private async reachable(
    user: AuthenticatedUser,
    publicId: string,
  ): Promise<{ hospitalId: string; patient: { id: string; publicId: string } }> {
    const tenant = await runAsSystem(() => this.tenants.resolve(user));
    if (tenant?.scope !== 'hospital' || tenant.hospitalId === undefined) throw notFound();

    const patient = await this.links.findAtHospital(publicId, tenant.hospitalId);
    if (patient === null) throw notFound();

    return { hospitalId: tenant.hospitalId, patient };
  }
}
