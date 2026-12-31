import { httpSignInEnrolmentService } from '@/api/endpoints/two-factor';
import { selectService } from '@/api/seam';
import type { SignInEnrolmentService } from '@/types/auth';

import { mockSignInEnrolmentService } from './mock/mock-sign-in-enrolment-service';

/** The sign-in enrolment seam (#404), selected as `invitation-service.ts` is. */
export const signInEnrolmentService: SignInEnrolmentService = selectService({
  mock: mockSignInEnrolmentService,
  http: httpSignInEnrolmentService,
});
