import { MessageSquareX } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { EmptyState } from '@/components/feedback';
import { PageContainer } from '@/components/layout';
import { Button } from '@/components/ui';
import { useT } from '@/i18n';
import { routes } from '@/routes';

/**
 * What /doctor/ai shows where the assistant is not available (D-09): a
 * production build, or any build with mocks off. Localized, and it offers
 * nothing to type into — no canned text, no patient context.
 */
export function AiUnavailablePage() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <PageContainer width="2xl">
      <EmptyState
        icon={MessageSquareX}
        tone="ai"
        title={t('ai.unavailable.title')}
        description={t('ai.unavailable.body')}
        action={
          <Button variant="secondary" onClick={() => navigate(routes.doctor.overview)}>
            {t('ai.unavailable.back')}
          </Button>
        }
      />
    </PageContainer>
  );
}
