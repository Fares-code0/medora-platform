import { Download, Eye, Paperclip } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Alert } from '@/components/feedback';
import { Badge, Button, IconButton, Tooltip } from '@/components/ui';
import { useDocumentStorage } from '@/features/doctor/patients/api/usePatientDocumentAccess';
import { useRecordAttachmentsQuery } from '@/features/shared-domain/record-attachments';
import { isolate, useT } from '@/i18n';
import { routes } from '@/routes';
import { formatDate } from '@/utils/dates';

import { useRecordAttachmentAccess } from '../../hooks/useRecordAttachmentAccess';
import { RECORD_ATTACHMENT_KIND_META, type MedicalRecord } from '../../model/types';

import { EmptySectionNote, RecordSectionCard } from './RecordSectionCard';

/**
 * Attachments — files linked to the encounter. View and Download
 * ask the API for the stored file (`useRecordAttachmentAccess`). They used to
 * build a PDF of the file's name and size and hand it over under the file's
 * own name. A deployment with no object store offers neither and says so once,
 * as the patient's Documents tab does.
 *
 * **Lab reports filed here by D-14 render alongside them**, read from
 * `shared-domain/record-attachments`. This is the half of attach-to-record
 * that makes the other half honest: without it the Labs screen would report
 * "attached to this record" and the record would show nothing. They are
 * listed separately, and each links back to the result it came from, because
 * a lab report on a chart is a pointer to a result rather than a file
 * somebody uploaded.
 */

function formatSize(sizeKb: number): string {
  return sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${String(sizeKb)} KB`;
}

export function RecordAttachmentsSection({ record }: { record: MedicalRecord }) {
  const labReports = useRecordAttachmentsQuery(record.id);
  const filed = labReports.data ?? [];
  const t = useT();
  const storage = useDocumentStorage();
  const access = useRecordAttachmentAccess(record.id);
  // A failed health read does not hide the actions: the file's own request
  // then says what is wrong.
  const canOpen = storage.isError || storage.data === 'available';

  return (
    <RecordSectionCard title={t('recordAttachments.title')}>
      {record.attachments.length > 0 && storage.data === 'unconfigured' ? (
        <Alert variant="info" title={t('recordAttachments.noStorage.title')} className="mb-4">
          {t('recordAttachments.noStorage.body')}
        </Alert>
      ) : null}

      {record.attachments.length === 0 && filed.length === 0 ? (
        <EmptySectionNote>{t('recordAttachments.empty')}</EmptySectionNote>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {record.attachments.map((attachment) => (
            <li
              key={attachment.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex min-w-0 items-center gap-3">
                <Paperclip
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-text-tertiary"
                  strokeWidth={1.75}
                />
                <div className="min-w-0">
                  <p className="truncate text-body-sm font-medium text-text-primary">
                    {attachment.name}
                  </p>
                  <p className="text-caption text-text-tertiary">
                    <span dir="ltr">{formatSize(attachment.sizeKb)}</span> · <bdi>{attachment.uploadedBy}</bdi>{' '}
                    · {formatDate(attachment.uploadedAt)}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Badge variant="neutral">
                  {t(RECORD_ATTACHMENT_KIND_META[attachment.kind].labelKey)}
                </Badge>
                {canOpen ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Eye}
                      aria-label={t('recordAttachments.viewNamed', {
                        name: isolate(attachment.name),
                      })}
                      loading={access.pendingId === attachment.id}
                      onClick={() => access.open(attachment, 'view')}
                    >
                      {t('recordAttachments.view')}
                    </Button>
                    <Tooltip content={t('recordAttachments.download')}>
                      <IconButton
                        icon={Download}
                        size="sm"
                        aria-label={t('recordAttachments.downloadNamed', {
                          name: isolate(attachment.name),
                        })}
                        disabled={access.pendingId === attachment.id}
                        onClick={() => access.open(attachment, 'download')}
                      />
                    </Tooltip>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {filed.length > 0 ? (
        <div className="mt-4">
          <p className="text-caption font-semibold uppercase tracking-wider text-text-tertiary">
            {t('recordAttachments.labReports')}
          </p>
          <ul className="mt-2 flex flex-col divide-y divide-border">
            {filed.map((attachment) => (
              <li
                key={attachment.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Paperclip
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0 text-text-tertiary"
                    strokeWidth={1.75}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-body-sm font-medium text-text-primary">
                      {attachment.name}
                    </p>
                    <p className="text-caption text-text-tertiary">
                      {t('recordAttachments.values', { count: attachment.resultCount })}
                      {attachment.abnormalCount > 0
                        ? ` · ${t('recordAttachments.abnormal', { count: attachment.abnormalCount })}`
                        : ''}{' '}
                      · <bdi>{attachment.attachedBy}</bdi> · {formatDate(attachment.attachedAt)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {attachment.hasCriticalResult ? (
                    <Badge variant="error">{t('recordAttachments.critical')}</Badge>
                  ) : null}
                  <Badge variant="neutral">{t('recordAttachments.labResult')}</Badge>
                  <Link
                    to={routes.doctor.labReport(attachment.labId)}
                    className="rounded-control text-body-sm font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {t('recordAttachments.openResult')}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </RecordSectionCard>
  );
}
