/**
 * Session policy — FRONTEND_ARCHITECTURE.md §6.4 / UX 1.5.
 * 60 minutes for every role (owner decision 2026-12-24). The server enforces
 * the same limit (`SESSION_IDLE_LIMIT_MINUTES` in the backend's session
 * service); this one is how the screen locks without waiting to be refused.
 */
export const sessionPolicy = {
  /** Idle time before the session locks (blur overlay + re-auth). */
  idleLockMs: 60 * 60 * 1000,
  /** Warning shown this long before the lock engages. */
  idleWarningMs: 60 * 1000,
  /** How often the server is told that the user is active, at most. */
  activityReportMs: 60 * 1000,
} as const;
