import {
  Bell,
  BellRing,
  Calendar,
  FlaskConical,
  FolderHeart,
  Megaphone,
  MessageSquare,
  Pill,
  ServerCog,
  ShieldAlert,
  UserRound,
  type LucideIcon,
} from 'lucide-react';

import type { StatusKind } from '@/components/patterns';
import type { MessageKey } from '@/i18n';
import { MedoraAiLogo } from '@/shared/components/branding';

/**
 * Notifications domain model — feature-local types mirroring the future
 * notification/message DTOs. Everything is frontend-only: the dataset is
 * a deterministic seed persisted in localStorage through the mock
 * service; priorities map onto the sanctioned P8 StatusBadge vocabulary
 * (DS §8.8), and category icons/styles are the single source for every
 * surface (list, detail drawer, navbar bell).
 */

/* ── Categories ─────────────────────────────────────────────────── */

export type NotificationCategory =
  | 'appointments'
  | 'medical-records'
  | 'laboratory'
  | 'pharmacy'
  | 'patients'
  | 'ai'
  | 'system'
  | 'security';

export const NOTIFICATION_CATEGORY_META: Record<
  NotificationCategory,
  { readonly labelKey: MessageKey; readonly icon: LucideIcon; readonly iconClass: string }
> = {
  appointments: {
    labelKey: 'notifications.category.appointments',
    icon: Calendar,
    iconClass: 'bg-info-subtle text-info',
  },
  'medical-records': {
    labelKey: 'notifications.category.medicalRecords',
    icon: FolderHeart,
    iconClass: 'bg-primary-subtle text-primary',
  },
  laboratory: {
    labelKey: 'notifications.category.laboratory',
    icon: FlaskConical,
    iconClass: 'bg-error-subtle text-error',
  },
  pharmacy: {
    labelKey: 'notifications.category.pharmacy',
    icon: Pill,
    iconClass: 'bg-warning-subtle text-warning',
  },
  patients: {
    labelKey: 'notifications.category.patients',
    icon: UserRound,
    iconClass: 'bg-primary-subtle text-primary',
  },
  // The product's own name, the same string the navigation shows.
  ai: { labelKey: 'nav.assistant', icon: MedoraAiLogo, iconClass: 'bg-accent-subtle text-accent' },
  system: {
    labelKey: 'notifications.category.system',
    icon: ServerCog,
    iconClass: 'bg-surface-sunken text-text-secondary',
  },
  security: {
    labelKey: 'notifications.category.security',
    icon: ShieldAlert,
    iconClass: 'bg-error-subtle text-error',
  },
};

export const NOTIFICATION_CATEGORIES = Object.keys(
  NOTIFICATION_CATEGORY_META,
) as readonly NotificationCategory[];

export function isNotificationCategory(value: string): value is NotificationCategory {
  return (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

/* ── Priority & kind ────────────────────────────────────────────── */

export type NotificationPriority = 'normal' | 'important' | 'critical';

export const NOTIFICATION_PRIORITY_META: Record<
  NotificationPriority,
  { readonly labelKey: MessageKey; readonly kind: StatusKind }
> = {
  normal: { labelKey: 'notifications.priority.normal', kind: 'normal' },
  important: { labelKey: 'notifications.priority.important', kind: 'expiring' },
  critical: { labelKey: 'notifications.priority.critical', kind: 'critical' },
};

export const NOTIFICATION_PRIORITIES = Object.keys(
  NOTIFICATION_PRIORITY_META,
) as readonly NotificationPriority[];

export type NotificationKind = 'alert' | 'reminder' | 'update';

export const NOTIFICATION_KIND_META: Record<
  NotificationKind,
  { readonly labelKey: MessageKey; readonly icon: LucideIcon }
> = {
  alert: { labelKey: 'notifications.kind.alert', icon: BellRing },
  reminder: { labelKey: 'notifications.kind.reminder', icon: Bell },
  update: { labelKey: 'notifications.kind.update', icon: Megaphone },
};

export const NOTIFICATION_KINDS = Object.keys(
  NOTIFICATION_KIND_META,
) as readonly NotificationKind[];

/* ── Status (read/archive lifecycle) ────────────────────────────── */

/**
 * The page's views, carried in `?status=` (absent = `active`, the inbox).
 * `starred` is the `favorite` flag the API already serves — every starred
 * notification, archived or not, the way a saved item outlives the inbox.
 */
export type NotificationStatusFilter = 'active' | 'unread' | 'read' | 'starred' | 'archived';

export const NOTIFICATION_STATUS_FILTERS: readonly NotificationStatusFilter[] = [
  'active',
  'unread',
  'read',
  'starred',
  'archived',
];

export const NOTIFICATION_STATUS_LABELS: Record<NotificationStatusFilter, MessageKey> = {
  active: 'notifications.view.active',
  unread: 'notifications.view.unread',
  read: 'notifications.view.read',
  starred: 'notifications.view.starred',
  archived: 'notifications.view.archived',
};

/* ── Related clinical entities (mock ids only — no PHI) ─────────── */

export interface NotificationRelated {
  readonly patientId: string | null;
  readonly patientName: string | null;
  readonly recordId: string | null;
  readonly labId: string | null;
  readonly prescriptionId: string | null;
  readonly appointmentId: string | null;
}

export const NO_RELATED: NotificationRelated = {
  patientId: null,
  patientName: null,
  recordId: null,
  labId: null,
  prescriptionId: null,
  appointmentId: null,
};

/* ── The notification ───────────────────────────────────────────── */

export interface DoctorNotification {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly category: NotificationCategory;
  readonly priority: NotificationPriority;
  readonly kind: NotificationKind;
  readonly sender: string;
  readonly createdAt: string;
  readonly read: boolean;
  readonly archived: boolean;
  readonly favorite: boolean;
  readonly pinned: boolean;
  readonly related: NotificationRelated;
}

/* ── Communication center ───────────────────────────────────────── */

export type ConversationKind = 'direct' | 'announcement' | 'system';

export const CONVERSATION_KIND_META: Record<
  ConversationKind,
  {
    readonly labelKey: MessageKey;
    /** The read-only notice for a channel of this kind. */
    readonly readOnlyKey: MessageKey;
    readonly icon: LucideIcon;
  }
> = {
  direct: {
    labelKey: 'notifications.conversation.direct',
    readOnlyKey: 'notifications.chat.readOnly.direct',
    icon: MessageSquare,
  },
  announcement: {
    labelKey: 'notifications.conversation.announcement',
    readOnlyKey: 'notifications.chat.readOnly.announcement',
    icon: Megaphone,
  },
  system: {
    labelKey: 'notifications.conversation.system',
    readOnlyKey: 'notifications.chat.readOnly.system',
    icon: ServerCog,
  },
};

export interface ChatMessage {
  readonly id: string;
  /** 'me' = the signed-in doctor; anything else is the display name. */
  readonly from: string;
  readonly body: string;
  readonly at: string;
  readonly failed?: boolean;
}

export interface Conversation {
  readonly id: string;
  readonly name: string;
  readonly kind: ConversationKind;
  /** Role/subtitle line, e.g. "Cardiology" or "All staff". */
  readonly caption: string;
  readonly messages: readonly ChatMessage[];
  readonly unreadCount: number;
  /** Announcements and system channels are read-only for doctors. */
  readonly readOnly: boolean;
}

/* ── Preferences (persisted per user) ───────────────────────────── */

export type NotificationChannel = 'email' | 'sms' | 'push' | 'desktop' | 'inApp';

export const NOTIFICATION_CHANNEL_META: Record<
  NotificationChannel,
  { readonly labelKey: MessageKey; readonly descriptionKey: MessageKey }
> = {
  email: {
    labelKey: 'notifications.channel.email',
    descriptionKey: 'notifications.channel.email.description',
  },
  sms: {
    labelKey: 'notifications.channel.sms',
    descriptionKey: 'notifications.channel.sms.description',
  },
  push: {
    labelKey: 'notifications.channel.push',
    descriptionKey: 'notifications.channel.push.description',
  },
  desktop: {
    labelKey: 'notifications.channel.desktop',
    descriptionKey: 'notifications.channel.desktop.description',
  },
  inApp: {
    labelKey: 'notifications.channel.inApp',
    descriptionKey: 'notifications.channel.inApp.description',
  },
};

export const NOTIFICATION_CHANNELS = Object.keys(
  NOTIFICATION_CHANNEL_META,
) as readonly NotificationChannel[];

export interface NotificationPreferences {
  readonly channels: Record<NotificationChannel, boolean>;
  readonly quietHours: {
    readonly enabled: boolean;
    /** "HH:MM" 24h */
    readonly from: string;
    readonly to: string;
  };
  /** Per-category opt-in; security cannot be disabled (enforced in UI). */
  readonly categories: Record<NotificationCategory, boolean>;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  channels: { email: true, sms: false, push: true, desktop: false, inApp: true },
  quietHours: { enabled: false, from: '22:00', to: '07:00' },
  categories: {
    appointments: true,
    'medical-records': true,
    laboratory: true,
    pharmacy: true,
    patients: true,
    ai: true,
    system: true,
    security: true,
  },
};

/* ── Badge counts (shell integration) ───────────────────────────── */

export interface NotificationBadgeCounts {
  readonly notifications: number;
  readonly messages: number;
}
