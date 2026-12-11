import { useEffect, useState } from 'react';

import { Alert } from '@/components/feedback';
import { Button, Input, Modal } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal } from '../refusal';

import {
  EMPTY_HOSPITAL_FORM,
  failureTitle,
  HOSPITAL_FIELDS,
  HOSPITAL_LIMITS,
  hospitalCreateBody,
  hospitalToForm,
  hospitalUpdateBody,
  validateHospitalForm,
  type Hospital,
  type HospitalChanges,
  type HospitalField,
  type HospitalForm,
} from './hospitals';

/**
 * Add a hospital, or edit one's profile (#121): `POST /hospitals`,
 * `PATCH /hospitals/:hospitalId`.
 *
 * An edit sends only the fields that changed; with nothing changed, Save is
 * disabled, because the API refuses an empty change. A refusal keeps the
 * dialog open with the entry intact and says nothing changed; a 422 marks
 * the fields the server named. The caller closes the dialog only after the
 * server has answered with the saved hospital.
 */
export function HospitalFormDialog({
  open,
  hospital,
  submitting,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  /** `null` adds a hospital; otherwise this one is edited. */
  hospital: Hospital | null;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (changes: HospitalChanges) => void;
}) {
  const t = useT();
  const [form, setForm] = useState<HospitalForm>(EMPTY_HOSPITAL_FORM);
  const [errors, setErrors] = useState<Partial<Record<HospitalField, MessageKey>>>({});

  useEffect(() => {
    if (open) {
      setForm(hospital === null ? EMPTY_HOSPITAL_FORM : hospitalToForm(hospital));
      setErrors({});
    }
  }, [open, hospital]);

  const editing = hospital !== null;
  const changes = editing ? hospitalUpdateBody(hospital, form) : null;
  const unchanged = changes !== null && Object.keys(changes).length === 0;
  const serverFields = serverFieldErrors(error);

  const set = (field: HospitalField) => (value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const submit = () => {
    const found = validateHospitalForm(form, { timezoneRequired: editing });
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (changes !== null) {
      if (!unchanged) onSubmit(changes);
      return;
    }
    onSubmit(hospitalCreateBody(form));
  };

  const fieldError = (field: HospitalField): string | undefined => {
    const local = errors[field];
    if (local !== undefined) {
      return t(local, { max: HOSPITAL_LIMITS[field] });
    }
    return serverFields[field];
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!submitting}
      title={t(editing ? 'admin.hospitals.form.editTitle' : 'admin.hospitals.form.createTitle')}
      description={t('admin.hospitals.form.description')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('admin.hospitals.action.cancel')}
          </Button>
          <Button onClick={submit} loading={submitting} disabled={unchanged}>
            {t(editing ? 'admin.hospitals.action.save' : 'admin.hospitals.action.create')}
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
          <Alert variant="error" title={t(failureTitle(error))}>
            {adminRefusal(error)}
          </Alert>
        )}
        <Input
          name="name"
          label={t('admin.hospitals.form.name')}
          required
          value={form.name}
          onChange={(event) => set('name')(event.target.value)}
          error={fieldError('name')}
          maxLength={HOSPITAL_LIMITS.name}
        />
        <Input
          name="legalName"
          label={t('admin.hospitals.detail.legalName')}
          helperText={t('admin.hospitals.form.optional')}
          value={form.legalName}
          onChange={(event) => set('legalName')(event.target.value)}
          error={fieldError('legalName')}
          maxLength={HOSPITAL_LIMITS.legalName}
        />
        <Input
          name="timezone"
          dir="ltr"
          label={t('admin.hospitals.column.timezone')}
          helperText={t(
            editing ? 'admin.hospitals.form.timezoneHelp' : 'admin.hospitals.form.timezoneHelpNew',
          )}
          value={form.timezone}
          onChange={(event) => set('timezone')(event.target.value)}
          error={fieldError('timezone')}
          maxLength={HOSPITAL_LIMITS.timezone}
        />
        <Input
          name="phone"
          type="tel"
          dir="ltr"
          label={t('admin.hospitals.detail.phone')}
          helperText={t('admin.hospitals.form.optional')}
          value={form.phone}
          onChange={(event) => set('phone')(event.target.value)}
          error={fieldError('phone')}
          maxLength={HOSPITAL_LIMITS.phone}
        />
        <Input
          name="email"
          type="email"
          dir="ltr"
          label={t('admin.hospitals.detail.email')}
          helperText={t('admin.hospitals.form.optional')}
          value={form.email}
          onChange={(event) => set('email')(event.target.value)}
          error={fieldError('email')}
          maxLength={HOSPITAL_LIMITS.email}
        />
        {unchanged ? (
          <p className="text-caption text-text-secondary">{t('admin.hospitals.form.unchanged')}</p>
        ) : null}
      </form>
    </Modal>
  );
}

/** The first message a 422 gave for each form field it named. */
function serverFieldErrors(error: unknown): Partial<Record<HospitalField, string>> {
  if (!isApiError(error) || error.kind !== 'validation') return {};
  const found: Partial<Record<HospitalField, string>> = {};
  for (const field of HOSPITAL_FIELDS) {
    const first = error.fieldErrors[field]?.[0];
    if (first !== undefined) found[field] = first;
  }
  return found;
}
