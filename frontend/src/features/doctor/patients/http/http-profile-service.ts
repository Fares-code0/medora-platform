import { apiClient } from '@/api/client';
import type { EntryKeyFor } from '@/api/entry-keys';
import {
  asRecord,
  fetchAllPages,
  LARGE_LIST_MAX_PAGES,
  malformedResponse,
  readArray,
  readBoolean,
  readData,
  readDay,
  readEnum,
  readNumber,
  readOptionalNumber,
  readOptionalDay,
  readOptionalString,
  readPage,
  readString,
  wholeOrPages,
} from '@/api/http';
import { toPatient } from '@/features/shared-domain/patient-identity';
import { isApiError } from '@/types/api';

import {
  PATIENT_NOT_FOUND,
  type EmergencyContactInput,
  type PatientProfileService,
} from '../model/profile-service';
import type {
  AllergyRecord,
  AllergySeverity,
  AppointmentRecord,
  ClinicalAlert,
  ClinicalNote,
  DocumentCategory,
  EmergencyContact,
  HistoryEventKind,
  MedicalHistoryEvent,
  MedicationRecord,
  MedicationStatus,
  PatientDocument,
  PatientProfileBundle,
  ProfileAppointmentStatus,
  ProfileTab,
  ProfileTabData,
  StudyCategory,
  StudyStatus,
  VitalSigns,
} from '../model/profile-types';

/**
 * The patient profile over HTTP (FE-10.2) — `backend/src/modules/patients`.
 *
 * `getProfile` reads API §4.4's bundle (`GET /patients/{id}/profile`:
 * header, allergies, latest vitals, current medications, chronic
 * conditions, emergency contacts, active alerts) and the appointments tab,
 * which the summary column always shows. Every other tab is read by
 * `getTab` from its own §4.5–4.6 endpoint only when it is opened, because
 * the server records each tab read as its own audited view
 * (`patient.tab_view`). The server care-scopes every route and answers 404
 * for a chart outside the doctor's scope, which maps to `PATIENT_NOT_FOUND`.
 *
 * ## What the API does not carry, and what is shown instead
 *
 * Nothing below is invented to fill a gap:
 *
 * - **`summary`** — no written summary exists server-side → `''`, and the
 *   Overview omits the card.
 * - **`insurance`** — the schema has no insurance record → `null`, shown as
 *   "No insurance details on file".
 * - **Appointment `department`** — the patient's appointment tab carries the
 *   doctor and visit type but no department → `null`, shown as "—".
 * - **Note authors and uploaders** — the API sends the author's `usr_…`
 *   handle, never a name (backend `patient-tabs.dto.ts`), and a doctor has
 *   no route that resolves one. The handle is shown as-is.
 * - **Medication prescriber** — the API links an Rx-originated entry to its
 *   `RX-…` id and marks the rest as patient-reported; that provenance is
 *   what the column shows.
 *
 * ## A chart with a very long list
 *
 * Over 1,000 emergency contacts, allergies or active alerts, the server
 * refuses the bundle (422 `page_required`, #282) and the parts are read from
 * their own routes instead (`readLongProfile`). No other route carries the
 * chronic conditions, so that chart says they could not be loaded.
 */

const ALLERGY_SEVERITIES: readonly AllergySeverity[] = ['mild', 'moderate', 'severe'];
const MEDICATION_STATUSES: readonly MedicationStatus[] = ['active', 'completed', 'discontinued'];
const HISTORY_KINDS: readonly HistoryEventKind[] = [
  'diagnosis',
  'surgery',
  'procedure',
  'hospitalization',
  'vaccination',
];
const DOCUMENT_CATEGORIES: readonly DocumentCategory[] = [
  'referral',
  'consent',
  'external-record',
  'insurance',
  'report',
];
const STUDY_STATUSES: readonly StudyStatus[] = ['completed', 'pending', 'critical'];
const APPOINTMENT_STATUSES: readonly ProfileAppointmentStatus[] = [
  'scheduled',
  'confirmed',
  'pending',
  'rescheduled',
  'awaiting-patient',
  'completed',
  'cancelled',
  'no-show',
];
const ALERT_SEVERITIES: readonly ClinicalAlert['severity'][] = ['critical', 'warning'];

// ── Mappers ────────────────────────────────────────────────────────────────

function toAllergy(value: unknown): AllergyRecord {
  const what = 'allergy';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    allergen: readString(dto, 'allergen', what),
    severity: readEnum(dto, 'severity', ALLERGY_SEVERITIES, what),
    reaction: readString(dto, 'reaction', what),
    notes: readOptionalString(dto, 'notes', what),
    recordedAt: readString(dto, 'recordedAt', what),
  };
}

function toVitals(value: unknown): VitalSigns | null {
  if (value === null || value === undefined) return null;
  const what = 'latestVitals';
  const dto = asRecord(value, what);
  return {
    recordedAt: readString(dto, 'recordedAt', what),
    // API §4.6 keeps the two halves apart; this screen shows the reading.
    bloodPressure: `${String(readNumber(dto, 'systolic', what))}/${String(readNumber(dto, 'diastolic', what))}`,
    heartRateBpm: readNumber(dto, 'heartRate', what),
    temperatureC: readNumber(dto, 'temperatureC', what),
    respiratoryRate: readNumber(dto, 'respiratoryRate', what),
    oxygenSaturation: readNumber(dto, 'oxygenSaturation', what),
    weightKg: readNumber(dto, 'weightKg', what),
    heightCm: readNumber(dto, 'heightCm', what),
    bmi: readOptionalNumber(dto, 'bmi', what),
  };
}

function toMedication(value: unknown): MedicationRecord {
  const what = 'medication';
  const dto = asRecord(value, what);
  const prescriptionId = readOptionalString(dto, 'prescriptionId', what);
  return {
    id: readString(dto, 'id', what),
    name: readString(dto, 'name', what),
    dosage: readString(dto, 'dosage', what),
    frequency: readString(dto, 'frequency', what),
    startDate: readDay(dto, 'startDate', what),
    endDate: readOptionalDay(dto, 'endDate', what),
    prescribedBy: prescriptionId === null ? 'Patient-reported' : `Prescription ${prescriptionId}`,
    status: readEnum(dto, 'status', MEDICATION_STATUSES, what),
  };
}

function toHistoryEvent(value: unknown): MedicalHistoryEvent {
  const what = 'history';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    kind: readEnum(dto, 'kind', HISTORY_KINDS, what),
    title: readString(dto, 'title', what),
    date: readDay(dto, 'occurredOn', what),
    detail: readOptionalString(dto, 'detail', what) ?? '',
    facility: readOptionalString(dto, 'facility', what),
  };
}

function toNote(value: unknown): ClinicalNote {
  const what = 'note';
  const dto = asRecord(value, what);
  const author = readString(dto, 'author', what);
  return {
    id: readString(dto, 'id', what),
    authorId: author,
    author,
    authoredAt: readString(dto, 'authoredAt', what),
    title: readString(dto, 'title', what),
    body: readString(dto, 'body', what),
    signed: readBoolean(dto, 'signed', what),
  };
}

/** Exported for the documents adapter, which reads the same view back from the link route. */
export function toDocument(value: unknown): PatientDocument {
  const what = 'document';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    name: readString(dto, 'name', what),
    category: readEnum(dto, 'category', DOCUMENT_CATEGORIES, what),
    uploadedAt: readString(dto, 'uploadedAt', what),
    uploadedBy: readOptionalString(dto, 'uploadedBy', what) ?? 'Unknown',
    sizeKb: readNumber(dto, 'sizeKb', what),
  };
}

function toAppointment(value: unknown): AppointmentRecord {
  const what = 'appointment';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    dateTime: readString(dto, 'scheduledAt', what),
    type: readString(dto, 'visitType', what),
    doctor: readString(asRecord(dto.doctor, `${what}.doctor`), 'fullName', what),
    department: null,
    status: readEnum(dto, 'status', APPOINTMENT_STATUSES, what),
  };
}

function toEmergencyContact(value: unknown): EmergencyContact {
  const what = 'emergencyContact';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    name: readString(dto, 'name', what),
    relationship: readString(dto, 'relationship', what),
    phone: readString(dto, 'phone', what),
    isPrimary: readBoolean(dto, 'isPrimary', what),
  };
}

function toAlert(value: unknown): ClinicalAlert {
  const what = 'clinicalAlert';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    severity: readEnum(dto, 'severity', ALERT_SEVERITIES, what),
    message: readString(dto, 'message', what),
  };
}

/**
 * `GET …/studies` answers category groups whose studies each carry their
 * modality; the profile shows lab and imaging on separate tabs, so each
 * group is split by modality and empty halves are dropped.
 */
function toStudyCategories(groups: readonly unknown[]): {
  readonly lab: readonly StudyCategory[];
  readonly imaging: readonly StudyCategory[];
} {
  const lab: StudyCategory[] = [];
  const imaging: StudyCategory[] = [];
  for (const groupValue of groups) {
    const group = asRecord(groupValue, 'studies');
    const category = readString(group, 'category', 'studies');
    const studies = readArray(group, 'studies', 'studies').map((value) => {
      const what = 'study';
      const dto = asRecord(value, what);
      return {
        modality: readString(dto, 'modality', what),
        label: readString(dto, 'categoryLabel', what),
        record: {
          id: readString(dto, 'id', what),
          name: readString(dto, 'name', what),
          date: readDay(dto, 'performedOn', what),
          status: readEnum(dto, 'status', STUDY_STATUSES, what),
        },
      };
    });
    for (const [modality, target] of [
      ['lab', lab],
      ['imaging', imaging],
    ] as const) {
      const ofModality = studies.filter((study) => study.modality === modality);
      const first = ofModality[0];
      if (first !== undefined) {
        target.push({
          id: `${category}-${modality}`,
          label: first.label,
          studies: ofModality.map((study) => study.record),
        });
      }
    }
  }
  return { lab, imaging };
}

// ── The service ────────────────────────────────────────────────────────────

function contactBody(input: EmergencyContactInput) {
  return {
    name: input.name.trim(),
    relationship: input.relationship.trim(),
    phone: input.phone.trim(),
    isPrimary: input.isPrimary,
  };
}

function pages(patientId: string, name: string, maxPages?: number) {
  return fetchAllPages(
    (page, pageSize) => apiClient.get(`/patients/${patientId}/${name}`, { page, pageSize }),
    `patient ${name}`,
    maxPages,
  );
}

/** A 404 anywhere on a chart means the chart is not reachable by this doctor. */
async function scoped<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isApiError(error) && error.kind === 'not_found') throw new Error(PATIENT_NOT_FOUND);
    throw error;
  }
}

/**
 * The server's count of active medications (#538). A server from before the
 * field says only how many it listed.
 */
function activeMedicationCount(bundle: Record<string, unknown>): number {
  return bundle.activeMedicationCount === undefined
    ? readArray(bundle, 'medications', 'profile').length
    : readNumber(bundle, 'activeMedicationCount', 'profile');
}

/**
 * Stores a chart entry on a route the server marks `@Idempotent()`. The key is
 * the form's (`createEntryKeys`), so it ends when the form does.
 */
async function createEntry(
  patientId: string,
  route: 'vitals' | 'alerts' | 'notes' | 'history',
  body: unknown,
  keyFor: EntryKeyFor | undefined,
): Promise<unknown> {
  return apiClient.post(
    `/patients/${encodeURIComponent(patientId)}/${route}`,
    body,
    keyFor === undefined ? {} : { idempotencyKey: keyFor(body) },
  );
}

async function readProfile(patientId: string): Promise<PatientProfileBundle> {
  const id = encodeURIComponent(patientId);
  const [parts, appointments] = await Promise.all([
    wholeOrPages(
      () => readBundle(id),
      () => readLongProfile(id),
    ),
    pages(id, 'appointments'),
  ]);

  const patientDto = asRecord(parts.patient, 'profile.patient');
  return {
    patient: toPatient(patientDto, parts.conditions ?? []),
    profile: {
      summary: '',
      vitals: toVitals(parts.vitals),
      allergies: readArray(patientDto, 'allergies', 'profile.patient').map(toAllergy),
      // The bundle's current medications — active only, capped for the
      // summary card. The full history is the Medications tab.
      medications: parts.medications.map(toMedication),
      activeMedicationCount: parts.activeMedicationCount,
      appointments: appointments.map(toAppointment),
      emergencyContacts: parts.contacts.map(toEmergencyContact),
      insurance: null,
      alerts: parts.alerts.map(toAlert),
      ...(parts.conditions === null ? { conditionsUnavailable: true } : {}),
    },
  };
}

/** What the chart opens with, still as the API sent it. */
interface ProfileParts {
  readonly patient: unknown;
  readonly vitals: unknown;
  readonly medications: readonly unknown[];
  readonly activeMedicationCount: number;
  readonly contacts: readonly unknown[];
  readonly alerts: readonly unknown[];
  /** `null` when they could not be read, which is not "none". */
  readonly conditions: readonly string[] | null;
}

async function readBundle(id: string): Promise<ProfileParts> {
  const bundle = asRecord(
    readData(await apiClient.get(`/patients/${id}/profile`), 'profile'),
    'profile',
  );
  return {
    patient: bundle.patient,
    vitals: bundle.latestVitals,
    medications: readArray(bundle, 'medications', 'profile'),
    activeMedicationCount: activeMedicationCount(bundle),
    contacts: readArray(bundle, 'emergencyContacts', 'profile'),
    alerts: readArray(bundle, 'clinicalAlerts', 'profile'),
    conditions: readArray(bundle, 'chronicConditions', 'profile').map((condition) => {
      if (typeof condition !== 'string') throw malformedResponse('profile.chronicConditions');
      return condition;
    }),
  };
}

/** The bundle's medications: the active ones, latest first, ten at most. */
const SUMMARY_MEDICATIONS = 10;

/** The same parts from their own routes, for a chart the bundle is refused for. */
async function readLongProfile(id: string): Promise<ProfileParts> {
  const [patient, vitals, medications, contacts, alerts] = await Promise.all([
    apiClient.get(`/patients/${id}`),
    apiClient.get(`/patients/${id}/vitals`, { page: 1, pageSize: 1 }),
    // All of them, because no other route counts the active ones. Active come
    // first, latest first (`patient-tabs.repository.ts`).
    pages(id, 'medications', LARGE_LIST_MAX_PAGES),
    pages(id, 'emergency-contacts', LARGE_LIST_MAX_PAGES),
    pages(id, 'alerts', LARGE_LIST_MAX_PAGES),
  ]);
  const active = medications.filter(
    (medication) => asRecord(medication, 'medication').status === 'active',
  );
  return {
    patient: readData(patient, 'patient'),
    vitals: readPage(vitals, 'patient vitals').items[0] ?? null,
    medications: active.slice(0, SUMMARY_MEDICATIONS),
    activeMedicationCount: active.length,
    contacts,
    alerts,
    conditions: null,
  };
}

function readImaging(patientId: string): Promise<ProfileTabData['imaging']> {
  return wholeOrPages(
    async () => {
      const data = readData(await apiClient.get(`/patients/${patientId}/studies`), 'studies');
      if (!Array.isArray(data)) throw malformedResponse('studies');
      return toStudyCategories(data as readonly unknown[]).imaging;
    },
    async () =>
      toStudyCategories(groupStudies(await pages(patientId, 'studies', LARGE_LIST_MAX_PAGES)))
        .imaging,
  );
}

/** A page lists studies ungrouped; these are the groups the whole answer has. */
function groupStudies(studies: readonly unknown[]): readonly unknown[] {
  const groups = new Map<string, unknown[]>();
  for (const study of studies) {
    const category = readString(asRecord(study, 'study'), 'categoryLabel', 'study');
    groups.set(category, [...(groups.get(category) ?? []), study]);
  }
  return [...groups].map(([category, rows]) => ({ category, studies: rows }));
}

/** Each tab, read from its own endpoint — and so audited as its own view. */
const TAB_READERS: { readonly [T in ProfileTab]: (id: string) => Promise<ProfileTabData[T]> } = {
  history: async (id) => (await pages(id, 'history')).map(toHistoryEvent),
  medications: async (id) => (await pages(id, 'medications')).map(toMedication),
  notes: async (id) => (await pages(id, 'notes')).map(toNote),
  documents: async (id) => (await pages(id, 'documents')).map(toDocument),
  imaging: readImaging,
};

export const httpProfileService: PatientProfileService = {
  getProfile(patientId) {
    return scoped(() => readProfile(patientId));
  },

  getTab(patientId, tab) {
    const reader = TAB_READERS[tab];
    return scoped(() => reader(encodeURIComponent(patientId)));
  },

  recordVitals(patientId, input, keyFor) {
    return scoped(async () => {
      const vitals = toVitals(
        readData(await createEntry(patientId, 'vitals', input, keyFor), 'vitals'),
      );
      if (vitals === null) throw malformedResponse('vitals');
      return vitals;
    });
  },

  addAlert(patientId, input, keyFor) {
    const body = { severity: input.severity, message: input.message.trim() };
    return scoped(async () =>
      toAlert(readData(await createEntry(patientId, 'alerts', body, keyFor), 'alert')),
    );
  },

  addEmergencyContact(patientId, input) {
    return scoped(async () =>
      toEmergencyContact(
        readData(
          await apiClient.post(
            `/patients/${encodeURIComponent(patientId)}/emergency-contacts`,
            contactBody(input),
          ),
          'emergency contact',
        ),
      ),
    );
  },

  addNote(patientId, input, _author, keyFor) {
    const body = { title: input.title.trim(), body: input.body.trim() };
    return scoped(async () =>
      toNote(readData(await createEntry(patientId, 'notes', body, keyFor), 'note')),
    );
  },

  updateNote(patientId, noteId, input) {
    return scoped(async () =>
      toNote(
        readData(
          await apiClient.patch(
            `/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}`,
            { title: input.title.trim(), body: input.body.trim() },
          ),
          'note',
        ),
      ),
    );
  },

  signNote(patientId, noteId) {
    return scoped(async () =>
      toNote(
        readData(
          await apiClient.post(
            `/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}/sign`,
          ),
          'note',
        ),
      ),
    );
  },

  removeEmergencyContact(patientId, contactId, reason) {
    const trimmed = reason.trim();
    return scoped(async () => {
      // The reason rides in the DELETE body and is kept on the removed row
      // (BR-DEC-003). The server accepts no body; the chart never sends none.
      await apiClient.delete(
        `/patients/${encodeURIComponent(patientId)}/emergency-contacts/${encodeURIComponent(contactId)}`,
        trimmed === '' ? undefined : { reason: trimmed },
      );
    });
  },

  resolveAlert(patientId, alertId, reason) {
    const trimmed = reason.trim();
    return scoped(async () => {
      // Resolving is `active: false`; the row is kept and stays listable with
      // `?includeResolved=true`, its reason with it (`resolutionReason`). The
      // answer is the alert, which nothing reads: the chart refetches its
      // active banners.
      await apiClient.patch(
        `/patients/${encodeURIComponent(patientId)}/alerts/${encodeURIComponent(alertId)}`,
        trimmed === '' ? { active: false } : { active: false, reason: trimmed },
      );
    });
  },

  removeHistoryEvent(patientId, eventId, reason) {
    return scoped(async () => {
      // Mandatory server-side (422 without it); sent as typed, trimmed.
      await apiClient.delete(
        `/patients/${encodeURIComponent(patientId)}/history/${encodeURIComponent(eventId)}`,
        { reason: reason.trim() },
      );
    });
  },

  updateEmergencyContact(patientId, contactId, input) {
    return scoped(async () =>
      toEmergencyContact(
        readData(
          await apiClient.patch(
            `/patients/${encodeURIComponent(patientId)}/emergency-contacts/${encodeURIComponent(contactId)}`,
            contactBody(input),
          ),
          'emergency contact',
        ),
      ),
    );
  },

  addHistoryEvent(patientId, input, keyFor) {
    const detail = input.detail.trim();
    const facility = input.facility.trim();
    const body = {
      kind: input.kind,
      title: input.title.trim(),
      occurredOn: input.occurredOn,
      ...(detail === '' ? {} : { detail }),
      ...(facility === '' ? {} : { facility }),
    };
    return scoped(async () =>
      toHistoryEvent(
        readData(await createEntry(patientId, 'history', body, keyFor), 'history event'),
      ),
    );
  },

  addAllergy(patientId, input) {
    const notes = input.notes.trim();
    return scoped(async () =>
      toAllergy(
        readData(
          await apiClient.post(`/patients/${encodeURIComponent(patientId)}/allergies`, {
            allergen: input.allergen.trim(),
            severity: input.severity,
            reaction: input.reaction.trim(),
            ...(notes === '' ? {} : { notes }),
          }),
          'allergy',
        ),
      ),
    );
  },
};
