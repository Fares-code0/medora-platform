import { selectService } from '@/api/seam';

import { onlyInDemo, unavailableAiService } from './http/unavailable-ai-service';
import { mockAiService } from './mock/mock-ai-service';
import type { AiService } from './model/ai-service';

/**
 * The assistant seam's selection point — the only module the feature
 * imports (`docs/handoff/auth-seam.md` §1, rule 3), and the only one that
 * reads the mock flag (rule 5), through `selectService`.
 *
 * D-09: the only real adapter that could exist (`/ai/*` on the backend) is
 * held on D8 / WEB-9, so the `http` side is the explicit "unavailable"
 * service, whose every call fails with `AI_UNAVAILABLE`. A production build
 * rewrites this call to that service (`scripts/mock-boundary.ts`), so the
 * mock and its canned clinical prose are not shipped; the mock is reachable
 * only in dev, tests and the seeded demo build.
 */
export const aiService: AiService = selectService({
  mock: onlyInDemo(mockAiService),
  http: unavailableAiService,
});
