import type { DataErrorField } from '@/features/shared-domain/data-error-reports';
import type { MessageKey } from '@/i18n';

/** The field names in the reader's language; the report itself carries the field's id. */
export const DATA_ERROR_FIELD_LABEL_KEY: Record<DataErrorField, MessageKey> = {
  name: 'patients.reportError.field.name',
  'date-of-birth': 'patients.reportError.field.dateOfBirth',
  contact: 'patients.reportError.field.contact',
  insurance: 'patients.reportError.field.insurance',
  identifiers: 'patients.reportError.field.identifiers',
  other: 'patients.reportError.field.other',
};
