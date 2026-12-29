import { useState } from 'react';

import { failureTitle, writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Modal, Textarea } from '@/components/ui';
import { formatNumber, useT } from '@/i18n';

import { useReportRecordIssueMutation } from '../api/useRecordMutations';
import { inline } from '../model/localize';
import { RECORD_ISSUE_MAX } from '../model/record-service';
import type { MedicalRecord } from '../model/types';

/**
 * Report a data issue on a record (API §6.9).
 *
 * A report is not a correction: the record is untouched, and the dialog says
 * so, because the doctor who wrote it corrects it by addendum. It needs only
 * read access — the clinician most likely to notice a wrong laterality or a
 * mis-filed result is often not the author.
 *
 * **What the confirmation promises is only what the server does**: it keeps
 * the report against the record and logs it in the reporter's own activity.
 * This hospital's administrators work the reports from their own workspace
 * (`/hospital-admin/record-issues`); nobody is promised to have read one.
 *
 * Pessimistic, and a failure keeps what was typed beside the reason.
 */
export interface ReportRecordIssueDialogProps {
  open: boolean;
  record: MedicalRecord;
  onClose: () => void;
}

export function ReportRecordIssueDialog({ open, record, onClose }: ReportRecordIssueDialogProps) {
  const t = useT();
  const { toast } = useToast();
  const mutation = useReportRecordIssueMutation();
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);

  const trimmed = description.trim();
  const tooLong = trimmed.length > RECORD_ISSUE_MAX;
  const invalid = trimmed.length === 0 || tooLong;

  const close = () => {
    if (mutation.isPending) return;
    setDescription('');
    setTouched(false);
    mutation.reset();
    onClose();
  };

  const submit = () => {
    setTouched(true);
    if (invalid) return;
    mutation.mutate(
      { recordId: record.id, description: trimmed },
      {
        onSuccess: () => {
          toast({
            variant: 'success',
            title: t('records.issue.done.title', { id: record.id }),
            description: t('records.issue.done.body'),
          });
          setDescription('');
          setTouched(false);
          mutation.reset();
          onClose();
        },
      },
    );
  };

  let fieldError: string | undefined;
  if (touched && trimmed.length === 0) fieldError = t('records.issue.required');
  else if (tooLong) fieldError = t('records.issue.tooLong', { max: formatNumber(RECORD_ISSUE_MAX) });

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('records.issue.title')}
      description={t('records.subject', {
        subject: record.id,
        name: inline(record.patient.name),
        mrn: inline(record.patient.mrn),
      })}
      size="md"
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={mutation.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} loading={mutation.isPending}>
            {t('records.issue.submit')}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {mutation.isError ? (
          <Alert
            variant="error"
            critical
            title={failureTitle(mutation.error, t('records.issue.failed'))}
          >
            {writeRefusal(mutation.error) ?? t('records.issue.failedBody')}
          </Alert>
        ) : null}

        <Alert variant="info" title={t('records.issue.info.title')}>
          {t('records.issue.info.body')}
        </Alert>

        <Textarea
          label={t('records.issue.field')}
          required
          rows={5}
          value={description}
          disabled={mutation.isPending}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={() => setTouched(true)}
          placeholder={t('records.issue.placeholder')}
          error={fieldError}
          helperText={inline(
            `${formatNumber(trimmed.length)} / ${formatNumber(RECORD_ISSUE_MAX)}`,
          )}
        />
      </Stack>
    </Modal>
  );
}
