import { useState, type ReactNode } from 'react';

import { Button, Modal, SearchInput, Select, Textarea } from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useT, type MessageKey } from '@/i18n';

import { useStaffingRoster } from '../api/staffing-queries';
import { isRetryable } from '../model/errors';
import { REASON_MAX, reasonError } from '../model/staffing';
import type { AssignDoctorInput } from '../model/treating-doctors';

import { RefusalAlert, WriteFailure } from './RefusalAlert';

/**
 * Choose one of the hospital's employed doctors for a patient, and say why.
 *
 * The doctors come from the hospital's own roster, searched on the server;
 * those who treat the patient already are left out. Whether the chosen one may
 * treat today is the server's answer, shown here with the draft kept. The
 * caller gives it a new `key` each time it opens, so that nothing of the last
 * time is left.
 */
export function AssignDoctorDialog({
  open,
  subject,
  treating,
  submitting,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  /** Whom it is about, as the caller shows them elsewhere. */
  subject?: ReactNode;
  treating: ReadonlySet<string>;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (input: AssignDoctorInput) => void;
}) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ doctor?: MessageKey; reason?: MessageKey }>({});

  const q = useDebouncedValue(search.trim(), 300);
  const roster = useStaffingRoster('employments', {
    page: 1,
    status: 'active',
    ...(q === '' ? {} : { q }),
  });
  const found = (roster.data?.items ?? [])
    .filter(({ subjectId }) => !treating.has(subjectId))
    .map(({ subjectId, displayName, department }) => ({
      id: subjectId,
      // Two colleagues may have the same name.
      name: department === null ? displayName : `${displayName} · ${department.name}`,
    }));
  // Another search does not take the choice away.
  const offered = chosen === null || found.some(({ id }) => id === chosen.id) ? found : [chosen, ...found];

  const submit = () => {
    if (submitting) return;
    const reasonKey = reasonError(reason);
    setErrors({
      ...(chosen === null ? { doctor: 'hospitalAdmin.form.required' } : {}),
      ...(reasonKey === undefined ? {} : { reason: reasonKey }),
    });
    if (chosen !== null && reasonKey === undefined) {
      onSubmit({ doctorId: chosen.id, reason: reason.trim() });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!submitting}
      title={t('hospitalAdmin.treating.assign.title')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('hospitalAdmin.action.cancel')}
          </Button>
          <Button loading={submitting} onClick={submit}>
            {t('hospitalAdmin.treating.assign.submit')}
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
        {subject}
        {error === null || error === undefined ? null : (
          <WriteFailure titleKey="hospitalAdmin.treating.assign.failed" error={error} />
        )}
        {roster.isError ? (
          <div className="flex flex-col items-start gap-3">
            <RefusalAlert
              titleKey="hospitalAdmin.staffing.roster.employments.error"
              error={roster.error}
            />
            {isRetryable(roster.error) ? (
              <Button variant="secondary" size="sm" onClick={() => void roster.refetch()}>
                {t('state.retry')}
              </Button>
            ) : null}
          </div>
        ) : null}
        <SearchInput
          aria-label={t('hospitalAdmin.staffing.roster.employments.search')}
          placeholder={t('hospitalAdmin.staffing.roster.employments.search')}
          value={search}
          maxLength={120}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          // It searches as you type: Enter must not send the form with the doctor chosen before.
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
        <Select
          name="doctorId"
          label={t('hospitalAdmin.treating.assign.doctor')}
          placeholder={t('hospitalAdmin.treating.assign.choose')}
          helperText={t(
            roster.isSuccess && found.length === 0
              ? 'hospitalAdmin.treating.assign.noneFound'
              : (roster.data?.totalPages ?? 1) > 1
                ? 'hospitalAdmin.treating.assign.more'
                : 'hospitalAdmin.treating.assign.doctorHelp',
          )}
          value={chosen?.id ?? null}
          onChange={(id) => setChosen(offered.find((doctor) => doctor.id === id) ?? null)}
          options={offered.map(({ id, name }) => ({ value: id, label: name }))}
          error={errors.doctor === undefined ? undefined : t(errors.doctor)}
          // While a search runs, the doctors shown are those of the one before.
          disabled={offered.length === 0 || roster.isPlaceholderData}
        />
        <Textarea
          name="reason"
          label={t('hospitalAdmin.staffing.reason')}
          helperText={t('hospitalAdmin.staffing.reasonHelp')}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={errors.reason === undefined ? undefined : t(errors.reason)}
          maxLength={REASON_MAX}
          showCount
          rows={3}
        />
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}
