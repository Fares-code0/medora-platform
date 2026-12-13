import {
  NavigationContainer,
  createNavigationContainerRef,
  type NavigationState,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import type { HomeStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import type { AiConversation, AiConversationSummary } from './model/types';
import { AiChatScreen } from './screens/AiChatScreen';
import { AiConversationsScreen } from './screens/AiConversationsScreen';
import { aiService } from './service';

/**
 * History re-aims the chat; it does not stack another one.
 *
 * Mounted in a real native stack, because the defect lived in the stack
 * itself: since React Navigation 7, `navigate('AiChat', …)` from History
 * PUSHES a new `AiChat` each time, so the stack grew and the chat
 * underneath stayed mounted, still polling for its reply.
 */

const Stack = createNativeStackNavigator<HomeStackParamList>();
const navigation = createNavigationContainerRef<HomeStackParamList>();

function HomeRoot() {
  return <RNText testID="home-root">home</RNText>;
}

function renderStack() {
  return renderWithProviders(
    <NavigationContainer ref={navigation}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="HomeRoot" component={HomeRoot} />
        <Stack.Screen name="AiConversations" component={AiConversationsScreen} />
        <Stack.Screen name="AiChat" component={AiChatScreen} />
      </Stack.Navigator>
    </NavigationContainer>,
  );
}

const names = (state: NavigationState | undefined) => (state?.routes ?? []).map((r) => r.name);
const stackNames = () => names(navigation.getRootState());

const row = (
  id: string,
  updatedAt: string,
  title: string,
  mode: 'general' | 'personal' = 'general',
): AiConversationSummary => ({ id, mode, title, createdAt: updatedAt, updatedAt });

const asked = (id: string, body: string) =>
  ({ id: `${id}-q`, author: 'patient', body, at: '2026-11-05T00:00:00Z' }) as const;

const detailOf = (
  id: string,
  messages: AiConversation['messages'],
  mode: 'general' | 'personal' = 'general',
): AiConversation => ({ ...row(id, '2026-11-05T00:00:00Z', id, mode), messages });

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('opening conversations from History', () => {
  it('leaves exactly one chat in the stack and shows the chosen conversation', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([
        row('one', '2026-11-02T00:00:00Z', 'First thread'),
        row('two', '2026-11-01T00:00:00Z', 'Second thread', 'personal'),
      ]);
    const get = jest
      .spyOn(aiService, 'getConversation')
      .mockImplementation((id) =>
        Promise.resolve(
          id === 'one'
            ? detailOf('one', [asked('one', 'Question one')])
            : detailOf('two', [asked('two', 'Question two')], 'personal'),
        ),
      );
    renderStack();
    await screen.findByTestId('home-root');

    // Home → chat (resumes the most recent) → History.
    await act(async () => {
      navigation.navigate('AiChat');
    });
    expect(await screen.findByText('Question one')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat', 'AiConversations']);

    // First pick: the personal one, which says so.
    fireEvent.press(await screen.findByTestId('ai-conversation-two'));
    expect(await screen.findByText('Question two')).toBeTruthy();
    expect(await screen.findByTestId('ai-personal-indicator')).toBeTruthy();
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);

    // And again, a second time in a row.
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    fireEvent.press(await screen.findByTestId('ai-conversation-one'));
    await waitFor(() => expect(screen.getByText('Question one')).toBeTruthy());
    expect(screen.queryByText('Question two')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('ai-personal-indicator')).toBeNull());
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);
    expect(get).toHaveBeenCalledWith('two');
  });

  it('starts an empty chat from "New conversation", and can pick the same thread afterwards', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([row('one', '2026-11-02T00:00:00Z', 'First thread')]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detailOf('one', [asked('one', 'Question one')]));
    renderStack();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('AiChat');
    });
    expect(await screen.findByText('Question one')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    fireEvent.press(await screen.findByTestId('ai-new-conversation'));
    await screen.findByTestId('ai-chat-empty');
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);

    // New chat inside the chat, then History → the same thread as before.
    fireEvent.press(screen.getByTestId('ai-new-chat'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    fireEvent.press(await screen.findByTestId('ai-conversation-one'));
    expect(await screen.findByText('Question one')).toBeTruthy();
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);
  });

  it('"New conversation" starts an empty GENERAL chat even after a fresh chat has been used', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const create = jest.spyOn(aiService, 'createConversation').mockResolvedValue({
      id: 'c2',
      mode: 'general',
      title: null,
      createdAt: '2026-11-06T00:00:00Z',
      updatedAt: '2026-11-06T00:00:00Z',
    });
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      yield { type: 'delta', text: 'First reply.' } as const;
      yield {
        type: 'done',
        messageId: 'm1',
        status: 'COMPLETE',
        error: null,
        escalated: false,
      } as const;
    });
    renderStack();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('AiChat');
    });
    await screen.findByTestId('ai-chat-empty');

    // New chat (params become { fresh: true }), then use it: C2 is created.
    fireEvent.press(screen.getByTestId('ai-new-chat'));
    await screen.findByTestId('ai-chat-empty');
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'Hello there');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    expect(await screen.findByText('First reply.')).toBeTruthy();
    expect(create).toHaveBeenCalledWith('general');

    // History → New conversation: popTo with fresh params that look the
    // same as before must still leave C2 behind.
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    fireEvent.press(await screen.findByTestId('ai-new-conversation'));
    await screen.findByTestId('ai-chat-empty');
    expect(screen.queryByText('First reply.')).toBeNull();
    expect(screen.queryByText('Hello there')).toBeNull();
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);

    // And what is typed into it is a new general conversation.
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'Another one');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenLastCalledWith('general');
  });

  it('keeps a single chat in the stack when the personal opt-in starts a new conversation', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const create = jest.spyOn(aiService, 'createConversation').mockResolvedValue({
      id: 'p1',
      mode: 'personal',
      title: null,
      createdAt: '2026-11-06T00:00:00Z',
      updatedAt: '2026-11-06T00:00:00Z',
    });
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      yield { type: 'delta', text: 'Personal reply.' } as const;
      yield {
        type: 'done',
        messageId: 'm1',
        status: 'COMPLETE',
        error: null,
        escalated: false,
      } as const;
    });
    renderStack();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('AiChat');
    });
    await screen.findByTestId('ai-chat-empty');

    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    fireEvent.press(await screen.findByTestId('ai-personal-confirm-confirm'));
    await screen.findByTestId('ai-personal-indicator');
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'When is my visit?');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    expect(await screen.findByText('Personal reply.')).toBeTruthy();
    expect(create).toHaveBeenCalledWith('personal');
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);

    // History → New conversation is general again, not personal.
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    fireEvent.press(await screen.findByTestId('ai-new-conversation'));
    await screen.findByTestId('ai-chat-empty');
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(screen.queryByText('Personal reply.')).toBeNull();
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);
  });

  it('shows a personal conversation as personal as soon as History opens it, before it is read', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([
        row('one', '2026-11-02T00:00:00Z', 'First thread'),
        row('two', '2026-11-01T00:00:00Z', 'Second thread', 'personal'),
      ]);
    let release: (value: AiConversation) => void = () => undefined;
    jest.spyOn(aiService, 'getConversation').mockImplementation((id) =>
      id === 'one'
        ? Promise.resolve(detailOf('one', [asked('one', 'Question one')]))
        : new Promise((resolve) => {
            release = resolve;
          }),
    );
    renderStack();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('AiChat');
    });
    expect(await screen.findByText('Question one')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });

    fireEvent.press(await screen.findByTestId('ai-conversation-two'));

    expect(await screen.findByTestId('ai-personal-indicator')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(false);
    await act(async () => {
      release(detailOf('two', [asked('two', 'Question two')], 'personal'));
    });
    expect(await screen.findByText('Question two')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(true);
    expect(stackNames()).toEqual(['HomeRoot', 'AiChat']);
  });

  it('stops polling the first conversation once another one is opened', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([
        row('one', '2026-11-02T00:00:00Z', 'First thread'),
        row('two', '2026-11-01T00:00:00Z', 'Second thread'),
      ]);
    const pending = {
      id: 'one-a',
      author: 'assistant',
      body: '',
      at: '2026-11-05T00:00:01Z',
      pending: true,
    } as const;
    const get = jest
      .spyOn(aiService, 'getConversation')
      .mockImplementation((id) =>
        Promise.resolve(
          id === 'one'
            ? detailOf('one', [asked('one', 'Question one'), pending])
            : detailOf('two', [asked('two', 'Question two')]),
        ),
      );
    renderStack();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('AiChat');
    });
    await screen.findByTestId('ai-typing');
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    await waitFor(() => expect(get.mock.calls.filter(([id]) => id === 'one').length).toBe(2));

    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-history'));
    });
    fireEvent.press(await screen.findByTestId('ai-conversation-two'));
    expect(await screen.findByText('Question two')).toBeTruthy();
    const readsOfOne = get.mock.calls.filter(([id]) => id === 'one').length;

    await act(async () => {
      jest.advanceTimersByTime(20_000);
    });
    expect(get.mock.calls.filter(([id]) => id === 'one').length).toBe(readsOfOne);
    expect(screen.queryByTestId('ai-typing')).toBeNull();
  });
});
