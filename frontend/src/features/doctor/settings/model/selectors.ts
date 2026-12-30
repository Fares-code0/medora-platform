import type { DoctorProfile } from '@/app/providers';
import { formatDateWith, type MessageKey } from '@/i18n';

import type { SecuritySettings, SettingsDocument } from './types';

/**
 * Derived views over the settings document — profile completion scoring and
 * the security posture summary. Pure functions so sections and widgets
 * share one source of truth for every computed number on the page.
 */

/* ── Profile completion ─────────────────────────────────────────── */

export interface CompletionField {
  /** Which profile field the check covers. */
  readonly labelKey: MessageKey;
  readonly complete: boolean;
  /** Shown as the recommendation when the field is missing. */
  readonly recommendationKey: MessageKey;
}

export interface ProfileCompletion {
  readonly percent: number;
  readonly fields: readonly CompletionField[];
  readonly missing: readonly CompletionField[];
}

const hasText = (value: string): boolean => value.trim().length > 0;

export function selectProfileCompletion(profile: DoctorProfile): ProfileCompletion {
  const fields: readonly CompletionField[] = [
    {
      labelKey: 'photo.title',
      complete: profile.photo !== null,
      recommendationKey: 'settings.completion.photo',
    },
    {
      labelKey: 'admin.staff.field.name',
      complete: hasText(profile.fullName),
      recommendationKey: 'settings.completion.fullName',
    },
    {
      labelKey: 'settings.profile.field.title',
      complete: hasText(profile.title),
      recommendationKey: 'settings.completion.medicalTitle',
    },
    {
      labelKey: 'signup.specialty',
      complete: hasText(profile.specialty),
      recommendationKey: 'settings.completion.specialty',
    },
    {
      labelKey: 'settings.profile.field.license',
      complete: hasText(profile.licenseNumber),
      recommendationKey: 'settings.completion.license',
    },
    {
      labelKey: 'appointments.column.department',
      complete: hasText(profile.department),
      recommendationKey: 'settings.completion.department',
    },
    {
      labelKey: 'settings.profile.field.experience',
      complete: profile.yearsOfExperience > 0,
      recommendationKey: 'settings.completion.experience',
    },
    {
      labelKey: 'settings.profile.field.languages',
      complete: profile.languages.length > 0,
      recommendationKey: 'settings.completion.languages',
    },
    {
      labelKey: 'settings.profile.field.biography',
      complete: hasText(profile.biography),
      recommendationKey: 'settings.completion.biography',
    },
    {
      labelKey: 'settings.profile.field.education',
      complete: profile.education.length > 0,
      recommendationKey: 'settings.completion.education',
    },
    {
      labelKey: 'settings.profile.field.certifications',
      complete: profile.certifications.length > 0,
      recommendationKey: 'settings.completion.certifications',
    },
    {
      labelKey: 'settings.profile.field.skills',
      complete: profile.skills.length > 0,
      recommendationKey: 'settings.completion.skills',
    },
    {
      labelKey: 'settings.profile.field.contactPhone',
      complete: hasText(profile.contactPhone),
      recommendationKey: 'settings.completion.contactPhone',
    },
  ];

  const done = fields.filter((field) => field.complete).length;
  return {
    percent: Math.round((done / fields.length) * 100),
    fields,
    missing: fields.filter((field) => !field.complete),
  };
}

/* ── Security posture ───────────────────────────────────────────── */

export interface SecurityPosture {
  readonly level: 'strong' | 'good' | 'at-risk';
  readonly headlineKey: MessageKey;
  readonly items: readonly { readonly labelKey: MessageKey; readonly ok: boolean }[];
}

export function selectSecurityPosture(
  security: SecuritySettings,
  passwordUpdatedAt: string,
): SecurityPosture {
  const passwordAgeDays = Math.floor(
    (Date.now() - new Date(passwordUpdatedAt).getTime()) / 86_400_000,
  );
  const otherSessions = security.activeSessions.filter((session) => !session.current).length;

  const items: SecurityPosture['items'] = [
    { labelKey: 'settings.posture.twoFactor', ok: security.twoFactorEnabled },
    { labelKey: 'settings.posture.passwordAge', ok: passwordAgeDays <= 180 },
    { labelKey: 'settings.posture.sessions', ok: otherSessions <= 2 },
  ];

  const okCount = items.filter((item) => item.ok).length;
  const level: SecurityPosture['level'] =
    okCount === items.length ? 'strong' : okCount >= 2 ? 'good' : 'at-risk';

  const headlineKey: MessageKey =
    level === 'strong'
      ? 'settings.posture.strong'
      : level === 'good'
        ? 'settings.posture.good'
        : 'settings.posture.atRisk';

  return { level, headlineKey, items };
}

/* ── Small formatting helpers shared by the sections ────────────── */

export function formatDateTime(iso: string): string {
  return formatDateWith(new Date(iso), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDate(iso: string): string {
  return formatDateWith(new Date(iso), {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export function selectConnectedCount(document: SettingsDocument): number {
  return document.integrations.filter((integration) => integration.connected).length;
}
