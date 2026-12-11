import { Building2 } from 'lucide-react';

import { EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { useT } from '@/i18n';

/**
 * "My clinic" in a live build (#34, WEB-5).
 *
 * The board (`MyClinicPage`) reads the seeded clinic-operations store and is
 * scoped by the mock session's `clinicId`. A live session carries neither:
 * the API gives a doctor no read of the hospital's queue or waiting room
 * (`GET /administration/queue` and `…/waiting-room` admit only `admin` and
 * `reception`). So a live build says that, rather than "your session names no
 * clinic", which blamed the account for a missing API. Nothing is fetched.
 */
export function MyClinicUnavailablePage() {
  const t = useT();
  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader title={t('nav.myClinic')} />
        <EmptyState
          icon={Building2}
          title={t('doctor.myClinic.unavailableTitle')}
          description={t('doctor.myClinic.unavailableBody')}
        />
      </PageSections>
    </PageContainer>
  );
}
