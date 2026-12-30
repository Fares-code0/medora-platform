import {
  CheckCheck,
  EllipsisVertical,
  Eye,
  FileDown,
  FolderHeart,
  LineChart,
  MessageSquarePlus,
  Paperclip,
  Printer,
  UserRound,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Button, Dropdown, IconButton, Tooltip, type MenuEntry } from '@/components/ui';
import { isAiAssistantAvailable } from '@/configs/ai-availability';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { MedoraAiLogo } from '@/shared/components/branding';
import { exportPdf, printDataset } from '@/utils/export';

import { labReportDataset } from '../model/lab-export';
import type { LabTest } from '../model/types';

/**
 * Per-test actions — D-11/D-13/D-14 turned the ⋯ menu from a navigation strip
 * into a worklist control.
 *
 * **Mark reviewed is a button, not a menu item, and only when it applies.**
 * It is the action UX §2.6 makes mandatory for critical results, and burying
 * a mandatory action two clicks deep behind an ellipsis is how it gets
 * skipped. A result already reviewed, or one with nothing released, gets no
 * button at all — the affordance follows the state rather than appearing
 * disabled beside every row.
 */

export interface LabRowActionsProps {
  test: LabTest;
  onOpenTest: (test: LabTest) => void;
  /** Omitted where the review loop is not wired (none today; kept honest). */
  review?:
    | {
        readonly canReview: boolean;
        readonly canAttach: boolean;
        readonly canTrend: boolean;
        readonly isCritical: boolean;
        readonly onMarkReviewed: () => void;
        readonly onAttach: () => void;
        readonly onViewTrend: () => void;
        /** Null when the service keeps no annotations (`capabilities.annotations`). */
        readonly onAnnotate: (() => void) | null;
      }
    | undefined;
}

export function LabRowActions({ test, onOpenTest, review }: LabRowActionsProps) {
  const t = useT();
  const navigate = useNavigate();

  const entries: MenuEntry[] = [
    { id: 'view-test', label: t('labs.action.viewResult'), icon: Eye, onSelect: () => onOpenTest(test) },
    ...(review?.canTrend === true
      ? [
          {
            id: 'view-trend',
            label: t('labs.action.viewTrend'),
            icon: LineChart,
            onSelect: review.onViewTrend,
          } satisfies MenuEntry,
        ]
      : []),
    ...(review?.canAttach === true
      ? [
          {
            id: 'attach-record',
            label: t('labs.action.attach'),
            icon: Paperclip,
            onSelect: review.onAttach,
          } satisfies MenuEntry,
        ]
      : []),
    ...(review !== undefined && review.onAnnotate !== null
      ? [
          {
            // Not gated on results: a note is worth writing on an order
            // still in the lab ("chased, verbally reported") as much as on
            // a released one.
            id: 'annotate',
            label: t('labs.action.addNote'),
            icon: MessageSquarePlus,
            onSelect: review.onAnnotate,
          } satisfies MenuEntry,
        ]
      : []),
    {
      id: 'view-patient',
      label: t('labs.action.viewPatient'),
      icon: UserRound,
      onSelect: () => navigate(routes.doctor.patient(test.patient.id)),
    },
    {
      id: 'view-record',
      label: t('labs.action.viewRecord'),
      icon: FolderHeart,
      onSelect: () => navigate(`${routes.doctor.medicalRecords}?patient=${test.patient.id}`),
    },
    { type: 'separator', id: 'sep-documents' },
    {
      id: 'print',
      label: t('labs.action.print'),
      icon: Printer,
      onSelect: () => printDataset(labReportDataset(test)),
    },
    {
      id: 'export-pdf',
      label: t('labs.action.exportPdf'),
      icon: FileDown,
      onSelect: () => exportPdf(labReportDataset(test)),
    },
    ...(isAiAssistantAvailable()
      ? [
          {
            id: 'ai',
            label: t('labs.action.aiAnalysis'),
            icon: MedoraAiLogo,
            onSelect: () =>
              navigate(
                `${routes.doctor.assistant}?context=labs&refId=${test.id}&patientId=${test.patient.id}`,
              ),
          } satisfies MenuEntry,
        ]
      : []),
  ];

  return (
    <div
      className="flex flex-wrap items-center justify-end gap-1 md:flex-nowrap"
      onClick={(event) => event.stopPropagation()}
    >
      {review?.canReview === true ? (
        <Button
          size="sm"
          variant={review.isCritical ? 'primary' : 'ghost'}
          leadingIcon={CheckCheck}
          onClick={review.onMarkReviewed}
          // The visible label stays one word: the column is narrow and the
          // full sentence belongs to assistive tech, not to the layout.
          aria-label={t(
            review.isCritical ? 'labs.action.reviewCriticalLabel' : 'labs.action.reviewLabel',
            { id: test.id },
          )}
        >
          {t('labs.action.review')}
        </Button>
      ) : null}
      <Tooltip content={t('labs.action.viewResult')}>
        <IconButton
          icon={Eye}
          size="sm"
          aria-label={t('labs.action.viewLabel', { id: test.id })}
          onClick={() => onOpenTest(test)}
        />
      </Tooltip>
      <Dropdown
        align="end"
        menuLabel={t('labs.action.menuFor', { id: test.id })}
        entries={entries}
        trigger={
          <IconButton
            icon={EllipsisVertical}
            size="sm"
            aria-label={t('labs.action.moreFor', { id: test.id })}
          />
        }
      />
    </div>
  );
}
