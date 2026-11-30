import { Spinner } from '@/components/feedback';

import '../layout/AuthBackdrop.css';

/**
 * Suspense fallback for lazy auth chunks — full-viewport centered spinner,
 * on the same gradient ground the auth screens paint, so a loading chunk does
 * not flash a flat page before the sign-in screen appears.
 */
export function AuthFallback() {
  return (
    <div className="auth-ground flex min-h-dvh items-center justify-center">
      <Spinner />
    </div>
  );
}
