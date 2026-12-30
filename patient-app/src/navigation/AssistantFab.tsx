import { StyleSheet, View } from 'react-native';

import { AiLauncherSphere } from '@/components/brand/MedoraAiGlass';
import { env } from '@/configs/env';
import { useT } from '@/i18n';
import { useTheme } from '@/theme';
import { AI_LAUNCHER_SPHERE } from '@/theme/ai-launcher-tokens';

/** The website's mobile sphere: a circle, nothing else in the app is this shape. */
export const ASSISTANT_FAB_SIZE = AI_LAUNCHER_SPHERE.size;

/** The gap between the button and the top of the tab bar. */
export const ASSISTANT_FAB_GAP = 12;

/**
 * How much bottom padding a screen needs for its last row to scroll clear
 * of the button (`ScreenBottomClearanceContext`).
 */
export const ASSISTANT_FAB_CLEARANCE = ASSISTANT_FAB_SIZE + ASSISTANT_FAB_GAP;

/**
 * Screens the button is NOT shown on, by route name.
 *
 * - The assistant's own two screens (`AiChat`, `AiConversations`): a door
 *   to where you already are is noise, and on `AiChat` it would sit on
 *   top of the send button.
 * - `Thread`: a message composer occupies the same bottom corner.
 */
const HIDDEN_ON: ReadonlySet<string> = new Set(['AiConversations', 'AiChat', 'Thread']);

/** `undefined` is a stack's initial screen, which is never on the list. */
export function isAssistantFabHidden(focusedRouteName: string | undefined): boolean {
  return focusedRouteName !== undefined && HIDDEN_ON.has(focusedRouteName);
}

/**
 * The floating assistant button on every main tab.
 *
 * ── Where it goes ────────────────────────────────────────────────────
 * It opens Medora AI's chat (`HomeTab → AiChat`, no params), the same
 * place the Home banner opens: the most recently used conversation, or an
 * empty general chat when there is none. There is one assistant, so there
 * is nothing to choose first. The route lives in the Home stack, so Back
 * from it lands on Home, not on the tab the button was pressed from.
 *
 * ── Why it does not cover anything ───────────────────────────────────
 * It is anchored with `end`, so it sits in the trailing corner in both
 * English and Arabic, above the tab bar rather than on it. While it is
 * showing, `AppTabs` puts its footprint into `ScreenBottomClearanceContext`,
 * so every `Screen` and `PagedList` gains that much bottom padding and
 * its last row can always scroll out from underneath. It is hidden with
 * the keyboard, and on the screens in `HIDDEN_ON`.
 *
 * ── How it looks, and why ────────────────────────────────────────────
 * It is the website's own floating sphere (`AiLauncherSphere`, from
 * `AiSphere.css`): a fixed brand surface in light and dark, not a themed
 * one. Its only motion is the website's own 3px float, which
 * reduce-motion switches off.
 */
export function AssistantFab({
  bottom,
  onPress,
}: {
  /** Distance from the bottom of the shell to the button's bottom edge. */
  readonly bottom: number;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const t = useT();

  return (
    <View style={[styles.anchor, { bottom, end: theme.screenGutter }]}>
      <AiLauncherSphere
        testID="assistant-fab"
        onPress={onPress}
        accessibilityLabel={t('ai.home.title')}
        accessibilityHint={t(env.assistantEnabled ? 'ai.fab.hint' : 'ai.fab.hint.unavailable')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute' },
});
