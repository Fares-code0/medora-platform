import { useT } from '@/i18n';

import { isPlatformTime } from '../model/clinic-time';

/**
 * "(platform time)" beside an appointment's time when the server could only
 * give the platform's zone — the appointment has no hospital, or its stored
 * zone was unusable (`timezoneSource === 'platform_fallback'`, #101). Renders
 * nothing for a time read in its hospital's zone.
 */
export function PlatformTimeNote({
  appointment,
}: {
  readonly appointment: { readonly timezoneSource?: string | undefined };
}) {
  const t = useT();
  if (!isPlatformTime(appointment)) return null;
  return (
    <span className="ms-1 text-caption text-text-secondary">
      ({t('appointments.platformTime')})
    </span>
  );
}
