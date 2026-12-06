import { View } from 'react-native';

import { Button, Card, ConfirmSheet, Text } from '@/components';
import { useT, type MessageKey } from '@/i18n';
import { useTheme } from '@/theme';

import { openSettings } from './location';
import type { Nearby, NearbyStatus } from './useNearby';

/**
 * The Nearby control and every state it can be in.
 *
 * The comparison never depends on it: each message below says what the
 * patient can still do, and the list above keeps working whatever this
 * panel shows.
 */
const MESSAGE: Partial<Record<NearbyStatus, MessageKey>> = {
  checking: 'compare.nearby.checking',
  locating: 'compare.nearby.locating',
  on: 'compare.nearby.on',
  denied: 'compare.nearby.denied',
  blocked: 'compare.nearby.blocked',
  servicesOff: 'compare.nearby.servicesOff',
  unavailable: 'compare.nearby.unavailable',
};

export function NearbyPanel({ nearby }: { readonly nearby: Nearby }) {
  const theme = useTheme();
  const t = useT();
  const { status } = nearby;
  const message = MESSAGE[status];
  const busy = status === 'checking' || status === 'locating';
  const problem =
    status === 'denied' ||
    status === 'blocked' ||
    status === 'servicesOff' ||
    status === 'unavailable';

  return (
    <View style={{ rowGap: theme.space[2] }} testID="compare-nearby-panel">
      {status === 'on' || busy ? (
        // Also while checking or locating, so a lookup can be cancelled;
        // a late fix after Stop is discarded by `useNearby`.
        <Button
          testID="compare-nearby-off"
          label={t('compare.nearby.turnOff')}
          hint={t('compare.nearby.turnOff.hint')}
          tone="secondary"
          icon="x"
          onPress={nearby.stop}
        />
      ) : (
        <Button
          testID="compare-nearby"
          label={problem ? t('compare.nearby.retry') : t('compare.nearby.action')}
          hint={t('compare.nearby.hint')}
          tone="secondary"
          icon="mapPin"
          onPress={nearby.start}
        />
      )}
      {status === 'blocked' ? (
        // The OS will not show its dialog again. The retry above only
        // READS the permission, for a patient back from Settings.
        <Button
          testID="compare-nearby-settings"
          label={t('compare.nearby.openSettings')}
          tone="secondary"
          icon="settings"
          onPress={() => void openSettings()}
        />
      ) : null}

      {message === undefined ? null : (
        <Card tone={problem ? 'sunken' : 'default'} testID={`compare-nearby-${status}`}>
          <Text
            variant="bodySm"
            color={problem ? 'textPrimary' : 'textSecondary'}
            accessibilityLiveRegion="polite"
          >
            {t(message)}
          </Text>
        </Card>
      )}

      {/* The explanation comes BEFORE the OS dialog, and "Not now" leaves
          everything else as it was. */}
      <ConfirmSheet
        testID="compare-nearby-explain"
        visible={status === 'explaining'}
        title={t('compare.nearby.explain.title')}
        detail={t('compare.nearby.explain.body')}
        confirmLabel={t('compare.nearby.explain.continue')}
        cancelLabel={t('compare.nearby.explain.notNow')}
        onConfirm={nearby.confirmExplanation}
        onCancel={nearby.dismissExplanation}
      />
    </View>
  );
}
