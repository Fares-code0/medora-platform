import { formatLocale, translate, type MessageKey } from '@/i18n';

/**
 * Catalogue copy read in the active language each time it is read.
 *
 * A widget catalogue is module-level data, so it cannot call `useT`; its
 * `title`, `description` and group `label` are getters over message keys
 * instead, the way `APPOINTMENT_STATUS_META` reads its labels. Every consumer
 * of `.title` — the grid, the drawer, the ⋯ menu, the removal toast — is then
 * translated as it is, with no second field to keep in step. A change of
 * language remounts the routed tree (`LocaleRemount`), so nothing holds a
 * string read in the old one.
 */
function read(key: MessageKey): string {
  return translate(formatLocale(), key);
}

/** A widget definition whose `title` and `description` come from the catalogue. */
export function withLocalizedCopy<T extends object>(
  definition: T & { readonly titleKey: MessageKey; readonly descriptionKey: MessageKey },
): T & { readonly title: string; readonly description: string } {
  const { titleKey, descriptionKey } = definition;
  return Object.defineProperties(
    { ...definition },
    {
      title: { get: () => read(titleKey), enumerable: true },
      description: { get: () => read(descriptionKey), enumerable: true },
    },
  ) as unknown as T & { readonly title: string; readonly description: string };
}

/** A drawer group whose `label` comes from the catalogue. */
export function withLocalizedLabel<T extends object>(
  group: T & { readonly labelKey: MessageKey },
): T & { readonly label: string } {
  const { labelKey } = group;
  return Object.defineProperty({ ...group }, 'label', {
    get: () => read(labelKey),
    enumerable: true,
  }) as unknown as T & { readonly label: string };
}
