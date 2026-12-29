/**
 * Following a signed file URL the API issued (API §4.7, §6.7).
 *
 * The link is followed by an anchor click in this origin, so its scheme
 * decides what that click does. A `javascript:` URL runs script here, and a
 * `data:` or `blob:` one renders content the server never stored: a
 * compromised or misconfigured API must not be able to turn "Open" into
 * either. An object store signs `https:` links; plain `http:` is accepted
 * only in a development build, for the compose stack's MinIO on `localhost`.
 */
export function isFollowableUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' || (import.meta.env.DEV && url.protocol === 'http:');
}

/**
 * Hands the browser a signed URL. Cross-origin storage decides the
 * disposition, so `download` is a request rather than a guarantee.
 */
export function followSignedUrl(url: string, filename: string, download: boolean): void {
  const anchor = window.document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener noreferrer';
  if (download) anchor.download = filename;
  else anchor.target = '_blank';
  anchor.click();
}
