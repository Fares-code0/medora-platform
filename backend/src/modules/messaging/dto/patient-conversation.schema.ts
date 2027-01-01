/** Request validation for care threads (#203; patient contract §7). */

import { z } from 'zod';

import { sendMessageSchema, threadQuerySchema } from './messaging.schema';

export const patientConversationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export type PatientConversationQuery = z.infer<typeof patientConversationQuerySchema>;

const body = sendMessageSchema.shape.body;
const topic = z.string().trim().min(1).max(200).optional();

/**
 * `.strict()` on every write: a client that sends `attachmentIds` is told it
 * is not accepted, instead of the message going out without the file.
 */
export const startPatientConversationSchema = z
  .object({ doctorId: z.string().uuid(), topic, body })
  .strict();

export type StartPatientConversationBody = z.infer<typeof startPatientConversationSchema>;

export const startCareConversationSchema = z.object({ topic, body }).strict();

export type StartCareConversationBody = z.infer<typeof startCareConversationSchema>;

export const patientMessageSchema = z.object({ body }).strict();

export type PatientMessageBody = z.infer<typeof patientMessageSchema>;

export { threadQuerySchema as patientThreadQuerySchema };
