import { NavigationContainer } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';

import { clearLinkedPhiCache, clearPhiCache } from '@/api/query-client';
import { aiService } from '@/features/ai/service';
import type { AppointmentDetail, BookableSlot } from '@/features/appointments/model/types';
import { RescheduleRequestScreen } from '@/features/appointments/screens/RescheduleRequestScreen';
import { appointmentService } from '@/features/appointments/service';
import type { AuthService, SignInResult } from '@/features/auth/model/types';
import { SessionProvider } from '@/features/auth/SessionProvider';
import { createTokenStorage } from '@/features/auth/storage';
import { messagingService } from '@/features/messages/service';
import { profileKeys } from '@/features/profile/keys';
import type { PatientProfile, ProfileField } from '@/features/profile/model/types';
import { EditProfileScreen } from '@/features/profile/screens/EditProfileScreen';
import { profileService } from '@/features/profile/service';
import { AppTabs } from '@/navigation/AppTabs';
import type { AppointmentsStackParamList } from '@/navigation/routes';
import { createInMemorySecureStore } from '@/storage/secure-store';
import { renderWithProviders } from '@/test/render';

import { clearAllDrafts, getDraft, setDraft } from './draft-store';

/**
 * Half-written text survives leaving a tab and coming back (owner decision,
 * 2026-12-12), in memory only (T-03).
 *
 * A tab pops to its root on blur, which unmounts the screen holding the
 * text. The four fields a patient can lose that way (an assistant message,
 * a thread message, a reschedule request, an edited profile) are kept in
 * `draft-store`, and every one of them is proved here through the real tab
 * shell rather than by remounting a screen by hand.
 */

const RootStack = createNativeStackNavigator();
const WAIT = { timeout: 10_000 };

const SIGNED_IN: SignInResult = {
  tokens: { accessToken: 'access-1', refreshToken: 'refresh-1' },
  identity: {
    subjectId: 'subject-1',
    role: 'patient',
    displayName: 'Sara Ahmed',
    email: 'sara@example.com',
    emailVerified: true,
  },
};

function renderShell() {
  const authService = {
    refresh: jest.fn(() => Promise.resolve(SIGNED_IN)),
    logout: jest.fn(() => Promise.resolve()),
  } as unknown as AuthService;
  return renderWithProviders(
    <SessionProvider
      authService={authService}
      tokenStorage={createTokenStorage(createInMemorySecureStore())}
    >
      <NavigationContainer>
        <RootStack.Navigator screenOptions={{ headerShown: false }}>
          <RootStack.Screen name="Tabs" component={AppTabs} />
        </RootStack.Navigator>
      </NavigationContainer>
    </SessionProvider>,
  );
}
type Shell = ReturnType<typeof renderShell>;

async function start() {
  const shell = renderShell();
  await waitFor(() => expect(shell.getByTestId('home-screen')).toBeTruthy(), WAIT);
  return shell;
}

async function pressTab(shell: Shell, label: string) {
  const matches = shell.getAllByText(label);
  await act(async () => {
    fireEvent.press(matches[matches.length - 1]);
  });
}

async function openTab(shell: Shell, label: string, testId: string) {
  await pressTab(shell, label);
  await waitFor(() => expect(shell.getByTestId(testId)).toBeTruthy(), WAIT);
}

async function press(shell: Shell, testId: string) {
  // Some controls (the assistant's "new conversation") only render once an
  // async answer has arrived, so wait for the control before pressing it.
  await waitFor(() => expect(shell.getByTestId(testId)).toBeTruthy(), WAIT);
  await act(async () => {
    fireEvent.press(shell.getByTestId(testId));
  });
}

async function see(shell: Shell, testId: string) {
  await waitFor(() => expect(shell.getByTestId(testId)).toBeTruthy(), WAIT);
}

async function gone(shell: Shell, testId: string) {
  await waitFor(() => expect(shell.queryByTestId(testId)).toBeNull(), WAIT);
}

async function type(shell: Shell, testId: string, text: string) {
  await act(async () => {
    fireEvent.changeText(shell.getByTestId(testId), text);
  });
}

/** Away to Home and back to `label`, whose stack pops to its root meanwhile. */
async function awayAndBack(shell: Shell, label: string, rootTestId: string) {
  await openTab(shell, 'Home', 'home-screen');
  await pressTab(shell, label);
  await see(shell, rootTestId);
}

beforeEach(clearAllDrafts);
afterEach(() => {
  clearAllDrafts();
  jest.restoreAllMocks();
});

describe('each draft survives a tab switch and the return', () => {
  it('the assistant composer', async () => {
    // The list answers, so "new conversation" is offered (it is not when the
    // assistant is unavailable or the account is not linked).
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'I have had a headache since Monday');

    await openTab(shell, 'Profile', 'profile-screen');
    await pressTab(shell, 'Home');
    await gone(shell, 'ai-chat-screen');
    expect(getDraft('ai:general:new')).toBe('I have had a headache since Monday');

    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');

    expect(shell.getByTestId('ai-composer-input').props.value).toBe(
      'I have had a headache since Monday',
    );
  });

  it('a thread reply', async () => {
    const shell = await start();
    await openTab(shell, 'Messages', 'messages-screen');
    await see(shell, 'conversation-CV-1');
    await press(shell, 'conversation-CV-1');
    await see(shell, 'thread-composer');
    await type(shell, 'thread-composer', 'Thank you, I will bring the diary');

    await awayAndBack(shell, 'Messages', 'messages-screen');
    await gone(shell, 'thread-screen');
    await press(shell, 'conversation-CV-1');
    await see(shell, 'thread-composer');

    expect(shell.getByTestId('thread-composer').props.value).toBe(
      'Thank you, I will bring the diary',
    );
  });

  it('a reschedule request: the note and the picked time', async () => {
    const shell = await start();
    await openTab(shell, 'Appointments', 'appointments-screen');
    await see(shell, 'appointment-card-APT-2001');
    await press(shell, 'appointment-card-APT-2001');
    await see(shell, 'appointment-reschedule');
    await press(shell, 'appointment-reschedule');
    await waitFor(
      () => expect(shell.getAllByTestId(/^reschedule-slot-/).length).toBeGreaterThan(0),
      WAIT,
    );
    const slot = shell.getAllByTestId(/^reschedule-slot-/)[0]!;
    const slotTestId = String(slot.props.testID);
    await act(async () => {
      fireEvent.press(slot);
    });
    await see(shell, 'reschedule-chosen');
    await type(shell, 'reschedule-note', 'Mornings suit me better');

    await awayAndBack(shell, 'Appointments', 'appointments-screen');
    await gone(shell, 'reschedule-screen');
    await press(shell, 'appointment-card-APT-2001');
    await see(shell, 'appointment-reschedule');
    await press(shell, 'appointment-reschedule');
    await see(shell, slotTestId);

    expect(shell.getByTestId('reschedule-note').props.value).toBe('Mornings suit me better');
    await see(shell, 'reschedule-chosen');
  });

  it('an edited profile', async () => {
    const shell = await start();
    await openTab(shell, 'Profile', 'profile-screen');
    await press(shell, 'profile-to-edit');
    await see(shell, 'edit-profile-phone');
    const original = String(shell.getByTestId('edit-profile-phone').props.value);
    await type(shell, 'edit-profile-phone', '+962791234567');

    await awayAndBack(shell, 'Profile', 'profile-screen');
    await gone(shell, 'edit-profile-screen');
    await press(shell, 'profile-to-edit');
    await see(shell, 'edit-profile-phone');

    expect(shell.getByTestId('edit-profile-phone').props.value).toBe('+962791234567');
    expect(original).not.toBe('+962791234567');
  });
});

describe('what empties a draft', () => {
  it('clearPhiCache (sign-out, a refused refresh, the background timeout) empties it', () => {
    setDraft('thread:CV-1', 'private words');
    setDraft('profile-edit', { phone: '1' });

    clearPhiCache(new QueryClient());

    expect(getDraft('thread:CV-1')).toBeUndefined();
    expect(getDraft('profile-edit')).toBeUndefined();
  });

  it('the link-change sweep empties it', () => {
    setDraft('ai:new', 'about the old record');
    setDraft('reschedule:APT-1', { slotId: 'S', note: 'n' });

    clearLinkedPhiCache(new QueryClient());

    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('reschedule:APT-1')).toBeUndefined();
  });

  it('a sweep empties a field that is on screen, not only the store', async () => {
    const shell = await start();
    await openTab(shell, 'Messages', 'messages-screen');
    await see(shell, 'conversation-CV-1');
    await press(shell, 'conversation-CV-1');
    await see(shell, 'thread-composer');
    await type(shell, 'thread-composer', 'Words about my health');

    act(() => clearPhiCache(shell.queryClient));

    await waitFor(() => expect(shell.getByTestId('thread-composer').props.value).toBe(''), WAIT);
  });

  it('an ordinary invalidate and refetch does not', async () => {
    const shell = await start();
    await openTab(shell, 'Messages', 'messages-screen');
    await see(shell, 'conversation-CV-1');
    await press(shell, 'conversation-CV-1');
    await see(shell, 'thread-composer');
    await type(shell, 'thread-composer', 'Still here');

    await act(async () => {
      await shell.queryClient.invalidateQueries();
      await shell.queryClient.refetchQueries();
    });

    expect(getDraft('thread:CV-1')).toBe('Still here');
    expect(shell.getByTestId('thread-composer').props.value).toBe('Still here');
  });
});

describe('what a successful send or save does to a draft', () => {
  it('a thread message that is sent leaves no draft behind', async () => {
    const send = jest.spyOn(messagingService, 'send');
    const shell = await start();
    await openTab(shell, 'Messages', 'messages-screen');
    await see(shell, 'conversation-CV-1');
    await press(shell, 'conversation-CV-1');
    await see(shell, 'thread-composer');
    await type(shell, 'thread-composer', 'Sent words');
    expect(getDraft('thread:CV-1')).toBe('Sent words');

    await press(shell, 'thread-send');

    await waitFor(() => expect(send).toHaveBeenCalled(), WAIT);
    await waitFor(() => expect(getDraft('thread:CV-1')).toBeUndefined(), WAIT);
    expect(shell.getByTestId('thread-composer').props.value).toBe('');
  });

  it('a thread message that fails keeps its draft', async () => {
    const send = jest.spyOn(messagingService, 'send').mockRejectedValue(new Error('offline'));
    const shell = await start();
    await openTab(shell, 'Messages', 'messages-screen');
    await see(shell, 'conversation-CV-1');
    await press(shell, 'conversation-CV-1');
    await see(shell, 'thread-composer');
    await type(shell, 'thread-composer', 'Not lost');

    await press(shell, 'thread-send');

    await waitFor(() => expect(send).toHaveBeenCalled(), WAIT);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getDraft('thread:CV-1')).toBe('Not lost');
  });

  it('an assistant message that is accepted leaves no draft behind', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    jest.spyOn(aiService, 'createConversation').mockResolvedValue({
      id: 'c1',
      mode: 'general',
      title: null,
      createdAt: '2026-11-01T00:00:00Z',
    });
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      yield { type: 'delta', text: 'ok' } as const;
      yield {
        type: 'done',
        messageId: 'm1',
        status: 'COMPLETE',
        error: null,
        escalated: false,
      } as const;
    });
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'A question');
    expect(getDraft('ai:general:new')).toBe('A question');

    await press(shell, 'ai-composer-send');

    await waitFor(() => expect(getDraft('ai:general:new')).toBeUndefined(), WAIT);
  });

  it('a saved profile leaves no draft behind', async () => {
    const update = jest.spyOn(profileService, 'update');
    const shell = await start();
    await openTab(shell, 'Profile', 'profile-screen');
    await press(shell, 'profile-to-edit');
    await see(shell, 'edit-profile-phone');
    await type(shell, 'edit-profile-phone', '+962791234567');
    expect(getDraft('profile-edit')).toBeDefined();

    await press(shell, 'edit-profile-save');

    await waitFor(() => expect(update).toHaveBeenCalled(), WAIT);
    await waitFor(() => expect(getDraft('profile-edit')).toBeUndefined(), WAIT);
  });

  it('Cancel on the profile form discards the draft', async () => {
    const shell = await start();
    await openTab(shell, 'Profile', 'profile-screen');
    await press(shell, 'profile-to-edit');
    await see(shell, 'edit-profile-phone');
    await type(shell, 'edit-profile-phone', '+962791234567');

    await press(shell, 'edit-profile-cancel');

    expect(getDraft('profile-edit')).toBeUndefined();
  });
});

describe('the reschedule request', () => {
  const HOSPITAL = { id: 'HOS-1', name: 'Medora Central', timezone: 'Asia/Amman' };

  const APPOINTMENT: AppointmentDetail = {
    id: 'APT-1',
    startsAt: '2026-10-01T09:30:00.000Z',
    durationMin: 30,
    status: 'confirmed',
    priority: 'normal',
    doctor: {
      id: 'DR-1',
      fullName: 'Layla Haddad',
      title: 'Dr',
      specialty: 'Cardiology',
      photoUrl: null,
    },
    departmentName: 'Cardiology',
    visitType: 'Follow-up',
    reason: 'Review',
    notes: null,
    cancelledReason: null,
    clinicTimezone: 'Asia/Amman',
    hospital: HOSPITAL,
    availableActions: ['cancel', 'reschedule'],
    pendingRescheduleRequest: null,
    events: [],
  };

  function slot(id: string, hours: number): BookableSlot {
    return {
      id,
      startsAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
      durationMin: 30,
      hospital: HOSPITAL,
    };
  }

  function renderRequest(slots: BookableSlot[]) {
    jest.spyOn(appointmentService, 'getById').mockResolvedValue(APPOINTMENT);
    jest.spyOn(appointmentService, 'listSlots').mockResolvedValue(slots);
    const props = {
      navigation: { navigate: jest.fn(), goBack: jest.fn(), isFocused: jest.fn(() => true) },
      route: { key: 'k', name: 'RescheduleRequest', params: { appointmentId: 'APT-1' } },
    } as unknown as NativeStackScreenProps<AppointmentsStackParamList, 'RescheduleRequest'>;
    return { ...renderWithProviders(<RescheduleRequestScreen {...props} />), props };
  }

  it('drops a restored time that is no longer offered, and keeps the note', async () => {
    setDraft('reschedule:APT-1', { slotId: 'SL-TAKEN', note: 'Mornings suit me better' });

    const view = renderRequest([slot('SL-2', 48), slot('SL-3', 72)]);

    await waitFor(() => expect(view.getByTestId('reschedule-slot-SL-2')).toBeTruthy(), WAIT);
    await waitFor(
      () =>
        expect(getDraft('reschedule:APT-1')).toEqual({
          slotId: null,
          note: 'Mornings suit me better',
        }),
      WAIT,
    );
    expect(view.queryByTestId('reschedule-chosen')).toBeNull();
    expect(view.getByTestId('reschedule-note').props.value).toBe('Mornings suit me better');
    expect(view.getByTestId('reschedule-submit').props.accessibilityState?.disabled).toBe(true);
  });

  it('keeps a restored time that is still offered, and shows it chosen', async () => {
    setDraft('reschedule:APT-1', { slotId: 'SL-2', note: 'Kept' });

    const view = renderRequest([slot('SL-2', 48)]);

    await waitFor(() => expect(view.getByTestId('reschedule-chosen')).toBeTruthy(), WAIT);
    expect(getDraft('reschedule:APT-1')).toEqual({ slotId: 'SL-2', note: 'Kept' });
  });

  it('does not second-guess a time picked in this visit: a taken one is the server’s to refuse', async () => {
    const taken = Object.assign(new Error('API error: conflict'), {
      kind: 'conflict' as const,
      code: 'slot_taken',
      detail: 'detail',
    });
    jest.spyOn(appointmentService, 'requestReschedule').mockRejectedValue(taken);
    const view = renderRequest([slot('SL-2', 48)]);
    await waitFor(() => expect(view.getByTestId('reschedule-slot-SL-2')).toBeTruthy(), WAIT);
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-slot-SL-2'));
    });
    // The offered list changes under the patient; nothing drops their pick.
    (appointmentService.listSlots as jest.Mock).mockResolvedValue([slot('SL-9', 72)]);
    await act(async () => {
      await view.queryClient.refetchQueries();
    });
    expect(getDraft('reschedule:APT-1')).toEqual({ slotId: 'SL-2', note: '' });
    expect(view.getByTestId('reschedule-submit').props.accessibilityState?.disabled).toBe(false);

    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    await waitFor(() => expect(view.getByTestId('reschedule-failure')).toBeTruthy(), WAIT);
  });

  it('clears the draft once the request is accepted', async () => {
    const request = jest.spyOn(appointmentService, 'requestReschedule').mockResolvedValue({
      id: 'RR-1',
      appointmentId: 'APT-1',
      status: 'pending',
      requestedSlot: { id: 'SL-2', startsAt: '2026-10-05T09:00:00.000Z', durationMin: 30 },
      note: null,
      decisionReason: null,
      createdAt: '2026-09-20T09:00:00.000Z',
      decidedAt: null,
    });
    const view = renderRequest([slot('SL-2', 48)]);
    await waitFor(() => expect(view.getByTestId('reschedule-slot-SL-2')).toBeTruthy(), WAIT);
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-slot-SL-2'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('reschedule-note'), 'Please');
    });
    expect(getDraft('reschedule:APT-1')).toEqual({ slotId: 'SL-2', note: 'Please' });

    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    await waitFor(() => expect(request).toHaveBeenCalled(), WAIT);
    await waitFor(() => expect(getDraft('reschedule:APT-1')).toBeUndefined(), WAIT);
    expect(view.props.navigation.goBack).toHaveBeenCalled();
  });
});

describe('the assistant draft follows its conversation', () => {
  it('moves from the new chat to the conversation when the first send gives it an id', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    jest.spyOn(aiService, 'createConversation').mockResolvedValue({
      id: 'c1',
      mode: 'general',
      title: null,
      createdAt: '2026-11-01T00:00:00Z',
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      await gate;
      yield { type: 'delta', text: 'ok' } as const;
      yield {
        type: 'done',
        messageId: 'm1',
        status: 'COMPLETE',
        error: null,
        escalated: false,
      } as const;
    });
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'A question');
    expect(getDraft('ai:general:new')).toBe('A question');

    await press(shell, 'ai-composer-send');

    // The id arrives while the reply is still streaming; the text is the
    // conversation's now, not the next new chat's.
    await waitFor(() => expect(getDraft('ai:general:c1')).toBe('A question'), WAIT);
    expect(getDraft('ai:general:new')).toBeUndefined();

    await act(async () => release());
    await waitFor(() => expect(getDraft('ai:general:c1')).toBeUndefined(), WAIT);
  });

  it('keeps the text when leaving the tab cancels the send before it went anywhere', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    let created: () => void = () => undefined;
    jest.spyOn(aiService, 'createConversation').mockImplementation(
      () =>
        new Promise((resolve) => {
          created = () =>
            resolve({ id: 'c1', mode: 'general', title: null, createdAt: '2026-11-01T00:00:00Z' });
        }),
    );
    const sendMessage = jest.spyOn(aiService, 'sendMessage');
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'A question I have not sent anywhere');
    await press(shell, 'ai-composer-send');

    // Away while the conversation is still being created: the chat unmounts
    // and aborts its turn, then the creation resolves.
    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
    await act(async () => {
      created();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(getDraft('ai:general:new')).toBe('A question I have not sent anywhere');

    await pressTab(shell, 'Home');
    await gone(shell, 'ai-home-screen');
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');
    expect(shell.getByTestId('ai-composer-input').props.value).toBe(
      'A question I have not sent anywhere',
    );
  });

  it('keeps the two assistants’ drafts apart', async () => {
    setDraft('ai:personal:new', 'about my own tests');
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-home-screen');
    await press(shell, 'ai-mode-general');
    await see(shell, 'ai-conversations-screen');
    await press(shell, 'ai-new-conversation');
    await see(shell, 'ai-composer-input');

    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');
  });
});

describe('the profile form', () => {
  const field = (overrides: Partial<ProfileField> & Pick<ProfileField, 'id'>): ProfileField => ({
    label: overrides.id,
    value: null,
    editable: true,
    ownedBy: 'you',
    ...overrides,
  });
  const profile = (phone: string, address: string): PatientProfile => ({
    displayName: 'Amina Yusuf',
    photoUrl: null,
    linkedToClinicalRecord: true,
    fields: [field({ id: 'phone', value: phone }), field({ id: 'address', value: address })],
  });

  async function renderForm(initial: PatientProfile) {
    const get = jest.spyOn(profileService, 'get').mockResolvedValue(initial);
    const view = renderWithProviders(<EditProfileScreen />);
    await waitFor(() => expect(view.getByTestId('edit-profile-phone')).toBeTruthy(), WAIT);
    return { ...view, get };
  }

  const value = (
    view: { getByTestId: (id: string) => { props: { value?: unknown } } },
    id: string,
  ) => String(view.getByTestId(id).props.value);

  it('keeps an edit through an ordinary refetch that brings the same values', async () => {
    const view = await renderForm(profile('111', 'Amman'));
    await act(async () => {
      fireEvent.changeText(view.getByTestId('edit-profile-phone'), '999');
    });

    await act(async () => {
      await view.queryClient.invalidateQueries();
      await view.queryClient.refetchQueries();
    });

    expect(value(view, 'edit-profile-phone')).toBe('999');
    expect(getDraft('profile-edit')).toBeDefined();
  });

  it('drops only the edited field whose server value moved, and keeps the others', async () => {
    const view = await renderForm(profile('111', 'Amman'));
    await act(async () => {
      fireEvent.changeText(view.getByTestId('edit-profile-phone'), '999');
      fireEvent.changeText(view.getByTestId('edit-profile-address'), 'Irbid');
    });

    // Someone at the clinic corrected the phone number; the address is as it was.
    view.get.mockResolvedValue(profile('222', 'Amman'));
    await act(async () => {
      await view.queryClient.invalidateQueries();
    });

    await waitFor(() => expect(value(view, 'edit-profile-phone')).toBe('222'), WAIT);
    expect(value(view, 'edit-profile-address')).toBe('Irbid');
    expect(getDraft('profile-edit')).toEqual({ address: { value: 'Irbid', base: 'Amman' } });
  });

  it('keeps the saved values when the refetch after a save fails, until one succeeds', async () => {
    const view = await renderForm(profile('111', 'Amman'));
    const update = jest.spyOn(profileService, 'update').mockResolvedValue(profile('999', 'Amman'));
    await act(async () => {
      fireEvent.changeText(view.getByTestId('edit-profile-phone'), '999');
    });
    view.get.mockRejectedValue(new Error('offline'));

    await act(async () => {
      fireEvent.press(view.getByTestId('edit-profile-save'));
    });

    // The refetch fails: the form gives way to the error state, and the saved
    // values are NOT dropped for the stale ones the cache still holds.
    await waitFor(() => expect(update).toHaveBeenCalled(), WAIT);
    await waitFor(() => expect(view.getByTestId('edit-profile-error')).toBeTruthy(), WAIT);
    expect(getDraft('profile-edit')).toEqual({ phone: { value: '999', base: '111' } });

    // A later refetch succeeds with the saved values: they show, the draft is spent.
    view.get.mockResolvedValue(profile('999', 'Amman'));
    await act(async () => {
      await view.queryClient.refetchQueries();
    });
    await waitFor(() => expect(value(view, 'edit-profile-phone')).toBe('999'), WAIT);
    await waitFor(() => expect(getDraft('profile-edit')).toBeUndefined(), WAIT);
  });

  it('refetches the profile even when the patient left before the save came back', async () => {
    const view = await renderForm(profile('111', 'Amman'));
    // The test client drops an unobserved query at once; keep it, as the app
    // does, so the next visit would otherwise open on the cached values.
    view.queryClient
      .getQueryCache()
      .find({ queryKey: profileKeys.all })
      ?.setOptions({
        queryKey: profileKeys.all,
        queryFn: () => profileService.get(),
        gcTime: 60_000,
      });
    let saved: () => void = () => undefined;
    jest.spyOn(profileService, 'update').mockImplementation(
      () =>
        new Promise((resolve) => {
          saved = () => resolve(profile('999', 'Amman'));
        }),
    );
    await act(async () => {
      fireEvent.changeText(view.getByTestId('edit-profile-phone'), '999');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('edit-profile-save'));
    });
    view.unmount();
    view.get.mockResolvedValue(profile('999', 'Amman'));
    const before = view.get.mock.calls.length;

    await act(async () => {
      saved();
      await Promise.resolve();
    });

    await waitFor(() => expect(view.get.mock.calls.length).toBeGreaterThan(before), WAIT);
    await waitFor(() => expect(getDraft('profile-edit')).toBeUndefined(), WAIT);
    expect(view.queryClient.getQueryData<PatientProfile>(profileKeys.all)?.fields[0]?.value).toBe(
      '999',
    );
  });

  it('clears the draft once the refetch after a save has brought the saved values', async () => {
    const view = await renderForm(profile('111', 'Amman'));
    jest.spyOn(profileService, 'update').mockResolvedValue(profile('999', 'Amman'));
    await act(async () => {
      fireEvent.changeText(view.getByTestId('edit-profile-phone'), '999');
    });
    view.get.mockResolvedValue(profile('999', 'Amman'));

    await act(async () => {
      fireEvent.press(view.getByTestId('edit-profile-save'));
    });

    await waitFor(() => expect(getDraft('profile-edit')).toBeUndefined(), WAIT);
    expect(value(view, 'edit-profile-phone')).toBe('999');
  });
});
