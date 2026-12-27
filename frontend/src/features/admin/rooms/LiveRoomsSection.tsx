import { useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DoorOpen, Pencil, Plus, Trash2 } from 'lucide-react';

import { failureTitle } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Grid } from '@/components/layout';
import { CARD_GRID_CLASS, StatusBadge, TILE_GRID_SM_CLASS } from '@/components/patterns';
import {
  Button,
  ConfirmationDialog,
  Drawer,
  Input,
  SearchInput,
  Select,
  Textarea,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useT } from '@/i18n';
import { isApiError } from '@/types/api';

import { ROOM_STATUS_KIND } from '../administration.meta';
import { AsyncSection, Overline } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { departmentKeys, httpDepartmentsService } from '../departments/departments';
import { PlatformHospitalFilter } from '../hospitals/PlatformHospitalFilter';
import { adminRefusal } from '../refusal';

import {
  ROOM_KIND_KEY,
  ROOM_KINDS,
  ROOM_LIMITS,
  ROOM_STATUS_KEY,
  ROOM_STATUSES,
  httpRoomsService as service,
  listRoomDepartments,
  roomKeys,
  type LiveRoom,
  type LiveRoomKind,
  type LiveRoomStatus,
  type NewRoom,
  type OwnedSectionProps,
  type RoomChanges,
} from './rooms';

/**
 * Rooms, live: `GET/POST/PATCH/DELETE /administration/rooms`.
 *
 * Rooms are hospital-owned (D-02; backend #260), so the board has two scopes:
 * - `hospital` (the Hospital Admin workspace): the hospital's own rooms, with
 *   add, edit, the status set on the card, and delete. The server assigns the
 *   hospital; nothing here sends one.
 * - `platform` (`/admin`): read-only. A Platform Admin may read every
 *   hospital's rooms (audited) but every write answers 403, so no write
 *   control is offered. The rows carry no hospital id; a hospital filter
 *   (`?hospitalId=`) is how the list is narrowed to one.
 *
 * The list is the whole collection for its scope, so search and the kind and
 * status filters are honest client-side.
 *
 * A room belongs to one of its hospital's own departments (#287). They come
 * from `GET /hospitals/:id/departments`, for the hospital the session names.
 * While they cannot be read, no room can be added (a new room must name one),
 * the cards name no department rather than "unknown", and an edit leaves the
 * department as it is; existing rooms can still be edited, re-statused and
 * deleted. The platform's list names catalogue departments instead, from
 * `GET /administration/departments`, which only that tier may read.
 */

interface FormState {
  name: string;
  kind: LiveRoomKind;
  status: LiveRoomStatus;
  capacity: string;
  note: string;
  hospitalDepartmentId: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  kind: 'consultation',
  status: 'available',
  capacity: '1',
  note: '',
  hospitalDepartmentId: '',
};

type FieldErrors = Partial<Record<'name' | 'capacity' | 'note' | 'hospitalDepartmentId', string>>;

/** The fields a 422 named, with the server's words, for the form to show beside them. */
function serverErrors(error: unknown): FieldErrors {
  if (!isApiError(error) || error.kind !== 'validation') return {};
  const { name, capacity, note, hospitalDepartmentId, departmentId } = error.fieldErrors;
  const department = hospitalDepartmentId?.[0] ?? departmentId?.[0];
  return {
    ...(name?.[0] === undefined ? {} : { name: name[0] }),
    ...(capacity?.[0] === undefined ? {} : { capacity: capacity[0] }),
    ...(note?.[0] === undefined ? {} : { note: note[0] }),
    ...(department === undefined ? {} : { hospitalDepartmentId: department }),
  };
}

export function LiveRoomsSection(props: OwnedSectionProps) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = props.scope === 'hospital';
  const ownHospitalId = props.scope === 'hospital' ? props.ownHospitalId : null;
  const [hospitalId, setHospitalId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: roomKeys.filtered(ownHospitalId ?? hospitalId),
    queryFn: () => service.list(hospitalId === null ? {} : { hospitalId }),
  });
  /** The hospital's own departments: what a room names here. */
  const own = useQuery({
    queryKey: roomKeys.departments(ownHospitalId ?? ''),
    queryFn: ({ signal }) => listRoomDepartments(ownHospitalId ?? '', signal),
    enabled: ownHospitalId !== null,
    retry: false,
    // A department linked a moment ago on its own page must be choosable here.
    staleTime: 0,
  });
  /** The platform's names for the catalogue department each row carries. */
  const catalogue = useQuery({
    queryKey: departmentKeys.list,
    queryFn: () => httpDepartmentsService.list(),
    enabled: !canWrite,
  });

  /** A new room must name a department: none can be added without the list. */
  const canAdd = canWrite && own.data !== undefined;

  const refresh = () => queryClient.invalidateQueries({ queryKey: roomKeys.list });

  const create = useMutation({
    mutationFn: (draft: NewRoom) => service.create(draft),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: RoomChanges }) =>
      service.update(id, changes),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: refresh,
  });

  const [kind, setKind] = useState('all');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState<LiveRoom | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LiveRoom | null>(null);
  const drawer = useDisclosure(false);

  /** The room's department by name; `null` while the names are not known. */
  const departmentName = useMemo(() => {
    const list = canWrite ? own.data : catalogue.data;
    if (list === undefined) return () => null;
    const names = new Map(list.map(({ id, name }) => [id, name]));
    return (room: LiveRoom) => {
      const id = canWrite ? room.hospitalDepartmentId : room.departmentId;
      if (id === null) return t('admin.rooms.department.none');
      return names.get(id) ?? t('admin.rooms.department.unknown');
    };
  }, [canWrite, own.data, catalogue.data, t]);

  /**
   * Active departments, plus the one the room being edited already has. One
   * with no catalogue link is listed but cannot be chosen: the server would
   * refuse it (422), and the note under the field says how to fix that.
   */
  const offered = (own.data ?? []).filter(
    (department) => department.active || department.id === editing?.hospitalDepartmentId,
  );
  const departmentOptions = offered.map(({ id, name, linked }) => ({
    value: id,
    label: linked ? name : t('admin.rooms.department.unlinked', { name }),
    disabled: !linked,
  }));
  const departmentHelp =
    own.data === undefined
      ? undefined
      : offered.length === 0
        ? t('admin.rooms.department.noneYet')
        : offered.some((department) => !department.linked)
          ? t('admin.rooms.department.unlinkedHelp')
          : undefined;

  /** Asking again cannot help an account the server refused. */
  const departmentsRefused = isApiError(own.error) && own.error.kind === 'forbidden';

  const tally = useMemo(() => {
    const counts: Record<LiveRoomStatus, number> = {
      available: 0,
      occupied: 0,
      cleaning: 0,
      maintenance: 0,
    };
    for (const room of query.data ?? []) counts[room.status] += 1;
    return counts;
  }, [query.data]);

  const openCreate = () => {
    setEditing(null);
    // Only the obvious choice is made for the administrator.
    const choices = (own.data ?? []).filter(({ active, linked }) => active && linked);
    const only = choices.length === 1 ? choices[0]?.id : undefined;
    setForm({ ...EMPTY_FORM, hospitalDepartmentId: only ?? '' });
    setErrors({});
    drawer.open();
  };

  const openEdit = (item: LiveRoom) => {
    setEditing(item);
    setForm({
      name: item.name,
      kind: item.kind,
      status: item.status,
      capacity: String(item.capacity),
      note: item.note,
      hospitalDepartmentId: item.hospitalDepartmentId ?? '',
    });
    setErrors({});
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.rooms.toast.saveFailed' | 'admin.rooms.toast.removeFailed') =>
    (error: unknown) => {
      toast({
        variant: 'error',
        title: failureTitle(error, t(titleKey)),
        description: adminRefusal(error),
      });
      // A failure does not prove nothing was stored: show the server's list.
      void query.refetch();
    };

  /** A refused save keeps the drawer and the draft, and marks the fields it named. */
  const saveFailed = (error: unknown) => {
    const refused = serverErrors(error);
    setErrors(refused);
    // Its department was removed or unlinked since the list was read.
    if (refused.hospitalDepartmentId !== undefined) void own.refetch();
    failed('admin.rooms.toast.saveFailed')(error);
  };

  const setRoomStatus = (room: LiveRoom, next: LiveRoomStatus) => {
    update.mutate(
      { id: room.id, changes: { status: next } },
      {
        onSuccess: () =>
          toast({
            variant: 'success',
            title: t('admin.rooms.toast.statusSet', {
              name: room.name,
              status: t(ROOM_STATUS_KEY[next]),
            }),
          }),
        onError: failed('admin.rooms.toast.saveFailed'),
      },
    );
  };

  const submit = () => {
    const name = form.name.trim();
    const note = form.note.trim();
    const capacity = Number(form.capacity);
    const found: FieldErrors = {};
    if (name.length === 0) found.name = t('admin.rooms.error.nameRequired');
    else if (name.length > ROOM_LIMITS.name) found.name = t('admin.rooms.error.nameTooLong');
    if (
      form.capacity.trim() === '' ||
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      capacity > ROOM_LIMITS.capacityMax
    ) {
      found.capacity = t('admin.rooms.error.capacityInvalid');
    }
    if (note.length > ROOM_LIMITS.note) found.note = t('admin.rooms.error.noteTooLong');
    // A room saved before #287 may have none, and can be edited without one.
    if (editing === null && form.hospitalDepartmentId === '') {
      found.hospitalDepartmentId = t('admin.rooms.error.departmentRequired');
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was typed.
    if (editing !== null) {
      const changes: RoomChanges = {
        ...(name === editing.name ? {} : { name }),
        ...(form.kind === editing.kind ? {} : { kind: form.kind }),
        ...(form.status === editing.status ? {} : { status: form.status }),
        ...(capacity === editing.capacity ? {} : { capacity }),
        ...(note === editing.note ? {} : { note }),
        ...(form.hospitalDepartmentId === (editing.hospitalDepartmentId ?? '')
          ? {}
          : { hospitalDepartmentId: form.hospitalDepartmentId }),
      };
      if (Object.keys(changes).length === 0) {
        drawer.close();
        return;
      }
      update.mutate(
        { id: editing.id, changes },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.rooms.toast.updated') });
            drawer.close();
          },
          onError: saveFailed,
        },
      );
      return;
    }
    create.mutate(
      {
        name,
        kind: form.kind,
        status: form.status,
        capacity,
        note,
        hospitalDepartmentId: form.hospitalDepartmentId,
      },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: t('admin.rooms.toast.added') });
          drawer.close();
        },
        onError: saveFailed,
      },
    );
  };

  const confirmDelete = () => {
    const room = pendingDelete;
    if (room === null) return;
    remove.mutate(room.id, {
      onSuccess: () => {
        setPendingDelete(null);
        toast({ variant: 'success', title: t('admin.rooms.toast.removed') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.rooms.toast.removeFailed')(error);
      },
    });
  };

  const q = search.trim().toLowerCase();
  const visible = (query.data ?? []).filter((room) => {
    if (kind !== 'all' && room.kind !== kind) return false;
    if (status !== 'all' && room.status !== status) return false;
    return q === '' || `${room.name} ${room.note}`.toLowerCase().includes(q);
  });
  const saving = create.isPending || update.isPending;

  return (
    <SectionShell
      slug="rooms"
      actions={
        canAdd ? (
          <Button leadingIcon={Plus} onClick={openCreate}>
            {t('admin.rooms.new')}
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
              placeholder={t('admin.rooms.search.placeholder')}
              aria-label={t('admin.rooms.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.rooms.filter.kindAll') },
              ...ROOM_KINDS.map((value) => ({ value, label: t(ROOM_KIND_KEY[value]) })),
            ]}
            value={kind}
            onChange={setKind}
            aria-label={t('admin.rooms.filter.kindLabel')}
            containerClassName="sm:w-52"
          />
          <Select
            options={[
              { value: 'all', label: t('admin.rooms.filter.statusAll') },
              ...ROOM_STATUSES.map((value) => ({ value, label: t(ROOM_STATUS_KEY[value]) })),
            ]}
            value={status}
            onChange={setStatus}
            aria-label={t('admin.rooms.filter.statusLabel')}
            containerClassName="sm:w-44"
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
            <p className="text-caption text-text-secondary">{t('admin.rooms.platformReadOnly')}</p>
          )}
          {own.isError && own.data === undefined ? (
            <Alert
              variant="warning"
              title={t('admin.rooms.departmentsFailed.title')}
              actions={
                departmentsRefused ? undefined : (
                  <Button variant="secondary" size="sm" onClick={() => void own.refetch()}>
                    {t('ui.retry')}
                  </Button>
                )
              }
            >
              {departmentsRefused
                ? adminRefusal(own.error)
                : t('admin.rooms.departmentsFailed.body')}
            </Alert>
          ) : null}
          <div className={`${TILE_GRID_SM_CLASS} gap-3`}>
            {ROOM_STATUSES.map((key) => (
              <div
                key={key}
                className="flex flex-col gap-1 rounded-surface border border-border bg-surface p-3"
              >
                <Overline>{t(ROOM_STATUS_KEY[key])}</Overline>
                <span className="text-h4 font-bold text-text-primary tabular-nums">
                  {tally[key]}
                </span>
              </div>
            ))}
          </div>

          {visible.length === 0 ? (
            <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
              {t(
                (query.data ?? []).length === 0
                  ? 'admin.rooms.empty.none'
                  : 'admin.rooms.empty.filtered',
              )}
            </p>
          ) : (
            <div className={`${CARD_GRID_CLASS} gap-4`}>
              {visible.map((room) => (
                <article
                  key={room.id}
                  className="flex flex-col gap-3 rounded-surface border border-border bg-surface p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <DoorOpen
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-text-secondary"
                        strokeWidth={1.75}
                      />
                      <span className="truncate text-body font-semibold text-text-primary">
                        {room.name}
                      </span>
                    </div>
                    <StatusBadge
                      status={ROOM_STATUS_KIND[room.status]}
                      label={t(ROOM_STATUS_KEY[room.status])}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-2 text-caption text-text-secondary">
                    <span>{t(ROOM_KIND_KEY[room.kind])}</span>
                    <span className="tabular-nums">
                      {t('admin.rooms.capacity', { count: room.capacity })}
                    </span>
                  </div>
                  {departmentName(room) === null ? null : (
                    <div className="text-caption text-text-secondary">{departmentName(room)}</div>
                  )}
                  {room.note === '' ? null : (
                    <p className="text-caption text-text-secondary">{room.note}</p>
                  )}
                  {canWrite ? (
                    <div className="flex items-center gap-1">
                      <Select
                        options={ROOM_STATUSES.map((value) => ({
                          value,
                          label: t(ROOM_STATUS_KEY[value]),
                        }))}
                        value={room.status}
                        onChange={(next) => setRoomStatus(room, next as LiveRoomStatus)}
                        aria-label={t('admin.rooms.status.set.aria', { name: room.name })}
                        containerClassName="flex-1"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={Pencil}
                        aria-label={t('admin.rooms.edit.aria', { name: room.name })}
                        onClick={() => openEdit(room)}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={Trash2}
                        aria-label={t('admin.rooms.remove.aria', { name: room.name })}
                        onClick={() => setPendingDelete(room)}
                      />
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </div>
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!saving) drawer.close();
        }}
        title={t(editing === null ? 'admin.rooms.drawer.new' : 'admin.rooms.drawer.edit')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={saving}>
              {t('admin.rooms.cancel')}
            </Button>
            <Button onClick={submit} disabled={saving}>
              {t(editing === null ? 'admin.rooms.add' : 'admin.rooms.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label={t('admin.rooms.field.name')}
            value={form.name}
            onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
            maxLength={ROOM_LIMITS.name}
            required
            error={errors.name}
          />
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Select
              label={t('admin.rooms.field.kind')}
              options={ROOM_KINDS.map((value) => ({ value, label: t(ROOM_KIND_KEY[value]) }))}
              value={form.kind}
              onChange={(value) => setForm((f) => ({ ...f, kind: value as LiveRoomKind }))}
            />
            <Select
              label={t('admin.rooms.field.status')}
              options={ROOM_STATUSES.map((value) => ({ value, label: t(ROOM_STATUS_KEY[value]) }))}
              value={form.status}
              onChange={(value) => setForm((f) => ({ ...f, status: value as LiveRoomStatus }))}
            />
          </Grid>
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            {own.data === undefined ? null : (
              <Select
                label={t('admin.rooms.field.department')}
                options={departmentOptions}
                value={form.hospitalDepartmentId}
                onChange={(value) => setForm((f) => ({ ...f, hospitalDepartmentId: value }))}
                placeholder={t('admin.rooms.department.placeholder')}
                error={errors.hospitalDepartmentId}
                helperText={departmentHelp}
              />
            )}
            <Input
              label={t('admin.rooms.field.capacity')}
              type="number"
              min={1}
              max={ROOM_LIMITS.capacityMax}
              value={form.capacity}
              onChange={(event) => setForm((f) => ({ ...f, capacity: event.target.value }))}
              error={errors.capacity}
            />
          </Grid>
          <Textarea
            label={t('admin.rooms.field.note')}
            rows={3}
            value={form.note}
            onChange={(event) => setForm((f) => ({ ...f, note: event.target.value }))}
            maxLength={ROOM_LIMITS.note}
            error={errors.note}
          />
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.rooms.delete.title', { name: pendingDelete?.name ?? '' })}
        description={t('admin.rooms.delete.description')}
        confirmLabel={t('admin.rooms.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
