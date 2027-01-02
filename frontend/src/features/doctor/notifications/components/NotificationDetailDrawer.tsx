import {
  Archive,
  ArchiveRestore,
  Calendar,
  FlaskConical,
  FolderHeart,
  Mail,
  MailOpen,
  Pill,
  Pin,
  PinOff,
  Star,
  Trash2,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Stack } from '@/components/layout';
import { Fact, FactGrid } from '@/components/patterns';
import { Badge, Button, Drawer } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { formatDate, formatTime, localizedRelativeDayLabel } from '@/utils/dates';

import { notificationCapabilities } from '../model/capabilities';
import type { NotificationPatch } from '../model/notification-service';
import { resolveRelatedLinks, type RelatedKind, type RelatedLink } from '../model/related-links';
import {
  NOTIFICATION_CATEGORY_META,
  NOTIFICATION_KIND_META,
  NOTIFICATION_PRIORITY_META,
  type DoctorNotification,
} from '../model/types';


import { CategoryIcon } from './NotificationCells';

const FACT_ROWS: readonly { kind: RelatedKind; labelKey: MessageKey }[] = [
  { kind: 'patient', labelKey: 'notifications.detail.patient' },
  { kind: 'record', labelKey: 'notifications.detail.medicalRecord' },
  { kind: 'labOrder', labelKey: 'notifications.detail.labOrder' },
  { kind: 'prescription', labelKey: 'notifications.detail.prescription' },
  { kind: 'appointment', labelKey: 'notifications.detail.appointment' },
];

const BUTTONS: readonly {
  kind: RelatedKind;
  labelKey: MessageKey;
  icon: LucideIcon;
  primary?: boolean;
}[] = [
  { kind: 'patient', labelKey: 'notifications.detail.viewPatient', icon: UserRound, primary: true },
  { kind: 'record', labelKey: 'notifications.detail.medicalRecord', icon: FolderHeart },
  { kind: 'labOrder', labelKey: 'notifications.detail.labResults', icon: FlaskConical },
  { kind: 'prescription', labelKey: 'notifications.detail.prescriptions', icon: Pill },
  { kind: 'appointment', labelKey: 'notifications.category.appointments', icon: Calendar },
];

/** A public id is Latin-only, so it is isolated left-to-right inside RTL copy. */
function RelatedFact({
  label,
  link,
  t,
}: {
  label: string;
  link: RelatedLink;
  t: ReturnType<typeof useT>;
}) {
  if (link.status === 'none') return null;
  return (
    <Fact label={label}>
      {link.status === 'link' ? (
        <span className="font-mono" dir="ltr">
          {link.id}
        </span>
      ) : (
        <span className="text-text-secondary">{t('notifications.detail.unavailable')}</span>
      )}
    </Fact>
  );
}

/**
 * Notification detail — a Drawer (P3 pattern) with the full message,
 * sender/category/priority facts, links to every related clinical
 * entity, and the complete action set. Opening a notification marks it
 * read (handled by the page); actions apply immediately.
 */

export interface NotificationDetailDrawerProps {
  notification: DoctorNotification | null;
  onClose: () => void;
  onPatch: (ids: readonly string[], patch: NotificationPatch) => void;
  onDelete: (notification: DoctorNotification) => void;
  /** `false` outside the doctor workspace, where the linked pages are refused. */
  relatedLinks?: boolean;
}

export function NotificationDetailDrawer({
  notification,
  onClose,
  onPatch,
  onDelete,
  relatedLinks = true,
}: NotificationDetailDrawerProps) {
  const navigate = useNavigate();
  const t = useT();

  if (notification === null) {
    return (
      <Drawer
        open={false}
        onClose={onClose}
        title={t('notifications.detail.title')}
        size="md"
        children={null}
      />
    );
  }

  const one = [notification.id];
  const categoryMeta = NOTIFICATION_CATEGORY_META[notification.category];
  const priorityMeta = NOTIFICATION_PRIORITY_META[notification.priority];
  const { related } = notification;
  const links = resolveRelatedLinks(related);

  const go = (href: string) => {
    onClose();
    navigate(href);
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={t('notifications.detail.title')}
      size="md"
      footer={
        <>
          <Button
            variant="secondary"
            leadingIcon={notification.read ? Mail : MailOpen}
            onClick={() => onPatch(one, { read: !notification.read })}
          >
            {notification.read ? t('notifications.bulk.markUnread') : t('notifications.bulk.markRead')}
          </Button>
          {notificationCapabilities.organize ? (
            <Button
              variant="secondary"
              leadingIcon={notification.archived ? ArchiveRestore : Archive}
              onClick={() => {
                onPatch(one, { archived: !notification.archived });
                onClose();
              }}
            >
              {notification.archived ? t('notifications.detail.unarchive') : t('notifications.row.archive')}
            </Button>
          ) : null}
          {notificationCapabilities.remove ? (
            <Button
              variant="destructive-secondary"
              leadingIcon={Trash2}
              onClick={() => onDelete(notification)}
            >
              {t('notifications.row.delete')}
            </Button>
          ) : null}
        </>
      }
    >
      <Stack gap={6}>
        <div className="flex items-start gap-3">
          <CategoryIcon category={notification.category} />
          <div className="min-w-0">
            <h3 className="text-body font-semibold text-text-primary">{notification.title}</h3>
            <p className="mt-0.5 text-caption tabular-nums text-text-tertiary">
              {formatDate(notification.createdAt)} · {formatTime(notification.createdAt)} ·{' '}
              {localizedRelativeDayLabel(notification.createdAt)}
            </p>
          </div>
        </div>

        <p className="whitespace-pre-line text-body-sm text-text-secondary">{notification.body}</p>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="neutral">{t(categoryMeta.labelKey)}</Badge>
          <Badge variant="neutral">{t(NOTIFICATION_KIND_META[notification.kind].labelKey)}</Badge>
          <Badge
            variant={
              notification.priority === 'critical'
                ? 'error'
                : notification.priority === 'important'
                  ? 'warning'
                  : 'neutral'
            }
          >
            {t('notifications.priority.badge', { priority: t(priorityMeta.labelKey) })}
          </Badge>
        </div>

        <FactGrid>
          <Fact label={t('notifications.detail.sender')}>{notification.sender}</Fact>
          <Fact label={t('notifications.detail.category')}>{t(categoryMeta.labelKey)}</Fact>
          {related.patientName ? (
            <Fact label={t('notifications.detail.patient')}>{related.patientName}</Fact>
          ) : null}
          {FACT_ROWS.map(({ kind, labelKey }) => (
            <RelatedFact key={kind} label={t(labelKey)} link={links[kind]} t={t} />
          ))}
        </FactGrid>

        {/* Related-entity quick navigation — only for ids with the public shape */}
        {relatedLinks && BUTTONS.some(({ kind }) => links[kind].status === 'link') ? (
          <div className="flex flex-wrap items-center gap-2">
            {BUTTONS.map(({ kind, labelKey, icon, primary }) => {
              const link = links[kind];
              return link.status === 'link' ? (
                <Button
                  key={kind}
                  size="sm"
                  variant={primary ? 'primary' : 'secondary'}
                  leadingIcon={icon}
                  onClick={() => go(link.href)}
                >
                  {t(labelKey)}
                </Button>
              ) : null;
            })}
          </div>
        ) : null}

        {notificationCapabilities.organize ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={Star}
              onClick={() => onPatch(one, { favorite: !notification.favorite })}
            >
              {notification.favorite
                ? t('notifications.row.removeFavorite')
                : t('notifications.row.addFavorite')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={notification.pinned ? PinOff : Pin}
              onClick={() => onPatch(one, { pinned: !notification.pinned })}
            >
              {notification.pinned ? t('notifications.row.unpin') : t('notifications.row.pin')}
            </Button>
          </div>
        ) : null}
      </Stack>
    </Drawer>
  );
}
