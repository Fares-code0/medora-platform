import { createContext } from 'react';

import type { AuthStatus, RegisterInput, RegisterResult, SessionUser } from '@/types/auth';

export interface AuthContextValue {
  readonly status: AuthStatus;
  readonly user: SessionUser | null;
  /**
   * The last session ended without the user asking: a refresh the server
   * refused (expired, revoked from another device, a suspended account).
   * The sign-in page says so instead of appearing out of nowhere. Cleared by
   * the next sign-in and by an explicit logout.
   */
  readonly sessionEnded: boolean;
  /**
   * The account whose session last ended in this tab, by any path — kept
   * across the session end so a `returnTo` captured for that account is not
   * honoured for a different one (A-W1, `resolveDestination`). Null until a
   * session ends here: a fresh load knows no previous account.
   */
  readonly previousUserId: string | null;
  /**
   * The last session in this tab ended because its user signed out, so the
   * sign-in page is reached with no `returnTo` (A-W1, `RequireAuth`).
   */
  readonly signedOut: boolean;
  /**
   * The last sign-out ended here, but the server could not be told, so the
   * session may still be open there. The sign-in page says so. It is retried
   * while the page is open, and cleared once it succeeds or by the next sign-in.
   */
  readonly signOutUnconfirmed: boolean;
  /**
   * Nobody has used the browser for almost the idle limit: the session locks
   * within `sessionPolicy.idleWarningMs` unless somebody does (#405).
   */
  readonly lockingSoon: boolean;
  /** Counts as a key press or a click does: the idle limit starts again. */
  readonly keepWorking: () => void;
  readonly login: (
    email: string,
    password: string,
    opts?: { rememberMe?: boolean },
  ) => Promise<SessionUser | null>;
  readonly logout: () => Promise<void>;
  readonly lock: () => void;
  readonly unlock: (password: string) => Promise<void>;
  readonly register: (input: RegisterInput) => Promise<RegisterResult>;
  readonly forgotPassword: (email: string) => Promise<void>;
  readonly resetPassword: (token: string, password: string) => Promise<void>;
  readonly verifyEmail: (token: string) => Promise<void>;
  readonly verifyOtp: (code: string) => Promise<void>;
  /** Completes the pending two-factor sign-in with a recovery code (R1). */
  readonly redeemRecoveryCode: (recoveryCode: string) => Promise<void>;
  readonly resendOtp: () => Promise<void>;
  readonly resendVerification: () => Promise<void>;
}

/** For `ToastProvider`, which also renders with no session around it. */
export const AuthContext = createContext<AuthContextValue | null>(null);
