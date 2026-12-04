import type { RouteObject } from 'react-router-dom';

import { isDemoAiMockAllowed } from '@/configs/demo-isolation';
import type { RouteHandle } from '@/layouts';
import { routes } from '@/routes';

/**
 * AI assistant feature routes — FRONTEND_ARCHITECTURE.md §3.4 / §5.3.
 * One lazy boundary at /doctor/ai; conversation and context state live in
 * query params (?c=…, ?context=…), so no child routes are needed.
 *
 * D-09: where the assistant is unavailable (a production build, or mocks off)
 * the route renders the unavailable state. The test is written inline on the
 * build constant so a production build folds it and the chat workspace's
 * import is dropped, not merely unused. The router wraps this in
 * `RequirePermission('ai.use')`.
 */
export const aiRoutes: readonly RouteObject[] = [
  {
    path: routes.doctor.assistant,
    handle: { titleKey: 'nav.assistant' } satisfies RouteHandle,
    lazy: async () =>
      import.meta.env.MEDORA_MOCKS_STRIPPED === true || !isDemoAiMockAllowed()
        ? import('./pages/AiUnavailablePage').then((m) => ({ Component: m.AiUnavailablePage }))
        : import('./pages/AiAssistantPage').then((m) => ({ Component: m.AiAssistantPage })),
  },
];
