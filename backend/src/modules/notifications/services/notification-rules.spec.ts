import { describe, expect, it } from 'vitest';

import { NOTIFICATION_RULES } from './notification-rules';

/**
 * The notices that reach someone who switched their category off (#480).
 * Adding one is an owner decision, so the list is written out here.
 */
describe('safety-critical rules', () => {
  it('are exactly the ones the owner approved', () => {
    const listed = Object.entries(NOTIFICATION_RULES)
      .filter(([, rule]) => rule.safetyCritical === true)
      .map(([topic]) => topic);
    expect(listed).toEqual(['lab_result.critical', 'hospital.lab_review_summary', 'hospital.staffing_escalated']);
  });

  it('do not let a patient tell a critical result from an ordinary one (ADR-050)', () => {
    expect(NOTIFICATION_RULES['lab_order.critical_released']).toEqual(NOTIFICATION_RULES['lab_order.completed']);
  });
});
