import type { ComponentProps } from 'react';

import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, screen, waitFor } from '@testing-library/react-native';

import { AiEscalationCard } from '@/features/ai/components/AiEscalationCard';
import { AiMessageBubble } from '@/features/ai/components/AiMessageBubble';
import { AiConversationsScreen } from '@/features/ai/screens/AiConversationsScreen';
import { aiService } from '@/features/ai/service';
import { RescheduleRequestPanel } from '@/features/appointments/components/RescheduleRequestPanel';
import type { RescheduleRequest } from '@/features/appointments/model/types';
import { appointmentService } from '@/features/appointments/service';
import { VerifyEmailScreen } from '@/features/auth/screens/VerifyEmailScreen';
import { ClinicScreen } from '@/features/clinic/screens/ClinicScreen';
import { clinicService } from '@/features/clinic/service';
import { doctorService } from '@/features/doctors/service';
import { HospitalDetailScreen } from '@/features/hospitals/screens/HospitalDetailScreen';
import { hospitalService } from '@/features/hospitals/service';
import { NotificationRow } from '@/features/notifications/components/NotificationRow';
import type { PatientNotification } from '@/features/notifications/model/types';
import type { DiscoverStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

/**
 * Free text inside a translated accessibility label or sentence is
 * bidi-isolated (issue #47), the same way doctor and hospital names
 * already are (`name-isolation.test.tsx`).
 *
 * Titles, bodies, notes and reasons are server or patient text in either
 * script. First-strong isolates (`isolate`, FSI … PDI) keep their
 * direction from leaking into the catalogue's punctuation; values that
 * are always left to right — an email address, a phone number — get
 * `isolateLtr` (LRI … PDI), so an Arabic sentence cannot reorder them.
 *
 * Each site is asserted with the exact string, in both directions of
 * mixing: Arabic text inside the English UI, Latin text inside the
 * Arabic UI.
 */

const FSI = '⁨';
const LRI = '⁦';
const PDI = '⁩';

// The same navigation mock `features/ai/ai.test.tsx` uses for this screen.
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: jest.fn() }),
}));

afterEach(() => {
  jest.restoreAllMocks();
});

// ── Notifications ────────────────────────────────────────────────────

function notification(overrides: Partial<PatientNotification> = {}): PatientNotification {
  return {
    id: 'N-1',
    category: 'system',
    priority: 'normal',
    title: 'Title',
    body: 'Body',
    createdAt: '2031-06-01T09:00:00.000Z',
    readAt: null,
    deepLink: null,
    ...overrides,
  };
}

describe('the unread notification label isolates its title and body', () => {
  it('isolates Latin text in English', () => {
    renderWithProviders(
      <NotificationRow notification={notification()} onOpen={jest.fn()} onMarkUnread={jest.fn()} />,
    );
    expect(screen.getByTestId('notification-N-1').props.accessibilityLabel).toBe(
      `Unread. ${FSI}Title${PDI}. ${FSI}Body${PDI}`,
    );
  });

  it('isolates Arabic text inside the English UI', () => {
    renderWithProviders(
      <NotificationRow
        notification={notification({ title: 'تأكيد الموعد', body: 'تم تأكيد موعدك' })}
        onOpen={jest.fn()}
        onMarkUnread={jest.fn()}
      />,
    );
    expect(screen.getByTestId('notification-N-1').props.accessibilityLabel).toBe(
      `Unread. ${FSI}تأكيد الموعد${PDI}. ${FSI}تم تأكيد موعدك${PDI}`,
    );
  });

  it('isolates Latin text inside the Arabic UI', () => {
    renderWithProviders(
      <NotificationRow
        notification={notification({ title: 'Lab result', body: 'Ready now' })}
        onOpen={jest.fn()}
        onMarkUnread={jest.fn()}
      />,
      { locale: 'ar' },
    );
    expect(screen.getByTestId('notification-N-1').props.accessibilityLabel).toBe(
      `غير مقروء. ${FSI}Lab result${PDI}. ${FSI}Ready now${PDI}`,
    );
  });
});

// ── AI chat ──────────────────────────────────────────────────────────

function aiMessage(body: string) {
  return {
    id: 'M-1',
    author: 'patient' as const,
    body,
    at: '2031-06-01T09:00:00.000Z',
  };
}

describe('the AI message bubble isolates the message body', () => {
  it('isolates the body of a delivered message, with Arabic in English', () => {
    renderWithProviders(<AiMessageBubble message={aiMessage('هل أتناول الدواء؟')} />);
    const label = screen.getByLabelText(/^You said: /).props.accessibilityLabel as string;
    expect(label.startsWith(`You said: ${FSI}هل أتناول الدواء؟${PDI}. `)).toBe(true);
  });

  it('isolates the body of a delivered message, with Latin in Arabic', () => {
    renderWithProviders(<AiMessageBubble message={aiMessage('Aspirin 100 mg')} />, {
      locale: 'ar',
    });
    const label = screen.getByLabelText(/Aspirin/).props.accessibilityLabel as string;
    expect(label).toMatch(new RegExp(`^قال .+: ${FSI}Aspirin 100 mg${PDI}[.] `));
  });

  it('isolates the body of a message that was not sent', () => {
    renderWithProviders(<AiMessageBubble message={aiMessage('Hello')} failed />);
    expect(screen.getByLabelText(/^You said: /).props.accessibilityLabel).toBe(
      `You said: ${FSI}Hello${PDI}. Not sent.`,
    );
  });
});

describe('the AI escalation card isolates the server message', () => {
  it('isolates Arabic text inside the English UI', () => {
    renderWithProviders(<AiEscalationCard body="اتصل بالطوارئ" onEmergency={jest.fn()} />);
    expect(screen.getByRole('alert').props.accessibilityLabel).toMatch(
      new RegExp(`Safety message\\. ${FSI}اتصل بالطوارئ${PDI}$`),
    );
  });

  it('isolates Latin text inside the Arabic UI', () => {
    renderWithProviders(<AiEscalationCard body="Call 911" onEmergency={jest.fn()} />, {
      locale: 'ar',
    });
    expect(screen.getByRole('alert').props.accessibilityLabel).toMatch(
      new RegExp(`رسالة سلامة\\. ${FSI}Call 911${PDI}$`),
    );
  });
});

describe('the AI conversation delete hint isolates the title', () => {
  function renderList(title: string, locale: 'en' | 'ar') {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([
        { id: 'c1', mode: 'personal', title, createdAt: '2026-11-01T00:00:00Z' },
      ]);
    return renderWithProviders(
      <AiConversationsScreen
        {...({ route: { params: { mode: 'personal' } } } as unknown as ComponentProps<
          typeof AiConversationsScreen
        >)}
      />,
      { locale },
    );
  }

  it('isolates an Arabic title inside the English UI', async () => {
    const view = renderList('أعراض الصداع', 'en');
    const button = await view.findByTestId('ai-conversation-delete-c1');
    expect(button.props.accessibilityHint).toBe(`Delete ${FSI}أعراض الصداع${PDI}`);
  });

  it('isolates a Latin title inside the Arabic UI', async () => {
    const view = renderList('Headache notes', 'ar');
    const button = await view.findByTestId('ai-conversation-delete-c1');
    expect(button.props.accessibilityHint).toBe(`حذف ${FSI}Headache notes${PDI}`);
  });
});

// ── Reschedule request panel ─────────────────────────────────────────

function rescheduleRequest(overrides: Partial<RescheduleRequest> = {}): RescheduleRequest {
  return {
    id: 'RR-1',
    appointmentId: 'APT-1',
    status: 'pending',
    requestedSlot: { id: 'SL-2', startsAt: '2031-06-05T09:00:00.000Z', durationMin: 30 },
    note: null,
    decisionReason: null,
    createdAt: '2031-05-20T09:00:00.000Z',
    decidedAt: null,
    ...overrides,
  };
}

describe('the reschedule panel isolates the patient note and the hospital reason', () => {
  function renderPanel(
    pending: RescheduleRequest | null,
    history: RescheduleRequest[],
    locale: 'en' | 'ar',
  ) {
    jest.spyOn(appointmentService, 'listRescheduleRequests').mockResolvedValue(history);
    return renderWithProviders(
      <RescheduleRequestPanel appointmentId="APT-1" pending={pending} timeZone="Asia/Amman" />,
      { locale },
    );
  }

  it('isolates an Arabic note inside the English UI', async () => {
    const view = renderPanel(rescheduleRequest({ note: 'أفضل الصباح' }), [], 'en');
    expect(await view.findByText(`Your note: ${FSI}أفضل الصباح${PDI}`)).toBeTruthy();
  });

  it('isolates a Latin note inside the Arabic UI', async () => {
    const view = renderPanel(rescheduleRequest({ note: 'Mornings please' }), [], 'ar');
    expect(await view.findByText(`ملاحظتك: ${FSI}Mornings please${PDI}`)).toBeTruthy();
  });

  it('isolates an Arabic decision reason inside the English UI', async () => {
    const declined = rescheduleRequest({
      id: 'RR-2',
      status: 'rejected',
      decisionReason: 'الطبيب غير متاح',
      decidedAt: '2031-05-21T09:00:00.000Z',
    });
    const view = renderPanel(null, [declined], 'en');
    expect(
      await view.findByText(`The hospital said: ${FSI}الطبيب غير متاح${PDI}`),
    ).toBeTruthy();
  });

  it('isolates a Latin decision reason inside the Arabic UI', async () => {
    const declined = rescheduleRequest({
      id: 'RR-2',
      status: 'rejected',
      decisionReason: 'Doctor unavailable',
      decidedAt: '2031-05-21T09:00:00.000Z',
    });
    const view = renderPanel(null, [declined], 'ar');
    expect(
      await view.findByText(`قال المستشفى: ${FSI}Doctor unavailable${PDI}`),
    ).toBeTruthy();
  });
});

// ── Verify email ─────────────────────────────────────────────────────

describe('the verify-email body isolates the address as left to right', () => {
  function renderVerify(email: string, locale: 'en' | 'ar') {
    const props = {
      navigation: { navigate: jest.fn(), replace: jest.fn(), goBack: jest.fn() },
      route: { key: 'VerifyEmail-1', name: 'VerifyEmail', params: { email } },
    } as unknown as ComponentProps<typeof VerifyEmailScreen>;
    return renderWithProviders(<VerifyEmailScreen {...props} />, { locale });
  }

  it('wraps the address in LRI … PDI in English', () => {
    const view = renderVerify('amina@example.com', 'en');
    expect(
      view.getByText(
        `We sent a link to ${LRI}amina@example.com${PDI}. Open it to finish setting up your account.`,
      ),
    ).toBeTruthy();
  });

  it('wraps the address in LRI … PDI in Arabic', () => {
    const view = renderVerify('amina@example.com', 'ar');
    expect(
      view.getByText(
        `أرسلنا رابطًا إلى ${LRI}amina@example.com${PDI}. افتحه لإكمال إعداد حسابك.`,
      ),
    ).toBeTruthy();
  });
});

// ── Phone numbers ────────────────────────────────────────────────────

describe('the call buttons isolate the phone number as left to right', () => {
  const Stack = createNativeStackNavigator<DiscoverStackParamList>();

  async function renderClinic(locale: 'en' | 'ar') {
    jest.spyOn(clinicService, 'getProfile').mockResolvedValue({
      name: 'Medora Central',
      addressLine: '22 Rainbow Street',
      city: 'Amman',
      country: 'Jordan',
      phone: '+962 6 400 0000',
      website: null,
    });
    jest.spyOn(clinicService, 'getOpeningHours').mockResolvedValue([]);
    jest.spyOn(clinicService, 'getHolidays').mockResolvedValue([]);
    jest.spyOn(doctorService, 'listDepartments').mockResolvedValue([]);
    const view = renderWithProviders(
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }} initialRouteName="Clinic">
          <Stack.Screen name="Clinic" component={ClinicScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
      { locale },
    );
    await act(async () => undefined);
    await waitFor(() => expect(view.getByTestId('clinic-call')).toBeTruthy());
    return view;
  }

  it('isolates the clinic phone in English', async () => {
    const view = await renderClinic('en');
    expect(view.getByTestId('clinic-call').props.accessibilityLabel).toBe(
      `Call ${LRI}+962 6 400 0000${PDI}`,
    );
  });

  it('isolates the clinic phone in Arabic', async () => {
    const view = await renderClinic('ar');
    expect(view.getByTestId('clinic-call').props.accessibilityLabel).toBe(
      `اتصل بـ ${LRI}+962 6 400 0000${PDI}`,
    );
  });

  async function renderHospital(locale: 'en' | 'ar') {
    jest.spyOn(hospitalService, 'getById').mockResolvedValue({
      id: 'HOS-1',
      name: 'Medora Clinic',
      description: null,
      phone: '+962 6 500 0000',
      clinics: [],
      locations: [],
      departments: [],
      specialties: [],
    });
    const props = {
      navigation: { navigate: jest.fn(), goBack: jest.fn() },
      route: { key: 'k', name: 'Hospital', params: { hospitalId: 'HOS-1' } },
    } as unknown as ComponentProps<typeof HospitalDetailScreen>;
    const view = renderWithProviders(<HospitalDetailScreen {...props} />, { locale });
    return view.findByTestId('hospital-call');
  }

  it('isolates the hospital phone in English', async () => {
    const button = await renderHospital('en');
    expect(button.props.accessibilityLabel).toBe(`Call ${LRI}+962 6 500 0000${PDI}`);
  });

  it('isolates the hospital phone in Arabic', async () => {
    const button = await renderHospital('ar');
    expect(button.props.accessibilityLabel).toBe(`اتصل على ${LRI}+962 6 500 0000${PDI}`);
  });
});
