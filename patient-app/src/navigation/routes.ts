import type { NavigatorScreenParams } from '@react-navigation/native';

import type { AiConversationMode } from '@/features/ai/model/types';

/**
 * The route table.
 *
 * ── The shape, and the one substantive change from the brief ─────────
 * Five tabs — Home, Discover, Appointments, Messages, Profile — and
 * **Health Records lives under Profile, not as a sixth tab** (audit §13).
 * Five is the platform maximum before labels truncate at 375pt, and
 * records are a reference surface consulted occasionally while Messages
 * is a conversational one with unread state that earns its place.
 *
 * ── Emergency is not a tab, deliberately ─────────────────────────────
 * A tab is one of five equals; emergency is not an equal. It appears
 * twice instead:
 *
 *  - as a route in `AuthStack`, so a patient who is signed out or whose
 *    token expired still reaches it;
 *  - as a root-level modal over any tab, reachable from the header of
 *    every authenticated screen, Home's included. (A separate card on
 *    Home was removed by the owner on 2026-12-11: it was a duplicate
 *    entry point.)
 *
 * ── Booking is a full-screen modal stack ─────────────────────────────
 * Not tab-nested: five steps with a stepper and a discard guard, and no
 * tab bar competing for the thumb.
 */

export type AuthStackParamList = {
  /**
   * Shown once, before Welcome, on a first launch (E-02). It is inside
   * this stack rather than above it so that `Emergency` stays reachable
   * from it by route — the carousel puts an Emergency button on every
   * slide for exactly that reason.
   */
  Onboarding: undefined;
  Welcome: undefined;
  Login: undefined;
  Otp: undefined;
  Register: undefined;
  /** `linkJustSent`: registering sent the first link a moment ago. */
  VerifyEmail: { email: string; linkJustSent?: boolean };
  ForgotPassword: undefined;
  ResetPassword: { token?: string };
  /** The terms and the privacy policy, before agreeing to them (E-05). */
  Consent: undefined;
  /** Reachable without signing in. This is the whole point. */
  Emergency: undefined;
};

/**
 * The `unconfirmed` session state (`SessionUnconfirmedScreen`): a stored
 * sign-in the server could not be reached to confirm. Its own stack, not
 * a branch of either other one — it is neither signed in nor signed out —
 * and `Emergency` is a route in it for the reason it is one in
 * `AuthStackParamList`.
 */
export type SessionCheckStackParamList = {
  SessionCheck: undefined;
  Emergency: undefined;
};

/**
 * The `ineligible` end of a session (C-11): a non-patient account signed
 * in. Neither signed in nor an ordinary sign-in form, so its own stack —
 * with `Emergency` as a route, for the reason it is one everywhere else.
 */
export type AccessDeniedStackParamList = {
  AccessDenied: undefined;
  Emergency: undefined;
};

export type HomeStackParamList = {
  HomeRoot: undefined;
  /**
   * Medora AI, in the Home stack rather than as a sixth tab.
   *
   * Five tabs is the platform maximum before labels truncate at 375pt
   * (see above), and a capability that is not connected to anything must
   * not displace one that is. It is reached from the banner near the top
   * of Home, which is where a patient looks for "what can this app do for
   * me", and from the floating assistant button on every main tab
   * (`AssistantFab.tsx`, 2026-12-11). Both open `AiChat` directly: there
   * is one assistant, so there is nothing to choose between.
   *
   * `features/ai/availability.ts` is the reason every one of these
   * screens renders an unavailable state: there is no model provider, no
   * BE-14 endpoint and no AD-4 decision. The routes exist because the
   * interface is designed and tested ahead of them, not because
   * something is behind them.
   */
  /**
   * Every conversation, general and personal, most recently used first.
   * Reached from the chat's History action; it re-aims that chat with
   * `popTo` rather than pushing another.
   */
  AiConversations: undefined;
  /**
   * Medora AI. With no params the most recently used conversation, of
   * either mode, is resumed — or an empty general chat when there is none;
   * either way a conversation is only CREATED on the first message, so an
   * abandoned screen leaves nothing behind. `fresh: true` opens an empty
   * general chat (`nonce`, a timestamp, makes each such request distinct
   * from the last, so asking for another one is always a change the screen
   * sees). `conversationId` opens that one, whatever its mode (History).
   * The mode is fixed for the life of a conversation; a personal one is
   * only ever started by the patient's opt-in inside the chat.
   */
  AiChat:
    | {
        conversationId?: string;
        /** What History already knows of `conversationId`'s kind, so the chat can say so at once. */
        mode?: AiConversationMode;
        fresh?: boolean;
        nonce?: number;
      }
    | undefined;
};

export type DiscoverStackParamList = {
  /**
   * `hospitalId` narrows the doctor list to one hospital — it arrives
   * from the hospital's own screen. `hospitalName` travels with it for
   * the filter chip, because the chip row (a first page of hospitals) may
   * not contain it.
   */
  DiscoverRoot: { hospitalId?: string; hospitalName?: string } | undefined;
  DoctorProfile: { doctorId: string };
  /** Hospitals a patient can book at (`GET /patient/hospitals`). */
  Hospitals: undefined;
  /** Hospitals side by side: next free slot, coverage, distance on request. */
  CompareHospitals: undefined;
  Hospital: { hospitalId: string; hospitalName?: string };
  /**
   * The single-clinic page. No navigator registers it: its hours, closures
   * and website are kept until the hospital page can show them (H-01, H-04).
   */
  Clinic: undefined;
  /**
   * The doctors in one department (H-05).
   *
   * The name and description travel with the id because there is no
   * `GET /patient/departments/{id}` to ask, and the screen that pushes
   * this route is a list that already had both. It is not in
   * `linking.ts` for the same reason: a deep link would arrive with an
   * id and nothing to put in the header.
   *
   * Two shapes, because there are two id spaces (#300):
   *
   *  - from the clinic page, a CATALOGUE department (`departmentId`,
   *    `GET /patient/departments`);
   *  - from a hospital's page, that hospital's OWN department
   *    (`hospitalDepartmentId` with the `hospitalId` the server sent).
   *
   * The `never` keys make each shape exclude the other's, so a hospital
   * department id cannot be pushed as `departmentId` — the server would
   * match it against the catalogue and list nobody. Both ids are used only
   * as discovery filters on the doctor search, never as a booking selector.
   */
  Department: CatalogueDepartmentParams | HospitalDepartmentParams;
};

export type CatalogueDepartmentParams = {
  departmentId: string;
  departmentName: string;
  description?: string | null;
  hospitalDepartmentId?: never;
  hospitalId?: never;
  hospitalName?: never;
};

export type HospitalDepartmentParams = {
  hospitalDepartmentId: string;
  hospitalId: string;
  departmentName: string;
  hospitalName?: string;
  departmentId?: never;
  description?: never;
};

export type AppointmentsStackParamList = {
  AppointmentsRoot: undefined;
  AppointmentDetail: { appointmentId: string };
  /**
   * Ask the hospital to move an appointment to another of the same
   * doctor's times. A REQUEST — the appointment stays where it is until
   * the hospital approves.
   */
  RescheduleRequest: { appointmentId: string };
};

export type MessagesStackParamList = {
  MessagesRoot: undefined;
  Thread: { conversationId: string };
};

export type ProfileStackParamList = {
  ProfileRoot: undefined;
  EditProfile: undefined;
  /**
   * The patient-facing information hub (ADR-050). NOT the medical record:
   * prescriptions, visit summaries, documents, allergies, conditions and
   * history have no route — the owner decided a patient never sees them
   * in the app (2026-11-26), and a route that renders nothing is still a
   * path a future screen could be hung on.
   */
  HealthRecords: undefined;
  /** Test status — never a result (ADR-031 is open). */
  Tests: undefined;
  /** The insurance on file; authorizations are "not available yet". */
  Insurance: undefined;
  Notifications: undefined;
  /** How Medora reaches you, not what it has said (O-06). */
  NotificationPrefs: undefined;
  Preferences: undefined;
  Security: undefined;
  /** Data export and account closure requests (P-09, P-10). */
  Privacy: undefined;
  /** The same documents again, for a patient who agreed in a hurry (E-05). */
  Consent: undefined;
  /** Help and feedback about the app — not a clinical channel (W-11). */
  Support: undefined;
  /**
   * Linking the account to a hospital record (ADR-048): the in-person
   * steps and a short-lived code to show staff. Not in `linking.ts`: a
   * code screen opened from outside the app has nothing to offer there.
   */
  LinkRecord: undefined;
};

export type AppTabsParamList = {
  HomeTab: NavigatorScreenParams<HomeStackParamList>;
  DiscoverTab: NavigatorScreenParams<DiscoverStackParamList>;
  AppointmentsTab: NavigatorScreenParams<AppointmentsStackParamList>;
  MessagesTab: NavigatorScreenParams<MessagesStackParamList>;
  ProfileTab: NavigatorScreenParams<ProfileStackParamList>;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<AppTabsParamList>;
  /** Modal, over any tab. */
  Emergency: undefined;
  /**
   * Modal stack, five steps.
   *
   * `startsAt` is a *request* to start on that time, not a selection
   * (G-09). The flow re-reads the day from the server and pre-selects
   * only if the slot is still offered — a preview is a moment old and
   * somebody else may have taken it. `hospitalId` is where that time was
   * offered: a doctor can have the same time free at two hospitals.
   */
  Booking: { doctorId?: string; startsAt?: string; hospitalId?: string };
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface RootParamList extends RootStackParamList {}
  }
}
