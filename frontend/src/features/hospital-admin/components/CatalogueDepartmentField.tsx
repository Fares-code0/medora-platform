import { Button, Select } from '@/components/ui';
import { useT } from '@/i18n';

import { useCatalogueDepartments } from '../api/queries';

/** The option for no link; the draft holds a blank. */
const NONE = 'none';

/**
 * Which entry of the platform's department catalogue a hospital department
 * stands for (#287). A department linked to none can hold no room, and only
 * this hospital's administrator can link it.
 *
 * While the catalogue cannot be read the link cannot be changed, and the rest
 * of the form still saves. An entry that has left the active catalogue is not
 * in the list, so a link to one is kept as its own option.
 */
export function CatalogueDepartmentField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const t = useT();
  const catalogue = useCatalogueDepartments();
  const entries = catalogue.data ?? [];
  /** Not among the entries read, which before they are read says nothing about it. */
  const unlisted = value !== '' && !entries.some((entry) => entry.id === value);
  const failed = catalogue.isError && catalogue.data === undefined;

  return (
    <div className="flex flex-col items-start gap-2">
      <Select
        name="catalogueDepartmentId"
        label={t('hospitalAdmin.field.catalogueDepartment')}
        options={[
          { value: NONE, label: t('hospitalAdmin.catalogue.none') },
          ...(unlisted
            ? [
                {
                  value,
                  label: t(
                    catalogue.data === undefined
                      ? 'hospitalAdmin.catalogue.linked'
                      : 'hospitalAdmin.catalogue.current',
                  ),
                },
              ]
            : []),
          ...entries.map((entry) => ({ value: entry.id, label: entry.name })),
        ]}
        value={value === '' ? NONE : value}
        onChange={(next) => onChange(next === NONE ? '' : next)}
        disabled={catalogue.data === undefined}
        error={error}
        helperText={t(failed ? 'hospitalAdmin.catalogue.failed' : 'hospitalAdmin.catalogue.help')}
      />
      {failed ? (
        <Button variant="secondary" size="sm" onClick={() => void catalogue.refetch()}>
          {t('ui.retry')}
        </Button>
      ) : null}
    </div>
  );
}
