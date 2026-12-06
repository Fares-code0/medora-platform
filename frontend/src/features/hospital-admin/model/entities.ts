import type { MessageKey } from '@/i18n';
import { routes } from '@/routes';

import type { EntityKind } from './types';

/** The words and paths each hospital-tier collection uses (#120). */
export interface EntityMeta {
  readonly titleKey: MessageKey;
  readonly captionKey: MessageKey;
  readonly newKey: MessageKey;
  readonly createTitleKey: MessageKey;
  readonly editTitleKey: MessageKey;
  readonly emptyTitleKey: MessageKey;
  readonly emptyBodyKey: MessageKey;
  readonly noMatchKey: MessageKey;
  readonly searchLabelKey: MessageKey;
  readonly createdKey: MessageKey;
  readonly savedKey: MessageKey;
  readonly listPath: string;
  readonly detailPath: (id: string) => string;
}

export const ENTITY: { readonly [K in EntityKind]: EntityMeta } = {
  clinics: {
    titleKey: 'hospitalAdmin.nav.clinics',
    captionKey: 'hospitalAdmin.clinics.caption',
    newKey: 'hospitalAdmin.clinics.new',
    createTitleKey: 'hospitalAdmin.clinics.createTitle',
    editTitleKey: 'hospitalAdmin.clinics.editTitle',
    emptyTitleKey: 'hospitalAdmin.clinics.emptyTitle',
    emptyBodyKey: 'hospitalAdmin.clinics.emptyBody',
    noMatchKey: 'hospitalAdmin.list.noMatch',
    searchLabelKey: 'hospitalAdmin.clinics.search',
    createdKey: 'hospitalAdmin.clinics.created',
    savedKey: 'hospitalAdmin.saved',
    listPath: routes.hospitalAdmin.clinics,
    detailPath: routes.hospitalAdmin.clinic,
  },
  locations: {
    titleKey: 'hospitalAdmin.nav.locations',
    captionKey: 'hospitalAdmin.locations.caption',
    newKey: 'hospitalAdmin.locations.new',
    createTitleKey: 'hospitalAdmin.locations.createTitle',
    editTitleKey: 'hospitalAdmin.locations.editTitle',
    emptyTitleKey: 'hospitalAdmin.locations.emptyTitle',
    emptyBodyKey: 'hospitalAdmin.locations.emptyBody',
    noMatchKey: 'hospitalAdmin.list.noMatch',
    searchLabelKey: 'hospitalAdmin.locations.search',
    createdKey: 'hospitalAdmin.locations.created',
    savedKey: 'hospitalAdmin.saved',
    listPath: routes.hospitalAdmin.locations,
    detailPath: routes.hospitalAdmin.location,
  },
  departments: {
    titleKey: 'hospitalAdmin.nav.departments',
    captionKey: 'hospitalAdmin.departments.caption',
    newKey: 'hospitalAdmin.departments.new',
    createTitleKey: 'hospitalAdmin.departments.createTitle',
    editTitleKey: 'hospitalAdmin.departments.editTitle',
    emptyTitleKey: 'hospitalAdmin.departments.emptyTitle',
    emptyBodyKey: 'hospitalAdmin.departments.emptyBody',
    noMatchKey: 'hospitalAdmin.list.noMatch',
    searchLabelKey: 'hospitalAdmin.departments.search',
    createdKey: 'hospitalAdmin.departments.created',
    savedKey: 'hospitalAdmin.saved',
    listPath: routes.hospitalAdmin.departments,
    detailPath: routes.hospitalAdmin.department,
  },
};

/** The hospital's and its units' status words; an unknown value is shown as sent. */
export const STATUS_KEY: Readonly<Record<string, MessageKey>> = {
  ACTIVE: 'hospitalAdmin.status.active',
  INACTIVE: 'hospitalAdmin.status.inactive',
  SUSPENDED: 'hospitalAdmin.status.suspended',
};
