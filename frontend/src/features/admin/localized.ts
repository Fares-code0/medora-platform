import { formatLocale, translate, type MessageKey, type MessageParams } from '@/i18n';

/** A sentence in the active UI locale, for the admin helpers that run outside React. */
export function say(key: MessageKey, params?: MessageParams): string {
  return translate(formatLocale(), key, params);
}

/**
 * A label map whose entries are read in the active UI locale every time they
 * are read (getters), like `appointments/oversight.ts#STATUS_LABEL`. Read it
 * while rendering: a label copied at module load keeps that moment's language.
 */
export function localizedLabels<K extends string>(
  keys: Readonly<Record<K, MessageKey>>,
): Readonly<Record<K, string>> {
  const labels = {} as Record<K, string>;
  for (const id of Object.keys(keys) as K[]) {
    Object.defineProperty(labels, id, { enumerable: true, get: () => say(keys[id]) });
  }
  return labels;
}
