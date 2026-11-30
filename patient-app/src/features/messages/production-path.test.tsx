import fs from 'node:fs';
import path from 'node:path';

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { screen, waitFor } from '@testing-library/react-native';

import { EndpointNotImplementedError, selectImplementation } from '@/api/seam';
import { catalogues } from '@/i18n/messages';
import type { MessagesStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import { MessagesScreen } from './screens/MessagesScreen';
import { messagingService } from './service';

/**
 * Messaging stays blocked (owner decision, 2026-11-26): a build that is not a
 * mock build must refuse every method by name and serve no thread.
 */
describe('messages in a production build', () => {
  it('selects the http side, never the fixture threads, when mocks are off', () => {
    expect(selectImplementation(false, { fixture: 'fixture', http: 'http' })).toBe('http');
  });

  it('passes unavailableService as that http side', () => {
    const source = fs.readFileSync(path.join(__dirname, 'service.ts'), 'utf8');
    expect(source).toMatch(/http:\s*unavailableService<MessagingService>/);
  });
});

/**
 * What a patient sees on the Messages tab in that build (PR #99 residual).
 * Whether the tab should be shown at all is a product decision that is not
 * made here; this pins only that the refusal is translated, carries no raw
 * key and no English, and is one spoken, live element.
 */
describe('the Messages tab while messaging is unavailable', () => {
  afterEach(() => jest.restoreAllMocks());

  function renderRefused(locale: 'en' | 'ar') {
    jest
      .spyOn(messagingService, 'listConversations')
      .mockRejectedValue(new EndpointNotImplementedError('AD-1 / BE-13', 'capability.messages'));
    const props = {
      navigation: { navigate: jest.fn() },
      route: { key: 'k', name: 'MessagesRoot' },
    } as unknown as NativeStackScreenProps<MessagesStackParamList, 'MessagesRoot'>;
    return renderWithProviders(<MessagesScreen {...props} />, { locale });
  }

  it('reads entirely in Arabic, with no raw key and no English', async () => {
    renderRefused('ar');
    const ar = catalogues.ar;
    const body = ar['state.error.unavailable.body'].replace(
      '{capability}',
      ar['capability.messages'],
    );

    expect(await screen.findByText(ar['state.error.unavailable.title'])).toBeTruthy();
    expect(screen.getByText(body)).toBeTruthy();
    expect(screen.queryByText(/Not available yet|capability\.|state\.error/)).toBeNull();
  });

  it('is one accessible, polite live region that says title and body together', async () => {
    renderRefused('en');
    const en = catalogues.en;
    const title = en['state.error.unavailable.title'];
    const body = en['state.error.unavailable.body'].replace(
      '{capability}',
      en['capability.messages'],
    );

    const spoken = `${title}. ${body}`;
    await waitFor(() => expect(screen.getByLabelText(spoken)).toBeTruthy());
    const region = screen.getByLabelText(spoken);
    expect(region.props.accessible).toBe(true);
    expect(region.props.accessibilityLiveRegion).toBe('polite');
  });
});
