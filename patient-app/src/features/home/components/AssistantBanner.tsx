import Feather from '@expo/vector-icons/Feather';
import { I18nManager, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { decorative, pressableA11y } from '@/accessibility/a11y';
import { Text } from '@/components';
import { AiLauncherDisc } from '@/components/brand/MedoraAiGlass';
import { resolveGlyph } from '@/components/Icon';
import { env } from '@/configs/env';
import { useT, type MessageKey } from '@/i18n';
import { radius, useTheme } from '@/theme';
import { AI_LAUNCHER_DISC, AI_LAUNCHER_INK } from '@/theme/ai-launcher-tokens';

/** The banner's own shape: rounder than a card, so it never reads as one. */
const BANNER_RADIUS = radius.surface;

const TOPICS: readonly MessageKey[] = [
  'home.assistant.topic.general',
  'home.assistant.topic.appointments',
  'home.assistant.topic.tests',
  'home.assistant.topic.insurance',
];

/**
 * The assistant's door on Home.
 *
 * ── Why it looks like nothing else on the screen ─────────────────────
 * It wears the website's Medora AI launcher surface: the radial blue
 * gradient, border, inner/outer shadow and glass sheen of
 * `button.medora-ai-launcher` (`MedoraAiLauncher.css`), copied from
 * `ai-launcher-tokens.ts`. The palette is fixed in light and dark, as on
 * the website, so it never takes `primary`, `secondary` or `accent` from
 * the theme, and every piece of text on it is fixed white
 * (`AI_LAUNCHER_INK`) rather than a theme token that would invert.
 *
 * The gradient is RN 0.88's own `backgroundImage`, so no dependency was
 * added for it; the solid `backgroundColor` underneath is what a renderer
 * without gradient support paints instead. Chips, the tag and the call to
 * action are outlined in the launcher's own glass border colour with no
 * fill of their own: a white veil under them lightens the blue enough to
 * drop white 12pt text below 4.5:1 (3.2:1 at the gradient's lightest
 * stop), while text straight on the gradient stays at 4.66:1 or better.
 *
 * ── What it may say ──────────────────────────────────────────────────
 * The honesty rules on Home's assistant entry are unchanged
 * (`home-screen.test.tsx`): no "ask me anything", no "coming soon", no
 * status dot, nothing that claims an assistant is switched on. Unless the
 * build says a provider is connected (`env.assistantEnabled`), the text and
 * the call to action say that it is not available yet. The topic chips are the
 * four things Medora AI is documented to cover (ADR-050), and
 * "health records" is deliberately not one of them.
 *
 * The whole banner is ONE control. The call-to-action pill is drawn, not
 * a second button: two targets that go to the same place are one more
 * stop for a screen reader and nothing more for anybody else.
 */
export function AssistantBanner({
  onPress,
  testID,
  style,
}: {
  readonly onPress: () => void;
  readonly testID?: string;
  readonly style?: ViewStyle;
}) {
  const theme = useTheme();
  const t = useT();
  const title = t('ai.home.title');
  const body = t(env.assistantEnabled ? 'ai.home.entry' : 'home.assistant.unavailable');

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      {...pressableA11y({
        label: t('home.assistant.a11y', { title, body }),
        hint: t('ai.home.entry.hint'),
      })}
      style={({ pressed }) => [
        styles.banner,
        {
          backgroundColor: AI_LAUNCHER_DISC.fallback,
          backgroundImage: AI_LAUNCHER_DISC.background,
          borderColor: AI_LAUNCHER_DISC.border,
          boxShadow: AI_LAUNCHER_DISC.boxShadow,
          padding: theme.space[5],
          rowGap: theme.space[3],
          opacity: pressed ? 0.92 : 1,
          transform: [{ scale: pressed ? 0.985 : 1 }],
        },
        style,
      ]}
    >
      {/* `::before` of the website launcher: glass sheen across the upper half. */}
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={[styles.sheen, { backgroundImage: AI_LAUNCHER_DISC.sheen }]}
      />

      <View style={[styles.row, { columnGap: theme.space[3] }]}>
        <AiLauncherDisc size={44} />
        <View style={styles.grow}>
          <Text variant="h2" style={styles.ink}>
            {title}
          </Text>
        </View>
        <View style={[styles.tag, styles.glass, { paddingHorizontal: theme.space[2] }]}>
          <Text variant="caption" style={styles.ink}>
            {t('home.assistant.tag')}
          </Text>
        </View>
      </View>

      <Text variant="bodySm" style={styles.ink}>
        {body}
      </Text>

      <View style={[styles.chips, { columnGap: theme.space[2], rowGap: theme.space[2] }]}>
        {TOPICS.map((key) => (
          <View
            key={key}
            style={[styles.chip, styles.glass, { paddingHorizontal: theme.space[3] }]}
          >
            <Text variant="caption" style={styles.ink}>
              {t(key)}
            </Text>
          </View>
        ))}
      </View>

      <View
        style={[
          styles.cta,
          styles.glass,
          {
            columnGap: theme.space[2],
            paddingHorizontal: theme.space[4],
          },
        ]}
      >
        <Feather name="message-circle" size={18} color={AI_LAUNCHER_INK} {...decorative} />
        <Text variant="label" style={styles.ink}>
          {t(env.assistantEnabled ? 'home.assistant.cta' : 'home.assistant.cta.unavailable')}
        </Text>
        <Feather
          name={resolveGlyph('forward', I18nManager.isRTL) as keyof typeof Feather.glyphMap}
          size={16}
          color={AI_LAUNCHER_INK}
          {...decorative}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: BANNER_RADIUS, borderWidth: 1, overflow: 'hidden' },
  chip: { borderRadius: radius.pill, paddingVertical: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap' },
  cta: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: radius.inset,
    flexDirection: 'row',
    minHeight: 44,
  },
  glass: {
    borderColor: AI_LAUNCHER_DISC.border,
    borderWidth: 1,
  },
  grow: { flex: 1 },
  ink: { color: AI_LAUNCHER_INK },
  row: { alignItems: 'center', flexDirection: 'row' },
  sheen: { end: 0, height: '50%', position: 'absolute', start: 0, top: 0 },
  tag: { borderRadius: radius.mark, paddingVertical: 2 },
});
