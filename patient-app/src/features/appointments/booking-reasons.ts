import type { MessageKey, TranslateFn } from '@/i18n';

/**
 * The visit reasons a patient can choose from while booking.
 *
 * These are this app's words for why somebody is coming in — a complaint or
 * an errand, never a diagnosis. The server has no list of its own: `reason`
 * on `POST /me/appointments` is free text (3–300 characters), so the chosen
 * option is sent as the text the patient read, in their language, exactly
 * where their typed sentence used to go.
 */
const BOOKING_REASON_KEYS = {
  fever: 'booking.reason.option.fever',
  headache: 'booking.reason.option.headache',
  fatigue: 'booking.reason.option.fatigue',
  cough: 'booking.reason.option.cough',
  checkUp: 'booking.reason.option.checkUp',
  chestDiscomfort: 'booking.reason.option.chestDiscomfort',
  palpitations: 'booking.reason.option.palpitations',
  bloodPressure: 'booking.reason.option.bloodPressure',
  skinRash: 'booking.reason.option.skinRash',
  acne: 'booking.reason.option.acne',
  itching: 'booking.reason.option.itching',
  skinExam: 'booking.reason.option.skinExam',
  jointPain: 'booking.reason.option.jointPain',
  backPain: 'booking.reason.option.backPain',
  injury: 'booking.reason.option.injury',
  mobility: 'booking.reason.option.mobility',
  childCheckUp: 'booking.reason.option.childCheckUp',
  eyePain: 'booking.reason.option.eyePain',
  blurredVision: 'booking.reason.option.blurredVision',
  eyeExam: 'booking.reason.option.eyeExam',
  toothache: 'booking.reason.option.toothache',
  dentalCleaning: 'booking.reason.option.dentalCleaning',
  gums: 'booking.reason.option.gums',
  bloodSugar: 'booking.reason.option.bloodSugar',
  thyroid: 'booking.reason.option.thyroid',
  weightChange: 'booking.reason.option.weightChange',
  dizziness: 'booking.reason.option.dizziness',
  numbness: 'booking.reason.option.numbness',
  memory: 'booking.reason.option.memory',
  treatmentFollowUp: 'booking.reason.option.treatmentFollowUp',
  imaging: 'booking.reason.option.imaging',
  newConcern: 'booking.reason.option.newConcern',
  results: 'booking.reason.option.results',
  followUp: 'booking.reason.option.followUp',
  other: 'booking.reason.option.other',
} as const satisfies Record<string, MessageKey>;

export type BookingReasonCode = keyof typeof BOOKING_REASON_KEYS;

/** Offered with every specialty, after its own reasons. */
const COMMON: readonly BookingReasonCode[] = ['followUp', 'other'];

/** Any doctor whose specialty is unknown here: nothing specialty-specific is guessed. */
const GENERAL: readonly BookingReasonCode[] = ['newConcern', 'checkUp', 'results'];

/**
 * `doctor.specialty` is a display string, not a code (`doctors.specialty`,
 * up to 60 characters typed at registration), so it is matched on the whole
 * name, in the spellings below. A partial match is deliberately not
 * attempted: "Paediatric Cardiology" is neither list, and gets the general one.
 */
const BY_SPECIALTY: readonly {
  readonly names: readonly string[];
  readonly reasons: readonly BookingReasonCode[];
}[] = [
  {
    names: [
      'general practice',
      'general medicine',
      'internal medicine',
      'family medicine',
      'primary care',
    ],
    reasons: ['fever', 'headache', 'fatigue', 'checkUp', 'results'],
  },
  {
    names: ['cardiology'],
    reasons: ['chestDiscomfort', 'palpitations', 'bloodPressure', 'results'],
  },
  { names: ['dermatology'], reasons: ['skinRash', 'acne', 'itching', 'skinExam'] },
  {
    names: ['orthopaedics', 'orthopedics', 'orthopaedic surgery', 'orthopedic surgery'],
    reasons: ['jointPain', 'backPain', 'injury', 'mobility'],
  },
  {
    names: ['paediatrics', 'pediatrics'],
    reasons: ['fever', 'cough', 'childCheckUp'],
  },
  { names: ['ophthalmology'], reasons: ['eyePain', 'blurredVision', 'eyeExam'] },
  { names: ['dentistry', 'dental'], reasons: ['toothache', 'dentalCleaning', 'gums'] },
  { names: ['endocrinology'], reasons: ['bloodSugar', 'thyroid', 'weightChange', 'results'] },
  { names: ['neurology'], reasons: ['headache', 'dizziness', 'numbness', 'memory'] },
  { names: ['oncology'], reasons: ['treatmentFollowUp', 'newConcern', 'results'] },
  { names: ['radiology'], reasons: ['imaging', 'results'] },
];

/** The reasons offered for a doctor's specialty; the general ones when it is not known. */
export function bookingReasonsFor(specialty: string | undefined): readonly BookingReasonCode[] {
  const name = specialty?.trim().replace(/\s+/g, ' ').toLowerCase();
  const own = BY_SPECIALTY.find((entry) => name !== undefined && entry.names.includes(name));
  return [...(own?.reasons ?? GENERAL), ...COMMON];
}

export function bookingReasonLabel(code: BookingReasonCode, t: TranslateFn): string {
  return t(BOOKING_REASON_KEYS[code]);
}

/** The server's own limits on `reason` (`patientBookSchema`). */
export const REASON_MIN = 3;
export const REASON_MAX = 300;

/**
 * The `reason` that is sent, or `''` while nothing is chosen. "Other" sends
 * the patient's own words when there are any; words too short for the server
 * to accept alone go with the option's name instead of being refused.
 */
export function bookingReasonText(
  code: BookingReasonCode | null,
  otherText: string,
  t: TranslateFn,
): string {
  if (code === null) return '';
  const label = bookingReasonLabel(code, t);
  const own = otherText.trim();
  if (code !== 'other' || own === '') return label;
  return own.length >= REASON_MIN ? own : `${label}: ${own}`;
}
