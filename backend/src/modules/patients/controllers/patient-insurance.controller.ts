import { Body, Controller, Header, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { zodBody } from '../../../common/validation/zod-validation.pipe';
import { Can } from '../../../shared/authz';
import type { InsuranceNumberView } from '../dto/patient-account-link.dto';
import { revealIdentitySchema, type RevealIdentityInput } from '../dto/patient.schema';
import { InsuranceRevealService } from '../services/insurance-reveal.service';

/**
 * The staff reveal of a full insurance number (#410, OD-001). A request of its
 * own with a stated purpose, like `POST /patients/:id/reveal`. The permission
 * is in no seeded role, so the route is closed until an administrator grants it.
 */
@Can('patients.insurance.view_full')
@Controller('patients/:patientId/insurance')
export class PatientInsuranceController {
  constructor(private readonly reveals: InsuranceRevealService) {}

  @Post('reveal')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  reveal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('patientId') patientId: string,
    @Body(zodBody(revealIdentitySchema)) body: RevealIdentityInput,
  ): Promise<InsuranceNumberView> {
    return this.reveals.forStaff(user, patientId, body);
  }
}
