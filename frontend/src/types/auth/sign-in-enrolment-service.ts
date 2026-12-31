/**
 * Setting up two-factor when sign-in is refused for want of it (#404,
 * `backend/docs/STAFF_TWO_FACTOR.md`). A port of its own, like the
 * administrator invitation's: neither call returns or needs a session.
 *
 * Only a staff account whose time to enrol has run out can use it. An
 * administrator is refused (`two_factor_required`) and uses the invitation.
 */

export interface SignInEnrolment {
  /** base32, for a user who types the key into the app. */
  readonly secret: string;
  /** `otpauth://totp/…`: opens an authenticator app on the same device. */
  readonly otpauthUrl: string;
  /** Shown once; the server never reads them back out. */
  readonly recoveryCodes: readonly string[];
  /** Names this enrolment in the second step. Valid for 10 minutes. */
  readonly enrolmentToken: string;
}

export interface SignInEnrolmentService {
  /**
   * `POST /auth/2fa/setup`. The password check is sign-in's own, with the same
   * refusals. A `conflict` means that the account can simply sign in, and
   * `not_found` that this server does not offer enrolment here.
   */
  setup(email: string, password: string): Promise<SignInEnrolment>;

  /**
   * `POST /auth/2fa/enable`. Rejects with `otp_invalid` for a wrong code and
   * `token_invalid` when the enrolment has expired or was started again.
   */
  enable(enrolmentToken: string, code: string): Promise<void>;
}
