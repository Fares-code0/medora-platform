import { selectService } from '@/api/seam';

import { httpAppointmentService } from './http/http-appointment-service';
import { httpAvailabilityService } from './http/http-availability-service';
import { httpPublishedSlotService } from './http/http-published-slot-service';
import { httpRescheduleRequestService } from './http/http-reschedule-request-service';
import { httpTimeOffService } from './http/http-time-off-service';
import { mockAppointmentService } from './mock/mock-appointment-service';
import { mockAvailabilityService } from './mock/mock-availability-service';
import { mockPublishedSlotService } from './mock/mock-published-slot-service';
import { mockRescheduleRequestService } from './mock/mock-reschedule-request-service';
import { mockTimeOffService } from './mock/mock-time-off-service';
import type { AppointmentService } from './model/appointment-service';
import type { AvailabilityService } from './model/availability';
import type { PublishedSlotService } from './model/published-slot-service';
import type { RescheduleRequestService } from './model/reschedule-request-service';
import type { TimeOffService } from './model/time-off-service';

/**
 * The appointments feature's selection point (FE-10.3) — the only module
 * the feature imports for its data (`docs/handoff/auth-seam.md` §1, rule 3),
 * and the only one that reads the mock flag, through `selectService`.
 */
export const appointmentService: AppointmentService = selectService({
  mock: mockAppointmentService,
  http: httpAppointmentService,
});

/** The weekly working hours (DEC-005). */
export const availabilityService: AvailabilityService = selectService({
  mock: mockAvailabilityService,
  http: httpAvailabilityService,
});

/** Blocking time off and resolving what it disturbs (FE-10.4). */
export const timeOffService: TimeOffService = selectService({
  mock: mockTimeOffService,
  http: httpTimeOffService,
});

/** Patients' reschedule requests on the doctor's own book (ADR-049). */
export const rescheduleRequestService: RescheduleRequestService = selectService({
  mock: mockRescheduleRequestService,
  http: httpRescheduleRequestService,
});

/** The doctor's published online slots (DR-10, OD-08). */
export const publishedSlotService: PublishedSlotService = selectService({
  mock: mockPublishedSlotService,
  http: httpPublishedSlotService,
});
