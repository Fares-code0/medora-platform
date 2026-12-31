import { useRef, useState, type KeyboardEvent } from 'react';

import { useToast } from '@/app/providers';
import { Button, Modal, Textarea } from '@/components/ui';
import type { ChatMessage } from '@/features/shared-domain/conversations';
import { useT, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { useEditMessageMutation } from '../api/useMessagingQueries';
import { MESSAGE_MAX_LENGTH } from '../model/messaging-service';

/**
 * Edit a sent message. The bubble is never changed here: the thread shows the
 * new body only after the server confirmed and the thread was re-read. The
 * server stays the authority on the window, so a 409 after it closed is
 * answered in the dialog, with the original body untouched.
 */

/** Why the server refused an edit; `failed` is a failure that proves nothing (network, 5xx). */
function editRefusalKey(error: unknown): MessageKey {
  if (!isApiError(error)) return 'messaging.edit.failed';
  switch (error.kind) {
    case 'conflict':
      return error.code === 'conversation_closed' ? 'messaging.thread.readOnly' : 'messaging.edit.windowPassed';
    case 'forbidden':
    case 'not_found':
      return 'messaging.edit.notAllowed';
    case 'validation':
      return 'messaging.edit.invalid';
    default:
      return 'messaging.edit.failed';
  }
}

export interface MessageEditDialogProps {
  conversationId: string;
  message: ChatMessage;
  onClose: () => void;
}

export function MessageEditDialog({ conversationId, message, onClose }: MessageEditDialogProps) {
  const t = useT();
  const { toast } = useToast();
  const edit = useEditMessageMutation();
  const [draft, setDraft] = useState(message.body);
  const [serverError, setServerError] = useState<MessageKey | null>(null);
  const submitting = useRef(false);

  const trimmed = draft.trim();
  const localError: MessageKey | null =
    trimmed.length === 0
      ? 'messaging.edit.empty'
      : // The server trims, then applies its limit: count what it will count.
        trimmed.length > MESSAGE_MAX_LENGTH
        ? 'messaging.edit.tooLong'
        : null;
  const unchanged = trimmed === message.body;

  const save = () => {
    if (submitting.current || edit.isPending || localError !== null || unchanged) return;
    submitting.current = true;
    setServerError(null);
    edit.mutate(
      { conversationId, messageId: message.id, body: draft },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: t('messaging.edit.saved') });
          onClose();
        },
        onError: (error) => setServerError(editRefusalKey(error)),
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter saves, Shift+Enter is a new line; Escape is the dialog's own close.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      save();
    }
  };

  const shownError = serverError ?? (draft === message.body ? null : localError);

  return (
    <Modal
      open
      onClose={() => {
        if (!edit.isPending) onClose();
      }}
      title={t('messaging.edit.title')}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={edit.isPending}>
            {t('messaging.edit.cancel')}
          </Button>
          <Button
            onClick={save}
            loading={edit.isPending}
            disabled={edit.isPending || localError !== null || unchanged}
          >
            {t('messaging.edit.save')}
          </Button>
        </>
      }
    >
      <Textarea
        label={t('messaging.edit.label')}
        value={draft}
        rows={4}
        autoFocus
        disabled={edit.isPending}
        error={shownError === null ? undefined : t(shownError)}
        onChange={(event) => {
          setDraft(event.target.value);
          setServerError(null);
        }}
        onKeyDown={onKeyDown}
      />
    </Modal>
  );
}
