import { useMemo, useState } from 'react';

import { ArrowLeft, UserPlus, UserRoundX } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';

import { useCan, useToast } from '@/app/providers';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Badge, Button, Card, DataTable, LinkButton, type DataTableColumn } from '@/components/ui';
import { formatDateTime, isolate, useT } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';

import { useScopedHospital } from '../api/queries';
import {
  useDepartmentOptions,
  useDoctorEmployments,
  useStaffingMutations,
} from '../api/staffing-queries';
import { EndAccessDialog } from '../components/EndAccessDialog';
import { RefusalAlert } from '../components/RefusalAlert';
import { StartAccessDialog } from '../components/StartAccessDialog';
import { isRetryable, refusalText } from '../model/errors';
import { isUuid, startBody, type Employment, type StartDraft } from '../model/staffing';

/**
 * One doctor's employment record at this hospital (#120 Part B).
 *
 * The doctor id in the URL is only a reference: `GET /doctors/{id}/employments`
 * answers a Hospital Admin with this hospital's employments only, and 404 for
 * a doctor this hospital never employed — which is shown exactly like an
 * unknown id. A malformed id is refused here without a request.
 *
 * An active employment at this hospital can be ended (confirmed, with a
 * reason). A doctor with none active here can be employed. Moving a doctor
 * to another hospital is a transfer, which the API reserves to a Platform
 * Admin; it is not offered.
 */
export function DoctorEmploymentsPage() {
  const t = useT();
  const { doctorId: rawId = '' } = useParams();
  const doctorId = isUuid(rawId) ? rawId.trim() : '';
  const employments = useDoctorEmployments(doctorId);
  const hospital = useScopedHospital();
  const can = useCan();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { startEmployment, endEmployment } = useStaffingMutations();
  const departments = useDepartmentOptions(can('settings.manageSystem'));
  const [employing, setEmploying] = useState(false);
  const [ending, setEnding] = useState<Employment | null>(null);

  const notFound =
    doctorId === '' || (isApiError(employments.error) && employments.error.kind === 'not_found');
  const rows = employments.data ?? [];
  const activeHere = rows.some((row) => row.active && row.hospital.id === hospital?.id);
  const canEmploy = doctorId !== '' && (notFound || (employments.isSuccess && !activeHere));

  const departmentName = useMemo(() => {
    const names = new Map((departments.data?.items ?? []).map((d) => [d.id, d.name] as const));
    return (id: string | null) =>
      id === null
        ? t('hospitalAdmin.notSet')
        : (names.get(id) ?? t('hospitalAdmin.staffing.departmentOnRecord'));
  }, [departments.data, t]);

  const columns = useMemo<ReadonlyArray<DataTableColumn<Employment>>>(
    () => [
      {
        id: 'hospital',
        header: t('hospitalAdmin.staffing.hospital'),
        cell: (row) => <span className="font-medium text-text-primary">{row.hospital.name}</span>,
        rowHeader: true,
      },
      {
        id: 'department',
        header: t('hospitalAdmin.staffing.department'),
        cell: (row) => departmentName(row.hospitalDepartmentId),
        hideBelowMd: true,
      },
      {
        id: 'started',
        header: t('hospitalAdmin.staffing.started'),
        cell: (row) => formatDateTime(row.startedAt),
      },
      {
        id: 'ended',
        header: t('hospitalAdmin.staffing.ended'),
        cell: (row) => (row.endedAt === null ? '—' : formatDateTime(row.endedAt)),
        hideBelowMd: true,
      },
      {
        id: 'status',
        header: t('hospitalAdmin.field.status'),
        cell: (row) => (
          <Badge variant={row.active ? 'success' : 'neutral'}>
            {t(
              row.active
                ? 'hospitalAdmin.staffing.status.active'
                : 'hospitalAdmin.staffing.status.ended',
            )}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: t('hospitalAdmin.staffing.actions'),
        cell: (row) =>
          // Only this hospital's own active employment: the end route is scoped to it.
          row.active && row.hospital.id === hospital?.id ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={UserRoundX}
              onClick={() => {
                endEmployment.reset();
                setEnding(row);
              }}
            >
              {t('hospitalAdmin.staffing.employment.end')}
            </Button>
          ) : null,
      },
    ],
    [t, departmentName, hospital?.id, endEmployment],
  );

  const submitEmploy = (draft: StartDraft) => {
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
          toast({
            variant: 'success',
            title: t('hospitalAdmin.staffing.employ.done'),
            description: t('hospitalAdmin.staffing.sessionsRevoked', {
              count: String(result.sessionsRevoked),
            }),
          });
          if (body.subjectId !== doctorId) {
            navigate(routes.hospitalAdmin.doctorEmployments(body.subjectId));
          }
        },
      },
    );
  };

  const confirmEnd = (reason: string) => {
    if (ending === null) return;
    endEmployment.mutate(
      { employmentId: ending.id, input: { reason } },
      {
        onSuccess: (result) => {
          setEnding(null);
          toast({
            variant: 'success',
            title: t('hospitalAdmin.staffing.employment.ended'),
            description: t('hospitalAdmin.staffing.sessionsRevoked', {
              count: String(result.sessionsRevoked),
            }),
          });
        },
      },
    );
  };

  const back = (
    <LinkButton
      href={routes.hospitalAdmin.staffing}
      variant="ghost"
      size="sm"
      leadingIcon={ArrowLeft}
    >
      {t('hospitalAdmin.staffing.back')}
    </LinkButton>
  );

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={t('hospitalAdmin.staffing.employment.title')}
          caption={
            doctorId === ''
              ? undefined
              : t('hospitalAdmin.staffing.employment.caption', { id: isolate(doctorId) })
          }
          showCaption={doctorId !== ''}
          actions={
            <div className="flex flex-wrap gap-2">
              {back}
              {canEmploy ? (
                <Button
                  leadingIcon={UserPlus}
                  onClick={() => {
                    startEmployment.reset();
                    setEmploying(true);
                  }}
                >
                  {t('hospitalAdmin.staffing.employ.thisDoctor')}
                </Button>
              ) : null}
            </div>
          }
        />

        {notFound ? (
          <EmptyState
            title={t('hospitalAdmin.staffing.employment.noneTitle')}
            description={t('hospitalAdmin.staffing.employment.none')}
          />
        ) : employments.isPending && employments.fetchStatus !== 'idle' ? (
          <Skeleton className="h-40 w-full" />
        ) : employments.isError ? (
          isRetryable(employments.error) ? (
            <ErrorState
              title={t('hospitalAdmin.staffing.employment.error')}
              description={refusalText(employments.error, t)}
              onRetry={() => void employments.refetch()}
            />
          ) : (
            <RefusalAlert
              titleKey="hospitalAdmin.staffing.employment.error"
              error={employments.error}
            />
          )
        ) : (
          <Card padding="none">
            <DataTable
              columns={columns}
              rows={rows}
              getRowId={(row) => row.id}
              caption={t('hospitalAdmin.staffing.employment.title')}
              emptyState={
                <EmptyState
                  title={t('hospitalAdmin.staffing.employment.noneTitle')}
                  headingLevel="h3"
                />
              }
            />
          </Card>
        )}

        <Alert variant="info" title={t('hospitalAdmin.staffing.platformOnlyTitle')}>
          {t('hospitalAdmin.staffing.platformOnly')}
        </Alert>
      </PageSections>

      <StartAccessDialog
        open={employing}
        subject="doctor"
        initialSubjectId={doctorId}
        submitting={startEmployment.isPending}
        error={startEmployment.error}
        onClose={() => setEmploying(false)}
        onSubmit={submitEmploy}
      />
      <EndAccessDialog
        open={ending !== null}
        titleKey="hospitalAdmin.staffing.employment.endTitle"
        bodyKey="hospitalAdmin.staffing.employment.endBody"
        confirmKey="hospitalAdmin.staffing.employment.end"
        submitting={endEmployment.isPending}
        error={endEmployment.error}
        onClose={() => setEnding(null)}
        onConfirm={confirmEnd}
      />
    </PageContainer>
  );
}
