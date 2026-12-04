import { isDemoAiMockAllowed } from '@/configs/demo-isolation';

/**
 * Is the Medora AI assistant available in this build? (owner decisions D-09, M1)
 *
 * The only adapter that exists for the clinician assistant is the in-browser
 * mock, which writes fabricated clinical prose. The backend's `/ai/*` routes
 * have no live adapter yet (held on D8 / WEB-9), so the assistant is available
 * ONLY in the designated demo — see `isDemoAiMockAllowed` for the exact
 * definition (non-production, `VITE_APP_ENV` explicitly development/staging,
 * `VITE_ENABLE_MOCKS` explicitly `true`). A production build and any build with
 * a missing, false or odd setting answer `false`: every entry point
 * (navigation, shortcuts, "Ask AI" buttons, the widget) reads this one
 * function, so none can disagree.
 *
 * Read at call time so a test can fold the production constant.
 */
export function isAiAssistantAvailable(): boolean {
  return isDemoAiMockAllowed();
}
