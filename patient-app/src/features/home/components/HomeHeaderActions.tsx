import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { Pressable, StyleSheet, View } from 'react-native';

import { pressableA11y } from '@/accessibility/a11y';
import { Icon } from '@/components';
import type { IconName } from '@/components/Icon';
import { unreadTabAnnouncement } from '@/features/notifications/unread';
import { useUnreadCount } from '@/features/notifications/useUnreadCount';
import { useT, type TranslateFn } from '@/i18n';
import type { RootStackParamList } from '@/navigation/routes';
import { useTheme } from '@/theme';

/** A round control: big enough to find, small enough to sit beside the greeting. */
const HEADER_BUTTON = 40;

/**
 * Notifications and settings, beside Home's greeting.
 *
 * ── Why these are not in the header ──────────────────────────────────
 * Home uses the same native header as every other stack (`AppTabs.tsx`,
 * `stackOptions`): the title, and the shared `EmergencyHeaderButton` on
 * the trailing side. The owner asked on 2026-12-11 for Home's Emergency
 * button to BE the other screens' button, not a look-alike — and on
 * iOS 26 part of that button's look is the system's own glass capsule
 * around native header items, which no in-screen view can reproduce. So
 * Home's own header bar was removed, and the two controls it added sit
 * here instead. Both are also reachable from Profile.
 *
 * The bell's unread count reaches the spoken label through the same
 * `unreadTabAnnouncement` rule the Profile tab uses, because a dot alone
 * is not announced (S-02).
 */
export function HomeHeaderActions() {
  const theme = useTheme();
  const t = useT();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const { count: unread } = useUnreadCount();
  const hasUnread = unreadTabAnnouncement(unread) !== null;

  return (
    <View style={[styles.row, { columnGap: theme.space[2] }]}>
      <HeaderIconButton
        testID="home-header-notifications"
        icon="bell"
        label={notificationsLabel(t, unread)}
        hint={t('home.header.notifications.hint')}
        showDot={hasUnread}
        onPress={() =>
          navigation.navigate('Tabs', {
            screen: 'ProfileTab',
            params: { screen: 'Notifications', initial: false },
          })
        }
      />
      <HeaderIconButton
        testID="home-header-settings"
        icon="settings"
        label={t('home.header.settings')}
        hint={t('home.header.settings.hint')}
        onPress={() =>
          navigation.navigate('Tabs', { screen: 'ProfileTab', params: { screen: 'ProfileRoot' } })
        }
      />
    </View>
  );
}

function HeaderIconButton({
  testID,
  icon,
  label,
  hint,
  showDot = false,
  onPress,
}: {
  readonly testID: string;
  readonly icon: IconName;
  readonly label: string;
  readonly hint: string;
  readonly showDot?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      hitSlop={4}
      {...pressableA11y({ label, hint })}
      style={({ pressed }) => [
        styles.iconButton,
        {
          backgroundColor: pressed ? theme.colors.surfaceSunken : theme.colors.surface,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <Icon name={icon} size={20} color="textSecondary" />
      {showDot ? (
        <View
          testID={`${testID}-dot`}
          style={[
            styles.dot,
            { backgroundColor: theme.colors.error, borderColor: theme.colors.surface },
          ]}
        />
      ) : null}
    </Pressable>
  );
}

/** "Notifications", or "Notifications, 3 unread notifications". */
function notificationsLabel(t: TranslateFn, count: number | undefined): string {
  const tab = t('home.header.notifications');
  const announcement = unreadTabAnnouncement(count);
  if (announcement === null) return tab;
  return announcement.count === 1
    ? t('nav.tab.unreadOne', { tab })
    : t('nav.tab.unreadMany', { tab, count: announcement.count });
}

const styles = StyleSheet.create({
  dot: {
    borderRadius: 5,
    borderWidth: 2,
    height: 10,
    end: 9,
    position: 'absolute',
    top: 9,
    width: 10,
  },
  iconButton: {
    alignItems: 'center',
    borderRadius: HEADER_BUTTON / 2,
    borderWidth: StyleSheet.hairlineWidth,
    height: HEADER_BUTTON,
    justifyContent: 'center',
    width: HEADER_BUTTON,
  },
  row: { alignItems: 'center', flexDirection: 'row' },
});
