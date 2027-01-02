import {
  Archive,
  ArchiveRestore,
  BellOff,
  FileText,
  Image as ImageIcon,
  Link2,
  Trash2,
} from 'lucide-react';

import { Avatar, Badge, Button, Divider, Drawer, Switch } from '@/components/ui';
import type { Conversation } from '@/features/shared-domain/conversations';
import { useT } from '@/i18n';
import { cn } from '@/utils/cn';
import { localizedRelativeDayLabel } from '@/utils/dates';

import { threadMessages, useThreadQuery } from '../api/useMessagingQueries';
import {
  PRESENCE_META,
  ROLE_LABEL_KEYS,
  conversationContacts,
  conversationTitle,
  type ContactIndex,
  sharedAttachments,
  sharedLinks,
} from '../model/selectors';

import { WithPatientBadge } from './WithPatientBadge';

/**
 * Conversation details — participants (role, department, presence, last
 * active), shared files / media / links extracted from the thread, and
 * conversation settings (mute, archive, delete).
 */

export interface ConversationDetailsDrawerProps {
  open: boolean;
  onClose: () => void;
  conversation: Conversation;
  /** Contacts by id, from the messaging port (`useContactsQuery`). */
  contacts: ContactIndex;
  onToggleMute: () => void;
  onToggleArchive: () => void;
  onDelete: () => void;
  /**
   * False where the transport cannot delete a conversation (live: no route,
   * patient threads keep their history) — the button is disabled and says why.
   */
  canDelete?: boolean;
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="pb-1.5 pt-4 text-caption font-semibold uppercase tracking-wider text-text-tertiary">
      {children}
    </p>
  );
}

export function ConversationDetailsDrawer({
  open,
  onClose,
  conversation,
  contacts: contactIndex,
  onToggleMute,
  onToggleArchive,
  onDelete,
  canDelete = true,
}: ConversationDetailsDrawerProps) {
  const t = useT();
  const contacts = conversationContacts(conversation, contactIndex);
  // Shared assets come from the thread as loaded, not the list row — a live
  // row carries only its latest message. Same cache entry as the open thread.
  const thread = useThreadQuery(conversation.id);
  const loaded = threadMessages(thread.data?.pages);
  const withThread = loaded.length > 0 ? { ...conversation, messages: loaded } : conversation;
  const files = sharedAttachments(withThread, 'file');
  const media = sharedAttachments(withThread, 'image');
  const links = sharedLinks(withThread);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={conversationTitle(conversation, contactIndex)}
      size="sm"
    >
      <div className="flex flex-col">
        <SectionLabel>{t('admin.oversight.conversations.col.participants')}</SectionLabel>
        {conversation.withPatient === true ? <WithPatientBadge className="self-start" /> : null}
        <div className="flex flex-col gap-2">
          {contacts.map((contact) => (
            <div key={contact.id} className="flex items-center gap-2.5">
              <Avatar
                name={contact.name}
                size="sm"
                status={contact.presence === 'online' ? 'online' : undefined}
                decorative
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm font-medium text-text-primary">
                  {contact.name}
                </p>
                <p className="truncate text-caption text-text-tertiary">
                  {t(ROLE_LABEL_KEYS[contact.role])} · {contact.department}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                <span className="inline-flex items-center gap-1 text-caption text-text-secondary">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-1.5 w-1.5 rounded-pill',
                      PRESENCE_META[contact.presence].dotClass,
                    )}
                  />
                  {t(PRESENCE_META[contact.presence].labelKey)}
                </span>
                <span className="text-caption text-text-tertiary">
                  {t('messaging.details.lastActive', {
                    when: localizedRelativeDayLabel(contact.lastActiveAt),
                  })}
                </span>
              </div>
            </div>
          ))}
        </div>

        <SectionLabel>{t('messaging.details.files')}</SectionLabel>
        {files.length === 0 ? (
          <p className="text-caption text-text-secondary">{t('messaging.details.noFiles')}</p>
        ) : (
          files.map((file) => (
            <div key={file.id} className="flex items-center gap-2.5 py-1.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-surface bg-primary-subtle text-primary">
                <FileText aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm text-text-primary">{file.name}</p>
                <p className="text-caption text-text-tertiary">{file.sizeLabel}</p>
              </div>
            </div>
          ))
        )}

        <SectionLabel>{t('messaging.details.media')}</SectionLabel>
        {media.length === 0 ? (
          <p className="text-caption text-text-secondary">{t('messaging.details.noMedia')}</p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {media.map((item) => (
              <div
                key={item.id}
                role="img"
                aria-label={item.name}
                className="flex h-16 items-center justify-center rounded-surface bg-info-subtle text-info"
              >
                <ImageIcon aria-hidden="true" className="h-5 w-5" strokeWidth={1.5} />
              </div>
            ))}
          </div>
        )}

        <SectionLabel>{t('messaging.details.links')}</SectionLabel>
        {links.length === 0 ? (
          <p className="text-caption text-text-secondary">{t('messaging.details.noLinks')}</p>
        ) : (
          links.map((link) => (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 py-1 text-body-sm text-primary underline-offset-2 hover:underline"
            >
              <Link2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">{link.label}</span>
            </a>
          ))
        )}

        <Divider className="my-4" />

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-body-sm text-text-primary">
            <BellOff aria-hidden="true" className="h-4 w-4 text-text-tertiary" strokeWidth={1.75} />
            {t('messaging.details.mute')}
          </div>
          <Switch
            checked={conversation.muted}
            onCheckedChange={onToggleMute}
            aria-label={t('messaging.details.mute')}
          />
        </div>
        {conversation.muted ? (
          <Badge variant="neutral" className="mt-2 self-start">
            {t('messaging.details.muted')}
          </Badge>
        ) : null}

        <div className="mt-4 flex flex-col gap-2">
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={conversation.archived ? ArchiveRestore : Archive}
            onClick={onToggleArchive}
          >
            {conversation.archived ? t('messaging.thread.restore') : t('messaging.details.archive')}
          </Button>
          <Button
            variant="destructive-secondary"
            size="sm"
            leadingIcon={Trash2}
            onClick={onDelete}
            disabled={!canDelete}
            aria-describedby={canDelete ? undefined : 'conversation-delete-unavailable'}
          >
            {t('messaging.thread.delete')}
          </Button>
          {canDelete ? null : (
            <p id="conversation-delete-unavailable" className="text-caption text-text-secondary">
              {t('messaging.unavailable.delete')}
            </p>
          )}
        </div>
      </div>
    </Drawer>
  );
}
