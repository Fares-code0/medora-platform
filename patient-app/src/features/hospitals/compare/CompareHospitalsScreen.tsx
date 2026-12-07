import { useEffect, useState } from 'react';

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import { ScrollView, StyleSheet, View } from 'react-native';

import { headingA11y } from '@/accessibility/a11y';
import { Chip, Input, PagedList, Text } from '@/components';
import { HospitalFilter } from '@/features/doctors/components/HospitalFilter';
import { useLocale, useT } from '@/i18n';
import type { DiscoverStackParamList } from '@/navigation/routes';
import { useTheme } from '@/theme';

import { ComparisonCard } from './ComparisonCard';
import { forgetNearbyResults, useHospitalComparison } from './hooks';
import type { ComparisonSort } from './model';
import { NearbyPanel } from './NearbyPanel';
import { useNearby } from './useNearby';

type Props = NativeStackScreenProps<DiscoverStackParamList, 'CompareHospitals'>;

const SEARCH_DEBOUNCE_MS = 300;

const SORTS: readonly {
  readonly id: ComparisonSort;
  readonly label: 'compare.sort.next' | 'compare.sort.name' | 'compare.sort.distance';
}[] = [
  { id: 'nextAvailable', label: 'compare.sort.next' },
  { id: 'name', label: 'compare.sort.name' },
  { id: 'distance', label: 'compare.sort.distance' },
];

/**
 * Compare Hospitals (Discover → Compare hospitals).
 *
 * Hospitals side by side: the earliest confirmed free slot, coverage
 * under the patient's own policy, and — only if the patient asks for
 * Nearby — the distance from their approximate position.
 *
 * Location is optional. Nothing on this screen asks for it on open; the
 * comparison, its search, filters and the two other sorts work without
 * it, and every Nearby outcome (denied, blocked, services off, no fix)
 * leaves them working. `useNearby` holds the only position, coarse and in
 * memory, and the list re-asks the server when it changes.
 */
export function CompareHospitalsScreen({ navigation }: Props) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const queryClient = useQueryClient();
  const [chosenSort, setSort] = useState<ComparisonSort>('nextAvailable');
  // Choosing Nearby means "nearest first". Turning it off, or leaving the
  // screen, drops the results computed from the position.
  const nearby = useNearby({
    onLocated: () => setSort('distance'),
    onStopped: () => forgetNearbyResults(queryClient),
  });

  const [rawQuery, setRawQuery] = useState('');
  const [query, setQuery] = useState('');
  const [hospitalId, setHospitalId] = useState<string | undefined>(undefined);
  const [availableOnly, setAvailableOnly] = useState(false);
  const [coveredOnly, setCoveredOnly] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(rawQuery), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  // Without a position there is nothing to sort by distance; derived here,
  // in render, so no request is ever sent with a stale sort.
  const located = nearby.near !== undefined;
  const sort: ComparisonSort = chosenSort === 'distance' && !located ? 'nextAvailable' : chosenSort;

  const comparison = useHospitalComparison({
    q: query,
    hospitalId,
    near: nearby.near,
    sort,
    filters: { availableOnly, coveredOnly },
    locale,
  });

  // Coverage is only known for a patient with an active policy; without
  // one the server says nothing, and a "covered" filter would empty the
  // list for no reason the patient could see.
  const coverageKnown = comparison.data?.items.some((item) => item.covered !== null) ?? false;
  const filtering = availableOnly || coveredOnly || hospitalId !== undefined || query.trim() !== '';

  return (
    <PagedList
      testID="compare-screen"
      statesTestID="compare-list"
      query={comparison}
      header={
        <View style={{ rowGap: theme.space[3] }}>
          <Text variant="h1" {...headingA11y(t('compare.title'))}>
            {t('compare.title')}
          </Text>
          <Text variant="bodySm" color="textSecondary">
            {t('compare.intro')}
          </Text>

          <Input
            label={t('compare.search.label')}
            testID="compare-search"
            value={rawQuery}
            onChangeText={setRawQuery}
            placeholder={t('compare.search.placeholder')}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />

          <HospitalFilter
            selectedId={hospitalId}
            selectedName={undefined}
            onChange={setHospitalId}
          />

          <NearbyPanel nearby={nearby} />

          <View style={{ rowGap: theme.space[1] }}>
            <Text variant="caption" color="textTertiary">
              {t('compare.sort.label')}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={[styles.chips, { columnGap: theme.space[2] }]}
            >
              {SORTS.filter((option) => option.id !== 'distance' || located).map((option) => (
                <Chip
                  key={option.id}
                  testID={`compare-sort-${option.id}`}
                  label={t(option.label)}
                  selected={sort === option.id}
                  onPress={() => setSort(option.id)}
                />
              ))}
            </ScrollView>
            {located ? null : (
              <Text variant="caption" color="textTertiary" testID="compare-sort-distance-off">
                {t('compare.sort.distanceNeedsLocation')}
              </Text>
            )}
          </View>

          <View style={{ rowGap: theme.space[1] }}>
            <Text variant="caption" color="textTertiary">
              {t('compare.filter.label')}
            </Text>
            <View
              style={[
                styles.chips,
                styles.wrap,
                { columnGap: theme.space[2], rowGap: theme.space[2] },
              ]}
            >
              <Chip
                testID="compare-filter-available"
                label={t('compare.filter.available')}
                selected={availableOnly}
                onPress={() => setAvailableOnly((value) => !value)}
              />
              {coverageKnown || coveredOnly ? (
                <Chip
                  testID="compare-filter-covered"
                  label={t('compare.filter.covered')}
                  selected={coveredOnly}
                  onPress={() => setCoveredOnly((value) => !value)}
                />
              ) : null}
            </View>
          </View>
        </View>
      }
      renderItem={(hospital) => (
        <ComparisonCard
          hospital={hospital}
          onPress={() =>
            navigation.navigate('Hospital', {
              hospitalId: hospital.id,
              hospitalName: hospital.name,
            })
          }
        />
      )}
      empty={{
        icon: 'search',
        title: t('compare.empty.title'),
        body: t(filtering ? 'compare.empty.filtered' : 'compare.empty.body'),
      }}
      paging={{
        testIDPrefix: 'compare',
        statusTestIDPrefix: 'compare-list',
        loadMoreLabel: t('compare.loadMore'),
        loadMoreHint: t('compare.loadMore.hint'),
        endLabel: t('compare.end'),
      }}
    />
  );
}

const styles = StyleSheet.create({
  chips: { paddingVertical: 4 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
});
