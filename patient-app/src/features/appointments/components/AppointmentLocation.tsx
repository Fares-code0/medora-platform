import { StyleSheet, View } from 'react-native';

import { isolate } from '@/accessibility/bidi';
import { Icon, Text } from '@/components';
import type { HospitalLocation } from '@/features/hospitals/model/types';
import { useT } from '@/i18n';
import { useTheme } from '@/theme';

/**
 * Where an appointment takes place (issue #41).
 *
 * The value's shape is the backend's own hospital-location view
 * (`PatientHospitalDetail.locations[]`, `patient-hospital.dto.ts`), the
 * same `HospitalLocation` the hospital screen already parses, minus the
 * zone: every time on an appointment is already rendered in
 * `hospital.timezone`. Nothing here invents a field the server does not
 * send.
 *
 * `null` or `undefined` is the honest state today: no appointment payload
 * carries a location yet, and the data model has no appointment → location
 * link. The row then says so, neutrally, instead of disappearing (a
 * patient would not know whether to look for it) or being filled in from
 * somewhere else — the hospital directory, the department, a doctor's
 * office, a previous visit. A guess at an address is worse than none.
 *
 * Read-only and not pressable: no map link and no coordinates, because
 * there are none to link to. The row is one accessibility element so a
 * screen reader reads "Location: …" once, not label and value apart.
 */
export type AppointmentLocationValue = Pick<
  HospitalLocation,
  'id' | 'name' | 'addressLine' | 'city'
>;

export interface AppointmentLocationProps {
  readonly location: AppointmentLocationValue | null | undefined;
  readonly testID?: string;
}

export function AppointmentLocation({
  location,
  testID = 'appointment-location',
}: AppointmentLocationProps) {
  const theme = useTheme();
  const t = useT();
  const title = t('appointment.location.title');
  // Each part is the server's text; each is isolated so a Latin street
  // name cannot reorder the Arabic sentence around it, or the reverse.
  const parts =
    location === null || location === undefined
      ? []
      : [location.name, location.addressLine, location.city].filter(
          (part): part is string => part !== null && part.trim() !== '',
        );

  // No location, or one whose every part is blank, says nothing a patient can
  // use: show the unavailable state rather than an empty row.
  if (location === null || location === undefined || parts.length === 0) {
    return (
      <View
        accessible
        accessibilityLabel={t('appointment.location.unavailableA11y')}
        testID={`${testID}-unavailable`}
        style={[styles.row, { columnGap: theme.space[3] }]}
      >
        <Icon name="mapPin" size={18} color="textTertiary" />
        <View style={styles.grow}>
          <Text variant="label" color="textTertiary">
            {title}
          </Text>
          <Text variant="bodySm" color="textSecondary">
            {t('appointment.location.unavailable')}
          </Text>
        </View>
      </View>
    );
  }

  const place = parts
    .map(isolate)
    .reduce((spoken, part) => t('a11y.listSeparator', { title: spoken, value: part }));

  return (
    <View
      accessible
      accessibilityLabel={t('appointment.location.a11y', { place })}
      testID={testID}
      style={[styles.row, { columnGap: theme.space[3] }]}
    >
      <Icon name="mapPin" size={18} color="textSecondary" />
      <View style={styles.grow}>
        <Text variant="label" color="textTertiary">
          {title}
        </Text>
        <Text variant="bodyStrong" testID={`${testID}-name`}>
          {location.name}
        </Text>
        {location.addressLine === null || location.addressLine.trim() === '' ? null : (
          <Text variant="bodySm" color="textSecondary" testID={`${testID}-address`}>
            {location.addressLine}
          </Text>
        )}
        {location.city === null || location.city.trim() === '' ? null : (
          <Text variant="bodySm" color="textSecondary" testID={`${testID}-city`}>
            {location.city}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // `flex: 1` + `minWidth: 0` lets long addresses wrap at large text
  // sizes instead of pushing past the card edge.
  grow: { flex: 1, minWidth: 0 },
  // `row` follows the layout direction, so the pin sits at the start edge
  // in Arabic as well as English. Top-aligned: the text may wrap.
  row: { alignItems: 'flex-start', flexDirection: 'row' },
});
