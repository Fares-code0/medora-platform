import { selectService } from '@/api/seam';

import type { AccountLinkService } from './account-link';
import { httpAccountLinkService } from './http/http-account-link-service';
import { mockAccountLinkService } from './mock/mock-account-link-service';

/** Account linking's selection point (ADR-048) — the only module the panel imports for data. */
export const accountLinkService: AccountLinkService = selectService({
  mock: mockAccountLinkService,
  http: httpAccountLinkService,
});
