import { useCallback, useEffect, useRef, useState } from 'react';

import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { StyleSheet, View } from 'react-native';

import { headingA11y } from '@/accessibility/a11y';
import { captureLive } from '@/api/live-cache';
import {
  AsyncBoundary,
  Button,
  Card,
  Divider,
  Input,
  ListItem,
  Screen,
  Section,
  Text,
  useToast,
} from '@/components';
import { Checkbox } from '@/components/form/Checkbox';
import { useFieldChain } from '@/components/form/useFieldChain';
import { useT, type MessageKey, type TranslateFn } from '@/i18n';
import { useTheme } from '@/theme';
import type { NotificationCategory } from '@/types/vocabularies';

import { notificationKeys } from '../keys';
import type { NotificationChannel, NotificationPreferences } from '../model/types';
import {
  isCategoryLocked,
  isChannelAvailable,
  PATIENT_CATEGORIES,
  PATIENT_CHANNELS,
  quietHoursIssue,
  setCategory,
  setChannel,
  setQuietHours,
} from '../preferences';
import { isSaveOutcomeUnknown, UnconfirmedSaveError } from '../save-outcome';
import { notificationService } from '../service';

/**
 * Notification settings — checklist O-06.
 *
 * ── The row is the server's ──────────────────────────────────────────
 *
 * `GET`/`PUT /me/notification-preferences` (M19.4) holds it; every edit
 * is a whole-row `PUT`, shown at once and put back with a toast when the
 * server refuses. A read that fails renders the error
 * state, never defaults — settings that are not the patient's are worse
 * than none. `preferences.ts` carries the rules; this file is the
 * rendering of them.
 *
 * ── Two controls that are deliberately not controls ──────────────────
 *
 * **Security alerts** render as a read-only row saying *Always on*, not
 * as a switch that snaps back. The server answers 422 and the column
 * carries a CHECK, so a switch would be an offer this app cannot honour
 * — and the patient deserves the reason rather than the bounce.
 *
 * **Push** renders the same way, for the opposite reason: the setting is
 * legal and the delivery does not exist (BE-12). A patient who turns
 * push on and then hears nothing for a week has been told something
 * untrue by a control that worked perfectly.
 *
 * ── Why the writes are optimistic ────────────────────────────────────
 *
 * `optimistic.ts` allows optimism only where this client already knows
 * the server's answer, and forbids it on anything a clinician owns. A
 * preference is the patient's own choice about their own account, which
 * is the same category as a notification's read state — the one example
 * that module names as legitimate. The single rule the server could
 * refuse on is the locked category, and this screen never offers it.
 *
 * A refusal rolls the switch back **and says so**: a switch that
 * silently returns to its old position is a patient who believes they
 * have turned off a text message they will keep receiving.
 *
 * ── A lost answer is not a refusal (#480) ────────────────────────────
 *
 * When the connection drops after a save was sent, the server may hold
 * either value. The screen shows the last row the server confirmed, marks
 * each setting the lost save would have changed as not confirmed, and asks
 * again: at once, when the connection returns, and on "Check again". Only a
 * row from the server clears the marks. If that row shows the change was
 * not stored, the patient is told then.
 */

const CHANNEL_LABEL: Record<NotificationChannel, MessageKey> = {
  push: 'notificationPrefs.channel.push',
  inApp: 'notificationPrefs.channel.inApp',
  email: 'notificationPrefs.channel.email',
  sms: 'notificationPrefs.channel.sms',
  // Never rendered — see `preferences.ts`. Present so the record is
  // total and adding a channel is a compile error here rather than a
  // blank row on the screen.
  desktop: 'notificationPrefs.channel.inApp',
};

const CHANNEL_BODY: Record<NotificationChannel, MessageKey> = {
  push: 'notificationPrefs.channel.push.body',
  inApp: 'notificationPrefs.channel.inApp.body',
  email: 'notificationPrefs.channel.email.body',
  sms: 'notificationPrefs.channel.sms.body',
  desktop: 'notificationPrefs.channel.inApp.body',
};

/**
 * Category copy, keyed by the backend's own literal — `medical-records`,
 * not `medicalRecords`. The vocabulary is law (`vocabularies.ts`), and a
 * prettier local spelling here is a mapping table nobody asked for.
 */
const CATEGORY_LABEL: Record<NotificationCategory, MessageKey> = {
  appointments: 'notificationPrefs.category.appointments',
  'medical-records': 'notificationPrefs.category.medical-records',
  laboratory: 'notificationPrefs.category.laboratory',
  pharmacy: 'notificationPrefs.category.pharmacy',
  system: 'notificationPrefs.category.system',
  security: 'notificationPrefs.category.security',
  // Not rendered: a clinician's roster feed, and a feature AD-4 has not
  // approved. Both are preserved through every write.
  patients: 'notificationPrefs.category.system',
  ai: 'notificationPrefs.category.system',
};

const CATEGORY_BODY: Record<NotificationCategory, MessageKey> = {
  appointments: 'notificationPrefs.category.appointments.body',
  'medical-records': 'notificationPrefs.category.medical-records.body',
  laboratory: 'notificationPrefs.category.laboratory.body',
  pharmacy: 'notificationPrefs.category.pharmacy.body',
  system: 'notificationPrefs.category.system.body',
  security: 'notificationPrefs.category.security.body',
  patients: 'notificationPrefs.category.system.body',
  ai: 'notificationPrefs.category.system.body',
};

/**
 * One switch, with its explanation underneath.
 *
 * The description is outside `Checkbox`'s label rather than appended to
 * it: a screen reader reads the label on focus and the body when the
 * user asks for it, and a two-sentence accessibility label is a
 * two-sentence announcement on every pass through the list.
 */
function ToggleRow({
  label,
  body,
  checked,
  onChange,
  unconfirmed,
  testID,
}: {
  readonly label: string;
  readonly body: string;
  readonly checked: boolean;
  /** A save that would change this got no answer. */
  readonly unconfirmed: boolean;
  readonly onChange: (next: boolean) => void;
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ rowGap: theme.space[1] }}>
      <Checkbox label={label} checked={checked} onChange={onChange} testID={testID} />
      {unconfirmed ? <UnconfirmedMark testID={`${testID}-unconfirmed`} /> : null}
      <Text variant="caption" color="textTertiary">
        {body}
      </Text>
    </View>
  );
}

/** Under a setting whose last change was sent and never answered (#480). */
function UnconfirmedMark({ testID }: { readonly testID: string }) {
  const t = useT();
  return (
    <Text variant="caption" color="warning" testID={testID}>
      {t('notificationPrefs.unconfirmed.setting')}
    </Text>
  );
}

/** A row that states a fact instead of offering a choice. See the docblock. */
function FixedRow({
  label,
  body,
  value,
  testID,
}: {
  readonly label: string;
  readonly body: string;
  readonly value: string;
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ rowGap: theme.space[1] }}>
      <ListItem title={label} value={value} readOnly testID={testID} />
      <Text variant="caption" color="textTertiary">
        {body}
      </Text>
    </View>
  );
}

/**
 * `HH:MM` is exactly five characters and never a word, so the length is
 * capped and the keyboard is kept from "correcting" or capitalising it.
 */
const TIME_FIELD = {
  keyboardType: 'numbers-and-punctuation',
  maxLength: 5,
  autoCorrect: false,
  autoCapitalize: 'none',
  autoComplete: 'off',
} as const;

/**
 * The quiet window.
 *
 * Two plain text fields rather than a native time picker: a picker is a
 * permissionless native module this tree does not have, and `HH:MM` on a
 * numeric keypad is two taps for a patient who knows what they want.
 * Validation is inline and immediate — the field says what a valid time
 * looks like *before* it is wrong, through `hint`, and what is wrong
 * after.
 *
 * The draft lives here and commits on a valid pair. A `22:0` halfway
 * through typing `22:05` is not an edit worth sending, and a screen that
 * wrote it would show the patient an error they were already fixing.
 */
function QuietHoursFields({
  preferences,
  refusals,
  onCommit,
  t,
}: {
  readonly preferences: NotificationPreferences;
  /** Goes up each time an edit is refused or gets no answer, whichever it was. */
  readonly refusals: number;
  readonly onCommit: (edit: PreferenceEdit) => void;
  readonly t: TranslateFn;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState({
    from: preferences.quietHours.from,
    to: preferences.quietHours.to,
  });

  // The fields follow the row when it moves to a pair this screen did not
  // just send: a refused edit was put back, or a re-read found another. Left
  // alone they would go on showing a window the server does not hold.
  // `refusals` is for an edit refused before the row was ever drawn with it.
  const [committed, setCommitted] = useState(draft);
  const [shown, setShown] = useState({ ...draft, refusals });
  const { from, to } = preferences.quietHours;
  if (from !== shown.from || to !== shown.to || refusals !== shown.refusals) {
    setShown({ from, to, refusals });
    if (from !== committed.from || to !== committed.to) {
      setDraft({ from, to });
      setCommitted({ from, to });
    }
  }

  const issue = quietHoursIssue(draft.from, draft.to);
  // From → Next → To → Done. There is nothing to submit: a valid pair
  // commits as it is typed, so Done just closes the keyboard.
  const chain = useFieldChain({ length: 2 });

  const edit = useCallback(
    (field: 'from' | 'to', value: string) => {
      const next = { ...draft, [field]: value };
      setDraft(next);
      if (quietHoursIssue(next.from, next.to) === null) {
        setCommitted(next);
        onCommit((row) => setQuietHours(row, next));
      }
    },
    [draft, onCommit],
  );

  return (
    <View style={{ rowGap: theme.space[3] }}>
      <View style={[styles.row, { columnGap: theme.space[3] }]}>
        <View style={styles.grow}>
          <Input
            label={t('notificationPrefs.quietHours.from')}
            value={draft.from}
            onChangeText={(value) => edit('from', value)}
            {...TIME_FIELD}
            {...chain.field(0)}
            hint={t('notificationPrefs.quietHours.hint')}
            testID="quiet-hours-from"
          />
        </View>
        <View style={styles.grow}>
          <Input
            label={t('notificationPrefs.quietHours.to')}
            value={draft.to}
            onChangeText={(value) => edit('to', value)}
            {...TIME_FIELD}
            {...chain.field(1)}
            hint={t('notificationPrefs.quietHours.hint')}
            testID="quiet-hours-to"
          />
        </View>
      </View>

      {issue === null ? (
        <Text variant="caption" color="textTertiary" testID="quiet-hours-window">
          {t('notificationPrefs.quietHours.window', { from: draft.from, to: draft.to })}
        </Text>
      ) : (
        <Text
          variant="caption"
          color="error"
          accessibilityLiveRegion="polite"
          testID="quiet-hours-error"
        >
          {t(issue)}
        </Text>
      )}
    </View>
  );
}

const PREFERENCES_KEY = notificationKeys.preferences();
/** Names this screen's writes, so they can be ordered and counted. */
const SAVE_KEY = [...PREFERENCES_KEY, 'save'];

/** One change, as a function of whatever row it lands on. */
type PreferenceEdit = (row: NotificationPreferences) => NotificationPreferences;

const applyAll = (row: NotificationPreferences, edits: readonly PreferenceEdit[]) =>
  edits.reduce((current, edit) => edit(current), row);

export function NotificationPrefsScreen() {
  const theme = useTheme();
  const t = useT();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [refusals, setRefusals] = useState(0);

  const preferences = useQuery({
    queryKey: PREFERENCES_KEY,
    queryFn: () => notificationService.getPreferences(),
  });

  /**
   * Edits not yet answered, oldest first. Read from the mutation cache, not
   * from this screen's state: a patient who leaves and comes back while one
   * is on the wire still sees it, and a sign-out clears it with the rest.
   */
  const pending = useMutationState({
    filters: { mutationKey: SAVE_KEY, status: 'pending' },
    select: (mutation) => mutation.state.variables as PreferenceEdit,
  });

  /**
   * Saves that got no answer, with no row from the server since. Read from
   * the mutation cache for the reason `pending` is: the marks must still be
   * there for a patient who leaves this screen and comes back.
   */
  const { data: confirmedRow, dataUpdatedAt } = preferences;
  const lost = useMutationState({
    filters: { mutationKey: SAVE_KEY, status: 'error' },
    select: ({ mutationId, state }) => ({
      id: mutationId,
      edit: state.variables as PreferenceEdit,
      confirmedAt:
        state.error instanceof UnconfirmedSaveError ? state.error.confirmedAt : undefined,
    }),
  }).filter(({ confirmedAt }) => confirmedAt !== undefined);
  const unconfirmed = lost.filter(({ confirmedAt = 0 }) => confirmedAt >= dataUpdatedAt);
  /** The rest: settled by a newer row. One value, so an effect can watch it. */
  const settled = lost
    .filter((save) => !unconfirmed.includes(save))
    .map(({ id }) => id)
    .join();

  /**
   * The server's row has arrived and settled them. If it does not hold what
   * they asked for, say so now: the switch may be back where it was. An edit
   * the patient has since replaced with another is not reported.
   */
  const reported = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    const ids = settled === '' ? [] : settled.split(',');
    const before = reported.current;
    reported.current = new Set(ids);
    // Settled before this screen opened: already dealt with.
    if (before === null || confirmedRow === undefined) return;
    const first = ids.find((id) => !before.has(id));
    if (first === undefined) return;
    const since = queryClient
      .getMutationCache()
      .findAll({ mutationKey: SAVE_KEY })
      .filter(({ mutationId }) => mutationId >= Number(first))
      .map(({ state }) => ({
        edit: state.variables as PreferenceEdit,
        lost: state.error instanceof UnconfirmedSaveError,
        refused: state.status === 'error' && !(state.error instanceof UnconfirmedSaveError),
      }))
      .filter(({ refused }) => !refused);
    const asked = applyAll(
      confirmedRow,
      since.map(({ edit }) => edit),
    );
    const held = applyAll(
      confirmedRow,
      since.filter(({ lost }) => !lost).map(({ edit }) => edit),
    );
    if (JSON.stringify(asked) !== JSON.stringify(held)) {
      toast.show(t('notificationPrefs.saveFailed'), 'error');
    }
  }, [confirmedRow, settled, queryClient, t, toast]);

  /**
   * The cached row is only ever one the SERVER sent. An edit is a function,
   * applied over that row to draw the screen, and to the row as it stands
   * when the edit's turn comes to make the whole-row `PUT` body.
   *
   * `scope` sends the edits one at a time, in the order they were made. So a
   * body holds what the server has confirmed plus this one edit: an earlier
   * edit it refused is in neither the row nor the body, and is never stored
   * behind a message that said it was not saved.
   */
  const save = useMutation({
    mutationKey: SAVE_KEY,
    scope: { id: SAVE_KEY.join('/') },
    mutationFn: async (edit: PreferenceEdit) => {
      const confirmed = queryClient.getQueryData<NotificationPreferences>(PREFERENCES_KEY);
      if (confirmed === undefined) throw new Error('No preferences to edit');
      try {
        return await notificationService.updatePreferences(edit(confirmed));
      } catch (error) {
        if (!isSaveOutcomeUnknown(error)) throw error;
        const state = queryClient.getQueryState(PREFERENCES_KEY);
        throw new UnconfirmedSaveError(error, state?.dataUpdatedAt ?? 0);
      }
    },
    onMutate: () => captureLive(queryClient, PREFERENCES_KEY),
    onSuccess: async (row, _edit, live) => {
      // A re-read on the wire may have been answered before this write.
      await queryClient.cancelQueries({ queryKey: PREFERENCES_KEY });
      // Never into a query that replaced this one after a sign-out.
      for (const query of live.liveQueries()) queryClient.setQueryData(query.queryKey, row);
    },
    onError: async (error, _edit, live) => {
      setRefusals((count) => count + 1);
      if (live !== undefined && !live.isCurrent()) return;
      if (!(error instanceof UnconfirmedSaveError)) {
        toast.show(t('notificationPrefs.saveFailed'), 'error');
        return;
      }
      toast.show(t('notificationPrefs.unconfirmed.toast'), 'error');
      // A re-read on the wire may have been answered before this save landed,
      // so its row would settle nothing.
      await queryClient.cancelQueries({ queryKey: PREFERENCES_KEY });
    },
    onSettled: (_row, _error, _edit, live) => {
      // Re-read once, after the last edit: this one still counts as running,
      // so 1 means "only this one". Not awaited, or a failed edit would stay
      // on screen, and hold up the next, until the read came back.
      if (live?.isCurrent() === false) return;
      if (queryClient.isMutating({ mutationKey: SAVE_KEY }) === 1) {
        void queryClient.invalidateQueries({ queryKey: PREFERENCES_KEY });
      }
    },
  });

  const { mutate } = save;
  const commit = useCallback((edit: PreferenceEdit) => mutate(edit), [mutate]);

  return (
    <Screen testID="notification-prefs-screen">
      <Text variant="h1" {...headingA11y(t('notificationPrefs.title'))}>
        {t('notificationPrefs.title')}
      </Text>
      <Text variant="bodySm" color="textSecondary">
        {t('notificationPrefs.intro')}
      </Text>

      <AsyncBoundary testID="notification-prefs" query={preferences} keepDataOnRefreshError>
        {(confirmed) => {
          const data = applyAll(confirmed, pending);
          // The same row had the unanswered saves been stored. Where the two
          // differ, nobody but the server knows which is true.
          const asked = applyAll(
            applyAll(
              confirmed,
              unconfirmed.map(({ edit }) => edit),
            ),
            pending,
          );
          const quiet = data.quietHours;
          const quietUnconfirmed =
            asked.quietHours.enabled !== quiet.enabled ||
            asked.quietHours.from !== quiet.from ||
            asked.quietHours.to !== quiet.to;
          return (
            <View style={{ rowGap: theme.space[5] }}>
              {unconfirmed.length === 0 ? null : (
                <Card tone="warning" testID="notification-prefs-unconfirmed">
                  <View style={{ rowGap: theme.space[3] }}>
                    <Text variant="bodySm">{t('notificationPrefs.unconfirmed.body')}</Text>
                    <Button
                      label={t('notificationPrefs.unconfirmed.check')}
                      tone="secondary"
                      loading={preferences.isFetching}
                      onPress={() => void preferences.refetch()}
                      testID="notification-prefs-check"
                    />
                  </View>
                </Card>
              )}

              <Section title={t('notificationPrefs.section.channels')}>
                <Card>
                  <View style={{ rowGap: theme.space[3] }}>
                    {PATIENT_CHANNELS.map((channel, index) => (
                      <View key={channel} style={{ rowGap: theme.space[3] }}>
                        {index === 0 ? null : <Divider />}
                        {isChannelAvailable(channel) ? (
                          <ToggleRow
                            label={t(CHANNEL_LABEL[channel])}
                            body={t(CHANNEL_BODY[channel])}
                            checked={data.channels[channel]}
                            onChange={(next) => commit((row) => setChannel(row, channel, next))}
                            unconfirmed={asked.channels[channel] !== data.channels[channel]}
                            testID={`channel-${channel}`}
                          />
                        ) : (
                          <FixedRow
                            label={t(CHANNEL_LABEL[channel])}
                            body={t('notificationPrefs.channel.push.unavailable')}
                            value={t('notificationPrefs.channel.unavailable')}
                            testID={`channel-${channel}`}
                          />
                        )}
                      </View>
                    ))}
                  </View>
                </Card>
              </Section>

              <Section title={t('notificationPrefs.section.categories')}>
                <Card>
                  <View style={{ rowGap: theme.space[3] }}>
                    {PATIENT_CATEGORIES.map((category, index) => (
                      <View key={category} style={{ rowGap: theme.space[3] }}>
                        {index === 0 ? null : <Divider />}
                        {isCategoryLocked(category) ? (
                          <FixedRow
                            label={t(CATEGORY_LABEL[category])}
                            body={t(CATEGORY_BODY[category])}
                            value={t('notificationPrefs.category.alwaysOn')}
                            testID={`category-${category}`}
                          />
                        ) : (
                          <ToggleRow
                            label={t(CATEGORY_LABEL[category])}
                            body={t(CATEGORY_BODY[category])}
                            checked={data.categories[category]}
                            onChange={(next) => commit((row) => setCategory(row, category, next))}
                            unconfirmed={asked.categories[category] !== data.categories[category]}
                            testID={`category-${category}`}
                          />
                        )}
                      </View>
                    ))}
                  </View>
                </Card>
              </Section>

              <Section title={t('notificationPrefs.section.quietHours')}>
                <Card>
                  <View style={{ rowGap: theme.space[3] }}>
                    <Checkbox
                      label={t('notificationPrefs.quietHours.toggle')}
                      checked={data.quietHours.enabled}
                      onChange={(next) => commit((row) => setQuietHours(row, { enabled: next }))}
                      testID="quiet-hours-toggle"
                    />
                    {quietUnconfirmed ? <UnconfirmedMark testID="quiet-hours-unconfirmed" /> : null}

                    {data.quietHours.enabled ? (
                      <QuietHoursFields
                        preferences={data}
                        refusals={refusals}
                        onCommit={commit}
                        t={t}
                      />
                    ) : null}
                  </View>
                </Card>

                {/*
                  Outside the card and always visible, enabled or not. It is
                  the one sentence on this screen that is a safety claim
                  rather than a setting, and a patient deciding whether to
                  silence their phone overnight needs it before they decide,
                  not after.
                */}
                <Card tone="sunken" testID="quiet-hours-urgent-note">
                  <Text variant="bodySm" color="textSecondary">
                    {t('notificationPrefs.quietHours.urgent')}
                  </Text>
                </Card>
              </Section>
            </View>
          );
        }}
      </AsyncBoundary>
    </Screen>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  row: { alignItems: 'flex-start', flexDirection: 'row' },
});
