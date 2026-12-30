import { useMemo } from 'react';

import { FlaskConical } from 'lucide-react';

import { Alert, EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { DataTable, type DataTableColumn } from '@/components/ui';
import type { TestSpec } from '@/features/shared-domain/lab-studies';
import { useT, type TranslateFn } from '@/i18n';

import { useLabCatalogueQuery } from '../api/useLabTestsQuery';
import { LAB_CATEGORY_KEYS, LAB_SPECIMEN_TYPE_KEYS } from '../model/types';

/**
 * The laboratory's test catalogue, read-only (DEC-006a) — `GET
 * /lab-tests/catalogue`, active entries, through the labs feature's own
 * service, so a laboratory account and the ordering flow read one list.
 *
 * Mounted by the app layer into the laboratory workspace. It offers nothing
 * to act on: what a technician may do with *orders* is not something the
 * server grants yet (BR-DEC-006), and this page says so rather than linking to
 * a worklist that would answer 404.
 */

function referenceOf(test: TestSpec, t: TranslateFn): string {
  const numeric = test.analytes.filter((analyte) => analyte.low !== null || analyte.high !== null);
  const count = test.analytes.length;
  return numeric.length > 0 && numeric.length < count
    ? t('labs.catalogue.analytesNumeric', { count, numeric: numeric.length })
    : t('labs.catalogue.analytes', { count });
}

const catalogueColumns = (t: TranslateFn): ReadonlyArray<DataTableColumn<TestSpec>> => [
  { id: 'name', header: t('labs.field.test'), cell: (test) => <span className="font-medium">{test.name}</span> },
  {
    id: 'code',
    header: t('labs.field.code'),
    cell: (test) => (
      <span className="whitespace-nowrap font-mono" dir="ltr">
        {test.code}
      </span>
    ),
  },
  { id: 'category', header: t('labs.field.category'), cell: (test) => t(LAB_CATEGORY_KEYS[test.category]) },
  { id: 'specimen', header: t('labs.field.specimen'), cell: (test) => t(LAB_SPECIMEN_TYPE_KEYS[test.specimen]) },
  { id: 'container', header: t('labs.field.container'), cell: (test) => test.container },
  { id: 'analytes', header: t('labs.field.analytes'), cell: (test) => referenceOf(test, t) },
];

export function LabCataloguePage() {
  const t = useT();
  const query = useLabCatalogueQuery();
  const columns = useMemo(() => catalogueColumns(t), [t]);

  return (
    <PageContainer width="2xl">
      <PageSections>
        <ContentHeader
          title={t('labs.catalogue.title')}
          caption={t('labs.catalogue.caption')}
          icon={FlaskConical}
        />
        <Alert variant="info" title={t('labs.catalogue.readOnly.title')}>
          {t('labs.catalogue.readOnly.body')}
        </Alert>
        <DataTable
          caption={t('labs.catalogue.tableCaption')}
          columns={columns}
          rows={query.data ?? []}
          getRowId={(test) => test.code}
          loading={query.isPending}
          error={
            query.isError
              ? { title: t('labs.catalogue.loadError'), onRetry: () => void query.refetch(), error: query.error }
              : undefined
          }
          emptyState={
            <EmptyState
              title={t('labs.catalogue.empty.title')}
              description={t('labs.catalogue.empty.body')}
            />
          }
        />
      </PageSections>
    </PageContainer>
  );
}
