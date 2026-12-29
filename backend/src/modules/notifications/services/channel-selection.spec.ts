import { describe, expect, it } from 'vitest';

import {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
} from '../../../generated/prisma/enums';

import {
  CHANNELS,
  DEFAULT_PREFERENCES,
  inQuietHours,
  QUIET_HOURS,
  selectChannels,
  usableTimeZone,
  type ChannelPreferences,
} from './channel-selection';

/**
 * Channel selection — RM M19.4.
 *
 * > ✅ Verify: both rule tests.
 *
 * The two rules are `categories.security` staying on and quiet hours
 * never suppressing critical alerts. The first is a database CHECK and
 * is asserted over HTTP in `notification-fanout.e2e-spec.ts`; what is
 * tested here is that this function would not suppress the category even
 * if the column somehow were false, and that a critical notification
 * goes out mid-quiet-hours.
 *
 * Everything here is a pure function over a preferences row, so the
 * clock is a parameter rather than something to fake.
 */
const AT = (hour: number, minute = 0) => new Date(Date.UTC(2026, 8, 18, hour, minute));
const TIME = (hour: number, minute = 0) => new Date(Date.UTC(1970, 0, 1, hour, minute));

function prefs(overrides: Partial<ChannelPreferences> = {}): ChannelPreferences {
  return { ...DEFAULT_PREFERENCES, ...overrides };
}

function statusOf(decisions: readonly { channel: string; status: string }[], channel: string) {
  return decisions.find((decision) => decision.channel === channel)?.status;
}

describe('every channel gets a row', () => {
  it('returns one decision per channel, always', () => {
    const decisions = selectChannels({
      prefs: prefs(),
      category: NotificationCategory.APPOINTMENTS,
      priority: NotificationPriority.NORMAL,
      now: AT(12),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    expect(decisions).toHaveLength(CHANNELS.length);
    expect(decisions.map((decision) => decision.channel)).toEqual([...CHANNELS]);
  });

  /**
   * A missing row would read as "never attempted"; the column's own
   * comment says `skipped` exists so that a deliberate suppression is
   * distinguishable from one.
   */
  it('marks a disabled channel skipped rather than omitting it', () => {
    const decisions = selectChannels({
      prefs: prefs({ channelSms: false }),
      category: NotificationCategory.APPOINTMENTS,
      priority: NotificationPriority.NORMAL,
      now: AT(12),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    expect(statusOf(decisions, NotificationChannel.SMS)).toBe('skipped');
    expect(decisions.find((d) => d.channel === NotificationChannel.SMS)?.reason).toBe(
      'channel-off',
    );
    expect(statusOf(decisions, NotificationChannel.EMAIL)).toBe('pending');
  });

  it('skips every channel when the category is off, and says which rule did it', () => {
    const decisions = selectChannels({
      prefs: prefs({ catAppointments: false }),
      category: NotificationCategory.APPOINTMENTS,
      priority: NotificationPriority.NORMAL,
      now: AT(12),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    expect(decisions.every((decision) => decision.status === 'skipped')).toBe(true);
    // The channels that were themselves off report `channel-off`; the
    // rest report the category. The order of the checks is what makes
    // the reason answer "why was this not sent" precisely.
    expect(decisions.find((d) => d.channel === NotificationChannel.EMAIL)?.reason).toBe(
      'category-off',
    );
    expect(decisions.find((d) => d.channel === NotificationChannel.SMS)?.reason).toBe(
      'channel-off',
    );
  });

  it('does not suppress security even if its column were false', () => {
    // The CHECK makes this unreachable through the API; the function is
    // written so that the guarantee does not depend on the CHECK alone.
    const decisions = selectChannels({
      prefs: prefs({ catSecurity: false, catAppointments: false }),
      category: NotificationCategory.SECURITY,
      priority: NotificationPriority.NORMAL,
      now: AT(12),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    expect(statusOf(decisions, NotificationChannel.EMAIL)).toBe('skipped');
  });
});

describe('quiet hours', () => {
  const quiet = prefs({ quietHoursEnabled: true, quietFrom: TIME(22), quietTo: TIME(7) });

  it('is inactive when disabled, whatever the clock says', () => {
    expect(inQuietHours(prefs({ quietFrom: TIME(22), quietTo: TIME(7) }), AT(23), 'UTC')).toBe(false);
  });

  it('wraps midnight', () => {
    expect(inQuietHours(quiet, AT(23), 'UTC')).toBe(true);
    expect(inQuietHours(quiet, AT(2), 'UTC')).toBe(true);
    expect(inQuietHours(quiet, AT(6, 59), 'UTC')).toBe(true);
  });

  it('ends exactly at `to`, and has not begun at one minute before `from`', () => {
    expect(inQuietHours(quiet, AT(7), 'UTC')).toBe(false);
    expect(inQuietHours(quiet, AT(21, 59), 'UTC')).toBe(false);
    expect(inQuietHours(quiet, AT(22), 'UTC')).toBe(true);
  });

  /**
   * A daytime window is a legal configuration and must not be read as
   * its own complement — the wrap test is `from > to`, not an assumption
   * that quiet hours are always overnight.
   */
  it('handles a window that does not wrap', () => {
    const daytime = prefs({ quietHoursEnabled: true, quietFrom: TIME(9), quietTo: TIME(17) });

    expect(inQuietHours(daytime, AT(12), 'UTC')).toBe(true);
    expect(inQuietHours(daytime, AT(8), 'UTC')).toBe(false);
    expect(inQuietHours(daytime, AT(18), 'UTC')).toBe(false);
  });

  it('suppresses nothing when the window is empty', () => {
    const empty = prefs({ quietHoursEnabled: true, quietFrom: TIME(22), quietTo: TIME(22) });

    expect(inQuietHours(empty, AT(22), 'UTC')).toBe(false);
    expect(inQuietHours(empty, AT(3), 'UTC')).toBe(false);
  });

  it('holds the email of a normal notification raised inside the window, and skips the other channels', () => {
    const decisions = selectChannels({
      prefs: quiet,
      category: NotificationCategory.APPOINTMENTS,
      priority: NotificationPriority.NORMAL,
      now: AT(23),
      safetyCritical: false,
      timeZone: 'UTC',
    });
    const of = (channel: NotificationChannel) => decisions.find((d) => d.channel === channel);

    expect(of(NotificationChannel.EMAIL)).toMatchObject({ status: 'pending', reason: QUIET_HOURS });
    expect(of(NotificationChannel.PUSH)).toMatchObject({ status: 'skipped', reason: QUIET_HOURS });
    expect(of(NotificationChannel.IN_APP)).toMatchObject({ status: 'skipped', reason: QUIET_HOURS });
  });

  /**
   * M19.4's second rule, and the one with a clinical consequence: a
   * critical alert that waited until 07:00 is the failure the rule
   * exists to prevent.
   */
  it('never suppresses a critical notification', () => {
    const decisions = selectChannels({
      prefs: quiet,
      category: NotificationCategory.LABORATORY,
      priority: NotificationPriority.CRITICAL,
      now: AT(3),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    expect(decisions.find((d) => d.channel === NotificationChannel.EMAIL)).toMatchObject({
      status: 'pending',
      reason: null,
    });
    expect(statusOf(decisions, NotificationChannel.PUSH)).toBe('pending');
  });

  /**
   * The override is on urgency, not on the laboratory category — an
   * `important` lab notification is still quiet-hours material, and a
   * critical notification from any category is not.
   */
  it('overrides on priority rather than on category', () => {
    const importantLab = selectChannels({
      prefs: quiet,
      category: NotificationCategory.LABORATORY,
      priority: NotificationPriority.IMPORTANT,
      now: AT(3),
      safetyCritical: false,
      timeZone: 'UTC',
    });
    const criticalSystem = selectChannels({
      prefs: quiet,
      category: NotificationCategory.SYSTEM,
      priority: NotificationPriority.CRITICAL,
      now: AT(3),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    expect(importantLab.find((d) => d.channel === NotificationChannel.EMAIL)?.reason).toBe(QUIET_HOURS);
    expect(criticalSystem.find((d) => d.channel === NotificationChannel.EMAIL)?.reason).toBeNull();
  });

  it('still respects an off channel for a critical notification', () => {
    const decisions = selectChannels({
      prefs: { ...quiet, channelSms: false },
      category: NotificationCategory.LABORATORY,
      priority: NotificationPriority.CRITICAL,
      now: AT(3),
      safetyCritical: false,
      timeZone: 'UTC',
    });

    // Urgency overrides the *clock*, not the user's channel choice: a
    // patient who never gave a mobile number is not paged by SMS.
    expect(statusOf(decisions, NotificationChannel.SMS)).toBe('skipped');
  });
});

describe('quiet hours on the hospital’s clock (#480)', () => {
  const at = (iso: string) => new Date(iso);
  const quiet = prefs({ quietHoursEnabled: true }); // 22:00 to 07:00

  it.each([
    // Cairo is UTC+2 in winter and UTC+3 in summer.
    ['winter, 21:59 in Cairo', '2026-12-27T19:59:00Z', 'Africa/Cairo', false],
    ['winter, 22:00 in Cairo', '2026-12-27T20:00:00Z', 'Africa/Cairo', true],
    ['winter, 06:59 in Cairo', '2026-12-28T04:59:00Z', 'Africa/Cairo', true],
    ['winter, 07:00 in Cairo', '2026-12-28T05:00:00Z', 'Africa/Cairo', false],
    ['summer, 22:00 in Cairo', '2026-07-01T19:00:00Z', 'Africa/Cairo', true],
    ['summer, 07:00 in Cairo', '2026-07-01T04:00:00Z', 'Africa/Cairo', false],
    ['the same instant in Tokyo, 05:00', '2026-12-27T20:00:00Z', 'Asia/Tokyo', true],
    ['the same instant in New York, 15:00', '2026-12-27T20:00:00Z', 'America/New_York', false],
    ['midnight in Cairo', '2026-12-27T22:00:00Z', 'Africa/Cairo', true],
  ])('%s', (_what, iso, zone, expected) => {
    expect(inQuietHours(quiet, at(iso), zone)).toBe(expected);
  });

  it('uses the first zone it can read, and UTC when there is none', () => {
    expect(usableTimeZone('Africa/Cairo', 'Asia/Tokyo')).toBe('Africa/Cairo');
    expect(usableTimeZone('Not/AZone', 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(usableTimeZone(undefined, '', 5)).toBe('UTC');
  });
});

describe('a safety-critical notice (#480)', () => {
  const decide = (overrides: Partial<ChannelPreferences>, safetyCritical: boolean) =>
    selectChannels({
      prefs: prefs({ catLaboratory: false, ...overrides }),
      category: NotificationCategory.LABORATORY,
      priority: NotificationPriority.CRITICAL,
      safetyCritical,
      now: AT(12),
      timeZone: 'UTC',
    });

  it('ignores a category that is off', () => {
    expect(statusOf(decide({}, true), NotificationChannel.EMAIL)).toBe('pending');
    expect(statusOf(decide({}, true), NotificationChannel.IN_APP)).toBe('pending');
  });

  it('is granted by the rule, not by a critical priority', () => {
    expect(decide({}, false).every((decision) => decision.status === 'skipped')).toBe(true);
  });

  it('does not turn on a channel that is off', () => {
    const email = decide({ channelEmail: false }, true).find((d) => d.channel === NotificationChannel.EMAIL);
    expect(email).toMatchObject({ status: 'skipped', reason: 'channel-off' });
  });
});
