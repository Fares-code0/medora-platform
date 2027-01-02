/**
 * Patient reads and writes (RM M10 — API §4, DB §B3–B14).
 *
 * ## Care scoping is a WHERE clause here, and a guard above
 *
 * `PatientScopeService` answers "may this doctor reach this patient" for
 * a **single** record. A list cannot be served that way — asking it per
 * row would be one query per patient — so the list takes a
 * `doctorId` and joins `patient_doctor_assignments` with `revoked_at IS
 * NULL`. The two must agree, and they do because they read the same
 * table with the same predicate; `patient-api.e2e-spec.ts`-style tests
 * assert a doctor's list and their per-record access match.
 *
 * A caller that passes no `doctorId` gets the unscoped set. That path
 * exists for the administrator's masked directory (API §4.11) and for
 * nothing else, which is why the parameter is required and explicitly
 * nullable rather than optional — "I forgot to scope" and "this is
 * deliberately unscoped" must not look the same at the call site.
 *
 * ## Identifier auto-detect
 *
 * API §4.1 wants one `q` to find a name, a `PT-…` handle, a phone number
 * or an MRN. The shape of the input decides: `PT-` prefix → public id,
 * mostly digits and separators → phone, a digit-and-dash pattern → MRN,
 * anything else → name. All four are trigram-indexed
 * (`patients_full_name_trgm_idx` and its siblings), so the fallback of
 * trying several is a few index probes rather than a scan.
 */

import { Injectable } from '@nestjs/common';

import { UNPAGED_TAKE } from '../../../common/http/optional-paging';
import { Prisma } from '../../../generated/prisma/client';
import type {
  AlertSeverity,
  AllergySeverity,
  BloodType,
  Gender,
  PatientStatus,
  RiskLevel,
} from '../../../generated/prisma/enums';
import { PrismaService, runAsSystemWithin, withPatientPrescribingLock } from '../../../shared/database';
import type { ChartScope } from './patient-tabs.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Appointment statuses that count as "upcoming" for the derived field. */
const LIVE_APPOINTMENT_STATUSES = [
  'SCHEDULED',
  'CONFIRMED',
  'PENDING',
  'RESCHEDULED',
  'AWAITING_PATIENT',
] as const;

const ALLERGY_SELECT = {
  id: true,
  // The hospital that recorded it (F-01): a chart read keeps only its own.
  hospitalId: true,
  allergen: true,
  severity: true,
  reaction: true,
  notes: true,
  recordedAt: true,
  recorder: { select: { publicId: true } },
} as const;

/** Exactly the identifiers `MaskedIdentity` hides — and nothing clinical. */
const REVEAL_SELECT = {
  publicId: true,
  fullName: true,
  mrn: true,
  email: true,
  phone: true,
  dateOfBirth: true,
} as const;

export type RevealRow = Prisma.PatientGetPayload<{ select: typeof REVEAL_SELECT }>;

/** What one hospital decided about a patient, as the chart shows it. */
const STATE_SELECT = { status: true, riskLevel: true, riskAssessedAt: true, updatedAt: true } as const;

/** The patient row without its allergies, for a read that bounds them itself (#282). */
const PATIENT_HEADER_SELECT = {
  id: true,
  publicId: true,
  mrn: true,
  fullName: true,
  dateOfBirth: true,
  gender: true,
  bloodType: true,
  phone: true,
  email: true,
  address: true,
  photoUrl: true,
  registeredAt: true,
  lastVisitAt: true,
  // Part of the chart's version, the `ETag` of ADR-055 (`chartVersion`).
  updatedAt: true,
  userId: true,
  // DR-03: status and risk level are each hospital's own. The service keeps
  // the one of the hospital it reads for (`atHospital`) and never shows a
  // chart without choosing one. `patients.status` and `patients.risk_level`
  // are the values from before and are not read.
  hospitalMedicalRecords: {
    where: { deletedAt: null },
    select: {
      hospitalId: true,
      state: { select: STATE_SELECT },
    },
  },
  // D-11: the primary doctor is per hospital. The live primary assignments
  // (attributed ones only — a legacy, hospital-less row belongs to no chart)
  // replace the global `patients.assigned_doctor_id` shortcut, which named
  // the registering hospital's doctor at every hospital. Row-Level Security
  // already narrows these to the caller's hospital; the service narrows
  // again (`atHospital`) and shows one only when exactly one is left.
  careAssignments: {
    where: { role: 'primary', revokedAt: null, hospitalId: { not: null } },
    select: {
      hospitalId: true,
      doctor: { select: { id: true, fullName: true, specialty: true } },
    },
  },
} as const;

const PATIENT_SELECT = {
  ...PATIENT_HEADER_SELECT,
  // `deletedAt: null` is stated explicitly, and it is not redundant. The
  // soft-delete extension rewrites the **top-level** `where` of an
  // operation and nothing else, so a relation pulled through a `select`
  // comes back unfiltered — a withdrawn allergy would keep appearing on
  // the chart and in `hasSevereAllergy`. See `shared/database/soft-delete.ts`.
  allergies: {
    where: { deletedAt: null },
    select: ALLERGY_SELECT,
    orderBy: { recordedAt: 'desc' },
  },
} as const;

export type PatientRow = Prisma.PatientGetPayload<{ select: typeof PATIENT_SELECT }>;
export type PatientHeaderRow = Prisma.PatientGetPayload<{ select: typeof PATIENT_HEADER_SELECT }>;
export type HospitalStateRow = NonNullable<PatientRow['hospitalMedicalRecords'][number]['state']>;
export type AllergyRow = Prisma.PatientAllergyGetPayload<{ select: typeof ALLERGY_SELECT }>;

const ALERT_SELECT = {
  id: true,
  severity: true,
  message: true,
  active: true,
  resolutionReason: true,
  createdAt: true,
} as const;

export type AlertRow = Prisma.PatientClinicalAlertGetPayload<{ select: typeof ALERT_SELECT }>;

/**
 * The version of one hospital's view of a chart: the patient row's and the
 * hospital's own state's, in one number. It changes when either does, and a
 * change that another hospital makes to its own state never changes it.
 */
export function chartVersion(patientUpdatedAt: Date, stateUpdatedAt: Date): Date {
  return new Date(patientUpdatedAt.getTime() + stateUpdatedAt.getTime());
}

export interface RowWindow {
  readonly skip: number;
  readonly take: number;
}

function alertsWhere(scope: ChartScope, activeOnly: boolean): Prisma.PatientClinicalAlertWhereInput {
  return {
    patientId: scope.patientId,
    hospitalId: scope.hospitalId,
    ...(activeOnly ? { active: true } : {}),
  };
}

export interface PatientListCriteria {
  readonly q?: string | undefined;
  readonly scope?: 'name' | 'id' | 'phone' | 'mrn' | undefined;
  readonly status?: PatientStatus | undefined;
  readonly gender?: Gender | undefined;
  readonly riskLevel?: RiskLevel | undefined;
  readonly condition?: string | undefined;
  readonly ageMin?: number | undefined;
  readonly ageMax?: number | undefined;
  readonly lastVisitFrom?: Date | undefined;
  readonly lastVisitTo?: Date | undefined;
  readonly hasUpcoming?: boolean | undefined;
  /** G-3: the patient's blood type. */
  readonly bloodType?: BloodType | undefined;
  /** G-3: over ACTIVE allergies (deletedAt null) — the rows the list shows. */
  readonly allergy?: 'any' | 'none' | 'severe' | undefined;
  readonly sort: 'name:asc' | 'name:desc' | 'lastVisit:desc' | 'lastVisit:asc' | 'registered:desc';
  readonly page: number;
  readonly pageSize: number;
}

/** The person's columns a `PATCH /patients/:id` may write; every hospital sees them. */
function patientData(
  data: {
    readonly phone?: string | undefined;
    readonly email?: string | null | undefined;
    readonly address?: string | null | undefined;
  },
  actorId: string,
): Prisma.PatientUpdateManyMutationInput & { updatedBy?: string } {
  return {
    ...(data.phone === undefined ? {} : { phone: data.phone }),
    ...(data.email === undefined ? {} : { email: data.email }),
    ...(data.address === undefined ? {} : { address: data.address }),
    ...(UUID.test(actorId) ? { updatedBy: actorId } : {}),
  };
}

@Injectable()
export class PatientRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * A page of patients.
   *
   * `doctorId` is the care scope: a uuid restricts the set to that
   * doctor's live assignments, `null` is the deliberately unscoped
   * administrator directory. Required and nullable rather than optional,
   * so a forgotten argument is a compile error rather than a disclosure.
   */
  async list(
    care: { readonly doctorId: string; readonly hospitalId: string } | null,
    criteria: PatientListCriteria,
    /**
     * The masked directory's reach (F-08): a hospital id for a Hospital Admin
     * or staff member (patients holding a record there), anything else for no
     * directory at all. Ignored for a doctor's own list.
     */
    directoryHospitalId?: string | null,
  ): Promise<{ rows: readonly PatientRow[]; totalItems: number }> {
    if (care !== null && !UUID.test(care.doctorId)) return { rows: [], totalItems: 0 };
    let where: Prisma.PatientWhereInput;
    if (care !== null) where = this.whereFor(care, criteria);
    else if (typeof directoryHospitalId === 'string') {
      where = await this.directoryWhere(criteria, directoryHospitalId);
    } else return { rows: [], totalItems: 0 };

    // One transaction: the tenant context is set once for the page, its
    // details and the total, not once for each of their statements. Not the
    // array form of `$transaction`: Prisma sends the arrays of concurrent
    // requests together, and then each would run in the context of the first.
    return this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.patient.findMany({
        where,
        select: PATIENT_SELECT,
        // The masked directory has one order, by the handle it shows.
        orderBy: care === null ? { publicId: 'asc' } : [orderFor(criteria.sort), { id: 'asc' }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      });
      return { rows, totalItems: await tx.patient.count({ where }) };
    });
  }

  /** Whether `hospitalId` has the patient: a Hospital Medical Record it has not removed. */
  async hasRecordAt(patientId: string, hospitalId: string): Promise<boolean> {
    return (await this.prisma.db.hospitalMedicalRecord.count({ where: { patientId, hospitalId } })) > 0;
  }

  /** One patient by the `PT-…` handle. Care scoping is the caller's. */
  findByPublicId(publicId: string): Promise<PatientRow | null> {
    return this.prisma.db.patient.findFirst({
      where: { publicId },
      select: PATIENT_SELECT,
    });
  }

  /**
   * `findByPublicId` without the allergies, which it loads all of. The type
   * has no `allergies`, so nothing can take "not read" for "none".
   */
  findHeaderByPublicId(publicId: string): Promise<PatientHeaderRow | null> {
    return this.prisma.db.patient.findFirst({
      where: { publicId },
      select: PATIENT_HEADER_SELECT,
    });
  }

  /**
   * The clear identity for an audited reveal (API §4.9, RM M7.3), read on
   * the same transaction as the audit row `record` writes.
   *
   * `record` runs only when the patient exists — revealing nothing is not
   * an event — and the identity leaves this method only if it resolved.
   * If it throws, the transaction rolls back and so does the read: the
   * caller never holds an identity whose disclosure is not on the ledger.
   */
  revealWithin(
    publicId: string,
    record: (tx: Prisma.TransactionClient, row: RevealRow) => Promise<void>,
  ): Promise<RevealRow | null> {
    return this.prisma.$transaction(async (tx) => {
      // `tx` is the raw client, not `prisma.db`, so the soft-delete
      // filter `findByPublicId` gets from the M4.2 extension is stated
      // here: a deactivated chart answers 404 on both paths.
      const row = await tx.patient.findFirst({
        where: { publicId, deletedAt: null },
        select: REVEAL_SELECT,
      });
      if (row === null) return null;

      await record(tx, row);

      return row;
    });
  }

  /**
   * The next live appointment per patient at one hospital — the derived
   * `nextAppointment` (M10.6). What another hospital has booked is not shown.
   *
   * One `groupBy` for the whole page rather than a query per row. The
   * minimum `starts_at` over live statuses from now on *is* the next
   * appointment, so the aggregate answers it directly and
   * `@@index([patientId])` on `appointments` serves it.
   */
  async nextAppointments(
    patientIds: readonly string[],
    hospitalId: string,
  ): Promise<Readonly<Record<string, Date>>> {
    if (patientIds.length === 0) return {};

    const rows = await this.prisma.db.appointment.groupBy({
      by: ['patientId'],
      where: {
        patientId: { in: [...patientIds] },
        hospitalId,
        // `groupBy` does not get the soft-delete filter.
        deletedAt: null,
        startsAt: { gte: new Date() },
        status: { in: [...LIVE_APPOINTMENT_STATUSES] },
      },
      _min: { startsAt: true },
    });

    const next: Record<string, Date> = {};
    for (const row of rows) {
      if (row._min.startsAt !== null) next[row.patientId] = row._min.startsAt;
    }

    return next;
  }

  /**
   * Creates the chart, its allergies and its conditions, and assigns the
   * creating doctor — all in one transaction.
   *
   * The assignment is not an afterthought: `PatientScopeService` decides
   * access from `patient_doctor_assignments`, so a patient created
   * without one is a chart the clinician who just registered it cannot
   * open. Doing it in the same transaction means that state is
   * unreachable rather than a race.
   */
  async create(input: {
    readonly publicId: string;
    readonly mrn: string;
    readonly fullName: string;
    readonly dateOfBirth: Date;
    readonly gender: Gender;
    readonly bloodType: BloodType;
    readonly phone: string;
    readonly email?: string | undefined;
    readonly address?: string | undefined;
    readonly medicalNotes?: string | undefined;
    readonly doctorId: string;
    /** Where the patient is registered (DR-05): the registering doctor's hospital. */
    readonly hospitalId: string;
    readonly doctorEmploymentId: string;
    readonly actorId: string;
    readonly allergies: readonly {
      readonly allergen: string;
      readonly severity: AllergySeverity;
      readonly reaction: string;
      readonly notes?: string | null | undefined;
    }[];
    readonly conditionIds: readonly string[];
  },
  /**
   * Runs inside the registration transaction after the chart, its Hospital
   * Medical Record and its care assignment exist (L1): the caller's
   * mandatory audit, so the ownership and its evidence commit together.
   */
  onCreated?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<PatientRow> {
    return this.prisma.$transaction(async (tx) => {
      // §2.15: names the patient this transaction registers, so Row-Level
      // Security lets it read back the row it is creating before its Hospital
      // Medical Record exists (transaction-local; see migration
      // 20261124141000_rls_patient_registration_marker).
      await tx.$executeRaw`SELECT set_config('app.registering_patient', ${input.publicId}, true)`;
      const patient = await tx.patient.create({
        data: {
          publicId: input.publicId,
          mrn: input.mrn,
          fullName: input.fullName,
          dateOfBirth: input.dateOfBirth,
          gender: input.gender,
          bloodType: input.bloodType,
          phone: input.phone,
          ...(input.email === undefined ? {} : { email: input.email }),
          ...(input.address === undefined ? {} : { address: input.address }),
          assignedDoctorId: input.doctorId,
          ...(UUID.test(input.actorId)
            ? { createdBy: input.actorId, updatedBy: input.actorId }
            : {}),
        },
        select: { id: true },
      });

      // DR-05 / §2.7: registration opens the patient's Hospital Medical
      // Record at the registering doctor's hospital, in the same
      // transaction — the record is what makes the chart reachable there.
      const record = await tx.hospitalMedicalRecord.create({
        data: { patientId: patient.id, hospitalId: input.hospitalId },
        select: { id: true },
      });
      // The database has made the state with the record. The note is this
      // hospital's alone (DR-03).
      if (input.medicalNotes !== undefined) {
        await tx.hospitalPatientState.updateMany({
          where: { hospitalMedicalRecordId: record.id },
          data: { medicalNotes: input.medicalNotes },
        });
      }

      if (input.allergies.length > 0) {
        await tx.patientAllergy.createMany({
          data: input.allergies.map((allergy) => ({
            patientId: patient.id,
            // Recorded at the registering hospital (§2.7).
            hospitalId: input.hospitalId,
            hospitalMedicalRecordId: record.id,
            allergen: allergy.allergen,
            severity: allergy.severity,
            reaction: allergy.reaction,
            ...(allergy.notes === undefined || allergy.notes === null
              ? {}
              : { notes: allergy.notes }),
            ...(UUID.test(input.actorId)
              ? { recordedBy: input.actorId, createdBy: input.actorId }
              : {}),
          })),
        });
      }

      if (input.conditionIds.length > 0) {
        await tx.hospitalMedicalRecordCondition.createMany({
          data: input.conditionIds.map((conditionId) => ({
            // Recorded at the registering hospital, and its alone (DR-03).
            hospitalMedicalRecordId: record.id,
            hospitalId: input.hospitalId,
            patientId: patient.id,
            conditionId,
            ...(UUID.test(input.actorId) ? { recordedBy: input.actorId } : {}),
          })),
        });
      }

      // `role: 'primary'` — the clinician who registered the patient is
      // their primary care relationship until someone changes it. Stamped
      // with the hospital, record and employment it was made under.
      await tx.patientDoctorAssignment.create({
        data: {
          patientId: patient.id,
          doctorId: input.doctorId,
          hospitalId: input.hospitalId,
          hospitalMedicalRecordId: record.id,
          doctorEmploymentId: input.doctorEmploymentId,
          role: 'primary',
          ...(UUID.test(input.actorId) ? { grantedBy: input.actorId } : {}),
        },
      });

      if (onCreated !== undefined) await onCreated(tx);

      return tx.patient.findUniqueOrThrow({ where: { id: patient.id }, select: PATIENT_SELECT });
    });
  }

  /**
   * Status, risk level and the medical note go to the state of this hospital
   * only; the contact details are the person's and go to the patient row. A row that has nothing
   * to change is not written, so one hospital's risk level leaves no trace on
   * what the others read.
   */
  async update(
    { patientId, hospitalId, hospitalMedicalRecordId }: ChartScope,
    actorId: string,
    data: {
      readonly status?: PatientStatus | undefined;
      readonly riskLevel?: RiskLevel | undefined;
      readonly phone?: string | undefined;
      readonly email?: string | null | undefined;
      readonly address?: string | null | undefined;
      readonly medicalNotes?: string | null | undefined;
    },
    /** ADR-055: the `chartVersion` the client's `If-Match` named. */
    expected?: Date,
  ): Promise<{ readonly row: PatientRow; readonly before: HospitalStateRow } | null> {
    const { status, riskLevel, medicalNotes, ...person } = data;
    const writesPerson = Object.values(person).some((value) => value !== undefined);
    // `null` with nothing written: the version is stale, or the chart was
    // removed after the caller's reach check (#280).
    return this.prisma.$transaction(async (tx) => {
      // The three rows are locked, always in this order, before the version is
      // compared: nothing can change between the comparison and the writes.
      const [patient] = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT updated_at AS "updatedAt" FROM patients
         WHERE id = ${patientId}::uuid AND deleted_at IS NULL
         ${writesPerson ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`}`;
      if (patient === undefined) return null;
      const held = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM hospital_medical_records
         WHERE id = ${hospitalMedicalRecordId}::uuid AND hospital_id = ${hospitalId}::uuid
           AND patient_id = ${patientId}::uuid AND deleted_at IS NULL
           FOR SHARE`;
      if (held.length === 0) return null;
      const key = { hospitalMedicalRecordId, hospitalId, patientId };
      await tx.$queryRaw`
        SELECT 1 AS locked FROM hospital_patient_states
         WHERE hospital_medical_record_id = ${hospitalMedicalRecordId}::uuid FOR NO KEY UPDATE`;
      const before = await tx.hospitalPatientState.findUniqueOrThrow({
        where: { hospitalMedicalRecordId_hospitalId_patientId: key },
        select: STATE_SELECT,
      });
      if (
        expected !== undefined &&
        chartVersion(patient.updatedAt, before.updatedAt).getTime() !== expected.getTime()
      ) {
        return null;
      }

      if (writesPerson) {
        await tx.patient.updateMany({
          where: { id: patientId, deletedAt: null },
          data: patientData(person, actorId),
        });
      }
      if (status !== undefined || riskLevel !== undefined || medicalNotes !== undefined) {
        await tx.hospitalPatientState.updateMany({
          where: key,
          data: {
            ...(status === undefined ? {} : { status }),
            ...(medicalNotes === undefined ? {} : { medicalNotes }),
            // Also for the level it already has: that confirms it. The database
            // writes its own name and time over these two.
            ...(riskLevel === undefined
              ? {}
              : { riskLevel, riskAssessedAt: new Date(), riskAssessedBy: UUID.test(actorId) ? actorId : null }),
          },
        });
      }
      const row = await tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: PATIENT_SELECT });
      return { row, before };
    });
  }

  /**
   * Soft deactivation — API §4: "patient deletion does not exist".
   *
   * One hospital removes the patient from **its own** list (DR-03): the
   * `deleted_at` of its Hospital Medical Record, its own status, and its care
   * assignments. The patient row, and every other hospital's record, state and
   * assignments, are not touched. DB §7 is categorical that PHI is never
   * hard-deleted, and nothing here deletes a row: a booking at this hospital
   * opens the record again (`PatientBookingRepository.book`).
   *
   * Answers the hospital's participants of the patient's conversations and the
   * doctors whose care ended with it, `null` when the hospital has removed the
   * patient already, or that a critical result waits for a review there: nobody
   * would treat the patient any more, and nobody would be told.
   */
  async deactivate({
    patientId,
    hospitalId,
    hospitalMedicalRecordId,
  }: ChartScope): Promise<{
    readonly badges: readonly string[];
    readonly treatingDoctorsEnded: readonly string[];
  } | 'critical_result_waits' | null> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      // The patient first, as `update` locks them: one who is gone altogether has no chart to remove.
      const [patient] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM patients
         WHERE id = ${patientId}::uuid AND deleted_at IS NULL FOR SHARE`;
      if (patient === undefined) return null;
      // A value being entered now locks its order: after this it is either in
      // the answer below, or its entry finds the patient removed.
      await tx.$queryRaw`
        SELECT 1 AS locked FROM lab_orders
         WHERE patient_id = ${patientId}::uuid AND hospital_id = ${hospitalId}::uuid ORDER BY id FOR SHARE`;
      // The rule of `hospital_medical_records_removal_guard`, by which the
      // database refuses the removal itself.
      const [critical] = await tx.$queryRaw<{ waits: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM lab_orders o
           WHERE o.patient_id = ${patientId}::uuid AND o.hospital_id = ${hospitalId}::uuid
             AND o.has_critical_result AND o.deleted_at IS NULL
             AND (o.reviewed_at IS NULL OR EXISTS (
               SELECT 1 FROM lab_results r
                WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL
                  AND r.flag IN ('critical-low', 'critical-high') AND r.resulted_at > o.reviewed_at))) AS waits`;
      if (critical?.waits !== false) return 'critical_result_waits';
      const removed = await tx.hospitalMedicalRecord.updateMany({
        where: { id: hospitalMedicalRecordId, hospitalId, patientId, deletedAt: null },
        data: { deletedAt: now },
      });
      if (removed.count !== 1) return null;
      await tx.hospitalPatientState.updateMany({
        where: { hospitalMedicalRecordId, hospitalId, patientId },
        data: { status: 'DISCHARGED' },
      });
      // `system`: only a Hospital Admin ends an assignment as themselves
      // (D-065-05), and a doctor can remove the patient.
      const ended = await runAsSystemWithin(tx, () =>
        tx.patientDoctorAssignment.updateManyAndReturn({
          where: { patientId, hospitalId, revokedAt: null },
          data: { revokedAt: now },
          select: { doctorId: true },
        }),
      );
      // The hospital's staff can no longer open their conversations with the
      // patient (#203), so what was unread must not stay on a badge. The
      // patient still reads them and keeps their own count. `system`: the
      // caller need not be a party to them. Every row, not only those with a
      // count: the update then waits for a message being sent right now.
      const cleared = await runAsSystemWithin(tx, () =>
        tx.conversationParticipant.updateManyAndReturn({
          where: {
            conversation: { is: { withPatient: true, patientId, hospitalId } },
            NOT: { user: { is: { patient: { is: { id: patientId } } } } },
          },
          data: { unreadCount: 0 },
          select: { userId: true },
        }),
      );
      return {
        badges: cleared.map(({ userId }) => userId),
        treatingDoctorsEnded: ended.map(({ doctorId }) => doctorId),
      };
    });
  }

  /** The chronic-condition rows for a list of names, from the vocabulary. */
  async conditionIdsByName(
    names: readonly string[],
  ): Promise<{ ids: readonly string[]; unknown: readonly string[] }> {
    if (names.length === 0) return { ids: [], unknown: [] };

    const rows = await this.prisma.db.chronicCondition.findMany({
      where: { name: { in: [...names] } },
      select: { id: true, name: true },
    });

    const found = new Set(rows.map((row) => row.name));

    return {
      ids: rows.map((row) => row.id),
      unknown: names.filter((name) => !found.has(name)),
    };
  }

  /**
   * Records an allergy, or restores the same allergen's withdrawn row.
   *
   * ## Why a restore and not always an insert
   *
   * The unique index does not count removed rows (#271, migration
   * 20261212100000), so an insert would be accepted. Putting the removed row
   * back instead keeps its id and provenance: "re-add" means "restore".
   *
   * The key is the one that index uses. `ChartScope` always carries the
   * Hospital Medical Record, so this route only ever writes the hospital
   * index — never the legacy `(patient_id, allergen)` one, and a legacy
   * (unattributed) row is never pulled into a hospital's chart here. The
   * patient and hospital are matched too, as a second fence.
   *
   * One transaction, lookup first: Postgres aborts a transaction on a
   * unique violation, so "insert, catch, restore" cannot share one. `tx` is
   * the raw client (no soft-delete extension), so `deletedAt` is stated.
   * The restore is conditional on the row still being deleted: a
   * concurrent restore that won leaves this one moving nothing, and it
   * falls through to the insert, whose unique violation the service
   * answers as the ordinary 409.
   */
  async createAllergy(input: {
    readonly scope: ChartScope;
    readonly actorId: string;
    readonly allergen: string;
    readonly severity: AllergySeverity;
    readonly reaction: string;
    readonly notes?: string | null | undefined;
  }): Promise<{ readonly row: AllergyRow; readonly restored: boolean }> {
    // A signature under way must not miss this allergy.
    return withPatientPrescribingLock(this.prisma, input.scope.patientId, async (tx) => {
      const withdrawn = await tx.patientAllergy.findFirst({
        where: {
          hospitalMedicalRecordId: input.scope.hospitalMedicalRecordId,
          patientId: input.scope.patientId,
          hospitalId: input.scope.hospitalId,
          allergen: input.allergen,
          deletedAt: { not: null },
        },
        // Several removed rows can share the allergen since the partial
        // uniques (#271): a rename can move a live row onto a removed row's
        // allergen, and that row can be removed in turn. Restore the one
        // removed last, the chart's latest state of this allergen; `id`
        // breaks a tie so the choice never depends on the scan order.
        orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });

      if (withdrawn !== null) {
        // The new request's fields, as a fresh record would carry them —
        // `notes` included, so a withdrawn row's notes do not come back
        // unasked. `recordedAt`/`recordedBy` name this recording; the
        // original `createdBy` stays as provenance. The tenant columns are
        // not touched (their trigger refuses a reassignment).
        const moved = await tx.patientAllergy.updateMany({
          where: { id: withdrawn.id, deletedAt: { not: null } },
          data: {
            deletedAt: null,
            severity: input.severity,
            reaction: input.reaction,
            notes: input.notes ?? null,
            recordedAt: new Date(),
            ...(UUID.test(input.actorId)
              ? { recordedBy: input.actorId, updatedBy: input.actorId }
              : { recordedBy: null }),
          },
        });

        if (moved.count === 1) {
          const row = await tx.patientAllergy.findUniqueOrThrow({
            where: { id: withdrawn.id },
            select: ALLERGY_SELECT,
          });
          return { row, restored: true };
        }
      }

      // Recorded at the acting clinician's hospital, against the patient's
      // record there (§2.7, F-06) — the reach the service resolved, which is
      // also what makes the hospital-scoped duplicate index see it.
      const row = await tx.patientAllergy.create({
        data: {
          patientId: input.scope.patientId,
          hospitalId: input.scope.hospitalId,
          hospitalMedicalRecordId: input.scope.hospitalMedicalRecordId,
          allergen: input.allergen,
          severity: input.severity,
          reaction: input.reaction,
          ...(input.notes === undefined ? {} : { notes: input.notes }),
          ...(UUID.test(input.actorId)
            ? { recordedBy: input.actorId, createdBy: input.actorId }
            : {}),
        },
        select: ALLERGY_SELECT,
      });
      return { row, restored: false };
    });
  }

  /** Scoped by patient: an allergy id from another chart matches nothing. */
  async updateAllergy(
    scope: ChartScope,
    allergyId: string,
    actorId: string,
    data: {
      readonly allergen?: string | undefined;
      readonly severity?: AllergySeverity | undefined;
      readonly reaction?: string | undefined;
      readonly notes?: string | null | undefined;
    },
  ): Promise<AllergyRow | null> {
    if (!UUID.test(allergyId)) return null;

    // A signature under way must not miss the allergy's new name.
    return withPatientPrescribingLock(this.prisma, scope.patientId, async (tx) => {
      const moved = await tx.patientAllergy.updateMany({
        // `deletedAt: null`: the soft-delete extension does not filter
        // `updateMany`, so without it a removed allergy was still edited (200)
        // and removed again (204). A removed row answers 404, like an unknown id.
        where: { id: allergyId, patientId: scope.patientId, hospitalId: scope.hospitalId, deletedAt: null },
        data: {
          ...(data.allergen === undefined ? {} : { allergen: data.allergen }),
          ...(data.severity === undefined ? {} : { severity: data.severity }),
          ...(data.reaction === undefined ? {} : { reaction: data.reaction }),
          ...(data.notes === undefined ? {} : { notes: data.notes }),
          ...(UUID.test(actorId) ? { updatedBy: actorId } : {}),
        },
      });

      if (moved.count === 0) return null;

      return tx.patientAllergy.findUniqueOrThrow({
        where: { id: allergyId },
        select: ALLERGY_SELECT,
      });
    });
  }

  /**
   * Soft-removes an allergy. Returns rows moved — 0 or 1.
   *
   * Soft, like every clinical row: an allergy that was recorded and then
   * withdrawn is a clinical fact, and the safety screen's history needs
   * to be able to say it was once believed.
   */
  async removeAllergy(scope: ChartScope, allergyId: string, actorId: string): Promise<number> {
    if (!UUID.test(allergyId)) return 0;

    const result = await this.prisma.db.patientAllergy.updateMany({
      // `deletedAt: null`: the soft-delete extension does not filter
      // `updateMany`, so without it a removed allergy was still edited (200)
      // and removed again (204). A removed row answers 404, like an unknown id.
      where: { id: allergyId, patientId: scope.patientId, hospitalId: scope.hospitalId, deletedAt: null },
      data: { deletedAt: new Date(), ...(UUID.test(actorId) ? { updatedBy: actorId } : {}) },
    });

    return result.count;
  }

  /**
   * One window of this hospital's allergies on the chart (#282). The hospital
   * is in the `where`, not filtered afterwards: a limit applied first would
   * let another hospital's rows push this one's out.
   *
   * For the profile and the paged list only. Prescribing reads the whole
   * list, and must never be given a window of it.
   */
  allergies(scope: ChartScope, window: RowWindow): Promise<readonly AllergyRow[]> {
    return this.prisma.db.patientAllergy.findMany({
      where: { patientId: scope.patientId, hospitalId: scope.hospitalId },
      select: ALLERGY_SELECT,
      orderBy: [{ recordedAt: 'desc' }, { id: 'asc' }],
      ...window,
    });
  }

  countAllergies(scope: ChartScope): Promise<number> {
    return this.prisma.db.patientAllergy.count({
      where: { patientId: scope.patientId, hospitalId: scope.hospitalId },
    });
  }

  alerts(scope: ChartScope, activeOnly: boolean, window: RowWindow): Promise<readonly AlertRow[]> {
    return this.prisma.db.patientClinicalAlert.findMany({
      where: alertsWhere(scope, activeOnly),
      select: ALERT_SELECT,
      orderBy: [{ severity: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }],
      ...window,
    });
  }

  countAlerts(scope: ChartScope, activeOnly: boolean): Promise<number> {
    return this.prisma.db.patientClinicalAlert.count({ where: alertsWhere(scope, activeOnly) });
  }

  createAlert(input: {
    readonly scope: ChartScope;
    readonly actorId: string;
    readonly severity: AlertSeverity;
    readonly message: string;
  }): Promise<AlertRow> {
    return this.prisma.db.patientClinicalAlert.create({
      data: {
        patientId: input.scope.patientId,
        hospitalId: input.scope.hospitalId,
        hospitalMedicalRecordId: input.scope.hospitalMedicalRecordId,
        severity: input.severity,
        message: input.message,
        ...(UUID.test(input.actorId)
          ? { createdBy: input.actorId, updatedBy: input.actorId }
          : {}),
      },
      select: ALERT_SELECT,
    });
  }

  async updateAlert(
    scope: ChartScope,
    alertId: string,
    actorId: string,
    data: {
      readonly severity?: AlertSeverity | undefined;
      readonly message?: string | undefined;
      readonly active?: boolean | undefined;
      readonly reason?: string | undefined;
    },
  ): Promise<AlertRow | null> {
    if (!UUID.test(alertId)) return null;

    const moved = await this.prisma.db.patientClinicalAlert.updateMany({
      where: { id: alertId, patientId: scope.patientId, hospitalId: scope.hospitalId, deletedAt: null },
      data: {
        ...(data.severity === undefined ? {} : { severity: data.severity }),
        ...(data.message === undefined ? {} : { message: data.message }),
        ...(data.active === undefined ? {} : { active: data.active }),
        // Written on resolution only (the schema refuses a reason without
        // `active: false`). A resolution without one clears the previous
        // resolution's reason rather than leaving it to describe this one.
        ...(data.active === false ? { resolutionReason: data.reason ?? null } : {}),
        ...(UUID.test(actorId) ? { updatedBy: actorId } : {}),
      },
    });

    if (moved.count === 0) return null;

    return this.prisma.db.patientClinicalAlert.findUniqueOrThrow({
      where: { id: alertId },
      select: ALERT_SELECT,
    });
  }

  /**
   * The profile bundle's satellites, in one round trip each (API §4.4).
   *
   * `emergencyContacts`, `allergies` and `alerts` stop at `UNPAGED_TAKE`
   * rows: the caller must refuse a list longer than `UNPAGED_ROW_LIMIT`,
   * not show it.
   */
  async bundleFor(scope: ChartScope): Promise<{
    latestVitals: Prisma.PatientVitalSignGetPayload<{
      select: {
        recordedAt: true;
        bloodPressureSystolic: true;
        bloodPressureDiastolic: true;
        heartRateBpm: true;
        temperatureC: true;
        respiratoryRate: true;
        oxygenSaturation: true;
        weightKg: true;
        heightCm: true;
        bmi: true;
      };
    }> | null;
    medications: readonly Prisma.PatientMedicationGetPayload<{
      select: {
        id: true;
        name: true;
        dosage: true;
        frequency: true;
        status: true;
        startDate: true;
        endDate: true;
        prescription: { select: { publicId: true } };
      };
    }>[];
    activeMedications: number;
    conditions: readonly string[];
    emergencyContacts: readonly Prisma.PatientEmergencyContactGetPayload<{
      select: { id: true; name: true; relationship: true; phone: true; isPrimary: true };
    }>[];
    allergies: readonly AllergyRow[];
    alerts: readonly AlertRow[];
  }> {
    const whole = { skip: 0, take: UNPAGED_TAKE };
    const active = { patientId: scope.patientId, hospitalId: scope.hospitalId, status: 'ACTIVE' } as const;
    const [
      latestVitals,
      medications,
      activeMedications,
      conditions,
      emergencyContacts,
      allergies,
      alerts,
    ] = await Promise.all([
      this.prisma.db.patientVitalSign.findFirst({
        where: { patientId: scope.patientId, hospitalId: scope.hospitalId },
        select: {
          recordedAt: true,
          bloodPressureSystolic: true,
          bloodPressureDiastolic: true,
          heartRateBpm: true,
          temperatureC: true,
          respiratoryRate: true,
          oxygenSaturation: true,
          weightKg: true,
          heightCm: true,
          bmi: true,
        },
        orderBy: { recordedAt: 'desc' },
      }),
      this.prisma.db.patientMedication.findMany({
        where: active,
        select: {
          id: true,
          name: true,
          dosage: true,
          frequency: true,
          status: true,
          startDate: true,
          endDate: true,
          // RM M13.6 — Rx-linked or externally reported. See the field's
          // note on `PatientMedicationView` for why the card must say.
          prescription: { select: { publicId: true } },
        },
        orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
        // The summary card, not the tab. §4.5's `/medications` is the
        // full list; ten is what the card can show without scrolling.
        take: 10,
      }),
      // The card says how many there are, which ten rows cannot (#538).
      this.prisma.db.patientMedication.count({ where: active }),
      // As this hospital recorded them; another hospital's are its own (DR-03).
      this.prisma.db.hospitalMedicalRecordCondition.findMany({
        where: { patientId: scope.patientId, hospitalId: scope.hospitalId },
        select: { condition: { select: { name: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      // Each hospital has its own contacts for the patient (ADR-065).
      this.prisma.db.patientEmergencyContact.findMany({
        where: { patientId: scope.patientId, hospitalId: scope.hospitalId },
        select: { id: true, name: true, relationship: true, phone: true, isPrimary: true },
        orderBy: { isPrimary: 'desc' },
        take: UNPAGED_TAKE,
      }),
      this.allergies(scope, whole),
      this.alerts(scope, true, whole),
    ]);

    return {
      latestVitals,
      medications,
      activeMedications,
      conditions: conditions.map((row) => row.condition.name),
      emergencyContacts,
      allergies,
      alerts,
    };
  }

  /** The `doctors.id` behind a user, for care scoping on the list. */
  /**
   * The doctor's active employment at an ACTIVE hospital: where a patient
   * they register is recorded (DR-05, §2.7). `null` when the account has no
   * doctor row or no such employment.
   */
  async clinicalEmploymentForUser(
    userId: string,
  ): Promise<{ doctorId: string; employmentId: string; hospitalId: string } | null> {
    if (!UUID.test(userId)) return null;
    const employment = await this.prisma.db.doctorEmployment.findFirst({
      where: {
        endedAt: null,
        doctor: { is: { userId, deletedAt: null } },
        hospital: { is: { status: 'ACTIVE', deletedAt: null } },
      },
      select: { id: true, doctorId: true, hospitalId: true },
    });
    return employment === null
      ? null
      : { doctorId: employment.doctorId, employmentId: employment.id, hospitalId: employment.hospitalId };
  }

  async doctorIdForUser(userId: string): Promise<string | null> {
    if (!UUID.test(userId)) return null;

    const doctor = await this.prisma.db.doctor.findUnique({
      where: { userId },
      select: { id: true },
    });

    return doctor?.id ?? null;
  }

  /** The next free sequence value behind the `PT-…` handle and the MRN. */
  async nextIdentitySequence(): Promise<number> {
    const rows = await this.prisma.$queryRaw<
      Array<{ value: bigint }>
    >`SELECT nextval('patient_identity_seq') AS value`;

    return Number(rows[0]?.value ?? 1);
  }

  /**
   * The masked directory's filter: the hospital, and one search term. A term
   * is any part of the `PT-…` handle, which every row shows, or a **whole**
   * name. Nothing else in `criteria` applies here, and a phone number or an
   * MRN is not a search term (`PatientService` refuses both).
   */
  private async directoryWhere(
    { q, scope }: PatientListCriteria,
    hospitalId: string,
  ): Promise<Prisma.PatientWhereInput> {
    const where: Prisma.PatientWhereInput = {
      hospitalMedicalRecords: { some: { hospitalId, deletedAt: null } },
    };
    if (q === undefined) return where;

    switch (scope ?? detectScope(q)) {
      case 'id':
        return { ...where, publicId: { contains: q, mode: 'insensitive' } };
      case 'name':
        return { ...where, id: { in: await this.namedExactly(q, hospitalId) } };
      default:
        return { ...where, id: { in: [] } };
    }
  }

  /**
   * Ids of the hospital's patients whose whole name is the term, in any letter
   * case. SQL rather than Prisma's `equals` + `mode: 'insensitive'`, which
   * compiles to `ILIKE` and would read `%` and `_` in the term as wildcards.
   */
  private async namedExactly(name: string, hospitalId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id
        FROM patients p
        JOIN hospital_medical_records r ON r.patient_id = p.id AND r.hospital_id = ${hospitalId}::uuid
         AND r.deleted_at IS NULL
       WHERE p.deleted_at IS NULL AND lower(p.full_name) = lower(${name})`;
    return rows.map((row) => row.id);
  }

  private whereFor(
    care: { readonly doctorId: string; readonly hospitalId: string },
    criteria: PatientListCriteria,
  ): Prisma.PatientWhereInput {
    const now = Date.now();

    return {
      // "My patients" at the doctor's current hospital (DR-05, F-01): a
      // live assignment made there, and the patient's record there. An
      // assignment from a hospital the doctor has left lists nobody.
      // `revokedAt: null` is what makes removing a doctor from a patient's
      // care actually remove them from the list.
      careAssignments: {
        some: { doctorId: care.doctorId, hospitalId: care.hospitalId, revokedAt: null },
      },
      // Status, risk level and conditions are asked of that record too: they
      // are this hospital's own, and another hospital's must not decide which
      // patients a filter finds (DR-03). `deletedAt` is stated: the
      // soft-delete extension does not rewrite a relation filter.
      hospitalMedicalRecords: {
        some: {
          hospitalId: care.hospitalId,
          deletedAt: null,
          ...(criteria.status === undefined && criteria.riskLevel === undefined
            ? {}
            : {
                state: {
                  is: {
                    ...(criteria.status === undefined ? {} : { status: criteria.status }),
                    ...(criteria.riskLevel === undefined ? {} : { riskLevel: criteria.riskLevel }),
                  },
                },
              }),
          ...(criteria.condition === undefined
            ? {}
            : { chronicConditions: { some: { deletedAt: null, condition: { name: criteria.condition } } } }),
        },
      },
      ...searchWhere(criteria.q, criteria.scope),
      ...(criteria.gender === undefined ? {} : { gender: criteria.gender }),
      // Age is derived, so the filter is expressed as a date-of-birth
      // range — which is what an index can serve. `ageMin` is the *older*
      // bound, so it becomes the *earlier* birth date, and getting that
      // backwards silently returns the complement of what was asked.
      ...(criteria.ageMin === undefined && criteria.ageMax === undefined
        ? {}
        : {
            dateOfBirth: {
              ...(criteria.ageMax === undefined
                ? {}
                : { gte: birthDateForAge(criteria.ageMax + 1, now) }),
              ...(criteria.ageMin === undefined
                ? {}
                : { lte: birthDateForAge(criteria.ageMin, now) }),
            },
          }),
      ...(criteria.lastVisitFrom === undefined && criteria.lastVisitTo === undefined
        ? {}
        : {
            lastVisitAt: {
              ...(criteria.lastVisitFrom === undefined ? {} : { gte: criteria.lastVisitFrom }),
              ...(criteria.lastVisitTo === undefined ? {} : { lte: criteria.lastVisitTo }),
            },
          }),
      ...(criteria.bloodType === undefined ? {} : { bloodType: criteria.bloodType }),
      // The same allergy rows the list projects (`deletedAt: null`, stated
      // explicitly: the soft-delete extension does not rewrite a relation
      // filter), and RLS applies to this subquery exactly as to the projection.
      ...(criteria.allergy === undefined
        ? {}
        : criteria.allergy === 'none'
          ? { allergies: { none: { deletedAt: null } } }
          : {
              allergies: {
                some: { deletedAt: null, ...(criteria.allergy === 'severe' ? { severity: 'SEVERE' as const } : {}) },
              },
            }),
      ...(criteria.hasUpcoming === undefined
        ? {}
        : {
            appointments: criteria.hasUpcoming
              ? {
                  some: {
                    startsAt: { gte: new Date(now) },
                    status: { in: [...LIVE_APPOINTMENT_STATUSES] },
                  },
                }
              : {
                  none: {
                    startsAt: { gte: new Date(now) },
                    status: { in: [...LIVE_APPOINTMENT_STATUSES] },
                  },
                },
          }),
    };
  }
}

/**
 * The identifier auto-detect of API §4.1.
 *
 * The shape of the input decides which column to probe, and an explicit
 * `scope` overrides the guess. Each branch is a single trigram-indexed
 * `contains`, so the detection is about *precision* rather than cost — a
 * clinician typing a phone number should not get every patient whose
 * name contains those digits.
 */
function searchWhere(
  q: string | undefined,
  scope: PatientListCriteria['scope'],
): Prisma.PatientWhereInput {
  if (q === undefined) return {};

  const resolved = scope ?? detectScope(q);

  switch (resolved) {
    case 'id':
      return { publicId: { contains: q, mode: 'insensitive' } };
    case 'phone':
      return { phone: { contains: q } };
    case 'mrn':
      return { mrn: { contains: q, mode: 'insensitive' } };
    case 'name':
    default:
      return { fullName: { contains: q, mode: 'insensitive' } };
  }
}

/**
 * Which identifier a search term looks like.
 *
 * **The order is the whole function.** The three numeric patterns
 * overlap, and each is a subset of the one below it:
 *
 *  · `PT-2009` matches the MRN pattern and the phone pattern.
 *  · `4411-27` matches the phone pattern — it is seven characters of
 *    digits and a dash — which is why MRN is tested *before* phone.
 *    Getting this backwards is not a near miss: an MRN searched against
 *    `patients.phone` finds nothing, so a clinician typing the number on
 *    a wristband gets "no results" for a patient who is standing in
 *    front of them.
 *
 * Anything left is a name, which is the safe default — a name search
 * over a phone number returns nothing rather than something wrong.
 */
export function detectScope(q: string): NonNullable<PatientListCriteria['scope']> {
  const trimmed = q.trim();

  if (/^pt-/i.test(trimmed)) return 'id';
  if (/^\d+-\d+$/.test(trimmed)) return 'mrn';
  if (/^\+?[\d\s()-]{7,}$/.test(trimmed)) return 'phone';

  return 'name';
}

/** The birth date of someone turning exactly `age` today, in UTC. */
function birthDateForAge(age: number, now: number): Date {
  const today = new Date(now);
  return new Date(
    Date.UTC(today.getUTCFullYear() - age, today.getUTCMonth(), today.getUTCDate()),
  );
}

function orderFor(sort: PatientListCriteria['sort']): Prisma.PatientOrderByWithRelationInput {
  switch (sort) {
    case 'name:desc':
      return { fullName: 'desc' };
    case 'lastVisit:desc':
      // Nulls last: a patient who has never visited is not the most
      // recent one, and sorting them to the top of "most recent first"
      // would say they are.
      return { lastVisitAt: { sort: 'desc', nulls: 'last' } };
    case 'lastVisit:asc':
      return { lastVisitAt: { sort: 'asc', nulls: 'last' } };
    case 'registered:desc':
      return { registeredAt: 'desc' };
    case 'name:asc':
    default:
      return { fullName: 'asc' };
  }
}
