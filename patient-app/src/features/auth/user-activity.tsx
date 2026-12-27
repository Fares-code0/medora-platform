import type { ReactNode } from 'react';

import { StyleSheet, View } from 'react-native';

/**
 * When the patient last used the app — the idle limit's only input.
 *
 * After 60 minutes without use the session ends (`lock-policy.ts`), and the
 * server refuses it by itself (`POST /me/sessions/activity`). A refetch, a
 * token refresh or a timer is the app's doing and never counts.
 *
 * One time in memory: not which control was touched, and nothing stored.
 */
let lastUsedAt = Date.now();

/** Told of each use at once, with the time of the one before it. */
type UseListener = (previous: number) => void;
let listener: UseListener | null = null;

export function setUseListener(next: UseListener | null): void {
  listener = next;
}

export function noteUserActivity(): void {
  const previous = lastUsedAt;
  lastUsedAt = Date.now();
  listener?.(previous);
}

export function lastUserActivity(): number {
  return lastUsedAt;
}

/**
 * Sees every touch on its way to what was touched, and takes none.
 *
 * A TalkBack double tap is not a touch: Android sends the control a click and
 * no responder event, so without `onClickCapture` a patient using a screen
 * reader never counted as using the app and was signed out in the middle of it.
 */
export function UserActivityCapture({ children }: { readonly children: ReactNode }) {
  return (
    <View
      style={styles.fill}
      testID="user-activity-capture"
      onStartShouldSetResponderCapture={() => {
        noteUserActivity();
        return false;
      }}
      onClickCapture={noteUserActivity}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
