import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';

import { FileText, LoaderCircle, Paperclip, SendHorizontal, Smile, X } from 'lucide-react';

import { Button, IconButton, Tooltip } from '@/components/ui';
import type { MessageAttachment } from '@/features/shared-domain/conversations';
import { useOutsideClick } from '@/hooks/useOutsideClick';
import { useT, useTx, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';
import { cn } from '@/utils/cn';

import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MIME_TYPES,
} from '../model/messaging-service';

/**
 * Chat composer — floating multi-line input. Enter sends, Shift+Enter
 * inserts a newline, Escape blurs. Drafts autosave on a debounce (the
 * parent persists them); the emoji button opens a small inline picker that
 * appends to the draft. The textarea auto-grows up to ~6 lines.
 */

const MAX_LENGTH = 2000;
const DRAFT_DEBOUNCE_MS = 600;

const EMOJI = ['🙂', '😀', '😂', '👍', '🙏', '❤️', '🎉', '😢', '😮', '🤝', '✅', '⏰'] as const;

/** One file picked in the composer: uploading, stored (has its id), or refused. */
interface PendingAttachment {
  readonly localId: string;
  readonly name: string;
  readonly status: 'uploading' | 'ready' | 'failed';
  readonly attachment?: MessageAttachment;
  readonly errorKey?: MessageKey;
}

/** Why the server refused an upload, in the composer's words. */
function uploadErrorKey(error: unknown): MessageKey {
  if (!isApiError(error)) return 'messaging.attach.failed';
  if (error.code === 'service_unavailable') return 'messaging.attach.storageUnavailable';
  switch (error.kind) {
    case 'validation':
      return 'messaging.attach.rejected';
    case 'forbidden':
      return 'messaging.attach.forbidden';
    case 'server':
      if (error.ref === 'HTTP-503') return 'messaging.attach.storageUnavailable';
      if (error.ref === 'HTTP-413') return 'messaging.attach.tooLarge';
      return 'messaging.attach.failed';
    default:
      return 'messaging.attach.failed';
  }
}

export interface MessageComposerProps {
  /**
   * Initial value only (the parent keys this by conversation). A saved draft
   * is always older than what is being typed, so one that arrives on a later
   * poll never replaces the field's text.
   */
  draft: string;
  sending: boolean;
  /** The body, and the stored uploads to send with it (empty without any). */
  onSend: (body: string, attachments: readonly MessageAttachment[]) => void;
  onDraftChange: (draft: string) => void;
  disabled?: boolean;
  /**
   * The demo's "type [fail]" hint. Live there is no such device — and no
   * realtime channel (#133) — so the hint says when replies appear instead.
   */
  demoHint?: boolean;
  /**
   * Stores one picked file (`POST /files`). Absent where the transport has no
   * file store (the demo), and then the composer offers no attach control.
   */
  onUploadAttachment?: ((file: File) => Promise<MessageAttachment>) | undefined;
}

export function MessageComposer({
  draft,
  sending,
  onSend,
  onDraftChange,
  disabled = false,
  demoHint = true,
  onUploadAttachment,
}: MessageComposerProps) {
  const t = useT();
  const tx = useTx();
  const [value, setValue] = useState(draft);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pending, setPending] = useState<readonly PendingAttachment[]>([]);
  const [pickError, setPickError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const emojiRef = useRef<HTMLDivElement | null>(null);
  const draftTimer = useRef<number | null>(null);
  /** Text typed but not yet handed to `onDraftChange`. */
  const unsavedDraft = useRef<string | null>(null);
  const saveDraft = useRef(onDraftChange);
  useEffect(() => {
    saveDraft.current = onDraftChange;
  }, [onDraftChange]);

  const emojiRefs = useMemo(() => [emojiRef], []);
  const closeEmoji = useCallback(() => setEmojiOpen(false), []);
  useOutsideClick(emojiRefs, closeEmoji, emojiOpen);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${String(Math.min(textarea.scrollHeight, 132))}px`;
  }, [value]);

  useEffect(
    () => () => {
      if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
      // Leaving inside the debounce must not lose the last words typed.
      if (unsavedDraft.current !== null) saveDraft.current(unsavedDraft.current);
      unsavedDraft.current = null;
    },
    [],
  );

  const update = (next: string) => {
    setValue(next);
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    unsavedDraft.current = next;
    draftTimer.current = window.setTimeout(() => {
      unsavedDraft.current = null;
      saveDraft.current(next);
    }, DRAFT_DEBOUNCE_MS);
  };

  const insertEmoji = (emoji: string) => {
    update(value.length + emoji.length <= MAX_LENGTH ? value + emoji : value);
    setEmojiOpen(false);
    textareaRef.current?.focus();
  };

  // Every picked file must be stored before the message can go: a send that
  // silently dropped an upload still in flight (or one the server refused)
  // would deliver a different message from the one on screen.
  const attachmentsSettled = pending.every((entry) => entry.status === 'ready');

  const send = () => {
    const body = value.trim();
    if (body === '' || sending || disabled || !attachmentsSettled) return;
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    unsavedDraft.current = null;
    const attachments = pending.flatMap((entry) =>
      entry.attachment === undefined ? [] : [entry.attachment],
    );
    setValue('');
    setPending([]);
    setPickError(null);
    onSend(body, attachments);
  };

  const pickFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // Cleared so picking the same file again (after removing it) fires again.
    event.target.value = '';
    if (onUploadAttachment === undefined || files.length === 0) return;
    setPickError(null);
    if (files.length > ATTACHMENT_MAX_COUNT - pending.length) {
      setPickError(t('messaging.attach.tooMany', { max: ATTACHMENT_MAX_COUNT }));
      return;
    }
    for (const file of files) {
      if (!ATTACHMENT_MIME_TYPES.includes(file.type)) {
        setPickError(t('messaging.attach.wrongType', { name: file.name }));
        return;
      }
      if (file.size > ATTACHMENT_MAX_BYTES) {
        setPickError(t('messaging.attach.tooLarge', { name: file.name }));
        return;
      }
    }
    for (const file of files) {
      const localId = crypto.randomUUID();
      const settle = (patch: Partial<PendingAttachment>) =>
        setPending((current) =>
          current.map((entry) => (entry.localId === localId ? { ...entry, ...patch } : entry)),
        );
      setPending((current) => [...current, { localId, name: file.name, status: 'uploading' }]);
      onUploadAttachment(file).then(
        (attachment) => settle({ status: 'ready', attachment }),
        (error: unknown) => settle({ status: 'failed', errorKey: uploadErrorKey(error) }),
      );
    }
  };

  const removePending = (localId: string) => {
    setPending((current) => current.filter((entry) => entry.localId !== localId));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    } else if (event.key === 'Escape') {
      event.currentTarget.blur();
    }
  };

  const remaining = MAX_LENGTH - value.length;

  return (
    <div className="border-t border-border bg-surface p-3">
      {pending.length > 0 ? (
        <ul aria-label={t('messaging.attach.listLabel')} className="mb-2 flex flex-wrap gap-1.5">
          {pending.map((entry) => (
            <li
              key={entry.localId}
              className={cn(
                'flex max-w-full items-center gap-1.5 rounded-surface border bg-surface-sunken py-1 ps-2 pe-1',
                entry.status === 'failed' ? 'border-error' : 'border-border',
              )}
            >
              {entry.status === 'uploading' ? (
                <LoaderCircle
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 animate-spin text-text-secondary"
                />
              ) : (
                <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-caption font-medium text-text-primary">
                  {entry.name}
                </span>
                {entry.status === 'uploading' ? (
                  <span className="block text-caption text-text-secondary" role="status">
                    {t('messaging.attach.uploading')}
                  </span>
                ) : entry.attachment !== undefined ? (
                  <span className="block text-caption text-text-secondary">
                    {entry.attachment.sizeLabel}
                  </span>
                ) : entry.errorKey !== undefined ? (
                  <span className="block text-caption text-error" role="alert">
                    {t(entry.errorKey, { name: entry.name })}
                  </span>
                ) : null}
              </span>
              <IconButton
                icon={X}
                size="sm"
                variant="neutral"
                aria-label={t('messaging.attach.remove', { name: entry.name })}
                onClick={() => removePending(entry.localId)}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {pickError !== null ? (
        <p role="alert" className="mb-2 px-1 text-caption text-error">
          {pickError}
        </p>
      ) : null}
      {!attachmentsSettled ? (
        <p className="mb-2 px-1 text-caption text-text-secondary">
          {t('messaging.attach.pendingBlocksSend')}
        </p>
      ) : null}
      <div
        className={cn(
          'flex items-end gap-2 rounded-surface border border-border-strong bg-surface p-2',
          'transition-colors duration-base focus-within:border-primary',
        )}
      >
        <div ref={emojiRef} className="relative">
          {emojiOpen ? (
            <div
              role="listbox"
              aria-label={t('messaging.composer.emoji')}
              className={cn(
                'absolute bottom-full start-0 z-dropdown mb-2 grid w-44 grid-cols-6 gap-0.5',
                'rounded-surface border border-border bg-surface-overlay p-1.5 shadow-modal',
              )}
            >
              {EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  role="option"
                  aria-selected={false}
                  aria-label={t('messaging.composer.insert', { emoji })}
                  onClick={() => insertEmoji(emoji)}
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-surface text-h4',
                    'transition-colors duration-fast hover:bg-surface-sunken',
                  )}
                >
                  {emoji}
                </button>
              ))}
            </div>
          ) : null}
          <Tooltip content={t('messaging.composer.emoji')}>
            <IconButton
              icon={Smile}
              size="sm"
              variant="neutral"
              aria-label={t('messaging.composer.insertEmoji')}
              aria-expanded={emojiOpen}
              onClick={() => setEmojiOpen((open) => !open)}
            />
          </Tooltip>
        </div>

        {onUploadAttachment !== undefined ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              accept={ATTACHMENT_MIME_TYPES.join(',')}
              data-testid="attachment-input"
              onChange={pickFiles}
            />
            <Tooltip content={t('messaging.attach.action')}>
              <IconButton
                icon={Paperclip}
                size="sm"
                variant="neutral"
                aria-label={t('messaging.attach.action')}
                disabled={disabled || pending.length >= ATTACHMENT_MAX_COUNT}
                onClick={() => fileInputRef.current?.click()}
              />
            </Tooltip>
          </>
        ) : null}

        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          maxLength={MAX_LENGTH}
          disabled={disabled}
          placeholder={t('messaging.composer.placeholder')}
          aria-label={t('messaging.composer.label')}
          onChange={(event) => update(event.target.value)}
          onKeyDown={onKeyDown}
          className={cn(
            'max-h-[132px] min-h-[32px] flex-1 resize-none bg-transparent px-1 py-1.5',
            // The placeholder colour role, for the reason
            // ui/internal/styles.ts records: the disabled one is a 3:1
            // non-text token and a placeholder in an active field is text.
            'text-body text-text-primary placeholder:text-text-placeholder focus:outline-none',
            // 16px on a coarse pointer so iOS Safari does not zoom into the
            // focused composer (as every text field does, ui/internal/styles.ts).
            'touch:text-h3',
            'disabled:cursor-not-allowed disabled:text-text-disabled',
          )}
        />

        <Button
          size="sm"
          leadingIcon={SendHorizontal}
          loading={sending}
          disabled={disabled || value.trim() === '' || !attachmentsSettled}
          onClick={send}
          aria-label={t('appointmentDetail.sendMessage')}
        >
          {t('notifications.chat.send')}
        </Button>
      </div>
      <div className="mt-1 flex items-center justify-between px-1">
        {demoHint ? (
          <p className="text-caption text-text-secondary">
            {tx('messaging.composer.demoHint', {
              code: (
                <code dir="ltr" className="font-mono">
                  [fail]
                </code>
              ),
            })}
          </p>
        ) : (
          <p className="text-caption text-text-secondary">{t('messaging.composer.liveHint')}</p>
        )}
        <p
          className={cn(
            'text-caption tabular-nums',
            remaining < 100 ? 'text-warning' : 'text-text-tertiary',
          )}
          aria-live="polite"
        >
          {value.length}/{MAX_LENGTH}
        </p>
      </div>
    </div>
  );
}
