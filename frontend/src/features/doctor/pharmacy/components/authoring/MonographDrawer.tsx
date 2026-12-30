import { EmptyState, ErrorState, Skeleton } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Drawer } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { useMonographQuery } from '../../api/usePrescriptionsQuery';
import type { MedicationMonograph, MedicationSpec } from '../../model/catalogue';

/**
 * A formulary entry's prescribing reference (API §7.2, the monograph half of
 * D-18), read-only. Opened from the medication step for the medication that
 * is selected, so it answers "what am I about to prescribe" in place rather
 * than sending the doctor out of the flow.
 *
 * Each section the source does not record says so in words. A blank
 * "Contraindications" reads as "none", and that is a clinical claim the
 * formulary never made.
 */
export interface MonographDrawerProps {
  medication: MedicationSpec | null;
  onClose: () => void;
}

type SectionKey = keyof Omit<MedicationMonograph, 'medicationId' | 'name' | 'genericName'>;

const SECTIONS: readonly { readonly key: SectionKey; readonly labelKey: MessageKey }[] = [
  { key: 'indications', labelKey: 'pharmacy.monograph.indications' },
  { key: 'contraindications', labelKey: 'pharmacy.monograph.contraindications' },
  { key: 'standardDosing', labelKey: 'pharmacy.monograph.standardDosing' },
  { key: 'warnings', labelKey: 'pharmacy.monograph.warnings' },
  { key: 'sideEffects', labelKey: 'pharmacy.monograph.sideEffects' },
  { key: 'pregnancyCategory', labelKey: 'pharmacy.monograph.pregnancyCategory' },
];

export function MonographDrawer({ medication, onClose }: MonographDrawerProps) {
  const t = useT();
  const query = useMonographQuery(medication?.id ?? null);

  return (
    <Drawer
      open={medication !== null}
      onClose={onClose}
      title={
        medication === null
          ? t('pharmacy.monograph.title')
          : t('pharmacy.monograph.titleFor', { name: medication.name })
      }
      footer={
        <Button variant="ghost" onClick={onClose}>
          {t('ui.close')}
        </Button>
      }
    >
      {medication === null ? null : query.isPending ? (
        <Stack gap={3} aria-busy="true" aria-label={t('pharmacy.monograph.loading')}>
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-16 w-full" />
        </Stack>
      ) : query.isError ? (
        <ErrorState
          title={t('pharmacy.monograph.loadError')}
          error={query.error}
          onRetry={() => void query.refetch()}
          headingLevel="h3"
        />
      ) : query.data === null ? (
        <EmptyState
          title={t('pharmacy.monograph.emptyTitle')}
          description={t('pharmacy.monograph.emptyBody', {
            name: medication.name,
            genericName: medication.genericName,
          })}
          headingLevel="h3"
        />
      ) : (
        <MonographSections monograph={query.data} />
      )}
    </Drawer>
  );
}

function MonographSections({ monograph }: { monograph: MedicationMonograph }) {
  const t = useT();
  return (
    <Stack gap={4}>
      <p className="text-body-sm text-text-secondary">
        {t('pharmacy.monograph.source', {
          name: monograph.name,
          genericName: monograph.genericName,
        })}
      </p>
      <dl className="space-y-4">
        {SECTIONS.map(({ key, labelKey }) => {
          const value = monograph[key];
          return (
            <div key={key}>
              <dt className="text-body-sm font-semibold text-text-primary">{t(labelKey)}</dt>
              <dd
                className={
                  value === null
                    ? 'mt-1 text-body-sm italic text-text-secondary'
                    : 'mt-1 whitespace-pre-line text-body-sm text-text-primary'
                }
              >
                {value ?? t('pharmacy.monograph.notRecorded')}
              </dd>
            </div>
          );
        })}
      </dl>
    </Stack>
  );
}
