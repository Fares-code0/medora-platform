import { useState } from 'react';

import { FileText, Search, UserPlus, UserRoundX } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { useCan, useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Button, Card, Input, LinkButton } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';

import { useStaffingMutations } from '../api/staffing-queries';
import { EndAccessDialog } from '../components/EndAccessDialog';
import { StaffingRoster } from '../components/StaffingRoster';
import { StartAccessDialog } from '../components/StartAccessDialog';
import {
  idError,
  startBody,
  type RosterEntry,
  type StaffingResult,
  type StartDraft,
} from '../model/staffing';

/**
 * Staffing at this hospital (#120 Part B).
 *
 * What the API lets a Hospital Admin do, and only that:
 *
 * - `doctors.manage`: list this hospital's doctor employments
 *   (`GET /hospitals/{id}/doctor-employments`, #200), start one, and open a
 *   doctor's employment record (`GET /doctors/{id}/employments`, confined by
 *   the server to this hospital) to end it there.
 * - `roles.manage`: list this hospital's staff affiliations
 *   (`GET /hospitals/{id}/staff-affiliations`, #200), start one, and end an
 *   active one from the list by the id the server listed it under.
 *
 * Every write invalidates the hospital's staffing queries, so the lists are
 * re-read from the server rather than patched here. Listing this hospital's
 * administrators, transfers between hospitals and administrator grants are
 * `@PlatformScope()` and are not offered at all.
 */
export function StaffingPage() {
  const t = useT();
  const can = useCan();
  const canDoctors = can('doctors.manage');
  const canStaff = can('roles.manage');

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={t('hospitalAdmin.staffing.title')}
          caption={t('hospitalAdmin.staffing.caption')}
          showCaption
        />

        {!canDoctors && !canStaff ? (
          <Alert variant="info" title={t('hospitalAdmin.staffing.noCapabilityTitle')}>
            {t('hospitalAdmin.staffing.noCapability')}
          </Alert>
        ) : null}

        {canDoctors ? <DoctorEmploymentsCard /> : null}
        {canStaff ? <StaffAffiliationsCard /> : null}

        <Alert variant="info" title={t('hospitalAdmin.staffing.platformOnlyTitle')}>
          {t('hospitalAdmin.staffing.platformOnly')}
        </Alert>
      </PageSections>
    </PageContainer>
  );
}

function sessionsToast(
  t: ReturnType<typeof useT>,
  titleKey: MessageKey,
  result: StaffingResult,
): { variant: 'success'; title: string; description: string } {
  return {
    variant: 'success',
    title: t(titleKey),
    description: t('hospitalAdmin.staffing.sessionsRevoked', {
      count: String(result.sessionsRevoked),
    }),
  };
}

/** An employment row opens the doctor's record, where it can be ended. */
function openRecord(row: RosterEntry) {
  return <OpenRecordLink row={row} />;
}

function OpenRecordLink({ row }: { row: RosterEntry }) {
  const t = useT();
  return (
    <LinkButton
      href={routes.hospitalAdmin.doctorEmployments(row.subjectId)}
      aria-label={t('hospitalAdmin.staffing.roster.openRecordFor', { name: row.displayName })}
      size="sm"
      variant="secondary"
      leadingIcon={FileText}
    >
      {t('hospitalAdmin.staffing.lookup')}
    </LinkButton>
  );
}

function DoctorEmploymentsCard() {
  const t = useT();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { startEmployment } = useStaffingMutations();
  const [doctorId, setDoctorId] = useState('');
  const [lookupError, setLookupError] = useState<MessageKey | undefined>(undefined);
  const [employing, setEmploying] = useState(false);

  const open = () => {
    const found = idError(doctorId);
    setLookupError(found);
    if (found === undefined) navigate(routes.hospitalAdmin.doctorEmployments(doctorId.trim()));
  };

  const submit = (draft: StartDraft) => {
    const body = startBody(draft);
    startEmployment.mutate(
      {
        doctorId: body.subjectId,
        reason: body.reason,
        ...(body.departmentId === undefined ? {} : { departmentId: body.departmentId }),
      },
      {
        onSuccess: (result) => {
          setEmploying(false);
          toast(sessionsToast(t, 'hospitalAdmin.staffing.employ.done', result));
          navigate(routes.hospitalAdmin.doctorEmployments(body.subjectId));
        },
      },
    );
  };

  return (
    <Card
      title={t('hospitalAdmin.staffing.doctors.title')}
      subtitle={t('hospitalAdmin.staffing.doctors.caption')}
      headerAction={
        <Button
          leadingIcon={UserPlus}
          onClick={() => {
            startEmployment.reset();
            setEmploying(true);
          }}
        >
          {t('hospitalAdmin.staffing.employ.open')}
        </Button>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-3 sm:flex-row sm:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          open();
        }}
      >
        <Input
          name="lookupDoctorId"
          label={t('hospitalAdmin.staffing.doctorId')}
          helperText={t('hospitalAdmin.staffing.lookupHelp')}
          value={doctorId}
          onChange={(event) => setDoctorId(event.target.value)}
          error={lookupError === undefined ? undefined : t(lookupError)}
          autoComplete="off"
          spellCheck={false}
          containerClassName="sm:max-w-md sm:flex-1"
        />
        <Button type="submit" variant="secondary" leadingIcon={Search} className="sm:mt-6">
          {t('hospitalAdmin.staffing.lookup')}
        </Button>
      </form>

      <div className="mt-4">
        <StaffingRoster kind="employments" action={openRecord} />
      </div>

      <StartAccessDialog
        open={employing}
        subject="doctor"
        initialSubjectId={doctorId.trim()}
        submitting={startEmployment.isPending}
        error={startEmployment.error}
        onClose={() => setEmploying(false)}
        onSubmit={submit}
      />
    </Card>
  );
}

function StaffAffiliationsCard() {
  const t = useT();
  const { toast } = useToast();
  const { startAffiliation, endAffiliation } = useStaffingMutations();
  const [affiliating, setAffiliating] = useState(false);
  const [ending, setEnding] = useState<RosterEntry | null>(null);

  const submit = (draft: StartDraft) => {
    const body = startBody(draft);
    startAffiliation.mutate(
      {
        staffId: body.subjectId,
        reason: body.reason,
        ...(body.departmentId === undefined ? {} : { departmentId: body.departmentId }),
      },
      {
        onSuccess: (result) => {
          setAffiliating(false);
          toast(sessionsToast(t, 'hospitalAdmin.staffing.affiliate.done', result));
        },
      },
    );
  };

  const confirmEnd = (reason: string) => {
    if (ending === null || endAffiliation.isPending) return;
    endAffiliation.mutate(
      { affiliationId: ending.id, input: { reason } },
      {
        onSuccess: (result) => {
          setEnding(null);
          toast(sessionsToast(t, 'hospitalAdmin.staffing.affiliation.ended', result));
        },
      },
    );
  };

  const endAction = (row: RosterEntry) =>
    row.active ? (
      <Button
        size="sm"
        variant="secondary"
        leadingIcon={UserRoundX}
        aria-label={t('hospitalAdmin.staffing.roster.endFor', { name: row.displayName })}
        onClick={() => {
          endAffiliation.reset();
          setEnding(row);
        }}
      >
        {t('hospitalAdmin.staffing.affiliation.end')}
      </Button>
    ) : null;

  return (
    <Card
      title={t('hospitalAdmin.staffing.staff.title')}
      subtitle={t('hospitalAdmin.staffing.staff.caption')}
      headerAction={
        <Button
          leadingIcon={UserPlus}
          onClick={() => {
            startAffiliation.reset();
            setAffiliating(true);
          }}
        >
          {t('hospitalAdmin.staffing.affiliate.open')}
        </Button>
      }
    >
      <StaffingRoster kind="affiliations" action={endAction} />

      <StartAccessDialog
        open={affiliating}
        subject="staff"
        submitting={startAffiliation.isPending}
        error={startAffiliation.error}
        onClose={() => setAffiliating(false)}
        onSubmit={submit}
      />
      <EndAccessDialog
        open={ending !== null}
        titleKey="hospitalAdmin.staffing.affiliation.endTitle"
        bodyKey="hospitalAdmin.staffing.affiliation.endBody"
        confirmKey="hospitalAdmin.staffing.affiliation.end"
        submitting={endAffiliation.isPending}
        error={endAffiliation.error}
        onClose={() => setEnding(null)}
        onConfirm={confirmEnd}
      />
    </Card>
  );
}
