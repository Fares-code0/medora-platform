/** The doctors who treat a patient at a hospital (ADR-065, D-065-05). */

import { z } from 'zod';

/** As every change that grants or ends access: it says why (§2.6, §2.13). */
const reason = z.string().trim().min(12).max(500);

/** `doctorId` is `doctors.id`, as the hospital's employment roster gives it. */
export const assignTreatingDoctorSchema = z.object({ doctorId: z.string().uuid(), reason }).strict();
export type AssignTreatingDoctorInput = z.infer<typeof assignTreatingDoctorSchema>;

export const endTreatingDoctorSchema = z.object({ reason }).strict();
export type EndTreatingDoctorInput = z.infer<typeof endTreatingDoctorSchema>;
