/**
 * Identifiers inside free text: the excerpt of a flagged message.
 *
 * "Excerpts are masked, not verbatim" (ADM-06b design §6.4, owner,
 * 2026-08-18): whoever reviews a flag sees that a number or an address was
 * posted, not which one. Reading it is what the content grant is for.
 *
 * Patient numbers and MRNs are hidden whole, as that decision writes them
 * (`PT-••••`, `MRN ••••-••`). Arabic digits are read, and come out, as 0-9, as
 * in the patient search (`patient.schema.ts`), and a typographic dash as a
 * hyphen.
 *
 * Like `phi-mask.ts`, this has no option that returns the text unmasked. It
 * is a file of its own because that one is held equal to the frontend's.
 */

import { maskEmail, maskPhone } from './phi-mask';

const HIDDEN_PATIENT_NUMBER = 'PT-••••';
const HIDDEN_MRN = '••••-••';

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

/**
 * `PT-2020`, in any case, also without the hyphen when four digits follow. Not
 * the end of a longer word (`APT-31` is an appointment), and not without a
 * digit or with few (`PT-INR`, `PT 12 s` are a blood test).
 */
const PATIENT_NUMBER = /(?<![A-Za-z0-9_])PT(?:-(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]+|\s?\d{4,})/gi;

/** `MRN 4485-33`, `mrn no. 448533`, `MRN is 4485 33`, `MRN-T12`: the word, then something with a digit in it. */
const LABELLED_MRN =
  /(?<![A-Za-z0-9_])(MRN)((?:[\s:#.-]|(?:no|number|is)\b)*)(?=[A-Za-z-]*\d)[A-Za-z0-9-]+(?:[ /]\d{2}(?![\w:.,/-]))?/gi;

/** `4485-33` (`patient.service.ts`) on its own; the lookarounds leave `2026-12-31` alone. */
const BARE_MRN = /(?<![\w-])\d{4}-\d{2}(?![\w-])/g;

/**
 * Telephone numbers as people write them: with a country code, with a leading
 * 0, as 3-3-4, or as eight digits and more in one piece. None of these starts
 * inside a number (`2026-12-31 1430`), and clock times in a row stay
 * (`0800 1200 1800`). Some other figures have the shape of a number and are
 * masked with them, for example two values and a time (`110 120 1400`), or a
 * month like an MRN (`2026-12`): the content grant shows them.
 */
const PHONES: readonly RegExp[] = [
  /(?<![\w+])\+\d[\d ()./-]{6,18}\d(?!\w)/g,
  /(?<!\w|\d[.,/:-])00\d[\d ()./-]{6,18}\d(?!\w)/g,
  /(?<!\w|\d[.,/:-])\(?0\d{1,4}\)?(?:[ ./-]?\d{3,4}){2,4}(?!\w)/g,
  /(?<!\w|\d[.,/:-])(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?!\w)/g,
  /(?<!\w|\d[.,/:-])\d{8,}(?!\w)/g,
];

const CLOCK_TIMES = /^(?:[01]\d|2[0-3])[0-5]\d(?:[ ./-](?:[01]\d|2[0-3])[0-5]\d)*$/;

/**
 * The text with its patient numbers, MRNs, e-mail addresses and telephone
 * numbers masked, as they are usually written. It is no guarantee: it knows
 * forms, not meanings, and no names.
 */
export function maskExcerpt(text: string): string {
  // Addresses before numbers: one may hold a patient number (`pt-1@…`).
  let masked = text
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xf))
    .replace(/[\u2010-\u2013\u2212]/g, '-')
    .replace(EMAIL, (match) => maskEmail(match))
    .replace(PATIENT_NUMBER, HIDDEN_PATIENT_NUMBER)
    .replace(LABELLED_MRN, (_match, label: string, separator: string) => `${label}${separator}${HIDDEN_MRN}`)
    .replace(BARE_MRN, HIDDEN_MRN);
  for (const phone of PHONES) {
    masked = masked.replace(phone, (match) => (CLOCK_TIMES.test(match) ? match : maskPhone(match)));
  }

  return masked;
}
