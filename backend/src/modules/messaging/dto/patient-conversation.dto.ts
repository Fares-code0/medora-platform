/**
 * What a patient sees of a care thread (#203; patient contract §7).
 *
 * No `users.id` appears here. The patient is `me`, and the other party is the
 * doctor's public profile, the same fields as the patient doctor directory.
 */

export interface CareTeamMemberView {
  readonly doctorId: string;
  readonly name: string;
  readonly title: string | null;
  readonly specialty: string;
  /** `primary` or `consulting`. */
  readonly role: string;
  readonly hospital: { readonly id: string; readonly name: string };
}

export type PatientMessageAuthor = 'me' | 'care_team' | 'system';

export interface PatientMessageView {
  readonly id: string;
  readonly conversationId: string;
  readonly author: PatientMessageAuthor;
  readonly body: string;
  readonly sentAt: string;
  /** `sent`, `delivered` or `read`, for the patient's own messages. */
  readonly status: string;
  readonly editedAt: string | null;
}

export interface PatientConversationView {
  readonly id: string;
  readonly topic: string | null;
  readonly hospital: { readonly id: string; readonly name: string } | null;
  readonly doctor: {
    readonly doctorId: string;
    readonly name: string;
    readonly title: string | null;
    readonly specialty: string;
  } | null;
  /** False when the thread is closed. Its history stays readable. */
  readonly canReply: boolean;
  readonly unreadCount: number;
  readonly lastActivityAt: string;
  readonly lastMessage: {
    readonly id: string;
    readonly author: PatientMessageAuthor;
    readonly body: string;
    readonly sentAt: string;
  } | null;
}

export interface PatientConversationPage {
  readonly items: readonly PatientConversationView[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
  /** Unread messages over all of the patient's threads, not only this page. */
  readonly unreadCount: number;
}
