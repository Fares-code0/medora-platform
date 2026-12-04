import { routes } from '@/routes';

import type { NotificationRelated } from './types';

/**
 * Where a notification's related entity opens. The server serves PUBLIC ids
 * (`PT-…`, `APT-…`, `LAB-…`, `RX-…`, `MR-…`), never uuids, and null when the
 * row is not visible to the recipient. A link is built only from an id that
 * has the public shape for its type: a uuid, a malformed or an overlong value
 * resolves to `unavailable` — no href, never a fallback to the raw value — so
 * an internal id cannot reach the address bar.
 */

export type RelatedKind = 'patient' | 'appointment' | 'labOrder' | 'prescription' | 'record';

const PUBLIC_ID_PATTERNS: Readonly<Record<RelatedKind, RegExp>> = {
  patient: /^PT-\d{1,12}$/,
  appointment: /^APT-\d{1,12}$/,
  labOrder: /^LAB-\d{1,12}$/,
  prescription: /^RX-\d{1,12}$/,
  record: /^MR-\d{1,12}$/,
};

const ROUTE_FOR: Readonly<Record<RelatedKind, (id: string) => string>> = {
  patient: routes.doctor.patient,
  appointment: routes.doctor.appointment,
  labOrder: routes.doctor.labReport,
  prescription: routes.doctor.prescription,
  record: routes.doctor.medicalRecord,
};

export type RelatedLink =
  /** The server sent nothing for this type. */
  | { readonly status: 'none' }
  /** Something was sent, but it is not a public id — show "not available". */
  | { readonly status: 'unavailable' }
  | { readonly status: 'link'; readonly id: string; readonly href: string };

export function isPublicId(kind: RelatedKind, value: unknown): value is string {
  return typeof value === 'string' && PUBLIC_ID_PATTERNS[kind].test(value);
}

export function resolveRelatedLink(kind: RelatedKind, value: string | null): RelatedLink {
  if (value === null) return { status: 'none' };
  if (!isPublicId(kind, value)) return { status: 'unavailable' };
  return { status: 'link', id: value, href: ROUTE_FOR[kind](value) };
}

export function resolveRelatedLinks(
  related: NotificationRelated,
): Record<RelatedKind, RelatedLink> {
  return {
    patient: resolveRelatedLink('patient', related.patientId),
    appointment: resolveRelatedLink('appointment', related.appointmentId),
    labOrder: resolveRelatedLink('labOrder', related.labId),
    prescription: resolveRelatedLink('prescription', related.prescriptionId),
    record: resolveRelatedLink('record', related.recordId),
  };
}
