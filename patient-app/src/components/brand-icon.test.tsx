import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { StyleSheet } from 'react-native';

import { AiMessageBubble } from '@/features/ai/components/AiMessageBubble';
import { WelcomeScreen } from '@/features/auth/screens/WelcomeScreen';
import type { AuthStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';
import { darkColors, lightColors } from '@/theme/tokens';

import { Icon } from './Icon';

/**
 * The Medora brand glyph — the official `d·o` symbol — in the patient app.
 * It names Medora and the Medora AI assistant; functional icons stay Feather.
 */

// A decorative icon is hidden from assistive tech by design; find it anyway.
const HIDDEN = { includeHiddenElements: true } as const;

describe('Icon name="medora"', () => {
  it('draws the brand mark in a square box, tinted with the colour token', () => {
    const { getByTestId } = renderWithProviders(<Icon name="medora" size={26} color="primary" />);
    const style = StyleSheet.flatten(getByTestId('icon-medora', HIDDEN).props.style);

    expect(style).toMatchObject({ width: 26, height: 26, tintColor: lightColors.primary });
    expect(getByTestId('icon-medora', HIDDEN).props.resizeMode).toBe('contain');
  });

  it('follows the theme, so it stays legible on a dark ground', () => {
    const { getByTestId } = renderWithProviders(<Icon name="medora" color="primary" />, {
      mode: 'dark',
    });

    expect(StyleSheet.flatten(getByTestId('icon-medora', HIDDEN).props.style).tintColor).toBe(
      darkColors.primary,
    );
  });

  it('is decorative unless it is the sole carrier of its meaning', () => {
    const { getByTestId, rerender } = renderWithProviders(<Icon name="medora" />);
    expect(getByTestId('icon-medora', HIDDEN).props.accessible).toBe(false);

    rerender(<Icon name="medora" label="Medora" />);
    expect(getByTestId('icon-medora', HIDDEN).props.accessibilityLabel).toBe('Medora');
  });
});

describe('where the brand glyph replaced a stand-in', () => {
  it('heads the welcome screen with the Medora mark, not a heart', () => {
    const props = {
      navigation: { navigate: jest.fn(), replace: jest.fn(), goBack: jest.fn() },
      route: { key: 'Welcome-1', name: 'Welcome', params: undefined },
    } as unknown as NativeStackScreenProps<AuthStackParamList, 'Welcome'>;
    const { getByTestId } = renderWithProviders(<WelcomeScreen {...props} />);

    expect(getByTestId('icon-medora', HIDDEN)).toBeTruthy();
  });

  it('signs an assistant turn with the Medora mark, and a patient turn with none', () => {
    const turn = (author: 'patient' | 'assistant') => ({
      id: `m-${author}`,
      author,
      body: 'Hello',
      at: '2026-12-06T10:00:00.000Z',
    });
    const assistant = renderWithProviders(<AiMessageBubble message={turn('assistant')} />);
    expect(assistant.getByTestId('icon-medora', HIDDEN)).toBeTruthy();

    const patient = renderWithProviders(<AiMessageBubble message={turn('patient')} />);
    expect(patient.queryByTestId('icon-medora', HIDDEN)).toBeNull();
  });
});
