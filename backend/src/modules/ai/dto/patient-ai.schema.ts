import { z } from 'zod';

/**
 * Patient assistant request bodies (ADR-050, contract §6).
 *
 * `.strict()` on both: a client cannot smuggle a `patientId`, a context or
 * a system prompt into a patient thread — the server decides all of it.
 */

/**
 * `unified` is Medora AI (ADR-050 amendment, 2026-12-12) and the default
 * when `mode` is omitted. `general` and `personal` are still accepted, so
 * an older app keeps working, and behave exactly as before.
 */
export const PATIENT_AI_MODES = ['general', 'personal', 'unified'] as const;

export const createPatientConversationSchema = z
  .object({
    mode: z.enum(PATIENT_AI_MODES).optional(),
  })
  .strict();

export type CreatePatientConversationInput = z.infer<typeof createPatientConversationSchema>;

export const sendPatientMessageSchema = z
  .object({
    content: z.string().trim().min(1).max(2_000),
    /** The language of the fixed escalation copy and of the answer; falls back to the user's setting. */
    locale: z.enum(['en', 'ar']).optional(),
  })
  .strict();

export type SendPatientMessageInput = z.infer<typeof sendPatientMessageSchema>;
