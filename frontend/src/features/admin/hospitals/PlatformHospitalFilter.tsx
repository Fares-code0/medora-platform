import { useQuery } from '@tanstack/react-query';

import { Select } from '@/components/ui';
import { useT } from '@/i18n';

import { hospitalsKeys, listHospitalOptions } from './hospitals';

/**
 * Narrow a Platform Admin's cross-hospital list to one hospital (#260's
 * `?hospitalId=` on rooms and resources). `null` is "all hospitals".
 *
 * The hospitals come from `GET /hospitals`. If they cannot be read, the
 * filter is not offered and the list stays unfiltered — nothing is invented
 * and nothing is hidden; the list itself still loads.
 */
export function PlatformHospitalFilter({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (hospitalId: string | null) => void;
}) {
  const t = useT();
  const hospitals = useQuery({ queryKey: hospitalsKeys.options, queryFn: listHospitalOptions });
  if (hospitals.data === undefined || hospitals.data.length === 0) return null;

  return (
    <Select
      options={[
        { value: 'all', label: t('admin.hospitalFilter.all') },
        ...hospitals.data.map((hospital) => ({ value: hospital.id, label: hospital.name })),
      ]}
      value={value ?? 'all'}
      onChange={(next) => onChange(next === 'all' ? null : next)}
      aria-label={t('admin.hospitalFilter.label')}
      containerClassName="sm:w-56"
    />
  );
}
