/**
 * Break-Glass / Exceptional Access policy parameters, with their provenance
 * (ADR-059, owner decision 3: "approved in principle; exact operational
 * policy requires validation").
 *
 * Two kinds of entry:
 *
 * - **In force** — values the shipped implementation already enforces. Each
 *   names its source: an owner decision / accepted ADR, or an implementation
 *   default that the owner has NOT validated. Unvalidated values are kept
 *   as shipped (changing them would change shipped behaviour) but are never
 *   widened, and are listed as blocked in ADR-059.
 * - **Undecided** — operational policy the owner has not set. Each is `null`
 *   (unset), and unset means DENY / NOT ENABLED: no code path may treat
 *   `null` as permission. Nothing here activates a capability.
 */

/** Values the implementation enforces today, and where each comes from. */
export const BREAK_GLASS_IN_FORCE = {
  /**
   * An Emergency Override is active at once, without approval.
   * Source: OD-04 (FINAL, owner) and DR-06 path 2 — "without waiting for the
   * normal Hospital Admin approval workflow"; ADR-042 §5.
   */
  emergencyStartsWithoutApproval: true,
  /**
   * Exceptional Access always waits for the target hospital's own Hospital
   * Admin. Source: DR-06 / OD-02 (owner), ADR-047 §5, audit F-11.
   */
  exceptionalRequiresTargetAdminApproval: true,
  /**
   * Who may request an Emergency Override: a doctor in clinical standing
   * (verified, an active employment). Source: OD-04 "authorized doctor …
   * never bypassing employment" and ADR-047 §5 ("for doctors in standing
   * only"). Reception, administrators and every other role are never
   * eligible (owner-approved, Round 3, Emergency Override only). `nurse`
   * exists as a role but has no permission bundle and no standing model, so
   * it is NOT eligible; adding it is an open owner decision (ADR-059).
   */
  emergencyRequesterRoles: ['doctor'] as const,
  /**
   * Who may request Exceptional Access: UNCHANGED by Round 3 (ADR-047,
   * ADR-053) — a doctor in clinical standing, or an administrator with a
   * resolved scope (a Hospital Admin only for its own hospital; a Platform
   * Admin anywhere). Whether doctor-only applies to Exceptional Access too
   * is an open owner question (ADR-059).
   */
  exceptionalRequesterRoles: ['doctor', 'admin'] as const,
  /**
   * Duration bounds of Exceptional Access, in minutes (also a CHECK
   * constraint, 1..1440) — UNCHANGED by Round 3; the values are an
   * implementation default the owner has NOT validated.
   */
  minDurationMinutes: 1,
  maxDurationMinutes: 1440,
  defaultDurationMinutes: 60,
  /**
   * Emergency Override duration, OWNER-APPROVED (Round 3): at most 30 minutes
   * (API and the database guard trigger, which also stops an emergency row
   * reading after 30 minutes from its start); renewal is a new request, never
   * an extension. The default equals the cap so no unvalidated shorter value
   * is invented.
   */
  emergencyMaxDurationMinutes: 30,
  emergencyDefaultDurationMinutes: 30,
  /**
   * An Emergency Override's reason must carry at least this many
   * NON-WHITESPACE characters (API and the database guard trigger; whitespace
   * is any Unicode space plus the zero-width characters U+200B-U+200D, U+2060
   * and U+FEFF). Exceptional Access keeps its existing minimum (12 trimmed
   * characters, a CHECK). Not owner-validated, so adjustable. "Meaningful" beyond a length is not machine-checkable.
   */
  minReasonNonWhitespaceChars: 12,
  /**
   * Post-event review of an Emergency Override: due this many hours after it
   * starts (`review_due_at`), by a Hospital Admin of the hospital who is not
   * the requester and holds this existing permission (the only audit
   * permission in the model). Owner-approved: 24 h; the reviewer role and
   * permission are an open owner decision (ADR-059).
   */
  reviewDueHours: 24,
  reviewerPermission: 'logs.view',
  /**
   * Retrospective review of every Emergency Override by the target
   * hospital's admin (JUSTIFIED / UNJUSTIFIED). Source: ADR-047 §5 / BG3;
   * the review flow itself is delegated by OD-04 and NOT validated.
   */
  emergencyRetrospectiveReview: true,
  /**
   * Notification: every active Hospital Admin of the target hospital gets an
   * in-app security entry when an override starts. Source: DR-06 diagram
   * ("B notified"); recipients and channel NOT validated (OD-04 delegates
   * "the post-event review and notification flow").
   */
  emergencyNotifiesTargetHospitalAdmins: true,
} as const;

/**
 * Operational policy the owner has not decided. `null` = unset = deny / not
 * enabled. See ADR-059 "Blocked — owner input needed".
 */
export interface BreakGlassUndecidedPolicy {
  /** Whether an expired or revoked grant may be renewed or extended. Unset: never (the database refuses any extension). */
  readonly renewalAllowed: boolean | null;
  /** Whether an Emergency Override needs a second clinician's approval. Unset: no second-approval workflow exists. */
  readonly secondClinicianApprovalRequired: boolean | null;
  /** Escalation recipients beyond the target hospital's admins. Unset: none. */
  readonly escalationRecipients: readonly string[] | null;
  /** The clinically signed-off minimum-necessary emergency category set. Unset: no category is added beyond those requested. */
  readonly emergencyCategorySet: readonly string[] | null;
  /** A dedicated "authorized for Break-Glass" permission. Unset: none is granted or required beyond clinical standing. */
  readonly authorizedDoctorPermission: string | null;
  /** Whether the Emergency rules (30-minute cap, doctor-only, non-whitespace reason) also apply to Exceptional Access. Unset: no — Exceptional Access is unchanged. */
  readonly applyEmergencyRulesToExceptional: boolean | null;
  /** Roles beyond `doctor` (e.g. `nurse`) eligible to request. Unset: none. */
  readonly additionalRequesterRoles: readonly string[] | null;
  /** A dedicated security/privacy reviewer role or permission replacing `logs.view`. Unset: `logs.view` + Hospital Admin. */
  readonly reviewerRole: string | null;
  /** The oversight notification channel beyond the in-app security entry to hospital admins. Unset: none. */
  readonly oversightNotificationChannel: string | null;
  /** An owner-validated maximum emergency window in minutes. Unset: the shipped bound applies, never a longer one. */
  readonly maxEmergencyMinutes: number | null;
}

export const BREAK_GLASS_UNDECIDED: BreakGlassUndecidedPolicy = Object.freeze({
  renewalAllowed: null,
  secondClinicianApprovalRequired: null,
  escalationRecipients: null,
  emergencyCategorySet: null,
  authorizedDoctorPermission: null,
  applyEmergencyRulesToExceptional: null,
  additionalRequesterRoles: null,
  reviewerRole: null,
  oversightNotificationChannel: null,
  maxEmergencyMinutes: null,
});

/** Renewal / extension of a grant: permitted only by an explicit owner `true`. */
export function renewalPermitted(
  policy: BreakGlassUndecidedPolicy = BREAK_GLASS_UNDECIDED,
): boolean {
  return policy.renewalAllowed === true;
}
