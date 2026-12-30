import { Pressable, StyleSheet, View } from 'react-native';

import { pressableA11y } from '@/accessibility/a11y';
import { Text } from '@/components';
import { useTheme } from '@/theme';

const COLUMNS = 3;
const BORDER = 1;

export interface DayOption {
  /** Days from today; what `onSelect` is given. */
  readonly offset: number;
  readonly weekday: string;
  readonly date: string;
  /** The whole date, as a screen reader should say it. */
  readonly accessibilityLabel: string;
}

/**
 * The booking flow's days, as three equal columns of identical buttons.
 *
 * Every row is three equal shares of the width, whatever the labels say, and
 * a short last row is filled with empty cells so its buttons keep the same
 * width. The height is computed from the text styles, so it follows the OS
 * text size but is the same for every day. The weekday and the date have a
 * line each, and a long one shrinks inside its button instead of growing it.
 */
export function DayGrid({
  days,
  selected,
  onSelect,
  label,
}: {
  days: readonly DayOption[];
  selected: number;
  onSelect: (offset: number) => void;
  label: string;
}) {
  const theme = useTheme();
  const padding = theme.space[2];
  const height =
    (theme.typography.caption.lineHeight ?? 0) +
    (theme.typography.bodySm.lineHeight ?? 0) +
    padding * 2 +
    BORDER * 2;

  // Shared with the empty cells: padding and border count towards a share, so
  // a filler without them would leave its row's buttons wider than the rest.
  const box = { borderWidth: BORDER, paddingHorizontal: theme.space[1] };

  const rows: (DayOption | null)[][] = [];
  for (let start = 0; start < days.length; start += COLUMNS) {
    rows.push(Array.from({ length: COLUMNS }, (_, column) => days[start + column] ?? null));
  }

  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      testID="booking-days"
      style={{ rowGap: theme.space[2] }}
    >
      {rows.map((row, index) => (
        <View
          key={index}
          testID="booking-days-row"
          style={[styles.row, { columnGap: theme.space[2] }]}
        >
          {row.map((day, column) => {
            if (day === null)
              return (
                <View
                  key={`empty-${column}`}
                  testID="booking-days-empty"
                  style={[styles.cell, box]}
                />
              );
            const active = day.offset === selected;
            return (
              <Pressable
                key={day.offset}
                testID={`booking-day-${day.offset}`}
                onPress={() => onSelect(day.offset)}
                {...pressableA11y({
                  label: day.accessibilityLabel,
                  role: 'radio',
                  selected: active,
                })}
                style={({ pressed }) => [
                  styles.cell,
                  styles.day,
                  box,
                  {
                    height: Math.max(height, theme.minTouchTarget),
                    borderRadius: theme.radius.inset,
                    borderColor: active ? theme.colors.primary : theme.colors.border,
                    backgroundColor: active
                      ? theme.colors.primarySubtle
                      : pressed
                        ? theme.colors.surfaceSunken
                        : theme.colors.surface,
                  },
                ]}
              >
                <Text
                  variant="caption"
                  color={active ? 'primary' : 'textTertiary'}
                  align="center"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                  style={styles.line}
                >
                  {day.weekday}
                </Text>
                <Text
                  variant="bodySm"
                  color={active ? 'primary' : 'textPrimary'}
                  align="center"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                  style={active ? styles.lineActive : styles.line}
                >
                  {day.date}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  // `flexBasis: 0` and `minWidth: 0`: the share is of the row, never of the text.
  cell: { borderColor: 'transparent', flexBasis: 0, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  day: { alignItems: 'center', justifyContent: 'center' },
  line: { alignSelf: 'stretch' },
  lineActive: { alignSelf: 'stretch', fontWeight: '600' },
  row: { flexDirection: 'row' },
});
