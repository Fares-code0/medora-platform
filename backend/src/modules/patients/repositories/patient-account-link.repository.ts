/**
 * Persistence for staff-mediated account linking (ADR-048) and the
 * patient's own insurance read (contract §4).
 *
 * Every write that changes who an account *is* runs in one transaction with
 * its audit row and, for an unlink, with the revocation of the account's
 * sessions — so the link, the record of it and the end of the old sessions
 * commit together or not at all.
 *
 * Session revocation reuses the platform's existing mechanism rather than a
 * new one: `sessions.revoked_at` (which the access-token guard checks on
 * every request, PRE-01) plus a bump of `users.authz_version` (ADR-046), as
 * `SessionService.revokeAllFor` and the hospital-staffing repository do.
 */

import { HttpStatus, Injectable, Logger } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import { AppException } from '../../../common/errors/app.exception';
import { EnvelopeService, openPolicyNumber, PolicyNumberUnreadableError } from '../../../shared/crypto';
import { PrismaService, runAsSystem } from '../../../shared/database';

export interface LinkTarget {
  readonly id: string;
  readonly publicId: string;
  readonly userId: string | null;
}

export type LinkOutcome =
  | { readonly kind: 'linked'; readonly linkedAt: Date }
  | { readonly kind: 'code_invalid' }
  | { readonly kind: 'account_not_patient' }
  | { readonly kind: 'account_already_linked' }
  | { readonly kind: 'patient_already_linked' }
  | { readonly kind: 'patient_gone' }
  /**
   * D4 under the lock: the record is still there, but the caller's hospital
   * no longer has a genuine clinical relationship with it (it was removed
   * between `findAtHospital` and the transaction). Answered like
   * `patient_gone` (the code is consumed; 422 `link_code_invalid`
   * externally); it has its own audit outcome.
   */
  | { readonly kind: 'no_clinical_relationship' };

export type UnlinkOutcome =
  | {
      readonly kind: 'unlinked';
      readonly unlinkedAt: Date;
      readonly sessionsRevoked: number;
      readonly personalAiThreadsDeleted: number;
    }
  | { readonly kind: 'not_linked' }
  | { readonly kind: 'patient_gone' };

const PATIENT_ROLE = 'patient';

/** What `openPolicyNumber` needs of a `patient_insurance` row. */
const STORED_POLICY_NUMBER = {
  id: true,
  patientId: true,
  policyNumber: true,
  policyNumberEnc: true,
} as const satisfies Prisma.PatientInsuranceSelect;

/** Rows deleted per statement by the link-code purge (#87). */
export const LINK_CODE_PURGE_BATCH = 500;
/** Statements per kind per run; a backlog beyond batch × this waits for the next run. */
export const LINK_CODE_PURGE_MAX_BATCHES = 20;
/**
 * Grace after `expires_at` before an unused code is purged. A code is dead
 * the moment it expires; the grace only keeps the purge well clear of a
 * consumption that is still reading the row `FOR UPDATE`.
 */
export const LINK_CODE_EXPIRED_GRACE_HOURS = 1;

/**
 * A genuine clinical relationship between a patient and a hospital (D4),
 * as a SQL predicate over `patientColumn` and the hospital id.
 *
 * Linking or unlinking an account is an identity decision about a person:
 * it must not be open to a hospital that merely holds a Hospital Medical
 * Record, because a patient's own booking creates one. The relationship
 * exists when the patient has at that hospital ANY of:
 *
 * - a **primary** doctor assignment (written at staff registration; a booking
 *   never writes one; revoked or not — it was a real relationship). Not an
 *   additional doctor's: the Hospital Admin who links accounts makes those, for
 *   any patient with a record (ADR-065), and cannot vouch for their own act,
 * - a COMPLETED appointment (a pending or confirmed booking is not enough),
 * - an encounter (`medical_records`), a lab order or a prescription.
 *
 * Rows with a null `hospital_id` never match, and soft-deleted rows do not
 * count. No migration: every table already carries `hospital_id`.
 */
export function clinicalRelationshipAt(patientColumn: Prisma.Sql, hospitalId: string): Prisma.Sql {
  return Prisma.sql`(
    EXISTS (SELECT 1 FROM public.patient_doctor_assignments r
             WHERE r.patient_id = ${patientColumn} AND r.hospital_id = ${hospitalId}::uuid
               AND r.role = 'primary')
    OR EXISTS (SELECT 1 FROM public.appointments r
                WHERE r.patient_id = ${patientColumn} AND r.hospital_id = ${hospitalId}::uuid
                  AND r.status = 'completed'::public.appointment_status AND r.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.medical_records r
                WHERE r.patient_id = ${patientColumn} AND r.hospital_id = ${hospitalId}::uuid
                  AND r.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.lab_orders r
                WHERE r.patient_id = ${patientColumn} AND r.hospital_id = ${hospitalId}::uuid
                  AND r.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.prescriptions r
                WHERE r.patient_id = ${patientColumn} AND r.hospital_id = ${hospitalId}::uuid
                  AND r.deleted_at IS NULL)
  )`;
}

@Injectable()
export class PatientAccountLinkRepository {
  private readonly logger = new Logger(PatientAccountLinkRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly envelope: EnvelopeService,
  ) {}

  /** The caller's own linked record, or `null`. Deactivated records do not count. */
  ownRecord(userId: string): Promise<{ publicId: string; fullName: string } | null> {
    return this.prisma.db.patient.findFirst({
      where: { userId },
      select: { publicId: true, fullName: true },
    });
  }

  /** The caller's own linked record id, or `null`. */
  async ownRecordId(userId: string): Promise<string | null> {
    const row = await this.prisma.db.patient.findFirst({ where: { userId }, select: { id: true } });
    return row?.id ?? null;
  }

  /**
   * Replaces every unused code of the account with this one.
   *
   * Delete-then-insert in one transaction: the partial unique index
   * (`one_live_per_user`) would refuse a second unused row anyway, and a
   * superseded code is worth nothing to keep — it is a digest of a value
   * that can no longer be used.
   */
  async replaceCode(userId: string, codeHash: string, expiresAt: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.patientAccountLinkCode.deleteMany({ where: { userId, usedAt: null } });
      await tx.patientAccountLinkCode.create({ data: { userId, codeHash, expiresAt } });
    });
  }

  /**
   * Retention purge (#87): deletes unused codes more than
   * `LINK_CODE_EXPIRED_GRACE_HOURS` past expiry and, only when
   * `spentRetentionDays` is not `null`, spent codes (`used_at` set) older
   * than that many days. Never touches a row inside its validity window.
   *
   * Bounded: batches of `LINK_CODE_PURGE_BATCH` ids chosen
   * `FOR UPDATE SKIP LOCKED` (a row a consumption holds is left for the next
   * run), at most `LINK_CODE_PURGE_MAX_BATCHES` per kind. Idempotent. The
   * table has no RLS and the runtime role holds DELETE; the job runner
   * already runs the handler under `system` scope, so no scope is chosen here.
   * Times are the database's own `now()`.
   */
  async purgeLinkCodes(
    spentRetentionDays: number | null,
  ): Promise<{ readonly expired: number; readonly spent: number }> {
    const expired = await this.purgeInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM public.patient_account_link_codes
         WHERE id IN (SELECT id FROM public.patient_account_link_codes
                       WHERE used_at IS NULL
                         AND expires_at < now() - make_interval(hours => ${LINK_CODE_EXPIRED_GRACE_HOURS}::int)
                       LIMIT ${limit}::int
                         FOR UPDATE SKIP LOCKED)`,
    );
    const spent =
      spentRetentionDays === null
        ? 0
        : await this.purgeInBatches(
            (limit) => this.prisma.$executeRaw`
              DELETE FROM public.patient_account_link_codes
               WHERE id IN (SELECT id FROM public.patient_account_link_codes
                             WHERE used_at IS NOT NULL
                               AND used_at < now() - make_interval(days => ${spentRetentionDays}::int)
                             LIMIT ${limit}::int
                               FOR UPDATE SKIP LOCKED)`,
          );
    return { expired, spent };
  }

  private async purgeInBatches(deleteBatch: (limit: number) => Promise<number>): Promise<number> {
    let total = 0;
    for (let batch = 0; batch < LINK_CODE_PURGE_MAX_BATCHES; batch += 1) {
      const deleted = await deleteBatch(LINK_CODE_PURGE_BATCH);
      total += deleted;
      if (deleted < LINK_CODE_PURGE_BATCH) break;
    }
    return total;
  }

  /**
   * A record by its handle, provided `hospitalId` holds it (a Hospital
   * Medical Record it has not removed, visible under the caller's own scope) **and** has a
   * genuine clinical relationship with the patient (D4,
   * `clinicalRelationshipAt`). A booking alone is not one.
   *
   * The relationship is read under `system` scope: the caller's RLS would
   * narrow each clinical table by its own rules, and a desk role that
   * cannot read, say, lab orders must not be told "no relationship" for
   * that reason. Every statement is keyed on the patient id just found
   * and on the hospital id resolved from the caller's staffing.
   */
  async findAtHospital(publicId: string, hospitalId: string): Promise<LinkTarget | null> {
    const patient = await this.prisma.db.patient.findFirst({
      where: { publicId, hospitalMedicalRecords: { some: { hospitalId, deletedAt: null } } },
      select: { id: true, publicId: true, userId: true },
    });
    if (patient === null) return null;

    const related = await runAsSystem(
      async () =>
        await this.prisma.$queryRaw<{ related: boolean }[]>`
          SELECT ${clinicalRelationshipAt(Prisma.sql`${patient.id}::uuid`, hospitalId)} AS related`,
    );
    return related[0]?.related === true ? patient : null;
  }

  /**
   * Marks a code used outside the link transaction — for the path where the
   * transaction itself aborted on `patients.user_id` UNIQUE (R-17), so the
   * in-transaction consume was rolled back with it. Idempotent.
   */
  async consumeCode(codeHash: string, now: Date): Promise<void> {
    // D-02: a hospital scope can neither read nor update the link-code table;
    // the two SECURITY DEFINER functions find (and lock) a live code by its
    // digest and mark it used. An unknown, used or expired code is a no-op.
    await this.prisma.$transaction(async (tx) => {
      const codes = await tx.$queryRaw<{ code_id: string }[]>`
        SELECT code_id FROM app_rls.lock_patient_link_code(${codeHash})`;
      const code = codes[0];
      if (code === undefined) return;
      await tx.$queryRaw`
        SELECT app_rls.consume_patient_link_code(${code.code_id}::uuid, ${now}::timestamptz) AS ok`;
    });
  }

  /**
   * Consumes the code and links its account to `patientId`, atomically.
   *
   * Row locks in a fixed order — the code, then the patient — so two desks
   * presenting the same code, or linking the same record, serialize: the
   * second sees `used_at` set (or `user_id` taken) and is refused rather
   * than racing to a double link. `patients.user_id` is also `UNIQUE`, the
   * backstop for an account already linked to a record this hospital cannot
   * see (RLS hides it; the constraint does not).
   */
  async link(input: {
    readonly codeHash: string;
    readonly patientId: string;
    /** The caller's hospital, from `reachable()`; re-checked under the lock (D4). */
    readonly hospitalId: string;
    readonly actorId: string;
    readonly now: Date;
    readonly audit: (tx: Prisma.TransactionClient) => Promise<void>;
  }): Promise<LinkOutcome> {
    return this.prisma.$transaction(async (tx) => {
      // D-02: the code is looked up (and locked for this transaction) by a
      // narrow SECURITY DEFINER function — a hospital scope cannot read the
      // link-code table or the account behind a code itself
      // (migration 20261205126000_patient_link_code_claim).
      const codes = await tx.$queryRaw<
        { code_id: string; user_id: string; role_code: string | null; expires_at: Date; used_at: Date | null }[]
      >`SELECT code_id, user_id, role_code, expires_at, used_at FROM app_rls.lock_patient_link_code(${input.codeHash})`;
      const code = codes[0];
      if (code === undefined || code.used_at !== null || code.expires_at.getTime() <= input.now.getTime()) {
        return { kind: 'code_invalid' };
      }

      // A deleted account has no role (the function joins live users only).
      if (code.role_code === null) return { kind: 'code_invalid' };
      // R-17: every refusal after a code matched consumes it, so the matched
      // code cannot be replayed against other records to probe their state.
      // D-02: through the SECURITY DEFINER function — a hospital scope has no
      // UPDATE on the link-code table itself.
      const consume = async (): Promise<void> => {
        await tx.$queryRaw`
          SELECT app_rls.consume_patient_link_code(${code.code_id}::uuid, ${input.now}::timestamptz) AS ok`;
      };
      if (code.role_code !== PATIENT_ROLE) {
        await consume();
        return { kind: 'account_not_patient' };
      }

      const patients = await tx.$queryRaw<{ user_id: string | null }[]>`
        SELECT user_id FROM public.patients
         WHERE id = ${input.patientId}::uuid AND deleted_at IS NULL
         FOR UPDATE`;
      const patient = patients[0];
      if (patient === undefined) {
        // The code matched and its holder is a patient account: consume it
        // like every other refusal after a match (D3), so it cannot be
        // replayed against other records. The caller answers it
        // `link_code_invalid`, as for any refused code.
        await consume();
        return { kind: 'patient_gone' };
      }
      // D4, re-checked under the patient's row lock exactly as `unlink` does:
      // the record must still be held by the caller's hospital with a genuine
      // clinical relationship (same predicate, same keys: the patient id and
      // the caller's hospital id). This transaction runs under the caller's
      // scope, whose RLS would narrow each clinical table, so the yes/no is
      // read under `system` (as `findAtHospital` does) and returns a boolean
      // only. A relationship removed since `reachable()` consumes the code
      // like every other refusal after a match (D3, R-17).
      const related = await runAsSystem(
        async () =>
          await this.prisma.$queryRaw<{ related: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM public.hospital_medical_records m
                            WHERE m.patient_id = ${input.patientId}::uuid
                              AND m.hospital_id = ${input.hospitalId}::uuid
                              AND m.deleted_at IS NULL)
                   AND ${clinicalRelationshipAt(Prisma.sql`${input.patientId}::uuid`, input.hospitalId)} AS related`,
      );
      if (related[0]?.related !== true) {
        await consume();
        return { kind: 'no_clinical_relationship' };
      }
      if (patient.user_id !== null) {
        await consume();
        return { kind: 'patient_already_linked' };
      }

      const existing = await tx.patient.findFirst({
        where: { userId: code.user_id },
        select: { id: true },
      });
      if (existing !== null) {
        await consume();
        return { kind: 'account_already_linked' };
      }

      // eslint-disable-next-line local/soft-delete-write-where -- the patient row was locked FOR UPDATE with deleted_at IS NULL earlier in this transaction
      await tx.patient.update({
        where: { id: input.patientId },
        data: { userId: code.user_id, updatedBy: input.actorId },
      });
      const consumed = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT app_rls.consume_patient_link_code(${code.code_id}::uuid, ${input.now}::timestamptz) AS ok`;
      // Locked above, so it cannot have been used or expired in between; a
      // false here is a bug, and rolling the link back is the safe answer.
      if (consumed[0]?.ok !== true) throw new Error('link code could not be consumed');
      await input.audit(tx);

      return { kind: 'linked', linkedAt: input.now };
    });
  }

  /**
   * Unlinks the record and ends every session of the account it was linked
   * to, in one transaction — so the device that held the patient's data
   * loses its access with the link, not at the next token expiry.
   *
   * The same transaction hard-deletes the account's assistant threads that
   * can hold record data (`patient_mode` `personal` or `unified`, ADR-050)
   * and their turns (audit R-04). Such a thread is owned by the account, not
   * the record, and its turns were answered from the record being unlinked
   * (a unified thread stores no mark of which turns were); kept, they
   * would stay readable and be replayed to the model next to whichever
   * record the account is linked to next. Soft-deleted threads go too —
   * `deleted_at` hides a row from the API, not from the table. General
   * threads stay: their prompt carries no record data by construction
   * (`buildGeneralPatientPrompt` takes only a locale). If any delete fails,
   * the unlink rolls back with it, so old context is never left servable
   * behind a completed unlink.
   *
   * Must run under `system` scope (see the service): `ai_conversations`
   * admits a DELETE only from its owner or `system`, and the caller here is
   * the hospital admin, under whom the deletes would silently match nothing.
   */
  async unlink(input: {
    readonly patientId: string;
    /** The caller's hospital, from `reachable()`; re-checked under the lock. */
    readonly hospitalId: string;
    readonly actorId: string;
    readonly now: Date;
    readonly audit: (
      tx: Prisma.TransactionClient,
      facts: { readonly personalAiThreadsDeleted: number },
    ) => Promise<void>;
  }): Promise<UnlinkOutcome> {
    return this.prisma.$transaction(async (tx) => {
      // Reach is re-checked under the lock: the transaction runs under
      // `system` scope (R-04), so the caller's RLS no longer narrows this
      // select — the record must still be held by the caller's hospital,
      // with the same genuine clinical relationship `findAtHospital` needs (D4).
      const patients = await tx.$queryRaw<{ user_id: string | null }[]>`
        SELECT p.user_id FROM public.patients p
         WHERE p.id = ${input.patientId}::uuid AND p.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM public.hospital_medical_records m
                        WHERE m.patient_id = p.id AND m.hospital_id = ${input.hospitalId}::uuid
                          AND m.deleted_at IS NULL)
           AND ${clinicalRelationshipAt(Prisma.sql`p.id`, input.hospitalId)}
         FOR UPDATE OF p`;
      const patient = patients[0];
      if (patient === undefined) return { kind: 'patient_gone' };
      if (patient.user_id === null) return { kind: 'not_linked' };
      const userId = patient.user_id;

      // eslint-disable-next-line local/soft-delete-write-where -- the patient row was locked FOR UPDATE with deleted_at IS NULL earlier in this transaction
      await tx.patient.update({
        where: { id: input.patientId },
        data: { userId: null, updatedBy: input.actorId },
      });
      const revoked = await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: input.now, rotatedAt: null, successorTokenCt: null },
      });
      // eslint-disable-next-line local/soft-delete-write-where -- authzVersion bump for the account unlinked in this transaction; it must take effect whatever the row state
      await tx.user.update({ where: { id: userId }, data: { authzVersion: { increment: 1 } } });
      await tx.patientAccountLinkCode.deleteMany({ where: { userId, usedAt: null } });

      // R-04. Turns first, explicitly, rather than relying on the
      // `ai_messages` ON DELETE CASCADE alone: the intent reads in the code,
      // and the delete is subject to the same RLS as the parent.
      const personal = { ownerId: userId, patientMode: { in: ['personal', 'unified'] } };
      await tx.aiMessage.deleteMany({ where: { conversation: personal } });
      // eslint-disable-next-line local/soft-delete-write-where -- unlinking purges the account's personal and unified AI threads, removed ones included, by design (R-04)
      const purged = await tx.aiConversation.deleteMany({ where: personal });

      // Care threads stay as part of the record's history, but this account no
      // longer opens them (#203); clear what they left on its badge.
      await tx.conversationParticipant.updateMany({
        where: { userId, unreadCount: { gt: 0 }, conversation: { is: { withPatient: true } } },
        data: { unreadCount: 0 },
      });

      await input.audit(tx, { personalAiThreadsDeleted: purged.count });

      return {
        kind: 'unlinked',
        unlinkedAt: input.now,
        sessionsRevoked: revoked.count,
        personalAiThreadsDeleted: purged.count,
      };
    });
  }

  /**
   * The whole policy number of the insurance `insuranceOf` shows, with `record`
   * writing the audit row in the same transaction (#410). `record` throwing
   * rolls back, so the number is never returned unrecorded. `null` when there
   * is none on file, and then nothing is recorded. The number is opened first:
   * one that cannot be opened is not disclosed, so no reveal is recorded.
   */
  revealInsuranceWithin(
    patientId: string,
    record: (tx: Prisma.TransactionClient, patientPublicId: string) => Promise<void>,
  ): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.patientInsurance.findFirst({
        where: { patientId, deletedAt: null, patient: { is: { deletedAt: null } } },
        orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
        select: { ...STORED_POLICY_NUMBER, patient: { select: { publicId: true } } },
      });
      if (row === null) return null;

      const policyNumber = this.policyNumberOf(row);
      await record(tx, row.patient.publicId);

      return policyNumber;
    });
  }

  /** The caller's insurance on file: the active policy, else the latest one. */
  async insuranceOf(patientId: string): Promise<{
    policyNumber: string;
    plan: string | null;
    validUntil: Date | null;
    isActive: boolean;
    provider: { name: string };
  } | null> {
    const row = await this.prisma.db.patientInsurance.findFirst({
      where: { patientId, deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
      select: {
        ...STORED_POLICY_NUMBER,
        plan: true,
        validUntil: true,
        isActive: true,
        provider: { select: { name: true } },
      },
    });
    if (row === null) return null;

    return {
      policyNumber: this.policyNumberOf(row),
      plan: row.plan,
      validUntil: row.validUntil,
      isActive: row.isActive,
      provider: row.provider,
    };
  }

  /**
   * The stored number, or a 500 that says it cannot be read. The log names the
   * row, so an operator can find it. Neither carries any part of the number.
   */
  private policyNumberOf(row: Parameters<typeof openPolicyNumber>[1]): string {
    try {
      return openPolicyNumber(this.envelope, row);
    } catch (error) {
      if (!(error instanceof PolicyNumberUnreadableError)) throw error;
      this.logger.error(error.message);
      throw new AppException(HttpStatus.INTERNAL_SERVER_ERROR, {
        message: 'The insurance number on file cannot be read',
        code: 'internal_error',
      });
    }
  }
}
