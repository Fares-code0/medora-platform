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
   * (verified, exactly one active employment). Source: OD-04 "authorized
   * doctor … never bypassing employment" and ADR-047 §5 ("for doctors in
   * standing only"). NOT validated: OD-04 delegates "which doctors are
   * authorized (a role/permission, on top of active employment)"; no such
   * permission exists, so every doctor in standing qualifies.
   */
  emergencyRequesterRoles: ['doctor'] as const,
  /**
   * Who may request Exceptional Access: a doctor in clinical standing, or an
   * administrator with a resolved scope (a Hospital Admin only for its own
   * hospital; a Platform Admin anywhere). NOT validated by the owner (DR-06
   * speaks of "a doctor at Hospital A"); kept as shipped, not widened.
   */
  exceptionalRequesterRoles: ['doctor', 'admin'] as const,
  /**
   * Duration bounds for both kinds, in minutes (also a CHECK constraint,
   * 1..1440). Bounded, as OD-04 requires; the VALUES are an implementation
   * default the owner has NOT validated (OD-04 delegates "the maximum
   * emergency window"; OD-01 forbids a fixed default for grants).
   */
  minDurationMinutes: 1,
  maxDurationMinutes: 1440,
  defaultDurationMinutes: 60,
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
  /** An owner-validated maximum emergency window in minutes. Unset: the shipped bound applies, never a longer one. */
  readonly maxEmergencyMinutes: number | null;
}

export const BREAK_GLASS_UNDECIDED: BreakGlassUndecidedPolicy = Object.freeze({
  renewalAllowed: null,
  secondClinicianApprovalRequired: null,
  escalationRecipients: null,
  emergencyCategorySet: null,
  authorizedDoctorPermission: null,
  maxEmergencyMinutes: null,
});

/** Renewal / extension of a grant: permitted only by an explicit owner `true`. */
export function renewalPermitted(
  policy: BreakGlassUndecidedPolicy = BREAK_GLASS_UNDECIDED,
): boolean {
  return policy.renewalAllowed === true;
}
