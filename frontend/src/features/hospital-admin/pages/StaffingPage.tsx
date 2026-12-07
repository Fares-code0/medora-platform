import { useState } from 'react';

import { Search, UserPlus, UserRoundX } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { useCan, useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Badge, Button, Card, Input } from '@/components/ui';
import { isolate, useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';

import { useStaffingMutations } from '../api/staffing-queries';
import { EndAccessDialog } from '../components/EndAccessDialog';
import { StartAccessDialog } from '../components/StartAccessDialog';
import { idError, startBody, type StaffingResult, type StartDraft } from '../model/staffing';

/**
 * Staffing at this hospital (#120 Part B).
 *
 * What the API lets a Hospital Admin do, and only that:
 *
 * - `doctors.manage`: start a doctor's employment here, open a doctor's
 *   employment record (`GET /doctors/{id}/employments`, confined by the
 *   server to this hospital) and end an employment from it.
 * - `roles.manage`: start a staff member's affiliation here, and end one
 *   whose id this screen received from the server when it was started.
 *
 * What it does not: there is no hospital-tier list of this hospital's
 * doctors, employments, staff, affiliations or administrators (backend
 * #200), so nothing here pretends to be one — the gap is stated on the page.
 * Transfers between hospitals and administrator grants are `@PlatformScope()`
 * and are not offered at all.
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

        <div data-testid="staffing-lists-unavailable">
          <Alert variant="info" title={t('hospitalAdmin.staffing.listsUnavailableTitle')}>
            {t('hospitalAdmin.staffing.listsUnavailable')}
          </Alert>
        </div>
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

/** An affiliation this screen started, by the id the server returned for it. */
interface StartedAffiliation {
  readonly id: string;
  readonly staffId: string;
  readonly ended: boolean;
}

function StaffAffiliationsCard() {
  const t = useT();
  const { toast } = useToast();
  const { startAffiliation, endAffiliation } = useStaffingMutations();
  const [affiliating, setAffiliating] = useState(false);
  const [started, setStarted] = useState<readonly StartedAffiliation[]>([]);
  const [ending, setEnding] = useState<StartedAffiliation | null>(null);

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
          setStarted((rows) => [{ id: result.id, staffId: body.subjectId, ended: false }, ...rows]);
          toast(sessionsToast(t, 'hospitalAdmin.staffing.affiliate.done', result));
        },
      },
    );
  };

  const confirmEnd = (reason: string) => {
    if (ending === null) return;
    const target = ending;
    endAffiliation.mutate(
      { affiliationId: target.id, input: { reason } },
      {
        onSuccess: (result) => {
          setEnding(null);
          setStarted((rows) =>
            rows.map((row) => (row.id === target.id ? { ...row, ended: true } : row)),
          );
          toast(sessionsToast(t, 'hospitalAdmin.staffing.affiliation.ended', result));
        },
      },
    );
  };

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
      {started.length === 0 ? (
        <p className="text-body-sm text-text-secondary">{t('hospitalAdmin.staffing.staff.none')}</p>
      ) : (
        <section aria-labelledby="hospital-admin-started-affiliations">
          <h3
            id="hospital-admin-started-affiliations"
            className="mb-2 text-body-sm font-semibold text-text-primary"
          >
            {t('hospitalAdmin.staffing.staff.started')}
          </h3>
          <ul className="flex flex-col divide-y divide-border">
            {started.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
                data-testid="started-affiliation"
              >
                <div className="flex flex-col">
                  <span className="text-body-sm text-text-primary">
                    {t('hospitalAdmin.staffing.staff.member', { id: isolate(row.staffId) })}
                  </span>
                  <span className="text-caption text-text-secondary">
                    {t('hospitalAdmin.staffing.reference', { id: isolate(row.id) })}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={row.ended ? 'neutral' : 'success'}>
                    {t(
                      row.ended
                        ? 'hospitalAdmin.staffing.status.ended'
                        : 'hospitalAdmin.staffing.status.active',
                    )}
                  </Badge>
                  {row.ended ? null : (
                    <Button
                      size="sm"
                      variant="secondary"
                      leadingIcon={UserRoundX}
                      onClick={() => {
                        endAffiliation.reset();
                        setEnding(row);
                      }}
                    >
                      {t('hospitalAdmin.staffing.affiliation.end')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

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
