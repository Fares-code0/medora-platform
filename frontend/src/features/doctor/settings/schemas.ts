import { z } from 'zod';

import { PASSWORD_MIN_LENGTH, passwordChecks } from '@/utils/password';

/** The longest text each field takes; the form fills it into the message. */
export const FIELD_MAX_LENGTH = {
  fullName: 80,
  title: 60,
  specialty: 60,
  licenseNumber: 40,
  employeeId: 40,
  department: 60,
  hospital: 80,
  emergencyContactName: 80,
  emergencyContactPhone: 30,
  contactPhone: 30,
  officeLocation: 80,
  officeHours: 80,
  username: 30,
  phone: 30,
} as const;

/** Zod's own `max` wording, as a key; needs `{ count }`. */
const TOO_LONG = 'settings.validation.maxLength';

/**
 * Settings form schemas (RHF + Zod). Messages are catalogue keys, rendered
 * with `translateIfKey` (`src/i18n/README.md`). The password rule is composed from the
 * platform `@/utils/password` policy — the same checks the auth signup/reset
 * flows use — so "change password" enforces identical rules without a
 * cross-feature import.
 */

const strongPassword = z
  .string()
  .min(PASSWORD_MIN_LENGTH, 'validation.passwordLength')
  .refine(passwordChecks.lower, 'validation.passwordLower')
  .refine(passwordChecks.upper, 'validation.passwordUpper')
  .refine(passwordChecks.digit, 'validation.passwordDigit')
  .refine(passwordChecks.symbol, 'validation.passwordSymbol');

export const profileSchema = z.object({
  photo: z.string().nullable(),
  languages: z.array(z.string()).max(8, 'settings.validation.languages'),
  fullName: z
    .string()
    .trim()
    .min(2, 'settings.validation.fullName')
    .max(FIELD_MAX_LENGTH.fullName, TOO_LONG),
  title: z.string().trim().max(FIELD_MAX_LENGTH.title, TOO_LONG).optional().or(z.literal('')),
  specialty: z
    .string()
    .trim()
    .min(2, 'validation.specialty')
    .max(FIELD_MAX_LENGTH.specialty, TOO_LONG),
  licenseNumber: z
    .string()
    .trim()
    .min(3, 'settings.validation.license')
    .max(FIELD_MAX_LENGTH.licenseNumber, TOO_LONG),
  employeeId: z
    .string()
    .trim()
    .max(FIELD_MAX_LENGTH.employeeId, TOO_LONG)
    .optional()
    .or(z.literal('')),
  department: z
    .string()
    .trim()
    .max(FIELD_MAX_LENGTH.department, TOO_LONG)
    .optional()
    .or(z.literal('')),
  hospital: z.string().trim().max(FIELD_MAX_LENGTH.hospital, TOO_LONG).optional().or(z.literal('')),
  yearsOfExperience: z.coerce
    .number({ invalid_type_error: 'settings.validation.number' })
    .int('settings.validation.wholeYears')
    .min(0, 'settings.validation.notNegative')
    .max(70, 'settings.validation.tooHigh'),
  biography: z
    .string()
    .trim()
    .max(600, 'settings.validation.biography')
    .optional()
    .or(z.literal('')),
  education: z.array(z.string()).max(8, 'settings.validation.entries'),
  certifications: z.array(z.string()).max(8, 'settings.validation.entries'),
  skills: z.array(z.string()).max(12, 'settings.validation.skills'),
  linkedinUrl: z.string().trim().url('settings.validation.url').optional().or(z.literal('')),
  websiteUrl: z.string().trim().url('settings.validation.url').optional().or(z.literal('')),
  emergencyContactName: z
    .string()
    .trim()
    .max(FIELD_MAX_LENGTH.emergencyContactName, TOO_LONG)
    .optional()
    .or(z.literal('')),
  emergencyContactPhone: z
    .string()
    .trim()
    .max(FIELD_MAX_LENGTH.emergencyContactPhone, TOO_LONG)
    .optional()
    .or(z.literal('')),
  contactEmail: z.string().trim().email('settings.validation.email'),
  contactPhone: z
    .string()
    .trim()
    .min(7, 'validation.phoneInvalid')
    .max(FIELD_MAX_LENGTH.contactPhone, TOO_LONG),
  officeLocation: z
    .string()
    .trim()
    .max(FIELD_MAX_LENGTH.officeLocation, TOO_LONG)
    .optional()
    .or(z.literal('')),
  officeHours: z
    .string()
    .trim()
    .max(FIELD_MAX_LENGTH.officeHours, TOO_LONG)
    .optional()
    .or(z.literal('')),
});

export type ProfileFormValues = z.infer<typeof profileSchema>;

export const accountSchema = z.object({
  email: z.string().trim().email('settings.validation.email'),
  username: z
    .string()
    .trim()
    .min(3, 'settings.validation.usernameLength')
    .max(FIELD_MAX_LENGTH.username, TOO_LONG)
    .regex(/^[a-z0-9._-]+$/i, 'settings.validation.usernameCharacters'),
  phone: z.string().trim().min(7, 'validation.phoneInvalid').max(FIELD_MAX_LENGTH.phone, TOO_LONG),
});

export type AccountFormValues = z.infer<typeof accountSchema>;

export const passwordSchema = z
  .object({
    current: z.string().min(1, 'settings.validation.currentPassword'),
    next: strongPassword,
    confirm: z.string().min(1, 'settings.validation.confirmPassword'),
  })
  .refine((values) => values.next === values.confirm, {
    message: 'validation.passwordMismatch',
    path: ['confirm'],
  })
  .refine((values) => values.next !== values.current, {
    message: 'settings.validation.passwordSame',
    path: ['next'],
  });

export type PasswordFormValues = z.infer<typeof passwordSchema>;
