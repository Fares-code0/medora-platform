import { formatLocale, translate } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal } from './refusal';

/**
 * Edits guarded by `If-Match` (#534): announcements, policies and document
 * templates. An edit is refused when the row changed after this screen read
 * it: 412 `precondition_failed`, or 409 `stale_write` when two edits overlap.
 * Nothing was stored in either case.
 */

export function isStaleWrite(error: unknown): boolean {
  return isApiError(error) && (error.code === 'precondition_failed' || error.code === 'stale_write');
}

/**
 * A refused stale edit, with the row as it is now: `null` when it is no longer
 * there, `undefined` when the list could not be read again. The message is
 * already written for people, so `adminRefusal` shows it as it is.
 */
export class StaleWriteError<T> extends Error {
  constructor(readonly latest: T | null | undefined) {
    super(
      translate(
        formatLocale(),
        latest === null ? 'admin.refusal.notFound' : 'admin.refusal.stale',
      ),
    );
    this.name = 'StaleWriteError';
  }
}

/** `adminRefusal` for these three screens: a stale write is said in the UI language. */
export function editRefusal(error: unknown): string {
  return isStaleWrite(error)
    ? translate(formatLocale(), 'admin.refusal.stale')
    : adminRefusal(error);
}

/** Runs one edit. When it is refused as stale, reads the list again first. */
export async function writeOrReread<T extends { readonly id: string }>(
  id: string,
  write: () => Promise<T>,
  reread: () => Promise<{ readonly isSuccess: boolean; readonly data?: readonly T[] | undefined }>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!isStaleWrite(error)) throw error;
    const list = await reread();
    throw new StaleWriteError(
      list.isSuccess ? (list.data?.find((row) => row.id === id) ?? null) : undefined,
    );
  }
}

/**
 * What was typed, put on top of the row as it is now. A field this person did
 * not touch takes the new value, so saving again undoes nobody's change.
 * `both` names the fields that they and someone else changed differently.
 * `saved` means that nothing is left to save: the row already holds what was
 * typed, as after an earlier save whose answer was lost.
 */
export function rebase<F extends object>(
  typed: F,
  opened: F,
  latest: F,
): { readonly form: F; readonly both: readonly (keyof F)[]; readonly saved: boolean } {
  const form = { ...latest };
  const both: (keyof F)[] = [];
  let saved = true;
  for (const key of Object.keys(typed) as (keyof F)[]) {
    if (same(typed[key], opened[key])) continue;
    form[key] = typed[key];
    if (!same(typed[key], latest[key])) saved = false;
    if (!same(latest[key], opened[key]) && !same(latest[key], typed[key])) both.push(key);
  }
  return { form, both, saved };
}

/** The forms are saved trimmed, so surrounding spaces are not a change. */
function same(a: unknown, b: unknown): boolean {
  return typeof a === 'string' && typeof b === 'string' ? a.trim() === b.trim() : a === b;
}
