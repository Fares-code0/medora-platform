/**
 * The version grammar the patient app reads off `X-Minimum-App-Version`
 * (#500), kept equal to `parseVersion` in
 * `patient-app/src/features/app-version/version.ts`;
 * `app-version.spec.ts` compares the two.
 *
 * Returns `major.minor.patch`, or `null` when the app could not read the
 * value. A pre-release or build suffix is accepted and dropped, because
 * the app ignores it when it compares, and because only digits and dots
 * may then reach a response header.
 */
export function normalizeAppVersion(raw: string): string | null {
  const match = /^\s*(\d+)\.(\d+)\.(\d+)(?:[-+].*)?\s*$/.exec(raw);
  if (match === null) return null;

  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every((part) => Number.isSafeInteger(part)) ? parts.join('.') : null;
}
