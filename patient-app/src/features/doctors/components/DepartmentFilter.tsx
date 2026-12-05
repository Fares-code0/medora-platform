import { ScrollView, StyleSheet, View } from 'react-native';

import { Button, Chip, Skeleton, Text } from '@/components';
import { useT } from '@/i18n';
import { useTheme } from '@/theme';

import { useDepartments } from '../hooks';

/**
 * Filter by department — checklist G-07.
 *
 * The list is live: `GET /patient/departments` (backend PR #183) serves
 * the catalogue departments, and their ids are the ones
 * `GET /patient/doctors?departmentId=` filters on.
 *
 * It is an optional narrowing of a search that already works, so each
 * state stays small and local to this row and never takes the page down:
 * a skeleton while loading, a one-line note when there are no
 * departments, and a one-line error with Try again when the list failed.
 * In every state the search below keeps running, unfiltered.
 */
export interface DepartmentFilterProps {
  readonly selectedId: string | undefined;
  readonly onChange: (departmentId: string | undefined) => void;
}

export function DepartmentFilter({ selectedId, onChange }: DepartmentFilterProps) {
  const theme = useTheme();
  const t = useT();
  const departments = useDepartments();

  const label = (
    <Text variant="caption" color="textTertiary">
      {t('discover.department.label')}
    </Text>
  );

  if (departments.isError) {
    return (
      <View style={{ rowGap: theme.space[1] }} testID="discover-department-filter-error">
        {label}
        <Text variant="bodySm" color="textSecondary">
          {t('discover.department.error')}
        </Text>
        <Button
          label={t('action.retry')}
          tone="secondary"
          size="sm"
          testID="discover-department-filter-retry"
          onPress={() => void departments.refetch()}
        />
      </View>
    );
  }

  if (departments.data === undefined) {
    return (
      <View style={{ rowGap: theme.space[1] }} testID="discover-department-filter-loading">
        {label}
        <Skeleton height={36} />
      </View>
    );
  }

  if (departments.data.length === 0) {
    return (
      <View style={{ rowGap: theme.space[1] }} testID="discover-department-filter-empty">
        {label}
        <Text variant="bodySm" color="textSecondary">
          {t('discover.department.empty')}
        </Text>
      </View>
    );
  }

  return (
    <View style={{ rowGap: theme.space[1] }} testID="discover-department-filter">
      {label}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.row, { columnGap: theme.space[2] }]}
      >
        <Chip
          label={t('discover.department.all')}
          selected={selectedId === undefined}
          onPress={() => onChange(undefined)}
          testID="discover-department-all"
        />
        {departments.data.map((department) => (
          <Chip
            key={department.id}
            testID={`discover-department-${department.id}`}
            label={department.name}
            selected={selectedId === department.id}
            // Tapping the selected chip clears it, the way the specialty
            // row does. A filter you can only change and never remove is
            // a filter a patient escapes by leaving the screen.
            onPress={() => onChange(department.id === selectedId ? undefined : department.id)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 4 },
});
