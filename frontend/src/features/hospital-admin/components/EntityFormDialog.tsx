import { useEffect, useState, type ReactNode } from 'react';

import { Button, Input, Modal, Textarea } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { serverFieldNames } from '../model/errors';
import {
  validateClinic,
  validateDepartment,
  validateLocation,
  type DraftErrors,
  type DraftOf,
} from '../model/form';
import type { EntityKind } from '../model/types';

import { CatalogueDepartmentField } from './CatalogueDepartmentField';
import { RefusalAlert } from './RefusalAlert';

/**
 * Create or edit one clinic, location or department (#120).
 *
 * Checked here against the server's limits first; on submit the server
 * checks again, and a 422 marks the fields it named. A refusal of any other
 * kind (403, 404, 409, network) is shown above the fields and the draft is
 * kept, so nothing typed is lost to a failed save.
 */
export function EntityFormDialog<K extends EntityKind>({
  kind,
  open,
  title,
  initial,
  submitting,
  error,
  onClose,
  onSubmit,
}: {
  kind: K;
  open: boolean;
  title: string;
  initial: DraftOf[K];
  submitting: boolean;
  /** The last save's failure, or `null`. */
  error: unknown;
  onClose: () => void;
  /** `opened` is the draft as it was when the form opened. */
  onSubmit: (draft: DraftOf[K], opened: DraftOf[K]) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<DraftOf[K]>(initial);
  const [opened, setOpened] = useState<DraftOf[K]>(initial);
  const [errors, setErrors] = useState<Readonly<Record<string, MessageKey>>>({});

  useEffect(() => {
    if (open) {
      setDraft(initial);
      setOpened(initial);
      setErrors({});
    }
    // A new opening starts from `initial`; edits while open must not reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Fields the server refused are marked, unless the client already explains them.
  const serverFields = serverFieldNames(error);
  const fieldError = (field: string): string | undefined => {
    const own = errors[field];
    if (own !== undefined) return t(own);
    return serverFields.includes(field) ? t('hospitalAdmin.form.serverInvalid') : undefined;
  };

  const set = (field: string) => (value: string) =>
    setDraft((current) => ({ ...current, [field]: value }));

  const submit = () => {
    const found = validate(kind, draft);
    setErrors(found);
    if (Object.keys(found).length === 0) onSubmit(draft, opened);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size={kind === 'locations' ? 'lg' : 'md'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('hospitalAdmin.action.cancel')}
          </Button>
          <Button loading={submitting} onClick={submit}>
            {t('hospitalAdmin.action.save')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error === null || error === undefined ? null : (
          <RefusalAlert titleKey="hospitalAdmin.form.notSaved" error={error} />
        )}
        {renderFields(kind, draft, set, fieldError, t)}
        {/* Enter in a field submits, as in every other form. */}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function validate<K extends EntityKind>(
  kind: K,
  draft: DraftOf[K],
): Readonly<Record<string, MessageKey>> {
  const found: DraftErrors<object> =
    kind === 'clinics'
      ? validateClinic(draft)
      : kind === 'locations'
        ? validateLocation(draft as DraftOf['locations'])
        : validateDepartment(draft as DraftOf['departments']);
  return found;
}

type Setter = (field: string) => (value: string) => void;
type FieldError = (field: string) => string | undefined;

function renderFields<K extends EntityKind>(
  kind: K,
  draft: DraftOf[K],
  set: Setter,
  fieldError: FieldError,
  t: (key: MessageKey) => string,
): ReactNode {
  const field = (name: string, labelKey: MessageKey, extra: { helper?: MessageKey } = {}) => (
    <Input
      key={name}
      name={name}
      label={t(labelKey)}
      value={(draft as unknown as Record<string, string>)[name] ?? ''}
      onChange={(event) => set(name)(event.target.value)}
      error={fieldError(name)}
      helperText={extra.helper === undefined ? undefined : t(extra.helper)}
      autoComplete="off"
    />
  );

  if (kind === 'clinics') return field('name', 'hospitalAdmin.field.name');

  if (kind === 'departments') {
    const department = draft as DraftOf['departments'];
    return (
      <>
        {field('name', 'hospitalAdmin.field.name')}
        <Textarea
          name="description"
          label={t('hospitalAdmin.field.description')}
          value={department.description}
          onChange={(event) => set('description')(event.target.value)}
          error={fieldError('description')}
          maxLength={300}
          showCount
          rows={3}
        />
        <CatalogueDepartmentField
          value={department.catalogueDepartmentId}
          onChange={set('catalogueDepartmentId')}
          error={fieldError('catalogueDepartmentId')}
        />
      </>
    );
  }

  return (
    <>
      {field('name', 'hospitalAdmin.field.name')}
      {field('addressLine1', 'hospitalAdmin.field.addressLine1')}
      {field('addressLine2', 'hospitalAdmin.field.addressLine2')}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {field('city', 'hospitalAdmin.field.city')}
        {field('region', 'hospitalAdmin.field.region')}
        {field('postalCode', 'hospitalAdmin.field.postalCode')}
        {field('countryCode', 'hospitalAdmin.field.countryCode', {
          helper: 'hospitalAdmin.field.countryCodeHelp',
        })}
        {field('latitude', 'hospitalAdmin.field.latitude')}
        {field('longitude', 'hospitalAdmin.field.longitude')}
      </div>
      {field('timezone', 'hospitalAdmin.field.timezone', {
        helper: 'hospitalAdmin.field.timezoneHelp',
      })}
    </>
  );
}
