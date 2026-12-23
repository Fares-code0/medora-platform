import { useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';

import { useToast } from '@/app/providers';
import {
  Avatar,
  Badge,
  Button,
  ConfirmationDialog,
  Drawer,
  SearchInput,
  Select,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useT } from '@/i18n';
import { cn } from '@/utils/cn';

import { SHIFT_EMPHASIS, SHIFT_VARIANT } from '../administration.meta';
import { AsyncSection, Overline, Panel } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { PlatformHospitalFilter } from '../hospitals/PlatformHospitalFilter';
import { adminRefusal } from '../refusal';
import type { OwnedSectionProps } from '../rooms/rooms';

import {
  SHIFT_DAY_KEYS,
  SHIFT_KIND_KEY,
  SHIFT_KINDS,
  httpShiftsService as service,
  shiftKeys,
  type LiveShift,
  type LiveShiftKind,
  type NewShift,
  type ShiftStaffDirectory,
} from './shifts';

/**
 * Shifts, live: `GET/POST/DELETE /administration/shifts`.
 *
 * The server has no PATCH for an assignment, so the planner's day cells are
 * read-only (the demo screen toggles them). Nor can one be replaced: a
 * removal is soft on the server and the row keeps its (person, hospital,
 * kind) key, so assigning the same kind to the same person again answers 409.
 * The screen says so before a shift is assigned and before one is removed.
 *
 * Shifts are hospital-owned (#261, D-02), so the board has two scopes:
 * - `hospital` (the Hospital Admin workspace): the hospital's own rota, with
 *   assign and remove. The server assigns the hospital; nothing here sends one.
 * - `platform` (`/admin`): read-only. A Platform Admin may read every
 *   hospital's rota but every write answers 403, so no write control is
 *   offered; the hospital filter (`?hospitalId=`) narrows the list.
 *
 * Names come from `staff`, which the mounting workspace supplies (the
 * platform roster, or the hospital's staff affiliations). An assignment whose
 * person is not in it reads "Unknown team member". In the hospital scope the
 * picker offers only people the server accepts (an active affiliation); if
 * the directory cannot be read, no shift can be assigned, and the existing
 * ones can still be removed.
 */

const NO_DAYS: readonly boolean[] = [false, false, false, false, false, false, false];

interface FormState {
  staffId: string;
  kind: LiveShiftKind;
  days: readonly boolean[];
}

type FieldErrors = Partial<Record<'staffId' | 'days', string>>;

export function LiveShiftsSection(
  props: OwnedSectionProps & { readonly staff: ShiftStaffDirectory },
) {
  const { staff } = props;
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = props.scope === 'hospital';
  const [hospitalId, setHospitalId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: shiftKeys.filtered(
      props.scope === 'hospital' ? props.ownHospitalId : hospitalId,
    ),
    queryFn: () => service.list(hospitalId === null ? {} : { hospitalId }),
  });
  /** Who a new shift may name: only people the server will accept. */
  const assignable = useMemo(
    () => (staff.members ?? []).filter((member) => member.assignable),
    [staff.members],
  );
  const canAssign = canWrite && staff.members !== undefined && assignable.length > 0;

  const create = useMutation({
    mutationFn: (draft: NewShift) => service.create(draft),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: shiftKeys.list }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: shiftKeys.list }),
  });

  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<FormState>({ staffId: '', kind: 'morning', days: NO_DAYS });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pendingDelete, setPendingDelete] = useState<LiveShift | null>(null);
  const drawer = useDisclosure(false);

  const staffName = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of staff.members ?? []) map.set(member.id, member.name);
    return (id: string) => map.get(id) ?? t('admin.shifts.staff.unknown');
  }, [staff.members, t]);

  const openCreate = () => {
    setForm({ staffId: assignable[0]?.id ?? '', kind: 'morning', days: NO_DAYS });
    setErrors({});
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.shifts.toast.saveFailed' | 'admin.shifts.toast.removeFailed') =>
    (error: unknown) => {
      toast({ variant: 'error', title: t(titleKey), description: adminRefusal(error) });
      // A failure does not prove nothing was stored: show the server's list.
      void query.refetch();
    };

  const submit = () => {
    const found: FieldErrors = {};
    if (form.staffId === '') found.staffId = t('admin.shifts.error.staffRequired');
    if (!form.days.some(Boolean)) found.days = t('admin.shifts.error.daysRequired');
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was chosen.
    create.mutate(
      { staffId: form.staffId, kind: form.kind, days: form.days },
      {
        onSuccess: () => {
          toast({
            variant: 'success',
            title: t('admin.shifts.toast.assigned', { name: staffName(form.staffId) }),
          });
          drawer.close();
        },
        onError: failed('admin.shifts.toast.saveFailed'),
      },
    );
  };

  const confirmDelete = () => {
    const shift = pendingDelete;
    if (shift === null) return;
    remove.mutate(shift.id, {
      onSuccess: () => {
        setPendingDelete(null);
        toast({ variant: 'success', title: t('admin.shifts.toast.removed') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.shifts.toast.removeFailed')(error);
      },
    });
  };

  const q = search.trim().toLowerCase();
  const visible = (query.data ?? []).filter((shift) => {
    if (kind !== 'all' && shift.kind !== kind) return false;
    return q === '' || staffName(shift.staffId).toLowerCase().includes(q);
  });

  return (
    <SectionShell
      slug="shifts"
      actions={
        canAssign ? (
          <Button leadingIcon={Plus} onClick={openCreate}>
            {t('admin.shifts.new')}
          </Button>
        ) : undefined
      }
      toolbar={
        <>
          {canWrite ? null : <PlatformHospitalFilter value={hospitalId} onChange={setHospitalId} />}
          <ToolbarGrow>
            <SearchInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
              placeholder={t('admin.shifts.search.placeholder')}
              aria-label={t('admin.shifts.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.shifts.filter.all') },
              ...SHIFT_KINDS.map((value) => ({ value, label: t(SHIFT_KIND_KEY[value]) })),
            ]}
            value={kind}
            onChange={setKind}
            aria-label={t('admin.shifts.filter.label')}
            containerClassName="sm:w-52"
          />
        </>
      }
    >
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        <div className="flex flex-col gap-4">
          {canWrite ? null : (
            <p className="text-caption text-text-secondary">{t('admin.shifts.platformReadOnly')}</p>
          )}
          {canWrite && staff.problem === 'forbidden' ? (
            <p className="text-caption text-text-secondary">{t('admin.shifts.staffUnavailable')}</p>
          ) : null}
          {staff.problem === 'failed' || (!canWrite && staff.problem !== null) ? (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <p className="text-caption text-text-secondary">
                {t(canWrite ? 'admin.shifts.staffFailed' : 'admin.shifts.namesFailed')}
              </p>
              <Button variant="ghost" size="sm" onClick={staff.retry}>
                {t('admin.shifts.staffRetry')}
              </Button>
            </div>
          ) : null}
          {canWrite && staff.members !== undefined && assignable.length === 0 ? (
            <p className="text-caption text-text-secondary">{t('admin.shifts.noAssignableStaff')}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Overline>{t('admin.shifts.legend')}</Overline>
            {SHIFT_KINDS.map((value) => (
              <Badge
                key={value}
                variant={SHIFT_VARIANT[value]}
                emphasis={SHIFT_EMPHASIS[value]}
                dot
              >
                {t(SHIFT_KIND_KEY[value])}
              </Badge>
            ))}
          </div>

          {visible.length === 0 ? (
            <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
              {t(
                (query.data ?? []).length === 0
                  ? 'admin.shifts.empty.none'
                  : 'admin.shifts.empty.filtered',
              )}
            </p>
          ) : (
            <Panel
              title={t('admin.shifts.planner.title')}
              description={t('admin.shifts.planner.description')}
              bodyClassName="p-0"
            >
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-body-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th scope="col" className="px-4 py-3 text-start">
                        <Overline>{t('admin.shifts.column.member')}</Overline>
                      </th>
                      {SHIFT_DAY_KEYS.map((dayKey) => (
                        <th key={dayKey} scope="col" className="px-2 py-3 text-center">
                          <Overline>{t(dayKey)}</Overline>
                        </th>
                      ))}
                      {canWrite ? (
                        <th scope="col" className="px-2 py-3 text-end">
                          <Overline>{t('admin.shifts.column.actions')}</Overline>
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((shift) => (
                      <tr key={shift.id} className="border-b border-border last:border-b-0">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={staffName(shift.staffId)} size="xs" decorative />
                            <div className="min-w-0">
                              <div className="truncate font-medium text-text-primary">
                                {staffName(shift.staffId)}
                              </div>
                              <div className="text-caption text-text-secondary">
                                {t(SHIFT_KIND_KEY[shift.kind])}
                              </div>
                            </div>
                          </div>
                        </td>
                        {shift.days.map((active, index) => (
                          <td key={`${shift.id}-${String(index)}`} className="px-2 py-3 text-center">
                            {active ? (
                              <Badge
                                variant={SHIFT_VARIANT[shift.kind]}
                                emphasis={SHIFT_EMPHASIS[shift.kind]}
                              >
                                {t(SHIFT_KIND_KEY[shift.kind])}
                              </Badge>
                            ) : (
                              <span
                                aria-hidden="true"
                                className="mx-auto block h-1 w-4 rounded-pill bg-border"
                              />
                            )}
                          </td>
                        ))}
                        {canWrite ? (
                          <td className="px-2 py-3 text-end">
                            <Button
                              variant="ghost"
                              size="sm"
                              leadingIcon={Trash2}
                              aria-label={t('admin.shifts.remove.aria', {
                                name: staffName(shift.staffId),
                                kind: t(SHIFT_KIND_KEY[shift.kind]),
                              })}
                              onClick={() => setPendingDelete(shift)}
                            />
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
          {canWrite ? (
            <p className="text-caption text-text-secondary">{t('admin.shifts.readOnlyNote')}</p>
          ) : null}
        </div>
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!create.isPending) drawer.close();
        }}
        title={t('admin.shifts.drawer.new')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={create.isPending}>
              {t('admin.shifts.cancel')}
            </Button>
            <Button onClick={submit} disabled={create.isPending}>
              {t('admin.shifts.assign')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="text-body-sm text-text-secondary">{t('admin.shifts.drawer.description')}</p>
          <Select
            label={t('admin.shifts.field.member')}
            options={assignable.map((member) => ({
              value: member.id,
              label: member.name,
            }))}
            value={form.staffId}
            onChange={(value) => setForm((f) => ({ ...f, staffId: value }))}
            error={errors.staffId}
          />
          <Select
            label={t('admin.shifts.field.kind')}
            options={SHIFT_KINDS.map((value) => ({ value, label: t(SHIFT_KIND_KEY[value]) }))}
            value={form.kind}
            onChange={(value) => setForm((f) => ({ ...f, kind: value as LiveShiftKind }))}
          />
          <div className="flex flex-col gap-1.5">
            <Overline>{t('admin.shifts.field.days')}</Overline>
            <div className="flex flex-wrap gap-1.5">
              {SHIFT_DAY_KEYS.map((dayKey, index) => {
                const on = form.days[index] ?? false;
                return (
                  <button
                    key={dayKey}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        days: f.days.map((value, i) => (i === index ? !value : value)),
                      }))
                    }
                    className={cn(
                      'rounded-surface border px-3 py-1.5 text-body-sm font-medium transition-colors duration-fast',
                      on
                        ? 'border-primary bg-primary-subtle text-primary'
                        : 'border-border text-text-secondary hover:bg-surface-sunken',
                    )}
                  >
                    {t(dayKey)}
                  </button>
                );
              })}
            </div>
            {errors.days ? <p className="text-caption text-error">{errors.days}</p> : null}
          </div>
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.shifts.delete.title', {
          name: staffName(pendingDelete?.staffId ?? ''),
          kind: pendingDelete === null ? '' : t(SHIFT_KIND_KEY[pendingDelete.kind]),
        })}
        description={t('admin.shifts.delete.description')}
        confirmLabel={t('admin.shifts.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
