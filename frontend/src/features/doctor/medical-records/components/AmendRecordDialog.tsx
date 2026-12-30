import { useEffect, useState } from 'react';

import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Input, Modal, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

import { inline } from '../model/localize';
import type { MedicalRecord } from '../model/types';

/**
 * Add an addendum (D-21).
 *
 * This is the *only* way to change what a record says once something on it is
 * signed, and the dialog says so rather than leaving the reader to infer it
 * from the absence of an edit button. The addendum arrives unsigned and is
 * signed like any other note, under its own author and timestamp.
 */
export interface AmendRecordDialogProps {
  open: boolean;
  record: MedicalRecord | null;
  author: string;
  onClose: () => void;
  onConfirm: (title: string, body: string) => void;
  submitting: boolean;
  errorMessage: string | null;
}

export function AmendRecordDialog({
  open,
  record,
  author,
  onClose,
  onConfirm,
  submitting,
  errorMessage,
}: AmendRecordDialogProps) {
  const t = useT();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  /* Reset per record, not per open: a failed write keeps what was typed. */
  useEffect(() => {
    setTitle('');
    setBody('');
  }, [record?.id]);

  if (record === null) return null;

  const ready = title.trim() !== '' && body.trim() !== '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('records.amend.title')}
      description={t('records.subject', {
        subject: record.id,
        name: inline(record.patient.name),
        mrn: inline(record.patient.mrn),
      })}
      size="md"
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('ui.cancel')}
          </Button>
          <Button
            loading={submitting}
            disabled={!ready}
            onClick={() => onConfirm(title, body)}
          >
            {t('records.action.addAddendum')}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {errorMessage !== null ? (
          // The message says whether the record is known to be unchanged
          // (`useRecordLifecycleActions`): after a lost connection it may not be.
          <Alert variant="error" critical title={t('records.amend.failed')}>
            {errorMessage}
          </Alert>
        ) : null}

        <Alert variant="info" title={t('records.amend.info.title')}>
          {t('records.amend.info.body')}
        </Alert>

        <Input
          label={t('records.amend.field.title')}
          required
          value={title}
          disabled={submitting}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t('records.amend.field.titlePlaceholder')}
        />

        <Textarea
          label={t('records.amend.field.body')}
          required
          rows={6}
          value={body}
          disabled={submitting}
          onChange={(event) => setBody(event.target.value)}
          placeholder={t('records.amend.field.bodyPlaceholder')}
          helperText={t('records.amend.recordedAgainst', { name: inline(author) })}
        />
      </Stack>
    </Modal>
  );
}
