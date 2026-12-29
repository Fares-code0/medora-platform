import { useState } from 'react';

import { failureTitle, writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Modal, Radio, RadioGroup, Textarea } from '@/components/ui';
import { type MessageKey, type TranslateFn, useT } from '@/i18n';

import { useAddAlertMutation } from '../../api/usePatientProfileQuery';
import { ALERT_MESSAGE_MAX } from '../../model/profile-service';
import type { ClinicalAlert } from '../../model/profile-types';

/**
 * Raise a clinical alert (API §4.5, M10.5) — the banner the Overview draws
 * above everything else on the chart, for every clinician who opens it.
 *
 * - **Severity has no default.** Whether something is critical is the
 *   clinician's call; a pre-selected "warning" would be a judgement nobody
 *   made, and a pre-selected "critical" would teach people to ignore red.
 * - **300 characters, the API's cap.** A banner has to be read at a glance.
 * - **Pessimistic.** "Raised" is announced only once the chart has refetched
 *   with the banner on it.
 *
 * Resolving an alert is not offered here: who may take a safety banner down
 * is an owner decision (DEC-003), not a form field.
 */
export interface RaiseAlertDialogProps {
  open: boolean;
  patientId: string;
  patientName: string;
  onClose: () => void;
}

type Severity = ClinicalAlert['severity'];

const SEVERITIES: readonly {
  readonly value: Severity;
  readonly labelKey: MessageKey;
  readonly hintKey: MessageKey;
}[] = [
  {
    value: 'critical',
    labelKey: 'rx.severity.critical',
    hintKey: 'patients.alertDialog.critical.hint',
  },
  {
    value: 'warning',
    labelKey: 'rx.severity.warning',
    hintKey: 'patients.alertDialog.warning.hint',
  },
];

function failureOf(t: TranslateFn, error: unknown): string {
  if (typeof error === 'object' && error !== null && 'detail' in error) {
    const { detail } = error as { readonly detail?: unknown };
    if (typeof detail === 'string' && detail !== '') return detail;
  }
  return writeRefusal(error) ?? t('patients.error.nothingSaved');
}

export function RaiseAlertDialog({ open, patientId, patientName, onClose }: RaiseAlertDialogProps) {
  const t = useT();
  const { toast } = useToast();
  const add = useAddAlertMutation(patientId);
  const [severity, setSeverity] = useState<Severity | null>(null);
  const [message, setMessage] = useState('');
  const [showIssues, setShowIssues] = useState(false);

  const trimmed = message.trim();
  const issues = {
    severity: severity === null ? t('patients.choose.severity') : undefined,
    message:
      trimmed === ''
        ? t('patients.alertDialog.issue.message')
        : trimmed.length > ALERT_MESSAGE_MAX
          ? t('patients.alertDialog.issue.tooLong', { max: ALERT_MESSAGE_MAX })
          : undefined,
  };
  const valid = issues.severity === undefined && issues.message === undefined;

  const close = () => {
    setSeverity(null);
    setMessage('');
    setShowIssues(false);
    add.reset();
    onClose();
  };

  const submit = () => {
    setShowIssues(true);
    if (!valid || severity === null) return;
    add.mutate(
      { severity, message: trimmed },
      {
        onSuccess: (alert) => {
          close();
          toast({
            variant: 'success',
            title: t(
              alert.severity === 'critical'
                ? 'patients.alertDialog.raisedCritical'
                : 'patients.alertDialog.raisedWarning',
            ),
            description: t('patients.alertDialog.raisedBody', { name: patientName }),
          });
        },
      },
    );
  };

  const issue = (field: keyof typeof issues) => (showIssues ? issues[field] : undefined);

  return (
    <Modal
      open={open}
      onClose={close}
      size="md"
      title={t('patients.alertDialog.title')}
      description={t('patients.alertDialog.description', { name: patientName })}
      dismissible={!add.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={add.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} loading={add.isPending}>
            {t('patients.overview.raiseAlert')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Stack gap={4}>
          <RadioGroup
            label={t('patients.alertDialog.severity')}
            name="alert-severity"
            required
            orientation="horizontal"
            value={severity}
            onChange={(value) => setSeverity(value as Severity)}
            error={issue('severity')}
          >
            {SEVERITIES.map((option) => (
              <Radio
                key={option.value}
                value={option.value}
                label={t(option.labelKey)}
                description={t(option.hintKey)}
              />
            ))}
          </RadioGroup>
          <Textarea
            label={t('patients.alertDialog.alert')}
            required
            rows={3}
            maxLength={ALERT_MESSAGE_MAX}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            error={issue('message')}
            placeholder={t('patients.alertDialog.placeholder')}
            helperText={`${String(trimmed.length)} / ${String(ALERT_MESSAGE_MAX)}`}
          />
          {add.isError ? (
            <Alert
              variant="error"
              title={failureTitle(add.error, t('patients.alertDialog.failed'))}
            >
              {failureOf(t, add.error)}
            </Alert>
          ) : null}
        </Stack>
      </form>
    </Modal>
  );
}
