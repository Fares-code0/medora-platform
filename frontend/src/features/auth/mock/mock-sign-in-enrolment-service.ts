import { AuthError, type SignInEnrolmentService } from '@/types/auth';

/**
 * The demo's sign-in never refuses an account for want of a second factor, so
 * nothing leads here; it answers as the server does an account it cannot enrol.
 */
export const mockSignInEnrolmentService: SignInEnrolmentService = {
  setup: () => Promise.reject(new AuthError('two_factor_required')),
  enable: () => Promise.reject(new AuthError('token_invalid')),
};
