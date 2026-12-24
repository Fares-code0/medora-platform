import { useEffect, useRef, useState } from 'react';

import { Alert } from '@/components/feedback';
import { Button, Checkbox, Input, Modal, Select } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { refusalKey, serverFieldNames } from '../model/errors';
import {
  coverageChanges,
  coverageInput,
  draftFromCoverage,
  EMPTY_COVERAGE_DRAFT,
  isConflict,
  isStale,
  outcomeUnknown,
  PLAN_CODE_MAX,
  PLAN_NAME_MAX,
  validateCoverage,
  type Coverage,
  type CoverageChanges,
  type CoverageDraft,
  type CoverageField,
  type CoverageInput,
  type InsurerOption,
} from '../model/insurance';

/**
 * Add a coverage row, or edit one (#120, OD-14).
 *
 * Only active insurers are offered: the API refuses an inactive one. The
 * insurer and plan code identify a row and cannot be changed, so an edit
 * shows them read-only and sends only the fields that changed. A failure
 * keeps the dialog open with the entry intact; a 409 or 422 marks the fields.
 */
export function CoverageFormDialog({
  open,
  coverage,
  insurers,
  insurerName,
  submitting,
  error,
  onClose,
  onAdd,
  onUpdate,
}: {
  open: boolean;
  /** `null` adds a row; otherwise this one is edited. */
  coverage: Coverage | null;
  /** The platform's insurers; the inactive ones are not offered. */
  insurers: readonly InsurerOption[];
  /** The edited row's insurer, as the list shows it. */
  insurerName: string;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onAdd: (input: CoverageInput) => void;
  onUpdate: (changes: CoverageChanges) => void;
}) {
  const t = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<CoverageDraft>(EMPTY_COVERAGE_DRAFT);
  const [errors, setErrors] = useState<Readonly<Partial<Record<CoverageField, MessageKey>>>>({});

  useEffect(() => {
    if (open) {
      setDraft(coverage === null ? EMPTY_COVERAGE_DRAFT : draftFromCoverage(coverage));
      setErrors({});
    }
  }, [open, coverage]);

  const options = insurers
    .filter((insurer) => insurer.active)
    .map((insurer) => ({ value: insurer.id, label: insurer.name }));
  // An insurer deactivated while the dialog is open is no longer a choice.
  const providerId =
    coverage !== null || options.some((option) => option.value === draft.providerId)
      ? draft.providerId
      : '';
  const changes = coverage === null ? null : coverageChanges(coverage, draft);
  const unchanged = changes !== null && Object.keys(changes).length === 0;

  const set = <F extends CoverageField>(field: F, value: CoverageDraft[F]) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const submit = () => {
    if (submitting) return;
    const found: Partial<Record<CoverageField, MessageKey>> = {
      ...validateCoverage({ ...draft, providerId }),
    };
    // A half-typed date reads as blank; it must not be saved as "no limit".
    for (const field of ['startsOn', 'endsOn'] as const) {
      const input = formRef.current?.elements.namedItem(field);
      if (input instanceof HTMLInputElement && input.validity.badInput) {
        found[field] = 'hospitalAdmin.insurance.form.dateInvalid';
      }
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (changes === null) onAdd(coverageInput(draft));
    else if (!unchanged) onUpdate(changes);
  };

  const serverFields = serverFieldNames(error);
  const fieldError = (field: CoverageField): string | undefined => {
    const own = errors[field];
    if (own !== undefined) return t(own);
    if (field === 'planCode' && isConflict(error)) return t('hospitalAdmin.insurance.duplicate');
    if (!serverFields.includes(field)) return undefined;
    return t(
      field === 'providerId'
        ? 'hospitalAdmin.insurance.form.insurerRefused'
        : 'hospitalAdmin.form.serverInvalid',
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!submitting}
      title={t(
        coverage === null
          ? 'hospitalAdmin.insurance.addTitle'
          : 'hospitalAdmin.insurance.editTitle',
      )}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('hospitalAdmin.action.cancel')}
          </Button>
          <Button loading={submitting} disabled={unchanged} onClick={submit}>
            {t('hospitalAdmin.action.save')}
          </Button>
        </>
      }
    >
      <form
        ref={formRef}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error === null || error === undefined ? null : (
          <CoverageFailure titleKey="hospitalAdmin.form.notSaved" error={error} />
        )}
        {coverage === null ? (
          <>
            <Select
              name="providerId"
              label={t('hospitalAdmin.insurance.field.insurer')}
              placeholder={t('hospitalAdmin.insurance.form.chooseInsurer')}
              helperText={
                options.length === 0 ? t('hospitalAdmin.insurance.form.noInsurers') : undefined
              }
              required
              options={options}
              value={providerId === '' ? null : providerId}
              onChange={(value) => set('providerId', value)}
              error={fieldError('providerId')}
              disabled={options.length === 0}
            />
            <Input
              name="planCode"
              label={t('hospitalAdmin.insurance.field.planCode')}
              required
              value={draft.planCode}
              onChange={(event) => set('planCode', event.target.value)}
              error={fieldError('planCode')}
              maxLength={PLAN_CODE_MAX}
              autoComplete="off"
            />
          </>
        ) : (
          <>
            <Input
              label={t('hospitalAdmin.insurance.field.insurer')}
              value={insurerName}
              disabled
              readOnly
            />
            <Input
              label={t('hospitalAdmin.insurance.field.planCode')}
              helperText={t('hospitalAdmin.insurance.form.identityFixed')}
              value={coverage.planCode}
              disabled
              readOnly
            />
          </>
        )}
        <Input
          name="planName"
          label={t('hospitalAdmin.insurance.field.planName')}
          required
          value={draft.planName}
          onChange={(event) => set('planName', event.target.value)}
          error={fieldError('planName')}
          maxLength={PLAN_NAME_MAX}
          autoComplete="off"
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            name="startsOn"
            type="date"
            label={t('hospitalAdmin.insurance.field.startsOn')}
            helperText={t('hospitalAdmin.insurance.form.startHelp')}
            value={draft.startsOn}
            onChange={(event) => set('startsOn', event.target.value)}
            error={fieldError('startsOn')}
          />
          <Input
            name="endsOn"
            type="date"
            label={t('hospitalAdmin.insurance.field.endsOn')}
            helperText={t('hospitalAdmin.insurance.form.endHelp')}
            value={draft.endsOn}
            onChange={(event) => set('endsOn', event.target.value)}
            error={fieldError('endsOn')}
          />
        </div>
        <Checkbox
          name="active"
          label={t('hospitalAdmin.insurance.form.active')}
          checked={draft.active}
          onChange={(event) => set('active', event.target.checked)}
          error={fieldError('active')}
        />
        {unchanged ? (
          <p className="text-caption text-text-secondary">
            {t('hospitalAdmin.insurance.form.unchanged')}
          </p>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

/** A failed coverage write: refused, or, when no usable answer came, not known. */
export function CoverageFailure({ titleKey, error }: { titleKey: MessageKey; error: unknown }) {
  const t = useT();
  const unknown = outcomeUnknown(error);
  return (
    <Alert
      variant="error"
      title={t(unknown ? 'hospitalAdmin.insurance.outcomeUnknown' : titleKey)}
    >
      {t(
        unknown
          ? 'hospitalAdmin.insurance.outcomeUnknownBody'
          : isStale(error)
            ? 'hospitalAdmin.insurance.stale'
            : isConflict(error)
              ? 'hospitalAdmin.insurance.duplicate'
              : refusalKey(error),
      )}
    </Alert>
  );
}
