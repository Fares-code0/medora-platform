import { useCallback, useEffect, useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { trackAiTurn } from '@/api/ai-turns';
import { draftGeneration } from '@/drafts/draft-store';
import { useLocale } from '@/i18n';
import { isApiError } from '@/types/api';

import { isAssistantUnavailable, isCancelled, isLimiterDown } from './errors';
import { aiKeys } from './hooks';
import type { AiMessage, AiMode, AiTurnState } from './model/types';
import { aiService } from './service';

/**
 * One conversation's turn machine.
 *
 * ── The rules it keeps ───────────────────────────────────────────────
 *
 * - **One turn at a time.** `busy` is a ref, not state: two taps in the
 *   same frame both see the committed `idle` of a stale render, and a
 *   duplicate send is a second question the patient did not ask. The
 *   composer also disables itself while a turn runs; this is the guard
 *   that does not depend on it.
 * - **Detached on unmount, not cancelled.** Leaving the screen (Back, or
 *   anything else that unmounts it) must not throw away a reply the
 *   patient asked for: the stream keeps being read and the server keeps
 *   the finished reply, but nothing is written into state nobody can see.
 *   What does end a turn: a link change (the screen aborts, because the
 *   thread belongs to another record) and sign-out / the PHI sweep
 *   (`abortAllAiTurns`, from `clearPhiCache`) — every turn is registered
 *   in `api/ai-turns.ts` for that. If that happens while the screen is
 *   still mounted, the turn returns to `idle` so the composer is usable.
 * - **Stop ends the reply, not the question.** `stop()` aborts the
 *   stream; the server keeps what it had written as `stopped`. The
 *   question and the partial reply stay, marked unfinished. If the message
 *   had not been handed over yet, the text goes back to the composer.
 * - **The conversation is created on the first message**, not when the
 *   screen opens: an abandoned screen leaves no empty conversation, and
 *   a 503 or an unlinked account is met at the moment it matters. It is
 *   created in `mode` — `general` unless the patient opted in to
 *   `personal` — and that is the only place a mode is ever sent.
 * - **Nothing is invented.** The assistant's text is the concatenation of
 *   the server's deltas. A stream that ends without its `done` frame is a
 *   failed turn with a retry, not a finished one.
 * - **The server's escalation is rendered as such.** Either an
 *   `escalation` frame or `escalated: true` on `done` marks the assistant
 *   message `escalated`; this hook never decides that itself.
 *
 * Refusals that mean "this cannot work right now" (503, an unlinked
 * account) take the turn to `unavailable` / leave `error` for the screen
 * and remove the unsent bubble: the message was never accepted, so it is
 * not left on screen looking like part of a conversation. `send` answers
 * `false`, so the text goes back to the composer.
 */
export interface AiChat {
  readonly messages: readonly AiMessage[];
  readonly turn: AiTurnState;
  /** The last refusal or failure, for the screen to classify (not linked, …). */
  readonly error: unknown;
  readonly conversationId: string | undefined;
  /** How many replies have finished this session; drives the "reply arrived" announcement. */
  readonly completedReplies: number;
  /**
   * False if a turn is already running, the text is empty, the server
   * refused the message, or the turn was cancelled before the message was
   * handed over.
   */
  readonly send: (content: string) => Promise<boolean>;
  /**
   * Sends the failed question again: its text, and whether it was taken, as
   * `send` answers. Null when there is nothing to retry.
   */
  readonly retry: () => { readonly text: string; readonly taken: Promise<boolean> } | null;
  /** Ends the reply being written, if there is one. */
  readonly stop: () => void;
  /** True while a turn is running; read at the moment of a press, before anything is cleared. */
  readonly isBusy: () => boolean;
  /**
   * Replaces the transcript with a fetched one, once, before anything is
   * sent. `again` allows a later replacement (the reply of a resumed
   * conversation that was still being written) — never while a turn runs.
   */
  readonly hydrate: (messages: readonly AiMessage[], again?: boolean) => void;
}

/** The server answered with an error status, so it did not take the message. */
function refusedByServer(error: unknown): boolean {
  if (!isApiError(error)) return false;
  if (error.kind === 'network' || error.kind === 'timeout' || error.kind === 'cancelled') {
    return false;
  }
  return error.kind !== 'server' || error.status !== undefined;
}

const FAILED_STATUSES = new Set(['FAILED', 'ERROR', 'failed', 'error']);

export function useAiChat(mode: AiMode, initialConversationId?: string): AiChat {
  const queryClient = useQueryClient();
  // Sent with every turn so the answer and the server's fixed escalation
  // copy are in the language the patient is reading (R-12).
  const { locale } = useLocale();
  const [messages, setMessages] = useState<readonly AiMessage[]>([]);
  const [turn, setTurn] = useState<AiTurnState>('idle');
  const [error, setError] = useState<unknown>(null);
  const [completedReplies, setCompletedReplies] = useState(0);
  const [conversationId, setConversationId] = useState(initialConversationId);

  const idRef = useRef(initialConversationId);
  const busy = useRef(false);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const lastText = useRef<string | null>(null);
  const failedPatientId = useRef<string | null>(null);
  const hydrated = useRef(false);
  // A turn ended by a sweep may have been answered on the server: the
  // next read of the conversation replaces the transcript once.
  const reload = useRef(false);
  /** A conversation asked for by a turn stopped before it came; the next uses it. */
  const creating = useRef<{
    readonly conversation: ReturnType<typeof aiService.createConversation>;
    /** The sweep it was asked in: after another, it may be someone else's. */
    readonly since: number;
  } | null>(null);
  /** The abort about to happen is the patient's Stop, not a sweep. */
  const stopping = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      // Detach only: the turn goes on (see the header).
      mounted.current = false;
    };
  }, []);

  const nextId = (prefix: string) => `${prefix}-${String((sequence.current += 1))}`;

  const hydrate = useCallback((loaded: readonly AiMessage[], again = false) => {
    if (busy.current || (hydrated.current && !again && !reload.current)) return;
    hydrated.current = true;
    reload.current = false;
    setMessages(loaded);
  }, []);

  const run = useCallback(
    async (text: string): Promise<boolean> => {
      const content = text.trim();
      if (content === '' || busy.current) return false;
      busy.current = true;
      lastText.current = content;
      failedPatientId.current = null;
      stopping.current = false;
      const abort = new AbortController();
      controller.current = abort;
      const untrack = trackAiTurn(abort);

      const patientId = nextId('local-patient');
      const assistantId = nextId('local-assistant');
      const patientMessage: AiMessage = {
        id: patientId,
        author: 'patient',
        body: content,
        at: new Date().toISOString(),
      };

      // Whether the message has been handed to `sendMessage`. A detached
      // turn that fails before that point did not take the patient's words
      // anywhere, so it does not report them as accepted (the draft stays).
      let started = false;
      // Whether the stream has delivered anything: past that point the
      // message was certainly taken.
      let heard = false;
      // State is written only while the screen is there AND the turn has
      // not been ended; a detached turn still reads its stream to the end.
      const alive = () => mounted.current && !abort.signal.aborted;
      // A sweep (sign-out, another account) or a link change ended this turn
      // while the screen is still up: give the composer back rather than
      // leave the typing indicator spinning over a stream that is gone.
      const dropUnsent = () => setMessages((current) => current.filter((m) => m.id !== patientId));
      // The patient's words must not be lost with the turn: the question
      // and any partial reply leave the transcript, `false` tells the screen
      // not to clear the draft, so the text is back in the composer to send
      // again. It is a send, not a Retry, because Retry would re-send into
      // a conversation id that may belong to the account that was just
      // signed out. If the server did finish a reply, reading the
      // conversation again shows it.
      let recovered = false;
      const recover = () => {
        if (recovered || !mounted.current || controller.current !== abort) return;
        recovered = true;
        setMessages((current) => current.filter((m) => m.id !== patientId && m.id !== assistantId));
        setTurn('idle');
        if (idRef.current !== undefined) {
          reload.current = true;
          void queryClient.invalidateQueries({ queryKey: aiKeys.detail(idRef.current) });
        }
      };
      // The reply ended early: what was written stays, and says so. With
      // nothing written it is a line under the question, not a bubble.
      const markIncomplete = () => {
        setMessages((current) => {
          const partial = current.find((m) => m.id === assistantId);
          if (partial !== undefined) {
            return current.map((m) => (m === partial ? { ...m, incomplete: true } : m));
          }
          return [
            ...current,
            {
              id: assistantId,
              author: 'assistant',
              body: '',
              at: new Date().toISOString(),
              incomplete: true,
            },
          ];
        });
      };
      // The cached copy of this conversation no longer has every message:
      // it is read again the next time it is opened, not under this screen.
      const markStale = () => {
        if (idRef.current === undefined) return;
        void queryClient.invalidateQueries({
          queryKey: aiKeys.detail(idRef.current),
          refetchType: 'none',
        });
      };
      let stopped = false;
      const keepStopped = () => {
        stopped = true;
        if (!mounted.current) return;
        markIncomplete();
        setTurn('idle');
        void queryClient.invalidateQueries({ queryKey: aiKeys.lists() });
        markStale();
      };
      const endedByAbort = () => {
        if (stopped) return true;
        recover();
        // Mounted: the text went back to the composer. Detached or replaced:
        // only a message that was already handed over counts as accepted.
        return recovered ? false : started;
      };
      // At the moment of the abort itself, not when the stream next yields:
      // a stream that does not react to the signal must not keep the
      // indicator up, and the next send must not be refused as "busy".
      abort.signal.addEventListener('abort', () => {
        if (controller.current !== abort) return;
        busy.current = false;
        if (stopping.current && started) keepStopped();
        else recover();
      });

      setError(null);
      setTurn('sending');
      setMessages((current) => [...current, patientMessage]);

      try {
        let id = idRef.current;
        if (id === undefined) {
          if (creating.current?.since !== draftGeneration()) creating.current = null;
          const pending = creating.current ?? {
            conversation: aiService.createConversation(mode),
            since: draftGeneration(),
          };
          creating.current = pending;
          const forget = () => {
            if (creating.current === pending) creating.current = null;
          };
          // Raced, so a Stop gives the text back now, not when this answers.
          const created = await Promise.race([
            pending.conversation.catch((failure: unknown) => {
              forget();
              throw failure;
            }),
            new Promise<null>((resolve) => {
              abort.signal.addEventListener('abort', () => resolve(null));
            }),
          ]);
          if (created === null || abort.signal.aborted) {
            // After a sweep it may belong to the account that signed out.
            if (!stopping.current) forget();
            return endedByAbort();
          }
          forget();
          id = created.id;
          idRef.current = id;
          if (alive()) setConversationId(id);
          void queryClient.invalidateQueries({ queryKey: aiKeys.lists() });
        }
        started = true;

        let body = '';
        let escalated = false;
        let finished = false;
        let failed = false;
        const upsertAssistant = () => {
          if (!alive()) return;
          setMessages((current) => {
            const reply: AiMessage = {
              id: assistantId,
              author: 'assistant',
              body,
              at: new Date().toISOString(),
              ...(escalated ? { escalated: true } : {}),
            };
            const index = current.findIndex((m) => m.id === assistantId);
            return index === -1
              ? [...current, reply]
              : current.map((m, i) => (i === index ? reply : m));
          });
        };

        for await (const event of aiService.sendMessage(id, content, abort.signal, locale)) {
          if (abort.signal.aborted) return endedByAbort();
          heard = true;
          if (event.type === 'delta') {
            body += event.text;
            if (alive()) setTurn('responding');
            upsertAssistant();
          } else if (event.type === 'escalation') {
            body = event.text;
            escalated = true;
            if (alive()) setTurn('responding');
            upsertAssistant();
          } else {
            finished = true;
            failed = event.error !== null || FAILED_STATUSES.has(event.status);
            if (event.escalated && !escalated) {
              escalated = true;
              if (body !== '') upsertAssistant();
            }
          }
        }

        if (abort.signal.aborted) return endedByAbort();
        // Detached: the reply is on the server now, so a reopened
        // conversation reads it; refresh what the cache holds for it.
        if (!mounted.current) {
          void queryClient.invalidateQueries({ queryKey: aiKeys.all });
          return true;
        }
        if (!finished || failed) {
          failedPatientId.current = patientId;
          if (heard) markIncomplete();
          setTurn('failed');
        } else {
          setTurn('idle');
          setCompletedReplies((n) => n + 1);
        }
        void queryClient.invalidateQueries({ queryKey: aiKeys.lists() });
        markStale();
        return true;
      } catch (caught) {
        if (abort.signal.aborted) return endedByAbort();
        if (isCancelled(caught)) return started;
        // Detached, with a real failure: if the server answered with a
        // refusal (an HTTP error status) the text was not taken and the
        // caller puts it back. A network drop or timeout after the request
        // went out may have been stored already, so it counts as handed
        // over: restoring it could send the same question twice. If the
        // message never reached `sendMessage` (the conversation could not
        // be created), nothing was sent and the text is always given back.
        if (!mounted.current) return started && (heard || !refusedByServer(caught));
        setError(caught);
        if (isAssistantUnavailable(caught)) {
          dropUnsent();
          setTurn('unavailable');
          return false;
        }
        if (
          typeof caught === 'object' &&
          caught !== null &&
          (caught as { code?: unknown }).code === 'patient_not_linked'
        ) {
          dropUnsent();
          setTurn('idle');
          return false;
        }
        if (isLimiterDown(caught) || (isApiError(caught) && caught.kind === 'rate_limited')) {
          // Kept, like a failed turn, so Retry re-sends it — but only
          // after the server's wait, which the screen reads off `error`.
          failedPatientId.current = patientId;
          setTurn('rate_limited');
        } else {
          failedPatientId.current = patientId;
          if (heard) markIncomplete();
          setTurn('failed');
        }
        return true;
      } finally {
        untrack();
        // Not if an aborted turn has already been replaced by a new one.
        if (controller.current === abort) busy.current = false;
      }
    },
    [locale, mode, queryClient],
  );

  const retry = useCallback(() => {
    const text = lastText.current;
    const failedId = failedPatientId.current;
    if (text === null || failedId === null || busy.current) return null;
    // The failed bubble, and any partial reply after it, go; `run` adds
    // the question again so the transcript has it exactly once.
    setMessages((current) => {
      const index = current.findIndex((m) => m.id === failedId);
      return index === -1 ? current : current.slice(0, index);
    });
    return { text, taken: run(text) };
  }, [run]);

  const stop = useCallback(() => {
    if (!busy.current) return;
    stopping.current = true;
    controller.current?.abort();
  }, []);

  const isBusy = useCallback(() => busy.current, []);

  return {
    messages,
    turn,
    error,
    conversationId,
    completedReplies,
    send: run,
    retry,
    stop,
    isBusy,
    hydrate,
  };
}
