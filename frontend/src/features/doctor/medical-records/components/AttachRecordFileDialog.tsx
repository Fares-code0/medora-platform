import { useRef, useState } from 'react';

import { Upload } from 'lucide-react';

import { failureTitle, writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Modal, Select } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { useAttachRecordFileMutation } from '../api/useAttachRecordFile';
import {
  RECORD_ATTACHMENT_ACCEPT,
  type AttachmentUploadRefusal,
} from '../model/attachment-upload-service';
import {
  RECORD_ATTACHMENT_KIND_META,
  type MedicalRecord,
  type RecordAttachmentKind,
} from '../model/types';

/**
 * Attach a file to a record (API §6.7).
 *
 * The kind has no default, for the reason `UploadDocumentDialog` gives: a
 * pre-selected one files everything under it. A refusal keeps the dialog, the
 * kind and the file, so only what was wrong has to change.
 */
const REFUSAL_KEYS: Record<AttachmentUploadRefusal, MessageKey> = {
  file: 'records.attach.refused.file',
  'too-large': 'records.attach.refused.tooLarge',
  'no-storage': 'records.attach.refused.noStorage',
  'not-uploaded': 'records.attach.refused.notUploaded',
  'not-editable': 'records.attach.refused.notEditable',
  'not-found': 'records.attach.refused.notFound',
  'not-filed': 'records.attach.refused.notFiled',
};

const KINDS = Object.keys(RECORD_ATTACHMENT_KIND_META) as RecordAttachmentKind[];

export interface AttachRecordFileDialogProps {
  readonly open: boolean;
  readonly record: MedicalRecord;
  readonly onClose: () => void;
}

export function AttachRecordFileDialog({ open, record, onClose }: AttachRecordFileDialogProps) {
  const t = useT();
  const { toast } = useToast();
  const mutation = useAttachRecordFileMutation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<RecordAttachmentKind | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [showIssues, setShowIssues] = useState(false);

  const close = () => {
    setKind(null);
    setFile(null);
    setShowIssues(false);
    mutation.reset();
    onClose();
  };

  const submit = () => {
    setShowIssues(true);
    if (kind === null || file === null || mutation.isPending) return;
    mutation.mutate(
      { recordId: record.id, file, kind },
      {
        onSuccess: (outcome) => {
          if (outcome.kind !== 'stored') return;
          toast({
            variant: 'success',
            title: t('records.attach.done', { name: file.name }),
            description: t('records.attach.done.body'),
          });
          close();
        },
      },
    );
  };

  const refusal = mutation.data?.kind === 'refused' ? mutation.data : undefined;

  return (
    <Modal
      open={open}
      onClose={close}
      size="md"
      title={t('records.attach.title')}
      description={t('records.attach.description', { id: record.id, name: record.patient.name })}
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={mutation.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} loading={mutation.isPending}>
            {t('records.attach.submit')}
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
          {refusal !== undefined ? (
            <Alert variant="error" critical title={t('records.attach.failed')}>
              {refusal.detail ?? t(REFUSAL_KEYS[refusal.reason])}
            </Alert>
          ) : null}
          {mutation.isError ? (
            <Alert
              variant="error"
              critical
              title={failureTitle(mutation.error, t('records.attach.failed'))}
            >
              {writeRefusal(mutation.error) ?? t('records.attach.refused.notFiled')}
            </Alert>
          ) : null}
          <Select
            label={t('records.attach.kind')}
            required
            value={kind}
            placeholder={t('patients.choose')}
            disabled={mutation.isPending}
            onChange={(value) => setKind(value as RecordAttachmentKind)}
            options={KINDS.map((value) => ({
              value,
              label: t(RECORD_ATTACHMENT_KIND_META[value].labelKey),
            }))}
            error={showIssues && kind === null ? t('records.attach.issue.kind') : undefined}
          />
          <div className="flex flex-col gap-1.5">
            {/* The button is the control a screen reader meets; the input only opens the picker. */}
            <input
              ref={fileRef}
              type="file"
              accept={RECORD_ATTACHMENT_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                const picked = event.target.files?.[0];
                // Reset first: picking the same file twice must fire again.
                event.target.value = '';
                if (picked !== undefined) setFile(picked);
              }}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={Upload}
                disabled={mutation.isPending}
                onClick={() => fileRef.current?.click()}
              >
                {t(file === null ? 'patients.upload.choose' : 'patients.upload.chooseAnother')}
              </Button>
              <span className="min-w-0 truncate text-body-sm text-text-secondary">
                {file === null ? t('patients.upload.noFile') : <bdi>{file.name}</bdi>}
              </span>
            </div>
            <p className="text-caption text-text-secondary">{t('records.attach.fileHint')}</p>
            {showIssues && file === null ? (
              <p className="text-caption text-error" role="alert">
                {t('records.attach.issue.file')}
              </p>
            ) : null}
          </div>
        </Stack>
      </form>
    </Modal>
  );
}
