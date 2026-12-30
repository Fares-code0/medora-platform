import { useEffect, useRef, useState } from 'react';

import { useNavigation, type NavigationProp } from '@react-navigation/native';
import type {
  NativeStackNavigationProp,
  NativeStackScreenProps,
} from '@react-navigation/native-stack';
import {
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { headingA11y } from '@/accessibility/a11y';
import { useAnnounceOnChange } from '@/accessibility/useAnnounceOnChange';
import { abortAllAiTurns } from '@/api/ai-turns';
import { Button, ConfirmSheet, ErrorState, SkeletonList, Text } from '@/components';
import {
  useBottomOverlayInset,
  useKeyboardAvoidance,
  useKeyboardVisible,
} from '@/components/layout/screen-content';
import { env } from '@/configs/env';
import {
  clearDraft,
  draftGeneration,
  getDraft,
  restoreDraft,
  setDraft as storeDraft,
  useDraft,
} from '@/drafts/draft-store';
import { NotLinkedNotice } from '@/features/health/components/NotLinkedNotice';
import { isPatientNotLinked } from '@/features/health/not-linked';
import { useLinkedPatientId } from '@/features/patient-link/hooks';
import { useT } from '@/i18n';
import type { HomeStackParamList, RootStackParamList } from '@/navigation/routes';
import { useTheme } from '@/theme';
import { useRetryWait } from '@/utils/useRetryWait';

import { AiComposer } from '../components/AiComposer';
import { AiEscalationCard } from '../components/AiEscalationCard';
import { AiMessageBubble } from '../components/AiMessageBubble';
import { AiPersonalControl } from '../components/AiPersonalControl';
import { AiPrivacyLink } from '../components/AiPrivacyLink';
import { AiTypingIndicator } from '../components/AiTypingIndicator';
import { AiUnavailableNotice } from '../components/AiUnavailableNotice';
import { isLimiterDown, retryWaitOf } from '../errors';
import { useAiConversation, useResumeConversation, useWasDeleted } from '../hooks';
import type { AiConversationMode, AiMessage, AiMode } from '../model/types';
import { useAiChat } from '../useAiChat';

type Props = NativeStackScreenProps<HomeStackParamList, 'AiChat'>;
type AiNavigation = NavigationProp<HomeStackParamList & RootStackParamList>;

/**
 * Medora AI — one conversation.
 *
 * ── What opens ───────────────────────────────────────────────────────
 *
 * - `conversationId` → that conversation (from History), of either mode.
 * - `fresh` → an empty general chat; nothing is resumed.
 * - neither → the most recently used conversation, of either mode, is
 *   resumed; with none, an empty general chat. A conversation is only
 *   CREATED on the first message, so an abandoned screen leaves nothing
 *   behind.
 *
 * The route's params are the single source of truth: History changes them
 * with `popTo`, and a change switches the session (the previous one is
 * detached, not cancelled — see `useAiChat` — and its polling stops).
 *
 * ── General by default; personal only by the patient's opt-in ────────
 *
 * Every chat that is started here is `general`: the server gives it no
 * patient data. The "Use my appointments, tests & insurance" control
 * starts a NEW personal conversation, after a confirmation that says what
 * will be shared and that it applies to that conversation only. A general
 * conversation cannot be switched to personal (the mode is fixed
 * server-side), and nothing here ever decides from what a patient types
 * that personal data is wanted. With an account that is not linked, the
 * control shows the link guidance instead and creates nothing.
 *
 * A personal conversation, started now or resumed, shows no opt-in; no
 * banner is drawn for it.
 *
 * Three header actions: **New chat** (a fresh, empty general session — a
 * reply still being written in the one left is not cancelled),
 * **History** (every conversation, most recently used first), and the
 * personal-data control above.
 *
 * ── What is on screen, top to bottom ────────────────────────────────
 *
 * The header actions; the transcript; the composer. No disclaimer
 * banner, safety card or empty-state text: the chat is a plain messaging
 * surface, and the tab bar is hidden while it is open (`AppTabs`). The
 * Emergency button stays in the stack header. Which of five things replaces the composer or sits above it
 * depends on what the server said:
 *
 * - **503** → `AiUnavailableNotice` in place of the composer. No fake
 *   reply, no retry loop: the assistant is off.
 * - **no provider in this build** (`env.assistantEnabled` is off) → the
 *   same notice before anything is typed. The composer stays: the server
 *   checks a message for emergency signs even with no provider, and a
 *   finished reply removes the notice.
 * - **409 `patient_not_linked`** (a personal conversation) → the link
 *   notice, with the typed text left in the field.
 * - **a server escalation** → `AiEscalationCard`, prominently, with the
 *   Emergency screen one tap away. The text is the server's.
 * - **a failed or cut-off turn** → an inline notice with Retry.
 * - **a 429** → the same notice saying how long to wait; Retry is
 *   disabled until the server's `Retry-After` has passed.
 * - **a reply in progress** → the typing indicator, with Stop; the
 *   composer is read-only until it ends (one turn at a time).
 * - **a conversation deleted in History while it is open here** → a new,
 *   empty chat: nothing deleted stays on screen or is sent into.
 *
 * ── Leaving while a reply is being written ───────────────────────────
 *
 * Leaving the screen does not cancel the reply (see `useAiChat`). When
 * the conversation is opened again and the server's latest assistant
 * message is still an unfinished placeholder (empty, no error, `complete`
 * or no status — a `stopped` or `error` one is final), the typing
 * indicator shows and the conversation is re-read every two seconds — at
 * most `MAX_POLLS` times, and never after the screen is gone — until it
 * settles.
 *
 * ── Announcements ────────────────────────────────────────────────────
 *
 * Streamed text is NOT read out token by token — that would be noise.
 * When a reply finishes, a polite live region says so; an escalation is
 * announced assertively in full (the card is an `alert`, and iOS gets
 * `announce` through `useAnnounceOnChange`, which is a no-op on Android
 * where the live region already speaks).
 *
 * The draft is held in memory only (`useDraft`), so it comes back when the
 * patient leaves the tab and returns (the tab stack pops to its root and
 * unmounts this screen), and is emptied on sign-out and on a link change.
 * It is never written to disk and never restored from it: what a patient
 * types about their own care is PHI and this client writes none to device
 * storage (T-03); the transcript lives on the server (K-07). It is kept
 * per kind and conversation, so a personal chat's draft never shows in a
 * general one. Starting a personal chat carries the unsent draft into it
 * (moved, not copied), in memory only.
 *
 * ── A link change while the screen is open ───────────────────────────
 *
 * If the desk unlinks the account, or links it to a different record,
 * while a conversation is on screen, the transcript in memory belongs to
 * the previous record. The session below is then thrown away — its turn
 * aborted, its messages and draft dropped — and a fresh, empty one is
 * started that does not reopen the old thread. The cached copy is
 * cleared by `useClearPhiOnLinkChange`; this is the in-memory half.
 */
const POLL_INTERVAL_MS = 2000;
/** Where a personal chat that has no conversation yet keeps its draft (see `useDraft` below). */
const PERSONAL_NEW_DRAFT = 'ai:personal:new';
const GENERAL_NEW_DRAFT = 'ai:general:new';
const MAX_POLLS = 30;

export function AiChatScreen({ route }: Props) {
  const stack = useNavigation<NativeStackNavigationProp<HomeStackParamList, 'AiChat'>>();
  const openedId = route.params?.conversationId;
  const fresh = route.params?.fresh === true;
  // What the route currently asks for. History re-aims this screen by
  // changing the params (`popTo`), so a change here switches the session.
  // `nonce` makes every "start a new chat" request distinct, so asking for
  // one again — while a fresh chat that has since been used is on screen —
  // is still a change this screen can see.
  const nonce = route.params?.nonce;
  const asked = requestKey(openedId, fresh, nonce);
  const linkedId = useLinkedPatientId();
  const [session, setSession] = useState<{
    readonly linkedId: string | null | undefined;
    readonly generation: number;
    /**
     * A route request that must not be honoured again: it named a thread
     * that was just left (a link change, New chat, or the personal
     * opt-in). It stays spent until the route asks for something else.
     */
    readonly spent: string | null;
    /**
     * The patient opted in to a personal chat, for THAT route request
     * only (`askedKey`); any other request opens a general one. The unsent
     * text they had typed is carried into it through the draft store.
     */
    readonly personal: { readonly askedKey: string } | null;
  }>({ linkedId, generation: 0, spent: null, personal: null });

  useEffect(() => {
    if (linkedId === undefined || session.linkedId === linkedId) return;
    // The first answer of this screen's life is not a change.
    if (session.linkedId === undefined) {
      setSession({ ...session, linkedId });
      return;
    }
    // The thread on screen, and any reply still streaming into it, belong
    // to the record that was just replaced: end them, and do not reopen
    // whatever the route was showing.
    abortAllAiTurns();
    setSession({
      linkedId,
      generation: session.generation + 1,
      spent: asked,
      personal: null,
    });
  }, [linkedId, session, asked]);

  // Once the route asks for something else, the spent request is forgotten:
  // asking for that same thread again later is a new request.
  useEffect(() => {
    setSession((current) =>
      current.spent !== null && current.spent !== asked ? { ...current, spent: null } : current,
    );
  }, [asked]);

  const startFresh = (draft: string | null) => {
    // The params follow the session, so picking the same conversation in
    // History afterwards is a change the screen can see.
    const next = Date.now();
    // The unsent text goes into the personal chat's own draft (memory only);
    // any other new chat starts from what its own key holds.
    if (draft !== null) {
      if (draft === '') clearDraft(PERSONAL_NEW_DRAFT);
      else storeDraft(PERSONAL_NEW_DRAFT, draft);
    }
    stack.setParams({ conversationId: undefined, mode: undefined, fresh: true, nonce: next });
    setSession((current) => ({
      ...current,
      generation: current.generation + 1,
      spent: asked,
      personal: draft === null ? null : { askedKey: requestKey(undefined, true, next) },
    }));
  };
  const newChat = () => startFresh(null);
  const startPersonal = (draft: string) => startFresh(draft);

  // Whatever the route asks for is opened (or, with nothing asked, the
  // most recent conversation is resumed), unless a link change already
  // spent that very request.
  const honoured = asked !== session.spent;
  const resume = useResumeConversation(honoured && openedId === undefined && !fresh);
  const target = honoured ? (openedId ?? resume.conversationId) : undefined;
  const optedIn = honoured && session.personal?.askedKey === asked ? session.personal : null;
  // What the list or History already says of the conversation being opened,
  // so its kind is known before its detail has been read.
  const knownMode: AiConversationMode | undefined =
    openedId !== undefined
      ? route.params?.mode
      : target !== undefined && target === resume.conversationId
        ? resume.mode
        : undefined;

  if (!resume.ready) return <AiChatResolving />;

  return (
    <AiChatSession
      key={`${String(session.generation)}:${asked}:${target ?? ''}`}
      openedId={target}
      knownMode={knownMode}
      startMode={optedIn === null ? 'general' : 'personal'}
      onNewChat={newChat}
      onStartPersonal={startPersonal}
    />
  );
}

function requestKey(openedId: string | undefined, fresh: boolean, nonce: number | undefined) {
  return `${openedId ?? ''}|${fresh ? 'fresh' : ''}|${nonce === undefined ? '' : String(nonce)}`;
}

/**
 * While the most recent conversation is being looked up: a placeholder
 * where the transcript goes. The composer is not there yet — nothing can be sent into a
 * conversation that has not been chosen.
 */
function AiChatResolving() {
  const theme = useTheme();
  const t = useT();
  const keyboardAvoidance = useKeyboardAvoidance();
  return (
    <KeyboardAvoidingView
      testID="ai-chat-screen"
      style={[styles.fill, { backgroundColor: theme.colors.background }]}
      {...keyboardAvoidance}
    >
      <ScreenReaderHeading label={t('ai.home.title')} />
      <View style={{ padding: theme.screenGutter, rowGap: theme.space[3] }}>
        <SkeletonList count={2} testID="ai-chat-resolving" />
      </View>
    </KeyboardAvoidingView>
  );
}

/**
 * The screen's heading, for a screen reader only (S-02): the visible name
 * is the stack header's "Medora AI", and the chat draws no title of its
 * own. A transparent 1pt strip along the top, outside the layout, so it
 * takes no space yet still has a frame VoiceOver and TalkBack can focus.
 */
function ScreenReaderHeading({ label }: { readonly label: string }) {
  return <View {...headingA11y(label)} style={styles.srHeading} />;
}

/** True while the latest message is an assistant reply the server has not finished. */
function hasUnfinishedReply(messages: readonly AiMessage[]): boolean {
  const latest = messages[messages.length - 1];
  return latest !== undefined && latest.author === 'assistant' && latest.pending === true;
}

/** What a transcript draws: a reply with nothing in it is not a bubble, unless it ended early. */
function drawable(message: AiMessage): boolean {
  return message.author === 'patient' || message.body.trim() !== '' || message.incomplete === true;
}

function AiChatSession({
  openedId,
  knownMode,
  startMode,
  onNewChat,
  onStartPersonal,
}: {
  readonly openedId: string | undefined;
  /** The opened conversation's kind as the list or History reported it, if it did. */
  readonly knownMode: AiConversationMode | undefined;
  /** The mode a conversation created from this session gets. */
  readonly startMode: AiMode;
  readonly onNewChat: () => void;
  readonly onStartPersonal: (draft: string) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const navigation = useNavigation<AiNavigation>();
  const keyboardAvoidance = useKeyboardAvoidance();
  // The floating tab bar draws over the bottom of the screen; the composer
  // sits above it rather than under it.
  const bottomOverlay = useBottomOverlayInset();
  // The shell hides its tab bar on this screen (`AppTabs`), so nothing
  // overlays the bottom: the composer keeps clear of the home indicator
  // itself, and sits on the keyboard while that is up.
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const bottomSpace = Math.max(bottomOverlay, keyboardVisible ? 0 : insets.bottom);
  const scroll = useRef<ScrollViewInstance | null>(null);
  const linkedId = useLinkedPatientId();

  const chat = useAiChat(startMode, openedId);
  const history = useAiConversation(openedId);
  const [confirming, setConfirming] = useState(false);
  const [wantsLink, setWantsLink] = useState(false);
  const arrived = chat.completedReplies;

  const { hydrate } = chat;
  const { refetch } = history;
  const loaded = history.data;
  // A reply the server was still writing when this conversation was
  // opened: not drawn as a bubble; the typing indicator stands for it.
  const unfinished = loaded !== undefined && hasUnfinishedReply(loaded.messages);
  const [gaveUp, setGaveUp] = useState(false);
  // Once the patient sends something here, the fetched copy is history.
  const [sentHere, setSentHere] = useState(false);
  const wasUnfinished = useRef(false);
  useEffect(() => {
    if (loaded === undefined) return;
    // The first read fills the transcript; a re-read replaces it only
    // while the reply it is waiting for was unfinished.
    hydrate(loaded.messages.filter(drawable), wasUnfinished.current);
    wasUnfinished.current = hasUnfinishedReply(loaded.messages);
  }, [loaded, hydrate]);
  useEffect(() => {
    if (chat.turn !== 'idle') setSentHere(true);
  }, [chat.turn]);

  const awaiting = unfinished && !gaveUp && !sentHere && chat.turn === 'idle';
  useEffect(() => {
    if (!awaiting) return;
    let polls = 0;
    const timer = setInterval(() => {
      polls += 1;
      void refetch();
      if (polls >= MAX_POLLS) {
        clearInterval(timer);
        setGaveUp(true);
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [awaiting, refetch]);

  const last = chat.messages[chat.messages.length - 1];
  const escalationBody = last?.escalated === true ? last.body : undefined;
  useAnnounceOnChange(escalationBody);

  // The kind of conversation on screen. An opened one is what its detail
  // says, else what the list said; until either is known — and for a kind
  // this client does not know — nothing is claimed about the patient's
  // records: neutral disclaimer, no opt-in, no indicator. A new one is
  // what the patient chose to start.
  const mode: AiConversationMode | undefined =
    openedId !== undefined ? (loaded?.mode ?? knownMode) : startMode;
  const personal = mode === 'personal';
  const modeKnown = mode === 'general' || mode === 'personal';
  // By kind and conversation. A new conversation is `new` until its first
  // send gives it an id, and the draft moves with it (`useDraft`), so what
  // was typed for this one never turns up in the next new chat, and a
  // personal conversation's text never turns up in a general one.
  const draftKey = `ai:${mode ?? 'unknown'}:${chat.conversationId ?? openedId ?? 'new'}`;
  const [draft, setDraft] = useDraft(draftKey, '');
  // What a send that outlives this screen needs to know when it ends, and
  // what the screen leaves behind when it goes.
  const live = useRef({ key: draftKey });
  useEffect(() => {
    live.current = { key: draftKey };
  });
  const gone = useRef(false);
  // The sweep counter when the text under this key was last written (here,
  // or carried in before the screen opened). Not read again at render: a
  // sweep that has run since is what the check below must see.
  const writtenAt = useRef(draftGeneration());
  const type = (next: string) => {
    writtenAt.current = draftGeneration();
    setDraft(next);
  };
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      // A personal chat that was opted into but never sent anything: its
      // unsent text goes back to the general composer rather than stay
      // under a key nothing opens again. Opting in stays explicit (the
      // personal chat is not resumed). What is read is what the STORE holds,
      // not what the last render showed: a sweep (sign-out, link change)
      // has emptied it, and a send has taken its text out.
      const text = getDraft<string>(PERSONAL_NEW_DRAFT);
      if (live.current.key !== PERSONAL_NEW_DRAFT || text === undefined || text === '') return;
      if (writtenAt.current !== draftGeneration()) return;
      if (restoreDraft(GENERAL_NEW_DRAFT, text, writtenAt.current)) clearDraft(PERSONAL_NEW_DRAFT);
    };
  }, []);
  // Nothing may be sent into a conversation that has not been read (the
  // transcript would be overwritten, and its kind is unknown), or that
  // could not be.
  const loadingDetail = openedId !== undefined && loaded === undefined && !history.isError;
  const held = openedId !== undefined && loaded === undefined;
  const notLinked = isPatientNotLinked(chat.error) || isPatientNotLinked(history.error);
  const unavailable = chat.turn === 'unavailable';
  const busy = chat.turn === 'sending' || chat.turn === 'responding' || awaiting;
  const rateLimited = chat.turn === 'rate_limited';
  const waitSeconds = rateLimited ? retryWaitOf(chat.error) : null;
  const limiterDown = isLimiterDown(chat.error);
  const waiting = useRetryWait(rateLimited ? chat.error : null, waitSeconds);
  const showReplyStatus =
    arrived > 0 &&
    last?.author === 'assistant' &&
    last.escalated !== true &&
    last.incomplete !== true;
  // Definitely not linked: personal data cannot be shared, so no personal
  // conversation is created — the link guidance is shown instead.
  const needsLink = wantsLink && linkedId === null;

  // Said before the patient types, not only after a refused question.
  const notSwitchedOn =
    !env.assistantEnabled &&
    chat.turn === 'idle' &&
    arrived === 0 &&
    !awaiting &&
    !loadingDetail &&
    !history.isError &&
    !notLinked &&
    !needsLink;

  const deleted = useWasDeleted(chat.conversationId ?? openedId);
  const onDeleted = useRef(onNewChat);
  useEffect(() => {
    onDeleted.current = onNewChat;
  });
  useEffect(() => {
    if (deleted) onDeleted.current();
  }, [deleted]);

  // If the turn ends without the message being taken, its text comes back —
  // through the store, because this screen may be gone by then — unless a
  // sweep (sign-out, link change) has run since.
  const restoreUnlessTaken = (text: string, since: number, taken: Promise<boolean>) => {
    void taken.then((accepted) => {
      if (accepted) return;
      // A personal chat that was never created has nothing that reopens its
      // key once the screen is gone: the text goes to the general composer,
      // by the same rule as when the screen leaves with unsent text.
      const key =
        gone.current && live.current.key === PERSONAL_NEW_DRAFT
          ? GENERAL_NEW_DRAFT
          : live.current.key;
      restoreDraft(key, text, since);
    });
  };

  const send = () => {
    const text = draft;
    if (text.trim() === '' || chat.isBusy()) return;
    // The text leaves the draft store the moment it is handed off: a screen
    // opened again while this turn is still running (tab switch) must not
    // show a question that is already on its way, with a Send beside it.
    const since = draftGeneration();
    setDraft('');
    restoreUnlessTaken(text, since, chat.send(text));
  };

  const retry = () => {
    const since = draftGeneration();
    const again = chat.retry();
    if (again !== null) restoreUnlessTaken(again.text, since, again.taken);
  };

  const optIn = () => {
    if (linkedId === null) {
      setWantsLink(true);
      return;
    }
    setConfirming(true);
  };
  const confirmPersonal = () => {
    setConfirming(false);
    onStartPersonal(draft);
    // Moved into the personal chat, not left behind in this one.
    setDraft('');
  };
  // From a chat that has no conversation yet, New chat really starts empty.
  const newChat = () => {
    if (openedId === undefined && chat.conversationId === undefined) {
      setDraft('');
    }
    onNewChat();
  };

  const emergency = () => navigation.navigate('Emergency');
  const openHistory = () => navigation.navigate('AiConversations');

  return (
    <KeyboardAvoidingView
      style={[styles.fill, { backgroundColor: theme.colors.background }]}
      {...keyboardAvoidance}
    >
      <ScreenReaderHeading label={t('ai.home.title')} />
      <View
        style={{
          paddingHorizontal: theme.screenGutter,
          paddingTop: theme.screenGutter,
          rowGap: theme.space[2],
        }}
      >
        <View style={[styles.actions, { columnGap: theme.space[2], rowGap: theme.space[2] }]}>
          <Button
            testID="ai-new-chat"
            label={t('ai.chat.new')}
            hint={t('ai.chat.new.hint')}
            tone="secondary"
            size="sm"
            icon="plus"
            onPress={newChat}
          />
          <Button
            testID="ai-history"
            label={t('ai.chat.history')}
            hint={t('ai.chat.history.hint')}
            tone="ghost"
            size="sm"
            icon="clock"
            onPress={openHistory}
          />
        </View>
        {modeKnown ? <AiPersonalControl personal={personal} onPress={optIn} /> : null}
      </View>

      <ScrollView
        ref={scroll}
        testID="ai-chat-screen"
        style={styles.fill}
        contentContainerStyle={{ padding: theme.screenGutter, rowGap: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        {openedId !== undefined && history.isError && !notLinked ? (
          <ErrorState
            testID="ai-chat-history-error"
            error={history.error}
            onRetry={() => void history.refetch()}
          />
        ) : null}

        {loadingDetail ? <SkeletonList count={2} testID="ai-chat-loading" /> : null}

        {chat.messages.length === 0 &&
        !unavailable &&
        !notLinked &&
        !history.isError &&
        !awaiting &&
        !loadingDetail ? (
          // Nothing is drawn for an empty chat: the composer is the
          // invitation. The marker says the transcript is ready and empty.
          <View testID="ai-chat-empty" />
        ) : null}

        {chat.messages.map((message) =>
          message.escalated === true ? (
            <AiEscalationCard
              key={message.id}
              testID={`ai-escalation-${message.id}`}
              body={message.body}
              onEmergency={emergency}
            />
          ) : (
            <AiMessageBubble
              key={message.id}
              message={message}
              // "Not sent" only when nothing came back for it: a question
              // with part of a reply under it was sent.
              failed={
                (chat.turn === 'failed' || rateLimited) &&
                message === last &&
                message.author === 'patient'
              }
            />
          ),
        )}

        {chat.turn === 'sending' || chat.turn === 'responding' || awaiting ? (
          <AiTypingIndicator testID="ai-typing" />
        ) : null}

        {chat.turn === 'sending' || chat.turn === 'responding' ? (
          <Button
            testID="ai-chat-stop"
            label={t('ai.chat.stop')}
            hint={t('ai.chat.stop.hint')}
            tone="secondary"
            size="sm"
            icon="x"
            onPress={chat.stop}
          />
        ) : null}

        {chat.turn === 'failed' || rateLimited ? (
          <View
            testID={rateLimited ? 'ai-chat-rate-limited' : 'ai-chat-failed'}
            accessibilityLiveRegion="polite"
            style={{ rowGap: theme.space[2] }}
          >
            <Text variant="bodySm" color="error">
              {!rateLimited
                ? t('ai.chat.failed')
                : waitSeconds !== null && waitSeconds > 0
                  ? t(limiterDown ? 'appointment.error.limitUnavailable' : 'ai.chat.rateLimited', {
                      seconds: Math.ceil(waitSeconds),
                    })
                  : t(
                      limiterDown
                        ? 'appointment.error.limitUnavailableNoWait'
                        : 'ai.chat.rateLimitedNoWait',
                    )}
            </Text>
            <Button
              testID="ai-chat-retry"
              label={t('action.retry')}
              tone="secondary"
              icon="refresh"
              disabled={waiting}
              onPress={retry}
            />
          </View>
        ) : null}

        {showReplyStatus ? (
          <Text
            key={arrived}
            variant="caption"
            color="textTertiary"
            testID="ai-chat-reply-status"
            accessibilityLiveRegion="polite"
          >
            {t('ai.chat.replyArrived')}
          </Text>
        ) : null}

        {notLinked || needsLink ? <NotLinkedNotice /> : null}
        {unavailable || notSwitchedOn ? <AiUnavailableNotice /> : null}
      </ScrollView>

      <AiComposer
        value={draft}
        onChangeText={type}
        onSend={send}
        held={held}
        // During a 429 wait the composer is held like a running turn: a new
        // message now would only meet the limiter again (issue #97).
        state={
          unavailable
            ? 'unavailable'
            : busy
              ? awaiting
                ? 'responding'
                : chat.turn
              : waiting
                ? 'rate_limited'
                : notLinked
                  ? 'unavailable'
                  : 'idle'
        }
      />
      {bottomSpace > 0 ? <View style={{ height: bottomSpace }} /> : null}

      <ConfirmSheet
        visible={confirming}
        title={t('ai.personal.confirm.title')}
        detail={t('ai.personal.confirm.body')}
        confirmLabel={t('ai.personal.confirm.action')}
        cancelLabel={t('ai.personal.confirm.cancel')}
        onConfirm={confirmPersonal}
        onCancel={() => setConfirming(false)}
        testID="ai-personal-confirm"
      >
        <AiPrivacyLink />
      </ConfirmSheet>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  actions: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap' },
  fill: { flex: 1 },
  srHeading: { end: 0, height: 1, position: 'absolute', start: 0, top: 0 },
});
