import type { MessageKey, TranslateFn } from '@/i18n';

/**
 * How the seeded visit types read on screen (`backend/prisma/seed`). The
 * English value is what is stored, filtered and exported.
 */
export const VISIT_TYPE_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  Consultation: 'records.visitType.consultation',
  'Follow-up': 'records.visitType.followUp',
  Emergency: 'records.visitType.emergency',
  'Annual check-up': 'records.visitType.annualCheckUp',
  Procedure: 'records.visitType.procedure',
  Telemedicine: 'records.visitType.telemedicine',
  'Lab review': 'records.visitType.labReview',
  'Medication review': 'records.visitType.medicationReview',
};

/** A visit type in the active language; one outside the vocabulary as it was sent. */
export function visitTypeLabel(t: TranslateFn, visitType: string): string {
  const key = Object.hasOwn(VISIT_TYPE_LABEL_KEYS, visitType)
    ? VISIT_TYPE_LABEL_KEYS[visitType]
    : undefined;
  return key === undefined ? visitType : t(key);
}
