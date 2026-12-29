import { onlineManager, useQuery } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';

import { EndpointNotImplementedError } from '@/api/seam';
import { ResponseContractError } from '@/schemas/envelope';
import { renderWithProviders } from '@/test/render';

import { notificationKeys } from './keys';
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
import { isSaveOutcomeUnknown } from './save-outcome';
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

/** The server's own answer: nothing was stored. */
const REFUSED = Object.assign(new Error('refused'), {
  kind: 'validation' as const,
  fieldErrors: {},
});
const PUT_BACK = 'That setting could not be saved. It has been put back.';

const installed: { mockRestore: () => void }[] = [];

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

  it('puts the switch back and says so when the server refuses the write', async () => {
    stub('updatePreferences').mockRejectedValue(REFUSED);
    const { findByTestId, findByText, queryByTestId } = renderPrefs();

    const sms = await findByTestId('channel-sms');
    fireEvent.press(sms);

    expect(await findByText(PUT_BACK)).toBeTruthy();
    await waitFor(() => {
      expect(sms.props.accessibilityState.checked).toBe(false);
    });
    expect(queryByTestId('notification-prefs-unconfirmed')).toBeNull();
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
    const offline = Object.assign(new Error('offline'), { kind: 'network' as const });
    const read = stub('getPreferences')
      .mockResolvedValueOnce(PREFERENCES)
      .mockRejectedValue(offline);
    stub('updatePreferences').mockRejectedValue(offline);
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
  const OFFLINE = Object.assign(new Error('offline'), { kind: 'network' as const });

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
            if (outcome === 'fail') return reject(OFFLINE);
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
 * #480. The save reached the server and its answer did not come back. The
 * fake below stores the row (or does not), then fails as a dropped
 * connection does.
 */
describe('a save whose answer was lost', () => {
  const OFFLINE = Object.assign(new Error('offline'), { kind: 'network' as const });
  const BANNER = 'notification-prefs-unconfirmed';
  const LAB = 'category-laboratory';

  // Waits below compare with null first: printing a found element, which a
  // failed `toBeNull()` does on every poll, takes longer than the wait itself.

  /** `reads` is switched off to make every re-read fail too. */
  function server({ stores }: { readonly stores: boolean }) {
    const state = { stored: PREFERENCES, reads: true };
    const read = stub('getPreferences').mockImplementation(() =>
      state.reads ? Promise.resolve(state.stored) : Promise.reject(OFFLINE),
    );
    const write = stub('updatePreferences').mockImplementation((next) => {
      if (stores) state.stored = next;
      return Promise.reject(OFFLINE);
    });
    return { state, read, write };
  }

  const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

  it('and the re-read fails: marks the setting, and never says it was put back', async () => {
    const { state } = server({ stores: true });
    const { findByTestId, getByTestId, queryByText, queryByTestId } = renderWithProviders(
      <NotificationPrefsScreen />,
    );
    const lab = await findByTestId(LAB);
    state.reads = false;
    fireEvent.press(lab);

    expect(await findByTestId(BANNER)).toBeTruthy();
    await pause();
    expect(getByTestId(`${LAB}-unconfirmed`)).toBeTruthy();
    // Only the setting that was being changed is in doubt.
    expect(queryByTestId('category-pharmacy-unconfirmed')).toBeNull();
    expect(queryByText(PUT_BACK)).toBeNull();
  });

  it('and the re-read finds it stored: shows it, with nothing left in doubt', async () => {
    server({ stores: true });
    const { findByTestId, getByTestId, queryByText, queryByTestId } = renderWithProviders(
      <NotificationPrefsScreen />,
    );
    fireEvent.press(await findByTestId(LAB));

    await waitFor(() => expect(getByTestId(LAB).props.accessibilityState.checked).toBe(false));
    await waitFor(() => expect(queryByTestId(BANNER) === null).toBe(true));
    await pause();
    expect(getByTestId(LAB).props.accessibilityState.checked).toBe(false);
    expect(queryByText(PUT_BACK)).toBeNull();
  });

  it('and the re-read finds it was not stored: puts it back and says so', async () => {
    server({ stores: false });
    const { findByTestId, findByText, getByTestId, queryByTestId } = renderWithProviders(
      <NotificationPrefsScreen />,
    );
    fireEvent.press(await findByTestId(LAB));

    expect(await findByText(PUT_BACK)).toBeTruthy();
    expect(getByTestId(LAB).props.accessibilityState.checked).toBe(true);
    expect(queryByTestId(BANNER)).toBeNull();
  });

  it.each(['the connection returns', 'the patient checks again'])(
    'asks the server again when %s',
    async (how) => {
      const { state } = server({ stores: true });
      const { findByTestId, getByTestId, queryByTestId, queryClient } = renderWithProviders(
        <NotificationPrefsScreen />,
      );
      const lab = await findByTestId(LAB);
      // As in the app (`createQueryClient`): it re-reads on reconnect, and treats
      // a row as fresh for 30 seconds, which a lost save must outrank.
      queryClient.setDefaultOptions({
        queries: {
          ...queryClient.getDefaultOptions().queries,
          refetchOnReconnect: true,
          staleTime: 30_000,
        },
      });
      state.reads = false;
      act(() => onlineManager.setOnline(false));
      fireEvent.press(lab);
      expect(await findByTestId(BANNER)).toBeTruthy();
      await pause();

      state.reads = true;
      if (how === 'the connection returns') act(() => onlineManager.setOnline(true));
      else fireEvent.press(getByTestId('notification-prefs-check'));

      await waitFor(() => expect(queryByTestId(BANNER) === null).toBe(true));
      expect(getByTestId(LAB).props.accessibilityState.checked).toBe(false);
    },
  );

  it('is still marked for a patient who leaves the screen and comes back', async () => {
    const { state } = server({ stores: true });
    // The app keeps an unused row for five minutes; the test client does not,
    // so something else has to be holding it.
    function Holder({ open }: { readonly open: boolean }) {
      useQuery({ queryKey: notificationKeys.preferences(), enabled: false });
      return open ? <NotificationPrefsScreen /> : null;
    }
    const { findByTestId, queryByTestId, rerender } = renderWithProviders(<Holder open />);
    const lab = await findByTestId(LAB);
    state.reads = false;
    fireEvent.press(lab);
    expect(await findByTestId(BANNER)).toBeTruthy();
    await pause();

    rerender(<Holder open={false} />);
    expect(queryByTestId(BANNER)).toBeNull();
    rerender(<Holder open />);

    expect(await findByTestId(`${LAB}-unconfirmed`)).toBeTruthy();
  });

  it('is not reported as unsaved once the patient has saved it again', async () => {
    const { state, write } = server({ stores: false });
    const { findByTestId, queryByTestId, queryByText } = renderWithProviders(
      <NotificationPrefsScreen />,
    );
    const lab = await findByTestId(LAB);
    state.reads = false;
    // OFF is lost and was not stored. Pressing again asks for OFF, and that
    // one is saved: what the patient wanted is now what the server holds.
    fireEvent.press(lab);
    expect(await findByTestId(BANNER)).toBeTruthy();
    await pause();
    write.mockImplementation((next) => {
      state.stored = next;
      return Promise.resolve(next);
    });
    state.reads = true;
    fireEvent.press(await findByTestId(LAB));

    await waitFor(() => expect(queryByTestId(BANNER) === null).toBe(true));
    await pause();
    expect(state.stored.categories.laboratory).toBe(false);
    expect(queryByText(PUT_BACK)).toBeNull();
  });

  it('is not reported as unsaved once the patient has chosen something else', async () => {
    const { state, write } = server({ stores: false });
    state.stored = {
      ...PREFERENCES,
      quietHours: { enabled: true, from: '22:00', to: '07:00' },
    };
    const { findByTestId, getByTestId, queryByTestId, queryByText } = renderWithProviders(
      <NotificationPrefsScreen />,
    );
    const to = await findByTestId('quiet-hours-to');
    state.reads = false;
    fireEvent.changeText(to, '08:00');
    expect(await findByTestId('quiet-hours-unconfirmed')).toBeTruthy();
    await pause();
    write.mockImplementation((next) => {
      state.stored = next;
      return Promise.resolve(next);
    });
    state.reads = true;
    fireEvent.changeText(getByTestId('quiet-hours-to'), '09:00');

    await waitFor(() => expect(queryByTestId(BANNER) === null).toBe(true));
    await pause();
    expect(state.stored.quietHours.to).toBe('09:00');
    expect(queryByText(PUT_BACK)).toBeNull();
  });
});

describe('which failures leave a save in doubt (save-outcome.ts)', () => {
  it.each([
    ['no connection', { kind: 'network' }],
    ['a timeout', { kind: 'timeout' }],
    ['a server failure', { kind: 'server', ref: 'r', status: 500 }],
    ['a gateway failure', { kind: 'server', ref: 'r', status: 502 }],
    ['an unreadable answer', new ResponseContractError('me/notification-preferences', [])],
  ])('%s does', (_label, error) => {
    expect(isSaveOutcomeUnknown(error)).toBe(true);
  });

  it.each([
    ['a validation refusal', { kind: 'validation', fieldErrors: {} }],
    ['forbidden', { kind: 'forbidden' }],
    ['rate limited', { kind: 'rate_limited', retryAfterSeconds: 5 }],
    ['not implemented', { kind: 'server', ref: 'r', status: 501 }],
    ['a method the server does not accept', { kind: 'server', ref: 'r', status: 405 }],
    [
      'an endpoint this build does not have',
      new EndpointNotImplementedError('X', 'capability.messages'),
    ],
  ])('%s does not', (_label, error) => {
    expect(isSaveOutcomeUnknown(error)).toBe(false);
  });
});
