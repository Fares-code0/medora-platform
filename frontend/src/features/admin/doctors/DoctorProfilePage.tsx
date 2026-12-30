import { useState } from 'react';

import { ArrowLeft, Ban, BadgeCheck, FileWarning, KeyRound, UserRoundCheck, X } from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { failureTitle, writeUnconfirmed } from '@/api/write-refusal';
import { useAuth, useToast } from '@/app/providers';
import { ErrorState, Skeleton } from '@/components/feedback';
import { PAGE_TITLE_CLASS, PageContainer, PageSections } from '@/components/layout';
import { StatusBadge } from '@/components/patterns';
import {Avatar, Button, ConfirmationDialog, Tabs} from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';

import { AsyncSection } from '../components/primitives';
import { adminRefusal, loadFailureDescription } from '../refusal';

import {
  doctorsCapabilities,
  useDoctorDetail,
  useDoctorsMutations,
} from './api/useDoctorsQueries';
import { DoctorDocumentsTab } from './DoctorDocumentsTab';
import {
  ACCOUNT_LABEL,
  ACCOUNT_KIND,
  canReactivate,
  canSuspend,
  DOCUMENT_LABEL,
  formatDate,
  formatSince,
  initialRequestKinds,
  licenceExpiry,
  VERIFICATION_LABEL,
  VERIFICATION_KIND,
} from './doctors';
import type {
  AdministrativeFields,
  CredentialDocument,
  DoctorRecord,
  RequestableDocumentKind,
} from './doctors.types';
import {
  DoctorActivityTab,
  DoctorAppointmentsTab,
  DoctorProfileTab,
  DoctorStatisticsTab,
} from './DoctorTabs';
import { DocumentKindPicker } from './DocumentKindPicker';
import { ReasonDialog } from './ReasonDialog';
import { SuspensionImpact } from './SuspensionImpact';

/**
 * Doctor profile, admin view (ADM-03 · UX §3.3) — the complete
 * administrative file on one doctor.
 *
 * The identity header is required context, so a failure there fails the
 * page rather than rendering tabs about nobody. The tab lives in the URL
 * (`?tab=documents`) so the verification queue can link straight to the
 * evidence, and so an administrator can send a colleague the exact view
 * they are looking at.
 */

type ProfileTab = 'profile' | 'documents' | 'activity' | 'appointments' | 'statistics';

const TABS: readonly { value: ProfileTab; labelKey: MessageKey }[] = [
  { value: 'profile', labelKey: 'adminx.profile.tab.profile' },
  { value: 'documents', labelKey: 'adminx.profile.tab.documents' },
  { value: 'activity', labelKey: 'adminx.profile.tab.activity' },
  { value: 'appointments', labelKey: 'adminx.profile.tab.appointments' },
  { value: 'statistics', labelKey: 'adminx.profile.tab.statistics' },
];

function isProfileTab(value: string | null): value is ProfileTab {
  return TABS.some((tab) => tab.value === value);
}

/**
 * The tabs this record can fill. Activity and Statistics read history the
 * live API does not serve (FE-10.10), so a live profile drops them rather
 * than drawing empty charts that would read as "this doctor did nothing".
 * Appointments goes too: the live book refuses platform scope, so the tab
 * could only ever show an error.
 */
function tabsFor(doctor: DoctorRecord): readonly { value: ProfileTab; labelKey: MessageKey }[] {
  return TABS.filter((tab) => {
    if (tab.value === 'activity') return doctor.activity !== null;
    if (tab.value === 'statistics') return doctor.statistics !== null;
    if (tab.value === 'appointments') return doctorsCapabilities.appointmentBook;
    return true;
  });
}

function DoctorProfilePageContent() {
  const t = useT();
  const { doctorId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();

  const detail = useDoctorDetail(doctorId);
  const mutations = useDoctorsMutations();

  const requested = searchParams.get('tab');

  const [rejectingDocument, setRejectingDocument] = useState<CredentialDocument | null>(null);
  const [requestingDocs, setRequestingDocs] = useState(false);
  const [requestKinds, setRequestKinds] = useState<readonly RequestableDocumentKind[]>([]);
  const [rejectingApplication, setRejectingApplication] = useState(false);
  const [suspending, setSuspending] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Whether that failure may have been applied all the same. */
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);

  const actor = user?.name ?? 'Administrator';
  const doctor = detail.data ?? undefined;

  const setTab = (next: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  const failureMessage = adminRefusal;

  const fail = (title: string) => (error: unknown) => {
    const message = failureMessage(error);
    setActionError(message);
    setOutcomeUnknown(writeUnconfirmed(error));
    toast({ variant: 'error', title: failureTitle(error, title), description: message });
  };

  const succeed = (title: string, description?: string) => () => {
    setActionError(null);
    setRejectingDocument(null);
    setRequestingDocs(false);
    setRejectingApplication(false);
    setSuspending(false);
    setReactivating(false);
    setResetting(false);
    toast({ variant: 'success', title, ...(description === undefined ? {} : { description }) });
  };

  if (detail.isLoading) return <ProfileSkeleton />;
  if (detail.isError) {
    const description = loadFailureDescription(detail.error);
    return (
      <ErrorState
        headingLevel="h1"
        error={detail.error}
        onRetry={() => void detail.refetch()}
        {...(description === undefined ? {} : { description })}
      />
    );
  }

  if (doctor === undefined) {
    return (
      <div className="flex flex-col items-center gap-4">
        <ErrorState
          title={t('adminx.profile.notFound.title')}
          headingLevel="h1"
          description={t('adminx.profile.notFound.body')}
          className="w-full"
        />
        <Button
          variant="secondary"
          leadingIcon={ArrowLeft}
          onClick={() => void navigate(routes.admin.doctors)}
        >
          {t('adminx.profile.back')}
        </Button>
      </div>
    );
  }

  const tabs = tabsFor(doctor);
  const tab: ProfileTab =
    isProfileTab(requested) && tabs.some((entry) => entry.value === requested)
      ? requested
      : 'profile';

  // Ticking a check is deliberately absent: it is a per-field write that
  // must not lock the other two boxes while it is in flight.
  const busy =
    mutations.approveDocument.isPending ||
    mutations.rejectDocument.isPending ||
    mutations.completeVerification.isPending;

  return (
    <PageSections>
      <IdentityHeader
        doctor={doctor}
        onBack={() => void navigate(routes.admin.doctors)}
        actions={
          <>
            {doctor.verification !== 'verified' && doctor.verification !== 'rejected' ? (
              <>
                <Button
                  variant="secondary"
                  leadingIcon={FileWarning}
                  onClick={() => {
                    setActionError(null);
                    setRequestKinds(initialRequestKinds(doctor));
                    setRequestingDocs(true);
                  }}
                >
                  {t('adminx.action.requestDocuments')}
                </Button>
                <Button
                  variant="secondary"
                  leadingIcon={X}
                  onClick={() => {
                    setActionError(null);
                    setRejectingApplication(true);
                  }}
                >
                  {t('adminx.action.rejectApplication')}
                </Button>
              </>
            ) : null}
            {doctor.verification === 'rejected' && doctorsCapabilities.returnToReview ? (
              <Button
                variant="secondary"
                leadingIcon={BadgeCheck}
                loading={mutations.returnToReview.isPending}
                onClick={() => {
                  mutations.returnToReview.mutate(
                    { doctorId: doctor.id, actor },
                    {
                      onSuccess: succeed(
                        t('adminx.profile.toast.returned'),
                        t('adminx.profile.toast.returnedBody'),
                      ),
                      onError: fail(t('adminx.profile.toast.nothingChanged')),
                    },
                  );
                }}
              >
                {t('adminx.action.returnToReview')}
              </Button>
            ) : null}
            {doctorsCapabilities.resetAccess ? (
              <Button
                variant="secondary"
                leadingIcon={KeyRound}
                onClick={() => setResetting(true)}
              >
                {t('adminx.action.resetAccess')}
              </Button>
            ) : null}
            {canReactivate(doctor) ? (
              <Button leadingIcon={UserRoundCheck} onClick={() => setReactivating(true)}>
                {t('adminx.action.reactivate')}
              </Button>
            ) : null}
            {canSuspend(doctor) ? (
              <Button
                variant="destructive"
                leadingIcon={Ban}
                onClick={() => {
                  setActionError(null);
                  setSuspending(true);
                }}
              >
                {t('adminx.action.suspend')}
              </Button>
            ) : null}
          </>
        }
      />

      <Tabs
        aria-label={t('adminx.profile.sections')}
        value={tab}
        onValueChange={setTab}
        items={tabs.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))}
      />

      <AsyncSection isLoading={false} isError={false}>
        {tab === 'profile' ? (
          <DoctorProfileTab
            doctor={doctor}
            busy={mutations.updateAdministrative.isPending}
            onSaveAdministrative={(fields: AdministrativeFields) => {
              mutations.updateAdministrative.mutate(
                { doctorId: doctor.id, actor, fields },
                {
                  onSuccess: succeed(
                    t('adminx.profile.toast.fieldsUpdated'),
                    t('adminx.profile.toast.fieldsUpdatedBody'),
                  ),
                  onError: fail(t('adminx.profile.toast.nothingChanged')),
                },
              );
            }}
          />
        ) : null}

        {tab === 'documents' ? (
          <DoctorDocumentsTab
            doctor={doctor}
            busy={busy}
            onCheck={(documentId, field, value) => {
              mutations.setCheck.mutate({ doctorId: doctor.id, documentId, field, value });
            }}
            onApprove={(documentId) => {
              mutations.approveDocument.mutate(
                { doctorId: doctor.id, documentId, actor },
                {
                  onSuccess: succeed(t('adminx.profile.toast.documentApproved')),
                  onError: fail(t('adminx.profile.toast.documentNotApproved')),
                },
              );
            }}
            onReject={(target) => {
              setActionError(null);
              setRejectingDocument(target);
            }}
            onComplete={() => {
              mutations.completeVerification.mutate(
                { doctorId: doctor.id, actor },
                {
                  onSuccess: succeed(
                    t('adminx.profile.toast.verified', { name: doctor.name }),
                    t('adminx.profile.toast.verifiedBody'),
                  ),
                  onError: fail(t('adminx.profile.toast.verifyFailed')),
                },
              );
            }}
          />
        ) : null}

        {tab === 'activity' ? <DoctorActivityTab doctor={doctor} /> : null}
        {tab === 'appointments' ? <DoctorAppointmentsTab doctor={doctor} /> : null}
        {tab === 'statistics' ? <DoctorStatisticsTab doctor={doctor} /> : null}
      </AsyncSection>

      {/* ── Decisions ──────────────────────────────────────────── */}

      <ReasonDialog
        open={rejectingDocument !== null}
        title={t('adminx.rejectDocument.title', {
          document:
            rejectingDocument === null
              ? t('adminx.rejectDocument.thisDocument')
              : (rejectingDocument.filename ?? DOCUMENT_LABEL[rejectingDocument.kind]),
        })}
        description={t('adminx.rejectDocument.body')}
        confirmLabel={t('adminx.rejectDocument.confirm')}
        confirmIcon={X}
        tone="destructive"
        placeholder={t('adminx.rejectDocument.placeholder')}
        submitting={mutations.rejectDocument.isPending}
        error={actionError}
        outcomeUnknown={outcomeUnknown}
        onClose={() => {
          setRejectingDocument(null);
          setActionError(null);
        }}
        onConfirm={(reason) => {
          const target = rejectingDocument;
          if (target === null) return;
          mutations.rejectDocument.mutate(
            { doctorId: doctor.id, documentId: target.id, actor, reason },
            {
              onSuccess: succeed(t('adminx.profile.toast.documentRejected')),
              onError: fail(t('adminx.profile.toast.nothingChanged')),
            },
          );
        }}
      />

      <ReasonDialog
        open={requestingDocs}
        title={t('adminx.requestDocuments.title', { name: doctor.name })}
        description={t('adminx.requestDocuments.body')}
        confirmLabel={t('adminx.requestDocuments.confirm')}
        confirmIcon={FileWarning}
        placeholder={t('adminx.requestDocuments.placeholder')}
        consequence={<DocumentKindPicker value={requestKinds} onChange={setRequestKinds} />}
        submitting={mutations.requestDocuments.isPending}
        error={actionError}
        outcomeUnknown={outcomeUnknown}
        onClose={() => {
          setRequestingDocs(false);
          setActionError(null);
        }}
        onConfirm={(reason) => {
          if (requestKinds.length === 0) {
            setActionError(t('adminx.requestDocuments.chooseOne'));
            return;
          }
          mutations.requestDocuments.mutate(
            { doctorId: doctor.id, actor, reason, kinds: requestKinds },
            {
              onSuccess: succeed(t('adminx.profile.toast.requestSent')),
              onError: fail(t('adminx.doctors.toast.nothingSent')),
            },
          );
        }}
      />

      <ReasonDialog
        open={rejectingApplication}
        title={t('adminx.rejectApplication.title', { name: doctor.name })}
        description={t('adminx.rejectApplication.body')}
        confirmLabel={t('adminx.action.rejectApplication')}
        confirmIcon={Ban}
        tone="destructive"
        placeholder={t('adminx.rejectApplication.placeholder')}
        submitting={mutations.rejectApplication.isPending}
        error={actionError}
        outcomeUnknown={outcomeUnknown}
        onClose={() => {
          setRejectingApplication(false);
          setActionError(null);
        }}
        onConfirm={(reason) => {
          mutations.rejectApplication.mutate(
            { doctorId: doctor.id, actor, reason },
            {
              onSuccess: succeed(t('adminx.profile.toast.applicationRejected')),
              onError: fail(t('adminx.profile.toast.nothingChanged')),
            },
          );
        }}
      />

      <ReasonDialog
        open={suspending}
        title={t('adminx.suspend.title', { name: doctor.name })}
        description={t('adminx.suspend.body')}
        confirmLabel={t('adminx.action.suspendAccount')}
        confirmIcon={Ban}
        tone="destructive"
        placeholder={t('adminx.suspend.placeholder')}
        consequence={<SuspensionImpact doctorId={doctor.id} doctorName={doctor.name} />}
        submitting={mutations.suspend.isPending}
        error={actionError}
        outcomeUnknown={outcomeUnknown}
        onClose={() => {
          setSuspending(false);
          setActionError(null);
        }}
        onConfirm={(reason) => {
          mutations.suspend.mutate(
            { doctorId: doctor.id, actor, reason },
            {
              onSuccess: succeed(
                t('adminx.doctors.toast.suspended', { name: doctor.name }),
                t('adminx.doctors.toast.suspendedBody'),
              ),
              onError: fail(t('adminx.profile.toast.nothingChanged')),
            },
          );
        }}
      />

      <ConfirmationDialog
        open={reactivating}
        onClose={() => setReactivating(false)}
        onConfirm={() => {
          mutations.reactivate.mutate(
            { doctorId: doctor.id, actor },
            {
              onSuccess: succeed(t('adminx.doctors.toast.reactivated', { name: doctor.name })),
              onError: fail(t('adminx.doctors.toast.reactivateFailed')),
            },
          );
        }}
        title={t('adminx.reactivate.title', { name: doctor.name })}
        description={t('adminx.reactivate.body')}
        confirmLabel={t('adminx.action.reactivate')}
        tone="primary"
        loading={mutations.reactivate.isPending}
      />

      <ConfirmationDialog
        open={resetting}
        onClose={() => setResetting(false)}
        onConfirm={() => {
          mutations.resetAccess.mutate(
            { doctorId: doctor.id, actor },
            {
              onSuccess: succeed(t('adminx.doctors.toast.resetSent')),
              onError: fail(t('adminx.doctors.toast.nothingSent')),
            },
          );
        }}
        title={t('adminx.reset.title', { name: doctor.name })}
        description={t('adminx.reset.body', { email: doctor.email })}
        confirmLabel={t('adminx.reset.confirm')}
        tone="primary"
        loading={mutations.resetAccess.isPending}
      />
    </PageSections>
  );
}

/**
 * Identity is required context (§3.3), so it renders as its own band above
 * the tabs rather than as one panel among them.
 */
function IdentityHeader({
  doctor,
  actions,
  onBack,
}: {
  doctor: DoctorRecord;
  actions: React.ReactNode;
  onBack: () => void;
}) {
  const t = useT();
  const licenceExpiresAt = licenceExpiry(doctor);
  const now = Date.now();

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button variant="ghost" size="sm" leadingIcon={ArrowLeft} onClick={onBack}>
          {t('adminx.profile.all')}
        </Button>
      </div>

      <div className="flex flex-col gap-4 rounded-surface border border-border bg-surface p-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex items-start gap-4">
          <Avatar name={doctor.name} size="lg" roleRing="doctor" decorative />
          <div className="min-w-0">
            <h1 className={PAGE_TITLE_CLASS}>{doctor.name}</h1>
            <p className="text-body-sm text-text-secondary">
              {doctor.title.length > 0 ? `${doctor.title} · ${doctor.specialty}` : doctor.specialty}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <StatusBadge
                status={VERIFICATION_KIND[doctor.verification]}
                label={VERIFICATION_LABEL[doctor.verification]}
              />
              <StatusBadge
                status={ACCOUNT_KIND[doctor.account]}
                label={ACCOUNT_LABEL[doctor.account]}
              />
            </div>
            <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-caption text-text-tertiary">
              <div className="flex gap-1.5">
                <dt>{t('adminx.profile.joined')}</dt>
                <dd className="text-text-secondary">{formatDate(doctor.joinedAt)}</dd>
              </div>
              <div className="flex gap-1.5">
                <dt>{t('adminx.profile.licenceExpires')}</dt>
                <dd className="text-text-secondary">
                  {licenceExpiresAt === null ? '—' : formatDate(licenceExpiresAt)}
                </dd>
              </div>
              <div className="flex gap-1.5">
                <dt>{t('adminx.profile.lastActive')}</dt>
                <dd className="text-text-secondary">{formatSince(doctor.lastActiveAt, now)}</dd>
              </div>
            </dl>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>

      {doctor.account === 'suspended' && doctor.suspensionReason !== null ? (
        <p className="rounded-surface bg-error-subtle px-4 py-2.5 text-body-sm text-error">
          {t('adminx.profile.suspendedReason', { reason: doctor.suspensionReason })}
        </p>
      ) : null}
    </div>
  );
}

function ProfileSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-8 w-32 rounded-surface" />
      <Skeleton className="h-32 w-full rounded-surface" />
      <Skeleton className="h-10 w-full rounded-surface" />
      <Skeleton className="h-64 w-full rounded-surface" />
    </div>
  );
}

/**
 * The page frame the admin area's SectionShell gives every other screen.
 * This page draws its own identity header instead of a SECTION_META one, so
 * it never picked up the container and rendered flush to the viewport edges
 * with no max width. Wrapping the whole component rather than each `return`
 * frames the loading, error and not-found branches too.
 */
export function DoctorProfilePage() {
  return (
    <PageContainer width="2xl">
      <DoctorProfilePageContent />
    </PageContainer>
  );
}
