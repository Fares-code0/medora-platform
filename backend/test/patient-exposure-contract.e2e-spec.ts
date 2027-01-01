import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  WAITING_SELECT,
  QUEUE_SELECT,
} from '../src/modules/administration/repositories/operations.repository';
import {
  DETAIL_SELECT,
  SUMMARY_SELECT,
} from '../src/modules/appointments/repositories/patient-appointment.repository';
import { toOversightView } from '../src/modules/appointments/services/appointment-projection';
import {
  type Enrichment,
  toDetail,
  toSummary,
} from '../src/modules/appointments/services/patient-appointment.service';
import { toView as toLabView } from '../src/modules/labs/services/patient-lab-status.service';
import { maskPatientIdentity } from '../src/shared/phi';
import { PROFILE_SELECT } from '../src/modules/users/repositories/self-profile.repository';
import {
  APPOINTMENT_DETAIL_EXTRA_FIELDS,
  APPOINTMENT_DOCTOR_FIELDS,
  APPOINTMENT_EVENT_FIELDS,
  APPOINTMENT_SUMMARY_FIELDS,
  COLUMN_RULES,
  LAB_STATUS_FIELDS,
  PROFILE_PATIENT_FIELDS,
  STAFF_FORBIDDEN_CLINICAL_KEYS,
} from './support/patient-exposure.contract';

/**
 * ADR-054 — the patient-visible projection contract. Pure: no database.
 * (It carries the `e2e-spec` suffix only because the vitest `include` globs
 * pick up `test/**\/*.e2e-spec.ts`; the live-HTTP half is in
 * `clinical-exposure-boundaries.e2e-spec.ts`.)
 *
 * Fails when a new column or DTO field could reach a patient (or a
 * non-clinical staff role) without somebody classifying it in
 * `support/patient-exposure.contract.ts`.
 */

const SCHEMA_DIR = join(__dirname, '..', 'prisma', 'schema');
const MIGRATIONS_DIR = join(__dirname, '..', 'prisma', 'migrations');

/** Scalar (non-relation) field names per model, parsed from the Prisma schema. */
function scalarFields(): Map<string, Set<string>> {
  const text = readdirSync(SCHEMA_DIR)
    .filter((file) => file.endsWith('.prisma'))
    .map((file) => readFileSync(join(SCHEMA_DIR, file), 'utf8'))
    .join('\n');
  const blocks = [...text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)];
  const modelNames = new Set(blocks.map((match) => match[1]!));
  const enumNames = new Set([...text.matchAll(/^enum (\w+) \{/gm)].map((match) => match[1]!));
  const out = new Map<string, Set<string>>();
  for (const [, name, body] of blocks) {
    const fields = new Set<string>();
    for (const line of body!.split(/\r?\n/)) {
      const match = /^\s{2}(\w+)\s+(\w+)(\?|\[\])?/.exec(line);
      if (match === null || line.trim().startsWith('//') || line.trim().startsWith('@@')) continue;
      const [, field, type, modifier] = match;
      if (modifier === '[]') continue;
      if (modelNames.has(type!) && !enumNames.has(type!)) continue;
      fields.add(field!);
    }
    out.set(name!, fields);
  }
  return out;
}

const selectedScalars = (select: Record<string, unknown>): string[] =>
  Object.entries(select)
    .filter(([, value]) => value === true)
    .map(([key]) => key);

describe('column classification covers every column of the patient-facing tables', () => {
  const schema = scalarFields();

  for (const [model, rules] of Object.entries(COLUMN_RULES)) {
    it(`${model}: every column is classified, and none is stale`, () => {
      const columns = schema.get(model);
      expect(columns, `model ${model} not found in the Prisma schema`).toBeDefined();
      const unclassified = [...columns!].filter((column) => !(column in rules));
      const stale = Object.keys(rules).filter((column) => !columns!.has(column));
      expect(unclassified, `${model}: new column(s) need an ADR-054 classification`).toEqual([]);
      expect(stale, `${model}: classified column(s) no longer exist`).toEqual([]);
    });
  }
});

describe('repository selects read only classified, non-withheld columns', () => {
  const rule = (model: string, column: string) => COLUMN_RULES[model]![column];

  it('appointments (list + detail)', () => {
    for (const select of [SUMMARY_SELECT, DETAIL_SELECT]) {
      for (const column of selectedScalars(select)) {
        expect(rule('Appointment', column)?.treatment, `appointments.${column}`).toMatch(
          /^(projected|join)$/,
        );
      }
    }
    // Exactly the doctor columns the patient-safe projection lists (contract §3).
    expect(Object.keys(SUMMARY_SELECT.doctor.select).sort()).toEqual(
      [...APPOINTMENT_DOCTOR_FIELDS].sort(),
    );
    // Relations contribute a name only.
    expect(SUMMARY_SELECT.department.select).toEqual({ name: true });
    expect(SUMMARY_SELECT.visitType.select).toEqual({ name: true });
  });

  it('appointment events never read the staff actor name or the detail blob', () => {
    const select = DETAIL_SELECT.events.select;
    for (const column of selectedScalars(select)) {
      expect(rule('AppointmentEvent', column)?.treatment, `appointment_events.${column}`).toMatch(
        /^(projected|join)$/,
      );
    }
    expect(Object.keys(select)).not.toContain('actorName');
    expect(Object.keys(select)).not.toContain('detail');
  });

  it('lab status (ADR-050)', () => {
    // The view is the projection (#236): its last definition in the migrations.
    const definitions = readdirSync(MIGRATIONS_DIR)
      .sort()
      .map((name) => join(MIGRATIONS_DIR, name, 'migration.sql'))
      .filter((file) => existsSync(file))
      .flatMap((file) => [
        ...readFileSync(file, 'utf8').matchAll(/VIEW public\.patient_lab_order_status\b[^;]*?AS\s+SELECT ([\s\S]*?)\s+FROM/g),
      ]);
    const columns = definitions.at(-1)![1]!.split(',').map((column) => column.trim());
    const ofOrder = columns.filter((column) => column.startsWith('o.')).map((column) => column.slice(2));
    expect(ofOrder).toHaveLength(8);
    for (const column of ofOrder) {
      const field = column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
      expect(rule('LabOrder', field)?.treatment, `lab_orders.${column}`).toMatch(/^(projected|join)$/);
    }
    expect(columns.filter((column) => !column.startsWith('o.'))).toEqual([
      't.name AS test_name',
      't.category AS test_category',
      't.specimen_type',
    ]);
  });

  it('profile patient (contract P2.1)', () => {
    const columns = selectedScalars(PROFILE_SELECT.patient.select);
    for (const column of columns) {
      expect(rule('Patient', column)?.treatment, `patients.${column}`).toBe('projected');
    }
    // `medicalNotes`, `riskLevel`, `status`, `mrn`, `assignedDoctorId` are withheld (contract P2.1).
    for (const withheld of ['medicalNotes', 'riskLevel', 'status', 'mrn', 'assignedDoctorId']) {
      expect(columns).not.toContain(withheld);
    }
  });
});

describe('mappers emit exactly the allowlist, whatever the row carries', () => {
  const SENTINEL = 'SENTINEL-INTERNAL-VALUE';
  const doctor = {
    id: 'd',
    fullName: 'Dr X',
    title: null,
    specialty: 'Cardiology',
    photoUrl: null,
  };
  const baseRow = {
    id: 'internal-id',
    hospitalId: 'h1',
    doctorEmploymentId: 'e1',
    publicId: 'APT-1',
    startsAt: new Date('2027-01-01T09:00:00Z'),
    durationMin: 30,
    status: 'CONFIRMED',
    priority: 'NORMAL',
    reason: 'Follow-up',
    isNewPatient: false,
    isFollowUp: true,
    doctor,
    department: { name: 'Cardiology' },
    visitType: { name: 'Follow-up' },
    // Columns a careless `select`/spread would drag along.
    internalDiagnosis: SENTINEL,
    medicalNotes: SENTINEL,
    createdBy: SENTINEL,
    actorName: SENTINEL,
  };
  const context: Enrichment = {
    photo: (value) => value,
    hospitals: new Map([['h1', { name: 'H', timezone: 'UTC' }]]),
    pending: new Set(),
    employments: new Set(['e1']),
    now: new Date('2026-12-01T00:00:00Z'),
    viewerUserId: 'patient-user',
  };

  it('appointment summary', () => {
    const view = toSummary(baseRow, context);
    expect(Object.keys(view).sort()).toEqual([...APPOINTMENT_SUMMARY_FIELDS].sort());
    expect(JSON.stringify(view)).not.toContain(SENTINEL);
  });

  it('appointment detail and its events', () => {
    const row = {
      ...baseRow,
      notes: 'staff or patient text',
      cancelledReason: null,
      cancelledBy: null,
      events: [
        {
          action: 'approve',
          fromStatus: 'PENDING',
          toStatus: 'CONFIRMED',
          occurredAt: new Date('2026-11-30T00:00:00Z'),
          reason: 'Approved',
          actorId: 'u1',
          actor: { role: { code: 'reception' } },
          actorName: SENTINEL,
        },
      ],
    };
    const view = toDetail(row, context);
    expect(Object.keys(view).sort()).toEqual(
      [...APPOINTMENT_SUMMARY_FIELDS, ...APPOINTMENT_DETAIL_EXTRA_FIELDS]
        .filter((key) => key !== 'pendingRescheduleRequest') // added by `ownById`
        .sort(),
    );
    expect(Object.keys(view.events[0]!).sort()).toEqual([...APPOINTMENT_EVENT_FIELDS].sort());
    expect(view.events[0]!.actor).toBe('clinic');
    expect(JSON.stringify(view)).not.toContain(SENTINEL);
  });

  // #79 (owner decision 2026-12-10; option A of 2026-12-13): staff-typed free
  // text never reaches a patient response; the patient's own words do.
  it("withholds staff-authored free text and returns the patient's own", () => {
    const staff = 'STAFF-TEXT';
    const event = (actorId: string, reason: string) => ({
      action: 'cancel',
      fromStatus: 'CONFIRMED',
      toStatus: 'CANCELLED',
      occurredAt: new Date('2026-11-30T00:00:00Z'),
      reason,
      actorId,
      actor: { role: { code: actorId === 'patient-user' ? 'patient' : 'reception' } },
    });
    const clinicMade = toDetail(
      {
        ...baseRow,
        reason: staff,
        createdBy: 'staff-user',
        notes: staff,
        cancelledReason: staff,
        cancelledBy: 'staff-user',
        events: [event('staff-user', staff)],
      },
      context,
    );
    expect(clinicMade.reason).toBeNull();
    expect(clinicMade.notes).toBeNull();
    expect(clinicMade.cancelledReason).toBeNull();
    expect(clinicMade.events[0]!.reason).toBeNull();
    expect(JSON.stringify(clinicMade)).not.toContain(staff);

    const patientMade = toDetail(
      {
        ...baseRow,
        reason: 'My knee hurts',
        createdBy: 'patient-user',
        notes: 'Prefer mornings',
        cancelledReason: 'patient:schedule_conflict — PATIENT-NOTE',
        cancelledBy: 'patient-user',
        events: [event('patient-user', 'patient:schedule_conflict — PATIENT-NOTE'), event('patient-user', 'PATIENT-NOTE')],
      },
      context,
    );
    expect(patientMade.reason).toBe('My knee hurts');
    expect(patientMade.notes).toBe('Prefer mornings');
    expect(patientMade.cancelledReason).toBe('patient:schedule_conflict');
    expect(patientMade.events.map((entry) => entry.reason)).toEqual(['patient:schedule_conflict', null]);
    // The closed code only, never the text beside it (#79, ADR-061 decision 34).
    expect(JSON.stringify(patientMade)).not.toContain('PATIENT-NOTE');
  });

  it('lab status carries a fixed results marker and nothing from the order', () => {
    const view = toLabView(
      {
        publicId: 'LAB-1',
        status: 'COMPLETED',
        requestedAt: new Date(),
        collectedAt: null,
        completedAt: null,
        hospitalId: 'h1',
        test: { name: 'CBC', category: 'HEMATOLOGY', specimenType: 'BLOOD' },
        clinicalIndication: SENTINEL,
        interpretation: SENTINEL,
        hasCriticalResult: true,
      } as never,
      new Map([['h1', 'H']]),
    );
    expect(Object.keys(view).sort()).toEqual([...LAB_STATUS_FIELDS].sort());
    expect(view.results).toEqual({ available: false, reason: 'release_policy_pending' });
    expect(JSON.stringify(view)).not.toContain(SENTINEL);
  });

  it('the profile projection lists the same patient fields as the select', () => {
    // `id` is `publicId` on the wire; `age` is derived from `dateOfBirth`;
    // `bloodType` is not read at all (#79).
    const derived = ['age', 'bloodType'];
    const wire = PROFILE_PATIENT_FIELDS.filter((field) => !derived.includes(field)).map((field) =>
      field === 'id' ? 'publicId' : field,
    );
    expect(selectedScalars(PROFILE_SELECT.patient.select).sort()).toEqual(wire.sort());
  });
});

describe('non-clinical staff responses carry no clinical field', () => {
  const forbidden = new Set(STAFF_FORBIDDEN_CLINICAL_KEYS.map((key) => key.toLowerCase()));
  const clinicalKeysIn = (keys: Iterable<string>): string[] =>
    [...keys].filter((key) => forbidden.has(key.toLowerCase()));

  it('the Hospital-Admin / Platform-Admin oversight row', () => {
    const view = toOversightView(
      {
        id: 'i',
        publicId: 'APT-1',
        startsAt: new Date(),
        durationMin: 30,
        status: 'PENDING',
        notes: 'SENTINEL',
        reason: 'SENTINEL',
        visitType: { name: 'V' },
        department: null,
        doctor: { id: 'd', fullName: 'D', specialty: 'S' },
        patient: { publicId: 'PT-1', fullName: 'Real Name' },
      } as never,
      { stateSince: new Date(), reschedules: 0, lastNudgedAt: null },
      new Date(),
    );
    expect(clinicalKeysIn(Object.keys(view))).toEqual([]);
    expect(JSON.stringify(view)).not.toContain('SENTINEL');
    expect(JSON.stringify(view)).not.toContain('Real Name');
  });

  it('the masked patient directory row', () => {
    const view = maskPatientIdentity({
      patientId: 'PT-1',
      fullName: 'Real Name',
      mrn: 'MRN1',
      email: 'a@b.c',
      phone: '+100',
      dateOfBirth: '2000-01-01',
    });
    expect(clinicalKeysIn(Object.keys(view))).toEqual([]);
  });

  it('the reception queue and waiting-room selects', () => {
    expect(clinicalKeysIn(Object.keys(QUEUE_SELECT))).toEqual([]);
    expect(clinicalKeysIn(Object.keys(WAITING_SELECT))).toEqual([]);
    // ADR-054: the visit reason is withheld from queue readers (reception, hospital
    // admin). It is not even selected, so it cannot reach a mapper by accident.
    expect(Object.keys(QUEUE_SELECT)).not.toContain('reason');
    expect(Object.keys(WAITING_SELECT)).not.toContain('reason');
  });
});
