import { useEffect, useState } from 'react';

import { Button, Input, Modal } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import {
  EMPTY_PROVIDER_FORM,
  PROVIDER_LIMITS,
  providerCreateBody,
  providerToForm,
  providerUpdateBody,
  validateProviderForm,
  type InsuranceProvider,
  type ProviderChanges,
  type ProviderField,
  type ProviderForm,
} from './insurance';
import { ProviderFailure } from './ProviderFailure';

/**
 * Add an insurer, or edit one. An edit sends only what changed. The API
 * answers 409 for a taken name or code without saying which, so the fields
 * that were sent are both marked. A failure keeps the entry.
 */
export function ProviderFormDialog({
  open,
  provider,
  submitting,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  /** `null` adds an insurer; otherwise this one is edited. */
  provider: InsuranceProvider | null;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (changes: ProviderChanges) => void;
}) {
  const t = useT();
  const [form, setForm] = useState<ProviderForm>(EMPTY_PROVIDER_FORM);
  const [errors, setErrors] = useState<Partial<Record<ProviderField, MessageKey>>>({});

  useEffect(() => {
    if (open) {
      setForm(provider === null ? EMPTY_PROVIDER_FORM : providerToForm(provider));
      setErrors({});
    }
  }, [open, provider]);

  const editing = provider !== null;
  const body = editing ? providerUpdateBody(provider, form) : providerCreateBody(form);
  const unchanged = editing && Object.keys(body).length === 0;

  const submit = () => {
    if (submitting || unchanged) return;
    const found = validateProviderForm(form);
    setErrors(found);
    if (Object.keys(found).length === 0) onSubmit(body);
  };

  const fieldError = (field: ProviderField): string | undefined => {
    const own = errors[field];
    if (own !== undefined) return t(own, { max: PROVIDER_LIMITS[field] });
    if (!isApiError(error)) return undefined;
    if (error.kind === 'conflict') {
      const sent = (field === 'name' || field === 'code') && typeof body[field] === 'string';
      return sent ? t('admin.insurance.form.error.duplicate') : undefined;
    }
    return error.kind === 'validation' && error.fieldErrors[field] !== undefined
      ? t('admin.insurance.form.error.refused')
      : undefined;
  };

  const input = (field: ProviderField, label: MessageKey, ltr: boolean) => (
    <Input
      name={field}
      label={t(label)}
      required={field === 'name'}
      helperText={field === 'name' ? undefined : t('admin.hospitals.form.optional')}
      {...(ltr ? { dir: 'ltr' } : {})}
      value={form[field]}
      onChange={(event) => {
        const { value } = event.target;
        setForm((current) => ({ ...current, [field]: value }));
        setErrors((current) => ({ ...current, [field]: undefined }));
      }}
      error={fieldError(field)}
      maxLength={PROVIDER_LIMITS[field]}
      autoComplete="off"
    />
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!submitting}
      title={t(editing ? 'admin.insurance.form.editTitle' : 'admin.insurance.form.createTitle')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('admin.hospitals.action.cancel')}
          </Button>
          <Button onClick={submit} loading={submitting} disabled={unchanged}>
            {t(editing ? 'admin.hospitals.action.save' : 'admin.insurance.action.add')}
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
        <ProviderFailure error={error} />
        {input('name', 'admin.insurance.column.name', false)}
        {input('code', 'admin.insurance.column.code', true)}
        {input('phone', 'admin.hospitals.detail.phone', true)}
        {input('website', 'admin.insurance.column.website', true)}
        {unchanged ? (
          <p className="text-caption text-text-secondary">{t('admin.hospitals.form.unchanged')}</p>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}
