import {
  Activity,
  FilePlus2,
  NotebookPen,
  Paperclip,
  Pill,
  RefreshCw,
  Stethoscope,
  type LucideIcon,
} from 'lucide-react';

import type { StatusKind } from '@/components/patterns';
import type { BloodType, Gender } from '@/features/shared-domain/patient-identity';
import type { MessageKey } from '@/i18n';

/**
 * Medical-records domain model — feature-local types mirroring the
 * future records DTOs (list payload carries the patient denormalized;
 * the detail payload is the full clinical document). Statuses and
 * priorities map onto the sanctioned P8 StatusBadge vocabulary — no
 * feature-invented color pairings.
 */

/* ── Status & priority ──────────────────────────────────────────── */

export type MedicalRecordStatus = 'draft' | 'active' | 'completed' | 'archived';

export type MedicalRecordPriority = 'low' | 'normal' | 'high' | 'critical';

export const RECORD_STATUS_META: Record<
  MedicalRecordStatus,
  { readonly labelKey: MessageKey; readonly kind: StatusKind }
> = {
  draft: { labelKey: 'records.status.draft', kind: 'pending' },
  active: { labelKey: 'records.status.active', kind: 'active' },
  completed: { labelKey: 'records.status.completed', kind: 'completed' },
  archived: { labelKey: 'records.status.archived', kind: 'archived' },
};

export const RECORD_PRIORITY_META: Record<
  MedicalRecordPriority,
  { readonly labelKey: MessageKey; readonly kind: StatusKind }
> = {
  low: { labelKey: 'records.priority.low', kind: 'archived' },
  normal: { labelKey: 'records.priority.normal', kind: 'normal' },
  high: { labelKey: 'records.priority.high', kind: 'expiring' },
  critical: { labelKey: 'records.priority.critical', kind: 'critical' },
};

export const RECORD_STATUSES = Object.keys(RECORD_STATUS_META) as readonly MedicalRecordStatus[];
export const RECORD_PRIORITIES = Object.keys(
  RECORD_PRIORITY_META,
) as readonly MedicalRecordPriority[];

/** Open = still being worked; closed = finalized (summary-card split). */
export const OPEN_RECORD_STATUSES: ReadonlySet<MedicalRecordStatus> = new Set(['draft', 'active']);

/* ── Visit vocabulary ───────────────────────────────────────────── */

export const RECORD_VISIT_TYPES: readonly string[] = [
  'Consultation',
  'Follow-up',
  'Emergency',
  'Annual check-up',
  'Procedure',
  'Telemedicine',
];

/**
 * How the visit types above read on screen. The English value is what is
 * stored, filtered and exported; `visitTypeLabel` renders it.
 */
export const RECORD_VISIT_TYPE_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  Consultation: 'records.visitType.consultation',
  'Follow-up': 'records.visitType.followUp',
  Emergency: 'records.visitType.emergency',
  'Annual check-up': 'records.visitType.annualCheckUp',
  Procedure: 'records.visitType.procedure',
  Telemedicine: 'records.visitType.telemedicine',
};

export const RECORD_DEPARTMENTS: readonly string[] = [
  'General Medicine',
  'Cardiology',
  'Endocrinology',
  'Pulmonology',
  'Orthopedics',
];

/* ── Diagnoses ──────────────────────────────────────────────────── */

export interface DiagnosisConcept {
  /** ICD-10 code, e.g. "E11.9". */
  readonly code: string;
  readonly label: string;
}

/** Canonical diagnosis vocabulary shared by the mock data and filters. */
export const DIAGNOSES: readonly DiagnosisConcept[] = [
  { code: 'E11.9', label: 'Type 2 diabetes mellitus' },
  { code: 'I10', label: 'Essential hypertension' },
  { code: 'J45.909', label: 'Asthma, unspecified' },
  { code: 'N18.3', label: 'Chronic kidney disease, stage 3' },
  { code: 'I25.10', label: 'Coronary artery disease' },
  { code: 'E03.9', label: 'Hypothyroidism' },
  { code: 'J44.9', label: 'COPD' },
  { code: 'I48.91', label: 'Atrial fibrillation' },
  { code: 'K21.9', label: 'GERD' },
  { code: 'M54.5', label: 'Low back pain' },
  { code: 'J06.9', label: 'Acute upper respiratory infection' },
  { code: 'D64.9', label: 'Anemia, unspecified' },
  { code: 'R51.9', label: 'Headache, unspecified' },
  { code: 'M17.9', label: 'Osteoarthritis of knee' },
];

export interface RecordDiagnosis extends DiagnosisConcept {
  readonly isPrimary: boolean;
}

/** The primary diagnosis, shown in the table and detail header. */
export function primaryDiagnosis(record: MedicalRecordSummary): RecordDiagnosis | null {
  return record.diagnoses.find((diagnosis) => diagnosis.isPrimary) ?? record.diagnoses[0] ?? null;
}

/* ── Clinical sub-documents ─────────────────────────────────────── */

export interface RecordVitalSigns {
  readonly recordedAt: string;
  readonly bloodPressure: string;
  readonly heartRateBpm: number;
  readonly temperatureC: number;
  readonly respiratoryRate: number;
  readonly oxygenSaturation: number;
  readonly weightKg: number;
  readonly heightCm: number;
  readonly bmi: number;
}

export type RecordMedicationStatus = 'active' | 'completed' | 'discontinued';

export const RECORD_MEDICATION_STATUS_META: Record<
  RecordMedicationStatus,
  { readonly labelKey: MessageKey; readonly kind: StatusKind }
> = {
  active: { labelKey: 'records.medicationStatus.active', kind: 'active' },
  completed: { labelKey: 'records.medicationStatus.completed', kind: 'completed' },
  discontinued: { labelKey: 'records.medicationStatus.discontinued', kind: 'cancelled' },
};

export interface RecordMedication {
  readonly id: string;
  readonly name: string;
  readonly dosage: string;
  readonly frequency: string;
  readonly instructions: string | null;
  readonly status: RecordMedicationStatus;
}

export type RecordAllergySeverity = 'mild' | 'moderate' | 'severe';

export const RECORD_ALLERGY_SEVERITY_META: Record<
  RecordAllergySeverity,
  { readonly labelKey: MessageKey; readonly kind: StatusKind }
> = {
  mild: { labelKey: 'records.allergySeverity.mild', kind: 'info' },
  moderate: { labelKey: 'records.allergySeverity.moderate', kind: 'expiring' },
  severe: { labelKey: 'records.allergySeverity.severe', kind: 'critical' },
};

export interface RecordAllergy {
  readonly id: string;
  readonly allergen: string;
  readonly severity: RecordAllergySeverity;
  readonly reaction: string;
}

export interface RecordClinicalNote {
  readonly id: string;
  readonly author: string;
  readonly authoredAt: string;
  readonly title: string;
  readonly body: string;
  readonly signed: boolean;
}

export type RecordAttachmentKind =
  'lab-result' | 'imaging' | 'referral' | 'consent' | 'external-report';

/**
 * `label` stays beside `labelKey` while the attachments section still reads
 * it; `records-arabic.test.tsx` holds the two to the same English.
 */
export const RECORD_ATTACHMENT_KIND_META: Record<
  RecordAttachmentKind,
  { readonly label: string; readonly labelKey: MessageKey }
> = {
  'lab-result': { label: 'Lab result', labelKey: 'records.attachmentKind.labResult' },
  imaging: { label: 'Imaging', labelKey: 'records.attachmentKind.imaging' },
  referral: { label: 'Referral', labelKey: 'records.attachmentKind.referral' },
  consent: { label: 'Consent', labelKey: 'records.attachmentKind.consent' },
  'external-report': {
    label: 'External report',
    labelKey: 'records.attachmentKind.externalReport',
  },
};

export interface RecordAttachment {
  readonly id: string;
  readonly name: string;
  readonly kind: RecordAttachmentKind;
  readonly sizeKb: number;
  readonly uploadedBy: string;
  readonly uploadedAt: string;
}

/* ── Timeline ───────────────────────────────────────────────────── */

export type RecordTimelineKind =
  | 'created'
  | 'vitals-recorded'
  | 'diagnosis-added'
  | 'medication-prescribed'
  | 'note-added'
  | 'attachment-added'
  | 'status-changed';

export const RECORD_TIMELINE_META: Record<
  RecordTimelineKind,
  { readonly labelKey: MessageKey; readonly icon: LucideIcon }
> = {
  created: { labelKey: 'records.timeline.created', icon: FilePlus2 },
  'vitals-recorded': { labelKey: 'records.timeline.vitalsRecorded', icon: Activity },
  'diagnosis-added': { labelKey: 'records.timeline.diagnosisAdded', icon: Stethoscope },
  'medication-prescribed': { labelKey: 'records.timeline.medicationPrescribed', icon: Pill },
  'note-added': { labelKey: 'records.timeline.noteAdded', icon: NotebookPen },
  'attachment-added': { labelKey: 'records.timeline.attachmentAdded', icon: Paperclip },
  'status-changed': { labelKey: 'records.timeline.statusChanged', icon: RefreshCw },
};

export interface RecordTimelineEvent {
  readonly id: string;
  readonly kind: RecordTimelineKind;
  readonly at: string;
  readonly actor: string;
  readonly detail: string;
}

/* ── The record ─────────────────────────────────────────────────── */

/** Denormalized patient display fields, as the list DTO will carry them. */
export interface RecordPatientSnapshot {
  readonly id: string;
  readonly name: string;
  readonly mrn: string;
  readonly age: number;
  readonly gender: Gender;
  readonly bloodType: BloodType;
  readonly phone: string;
}

/**
 * One row of the list (API §6.1) — the encounter without its clinical body.
 *
 * The list endpoint serves exactly this, so the list screens are typed
 * against it: a table that read `record.notes` would compile against a mock
 * that happens to carry them and break against the server that does not.
 */
export interface MedicalRecordSummary {
  readonly id: string;
  readonly patient: RecordPatientSnapshot;
  readonly visitDate: string;
  readonly visitType: string;
  readonly department: string;
  readonly doctor: string;
  readonly status: MedicalRecordStatus;
  readonly priority: MedicalRecordPriority;
  readonly diagnoses: readonly RecordDiagnosis[];
  readonly chiefComplaint: string;
  readonly followUpDate: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The full clinical document (API §6.2). */
export interface MedicalRecord extends MedicalRecordSummary {
  readonly historyOfPresentIllness: string;
  readonly physicalExamination: string;
  /**
   * `null` when none were taken. A zeroed reading would put `0/0 mmHg` on a
   * chart, which is a clinical falsehood rather than a missing value.
   */
  readonly vitals: RecordVitalSigns | null;
  readonly treatmentPlan: readonly string[];
  readonly medications: readonly RecordMedication[];
  readonly allergies: readonly RecordAllergy[];
  readonly notes: readonly RecordClinicalNote[];
  readonly attachments: readonly RecordAttachment[];
  readonly timeline: readonly RecordTimelineEvent[];
}
