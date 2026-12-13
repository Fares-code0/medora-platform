import { useState } from 'react';

import { Pressable, View } from 'react-native';

import { pressableA11y } from '@/accessibility/a11y';
import { Text } from '@/components';
import { consentDocuments, openConsentDocument } from '@/features/auth/consent';
import { useT } from '@/i18n';
import { useTheme } from '@/theme';

/**
 * A way to the published privacy policy from the personal opt-in
 * confirmation.
 *
 * It opens the operator's document through the same helpers the consent
 * screen uses and says nothing about what that document contains. With no
 * URL published it shows the honest unpublished sentence instead of a dead
 * link; if the page cannot be opened it says so. Pressing it never
 * confirms or cancels the sheet that hosts it.
 */
export function AiPrivacyLink() {
  const t = useT();
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const url = consentDocuments().find((document) => document.id === 'privacy')?.url ?? null;

  if (url === null) {
    return (
      <Text variant="caption" color="textTertiary" testID="ai-privacy-unpublished">
        {t('consent.unpublished')}
      </Text>
    );
  }

  return (
    <View style={{ rowGap: theme.space[1] }}>
      <Pressable
        testID="ai-privacy-link"
        onPress={() => {
          setFailed(false);
          void openConsentDocument(url).then((opened) => {
            if (!opened) setFailed(true);
          });
        }}
        {...pressableA11y({ label: t('consent.privacy.title'), role: 'link' })}
        style={{ minHeight: 44, justifyContent: 'center' }}
      >
        <Text variant="bodySm" color="primary" style={{ textDecorationLine: 'underline' }}>
          {t('consent.privacy.title')}
        </Text>
      </Pressable>
      {failed ? (
        <Text
          variant="caption"
          color="warning"
          accessibilityLiveRegion="polite"
          testID="ai-privacy-open-failed"
        >
          {t('consent.openFailed')}
        </Text>
      ) : null}
    </View>
  );
}
