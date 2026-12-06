import { useNavigate } from 'react-router-dom';

import { useT } from '@/i18n';
import { routes } from '@/routes';
import { MedoraAiLauncherMark } from '@/shared/components/branding';
import { cn } from '@/utils/cn';

import './AiSphere.css';

/**
 * AiSphereButton — the Medora AI floating action button of the mobile shell.
 *
 * A blue glass sphere carrying the Medora mark (with its masked light
 * sweep), floating over the top edge of the bottom bar's glass frame at the
 * inline-end corner. It is the below-md counterpart of the navbar launcher:
 * same accessible name, same destination; the caller applies the shared
 * `useShowAiEntry` gate.
 *
 * 48px across, so it clears the 44px minimum touch target without a gutter.
 * Its own bob is a transform on the sphere; the mark inside does not bob
 * twice.
 */
export function AiSphereButton({ className }: { className?: string }) {
  const navigate = useNavigate();
  const t = useT();
  return (
    <button
      type="button"
      data-testid="medora-ai-sphere"
      aria-label={t('shell.openAssistant')}
      onClick={() => navigate(routes.doctor.assistant)}
      className={cn('medora-ai-sphere', className)}
    >
      <MedoraAiLauncherMark />
    </button>
  );
}
