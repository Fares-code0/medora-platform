import {
  Accessibility,
  Activity,
  BadgeCheck,
  Bell,
  CalendarClock,
  Info,
  Palette,
  Plug,
  Settings2,
  ShieldCheck,
  UserRound,
  UserRoundCog,
  Lock,
  type LucideIcon,
} from 'lucide-react';

import type { MessageKey } from '@/i18n';

/**
 * Settings domain model — feature-local types for the Doctor Settings &
 * Profile Center. Everything is frontend-only: one structured document per
 * user persisted through the mock service (localStorage), plus flat
 * interface preferences that route through the typed preferences service.
 * No PHI — the document describes the doctor's own account, never patients.
 */

/* ── Sections (left navigation) ─────────────────────────────────── */

export type SettingsSection =
  | 'profile'
  | 'verification'
  | 'account'
  | 'security'
  | 'privacy'
  | 'notifications'
  | 'availability'
  | 'appearance'
  | 'preferences'
  | 'accessibility'
  | 'integrations'
  | 'activity'
  | 'about';

export interface SettingsSectionMeta {
  readonly id: SettingsSection;
  readonly labelKey: MessageKey;
  readonly descriptionKey: MessageKey;
  readonly icon: LucideIcon;
  /** Nav group header, Stripe/Linear style. */
  readonly group: 'Account' | 'Workspace' | 'System';
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: 'profile',
    labelKey: 'settings.section.profile',
    descriptionKey: 'settings.section.profile.description',
    icon: UserRound,
    group: 'Account',
  },
  {
    id: 'verification',
    labelKey: 'settings.section.verification',
    descriptionKey: 'settings.section.verification.description',
    icon: BadgeCheck,
    group: 'Account',
  },
  {
    id: 'account',
    labelKey: 'settings.section.account',
    descriptionKey: 'settings.section.account.description',
    icon: UserRoundCog,
    group: 'Account',
  },
  {
    id: 'security',
    labelKey: 'settings.section.security',
    descriptionKey: 'settings.section.security.description',
    icon: Lock,
    group: 'Account',
  },
  {
    id: 'privacy',
    labelKey: 'settings.section.privacy',
    descriptionKey: 'settings.section.privacy.description',
    icon: ShieldCheck,
    group: 'Account',
  },
  {
    id: 'notifications',
    labelKey: 'settings.section.notifications',
    descriptionKey: 'settings.section.notifications.description',
    icon: Bell,
    group: 'Workspace',
  },
  {
    id: 'availability',
    labelKey: 'settings.section.availability',
    descriptionKey: 'settings.section.availability.description',
    icon: CalendarClock,
    group: 'Workspace',
  },
  {
    id: 'appearance',
    labelKey: 'settings.section.appearance',
    descriptionKey: 'settings.section.appearance.description',
    icon: Palette,
    group: 'Workspace',
  },
  {
    id: 'preferences',
    labelKey: 'settings.section.preferences',
    descriptionKey: 'settings.section.preferences.description',
    icon: Settings2,
    group: 'Workspace',
  },
  {
    id: 'accessibility',
    labelKey: 'settings.section.accessibility',
    descriptionKey: 'settings.section.accessibility.description',
    icon: Accessibility,
    group: 'Workspace',
  },
  {
    id: 'integrations',
    labelKey: 'settings.section.integrations',
    descriptionKey: 'settings.section.integrations.description',
    icon: Plug,
    group: 'System',
  },
  {
    id: 'activity',
    labelKey: 'settings.section.activity',
    descriptionKey: 'settings.section.activity.description',
    icon: Activity,
    group: 'System',
  },
  {
    id: 'about',
    labelKey: 'settings.section.about',
    descriptionKey: 'settings.section.about.description',
    icon: Info,
    group: 'System',
  },
];

/** The rail's group headings, by the group id each section carries. */
export const SETTINGS_GROUP_LABELS: Record<SettingsSectionMeta['group'], MessageKey> = {
  Account: 'settings.group.account',
  Workspace: 'settings.group.workspace',
  System: 'settings.group.system',
};

export function isSettingsSection(value: string): value is SettingsSection {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

/* ── Account ────────────────────────────────────────────────────── */

export interface AccountSettings {
  readonly email: string;
  readonly username: string;
  readonly phone: string;
  readonly passwordUpdatedAt: string;
  /**
   * Demo-only mock credential the fake backend verifies "current password"
   * against. A real API owns this server-side; it exists so the change-
   * password flow has honest validation, and it never renders in the UI.
   */
  readonly mockPassword: string;
}

/* ── Security ───────────────────────────────────────────────────── */

/**
 * What the adapter puts where the server named no device or location. The
 * Security section shows its translation; any other value is data.
 */
export const UNKNOWN_DEVICE = 'Unknown device';
export const UNKNOWN_LOCATION = 'Location unknown';

export interface TrustedDevice {
  readonly id: string;
  readonly name: string;
  /** The server also names form factors where it cannot tell the OS. */
  readonly platform: 'windows' | 'mac' | 'ios' | 'android' | 'desktop' | 'mobile' | 'tablet';
  readonly addedAt: string;
  readonly lastSeenAt: string;
  readonly current: boolean;
}

export interface ActiveSession {
  readonly id: string;
  readonly device: string;
  readonly browser: string;
  readonly location: string;
  readonly ipAddress: string;
  readonly startedAt: string;
  readonly current: boolean;
}

export interface LoginEvent {
  readonly id: string;
  readonly at: string;
  readonly device: string;
  readonly location: string;
  readonly status: 'success' | 'failed';
}

export interface SecuritySettings {
  readonly twoFactorEnabled: boolean;
  /**
   * How many single-use recovery codes the account has left — `GET /me/2fa`
   * (owner decision R2), the only place the server states it. `null` when
   * the number is not known: the demo, an API built from `main` (which has
   * no such route), or a read that failed. Live, a number is also the sign
   * that this server re-enrols an authenticator (R4 shipped with R2).
   */
  readonly recoveryCodesRemaining: number | null;
  readonly trustedDevices: readonly TrustedDevice[];
  readonly activeSessions: readonly ActiveSession[];
  readonly loginHistory: readonly LoginEvent[];
}

/* ── Privacy ────────────────────────────────────────────────────── */

export interface PrivacySettings {
  /** Share professional profile with in-network providers. */
  readonly dataSharing: boolean;
  readonly analytics: boolean;
  readonly cookies: boolean;
  readonly aiDataUsage: boolean;
}

/* ── Workflow preferences ───────────────────────────────────────── */

export type LandingPage = 'overview' | 'patients' | 'appointments' | 'labs' | 'messages';
export type PatientTab = 'summary' | 'records' | 'labs' | 'prescriptions';
export type RecordsTab = 'all' | 'recent' | 'critical';
export type DateFormat = 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';
export type TimeFormat = '12h' | '24h';

export interface WorkflowPreferences {
  readonly landingPage: LandingPage;
  readonly defaultPatientTab: PatientTab;
  readonly defaultRecordsTab: RecordsTab;
  readonly autoSaveDrafts: boolean;
  readonly dateFormat: DateFormat;
  readonly timeFormat: TimeFormat;
  readonly timezone: string;
}

/* ── Integrations ───────────────────────────────────────────────── */

export type IntegrationId = 'google-calendar' | 'outlook' | 'zoom' | 'teams';

export interface IntegrationState {
  readonly id: IntegrationId;
  readonly connected: boolean;
  readonly connectedAt: string | null;
  /** Account label shown while connected, e.g. an email address. */
  readonly account: string | null;
}

export interface IntegrationMeta {
  readonly id: IntegrationId;
  readonly name: string;
  readonly category: 'Calendar' | 'Meetings';
  readonly descriptionKey: MessageKey;
}

export const INTEGRATION_META: readonly IntegrationMeta[] = [
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    category: 'Calendar',
    descriptionKey: 'settings.integrations.googleCalendar',
  },
  {
    id: 'outlook',
    name: 'Outlook Calendar',
    category: 'Calendar',
    descriptionKey: 'settings.integrations.outlook',
  },
  {
    id: 'zoom',
    name: 'Zoom',
    category: 'Meetings',
    descriptionKey: 'settings.integrations.zoom',
  },
  {
    id: 'teams',
    name: 'Microsoft Teams',
    category: 'Meetings',
    descriptionKey: 'settings.integrations.teams',
  },
];

/* ── Activity log ───────────────────────────────────────────────── */

export type ActivityKind =
  'profile' | 'password' | 'login' | 'settings' | 'security' | 'integration' | 'privacy';

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, MessageKey> = {
  profile: 'settings.activity.kind.profile',
  password: 'settings.activity.kind.password',
  login: 'settings.activity.kind.login',
  settings: 'settings.activity.kind.settings',
  security: 'settings.activity.kind.security',
  integration: 'settings.activity.kind.integration',
  privacy: 'settings.activity.kind.privacy',
};

export interface ActivityEntry {
  readonly id: string;
  readonly at: string;
  readonly kind: ActivityKind;
  readonly summary: string;
  readonly detail: string | null;
}

/* ── Verification documents (NEW-46) ────────────────────────────── */

/**
 * What a filed credential is — the server's vocabulary (API §3.6a), kept in
 * its wire spelling because nothing here renames it.
 */
export type VerificationDocumentKind =
  'medical_license' | 'degree_certificate' | 'national_id' | 'other';

export const VERIFICATION_DOCUMENT_KINDS: readonly VerificationDocumentKind[] = [
  'medical_license',
  'degree_certificate',
  'national_id',
  'other',
];

/** The admin review's own names (`features/admin/doctors/doctors.ts`), so both sides read alike. */
export const VERIFICATION_DOCUMENT_KIND_LABELS: Record<VerificationDocumentKind, MessageKey> = {
  medical_license: 'settings.verification.kind.medicalLicense',
  degree_certificate: 'settings.verification.kind.degreeCertificate',
  national_id: 'settings.verification.kind.nationalId',
  other: 'settings.verification.kind.other',
};

/**
 * The three an administrator must approve before verification can be
 * completed; `other` is optional supporting material.
 */
export const REQUIRED_VERIFICATION_DOCUMENT_KINDS: readonly VerificationDocumentKind[] = [
  'medical_license',
  'degree_certificate',
  'national_id',
];

export type VerificationDecision = 'pending' | 'approved' | 'rejected';

export const VERIFICATION_DECISION_LABELS: Record<VerificationDecision, MessageKey> = {
  pending: 'settings.verification.decision.pending',
  approved: 'settings.verification.decision.approved',
  rejected: 'settings.verification.decision.rejected',
};

export interface VerificationDocument {
  readonly id: string;
  readonly kind: VerificationDocumentKind;
  readonly fileId: string;
  /** ISO instant. */
  readonly uploadedAt: string;
  /** The day it expires, as local midnight (`readOptionalDay`); `null` when none was given. */
  readonly expiresOn: string | null;
  readonly decision: VerificationDecision;
  readonly decidedAt: string | null;
  /** The reviewer's words, on a rejected document. */
  readonly rejectReason: string | null;
  /** The reviewer's checklist, as the server stores it. */
  readonly checks: {
    readonly authentic: boolean;
    readonly current: boolean;
    readonly identityMatch: boolean;
  };
}

/* ── The per-user settings document ─────────────────────────────── */

/**
 * Whether the server keeps the Settings Center document — privacy consents
 * and integrations (`GET /me/settings`, RM M22). `unserved`: the route is
 * absent (an API built from `main` answers 404), so the two sections say
 * "not connected yet". `failed`: the route exists and did not answer; the two
 * sections offer Retry while every other section renders. The demo keeps
 * both in this browser and is always `served`.
 */
export type SettingsCenterState = 'served' | 'unserved' | 'failed';

export interface SettingsDocument {
  readonly account: AccountSettings;
  readonly security: SecuritySettings;
  readonly privacy: PrivacySettings;
  readonly workflow: WorkflowPreferences;
  readonly integrations: readonly IntegrationState[];
  readonly activity: readonly ActivityEntry[];
  /** Whether `privacy` and `integrations` are the server's; see {@link SettingsCenterState}. */
  readonly settingsCenter: SettingsCenterState;
}
