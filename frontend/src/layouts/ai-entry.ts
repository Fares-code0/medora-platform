import { useCan } from '@/app/providers';
import { isAiAssistantAvailable } from '@/configs/ai-availability';

import { type NavigationConfig } from './navigation';

/**
 * Whether the shell offers its Medora AI entry — the navbar launcher (md and
 * up) or the floating sphere over the mobile bottom bar (below md). One rule
 * for both, so the two doors cannot drift: a doctor affordance, gated on
 * `ai.use` (the permission the sidebar item filters on) and on the assistant
 * being available in this build.
 */
export function useShowAiEntry(role: NavigationConfig['role']): boolean {
  const can = useCan();
  return role === 'doctor' && can('ai.use') && isAiAssistantAvailable();
}
