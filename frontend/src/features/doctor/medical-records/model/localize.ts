import {
  directionOf,
  formatLocale,
  isolate,
  translate,
  type MessageKey,
  type MessageParams,
  type TranslateFn,
} from '@/i18n';

import { RECORD_VISIT_TYPE_LABEL_KEYS } from './types';

/** `t` for model code that has no hook: the active language, read when called. */
export const activeT: TranslateFn = (key: MessageKey, params?: MessageParams) =>
  translate(formatLocale(), key, params);

/**
 * A value — a name, an MRN, a measurement with its unit — set inside a
 * right-to-left sentence. Isolated there, because an MRN such as `4468-12`
 * beside Arabic words would otherwise read `12-4468`; left exactly as it is
 * in a left-to-right language, which needs none of this.
 */
export function inline(value: string): string {
  return directionOf(formatLocale()) === 'rtl' ? isolate(value) : value;
}

/** A visit type in the active language; one outside the vocabulary as it was sent. */
export function visitTypeLabel(t: TranslateFn, visitType: string): string {
  const key = Object.hasOwn(RECORD_VISIT_TYPE_LABEL_KEYS, visitType)
    ? RECORD_VISIT_TYPE_LABEL_KEYS[visitType]
    : undefined;
  return key === undefined ? visitType : t(key);
}
