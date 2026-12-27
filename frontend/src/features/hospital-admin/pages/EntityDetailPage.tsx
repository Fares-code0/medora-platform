import { useRef, useState } from 'react';

import { ArrowLeft, Pencil, Power } from 'lucide-react';
import { useParams } from 'react-router-dom';

import { useCan, useToast } from '@/app/providers';
import { EmptyState, ErrorState, Skeleton } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Fact, FactGrid } from '@/components/patterns';
import { Button, Card, ConfirmationDialog, LinkButton } from '@/components/ui';
import { formatDateTime, isolate, useT } from '@/i18n';
import { isApiError } from '@/types/api';

import {
  useCatalogueDepartments,
  useEntity,
  useEntityMutations,
  type EntityOf,
} from '../api/queries';
import { EntityFormDialog } from '../components/EntityFormDialog';
import { RefusalAlert } from '../components/RefusalAlert';
import { StatusBadge } from '../components/StatusBadge';
import { ENTITY } from '../model/entities';
import { isRetryable, refusalText } from '../model/errors';
import {
  draftFromClinic,
  draftFromDepartment,
  draftFromLocation,
  toChanges,
  type DraftOf,
} from '../model/form';
import type { EntityKind } from '../model/types';

/**
 * One clinic, location or department (#120).
 *
 * The id in the URL is only a reference: the server reads it inside the
 * session's hospital, so another hospital's id — or a made-up one — answers
 * 404 here exactly as a missing row does, and nothing about it is shown.
 *
 * Nothing is deleted on this API; a unit is deactivated by its status. That
 * is a separate, confirmed action rather than a field in the edit form, so
 * taking a unit out of service is never a side effect of fixing its name.
 */
export function EntityDetailPage<K extends EntityKind>({ kind }: { kind: K }) {
  const t = useT();
  const { id = '' } = useParams();
  const meta = ENTITY[kind];
  const entity = useEntity(kind, id);

  const back = (
    <LinkButton href={meta.listPath} variant="ghost" size="sm" leadingIcon={ArrowLeft}>
      {t('hospitalAdmin.detail.back', { section: t(meta.titleKey) })}
    </LinkButton>
  );

  if (entity.isPending && entity.fetchStatus !== 'idle') {
    return (
      <PageContainer width="lg">
        <PageSections>
          <ContentHeader title={t(meta.titleKey)} />
          <Skeleton className="h-40 w-full" />
        </PageSections>
      </PageContainer>
    );
  }

  // A re-read that merely failed keeps the record, and any form open over it;
  // one the server refused takes it away.
  const refused =
    isApiError(entity.error) &&
    (entity.error.kind === 'forbidden' || entity.error.kind === 'not_found');
  if (entity.data === undefined || refused) {
    const notFound = isApiError(entity.error) && entity.error.kind === 'not_found';
    return (
      <PageContainer width="lg">
        <PageSections>
          <ContentHeader title={t(meta.titleKey)} actions={back} />
          {notFound ? (
            <EmptyState
              title={t('hospitalAdmin.detail.notFoundTitle')}
              description={t('hospitalAdmin.error.notFound')}
            />
          ) : (
            <ErrorState
              title={t('hospitalAdmin.detail.error')}
              {...(entity.isError ? { description: refusalText(entity.error, t) } : {})}
              onRetry={
                !entity.isError || isRetryable(entity.error)
                  ? () => void entity.refetch()
                  : undefined
              }
            />
          )}
        </PageSections>
      </PageContainer>
    );
  }

  return <EntityDetail kind={kind} row={entity.data} back={back} />;
}

function EntityDetail<K extends EntityKind>({
  kind,
  row,
  back,
}: {
  kind: K;
  row: EntityOf[K];
  back: JSX.Element;
}) {
  const t = useT();
  const can = useCan();
  const { toast } = useToast();
  const meta = ENTITY[kind];
  const canManage = can('settings.manageSystem');
  const { update, setStatus } = useEntityMutations(kind);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const active = row.status === 'ACTIVE';
  const nextStatus = active ? 'INACTIVE' : 'ACTIVE';

  /** Fields of a save whose answer was lost: the server may have stored them. */
  const attempted = useRef(new Set<string>());

  const submitEdit = (draft: DraftOf[K], opened: DraftOf[K]) => {
    // Not against `row`: a refetch may have changed it since the form opened.
    const input = toChanges(kind, draft, opened, attempted.current);
    if (Object.keys(input).length === 0) {
      setEditing(false);
      return;
    }
    update.mutate(
      { id: row.id, input },
      {
        onSuccess: () => {
          setEditing(false);
          toast({ variant: 'success', title: t(meta.savedKey) });
        },
        onError: (error) => {
          if (!isRetryable(error)) return;
          for (const field of Object.keys(input)) attempted.current.add(field);
        },
      },
    );
  };

  const confirmStatus = () => {
    setStatus.mutate(
      { id: row.id, status: nextStatus },
      {
        onSuccess: () => {
          setConfirming(false);
          toast({
            variant: 'success',
            title: t(
              active ? 'hospitalAdmin.detail.deactivated' : 'hospitalAdmin.detail.reactivated',
              { name: isolate(row.name) },
            ),
          });
        },
      },
    );
  };

  return (
    <PageContainer width="lg">
      <PageSections>
        <ContentHeader
          title={row.name}
          actions={
            <div className="flex flex-wrap gap-2">
              {back}
              {canManage ? (
                <>
                  <Button
                    variant="secondary"
                    leadingIcon={Pencil}
                    onClick={() => {
                      update.reset();
                      attempted.current.clear();
                      setEditing(true);
                    }}
                  >
                    {t('hospitalAdmin.action.edit')}
                  </Button>
                  <Button
                    variant="secondary"
                    leadingIcon={Power}
                    onClick={() => {
                      setStatus.reset();
                      setConfirming(true);
                    }}
                  >
                    {t(
                      active
                        ? 'hospitalAdmin.action.deactivate'
                        : 'hospitalAdmin.action.reactivate',
                    )}
                  </Button>
                </>
              ) : null}
            </div>
          }
        />

        <Card>
          <FactGrid columns={2}>
            <Fact label={t('hospitalAdmin.field.name')}>{row.name}</Fact>
            <Fact label={t('hospitalAdmin.field.status')}>
              <StatusBadge status={row.status} />
            </Fact>
            {facts(kind, row, t)}
            <Fact label={t('hospitalAdmin.field.updated')}>{formatDateTime(row.updatedAt)}</Fact>
            <Fact label={t('hospitalAdmin.field.created')}>{formatDateTime(row.createdAt)}</Fact>
          </FactGrid>
        </Card>
      </PageSections>

      <EntityFormDialog
        kind={kind}
        open={editing}
        title={t(meta.editTitleKey)}
        initial={draftOf(kind, row)}
        submitting={update.isPending}
        error={update.error}
        onClose={() => setEditing(false)}
        onSubmit={submitEdit}
      />

      <ConfirmationDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={confirmStatus}
        title={t(
          active ? 'hospitalAdmin.detail.deactivateTitle' : 'hospitalAdmin.detail.reactivateTitle',
          { name: isolate(row.name) },
        )}
        description={t(
          active ? 'hospitalAdmin.detail.deactivateBody' : 'hospitalAdmin.detail.reactivateBody',
        )}
        confirmLabel={t(
          active ? 'hospitalAdmin.action.deactivate' : 'hospitalAdmin.action.reactivate',
        )}
        cancelLabel={t('hospitalAdmin.action.cancel')}
        tone={active ? 'destructive' : 'primary'}
        loading={setStatus.isPending}
      >
        {setStatus.error === null ? null : (
          <RefusalAlert titleKey="hospitalAdmin.detail.statusNotChanged" error={setStatus.error} />
        )}
      </ConfirmationDialog>
    </PageContainer>
  );
}

function draftOf<K extends EntityKind>(kind: K, row: EntityOf[K]): DraftOf[K] {
  if (kind === 'clinics') return draftFromClinic(row as EntityOf['clinics']) as DraftOf[K];
  if (kind === 'locations') return draftFromLocation(row as EntityOf['locations']) as DraftOf[K];
  return draftFromDepartment(row as EntityOf['departments']) as DraftOf[K];
}

/** The linked catalogue entry by name; "Linked" where the name cannot be read. */
function CatalogueLink({ id }: { id: string | null }) {
  const t = useT();
  const catalogue = useCatalogueDepartments(id !== null);
  if (id === null) return <>{t('hospitalAdmin.catalogue.none')}</>;
  const entry = catalogue.data?.find((candidate) => candidate.id === id);
  return <>{entry?.name ?? t('hospitalAdmin.catalogue.linked')}</>;
}

function facts<K extends EntityKind>(
  kind: K,
  row: EntityOf[K],
  t: ReturnType<typeof useT>,
): JSX.Element | null {
  const notSet = t('hospitalAdmin.notSet');
  if (kind === 'clinics') {
    const clinic = row as EntityOf['clinics'];
    return <Fact label={t('hospitalAdmin.field.reference')}>{clinic.publicId}</Fact>;
  }
  if (kind === 'departments') {
    const department = row as EntityOf['departments'];
    return (
      <>
        <Fact label={t('hospitalAdmin.field.description')}>
          {department.description === '' ? notSet : department.description}
        </Fact>
        <Fact label={t('hospitalAdmin.field.catalogueDepartment')}>
          <CatalogueLink id={department.catalogueDepartmentId} />
        </Fact>
      </>
    );
  }
  const location = row as EntityOf['locations'];
  const coordinates =
    location.latitude === null || location.longitude === null
      ? notSet
      : `${String(location.latitude)}, ${String(location.longitude)}`;
  return (
    <>
      <Fact label={t('hospitalAdmin.field.addressLine1')}>{location.addressLine1}</Fact>
      <Fact label={t('hospitalAdmin.field.addressLine2')}>{location.addressLine2 ?? notSet}</Fact>
      <Fact label={t('hospitalAdmin.field.city')}>{location.city}</Fact>
      <Fact label={t('hospitalAdmin.field.region')}>{location.region ?? notSet}</Fact>
      <Fact label={t('hospitalAdmin.field.postalCode')}>{location.postalCode ?? notSet}</Fact>
      <Fact label={t('hospitalAdmin.field.countryCode')}>{location.countryCode}</Fact>
      <Fact label={t('hospitalAdmin.field.coordinates')}>{coordinates}</Fact>
      <Fact label={t('hospitalAdmin.field.timezone')}>{location.timezone ?? notSet}</Fact>
    </>
  );
}
