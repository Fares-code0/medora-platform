import { Pressable, StyleSheet, View } from 'react-native';

import { pressableA11y } from '@/accessibility/a11y';
import { Icon, Text } from '@/components';
import { useTheme } from '@/theme';

/**
 * One full-width choice in a vertical, choose-one list: the booking flow's
 * times and visit reasons,
 * and the reschedule screen's times.
 *
 * Selection is carried by the border, the fill, a tick AND the accessibility
 * state, so it does not depend on colour. The label wraps rather than
 * truncating, so nothing is lost on a narrow screen or at large text sizes.
 */
export function OptionRow({
  label,
  accessibilityLabel,
  selected,
  disabled = false,
  onPress,
  testID,
}: {
  label: string;
  accessibilityLabel?: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      {...pressableA11y({
        label: accessibilityLabel ?? label,
        role: 'radio',
        selected,
        disabled,
      })}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: theme.space[12],
          columnGap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[2],
          borderRadius: theme.radius.control,
          borderColor: selected && !disabled ? theme.colors.primary : theme.colors.border,
          backgroundColor: disabled
            ? theme.colors.surfaceSunken
            : selected
              ? theme.colors.primarySubtle
              : pressed
                ? theme.colors.surfaceSunken
                : theme.colors.surface,
        },
      ]}
    >
      <Text
        variant={selected ? 'bodyStrong' : 'body'}
        color={disabled ? 'textDisabled' : selected ? 'primary' : 'textPrimary'}
        style={styles.label}
      >
        {label}
      </Text>
      <View
        style={[
          styles.mark,
          {
            borderColor: disabled
              ? theme.colors.border
              : selected
                ? theme.colors.primary
                : theme.colors.borderStrong,
          },
        ]}
      >
        {selected ? (
          <Icon name="check" size={14} color={disabled ? 'textDisabled' : 'primary'} />
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  label: { flex: 1 },
  mark: {
    alignItems: 'center',
    borderRadius: 11,
    borderWidth: 2,
    height: 22,
    justifyContent: 'center',
    minWidth: 22,
  },
  row: { alignItems: 'center', borderWidth: 1, flexDirection: 'row' },
});
