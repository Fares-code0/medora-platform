import {
  EllipsisVertical,
  FileDown,
  FilePen,
  FilePlus2,
  Flag,
  FlaskConical,
  Paperclip,
  Pill,
  Printer,
  Share2,
  UserRound,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Button, Dropdown, IconButton, Select } from '@/components/ui';
import { isAiAssistantAvailable } from '@/configs/ai-availability';
import { useShareLink } from '@/hooks/useShareLink';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { MedoraAiLogo } from '@/shared/components/branding';
import { exportPdf, printDataset } from '@/utils/export';

import { recordSummaryDataset } from '../../model/record-export';
import { allowedTransitions, canAmend, canEditRecord } from '../../model/record-lifecycle';
import { RECORD_STATUS_META, type MedicalRecord, type MedicalRecordStatus } from '../../model/types';

/**
 * Record quick actions — View patient navigates to the profile; Ask AI
 * opens the assistant seeded with this record (accent-violet AI
 * signature, DS §7.3); the overflow menu prints/exports the clinical
 * summary through the shared export engine and shares a copyable link.
 *
 * D-21 added the two lifecycle controls. **Add addendum** appears only once
 * something on the record is signed — before that the unsigned note is still
 * the working draft and there is nothing to append to. The **status** select
 * offers only the transitions the map allows from here, so an illegal one is
 * not a disabled option, it is an absent one; the service refuses it a second
 * time regardless.
 */
export function RecordQuickActions({
  record,
  onAttach,
  onAmend,
  onEdit,
  onReportIssue,
  onStatusChange,
  statusSubmitting = false,
}: {
  record: MedicalRecord;
  /** Opens the attach dialog; passed only when a file can be attached. */
  onAttach?: (() => void) | undefined;
  onAmend?: (() => void) | undefined;
  /** Opens the draft edit (DEC-004); offered only while `canEditRecord`. */
  onEdit?: (() => void) | undefined;
  onReportIssue?: (() => void) | undefined;
  onStatusChange?: ((status: MedicalRecordStatus) => void) | undefined;
  statusSubmitting?: boolean;
}) {
  const t = useT();
  const navigate = useNavigate();
  const shareLink = useShareLink();
  const transitions = allowedTransitions(record);

  return (
    <>
      {canEditRecord(record) && onEdit !== undefined ? (
        <Button variant="secondary" leadingIcon={FilePen} onClick={onEdit}>
          {t('records.action.edit')}
        </Button>
      ) : null}
      {canAmend(record) && onAmend !== undefined ? (
        <Button variant="secondary" leadingIcon={FilePlus2} onClick={onAmend}>
          {t('records.action.addAddendum')}
        </Button>
      ) : null}
      {onAttach !== undefined ? (
        <Button variant="secondary" leadingIcon={Paperclip} onClick={onAttach}>
          {t('records.action.attachFile')}
        </Button>
      ) : null}
      {transitions.length > 0 && onStatusChange !== undefined ? (
        <Select
          aria-label={t('records.action.changeStatus')}
          placeholder={t('appointments.filterChip.status', {
            value: t(RECORD_STATUS_META[record.status].labelKey),
          })}
          disabled={statusSubmitting}
          options={transitions.map((status) => ({
            value: status,
            label: t('records.action.mark', {
              status: t(RECORD_STATUS_META[status].labelKey).toLowerCase(),
            }),
          }))}
          value={null}
          onChange={(value) => onStatusChange(value as MedicalRecordStatus)}
          containerClassName="w-48"
        />
      ) : null}
      <Button
        leadingIcon={UserRound}
        onClick={() => navigate(routes.doctor.patient(record.patient.id))}
      >
        {t('records.action.viewPatient')}
      </Button>
      {isAiAssistantAvailable() ? (
<Button
        variant="ai"
        leadingIcon={MedoraAiLogo}
        onClick={() =>
          navigate(
            `${routes.doctor.assistant}?context=record&refId=${record.id}&patientId=${record.patient.id}`,
          )
        }
      >
        {t('records.action.askAi')}
      </Button>
) : null}
      <Dropdown
        align="end"
        menuLabel={t('records.action.moreFor', { id: record.id })}
        entries={[
          {
            id: 'lab-results',
            label: t('records.action.labResults'),
            icon: FlaskConical,
            onSelect: () => navigate(`${routes.doctor.labs}?patient=${record.patient.id}`),
          },
          {
            id: 'prescriptions',
            label: t('records.action.prescriptions'),
            icon: Pill,
            onSelect: () => navigate(`${routes.doctor.pharmacy}?patient=${record.patient.id}`),
          },
          {
            id: 'print',
            label: t('records.action.print'),
            icon: Printer,
            onSelect: () => printDataset(recordSummaryDataset(record)),
          },
          {
            id: 'export-pdf',
            label: t('records.action.exportPdf'),
            icon: FileDown,
            onSelect: () => exportPdf(recordSummaryDataset(record)),
          },
          {
            id: 'share',
            label: t('records.action.share'),
            icon: Share2,
            onSelect: () => void shareLink(routes.doctor.medicalRecord(record.id)),
          },
          ...(onReportIssue === undefined
            ? []
            : ([
                { type: 'separator', id: 'sep-report' },
                {
                  id: 'report-issue',
                  label: t('records.action.reportIssue'),
                  icon: Flag,
                  onSelect: onReportIssue,
                },
              ] as const)),
        ]}
        trigger={<IconButton icon={EllipsisVertical} aria-label={t('records.action.more')} />}
      />
    </>
  );
}
