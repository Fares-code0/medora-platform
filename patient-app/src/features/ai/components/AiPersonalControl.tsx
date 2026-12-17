import { Pressable, StyleSheet, View } from 'react-native';

import { pressableA11y } from '@/accessibility/a11y';
import { Icon, Text } from '@/components';
import { useT } from '@/i18n';
import { useTheme } from '@/theme';

/**
 * The patient's opt-in to personal data, and the sign that it is on.
 *
 * ── Two states of one control ────────────────────────────────────────
 *
 * - **Off** (a general chat): "Use my appointments, tests & insurance".
 *   A button. It does not turn anything on by itself — it asks the screen
 *   to show the confirmation, and a NEW personal conversation is started
 *   only if the patient confirms. A general conversation is never
 *   switched: its mode is fixed by the server.
 * - **On** (a personal chat): nothing is drawn (the blue "This chat uses
 *   your appointments, tests & insurance" banner was removed); only an
 *   invisible marker remains.
 *
 * Meaning is carried by the words, not by colour alone (WCAG 1.4.1). The
 * screen shows neither state while a conversation's kind is not known.
 */
export function AiPersonalControl({
  personal,
  onPress,
}: {
  /** The conversation on screen (or about to be created) is a personal one. */
  readonly personal: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const label = t('ai.personal.control');

  if (personal) {
    // No banner is drawn for a personal chat. This empty, absolutely
    // placed marker takes no space and is not announced; it only lets the
    // screen's tests tell a personal chat from one whose kind is unknown.
    return <View testID="ai-personal-indicator" style={styles.marker} />;
  }

  return (
    <Pressable
      testID="ai-personal-optin"
      onPress={onPress}
      {...pressableA11y({
        label,
        hint: t('ai.personal.control.hint'),
      })}
      style={[
        styles.row,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.surface,
          columnGap: theme.space[2],
          paddingHorizontal: theme.space[3],
        },
      ]}
    >
      <Icon name="user" size={18} color="primary" />
      <View style={styles.grow}>
        <Text variant="bodySm" color="primary">
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  marker: { position: 'absolute' },
  row: {
    alignItems: 'center',
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 44,
    paddingVertical: 8,
  },
});
