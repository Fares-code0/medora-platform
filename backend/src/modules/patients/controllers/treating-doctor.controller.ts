import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { zodBody } from '../../../common/validation/zod-validation.pipe';
import { Can, HospitalScope, PhiRead } from '../../../shared/authz';
import type { TreatingDoctorEndedView, TreatingDoctorView } from '../dto/treating-doctor.dto';
import {
  assignTreatingDoctorSchema,
  type AssignTreatingDoctorInput,
  endTreatingDoctorSchema,
  type EndTreatingDoctorInput,
} from '../dto/treating-doctor.schema';
import { TreatingDoctorService } from '../services/treating-doctor.service';

/** A malformed id is an unknown assignment, answered as such. */
const uuidParam = new ParseUUIDPipe({ errorHttpStatusCode: HttpStatus.NOT_FOUND });

/**
 * Who treats a patient at the caller's hospital, and giving the patient
 * another doctor or ending that (ADR-065, D-065-05).
 *
 * `patients.manageAccounts` is the administrators' governance capability over
 * patients, which no clinical role can hold. The service admits the Hospital
 * Admin of the hospital and answers everybody else 404, a Platform Admin
 * included.
 */
@Can('patients.manageAccounts')
@HospitalScope()
@Controller('patients/:patientId/treating-doctors')
export class TreatingDoctorController {
  constructor(private readonly doctors: TreatingDoctorService) {}

  @Get()
  @PhiRead('patient_treating_doctors')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('patientId') patientId: string,
  ): Promise<readonly TreatingDoctorView[]> {
    return this.doctors.list(user, patientId);
  }

  @Post()
  assign(
    @CurrentUser() user: AuthenticatedUser,
    @Param('patientId') patientId: string,
    @Body(zodBody(assignTreatingDoctorSchema)) body: AssignTreatingDoctorInput,
  ): Promise<TreatingDoctorView> {
    return this.doctors.assign(user, patientId, body);
  }

  @Post(':assignmentId/end')
  @HttpCode(HttpStatus.OK)
  end(
    @CurrentUser() user: AuthenticatedUser,
    @Param('patientId') patientId: string,
    @Param('assignmentId', uuidParam) assignmentId: string,
    @Body(zodBody(endTreatingDoctorSchema)) body: EndTreatingDoctorInput,
  ): Promise<TreatingDoctorEndedView> {
    return this.doctors.end(user, patientId, assignmentId, body);
  }
}
