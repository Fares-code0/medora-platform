/**
 * One line of a prompt's DATA block, for both assistants (ADR-064 §11).
 *
 * The values come from the database, but some (a patient's name, a test
 * name, a visit type) are free text somebody typed, so they are neutralised:
 * `JSON.stringify` escapes quotes and newlines, and the angle brackets are
 * replaced so no value can close the block or open a fake one.
 *
 * This lowers the risk of an instruction hidden in stored text. It is not
 * the control: that is the model having no authority to act (ADR-064 §6).
 */
export function dataItem(value: Record<string, string | number | boolean | null>): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}
