import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';

import { EndpointNotImplementedError } from '@/api/seam';
import { renderWithProviders } from '@/test/render';

import type { NotificationPreferences } from './model/types';
import {
  DEFAULT_PREFERENCES,
  isCategoryLocked,
  isChannelAvailable,
  isTimeOfDay,
  PATIENT_CATEGORIES,
  PATIENT_CHANNELS,
  quietHoursIssue,
  setCategory,
  setChannel,
  setQuietHours,
} from './preferences';
import { NotificationPrefsScreen } from './screens/NotificationPrefsScreen';
import { notificationService } from './service';

/**
 * Notification settings — checklist O-06.
 *
 * The rules are tested as rules (pure, in every language at once) and
 * the screen is tested for the three things a rule cannot enforce on its
 * own: that the locked category is never rendered as a control, that the
 * unavailable channel is not either, and that a failed write puts the
 * switch back and says so.
 */

const PREFERENCES: NotificationPreferences = {
  ...DEFAULT_PREFERENCES,
  channels: { ...DEFAULT_PREFERENCES.channels, sms: false },
};

const installed: { mockRestore: () => void }[] = [];

/** The server answered, and said no. */
const REFUSED = Object.assign(new Error('refused'), {
  kind: 'validation' as const,
  fieldErrors: {},
});
/** No answer: the server may or may not have stored the change. */
const OFFLINE = Object.assign(new Error('offline'), { kind: 'network' as const });

function stub<K extends 'getPreferences' | 'updatePreferences'>(method: K) {
  const spy = jest.spyOn(notificationService, method);
  installed.push(spy);
  return spy;
}

function renderPrefs(preferences: NotificationPreferences = PREFERENCES) {
  stub('getPreferences').mockResolvedValue(preferences);
  return renderWithProviders(<NotificationPrefsScreen />);
}

/** A write held open, so the assertion in between sees only the optimism. */
function heldWrite() {
  let release!: (value: NotificationPreferences) => void;
  const promise = new Promise<NotificationPreferences>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    async release(value: NotificationPreferences) {
      release(value);
      await act(async () => {
        await promise;
      });
    },
  };
}

afterEach(() => {
  while (installed.length > 0) installed.pop()?.mockRestore();
});

describe('the rules (preferences.ts)', () => {
  it('refuses to switch a locked category off, and allows it on', () => {
    expect(isCategoryLocked('security')).toBe(true);
    expect(setCategory(PREFERENCES, 'security', false)).toBe(PREFERENCES);
    expect(setCategory(PREFERENCES, 'security', true).categories.security).toBe(true);
  });

  it('edits an ordinary category without touching its neighbours', () => {
    const next = setCategory(PREFERENCES, 'pharmacy', false);

    expect(next.categories.pharmacy).toBe(false);
    expect(next.categories.laboratory).toBe(true);
    // The write is a whole row, so what the screen does not render has
    // to survive it. `patients` and `ai` are deliberately off-screen.
    expect(next.categories.patients).toBe(PREFERENCES.categories.patients);
    expect(next.categories.ai).toBe(PREFERENCES.categories.ai);
  });

  it('leaves `desktop` alone when a channel changes', () => {
    const next = setChannel(PREFERENCES, 'email', false);

    expect(next.channels.email).toBe(false);
    expect(next.channels.desktop).toBe(PREFERENCES.channels.desktop);
  });

  it('does not pretend to edit a channel this build cannot deliver', () => {
    expect(isChannelAvailable('push')).toBe(false);
    expect(setChannel(PREFERENCES, 'push', false)).toBe(PREFERENCES);
  });

  it('accepts a 24-hour time and rejects everything else', () => {
    for (const valid of ['00:00', '09:30', '22:00', '23:59']) {
      expect(isTimeOfDay(valid)).toBe(true);
    }
    for (const invalid of ['24:00', '7:00', '22:60', '22-00', 'evening', '']) {
      expect(isTimeOfDay(invalid)).toBe(false);
    }
  });

  it('treats a window across midnight as normal and an empty one as wrong', () => {
    // The usual case, and the one a naive from < to check would reject.
    expect(quietHoursIssue('22:00', '07:00')).toBeNull();
    expect(quietHoursIssue('22:00', '22:00')).toBe('notificationPrefs.quietHours.identical');
    expect(quietHoursIssue('22:0', '07:00')).toBe('notificationPrefs.quietHours.invalid');
  });

  it('keeps the quiet window when only the switch moves', () => {
    const next = setQuietHours(PREFERENCES, { enabled: true });

    expect(next.quietHours).toEqual({ enabled: true, from: '22:00', to: '07:00' });
  });

  it('renders only channels and categories a patient can act on', () => {
    expect(PATIENT_CHANNELS).not.toContain('desktop');
    expect(PATIENT_CATEGORIES).not.toContain('patients');
    // Phase K is closed on AD-4. A preference row is a promise that the
    // feature exists.
    expect(PATIENT_CATEGORIES).not.toContain('ai');
  });
});

describe('the screen', () => {
  it('states that security alerts are always on instead of offering a switch', async () => {
    const { findByTestId, getByText } = renderPrefs();

    const row = await findByTestId('category-security');

    // A read-only row, not a checkbox: `Checkbox` marks itself
    // `accessibilityRole: 'checkbox'`, and the absence of that role is
    // the assertion — a control that snaps back is worse than no control.
    expect(row.props.accessibilityRole).not.toBe('checkbox');
    expect(getByText('Always on')).toBeTruthy();
  });

  it('does not offer to turn on a push notification it cannot send', async () => {
    const { findByTestId, getByText } = renderPrefs();

    const row = await findByTestId('channel-push');

    expect(row.props.accessibilityRole).not.toBe('checkbox');
    expect(getByText('Not available yet')).toBeTruthy();
  });

  it('says urgent alerts still arrive, whether quiet hours are on or off', async () => {
    const { findByTestId } = renderPrefs();

    // Visible before the switch is touched: it is what the patient needs
    // in order to decide, not a reassurance afterwards.
    expect(await findByTestId('quiet-hours-urgent-note')).toBeTruthy();
  });

  it('moves the switch on the tap, not on the response', async () => {
    const write = heldWrite();
    stub('updatePreferences').mockReturnValue(write.promise);
    const { findByTestId } = renderPrefs();

    const sms = await findByTestId('channel-sms');
    expect(sms.props.accessibilityState.checked).toBe(false);

    fireEvent.press(sms);

    await waitFor(() => {
      expect(sms.props.accessibilityState.checked).toBe(true);
    });

    await write.release({ ...PREFERENCES, channels: { ...PREFERENCES.channels, sms: true } });
  });

  it('puts the switch back and says so when the server refuses', async () => {
    stub('updatePreferences').mockRejectedValue(REFUSED);
    const { findByTestId, findByText, queryByTestId } = renderPrefs();

    const sms = await findByTestId('channel-sms');
    fireEvent.press(sms);

    expect(await findByText('That setting could not be saved. It has been put back.')).toBeTruthy();
    await waitFor(() => {
      expect(sms.props.accessibilityState.checked).toBe(false);
    });
    expect(queryByTestId('prefs-unconfirmed')).toBeNull();
  });

  it('shows the quiet window once both times are valid, and the fault while one is not', async () => {
    stub('updatePreferences').mockImplementation((next) => Promise.resolve(next));
    const { findByTestId, queryByTestId } = renderPrefs({
      ...PREFERENCES,
      quietHours: { enabled: true, from: '22:00', to: '07:00' },
    });

    const to = await findByTestId('quiet-hours-to');
    fireEvent.changeText(to, '07:0');

    await waitFor(() => {
      expect(queryByTestId('quiet-hours-error')).not.toBeNull();
    });
    expect(queryByTestId('quiet-hours-window')).toBeNull();

    fireEvent.changeText(to, '07:05');

    await waitFor(() => {
      expect(queryByTestId('quiet-hours-window')).not.toBeNull();
    });
  });

  it('walks From → To on the keyboard and keeps each field to an HH:MM-shaped entry', async () => {
    stub('updatePreferences').mockImplementation((next) => Promise.resolve(next));
    const { findByTestId } = renderPrefs({
      ...PREFERENCES,
      quietHours: { enabled: true, from: '22:00', to: '07:00' },
    });

    const from = await findByTestId('quiet-hours-from');
    const to = await findByTestId('quiet-hours-to');

    expect(from.props.returnKeyType).toBe('next');
    expect(to.props.returnKeyType).toBe('done');
    for (const field of [from, to]) {
      expect(field.props.maxLength).toBe(5);
      expect(field.props.autoCorrect).toBe(false);
      expect(field.props.autoCapitalize).toBe('none');
    }
  });

  it('says the settings are not available yet rather than showing invented ones', async () => {
    // A service that refuses by name (a build whose adapter cannot reach
    // the route) must not make the screen fall back to its own defaults.
    stub('getPreferences').mockRejectedValue(
      new EndpointNotImplementedError('BE-00', 'capability.messages'),
    );
    const { findByText, queryByTestId } = renderWithProviders(<NotificationPrefsScreen />);

    expect(await findByText(/not available yet/i)).toBeTruthy();
    expect(queryByTestId('category-security')).toBeNull();
  });
});

describe('two edits in quick succession', () => {
  it('keeps the second while the first is still being saved, and stores them in order', async () => {
    let stored = PREFERENCES;
    const releases: (() => void)[] = [];
    const read = stub('getPreferences').mockImplementation(() => Promise.resolve(stored));
    const write = stub('updatePreferences').mockImplementation(
      (next) =>
        new Promise((resolve) => {
          releases.push(() => {
            stored = next;
            resolve(next);
          });
        }),
    );
    const { findByTestId } = renderWithProviders(<NotificationPrefsScreen />);

    const sms = await findByTestId('channel-sms');
    const email = await findByTestId('channel-email');
    await act(async () => {
      fireEvent.press(sms);
    });
    await waitFor(() => expect(sms.props.accessibilityState.checked).toBe(true));
    await act(async () => {
      fireEvent.press(email);
    });
    await waitFor(() => expect(email.props.accessibilityState.checked).toBe(false));

    // The first write lands while the second has not.
    await act(async () => {
      releases[0]?.();
    });
    // Long enough for a re-read to have come back, had one been sent.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(sms.props.accessibilityState.checked).toBe(true);
    expect(email.props.accessibilityState.checked).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    await act(async () => {
      releases[1]?.();
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(stored.channels).toMatchObject({ sms: true, email: false });
    expect(email.props.accessibilityState.checked).toBe(false);
  });
});

describe('a save that fails because the connection is gone', () => {
  it('keeps the settings on screen when the re-read after it fails too', async () => {
    const read = stub('getPreferences')
      .mockResolvedValueOnce(PREFERENCES)
      .mockRejectedValue(OFFLINE);
    stub('updatePreferences').mockRejectedValue(OFFLINE);
    const { findByTestId, getByTestId } = renderWithProviders(<NotificationPrefsScreen />);

    const sms = await findByTestId('channel-sms');
    await act(async () => {
      fireEvent.press(sms);
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

    expect(getByTestId('channel-sms').props.accessibilityState.checked).toBe(false);
  });
});

/**
 * Two overlapping saves, every way they can end, with the re-read after them
 * failing too, so the screen has only its own bookkeeping to go on. What it
 * shows must be what the server holds.
 */
describe('two overlapping saves, and no re-read to correct the screen', () => {
  it.each([
    ['success', 'success', { sms: true, email: false }],
    ['fail', 'fail', { sms: false, email: true }],
    ['fail', 'success', { sms: false, email: false }],
    ['success', 'fail', { sms: true, email: true }],
  ] as const)('%s, then %s: shows what is stored', async (first, second, expected) => {
    let stored = PREFERENCES;
    const releases: (() => void)[] = [];
    const outcomes = [first, second];
    const read = stub('getPreferences')
      .mockResolvedValueOnce(PREFERENCES)
      .mockRejectedValue(OFFLINE);
    const write = stub('updatePreferences').mockImplementation(
      (next) =>
        new Promise((resolve, reject) => {
          const outcome = outcomes[releases.length];
          releases.push(() => {
            if (outcome === 'fail') return reject(REFUSED);
            stored = next;
            resolve(next);
          });
        }),
    );
    const { findByTestId } = renderWithProviders(<NotificationPrefsScreen />);
    const checked = async (id: string) =>
      (await findByTestId(id)).props.accessibilityState.checked as boolean;

    fireEvent.press(await findByTestId('channel-sms'));
    await waitFor(async () => expect(await checked('channel-sms')).toBe(true));
    fireEvent.press(await findByTestId('channel-email'));
    await waitFor(async () => expect(await checked('channel-email')).toBe(false));

    await waitFor(() => expect(releases).toHaveLength(1));
    await act(async () => releases[0]?.());
    await waitFor(() => expect(releases).toHaveLength(2));
    await act(async () => releases[1]?.());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

    expect(stored.channels).toMatchObject(expected);
    expect({ sms: await checked('channel-sms'), email: await checked('channel-email') }).toEqual(
      expected,
    );
    // Refused once is refused: no third write, and none carrying it along.
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[0].channels.sms).toBe(first === 'success');
  });

  it('puts the quiet hours fields back when their save is refused', async () => {
    stub('updatePreferences').mockRejectedValue(REFUSED);
    const { findByTestId, findByText } = renderPrefs({
      ...PREFERENCES,
      quietHours: { enabled: true, from: '22:00', to: '07:00' },
    });

    fireEvent.changeText(await findByTestId('quiet-hours-to'), '08:00');
    expect(await findByText('That setting could not be saved. It has been put back.')).toBeTruthy();
    await waitFor(async () =>
      expect((await findByTestId('quiet-hours-to')).props.value).toBe('07:00'),
    );
  });
});

/**
 * #480: the server stored the change and the answer never arrived. The screen
 * said "put back" and went on showing the old value as if it were the server's.
 */
describe('a save whose answer is lost', () => {
  const PUT_BACK = 'That setting could not be saved. It has been put back.';

  /** Stores every write; loses the answer to the first `lost` of them. */
  function server({ lost = 1 } = {}) {
    const state = { stored: PREFERENCES, readable: true };
    const read = stub('getPreferences').mockImplementation(() =>
      state.readable ? Promise.resolve(state.stored) : Promise.reject(OFFLINE),
    );
    let writes = 0;
    stub('updatePreferences').mockImplementation((next) => {
      state.stored = next;
      writes += 1;
      return writes <= lost ? Promise.reject(OFFLINE) : Promise.resolve(next);
    });
    return { state, read };
  }

  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

  async function turnLaboratoryOff({ readable }: { readonly readable: boolean }) {
    const { state, read } = server();
    const screen = renderWithProviders(<NotificationPrefsScreen />);
    const laboratory = await screen.findByTestId('category-laboratory');
    expect(laboratory.props.accessibilityState.checked).toBe(true);

    state.readable = readable;
    await act(async () => {
      fireEvent.press(laboratory);
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await settle();
    expect(state.stored.categories.laboratory).toBe(false);
    const shown = () =>
      screen.getByTestId('category-laboratory').props.accessibilityState.checked as boolean;
    return { ...screen, state, read, shown };
  }

  it('and the re-read fails: says the settings may not be the saved ones, and never "put back"', async () => {
    const { getByTestId, queryByText } = await turnLaboratoryOff({ readable: false });

    expect(getByTestId('prefs-unconfirmed')).toBeTruthy();
    expect(queryByText(PUT_BACK)).toBeNull();
  });

  it('and the re-read succeeds: shows what the server holds, with no doubt left', async () => {
    const { shown, queryByTestId, queryByText } = await turnLaboratoryOff({ readable: true });

    expect(shown()).toBe(false);
    expect(queryByTestId('prefs-unconfirmed')).toBeNull();
    expect(queryByText(PUT_BACK)).toBeNull();
  });

  it('reads again when the connection returns, and drops the notice', async () => {
    const { state, shown, queryByTestId } = await turnLaboratoryOff({ readable: false });

    state.readable = true;
    try {
      await act(async () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      await waitFor(() => expect(shown()).toBe(false));
      expect(queryByTestId('prefs-unconfirmed')).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('reads again on "Check again", and keeps the notice while that fails', async () => {
    const { state, read, shown, getByTestId, queryByTestId } = await turnLaboratoryOff({
      readable: false,
    });

    await act(async () => {
      fireEvent.press(getByTestId('prefs-unconfirmed-check'));
    });
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(getByTestId('prefs-unconfirmed')).toBeTruthy();

    state.readable = true;
    await act(async () => {
      fireEvent.press(getByTestId('prefs-unconfirmed-check'));
    });
    await waitFor(() => expect(shown()).toBe(false));
    expect(queryByTestId('prefs-unconfirmed')).toBeNull();
  });

  it('drops the notice when a later save is answered, whose row is the whole server row', async () => {
    const { state, getByTestId, queryByTestId } = await turnLaboratoryOff({ readable: false });

    await act(async () => {
      fireEvent.press(getByTestId('category-pharmacy'));
    });
    await settle();
    expect(queryByTestId('prefs-unconfirmed')).toBeNull();
    for (const category of ['laboratory', 'pharmacy'] as const) {
      expect(getByTestId(`category-${category}`).props.accessibilityState.checked).toBe(
        state.stored.categories[category],
      );
    }
  });
});
