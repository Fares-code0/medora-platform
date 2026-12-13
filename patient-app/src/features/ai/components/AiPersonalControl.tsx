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
 * - **On** (a personal chat): the same row as a non-interactive sign
 *   (text role, no button semantics). It is the persistent indicator that
 *   this conversation uses the patient's records, so it is never scrolled
 *   away and never needs to be found.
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
  const label = t(personal ? 'ai.personal.indicator' : 'ai.personal.control');

  if (personal) {
    // A sign, not a control: plain text for a screen reader, never a
    // dimmed button.
    return (
      <View
        testID="ai-personal-indicator"
        accessible
        accessibilityRole="text"
        accessibilityLabel={label}
        style={[
          styles.row,
          {
            backgroundColor: theme.colors.infoSubtle,
            borderColor: theme.colors.info,
            borderRadius: theme.radius.surface,
            columnGap: theme.space[2],
            paddingHorizontal: theme.space[3],
          },
        ]}
      >
        <Icon name="user" size={18} color="info" />
        <View style={styles.grow}>
          <Text variant="bodySm" color="info">
            {label}
          </Text>
        </View>
      </View>
    );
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
  row: {
    alignItems: 'center',
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 44,
    paddingVertical: 8,
  },
});
