import { z } from 'zod';

/**
 * A `roles.code` (varchar(30)): the machine identifier of a system or custom
 * role. `POST /roles` creates custom roles with it, and anything that takes a
 * role code from a client reuses it instead of listing the roles it knows.
 */
export const roleCodeSchema = z
  .string()
  .trim()
  .min(2, 'Use at least 2 characters')
  .max(30, 'Keep it under 30 characters')
  .regex(/^[a-z][a-z0-9_-]*$/i, 'Letters, digits, underscore and hyphen; start with a letter')
  .transform((value) => value.toLowerCase());
