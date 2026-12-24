import {
  createNavigationContainerRef,
  NavigationContainer,
  StackActions,
  type ParamListBase,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';

import { abortAllAiTurns } from '@/api/ai-turns';
import { clearLinkedPhiCache, clearPhiCache } from '@/api/query-client';
import { aiService } from '@/features/ai/service';
import type { AppointmentDetail, BookableSlot } from '@/features/appointments/model/types';
import { RescheduleRequestScreen } from '@/features/appointments/screens/RescheduleRequestScreen';
import { appointmentService } from '@/features/appointments/service';
import type { AuthService, SignInResult } from '@/features/auth/model/types';
import { SessionProvider } from '@/features/auth/SessionProvider';
import { createTokenStorage } from '@/features/auth/storage';
import { messagingService } from '@/features/messages/service';
import { PatientLinkProbe } from '@/features/patient-link/components/PatientLinkProbe';
import { patientLinkService } from '@/features/patient-link/service';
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

function renderShell(withLinkProbe = false) {
  const navigationRef = createNavigationContainerRef<ParamListBase>();
  const authService = {
    refresh: jest.fn(() => Promise.resolve(SIGNED_IN)),
    logout: jest.fn(() => Promise.resolve()),
    reportActivity: jest.fn(() => Promise.resolve()),
  } as unknown as AuthService;
  const view = renderWithProviders(
    <SessionProvider
      authService={authService}
      tokenStorage={createTokenStorage(createInMemorySecureStore())}
    >
      {withLinkProbe ? <PatientLinkProbe /> : null}
      <NavigationContainer ref={navigationRef}>
        <RootStack.Navigator screenOptions={{ headerShown: false }}>
          <RootStack.Screen name="Tabs" component={AppTabs} />
        </RootStack.Navigator>
      </NavigationContainer>
    </SessionProvider>,
  );
  return { ...view, navigationRef };
}
type Shell = ReturnType<typeof renderShell>;

async function start(withLinkProbe = false) {
  const shell = renderShell(withLinkProbe);
  await waitFor(() => expect(shell.getByTestId('home-screen')).toBeTruthy(), WAIT);
  return shell;
}

/**
 * Presses a tab. The tab bar is not drawn on the Medora AI chat
 * (`AppTabs`), so from there the same tab switch is made through the
 * navigation ref, as a deep link or a notification would: the current
 * tab's label pops its stack to the root, any other one switches tabs.
 */
async function pressTab(shell: Shell, label: string) {
  if (shell.queryByTestId('floating-tab-bar') === null) {
    const tabs = shell.navigationRef.getRootState()?.routes[0]?.state;
    const current = tabs?.routes[tabs.index ?? 0]?.name;
    await act(async () => {
      if (current === `${label}Tab`) shell.navigationRef.dispatch(StackActions.popToTop());
      else shell.navigationRef.navigate('Tabs', { screen: `${label}Tab` });
    });
    return;
  }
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
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'I have had a headache since Monday');

    await openTab(shell, 'Profile', 'profile-screen');
    await pressTab(shell, 'Home');
    await gone(shell, 'ai-chat-screen');
    expect(getDraft('ai:general:new')).toBe('I have had a headache since Monday');

    await press(shell, 'home-assistant-card');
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
      updatedAt: '2026-11-01T00:00:00Z',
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
  it('takes the text out of the store when the send is handed off, new chat or conversation', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    jest.spyOn(aiService, 'createConversation').mockResolvedValue({
      id: 'c1',
      mode: 'general',
      title: null,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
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
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'A question');
    expect(getDraft('ai:general:new')).toBe('A question');

    await press(shell, 'ai-composer-send');

    // The text is on its way, so it is nobody's draft any more: not the new
    // chat's, and not the conversation's once its id arrives mid-reply.
    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('ai:general:c1')).toBeUndefined();
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');

    await act(async () => release());
    await waitFor(() => expect(shell.getByText('ok')).toBeTruthy(), WAIT);
    expect(getDraft('ai:general:c1')).toBeUndefined();
    expect(getDraft('ai:general:new')).toBeUndefined();
  });

  function holdCreation() {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const gate: { created: () => void } = { created: () => undefined };
    jest.spyOn(aiService, 'createConversation').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.created = () =>
            resolve({
              id: 'c1',
              mode: 'general',
              title: null,
              createdAt: '2026-11-01T00:00:00Z',
              updatedAt: '2026-11-01T00:00:00Z',
            });
        }),
    );
    return gate;
  }

  it('lets a send that leaving the tab detached complete, and clears the draft once it is accepted', async () => {
    const gate = holdCreation();
    const sendMessage = jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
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
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'A question I did send');
    await press(shell, 'ai-composer-send');

    // Away while the conversation is still being created: the chat unmounts
    // but does not cancel; the creation resolves and the message goes out.
    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
    await act(async () => {
      gate.created();
      await Promise.resolve();
    });

    await waitFor(() => expect(sendMessage).toHaveBeenCalled(), WAIT);
    await waitFor(() => expect(getDraft('ai:general:new')).toBeUndefined(), WAIT);
  });

  it('keeps the text when a sweep cancels the send before it went anywhere', async () => {
    const gate = holdCreation();
    const sendMessage = jest.spyOn(aiService, 'sendMessage');
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'A question I have not sent anywhere');
    await press(shell, 'ai-composer-send');

    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
    await act(async () => {
      abortAllAiTurns();
      gate.created();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(getDraft('ai:general:new')).toBe('A question I have not sent anywhere');

    await pressTab(shell, 'Home');
    await gone(shell, 'ai-composer-input');
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    expect(shell.getByTestId('ai-composer-input').props.value).toBe(
      'A question I have not sent anywhere',
    );
  });

  const NOW = '2026-11-01T00:00:00Z';
  const c1 = { id: 'c1', mode: 'general' as const, title: null, createdAt: NOW, updatedAt: NOW };

  it('resumes the same conversation after a tab switch, with the draft restored', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([c1]);
    jest.spyOn(aiService, 'getConversation').mockResolvedValue({
      ...c1,
      messages: [{ id: 'm1', author: 'patient', body: 'Earlier question', at: NOW }],
    });
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    await waitFor(() => expect(shell.getByText('Earlier question')).toBeTruthy(), WAIT);
    await type(shell, 'ai-composer-input', 'A follow-up I am still writing');
    expect(getDraft('ai:general:c1')).toBe('A follow-up I am still writing');

    await openTab(shell, 'Profile', 'profile-screen');
    await pressTab(shell, 'Home');
    await gone(shell, 'ai-chat-screen');

    await press(shell, 'home-assistant-card');
    await waitFor(() => expect(shell.getByText('Earlier question')).toBeTruthy(), WAIT);
    expect(shell.getByTestId('ai-composer-input').props.value).toBe(
      'A follow-up I am still writing',
    );
  });

  it('lets a reply that was streaming when the tab was left finish, not abort', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(c1);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const seen: { signal?: AbortSignal; finished: boolean } = { finished: false };
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* (_id, _c, signal) {
      if (signal !== undefined) seen.signal = signal;
      yield { type: 'delta', text: 'Part' } as const;
      await gate;
      yield { type: 'delta', text: 'ial' } as const;
      yield {
        type: 'done',
        messageId: 'm1',
        status: 'COMPLETE',
        error: null,
        escalated: false,
      } as const;
      seen.finished = true;
    });
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'Tell me');
    await press(shell, 'ai-composer-send');
    await waitFor(() => expect(shell.getByText('Part')).toBeTruthy(), WAIT);

    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
    expect(seen.signal?.aborted).toBe(false);

    await act(async () => release());
    await waitFor(() => expect(seen.finished).toBe(true), WAIT);
    expect(seen.signal?.aborted).toBe(false);
  });

  it('keeps a personal chat draft out of a general chat', async () => {
    setDraft('ai:personal:new', 'about my own tests');
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');

    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');
  });
});

describe('a send that is still in flight when the tab is left', () => {
  const NOW = '2026-11-01T00:00:00Z';
  const c1 = { id: 'c1', mode: 'general' as const, title: null, createdAt: NOW, updatedAt: NOW };
  const done = {
    type: 'done',
    messageId: 'm1',
    status: 'COMPLETE',
    error: null,
    escalated: false,
  } as const;

  function holdCreation() {
    const gate: { created: () => void } = { created: () => undefined };
    const create = jest.spyOn(aiService, 'createConversation').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.created = () => resolve(c1);
        }),
    );
    return { gate, create };
  }

  async function sendThenLeave(shell: Shell, text: string) {
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', text);
    await press(shell, 'ai-composer-send');
    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
  }

  it('does not show the question again in a new chat opened before the conversation exists', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const { gate, create } = holdCreation();
    const send = jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      yield { type: 'delta', text: 'ok' } as const;
      yield done;
    });
    const shell = await start();
    await sendThenLeave(shell, 'Is this a duplicate?');
    expect(getDraft('ai:general:new')).toBeUndefined();

    await pressTab(shell, 'Home');
    await gone(shell, 'profile-screen');
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');
    // Nothing to send: Send is not offered on an empty composer.
    await press(shell, 'ai-composer-send');

    await act(async () => {
      gate.created();
    });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1), WAIT);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('shows the question once, not again in the composer, when the chat is resumed mid-reply', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(c1);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const send = jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      yield { type: 'delta', text: 'Part' } as const;
      await gate;
      yield done;
    });
    const shell = await start();
    await sendThenLeave(shell, 'Asked once');
    expect(getDraft('ai:general:c1')).toBeUndefined();
    expect(getDraft('ai:general:new')).toBeUndefined();

    jest.spyOn(aiService, 'listConversations').mockResolvedValue([c1]);
    jest.spyOn(aiService, 'getConversation').mockResolvedValue({
      ...c1,
      messages: [{ id: 'q1', author: 'patient', body: 'Asked once', at: NOW }],
    });
    await pressTab(shell, 'Home');
    await gone(shell, 'profile-screen');
    await press(shell, 'home-assistant-card');
    await waitFor(() => expect(shell.getAllByText('Asked once')).toHaveLength(1), WAIT);
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');

    await act(async () => release());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('puts the text back when the server refuses it after the screen is gone', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const { gate } = holdCreation();
    jest.spyOn(aiService, 'sendMessage').mockImplementation(() => {
      throw Object.assign(new Error('x'), {
        kind: 'server',
        status: 503,
        code: 'service_unavailable',
      });
    });
    const shell = await start();
    await sendThenLeave(shell, 'Refused text');
    expect(getDraft('ai:general:new')).toBeUndefined();

    await act(async () => {
      gate.created();
      await Promise.resolve();
    });

    await waitFor(() => expect(getDraft('ai:general:new')).toBe('Refused text'), WAIT);
  });

  it('keeps nothing of a send when the sign-out sweep (abort and drafts) lands first', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const { gate } = holdCreation();
    const send = jest.spyOn(aiService, 'sendMessage');
    const shell = await start();
    await sendThenLeave(shell, 'Private words');

    await act(async () => {
      clearPhiCache(shell.queryClient);
      gate.created();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(send).not.toHaveBeenCalled();
    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('ai:general:c1')).toBeUndefined();
  });
});

describe('text carried into a personal chat that is then left unsent', () => {
  it('comes back in the general composer, never resumes personal mode, and dies with a sweep', async () => {
    jest
      .spyOn(patientLinkService, 'getState')
      .mockResolvedValue({ linked: true, patient: { id: 'P-1', fullName: 'Rana' } });
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', 'About my tests');
    await press(shell, 'ai-personal-optin');
    await press(shell, 'ai-personal-confirm-confirm');
    await see(shell, 'ai-personal-indicator');
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('About my tests');

    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
    expect(getDraft('ai:personal:new')).toBeUndefined();
    expect(getDraft('ai:general:new')).toBe('About my tests');

    await pressTab(shell, 'Home');
    await gone(shell, 'profile-screen');
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    expect(shell.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('About my tests');

    act(() => clearPhiCache(shell.queryClient));
    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('ai:personal:new')).toBeUndefined();
  });
});

describe('personal text left unsent, in the less common paths', () => {
  const linked = (id: string) => ({ linked: true, patient: { id, fullName: 'Rana' } });
  const NOW = '2026-11-01T00:00:00Z';

  async function personalWithText(shell: Shell, text: string) {
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    await type(shell, 'ai-composer-input', text);
    await press(shell, 'ai-personal-optin');
    await press(shell, 'ai-personal-confirm-confirm');
    await see(shell, 'ai-personal-indicator');
    expect(shell.getByTestId('ai-composer-input').props.value).toBe(text);
  }

  it('leaves nothing behind when the linked record changes under a personal chat', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linked('P-1'));
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start(true);
    await waitFor(
      () => expect(shell.queryClient.getQueryData(['patient-link'])).toBeTruthy(),
      WAIT,
    );
    // Let the screens observe P-1 first, so P-2 is a change and not a first answer.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await personalWithText(shell, 'Old record words');

    await act(async () => {
      shell.queryClient.setQueryData(['patient-link'], linked('P-2'));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await waitFor(() => expect(shell.queryByTestId('ai-personal-indicator')).toBeNull(), WAIT);
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');
    expect(getDraft('ai:personal:new')).toBeUndefined();
    expect(getDraft('ai:general:new')).toBeUndefined();

    await openTab(shell, 'Profile', 'profile-screen');
    await pressTab(shell, 'Home');
    await gone(shell, 'profile-screen');
    await press(shell, 'home-assistant-card');
    await see(shell, 'ai-composer-input');
    expect(shell.getByTestId('ai-composer-input').props.value).toBe('');
    expect(getDraft('ai:general:new')).toBeUndefined();
  });

  it('shows the handed-over text when History starts a new chat from the personal one', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linked('P-1'));
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await waitFor(
      () => expect(shell.queryClient.getQueryData(['patient-link'])).toBeTruthy(),
      WAIT,
    );
    await personalWithText(shell, 'About my tests');

    await press(shell, 'ai-history');
    await press(shell, 'ai-new-conversation');
    await gone(shell, 'ai-personal-indicator');

    await waitFor(
      () => expect(shell.getByTestId('ai-composer-input').props.value).toBe('About my tests'),
      WAIT,
    );
    expect(getDraft('ai:personal:new')).toBeUndefined();
  });

  async function sendFromPersonalAndLeave(
    shell: Shell,
    failure: Error,
  ): Promise<{ created: () => void }> {
    const gate: { created: () => void } = { created: () => undefined };
    jest.spyOn(aiService, 'createConversation').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.created = () =>
            resolve({ id: 'p1', mode: 'personal', title: null, createdAt: NOW, updatedAt: NOW });
        }),
    );
    jest.spyOn(aiService, 'sendMessage').mockImplementation(() => {
      throw failure;
    });
    await personalWithText(shell, 'Sent from personal');
    await press(shell, 'ai-composer-send');
    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');
    return gate;
  }

  it('gives a refused personal send back to the general composer, since nothing reopens it', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linked('P-1'));
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await waitFor(
      () => expect(shell.queryClient.getQueryData(['patient-link'])).toBeTruthy(),
      WAIT,
    );
    const gate = await sendFromPersonalAndLeave(
      shell,
      Object.assign(new Error('x'), { kind: 'server', status: 503, code: 'service_unavailable' }),
    );

    await act(async () => {
      gate.created();
      await Promise.resolve();
    });

    await waitFor(() => expect(getDraft('ai:general:new')).toBe('Sent from personal'), WAIT);
    expect(getDraft('ai:personal:new')).toBeUndefined();
  });

  it('does not give a send back after a network drop: the server may have it already', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linked('P-1'));
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await waitFor(
      () => expect(shell.queryClient.getQueryData(['patient-link'])).toBeTruthy(),
      WAIT,
    );
    const gate = await sendFromPersonalAndLeave(
      shell,
      Object.assign(new Error('offline'), { kind: 'network' }),
    );

    await act(async () => {
      gate.created();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('ai:personal:new')).toBeUndefined();
  });

  it('gives the text back when the conversation could not be created after leaving: nothing was sent', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linked('P-1'));
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const shell = await start();
    await waitFor(
      () => expect(shell.queryClient.getQueryData(['patient-link'])).toBeTruthy(),
      WAIT,
    );
    const gate: { fail: () => void } = { fail: () => undefined };
    jest.spyOn(aiService, 'createConversation').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          gate.fail = () => reject(Object.assign(new Error('offline'), { kind: 'network' }));
        }),
    );
    const sendMessage = jest.spyOn(aiService, 'sendMessage');
    await personalWithText(shell, 'Never sent');
    await press(shell, 'ai-composer-send');
    await openTab(shell, 'Profile', 'profile-screen');
    await gone(shell, 'ai-chat-screen');

    await act(async () => {
      gate.fail();
      await Promise.resolve();
    });

    await waitFor(() => expect(getDraft('ai:general:new')).toBe('Never sent'), WAIT);
    expect(getDraft('ai:personal:new')).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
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
