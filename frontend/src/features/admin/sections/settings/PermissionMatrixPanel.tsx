import { useEffect, useMemo, useRef, useState } from 'react';

import { Lock, RotateCcw, ShieldAlert, Undo2 } from 'lucide-react';
import { Link } from 'react-router-dom';

import { writeOutcomeUnknown } from '@/api/write-refusal';
import { useAuth, useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Badge, Button, ConfirmationDialog, Modal, Switch, Tooltip } from '@/components/ui';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { formatDateWith, useT, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';
import { cn } from '@/utils/cn';

import {
  accessCapabilities,
  useMatrixPreview,
  usePermissionMatrix,
  useResetPermissionsMutation,
  useRoleCounts,
  useSavePermissionsMutation,
} from '../../access/useAccessQueries';
import { SETTINGS_PANELS } from '../../admin-settings.types';
import { AsyncSection, Overline, Panel } from '../../components/primitives';
import {
  diffMatrix,
  isPermissionConflict,
  lockOf,
  orphanedCapabilities,
  PERMISSION_CAPABILITIES,
  PERMISSION_GROUP_LABEL_KEY,
  PERMISSION_GROUPS,
  PLATFORM_ROLES,
  PLATFORM_ROLE_LABEL_KEY,
  previewAffectedByCounts,
  setCapability,
  type CapabilityMeta,
  type MatrixPreview,
  type PermissionChange,
  type PermissionMatrix,
  type PermissionMatrixState,
  type PlatformRole,
} from '../../permissions';
import { adminRefusal } from '../../refusal';

import { RolesSection } from './RolesSection';

/**
 * ADM-09 — the permission-matrix editor (UX §3.9).
 *
 * The grid is the whole point, so it is a real `<table>`: role columns are
 * `<th scope="col">`, capability rows are `<th scope="row">`, and each group
 * heading is a `scope="colgroup"` row, which is what lets a screen reader
 * announce "Prescribe, Doctor" on a cell instead of "switch, checked".
 *
 * Nothing here writes through to storage directly. The draft is local, and
 * the diff against the persisted matrix drives the editing affordances
 * (changed cells, the save bar). The review dialog shows the access service's
 * dry run instead — on the live API, `POST /roles/matrix/preview`, which
 * compares the draft with the matrix as stored now and counts the accounts it
 * reaches — and Apply waits for it. Only the confirmed save writes, and it is
 * refused if another administrator saved first.
 */

const ROLE_COLUMNS = PLATFORM_ROLES;

function panelMeta() {
  const found = SETTINGS_PANELS.find((panel) => panel.id === 'roles');
  if (!found) throw new Error('Unknown settings panel: roles');
  return found;
}

function formatStamp(iso: string): string {
  return formatDateWith(new Date(iso), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The seeded matrix's author, which no person is; a real editor's name is data. */
const BASELINE_AUTHOR = 'Platform baseline';

function editorName(t: TranslateFn, updatedBy: string): string {
  return updatedBy === BASELINE_AUTHOR ? t('adminx.matrix.baseline') : updatedBy;
}

function capabilityList(t: TranslateFn, capabilities: readonly CapabilityMeta[]): string {
  return capabilities.map((capability) => t(capability.labelKey)).join(t('adminx.list.separator'));
}

/**
 * The panel frame and its two reads: the matrix with its revision, and the
 * active accounts per role that a change would reach. Both come through the
 * access service — the live API's `/roles/matrix` and `/roles` in a live
 * build, the demo settings store otherwise (FE-10.10).
 */
export function PermissionMatrixPanel() {
  const t = useT();
  const { icon } = panelMeta();
  const matrix = usePermissionMatrix();
  const counts = useRoleCounts();

  if (matrix.data !== undefined && counts.data !== undefined) {
    return (
      <PermissionMatrixEditor
        persisted={matrix.data}
        activeByRole={counts.data}
        onConflictResolved={() => void matrix.refetch()}
      />
    );
  }

  return (
    <Panel title={t('adminx.matrix.title')} description={t('adminx.matrix.body')} icon={icon}>
      <AsyncSection
        isLoading={matrix.isLoading || counts.isLoading}
        isError={matrix.isError || counts.isError}
        error={matrix.error ?? counts.error}
        onRetry={() => {
          void matrix.refetch();
          void counts.refetch();
        }}
      >
        {null}
      </AsyncSection>
    </Panel>
  );
}

function PermissionMatrixEditor({
  persisted,
  activeByRole,
  onConflictResolved,
}: {
  persisted: PermissionMatrixState;
  activeByRole: Readonly<Record<PlatformRole, number>>;
  /** Re-reads the stored matrix once the editor has rebased on theirs. */
  onConflictResolved: () => void;
}) {
  const t = useT();
  const { icon } = panelMeta();
  const { user } = useAuth();
  const { toast } = useToast();
  const save = useSavePermissionsMutation();
  const reset = useResetPermissionsMutation();

  const [draft, setDraft] = useState<PermissionMatrix>(persisted.matrix);
  const [review, setReview] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [conflict, setConflict] = useState<PermissionMatrixState | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Resync when the persisted matrix moves under us (our own save, a reset,
  // or a conflict resolved by taking theirs). Keyed on revision so an
  // in-progress edit is never clobbered by an unrelated document refetch.
  const lastRevision = useRef(persisted.revision);
  useEffect(() => {
    if (lastRevision.current !== persisted.revision) {
      lastRevision.current = persisted.revision;
      setDraft(persisted.matrix);
      setSaveError(null);
    }
  }, [persisted.revision, persisted.matrix]);

  const changes = useMemo(() => diffMatrix(persisted.matrix, draft), [persisted.matrix, draft]);
  const orphans = useMemo(() => orphanedCapabilities(draft), [draft]);
  const affected = useMemo(
    () => previewAffectedByCounts(changes, activeByRole),
    [changes, activeByRole],
  );
  const dirty = changes.length > 0;
  const preview = useMatrixPreview(draft, review);

  const blocker = useUnsavedChangesGuard(dirty);

  const changedCells = useMemo(() => {
    const keys = new Set<string>();
    for (const change of changes) keys.add(`${change.role}:${change.capability.id}`);
    return keys;
  }, [changes]);

  const toggle = (role: PlatformRole, capability: CapabilityMeta, granted: boolean) => {
    setDraft((current) => setCapability(current, role, capability.id, granted));
  };

  const discard = () => {
    setDraft(persisted.matrix);
    setSaveError(null);
    setConfirmDiscard(false);
  };

  const commit = () => {
    setSaveError(null);
    save
      .mutateAsync({
        matrix: draft,
        baseRevision: persisted.revision,
        actor: user?.name ?? 'Administrator',
      })
      .then(
        () => {
          setReview(false);
          // The dry run the administrator confirmed; Apply is not offered without it.
          const applied = preview.data?.changes.length ?? changes.length;
          const reached = preview.data?.users ?? affected.users;
          toast({
            variant: 'success',
            title: t('adminx.matrix.updated'),
            description: t('adminx.matrix.updatedBody', {
              changes: t('adminx.count.changes', { count: applied }),
              accounts: t('adminx.count.accounts', { count: reached }),
            }),
          });
        },
        (error: unknown) => {
          setReview(false);
          if (isPermissionConflict(error)) {
            setConflict(error.current);
            return;
          }
          // A lock or an orphan is a 409 that names the cells; anything else
          // is worded by kind. A refusal wrote nothing; a lost answer may have.
          setSaveError(
            writeOutcomeUnknown(error)
              ? adminRefusal(error)
              : t('adminx.matrix.refusedUnchanged', { reason: adminRefusal(error) }),
          );
          toast({ variant: 'error', title: t('adminx.matrix.couldNotSave') });
        },
      );
  };

  const resetDefaults = () => {
    setConfirmReset(false);
    reset.mutateAsync(user?.name ?? 'Administrator').then(
      () => toast({ variant: 'success', title: t('adminx.matrix.resetDone') }),
      () => toast({ variant: 'error', title: t('adminx.matrix.resetFailed') }),
    );
  };

  /** Take the other administrator's matrix, dropping this draft. */
  const acceptTheirs = () => {
    if (!conflict) return;
    lastRevision.current = conflict.revision;
    setDraft(conflict.matrix);
    setConflict(null);
    // The stored matrix is theirs now; reading it makes the draft clean
    // rather than "their changes, unsaved". `lastRevision` already matches,
    // so the resync effect leaves the draft alone.
    onConflictResolved();
  };

  /** Re-apply this draft on top of their revision. */
  const keepMine = () => {
    if (!conflict) return;
    const mine = draft;
    lastRevision.current = conflict.revision;
    save
      .mutateAsync({
        matrix: mine,
        baseRevision: conflict.revision,
        actor: user?.name ?? 'Administrator',
      })
      .then(
        () => {
          setConflict(null);
          toast({ variant: 'success', title: t('adminx.matrix.appliedOver') });
        },
        () => toast({ variant: 'error', title: t('adminx.matrix.applyFailed') }),
      );
  };

  const blocked = blocker.state === 'blocked';

  return (
    <Panel
      title={t('adminx.matrix.title')}
      description={t('adminx.matrix.body')}
      icon={icon}
      action={
        // No reset route on the live API (FE-10.10): offered only where it
        // would do something.
        accessCapabilities.resetMatrix ? (
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={RotateCcw}
            loading={reset.isPending}
            onClick={() => setConfirmReset(true)}
          >
            {t('adminx.form.resetDefaults')}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-caption text-text-tertiary">
            {t('adminx.matrix.revision', {
              revision: persisted.revision,
              date: formatStamp(persisted.updatedAt),
              name: editorName(t, persisted.updatedBy),
            })}
          </p>
          <Legend />
        </div>

        <RoleMembers activeByRole={activeByRole} />

        {/* Announced rather than only shown — the save bar is visual. */}
        <p aria-live="polite" className="sr-only">
          {dirty
            ? t('adminx.matrix.unsavedLive', { count: changes.length })
            : t('adminx.matrix.noUnsaved')}
        </p>

        {saveError ? (
          <Alert variant="error" title={t('adminx.matrix.saveFailed')}>
            {saveError}
          </Alert>
        ) : null}

        {orphans.length > 0 ? (
          <Alert variant="warning" title={t('adminx.matrix.orphanTitle')}>
            {t('adminx.matrix.orphanBody', { list: capabilityList(t, orphans) })}
          </Alert>
        ) : null}

        <MatrixTable
          draft={draft}
          changedCells={changedCells}
          activeByRole={activeByRole}
          onToggle={toggle}
        />
        <MatrixCards draft={draft} changedCells={changedCells} onToggle={toggle} />

        <RolesSection />

        {dirty ? (
          <div className="sticky bottom-0 z-sticky -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-surface border border-border bg-surface-overlay px-4 py-3 shadow-modal">
            <p className="flex items-center gap-2 text-body-sm font-medium text-text-secondary">
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-pill bg-warning" />
              {t('adminx.matrix.unsaved', { count: changes.length })} ·{' '}
              {t('adminx.matrix.accountsAffected', { count: affected.users })}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={Undo2}
                onClick={() => setConfirmDiscard(true)}
              >
                {t('adminx.matrix.discard')}
              </Button>
              <Button size="sm" disabled={orphans.length > 0} onClick={() => setReview(true)}>
                {t('adminx.matrix.review')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <ReviewDialog
        open={review}
        preview={preview.data}
        edited={changedCells}
        checking={preview.isFetching}
        checkError={preview.isError ? preview.error : null}
        onRetryCheck={() => void preview.refetch()}
        saving={save.isPending}
        onClose={() => setReview(false)}
        onConfirm={commit}
      />

      <ConflictDialog
        conflict={conflict}
        base={persisted.matrix}
        draft={draft}
        saving={save.isPending}
        onAcceptTheirs={acceptTheirs}
        onKeepMine={keepMine}
      />

      <ConfirmationDialog
        open={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={discard}
        title={t('adminx.matrix.discardTitle', { count: changes.length })}
        description={t('adminx.matrix.discardBody')}
        confirmLabel={t('adminx.matrix.discardConfirm')}
      />

      <ConfirmationDialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={resetDefaults}
        title={t('adminx.matrix.resetTitle')}
        description={t('adminx.matrix.resetBody')}
        confirmLabel={t('adminx.matrix.resetConfirm')}
      />

      <ConfirmationDialog
        open={blocked}
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
        title={t('adminx.matrix.leaveTitle')}
        description={t('adminx.matrix.leaveBody', { count: changes.length })}
        confirmLabel={t('adminx.matrix.leaveConfirm')}
        cancelLabel={t('adminx.matrix.stay')}
      />
    </Panel>
  );
}

/* ── Legend ───────────────────────────────────────────────────── */

function Legend() {
  const t = useT();
  return (
    <ul className="flex flex-wrap items-center gap-4 text-caption text-text-tertiary">
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-2.5 w-2.5 rounded-control bg-warning-subtle ring-1 ring-warning"
        />
        {t('adminx.matrix.legend.changed')}
      </li>
      <li className="flex items-center gap-1.5">
        <Lock aria-hidden="true" className="h-3 w-3" strokeWidth={2} />
        {t('adminx.matrix.legend.fixed')}
      </li>
      <li className="flex items-center gap-1.5">
        <ShieldAlert aria-hidden="true" className="h-3 w-3 text-error" strokeWidth={2} />
        {t('adminx.matrix.legend.phi')}
      </li>
    </ul>
  );
}

/* ── One editable cell ────────────────────────────────────────── */

interface CellProps {
  capability: CapabilityMeta;
  role: PlatformRole;
  checked: boolean;
  changed: boolean;
  onToggle: (role: PlatformRole, capability: CapabilityMeta, granted: boolean) => void;
}

function MatrixSwitch({ capability, role, checked, changed, onToggle }: CellProps) {
  const t = useT();
  const lock = lockOf(capability.id, role);
  const names = { capability: t(capability.labelKey), role: t(PLATFORM_ROLE_LABEL_KEY[role]) };

  if (lock) {
    return (
      <Tooltip content={t(lock.reasonKey)}>
        <span className="inline-flex items-center gap-1.5">
          <Switch
            checked={lock.value}
            disabled
            onCheckedChange={() => undefined}
            aria-label={t(lock.value ? 'adminx.matrix.cellLockedOn' : 'adminx.matrix.cellLockedOff', {
              ...names,
              reason: t(lock.reasonKey),
            })}
          />
          <Lock aria-hidden="true" className="h-3 w-3 text-text-tertiary" strokeWidth={2} />
        </span>
      </Tooltip>
    );
  }

  return (
    <span
      className={cn(
        'inline-flex rounded-pill p-0.5',
        changed && 'bg-warning-subtle ring-1 ring-warning',
      )}
    >
      <Switch
        checked={checked}
        onCheckedChange={(next) => onToggle(role, capability, next)}
        aria-label={t(
          !changed
            ? 'adminx.matrix.cell'
            : checked
              ? 'adminx.matrix.cellAllowed'
              : 'adminx.matrix.cellNotAllowed',
          names,
        )}
      />
    </span>
  );
}

/* ── Members by role ──────────────────────────────────────────── */

/**
 * UX §3.9's per-role member list. The Users panel already lists, searches and
 * edits accounts and filters by role, so each role links there with the
 * filter applied rather than this panel growing a second, read-only copy.
 * One link per role at every width; the column headers keep their plain count.
 */
function RoleMembers({ activeByRole }: { activeByRole: Readonly<Record<PlatformRole, number>> }) {
  const t = useT();
  return (
    <nav aria-label={t('adminx.matrix.accountsByRole')} className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <Overline>{t('adminx.matrix.accountsByRole')}</Overline>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {ROLE_COLUMNS.map((role) => (
          <li key={role}>
            <Link
              to={`${routes.admin.settings('users')}?role=${role}`}
              className="touch-target inline-flex min-h-6 items-center rounded-control text-body-sm font-medium text-primary [--touch-y:10px] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {t(PLATFORM_ROLE_LABEL_KEY[role])} ·{' '}
              {t('adminx.count.active', { count: activeByRole[role] })}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/* ── Desktop: the grid ────────────────────────────────────────── */

interface GridProps {
  draft: PermissionMatrix;
  changedCells: ReadonlySet<string>;
  onToggle: CellProps['onToggle'];
}

function MatrixTable({
  draft,
  changedCells,
  activeByRole,
  onToggle,
}: GridProps & { activeByRole: Readonly<Record<PlatformRole, number>> }) {
  const t = useT();
  return (
    // Wide by nature: the table scrolls inside its own box rather than
    // pushing the page sideways.
    <div className="hidden overflow-x-auto rounded-surface border border-border md:block">
      <table className="w-full min-w-[720px] border-collapse text-start">
        <caption className="sr-only">
          {t('adminx.matrix.caption')}
        </caption>
        <thead>
          <tr className="border-b border-border bg-surface-sunken">
            <th
              scope="col"
              className="w-[38%] px-4 py-3 text-caption font-semibold text-text-secondary"
            >
              {t('adminx.matrix.capability')}
            </th>
            {ROLE_COLUMNS.map((role) => (
              <th key={role} scope="col" className="px-3 py-3 text-center">
                <span className="block text-caption font-semibold text-text-primary">
                  {t(PLATFORM_ROLE_LABEL_KEY[role])}
                </span>
                <span className="block text-caption font-normal text-text-tertiary">
                  {t('adminx.count.active', { count: activeByRole[role] })}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        {PERMISSION_GROUPS.map((group) => {
          const rows = PERMISSION_CAPABILITIES.filter((capability) => capability.group === group);
          if (rows.length === 0) return null;
          return (
            <tbody key={group} className="divide-y divide-border">
              <tr className="bg-surface-sunken/60">
                <th
                  scope="colgroup"
                  colSpan={ROLE_COLUMNS.length + 1}
                  className="px-4 py-2 text-start"
                >
                  <Overline>{t(PERMISSION_GROUP_LABEL_KEY[group])}</Overline>
                </th>
              </tr>
              {rows.map((capability) => (
                <tr key={capability.id} className="align-top">
                  <th scope="row" className="px-4 py-3 font-normal">
                    <span className="flex items-center gap-2 text-body-sm font-medium text-text-primary">
                      {t(capability.labelKey)}
                      {capability.phi === true ? (
                        <Badge variant="error" icon={ShieldAlert}>
                          {t('adminx.matrix.phi')}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block text-caption font-normal text-text-secondary">
                      {t(capability.descriptionKey)}
                    </span>
                  </th>
                  {ROLE_COLUMNS.map((role) => (
                    <td key={role} className="px-3 py-3 text-center">
                      <MatrixSwitch
                        capability={capability}
                        role={role}
                        checked={draft[role].includes(capability.id)}
                        changed={changedCells.has(`${role}:${capability.id}`)}
                        onToggle={onToggle}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

/* ── Mobile: one card per capability ──────────────────────────── */

function MatrixCards({ draft, changedCells, onToggle }: GridProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-5 md:hidden">
      {PERMISSION_GROUPS.map((group) => {
        const rows = PERMISSION_CAPABILITIES.filter((capability) => capability.group === group);
        if (rows.length === 0) return null;
        return (
          <section
            key={group}
            aria-label={t(PERMISSION_GROUP_LABEL_KEY[group])}
            className="flex flex-col gap-3"
          >
            <Overline>{t(PERMISSION_GROUP_LABEL_KEY[group])}</Overline>
            {rows.map((capability) => (
              <div
                key={capability.id}
                className="rounded-surface border border-border bg-surface-sunken/40 p-3"
              >
                <p className="flex items-center gap-2 text-body-sm font-medium text-text-primary">
                  {t(capability.labelKey)}
                  {capability.phi === true ? (
                    <Badge variant="error" icon={ShieldAlert}>
                      {t('adminx.matrix.phi')}
                    </Badge>
                  ) : null}
                </p>
                <p className="mt-0.5 text-caption text-text-secondary">{t(capability.descriptionKey)}</p>
                <ul className="mt-3 flex flex-col divide-y divide-border">
                  {ROLE_COLUMNS.map((role) => (
                    <li key={role} className="flex items-center justify-between gap-3 py-2">
                      <span className="text-body-sm text-text-secondary">
                        {t(PLATFORM_ROLE_LABEL_KEY[role])}
                      </span>
                      <MatrixSwitch
                        capability={capability}
                        role={role}
                        checked={draft[role].includes(capability.id)}
                        changed={changedCells.has(`${role}:${capability.id}`)}
                        onToggle={onToggle}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

/* ── Review & save ────────────────────────────────────────────── */

function ChangeLine({ change }: { change: PermissionChange }) {
  const t = useT();
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5 text-body-sm">
      <Badge variant={change.next ? 'success' : 'neutral'}>
        {t(change.next ? 'adminx.matrix.grant' : 'adminx.matrix.revoke')}
      </Badge>
      <span className="text-text-primary">{t(change.capability.labelKey)}</span>
      <span className="text-text-tertiary">· {t(PLATFORM_ROLE_LABEL_KEY[change.role])}</span>
    </li>
  );
}

/**
 * The confirmation screen, over the dry run rather than the editor's own
 * diff: the server's answer accounts for its locks, for an orphan its save
 * would refuse, and for the accounts each role holds now. Apply is offered
 * only once that answer is in and says the save can succeed.
 */
function ReviewDialog({
  open,
  preview,
  edited,
  checking,
  checkError,
  onRetryCheck,
  saving,
  onClose,
  onConfirm,
}: {
  open: boolean;
  preview: MatrixPreview | undefined;
  /** `role:capability` keys of the cells this editor changed. */
  edited: ReadonlySet<string>;
  checking: boolean;
  checkError: unknown;
  onRetryCheck: () => void;
  saving: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  // A refetch after an error keeps the old error until it settles; show the check instead.
  const failed = checkError !== null && !checking;
  const ready = preview !== undefined && !checking && !failed;
  const applicable = ready && preview.changes.length > 0 && preview.orphaned.length === 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="alertdialog"
      dismissible={false}
      title={t('adminx.matrix.reviewTitle')}
      description={t('adminx.matrix.reviewBody')}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('adminx.matrix.backToEditing')}
          </Button>
          <Button onClick={onConfirm} loading={saving} disabled={!applicable}>
            {ready
              ? t('adminx.matrix.applyCount', { count: preview.changes.length })
              : t('adminx.matrix.apply')}
          </Button>
        </>
      }
    >
      {failed ? (
        <Alert variant="error" title={t('adminx.matrix.checkFailed')}>
          <span className="flex flex-col items-start gap-2">
            <span>{t('adminx.matrix.refusedUnsaved', { reason: adminRefusal(checkError) })}</span>
            <Button variant="secondary" size="sm" onClick={onRetryCheck}>
              {t('adminx.matrix.checkAgain')}
            </Button>
          </span>
        </Alert>
      ) : !ready ? (
        <p role="status" className="text-body-sm text-text-secondary">
          {t('adminx.matrix.checking')}
        </p>
      ) : (
        <ReviewSummary preview={preview} edited={edited} />
      )}
    </Modal>
  );
}

function ReviewSummary({
  preview,
  edited,
}: {
  preview: MatrixPreview;
  edited: ReadonlySet<string>;
}) {
  const t = useT();
  // The dry run compares with the matrix as stored now. A change to a cell
  // this editor never touched means someone saved since it was opened —
  // applying would undo their cell, so say so before Apply rather than after.
  const untouched = preview.changes.filter(
    (change) => !edited.has(`${change.role}:${change.capability.id}`),
  ).length;

  if (preview.changes.length === 0) {
    return (
      <p className="text-body-sm text-text-secondary">
        {t('adminx.matrix.nothingToSave')}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {untouched > 0 ? (
        <Alert variant="warning" title={t('adminx.matrix.movedTitle')}>
          {t('adminx.matrix.movedBody', { count: untouched })}
        </Alert>
      ) : null}
      {preview.orphaned.length > 0 ? (
        <Alert variant="error" title={t('adminx.matrix.orphanTitle')}>
          {t('adminx.matrix.orphanRefused', { list: capabilityList(t, preview.orphaned) })}
        </Alert>
      ) : null}

      <div className="rounded-surface border border-border bg-surface-sunken p-3">
        <Overline>{t('adminx.matrix.affected')}</Overline>
        <p className="mt-1 text-body-sm text-text-primary">
          {t('adminx.matrix.affectedSummary', {
            accounts: t('adminx.matrix.activeAccounts', { count: preview.users }),
            roles: t('adminx.matrix.rolesCount', { count: preview.roles.length }),
          })}
        </p>
        <ul className="mt-2 flex flex-col gap-1">
          {preview.roles.map((entry) => (
            <li key={entry.role} className="text-caption text-text-tertiary">
              {[
                t('adminx.matrix.affectedRole', {
                  role: t(PLATFORM_ROLE_LABEL_KEY[entry.role]),
                  accounts: t('adminx.count.accounts', { count: entry.users }),
                }),
                ...(entry.grants > 0 ? [t('adminx.matrix.granted', { count: entry.grants })] : []),
                ...(entry.revokes > 0
                  ? [t('adminx.matrix.revoked', { count: entry.revokes })]
                  : []),
              ].join(t('adminx.list.separator'))}
            </li>
          ))}
        </ul>
      </div>

      {preview.phiGrants.length > 0 ? (
        <Alert variant="warning" title={t('adminx.matrix.phiTitle')}>
          {t('adminx.matrix.phiBody', {
            list: preview.phiGrants
              .map((change) =>
                t('adminx.matrix.grantPair', {
                  capability: t(change.capability.labelKey),
                  role: t(PLATFORM_ROLE_LABEL_KEY[change.role]),
                }),
              )
              .join(t('adminx.list.clauseSeparator')),
          })}
        </Alert>
      ) : null}

      <div>
        <Overline>{t('adminx.matrix.changes')}</Overline>
        <ul className="mt-1 divide-y divide-border">
          {preview.changes.map((change) => (
            <ChangeLine key={`${change.role}:${change.capability.id}`} change={change} />
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ── Concurrent-edit merge (UX §3.9) ──────────────────────────── */

function ConflictDialog({
  conflict,
  base,
  draft,
  saving,
  onAcceptTheirs,
  onKeepMine,
}: {
  conflict: PermissionMatrixState | null;
  base: PermissionMatrix;
  draft: PermissionMatrix;
  saving: boolean;
  onAcceptTheirs: () => void;
  onKeepMine: () => void;
}) {
  const t = useT();
  const theirs = useMemo(
    () => (conflict ? diffMatrix(base, conflict.matrix) : []),
    [conflict, base],
  );
  const mine = useMemo(() => diffMatrix(base, draft), [base, draft]);

  return (
    <Modal
      open={conflict !== null}
      onClose={onAcceptTheirs}
      role="alertdialog"
      dismissible={false}
      title={t('adminx.matrix.conflictTitle')}
      description={
        conflict
          ? t('adminx.matrix.conflictBody', {
              name: editorName(t, conflict.updatedBy),
              revision: conflict.revision,
            })
          : undefined
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onAcceptTheirs} disabled={saving}>
            {t('adminx.matrix.takeTheirs')}
          </Button>
          <Button onClick={onKeepMine} loading={saving}>
            {t('adminx.matrix.applyMine')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Overline>{t('adminx.matrix.theirChanges')}</Overline>
          <ul className="mt-1 divide-y divide-border">
            {theirs.length > 0 ? (
              theirs.map((change) => (
                <ChangeLine key={`t-${change.role}:${change.capability.id}`} change={change} />
              ))
            ) : (
              <li className="py-1.5 text-body-sm text-text-tertiary">{t('adminx.matrix.noDifferences')}</li>
            )}
          </ul>
        </div>
        <div>
          <Overline>{t('adminx.matrix.yourChanges')}</Overline>
          <ul className="mt-1 divide-y divide-border">
            {mine.map((change) => (
              <ChangeLine key={`m-${change.role}:${change.capability.id}`} change={change} />
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}
