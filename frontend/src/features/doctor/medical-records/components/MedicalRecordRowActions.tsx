import { EllipsisVertical, Eye, FileDown, Printer, Share2, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { useToast } from '@/app/providers';
import { Dropdown, IconButton, Tooltip, type MenuEntry } from '@/components/ui';
import { useShareLink } from '@/hooks/useShareLink';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { exportPdf, printDataset } from '@/utils/export';

import { useRecordLoader } from '../api/useMedicalRecordsQuery';
import { recordSummaryDataset } from '../model/record-export';
import type { MedicalRecord, MedicalRecordSummary } from '../model/types';

/**
 * Per-record actions — the inline eye opens the record detail page; the
 * ⋯ menu holds navigation plus real print/export of the clinical summary
 * and a copyable share link.
 *
 * A row is the list's summary, so print and export load the full document
 * first — a printout missing the plan and medications would read as a record
 * that has none.
 */

export interface MedicalRecordRowActionsProps {
  record: MedicalRecordSummary;
  onOpenRecord: (record: MedicalRecordSummary) => void;
}

export function MedicalRecordRowActions({ record, onOpenRecord }: MedicalRecordRowActionsProps) {
  const t = useT();
  const navigate = useNavigate();
  const shareLink = useShareLink();
  const { toast } = useToast();
  const loadRecord = useRecordLoader();

  const withFullRecord = (act: (full: MedicalRecord) => void) => {
    loadRecord(record.id).then(act, () =>
      toast({
        variant: 'error',
        title: t('records.action.loadFailed.title'),
        description: t('records.action.loadFailed.body'),
      }),
    );
  };

  const entries: MenuEntry[] = [
    {
      id: 'view-record',
      label: t('records.action.view'),
      icon: Eye,
      onSelect: () => onOpenRecord(record),
    },
    {
      id: 'view-patient',
      label: t('records.action.viewPatient'),
      icon: UserRound,
      onSelect: () => navigate(routes.doctor.patient(record.patient.id)),
    },
    { type: 'separator', id: 'sep-documents' },
    {
      id: 'print',
      label: t('records.action.print'),
      icon: Printer,
      onSelect: () => withFullRecord((full) => printDataset(recordSummaryDataset(full))),
    },
    {
      id: 'export-pdf',
      label: t('records.action.exportPdf'),
      icon: FileDown,
      onSelect: () => withFullRecord((full) => exportPdf(recordSummaryDataset(full))),
    },
    {
      id: 'share',
      label: t('records.action.share'),
      icon: Share2,
      onSelect: () => void shareLink(routes.doctor.medicalRecord(record.id)),
    },
  ];

  return (
    <div
      className="flex flex-wrap items-center justify-end gap-1 md:flex-nowrap"
      onClick={(event) => event.stopPropagation()}
    >
      <Tooltip content={t('records.action.view')}>
        <IconButton
          icon={Eye}
          size="sm"
          aria-label={t('records.action.viewNamed', { id: record.id })}
          onClick={() => onOpenRecord(record)}
        />
      </Tooltip>
      <Dropdown
        align="end"
        menuLabel={t('records.action.menuFor', { id: record.id })}
        entries={entries}
        trigger={
          <IconButton
            icon={EllipsisVertical}
            size="sm"
            aria-label={t('records.action.moreFor', { id: record.id })}
          />
        }
      />
    </div>
  );
}
