/**
 * Whether a hospital may remove a patient from its list at all.
 *
 * Not today, by the owner's decision: a removal ends the care assignments and
 * closes the chart, and until a Clinical Lead has decided what must be settled
 * first, nobody can do that safely. The route stays and answers 409, so that a
 * client gets a reason and not a missing route. Turning it on is a change here,
 * with a review, and not a setting.
 *
 * A provider, so that the tests can still run the removal underneath.
 */
export const PATIENT_REMOVAL_POLICY = Symbol('PATIENT_REMOVAL_POLICY');

export interface PatientRemovalPolicy {
  readonly available: boolean;
}

export const REMOVAL_UNAVAILABLE: PatientRemovalPolicy = { available: false };
