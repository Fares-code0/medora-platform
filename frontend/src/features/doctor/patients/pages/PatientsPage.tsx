import { useMemo, useState } from 'react';

import {
  CalendarPlus,
  Download,
  EllipsisVertical,
  RefreshCw,
  SearchX,
  SlidersHorizontal,
  UserPlus,
  Users,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { useToast } from '@/app/providers';
import { EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections, Stack } from '@/components/layout';
import { ExportButton, FilterBar, SearchBar } from '@/components/patterns';
import {
  Breadcrumb,
  Button,
  DataTable,
  Dropdown,
  IconButton,
  Pagination,
  Tooltip,
} from '@/components/ui';
import { DEFAULT_PAGE_SIZE } from '@/constants';
import type { Patient } from '@/features/shared-domain/patient-identity';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useSearchBox } from '@/hooks/useSearchBox';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { runExport, type ExportDataset } from '@/utils/export';
import { pageSlice } from '@/utils/pagination';

import { usePatientsQuery } from '../api/usePatientsQuery';
import { PATIENT_COLUMNS } from '../components/patient-table-columns';
import { PatientCardList } from '../components/PatientCardList';
import { PatientFiltersDrawer } from '../components/PatientFiltersDrawer';
import { PatientsSummaryCards } from '../components/PatientsSummaryCards';
import { usePatientListState } from '../hooks/usePatientListState';
import { toActiveFilterChips } from '../model/filters';
import { filterPatients, sortPatients, summarizePatients } from '../model/selectors';

/**
 * Patients page — UX 2.2 (P1 data-table page).
 * URL search params own every piece of view state (search, filters, sort,
 * pagination); the mock patients query supplies the roster. Desktop
 * renders the DataTable; below `md` the same list renders as stacked
 * cards with identical capabilities (UX §5.2).
 */

const EMPTY_SUMMARY = { total: 0, active: 0, highRisk: 0, todaysVisits: 0, newThisMonth: 0 };

function SelectionBar({
  count,
  onExport,
  onClear,
}: {
  count: number;
  onExport: () => void;
  onClear: () => void;
}) {
  const t = useT();
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-surface border border-border bg-primary-subtle px-4 py-2"
    >
      <p className="text-body-sm font-medium text-primary">
        {t('patients.page.selected', { count })}
      </p>
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" leadingIcon={Download} onClick={onExport}>
          {t('appointments.page.exportSelected')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClear}>
          {t('appointments.page.clearSelection')}
        </Button>
      </div>
    </div>
  );
}

function patientsDataset(rows: readonly Patient[]): ExportDataset {
  return {
    filename: 'medora-patients',
    title: 'Patients',
    columns: [
      'Name',
      'MRN',
      'Date of birth',
      'Age',
      'Gender',
      'Blood type',
      'Phone',
      'Status',
      'Risk',
      'Doctor',
    ],
    rows: rows.map((p) => [
      p.name,
      p.mrn,
      p.dateOfBirth.slice(0, 10),
      p.age,
      p.gender,
      p.bloodType,
      p.phone,
      p.status,
      p.riskLevel,
      p.assignedDoctor,
    ]),
  };
}

export function PatientsPage() {
  const t = useT();
  const navigate = useNavigate();
  const { toast } = useToast();
  const isMd = useMediaQuery('(min-width: 768px)');
  const filtersDrawer = useDisclosure();

  const list = usePatientListState();
  // The summary cards describe the whole caseload, so they read the
  // unfiltered list. A condition filter is applied by the service (the
  // list projection carries no conditions to filter on here), so the table
  // reads a second, condition-scoped query while one is set.
  const caseload = usePatientsQuery();
  const condition = list.filters.condition;
  const byCondition = usePatientsQuery({ condition, enabled: condition !== null });
  const { data, isPending, isError, error, isFetching, refetch } =
    condition === null ? caseload : byCondition;

  // The input mirrors the URL `q`; the debounced commit writes it back.
  const { text: searchInput, setText: setSearchInput } = useSearchBox(list.q, list.setQuery);

  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);

  const patients = useMemo(() => data ?? [], [data]);
  const summary = useMemo(
    () => (caseload.data ? summarizePatients(caseload.data) : EMPTY_SUMMARY),
    [caseload.data],
  );
  const filtered = useMemo(
    () => filterPatients(patients, list.q, list.filters),
    [patients, list.q, list.filters],
  );
  const sorted = useMemo(() => sortPatients(filtered, list.sort), [filtered, list.sort]);
  const pageRows = useMemo(
    () => pageSlice(sorted, list.page, list.pageSize),
    [sorted, list.page, list.pageSize],
  );

  const activeChips = toActiveFilterChips(list.filters, t);
  const hasSearchOrFilters = list.q !== '' || list.hasActiveFilters;

  const clearSearchAndFilters = () => {
    setSearchInput('');
    list.clearSearchAndFilters();
  };

  const emptyState = hasSearchOrFilters ? (
    <EmptyState
      icon={SearchX}
      title={t('patients.page.noMatchTitle')}
      description={
        list.q !== ''
          ? t('patients.page.noMatchQuery', { query: list.q })
          : t('patients.page.noMatchFilters')
      }
      action={
        <Button variant="secondary" onClick={clearSearchAndFilters}>
          {t('appointments.page.clearSearchAndFilters')}
        </Button>
      }
    />
  ) : (
    <EmptyState
      icon={Users}
      tone="primary"
      title={t('patients.page.emptyTitle')}
      description={t('patients.page.emptyBody')}
    />
  );

  const tableError = isError
    ? { title: t('patients.page.loadError'), onRetry: () => void refetch(), error }
    : undefined;

  const toggleSelect = (id: string) =>
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((s) => s !== id) : [...current, id],
    );

  return (
    <PageContainer width="2xl">
      <PageSections>
        <ContentHeader
          title={t('nav.patients')}
          caption={t('patients.page.caption')}
          icon={Users}
          tone="primary"
          breadcrumb={
            <Breadcrumb
              items={[
                { label: t('nav.overview'), href: routes.doctor.overview },
                { label: t('nav.patients') },
              ]}
            />
          }
          actions={
            <>
              <Button
                variant="secondary"
                leadingIcon={CalendarPlus}
                // Opens the booking dialog, not just the book (Q-03).
                onClick={() => navigate(routes.doctor.bookAppointment())}
              >
                {t('appointments.page.newAppointment')}
              </Button>
              <Button leadingIcon={UserPlus} onClick={() => navigate(routes.doctor.newPatient)}>
                {t('route.addPatient')}
              </Button>
              <Dropdown
                align="end"
                menuLabel={t('patients.page.moreActions')}
                entries={[
                  {
                    id: 'export',
                    label: t('patients.page.exportCsv'),
                    icon: Download,
                    onSelect: () => {
                      runExport('csv', patientsDataset(sorted));
                      toast({
                        variant: 'success',
                        title: t('patients.page.exported', { format: 'CSV' }),
                      });
                    },
                  },
                ]}
                trigger={
                  <IconButton icon={EllipsisVertical} aria-label={t('patients.page.moreActions')} />
                }
              />
            </>
          }
        />

        <PatientsSummaryCards summary={summary} loading={caseload.isPending} />

        <Stack gap={4}>
          <FilterBar
            filters={activeChips}
            onRemove={list.removeFilter}
            onClearAll={list.clearFilters}
            search={
              <SearchBar
                label={t('patients.page.searchLabel')}
                placeholder={t('patients.page.searchPlaceholder')}
                value={searchInput}
                onValueChange={setSearchInput}
                resultCount={isPending ? null : filtered.length}
              />
            }
            actions={
              <>
                <Tooltip content={t('patients.page.refresh')}>
                  <IconButton
                    icon={RefreshCw}
                    aria-label={t('patients.page.refreshLabel')}
                    loading={isFetching && !isPending}
                    onClick={() => void refetch()}
                  />
                </Tooltip>
                <ExportButton
                  getDataset={() => patientsDataset(sorted)}
                  onExported={(format) =>
                    toast({
                      variant: 'success',
                      title: t('patients.page.exported', { format: format.toUpperCase() }),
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

          {selectedIds.length > 0 ? (
            <SelectionBar
              count={selectedIds.length}
              onExport={() => {
                const selected = sorted.filter((p) => selectedIds.includes(p.id));
                runExport('csv', {
                  ...patientsDataset(selected),
                  filename: 'medora-patients-selected',
                });
                toast({
                  variant: 'success',
                  title: t('patients.page.exportedSelected', { count: selected.length }),
                });
              }}
              onClear={() => setSelectedIds([])}
            />
          ) : null}

          {isMd ? (
            <DataTable
              caption={t('patients.page.tableCaption')}
              columns={PATIENT_COLUMNS}
              rows={pageRows}
              getRowId={(patient) => patient.id}
              sort={list.sort ?? undefined}
              onSortChange={list.setSort}
              selectable
              selectedIds={selectedIds}
              onSelectionChange={setSelectedIds}
              onRowClick={(patient) => navigate(routes.doctor.patient(patient.id))}
              loading={isPending}
              loadingRowCount={DEFAULT_PAGE_SIZE}
              error={tableError}
              emptyState={emptyState}
              stickyHeader
            />
          ) : (
            <PatientCardList
              patients={pageRows}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelect}
              loading={isPending}
              error={tableError}
              emptyState={emptyState}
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
        </Stack>
      </PageSections>

      <PatientFiltersDrawer
        open={filtersDrawer.isOpen}
        onClose={filtersDrawer.close}
        filters={list.filters}
        onFilterChange={list.setFilter}
        onClear={list.clearFilters}
      />
    </PageContainer>
  );
}
