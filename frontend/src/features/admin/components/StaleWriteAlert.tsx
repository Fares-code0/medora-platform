import { Alert } from '@/components/feedback';
import { useT } from '@/i18n';

/** A field two people changed: its name, and the value that is saved now. */
export interface SavedValue {
  readonly label: string;
  readonly value: string;
}

/**
 * Shown in an edit drawer after a stale save (`stale-write.ts`): nothing was
 * saved, and the form now holds the latest version with the typed changes.
 */
export function StaleWriteAlert({ saved }: { saved: readonly SavedValue[] }) {
  const t = useT();
  return (
    <Alert variant="warning" title={t('admin.stale.title')}>
      <p>{t('admin.stale.body')}</p>
      {saved.length === 0 ? null : (
        <dl className="mt-2 flex flex-col gap-2">
          {saved.map(({ label, value }) => (
            <div key={label}>
              <dt className="font-medium">{t('admin.stale.savedValue', { field: label })}</dt>
              <dd className="max-h-40 overflow-y-auto whitespace-pre-line break-words">
                <bdi>{value === '' ? '—' : value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Alert>
  );
}
