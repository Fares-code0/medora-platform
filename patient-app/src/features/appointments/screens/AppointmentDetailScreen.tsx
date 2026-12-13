import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { StyleSheet, View } from 'react-native';

import { headingA11y } from '@/accessibility/a11y';
import { isolate } from '@/accessibility/bidi';
import {
  AsyncBoundary,
  Avatar,
  Card,
  Divider,
  Icon,
  Screen,
  Section,
  statusPresentation,
  StatusBadge,
  Text,
} from '@/components';
import { SkeletonCard } from '@/components/feedback/Skeleton';
import { useDateFormat, useT } from '@/i18n';
import type { AppointmentsStackParamList } from '@/navigation/routes';
import { useTheme } from '@/theme';
import { isDeviceTimeZone } from '@/utils/datetime';

import { describeCancelledReason, EVENT_ACTOR_KEYS, isPatientAuthored } from '../cancel-reasons';
import { AppointmentActions } from '../components/AppointmentActions';
import { AppointmentLocation } from '../components/AppointmentLocation';
import { RescheduleRequestPanel } from '../components/RescheduleRequestPanel';
import { useAppointment } from '../hooks';

type Props = NativeStackScreenProps<AppointmentsStackParamList, 'AppointmentDetail'>;

/**
 * One appointment, in full.
 *
 * The history is `appointment_events` rendered as a timeline with actor
 * and reason — the same rows the doctor app shows, from the patient's
 * side. It exists because "why did this change?" is the question a
 * patient asks about a rescheduled or cancelled appointment, and a status
 * badge alone does not answer it.
 */
export function AppointmentDetailScreen({ navigation, route }: Props) {
  const theme = useTheme();
  const { formatDateTime, formatLongDate, formatRelative, formatTime } = useDateFormat();
  const t = useT();
  const appointment = useAppointment(route.params.appointmentId);

  /**
   * The heading is outside the boundary — `A11Y_AUDIT` F-7.
   *
   * It used to be the appointment's date and nothing else, rendered
   * inside `AsyncBoundary`'s success branch. So while the query ran,
   * after it failed, and on a 404, this screen had **no heading at all**
   * and a screen reader's rotor had nothing to land on — F-3's defect,
   * in the state a patient on a slow connection meets first. The source
   * scan in `a11y-audit.test.ts` could not see it: the file mentions
   * `headingA11y`, just not on every path. `screen-headings.test.tsx`
   * asserts the first commit, and was watched to fail on this screen.
   *
   * The date is still the heading once there is one. The fallback is the
   * screen's own name, which is what the navigator's title says anyway.
   */
  const heading =
    appointment.data === undefined
      ? t('nav.title.appointment')
      : formatLongDate(appointment.data.startsAt, appointment.data.clinicTimezone);

  return (
    <Screen
      testID="appointment-detail-screen"
      onRefresh={() => void appointment.refetch()}
      refreshing={appointment.isRefetching}
    >
      <Text variant="h1" {...headingA11y(heading)}>
        {heading}
      </Text>

      <AsyncBoundary
        query={appointment}
        testID="appointment-detail"
        loading={<SkeletonCard />}
        keepDataOnRefreshError
      >
        {(data) => {
          const doctorName =
            data.doctor.title === null
              ? data.doctor.fullName
              : `${data.doctor.title} ${data.doctor.fullName}`;
          /*
            Staff notes are never shown (owner rule, audit R-06). `reason`
            and `notes` are the patient's own words only when the patient
            booked; on a clinic-created appointment they are the clinic's.
          */
          const ownWords = isPatientAuthored(data.events);
          const cancelledBecause =
            data.cancelledReason === null ? null : describeCancelledReason(data.cancelledReason, t);
          return (
            <View style={{ rowGap: theme.space[5] }}>
              <View style={{ rowGap: theme.space[2] }}>
                <Text variant="h2" color="textSecondary">
                  {formatTime(data.startsAt, data.clinicTimezone)} ·{' '}
                  {t('appointment.duration', { minutes: data.durationMin })}
                </Text>
                <Text variant="bodySm" color="textTertiary">
                  {formatRelative(data.startsAt, { timeZone: data.clinicTimezone })}
                </Text>
                {/*
                  Only when the phone is somewhere else. Every time on
                  this screen is the clinic's, always; saying so when the
                  two agree is noise, and not saying so when they do not
                  is how a patient arrives three hours early.
                */}
                {isDeviceTimeZone(data.clinicTimezone) ? null : (
                  <Text variant="caption" color="textTertiary" testID="appointment-clinic-time">
                    {t('appointment.clinicTime')}
                  </Text>
                )}
                <StatusBadge status={data.status} testID="appointment-detail-status" />
              </View>

              <Card>
                <View style={[styles.row, { columnGap: theme.space[3] }]}>
                  <Avatar name={data.doctor.fullName} photoUrl={data.doctor.photoUrl} size={52} />
                  <View style={styles.grow}>
                    <Text variant="bodyStrong">{doctorName}</Text>
                    <Text variant="bodySm" color="textSecondary">
                      {data.doctor.specialty}
                    </Text>
                    {data.departmentName === null ? null : (
                      <Text variant="caption" color="textTertiary">
                        {data.departmentName}
                      </Text>
                    )}
                    {data.hospital === null ? null : (
                      <Text
                        variant="caption"
                        color="textTertiary"
                        testID="appointment-hospital"
                        accessibilityLabel={t('appointment.hospital.a11y', {
                          hospital: isolate(data.hospital.name),
                        })}
                      >
                        {data.hospital.name}
                      </Text>
                    )}
                  </View>
                </View>
                <Divider />
                {/*
                  Backend dependency (#41): the appointment payload has no
                  location field yet — expected `location: { id, name,
                  addressLine, city } | null` on `GET /me/appointments/:id`,
                  the hospital-location view. Until it exists this is
                  `null`, deliberately: never filled in from the hospital
                  directory, the department or a previous appointment.
                */}
                <AppointmentLocation location={null} />
              </Card>

              <Section title={t('appointment.details')}>
                <Card>
                  <Text variant="label" color="textTertiary">
                    {t('appointment.visitType')}
                  </Text>
                  {/* The server's own vocabulary, rendered verbatim. */}
                  <Text variant="body">{data.visitType}</Text>
                  {ownWords && data.reason !== null ? (
                    <>
                      <Divider />
                      <Text variant="label" color="textTertiary">
                        {t('appointment.reason')}
                      </Text>
                      <Text variant="body" testID="appointment-reason">
                        {data.reason}
                      </Text>
                    </>
                  ) : null}
                  {!ownWords || data.notes === null ? null : (
                    <>
                      <Divider />
                      <Text variant="label" color="textTertiary">
                        {t('appointment.notes')}
                      </Text>
                      <Text variant="body" testID="appointment-notes">
                        {data.notes}
                      </Text>
                    </>
                  )}
                  {cancelledBecause === null ? null : (
                    <>
                      <Divider />
                      <Text variant="label" color="error">
                        {t('appointment.cancelledBecause')}
                      </Text>
                      <Text variant="body" testID="appointment-cancelled-reason">
                        {cancelledBecause}
                      </Text>
                    </>
                  )}
                </Card>
              </Section>

              <RescheduleRequestPanel
                appointmentId={data.id}
                pending={data.pendingRescheduleRequest}
                timeZone={data.clinicTimezone}
              />

              <AppointmentActions
                appointment={data}
                onAskReschedule={() =>
                  navigation.navigate('RescheduleRequest', { appointmentId: data.id })
                }
              />

              <Section title={t('appointment.history')}>
                <Card padded={false}>
                  {data.events.map((event, index) => {
                    const actor = t(EVENT_ACTOR_KEYS[event.actor]);
                    // Only the patient's own coded reason; staff text is not shown (R-06).
                    const reason =
                      event.actor === 'patient' && event.reason !== null
                        ? describeCancelledReason(event.reason, t)
                        : null;
                    return (
                      <View key={event.id}>
                        {index === 0 ? null : <Divider />}
                        <View
                          accessible
                          accessibilityLabel={
                            event.toStatus === null
                              ? t('appointment.event.a11y', {
                                  actor,
                                  when: formatDateTime(event.at, data.clinicTimezone),
                                })
                              : t('appointment.event.a11yStatus', {
                                  actor,
                                  /*
                                  The patient-facing word, not the
                                  database literal. This passed
                                  `event.toStatus` straight through, so a
                                  screen reader said "awaiting-patient"
                                  where the badge beside it reads "Needs
                                  your response" — exactly what
                                  `StatusBadge`'s docblock says must never
                                  happen, on the one row where the badge
                                  cannot be seen. `statusPresentation` is
                                  exported for this.
                                */
                                  status: t(statusPresentation(event.toStatus).labelKey),
                                  when: formatDateTime(event.at, data.clinicTimezone),
                                })
                          }
                          style={{ padding: theme.space[4], rowGap: theme.space[1] }}
                        >
                          <View style={[styles.row, { columnGap: theme.space[2] }]}>
                            <Icon name="clock" size={14} color="textTertiary" />
                            <Text variant="bodySm" style={styles.grow}>
                              {actor}
                            </Text>
                            {/* Null for an event that changed no status. The row
                              still renders — dropping it would edit a clinical
                              history to suit a component. */}
                            {event.toStatus === null ? null : (
                              <StatusBadge status={event.toStatus} />
                            )}
                          </View>
                          <Text variant="caption" color="textTertiary">
                            {formatDateTime(event.at, data.clinicTimezone)}
                          </Text>
                          {reason === null ? null : (
                            <Text variant="caption" color="textSecondary">
                              {reason}
                            </Text>
                          )}
                        </View>
                      </View>
                    );
                  })}
                </Card>
              </Section>
            </View>
          );
        }}
      </AsyncBoundary>
    </Screen>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  row: { alignItems: 'center', flexDirection: 'row' },
});
