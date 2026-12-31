import {
  CalendarPlus,
  EllipsisVertical,
  FileText,
  Flag,
  MessageSquare,
  Pill,
  Printer,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { useDoctorProfile } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { PAGE_TITLE_CLASS } from '@/components/layout';
import { StatusBadge } from '@/components/patterns';
import { Avatar, Button, Card, Dropdown, IconButton } from '@/components/ui';
import { isAiAssistantAvailable } from '@/configs/ai-availability';
import { dataErrorReportService } from '@/features/shared-domain/data-error-reports';
import {
  PATIENT_STATUS_META,
  RISK_LEVEL_META,
  type Patient,
} from '@/features/shared-domain/patient-identity';
import { useDisclosure } from '@/hooks/useDisclosure';
import { type MessageKey, useDirection, useT, useTx } from '@/i18n';
import { routes } from '@/routes';
import { MedoraAiLogo } from '@/shared/components/branding';
import { exportPdf, printDataset } from '@/utils/export';

import { patientSummaryDataset } from '../../model/patient-export';
import type { AllergyRecord, AllergySeverity } from '../../model/profile-types';

import { ReportDataErrorDialog } from './ReportDataErrorDialog';

/** One allergy in the strip: "Penicillin (severe)". */
const ALLERGY_ITEM_KEY: Record<AllergySeverity, MessageKey> = {
  mild: 'patients.header.allergy.mild',
  moderate: 'patients.header.allergy.moderate',
  severe: 'patients.header.allergy.severe',
};

/**
 * Identity header — the UX 2.3 custom composite: photo, name (page h1),
 * key facts, status/risk badges, quick actions, and the FIXED allergy
 * strip (UX 1.5 rule 4: allergy data renders in a non-dismissible
 * position in the patient header — never only in a tab).
 */
export interface PatientIdentityHeaderProps {
  patient: Patient;
  allergies: readonly AllergyRecord[];
  /** The chronic conditions could not be read, so an export must not print none. */
  conditionsUnavailable?: boolean | undefined;
  onViewRecord: () => void;
}

export function PatientIdentityHeader({
  patient,
  allergies,
  conditionsUnavailable = false,
  onViewRecord,
}: PatientIdentityHeaderProps) {
  const t = useT();
  const tx = useTx();
  const direction = useDirection();
  const identifier = (value: string) =>
    direction === 'rtl' ? <span dir="ltr">{value}</span> : value;
  const navigate = useNavigate();
  const { profile } = useDoctorProfile();
  const reportDialog = useDisclosure();
  const hasSevere = allergies.some((allergy) => allergy.severity === 'severe');
  const statusMeta = PATIENT_STATUS_META[patient.status];
  const riskMeta = RISK_LEVEL_META[patient.riskLevel];

  return (
    <Card>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4">
            <Avatar name={patient.name} size="lg" decorative />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className={PAGE_TITLE_CLASS}>{patient.name}</h1>
                <StatusBadge status={statusMeta.kind} label={t(statusMeta.labelKey)} />
                <StatusBadge
                  status={riskMeta.kind}
                  label={t('patient.riskLabel', { level: t(riskMeta.labelKey) })}
                />
              </div>
              <p className="mt-1 text-body-sm text-text-secondary">
                {/* One run in the page's own direction. In English it is
                    Latin-only from end to end: isolating the blood group alone
                    would carry it to the far end of the line. In Arabic the
                    words are Arabic, so each identifier is isolated instead and
                    the message isolates the blood group (`docs/handoff/i18n.md` §5). */}
                <span dir={direction}>
                  <span className="font-mono">
                    {tx('patients.mrn', { mrn: identifier(patient.mrn) })}
                  </span>
                  {' · '}
                  <span className="font-mono">{identifier(patient.id)}</span>
                  {' · '}
                  {t('patients.header.demographics', {
                    age: t('patients.header.age', { count: patient.age }),
                    gender: t(
                      patient.gender === 'female'
                        ? 'appointments.patient.female'
                        : 'appointments.patient.male',
                    ),
                    bloodType: patient.bloodType,
                  })}
                </span>
              </p>
              <p className="mt-0.5 text-body-sm text-text-tertiary">
                {t('patients.header.assignedTo', { doctor: patient.assignedDoctor })}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              leadingIcon={CalendarPlus}
              onClick={() => navigate(routes.doctor.bookAppointment({ patientId: patient.id }))}
            >
              {t('patients.row.schedule')}
            </Button>
            <Button
              variant="secondary"
              leadingIcon={MessageSquare}
              onClick={() => navigate(routes.doctor.composeMessage({ patientId: patient.id }))}
            >
              {t('appointmentDetail.sendMessage')}
            </Button>
            <Button variant="secondary" leadingIcon={FileText} onClick={onViewRecord}>
              {t('patients.header.medicalRecord')}
            </Button>
            {isAiAssistantAvailable() ? (
              <Button
                variant="ai"
                leadingIcon={MedoraAiLogo}
                onClick={() =>
                  navigate(`${routes.doctor.assistant}?context=patient&patientId=${patient.id}`)
                }
              >
                {t('nav.assistant')}
              </Button>
            ) : null}
            <Dropdown
              align="end"
              menuLabel={t('appointments.row.moreActionsFor', { reference: patient.name })}
              entries={[
                {
                  id: 'prescriptions',
                  label: t('patients.header.prescriptions'),
                  icon: Pill,
                  onSelect: () => navigate(`${routes.doctor.pharmacy}?patient=${patient.id}`),
                },
                {
                  id: 'print',
                  label: t('patients.header.print'),
                  icon: Printer,
                  onSelect: () => printDataset(patientSummaryDataset(patient, allergies, conditionsUnavailable)),
                },
                {
                  id: 'export',
                  label: t('ui.exportPdf'),
                  icon: FileText,
                  onSelect: () => exportPdf(patientSummaryDataset(patient, allergies, conditionsUnavailable)),
                },
                // Was a `mailto:` carrying the patient's name and MRN in the
                // subject: nothing recorded, nothing routed, and PHI handed
                // to whatever mail client the machine has. It now files a
                // report the administrators' queue reads (D-07) — where one
                // exists. A live build has no patient-level report route, so
                // the entry is absent there rather than toasting a report
                // into a queue nobody can read.
                ...(dataErrorReportService.available
                  ? ([
                      { type: 'separator', id: 'sep' },
                      {
                        id: 'flag',
                        label: t('patients.header.flagError'),
                        icon: Flag,
                        onSelect: reportDialog.open,
                      },
                    ] as const)
                  : []),
              ]}
              trigger={
                <IconButton icon={EllipsisVertical} aria-label={t('patients.header.moreActions')} />
              }
            />
          </div>
        </div>

        {allergies.length > 0 ? (
          <Alert
            variant={hasSevere ? 'error' : 'warning'}
            critical
            title={t('patients.header.allergies', {
              list: allergies
                .map((allergy) =>
                  t(ALLERGY_ITEM_KEY[allergy.severity], { allergen: allergy.allergen }),
                )
                .join(' · '),
            })}
          />
        ) : null}
      </div>

      <ReportDataErrorDialog
        patient={patient}
        reportedBy={profile.fullName}
        open={reportDialog.isOpen}
        onClose={reportDialog.close}
      />
    </Card>
  );
}
