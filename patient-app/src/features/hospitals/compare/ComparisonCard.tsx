import { StyleSheet, View } from 'react-native';

import { isolate, isolateLtr } from '@/accessibility/bidi';
import { Card, Icon, Text } from '@/components';
import { useDateFormat, useT } from '@/i18n';
import { useTheme } from '@/theme';
import { isDeviceTimeZone } from '@/utils/datetime';

import type { HospitalComparison } from './model';

/** One decimal, as the server rounds it. Latin digits, like every number in the app. */
export function formatDistance(km: number): string {
  return km.toFixed(1);
}

export interface ComparisonCardProps {
  readonly hospital: HospitalComparison;
  readonly onPress: () => void;
}

/**
 * One hospital in the comparison. Every line is a field the server sent;
 * a missing one is left out rather than guessed. "No available
 * appointment confirmed yet" means none among the doctors loaded so far:
 * ordered by next slot (every sort except "nearest"), that is all of them,
 * because the server lists each hospital's doctors with a free slot
 * before its doctors without one (coverage-first ordering keeps a
 * hospital's rows together in one partition).
 * Ordered by distance, a hospital cut by a page boundary can show more
 * once "Show more results" loads the rest of its doctors.
 */
export function ComparisonCard({ hospital, onPress }: ComparisonCardProps) {
  const theme = useTheme();
  const t = useT();
  const { formatDateTime } = useDateFormat();

  const place =
    hospital.place === null
      ? null
      : t('a11y.listSeparator', { title: hospital.place.addressLine1, value: hospital.place.city });
  const next =
    hospital.nextSlot === null
      ? t('compare.card.noSlot')
      : t('compare.card.nextSlot', {
          when: formatDateTime(hospital.nextSlot.startsAt, hospital.nextSlot.timezone),
          doctor: isolate(hospital.nextSlot.doctorName),
        });
  // Hospitals in one list can be in different zones: say whose clock it is.
  const zoneNote =
    hospital.nextSlot === null || isDeviceTimeZone(hospital.nextSlot.timezone)
      ? null
      : t('appointment.clinicTime');
  const coverage =
    hospital.covered === null
      ? null
      : t(hospital.covered ? 'compare.card.covered' : 'compare.card.notCovered');
  const distance =
    hospital.distanceKm === null
      ? null
      : t('compare.card.distance', { km: isolateLtr(formatDistance(hospital.distanceKm)) });
  const doctors = t('compare.card.doctors', { count: hospital.doctorCount });

  const spoken = [
    isolate(hospital.name),
    place === null ? null : isolate(place),
    next,
    zoneNote,
    coverage,
    distance,
    doctors,
  ]
    .filter((part): part is string => part !== null)
    .join('. ');

  return (
    <Card
      testID={`compare-hospital-${hospital.id}`}
      onPress={onPress}
      accessibilityLabel={spoken}
      accessibilityHint={t('compare.card.hint')}
    >
      <View style={[styles.row, { columnGap: theme.space[3] }]}>
        <Icon name="mapPin" size={20} color="primary" />
        <View style={[styles.grow, { rowGap: theme.space[1] }]}>
          <Text variant="bodyStrong">{hospital.name}</Text>
          {place === null ? null : (
            <Text variant="bodySm" color="textSecondary">
              {place}
            </Text>
          )}
          <Text
            variant="bodySm"
            color={hospital.nextSlot === null ? 'textTertiary' : 'textPrimary'}
            testID={`compare-hospital-${hospital.id}-next`}
          >
            {next}
          </Text>
          {zoneNote === null ? null : (
            <Text variant="caption" color="textTertiary">
              {zoneNote}
            </Text>
          )}
          <View style={[styles.meta, { columnGap: theme.space[3], rowGap: theme.space[1] }]}>
            {coverage === null ? null : (
              <Text
                variant="caption"
                color={hospital.covered === true ? 'success' : 'textTertiary'}
                testID={`compare-hospital-${hospital.id}-coverage`}
              >
                {coverage}
              </Text>
            )}
            {distance === null ? null : (
              <Text
                variant="caption"
                color="textTertiary"
                testID={`compare-hospital-${hospital.id}-distance`}
              >
                {distance}
              </Text>
            )}
            <Text variant="caption" color="textTertiary">
              {doctors}
            </Text>
          </View>
        </View>
        <Icon name="forward" size={18} color="textTertiary" />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  meta: { flexDirection: 'row', flexWrap: 'wrap' },
  row: { alignItems: 'center', flexDirection: 'row' },
});
