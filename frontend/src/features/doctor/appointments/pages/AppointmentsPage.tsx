import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  CalendarDays,
  CalendarOff,
  CalendarPlus,
  CalendarRange,
  Download,
  RefreshCw,
  SearchX,
  SlidersHorizontal,
} from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert, EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections, Stack } from '@/components/layout';
import { ExportButton, FilterBar, SearchBar } from '@/components/patterns';
import {
  Breadcrumb,
  Button,
  Card,
  ConfirmationDialog,
  DataTable,
  IconButton,
  Pagination,
  Tabs,
  Tooltip,
} from '@/components/ui';
import { DEFAULT_PAGE_SIZE } from '@/constants';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useSearchBox } from '@/hooks/useSearchBox';
import { isolate, isolateLtr, useT, type MessageKey, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';
import { runExport, type ExportDataset } from '@/utils/export';
import { pageSlice } from '@/utils/pagination';

import {
  useAppointmentsQuery,
  useAppointmentActionMutation,
  type AppointmentCommand,
} from '../api/useAppointmentsQuery';
import { buildAppointmentColumns } from '../components/appointment-table-columns';
import { AppointmentCardList } from '../components/AppointmentCardList';
import { AppointmentDetailsDrawer } from '../components/AppointmentDetailsDrawer';
import { AppointmentFiltersDrawer } from '../components/AppointmentFiltersDrawer';
import { AppointmentsSummaryCards } from '../components/AppointmentsSummaryCards';
import { CalendarDateNavigator } from '../components/calendar/CalendarDateNavigator';
import { CalendarDayView } from '../components/calendar/CalendarDayView';
import { CalendarMonthView } from '../components/calendar/CalendarMonthView';
import { CalendarWeekView } from '../components/calendar/CalendarWeekView';
import { ProposeSlotsDialog } from '../components/ProposeSlotsDialog';
import { ReasonDialog } from '../components/ReasonDialog';
import { RescheduleDialog } from '../components/RescheduleDialog';
import { useAppointmentListState, type AppointmentsView } from '../hooks/useAppointmentListState';
import { useClinicZone } from '../hooks/useClinicZone';
import { REJECT_CATEGORY_LABELS, type RejectCategory } from '../model/appointment-service';
import { formatDateIn, formatTimeIn } from '../model/clinic-time';
import { toActiveFilterChips } from '../model/filters';
import { filterAppointments, sortAppointments, summarizeAppointments } from '../model/selectors';
import { type Appointment, type AppointmentAction } from '../model/types';
import { appointmentService } from '../service';

/**
 * Appointments page — UX 2.4. One URL-driven surface with four views
 * (List = P1 table; Day/Week/Month = calendar cards) over the same
 * filtered dataset. The details drawer is deep-linkable via
 * /doctor/appointments/:appointmentId; every transition flows through
 * the status machine, with P4 confirm-with-reason wherever another
 * human is affected.
 */

/** The API's five decline categories, offered by their labels (API §5.4). */
const REJECT_REASONS: readonly string[] = Object.values(REJECT_CATEGORY_LABELS);

function rejectCategoryOf(label: string): RejectCategory {
  const match = (Object.entries(REJECT_CATEGORY_LABELS) as [RejectCategory, string][]).find(
    ([, candidate]) => candidate === label,
  );
  return match?.[0] ?? 'other';
}

/** "Doctor unavailable — on call" — the reason the patient is sent. */
function withDetail(label: string, details: string): string {
  const detail = details.trim();
  return detail === '' ? label : `${label} — ${detail}`;
}

/**
 * What to tell the doctor when a transition is refused, in their language.
 * The server's `detail` is English prose, so it is never shown as given: the
 * refusal is read by its stable `code` (`slot_conflict` — the new time is
 * outside working hours, in time off or on another visit; `stale_write` —
 * another session changed the appointment first; 503 `service_unavailable` —
 * the schedule is locked mid-change) and any other 409 or 422 gets a sentence
 * of its kind. Anything else gets the generic line.
 */
function refusalOf(t: TranslateFn, error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'service_unavailable') return t('appointments.error.scheduleBusy');
    if (error.kind === 'conflict') {
      if (error.code === 'slot_conflict') return t('appointments.refusal.slotConflict');
      if (error.code === 'appointment_limit_reached') return t('appointments.refusal.limitReached');
      if (error.code === 'stale_write') return t('appointments.refusal.stale');
      return t('appointments.refusal.conflict');
    }
    if (error.kind === 'validation') return t('appointments.refusal.validation');
  }
  return writeRefusal(error) ?? t('appointments.refusal.generic');
}

/*
 * The cancellation reasons are sent to the patient as written, so their values
 * stay the server's English; only the label the doctor picks from is
 * translated (`reasonLabelOf`).
 */
const CANCEL_REASONS: readonly string[] = [
  'Doctor unavailable',
  'Patient requested cancellation',
  'Duplicate booking',
  'Other',
];

const REASON_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  [REJECT_CATEGORY_LABELS.schedule_conflict]: 'appointments.rejectReason.scheduleConflict',
  [REJECT_CATEGORY_LABELS.outside_specialty]: 'appointments.rejectReason.outsideSpecialty',
  [REJECT_CATEGORY_LABELS.insufficient_information]:
    'appointments.rejectReason.insufficientInformation',
  [REJECT_CATEGORY_LABELS.patient_unreachable]: 'appointments.rejectReason.patientUnreachable',
  'Doctor unavailable': 'appointments.cancelReason.doctorUnavailable',
  'Patient requested cancellation': 'appointments.cancelReason.patientRequested',
  'Duplicate booking': 'appointments.cancelReason.duplicate',
  Other: 'appointments.reason.other',
};

function reasonLabelOf(t: TranslateFn, reason: string): string {
  const key = REASON_LABEL_KEYS[reason];
  return key === undefined ? reason : t(key);
}

type PendingDialog = {
  readonly kind: AppointmentAction;
  readonly appointment: Appointment;
} | null;

/**
 * Each row's "Date & time" is read on that appointment's own hospital clock
 * (`timeZone`, #101), the clinic's for one that names none, and the zone is a
 * column of its own — so a file spanning two hospitals is unambiguous.
 */
function appointmentsDataset(
  t: TranslateFn,
  rows: readonly Appointment[],
  clinicZone: string | null,
): ExportDataset {
  return {
    filename: 'medora-appointments',
    title: t('nav.appointments'),
    columns: [
      t('appointments.column.id'),
      t('appointments.column.patient'),
      t('appointments.column.mrn'),
      t('appointments.export.dateTime'),
      t('appointments.export.timeZone'),
      t('appointments.column.visitType'),
      t('appointments.column.department'),
      t('appointments.column.status'),
      t('appointments.column.priority'),
    ],
    rows: rows.map((a) => [
      a.id,
      a.patient.name,
      a.patient.mrn,
      `${formatDateIn(a.dateTime, a.timeZone ?? clinicZone)} ${formatTimeIn(a.dateTime, a.timeZone ?? clinicZone)}`,
      a.timeZone ?? clinicZone ?? t('appointments.export.deviceTime'),
      a.visitType,
      a.department,
      a.status,
      a.priority,
    ]),
  };
}

export function AppointmentsPage() {
  const navigate = useNavigate();
  const t = useT();
  const { toast } = useToast();
  const { appointmentId } = useParams();
  const isMd = useMediaQuery('(min-width: 768px)');
  const filtersDrawer = useDisclosure();

  /*
   * NEW-06's `?book=<patientId>` once opened a dialog here. Booking is now
   * its own page; an old link or bookmark is replaced by it, patient kept,
   * so back-navigation never lands on the param again.
   */
  const [searchParams] = useSearchParams();
  const bookParam = searchParams.get('book');
  useEffect(() => {
    if (bookParam === null) return;
    const patientId = bookParam.trim();
    navigate(routes.doctor.bookAppointment(patientId === '' ? undefined : { patientId }), {
      replace: true,
    });
  }, [bookParam, navigate]);

  const clinic = useClinicZone();
  const list = useAppointmentListState(clinic.zone, clinic.ready);
  const { data, isPending, isError, error, isFetching, refetch } = useAppointmentsQuery();
  const mutation = useAppointmentActionMutation();

  const {
    text: searchInput,
    setText: setSearchInput,
    applyFromBox,
  } = useSearchBox(list.q, list.setQuery);

  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [dialog, setDialog] = useState<PendingDialog>(null);

  const appointments = useMemo(() => data ?? [], [data]);
  const doctors = useMemo(
    () => [...new Set(appointments.map((row) => row.doctor))].sort((a, b) => a.localeCompare(b)),
    [appointments],
  );
  const summary = useMemo(
    () => summarizeAppointments(appointments, clinic.zone),
    [appointments, clinic.zone],
  );
  // The list, its count, the export and bulk selection filter on the day each
  // row prints, whatever view is open; the grids alone filter on the clinic
  // day they file a visit under, so a filtered visit stays inside the range.
  const filtered = useMemo(
    () => filterAppointments(appointments, list.q, list.filters, clinic.zone, 'appointment'),
    [appointments, list.q, list.filters, clinic.zone],
  );
  const gridFiltered = useMemo(
    () => filterAppointments(appointments, list.q, list.filters, clinic.zone, 'clinic'),
    [appointments, list.q, list.filters, clinic.zone],
  );
  const sorted = useMemo(() => sortAppointments(filtered, list.sort), [filtered, list.sort]);
  const pageRows = useMemo(
    () => pageSlice(sorted, list.page, list.pageSize),
    [sorted, list.page, list.pageSize],
  );

  // Deep link (UX §1.3): /doctor/appointments/:appointmentId opens the drawer.
  const activeAppointment = useMemo(
    () => appointments.find((appointment) => appointment.id === appointmentId) ?? null,
    [appointments, appointmentId],
  );
  /*
   * A link that names an appointment the loaded book does not hold — a stale
   * notification, a cancelled visit, someone else's, a typo. Opening nothing
   * and saying nothing reads as a broken button; say so, as the lab and record
   * detail pages do. Only once the book has loaded: a pending list is not an
   * absent appointment, and a failed one is reported by its own error state.
   */
  const unresolvedAppointmentId =
    appointmentId !== undefined && !isPending && !isError && activeAppointment === null
      ? appointmentId
      : null;

  const openDetails = useCallback(
    (appointment: Appointment) => {
      navigate(`${routes.doctor.appointment(appointment.id)}${window.location.search}`);
    },
    [navigate],
  );
  const closeDetails = useCallback(() => {
    navigate(`${routes.doctor.appointments}${window.location.search}`);
  }, [navigate]);

  const runTransition = useCallback(
    (appointment: Appointment, command: AppointmentCommand, successTitle: string) => {
      mutation.mutate(
        { id: appointment.id, command },
        {
          onSuccess: () => {
            setDialog(null);
            toast({ variant: 'success', title: successTitle });
          },
          onError: (error) => {
            toast({
              variant: 'error',
              title: t('appointments.toast.updateFailed'),
              description: refusalOf(t, error),
            });
          },
        },
      );
    },
    [mutation, toast, t],
  );

  const onAction = useCallback(
    (action: AppointmentAction, appointment: Appointment) => {
      if (action === 'approve') {
        runTransition(
          appointment,
          { kind: 'approve' },
          t('appointments.toast.confirmed', { reference: appointment.id }),
        );
        return;
      }
      setDialog({ kind: action, appointment });
    },
    [runTransition, t],
  );

  const columns = useMemo(
    () =>
      buildAppointmentColumns({ onOpenDetails: openDetails, onAction, timeZone: clinic.zone, t }),
    [openDetails, onAction, clinic.zone, t],
  );

  const activeChips = toActiveFilterChips(list.filters, t);
  const hasSearchOrFilters = list.q !== '' || list.hasActiveFilters;

  const emptyState = hasSearchOrFilters ? (
    <EmptyState
      icon={SearchX}
      title={t('appointments.page.noMatchTitle')}
      description={t('appointments.page.noMatchBody')}
      action={
        <Button
          variant="secondary"
          onClick={() => {
            setSearchInput('');
            list.setQuery('');
            list.clearFilters();
          }}
        >
          {t('appointments.page.clearSearchAndFilters')}
        </Button>
      }
    />
  ) : (
    <EmptyState
      icon={CalendarPlus}
      tone="warning"
      title={t('appointments.page.emptyTitle')}
      description={t('appointments.page.emptyBody')}
    />
  );

  const tableError = isError
    ? { title: t('appointments.page.loadError'), onRetry: () => void refetch(), error }
    : undefined;

  const openDay = (date: string) => {
    list.setDate(date);
    list.setView('day');
  };

  const isCalendarView = list.view !== 'list';

  /*
   * A worklist is read top-to-bottom under time pressure, so vertical
   * chrome is charged against the rows it displaces: the page padding and
   * the gaps between header, KPI strip and table are the tightest the
   * layout scale allows (ADR-0001, density target).
   */
  return (
    <PageContainer width="2xl">
      <PageSections>
        <ContentHeader
          title={t('nav.appointments')}
          caption={t('appointments.page.caption')}
          icon={CalendarDays}
          tone="warning"
          breadcrumb={
            <Breadcrumb
              items={[
                { label: t('nav.overview'), href: routes.doctor.overview },
                { label: t('nav.appointments') },
              ]}
            />
          }
          actions={
            <>
              {/* Icon-only below sm, label kept for assistive tech: three
                  labelled buttons do not fit a 375px header. */}
              <Button
                variant="ghost"
                leadingIcon={CalendarRange}
                onClick={() => navigate(routes.doctor.upcomingTimeOff)}
              >
                <span className="sr-only sm:not-sr-only">{t('route.upcomingTimeOff')}</span>
              </Button>
              <Button
                variant="secondary"
                leadingIcon={CalendarOff}
                onClick={() => navigate(routes.doctor.blockTimeOff)}
              >
                {t('route.blockTimeOff')}
              </Button>
              <Button
                leadingIcon={CalendarPlus}
                onClick={() => navigate(routes.doctor.bookAppointment())}
              >
                {t('appointments.page.newAppointment')}
              </Button>
            </>
          }
        />

        {unresolvedAppointmentId !== null ? (
          <Alert
            variant="warning"
            title={t('appointments.page.unresolvedTitle')}
            onDismiss={closeDetails}
          >
            {t('appointments.page.unresolvedBody', { reference: unresolvedAppointmentId })}
          </Alert>
        ) : null}

        <AppointmentsSummaryCards summary={summary} loading={isPending} />

        <Stack gap={4}>
          <FilterBar
            filters={activeChips}
            onRemove={list.removeFilter}
            onClearAll={list.clearFilters}
            search={
              <SearchBar
                label={t('appointments.page.searchLabel')}
                placeholder={t('appointments.page.searchPlaceholder')}
                value={searchInput}
                onValueChange={setSearchInput}
                onDebouncedChange={applyFromBox}
                resultCount={isPending ? null : filtered.length}
              />
            }
            actions={
              <>
                <Tooltip content={t('appointments.page.refresh')}>
                  <IconButton
                    icon={RefreshCw}
                    aria-label={t('appointments.page.refreshLabel')}
                    loading={isFetching && !isPending}
                    onClick={() => void refetch()}
                  />
                </Tooltip>
                <ExportButton
                  getDataset={() => appointmentsDataset(t, sorted, clinic.zone)}
                  onExported={(format) =>
                    toast({
                      variant: 'success',
                      title: t('appointments.toast.exported', { format: format.toUpperCase() }),
                    })
                  }
                />
                <Button
                  variant="secondary"
                  leadingIcon={SlidersHorizontal}
                  onClick={filtersDrawer.open}
                  aria-expanded={filtersDrawer.isOpen}
                >
                  {activeChips.length > 0
                    ? t('appointments.page.filtersCount', { count: activeChips.length })
                    : t('ui.filters')}
                </Button>
              </>
            }
          />

          {/*
            The view switcher keeps a band of its own. It was briefly merged
            into the filter row to reclaim 56px, which worked, but a view
            switch is navigation and the merge filed it among tools
            (Refresh / Export / Filters) 830px from the field it shared a
            row with. The density target is met at 12 rows without those
            pixels, so the height is not worth the reclassification.
          */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs
              aria-label={t('appointments.view.label')}
              variant="enclosed"
              value={list.view}
              onValueChange={(value) => list.setView(value as AppointmentsView)}
              items={[
                { value: 'list', label: t('appointments.view.list') },
                { value: 'day', label: t('appointments.view.day') },
                { value: 'week', label: t('appointments.view.week') },
                { value: 'month', label: t('appointments.view.month') },
              ]}
              className="max-w-full"
            />
            {isCalendarView ? (
              <CalendarDateNavigator
                view={list.view}
                date={list.date}
                onDateChange={list.setDate}
                timeZone={clinic.zone}
              />
            ) : null}
          </div>

          {list.view === 'list' ? (
            <>
              {selectedIds.length > 0 ? (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-surface border border-border bg-primary-subtle px-4 py-2"
                >
                  <p className="text-body-sm font-medium text-primary">
                    {t('appointments.page.selected', { count: selectedIds.length })}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Download}
                      onClick={() => {
                        const selected = sorted.filter((a) => selectedIds.includes(a.id));
                        runExport('csv', {
                          ...appointmentsDataset(t, selected, clinic.zone),
                          filename: 'medora-appointments-selected',
                        });
                        toast({
                          variant: 'success',
                          title: t('appointments.toast.exportedSelected', {
                            count: selected.length,
                          }),
                        });
                      }}
                    >
                      {t('appointments.page.exportSelected')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                      {t('appointments.page.clearSelection')}
                    </Button>
                  </div>
                </div>
              ) : null}

              {/*
                Comfortable rows, not dense. The 32px dense row was chosen to
                fit more of the day on screen, but with ten rows a page the
                page no longer needs it, and at that height names, dates and
                status badges were hard to scan.
              */}
              {isMd ? (
                <DataTable
                  caption={t('appointments.page.tableCaption')}
                  columns={columns}
                  rows={pageRows}
                  getRowId={(appointment) => appointment.id}
                  sort={list.sort ?? undefined}
                  onSortChange={list.setSort}
                  selectable
                  selectedIds={selectedIds}
                  onSelectionChange={setSelectedIds}
                  onRowClick={openDetails}
                  loading={isPending}
                  loadingRowCount={DEFAULT_PAGE_SIZE}
                  error={tableError}
                  emptyState={emptyState}
                  stickyHeader
                />
              ) : (
                <AppointmentCardList
                  appointments={pageRows}
                  onOpenDetails={openDetails}
                  onAction={onAction}
                  loading={isPending}
                  error={tableError}
                  emptyState={emptyState}
                  timeZone={clinic.zone}
                />
              )}

              {!isPending && !isError && sorted.length > 0 ? (
                <Pagination
                  page={list.page}
                  pageSize={list.pageSize}
                  totalItems={sorted.length}
                  onPageChange={list.setPage}
                  onPageSizeChange={list.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <Card padding="compact">
              {list.view === 'day' ? (
                <CalendarDayView
                  date={list.date}
                  appointments={gridFiltered}
                  onOpen={openDetails}
                  timeZone={clinic.zone}
                />
              ) : list.view === 'week' ? (
                <CalendarWeekView
                  date={list.date}
                  appointments={gridFiltered}
                  onOpen={openDetails}
                  onOpenDay={openDay}
                  timeZone={clinic.zone}
                />
              ) : (
                <CalendarMonthView
                  date={list.date}
                  appointments={gridFiltered}
                  onOpen={openDetails}
                  onOpenDay={openDay}
                  timeZone={clinic.zone}
                />
              )}
            </Card>
          )}
        </Stack>
      </PageSections>

      <AppointmentFiltersDrawer
        doctors={doctors}
        open={filtersDrawer.isOpen}
        onClose={filtersDrawer.close}
        filters={list.filters}
        onFilterChange={list.setFilter}
        onClear={list.clearFilters}
      />

      <AppointmentDetailsDrawer
        appointment={activeAppointment}
        open={activeAppointment !== null && dialog === null}
        onClose={closeDetails}
        onAction={onAction}
        actionPending={mutation.isPending}
        timeZone={clinic.zone}
      />

      {dialog !== null && (dialog.kind === 'reject' || dialog.kind === 'cancel') ? (
        <ReasonDialog
          open
          title={t(
            dialog.kind === 'reject'
              ? 'appointments.dialog.rejectTitle'
              : 'appointments.dialog.cancelTitle',
            { reference: isolateLtr(dialog.appointment.id) },
          )}
          consequence={t('appointments.dialog.notifiedWithReason', {
            patient: isolate(dialog.appointment.patient.name),
          })}
          confirmLabel={t(
            dialog.kind === 'reject'
              ? 'appointments.dialog.rejectConfirm'
              : 'appointments.action.cancel',
          )}
          reasonOptions={dialog.kind === 'reject' ? REJECT_REASONS : CANCEL_REASONS}
          reasonLabel={(reason) => reasonLabelOf(t, reason)}
          loading={mutation.isPending}
          onConfirm={(reason, details) =>
            runTransition(
              dialog.appointment,
              dialog.kind === 'reject'
                ? { kind: 'reject', category: rejectCategoryOf(reason), detail: details }
                : { kind: 'cancel', reason: withDetail(reason, details) },
              dialog.kind === 'reject'
                ? t('appointments.toast.declined', { reference: dialog.appointment.id })
                : t('appointments.toast.cancelled', { reference: dialog.appointment.id }),
            )
          }
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog !== null && (dialog.kind === 'complete' || dialog.kind === 'no-show') ? (
        <ConfirmationDialog
          open
          title={t(
            dialog.kind === 'complete'
              ? 'appointments.dialog.completeTitle'
              : 'appointments.dialog.noShowTitle',
            { reference: isolateLtr(dialog.appointment.id) },
          )}
          description={
            dialog.kind === 'complete'
              ? t('appointments.dialog.completeBody')
              : t('appointments.dialog.noShowBody', {
                  patient: isolate(dialog.appointment.patient.name),
                })
          }
          confirmLabel={t(
            dialog.kind === 'complete'
              ? 'appointments.action.complete'
              : 'appointments.action.noShow',
          )}
          tone={dialog.kind === 'complete' ? 'primary' : 'destructive'}
          loading={mutation.isPending}
          onConfirm={() =>
            runTransition(
              dialog.appointment,
              { kind: dialog.kind === 'complete' ? 'complete' : 'no-show' },
              dialog.kind === 'complete'
                ? t('appointments.toast.completed', { reference: dialog.appointment.id })
                : t('appointments.toast.noShow', { reference: dialog.appointment.id }),
            )
          }
          onClose={() => setDialog(null)}
        />
      ) : null}

      <RescheduleDialog
        open={dialog?.kind === 'reschedule'}
        appointment={dialog?.kind === 'reschedule' ? dialog.appointment : null}
        allAppointments={appointments}
        loading={mutation.isPending}
        simulateBusy={appointmentService.capabilities.simulatedBusySlots}
        onConfirm={(appointment, newDateTimeIso, reason) =>
          runTransition(
            appointment,
            { kind: 'reschedule', dateTime: newDateTimeIso, reason },
            t('appointments.toast.rescheduled', { reference: appointment.id }),
          )
        }
        onClose={() => setDialog(null)}
      />

      <ProposeSlotsDialog
        // Keyed by request so a proposal never opens pre-filled with the
        // previous request's slots.
        key={dialog?.kind === 'propose-slots' ? dialog.appointment.id : 'none'}
        open={dialog?.kind === 'propose-slots'}
        appointment={dialog?.kind === 'propose-slots' ? dialog.appointment : null}
        allAppointments={appointments}
        loading={mutation.isPending}
        simulateBusy={appointmentService.capabilities.simulatedBusySlots}
        onConfirm={(appointment, slots, reason) =>
          runTransition(
            appointment,
            { kind: 'propose-slots', slots, reason },
            t('appointments.toast.proposed', {
              count: slots.length,
              patient: isolate(appointment.patient.name),
            }),
          )
        }
        onClose={() => setDialog(null)}
      />
    </PageContainer>
  );
}
