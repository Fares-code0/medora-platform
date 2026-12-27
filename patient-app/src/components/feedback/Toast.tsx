import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { Animated, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { announce } from '@/accessibility/a11y';
import { useReducedMotion } from '@/accessibility/useReducedMotion';
import { useTheme } from '@/theme';
import type { ColorToken } from '@/theme/tokens';

import { Icon, type IconName } from '../Icon';
import { Text } from '../Text';

/**
 * Transient confirmation.
 *
 * A toast is for an outcome the patient does not need to act on — "Saved",
 * "Copied". Anything that needs a decision is a `ConfirmSheet`, and
 * anything that failed in a way the patient must fix is an inline error
 * on the field, not a message that disappears after four seconds.
 *
 * Every toast is also announced to assistive technology (checklist S-07).
 * A confirmation only a sighted user receives is not a confirmation.
 *
 * Up to three stack, newest nearest the thumb, so a second outcome does not
 * erase one that was never read. They sit above the tab bar, which reports
 * its height through `useToastClearance`; an error, and anything with a
 * second line, stays twice as long.
 *
 * PHI never goes in one: a toast renders over whatever is on screen and
 * can be caught by a screenshot or an app-switcher preview.
 */

export type ToastTone = 'success' | 'error' | 'info';

interface ToastMessage {
  readonly id: number;
  readonly text: string;
  readonly detail: string | undefined;
  readonly tone: ToastTone;
}

export interface ToastOptions {
  /** A second line. The announcement is then this line, which says it in full. */
  readonly detail?: string;
}

interface ToastContextValue {
  show: (text: string, tone?: ToastTone, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);
const ToastClearanceContext = createContext<(clearance: number) => void>(() => undefined);

const TONE: Record<ToastTone, { icon: IconName; color: ColorToken; background: ColorToken }> = {
  success: { icon: 'checkCircle', color: 'success', background: 'successSubtle' },
  error: { icon: 'alertCircle', color: 'error', background: 'errorSubtle' },
  info: { icon: 'info', color: 'info', background: 'infoSubtle' },
};

const VISIBLE_MS = 4000;
const LONG_VISIBLE_MS = 8000;
const MAX_VISIBLE = 3;

export function ToastProvider({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [messages, setMessages] = useState<readonly ToastMessage[]>([]);
  const [clearance, setClearance] = useState(0);
  const nextId = useRef(0);

  const show = useCallback(
    (text: string, tone: ToastTone = 'info', { detail }: ToastOptions = {}) => {
      nextId.current += 1;
      const message = { id: nextId.current, text, detail, tone };
      // The same words again restart the clock rather than stacking a copy.
      setMessages((current) =>
        [...current.filter((other) => other.text !== text), message].slice(-MAX_VISIBLE),
      );
      announce(detail ?? text);
    },
    [],
  );

  const dismiss = useCallback((id: number) => {
    setMessages((current) => current.filter((message) => message.id !== id));
  }, []);

  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      <ToastClearanceContext.Provider value={setClearance}>
        {children}
        {messages.length === 0 ? null : (
          <View
            pointerEvents="none"
            testID="toast"
            style={[
              styles.host,
              {
                bottom: insets.bottom + clearance + theme.space[3],
                paddingHorizontal: theme.screenGutter,
                rowGap: theme.space[2],
              },
            ]}
          >
            {messages.map((message) => (
              <ToastCard key={message.id} message={message} onExpire={dismiss} />
            ))}
          </View>
        )}
      </ToastClearanceContext.Provider>
    </ToastContext.Provider>
  );
}

function ToastCard({
  message,
  onExpire,
}: {
  message: ToastMessage;
  onExpire: (id: number) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const entrance = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  const { id, tone, text, detail } = message;

  useEffect(() => {
    const long = tone === 'error' || detail !== undefined;
    const timer = setTimeout(() => onExpire(id), long ? LONG_VISIBLE_MS : VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [id, tone, detail, onExpire]);

  useEffect(() => {
    if (reduced) {
      entrance.setValue(1);
      return;
    }
    const animation = Animated.timing(entrance, {
      toValue: 1,
      duration: theme.duration.moderate,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [entrance, reduced, theme.duration.moderate]);

  // The wrapper is opaque: in dark mode the tint is translucent, and the page
  // behind would show through the words. Only the icon scales in; the words
  // are legible from the first frame.
  return (
    <View
      style={[
        styles.card,
        theme.elevation.popover,
        {
          backgroundColor: theme.colors.surfaceOverlay,
          borderColor: theme.colors[TONE[tone].color],
          borderRadius: theme.radius.surface,
        },
      ]}
    >
      <View
        style={[
          styles.row,
          {
            backgroundColor: theme.colors[TONE[tone].background],
            borderRadius: theme.radius.surface - 1,
            columnGap: theme.space[3],
            padding: theme.space[3],
          },
        ]}
      >
        <Animated.View
          style={{
            transform: [
              { scale: entrance.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) },
            ],
          }}
        >
          <Icon name={TONE[tone].icon} size={20} color={TONE[tone].color} />
        </Animated.View>
        <View style={styles.grow}>
          <Text variant={detail === undefined ? 'bodySm' : 'label'} color={TONE[tone].color}>
            {text}
          </Text>
          {detail === undefined ? null : (
            <Text variant="bodySm" color="textSecondary">
              {detail}
            </Text>
          )}
        </View>
      </View>
    </View>
  );
}

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast must be used inside <ToastProvider>.');
  return value;
}

/**
 * Reports how much of the bottom of the screen the shell's floating bar
 * covers, so toasts stand above it. Zero again when the shell unmounts.
 */
export function useToastClearance(clearance: number): void {
  const setClearance = useContext(ToastClearanceContext);
  useEffect(() => {
    setClearance(clearance);
    return () => setClearance(0);
  }, [clearance, setClearance]);
}

const styles = StyleSheet.create({
  card: { borderWidth: 1 },
  grow: { flex: 1 },
  host: { left: 0, position: 'absolute', right: 0 },
  row: { alignItems: 'center', flexDirection: 'row' },
});
