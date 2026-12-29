import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { Pressable, StyleSheet, View } from 'react-native';

import { headingA11y, pressableA11y } from '@/accessibility/a11y';
import { isolate } from '@/accessibility/bidi';
import { AsyncBoundary, Avatar, Card, Icon, Screen, Section, Text } from '@/components';
import { SkeletonCard } from '@/components/feedback/Skeleton';
import type { IconName } from '@/components/Icon';
import { env } from '@/configs/env';
import { useAppointments, useRefreshAppointmentsOnFocus } from '@/features/appointments/hooks';
import { useIdentity } from '@/features/auth/SessionProvider';
import { LinkRecordBanner } from '@/features/patient-link/components/LinkRecordBanner';
import { useUnlinkedEmptyState } from '@/features/profile/useRecordLink';
import { useT, type MessageKey, useDateFormat } from '@/i18n';
import type { RootStackParamList } from '@/navigation/routes';
import { radius, useTheme } from '@/theme';
import type { ColorToken } from '@/theme/tokens';
import { isDeviceTimeZone } from '@/utils/datetime';

import { Announcements } from '../components/Announcements';
import { AssistantBanner } from '../components/AssistantBanner';
import { HomeHeaderActions } from '../components/HomeHeaderActions';
import { RecentActivity } from '../components/RecentActivity';

/**
 * Home.
 *
 * ── The layout, top to bottom (2026-12-11 redesign) ──────────────────
 *  1. The native stack header every tab shares (`AppTabs.tsx`,
 *     `stackOptions`): the title, and Emergency on the trailing side.
 *  2. The greeting and a line under it, with notifications and settings
 *     beside it (`HomeHeaderActions`).
 *  3. The assistant banner, when this build has an assistant.
 *  4. The next appointment.
 *  5. Quick actions.
 *  6. Announcements, then recent activity, each only once it has loaded.
 *  7. The not-medical-advice note.
 *
 * ── Emergency lives in the header only, and it never dials ───────────
 * Owner decision 2026-12-11: the separate Emergency card that sat in the
 * hero band was removed, to avoid a duplicate entry point. The one entry
 * on Home is the header button: the same `EmergencyHeaderButton`, mounted
 * by the same `stackOptions.headerRight`, as on every other tab — not a
 * Home copy of it (owner, 2026-12-11). One tap opens the Emergency screen (checklist F-02). It
 * does not place a call, it does not long-press to call, and it is not a
 * swipe: it opens guidance. Every dial in this app is behind the
 * confirmation in `EmergencyCallButton`, and Home — the screen a phone is
 * most likely to be showing in a pocket — is the last place to make an
 * exception (audit R-6).
 *
 * ── Every backend-dependent section has three states ─────────────────
 * The next-appointment card is a real query with a skeleton, an empty and
 * an error state. Its status and its actions come from the server; this
 * screen computes neither. The owner removed the status badge from Home
 * on 2026-12-11; the status is still shown on the appointment detail
 * screen (`AppointmentDetailScreen`), so nothing is hidden from the
 * patient, only from this card.
 *
 * ── The AI entry point: where it ranks, and the rule it is held to ───
 * Until 2026-12-11 the assistant card sat last, below the next
 * appointment, on the grounds that a capability that might not be
 * switched on does not outrank the things on this screen that work. On
 * 2026-12-11 the owner moved it to the top, directly under the greeting,
 * because patients were not finding it — and added a floating
 * assistant button to every main tab (`navigation/AssistantFab.tsx`).
 *
 * Since 2026-12-29 both are shown only when `env.assistantEnabled` is
 * set: with no AI provider connected, the first thing on Home led to a
 * screen that could not answer.
 *
 * What did NOT change is the honesty rule: the banner offers only what
 * Medora AI is documented to cover. `home-screen.test.tsx` holds both
 * the new order and the unchanged forbidden phrases.
 */
interface QuickAction {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly icon: IconName;
  /** Each action has its own colour, so the four never read as one grey block. */
  readonly tone: { readonly fg: ColorToken; readonly bg: ColorToken };
  readonly onPress: () => void;
}

/** Both are cards, so both take the card radius. */
const APPOINTMENT_RADIUS = radius.surface;
const TILE_RADIUS = radius.surface;

export function HomeScreen() {
  const theme = useTheme();
  const { formatDateTime, formatRelative } = useDateFormat();
  const t = useT();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const identity = useIdentity();
  // Only visits still going ahead: this card shows no status, so a cancelled
  // one would be presented as the next to attend.
  const upcoming = useAppointments('upcoming');
  useRefreshAppointmentsOnFocus();
  // F-09: an account with no clinical record gets an explanation, not
  // "Nothing booked" — `useRecordLink.ts` carries why.
  const unlinked = useUnlinkedEmptyState();

  // Two keys rather than a name defaulting to "there": the English
  // sentence needs a word in the slot and the Arabic one does not, and a
  // greeting is the first thing a patient reads. The name is isolated
  // (#47): a Latin name in "مرحبًا، {name}" or an Arabic one in
  // "Hello, {name}" must not pull the comma across.
  const firstName = identity?.displayName.split(' ')[0];
  const greeting =
    firstName === undefined || firstName === ''
      ? t('home.greetingAnonymous')
      : t('home.greeting', { name: isolate(firstName) });

  const quickActions: readonly QuickAction[] = [
    {
      id: 'book',
      labelKey: 'home.action.book',
      icon: 'calendar',
      tone: { fg: 'primary', bg: 'primarySubtle' },
      onPress: () => navigation.navigate('Booking', {}),
    },
    {
      id: 'find',
      labelKey: 'home.action.find',
      icon: 'search',
      tone: { fg: 'secondary', bg: 'secondarySubtle' },
      onPress: () =>
        navigation.navigate('Tabs', { screen: 'DiscoverTab', params: { screen: 'DiscoverRoot' } }),
    },
    {
      id: 'messages',
      labelKey: 'home.action.messages',
      icon: 'message',
      tone: { fg: 'info', bg: 'infoSubtle' },
      onPress: () =>
        navigation.navigate('Tabs', { screen: 'MessagesTab', params: { screen: 'MessagesRoot' } }),
    },
    {
      id: 'records',
      labelKey: 'home.action.records',
      icon: 'heart',
      tone: { fg: 'success', bg: 'successSubtle' },
      onPress: () =>
        navigation.navigate('Tabs', {
          screen: 'ProfileTab',
          params: { screen: 'HealthRecords', initial: false },
        }),
    },
  ];

  return (
    <Screen
      testID="home-screen"
      onRefresh={() => void upcoming.refetch()}
      refreshing={upcoming.isRefetching}
    >
      <View style={[styles.greetingRow, { columnGap: theme.space[3] }]}>
        <View style={[styles.grow, { rowGap: theme.space[1] }]}>
          <Text variant="h1" {...headingA11y(greeting)}>
            {greeting}
          </Text>
          <Text variant="body" color="textSecondary">
            {t('home.subtitle')}
          </Text>
        </View>
        <HomeHeaderActions />
      </View>

      {/*
          Directly under the greeting (owner, 2026-12-11), so it is on
          screen without scrolling. It opens Medora AI's chat directly.
        */}
      {env.assistantEnabled ? (
        <AssistantBanner
          testID="home-assistant-card"
          onPress={() =>
            navigation.navigate('Tabs', {
              screen: 'HomeTab',
              params: { screen: 'AiChat', initial: false },
            })
          }
        />
      ) : null}

      {/* ADR-048: non-blocking, and only once the server says "not linked". */}
      <LinkRecordBanner
        onLink={() =>
          navigation.navigate('Tabs', {
            screen: 'ProfileTab',
            params: { screen: 'LinkRecord', initial: false },
          })
        }
      />

      <Section
        title={t('home.nextAppointment')}
        action={{
          label: t('home.seeAll'),
          onPress: () =>
            navigation.navigate('Tabs', {
              screen: 'AppointmentsTab',
              params: { screen: 'AppointmentsRoot' },
            }),
        }}
      >
        <AsyncBoundary
          testID="home-next-appointment"
          query={upcoming}
          loading={<SkeletonCard />}
          isEmpty={(data) => data.items.length === 0}
          empty={
            unlinked ?? {
              icon: 'calendar',
              title: t('home.empty.title'),
              body: t('home.empty.body'),
              action: {
                label: t('home.empty.action'),
                onPress: () => navigation.navigate('Booking', {}),
              },
            }
          }
        >
          {(data) => {
            // Home wants the first upcoming appointment and nothing
            // else, so it reads page one and never calls `loadMore` --
            // which is exactly what `PagedQuery` keeping the
            // single-page shape is for.
            const next = data.items[0];
            if (next === undefined) return null;
            const doctorName =
              next.doctor.title === null
                ? next.doctor.fullName
                : `${next.doctor.title} ${next.doctor.fullName}`;
            return (
              <Card
                testID="home-next-appointment-card"
                onPress={() =>
                  navigation.navigate('Tabs', {
                    screen: 'AppointmentsTab',
                    params: {
                      screen: 'AppointmentDetail',
                      params: { appointmentId: next.id },
                      initial: false,
                    },
                  })
                }
                // The label replaces the card's children for a screen
                // reader, so the zone note is part of it when it is shown.
                accessibilityLabel={[
                  next.hospital === null
                    ? t('home.nextAppointment.a11y', {
                        when: formatDateTime(next.startsAt, next.clinicTimezone),
                        doctor: isolate(doctorName),
                      })
                    : t('home.nextAppointment.a11yHospital', {
                        when: formatDateTime(next.startsAt, next.clinicTimezone),
                        doctor: isolate(doctorName),
                        hospital: isolate(next.hospital.name),
                      }),
                  ...(isDeviceTimeZone(next.clinicTimezone) ? [] : [t('appointment.clinicTime')]),
                ].join('. ')}
                accessibilityHint={t('home.nextAppointment.hint')}
                style={{
                  borderRadius: APPOINTMENT_RADIUS,
                  rowGap: theme.space[3],
                }}
              >
                <View style={[styles.row, { columnGap: theme.space[3] }]}>
                  <Avatar name={next.doctor.fullName} photoUrl={next.doctor.photoUrl} size={48} />
                  <View style={[styles.grow, { rowGap: theme.space[1] }]}>
                    <Text variant="bodyStrong">{doctorName}</Text>
                    <Text variant="bodySm" color="textSecondary">
                      {next.doctor.specialty}
                    </Text>
                    <Text variant="caption" color="textTertiary">
                      {formatRelative(next.startsAt, { timeZone: next.clinicTimezone })}
                    </Text>
                  </View>
                </View>
                <View
                  style={[
                    styles.when,
                    {
                      backgroundColor: theme.colors.surfaceSunken,
                      columnGap: theme.space[2],
                      padding: theme.space[3],
                    },
                  ]}
                >
                  <Icon name="clock" size={16} color="primary" />
                  <View style={[styles.grow, { rowGap: theme.space[1] }]}>
                    <Text variant="label">
                      {formatDateTime(next.startsAt, next.clinicTimezone)}
                    </Text>
                    {/* The server's hospital, never inferred (#41). */}
                    {next.hospital === null ? null : (
                      <Text
                        variant="caption"
                        color="textTertiary"
                        testID="home-next-appointment-hospital"
                      >
                        {next.hospital.name}
                      </Text>
                    )}
                    {isDeviceTimeZone(next.clinicTimezone) ? null : (
                      <Text
                        variant="caption"
                        color="textTertiary"
                        testID="home-next-appointment-zone"
                      >
                        {t('appointment.clinicTime')}
                      </Text>
                    )}
                  </View>
                </View>
              </Card>
            );
          }}
        </AsyncBoundary>
      </Section>

      <Section title={t('home.quickActions')}>
        <View style={[styles.tiles, { columnGap: theme.space[3], rowGap: theme.space[3] }]}>
          {quickActions.map((action) => (
            <QuickActionTile key={action.id} action={action} label={t(action.labelKey)} />
          ))}
        </View>
      </Section>

      {/*
          Below the patient's own care: an announcement is the clinic
          talking to everybody. Like `RecentActivity` it renders nothing
          at all when it cannot be read (BE-11, i.e. always in production
          today), and unlike it, nothing when the clinic has posted
          nothing — `Announcements` carries why those two silences are
          different.
        */}
      <Announcements />

      {/*
          What happened, last of the feeds. It renders nothing at all when
          its feed cannot be read (BE-10, i.e. always in production today)
          — `RecentActivity` carries why an absence beats an error card.
        */}
      <RecentActivity
        onOpenAppointment={(appointmentId) =>
          navigation.navigate('Tabs', {
            screen: 'AppointmentsTab',
            params: { screen: 'AppointmentDetail', params: { appointmentId }, initial: false },
          })
        }
      />

      <View
        style={[
          styles.note,
          { borderStartColor: theme.colors.borderStrong, paddingStart: theme.space[3] },
        ]}
      >
        <Text variant="bodySm" color="textTertiary">
          {t('home.disclaimer')}
        </Text>
      </View>
    </Screen>
  );
}

/**
 * A quick action: a tile, not a button. Its colour is its own (a tinted
 * icon well), its surface floats on a soft shadow rather than a border,
 * and its label sits under the icon so four of them read as a grid of
 * places to go rather than four identical grey bars.
 */
function QuickActionTile({ action, label }: { action: QuickAction; label: string }) {
  const theme = useTheme();
  return (
    <Pressable
      testID={`home-action-${action.id}`}
      onPress={action.onPress}
      {...pressableA11y({ label })}
      style={({ pressed }) => [
        styles.tile,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          boxShadow: theme.scheme === 'dark' ? 'none' : '0px 4px 14px rgba(15, 23, 42, 0.07)',
          padding: theme.space[4],
          rowGap: theme.space[3],
          transform: [{ scale: pressed ? 0.97 : 1 }],
          opacity: pressed ? 0.9 : 1,
        },
      ]}
    >
      <View style={[styles.tileIcon, { backgroundColor: theme.colors[action.tone.bg] }]}>
        <Icon name={action.icon} size={22} color={action.tone.fg} />
      </View>
      <Text variant="bodyStrong">{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  greetingRow: { alignItems: 'flex-start', flexDirection: 'row' },
  grow: { flex: 1 },
  note: { borderStartWidth: 3 },
  row: { alignItems: 'center', flexDirection: 'row' },
  tile: {
    borderRadius: TILE_RADIUS,
    borderWidth: StyleSheet.hairlineWidth,
    flexBasis: '45%',
    flexGrow: 1,
    minHeight: 104,
  },
  tileIcon: {
    alignItems: 'center',
    borderRadius: radius.inset,
    height: 44,
    justifyContent: 'center',
    width: 44,
  },
  tiles: { flexDirection: 'row', flexWrap: 'wrap' },
  when: { alignItems: 'center', borderRadius: radius.inset, flexDirection: 'row' },
});
