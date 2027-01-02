const FIRST = Date.parse('0001-01-01T00:00:00Z');
const LAST = Date.parse('9999-12-31T23:59:59.999Z');

/**
 * Whether a parsed instant can be sent to the database as a parameter. `Date`
 * also accepts the years before 1 and after 9999, which answer 500 there.
 */
export function isDatabaseInstant(at: Date): boolean {
  return at.getTime() >= FIRST && at.getTime() <= LAST;
}
