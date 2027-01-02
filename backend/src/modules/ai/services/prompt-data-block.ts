/**
 * Angle brackets, what JSON leaves raw of the control characters (Cc) and line
 * separators (Zl, Zp), format characters (Cf), and the characters that Unicode
 * lists as ignorable when shown (variation selectors, fillers).
 */
const UNSAFE = /[<>\p{Cc}\p{Zl}\p{Zp}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** `\uXXXX` for each UTF-16 unit, which is how JSON spells a character beyond the BMP. */
function escapeUnits(character: string): string {
  return Array.from({ length: character.length }, (_unit, index) =>
    `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`,
  ).join('');
}

/**
 * One line of a prompt's DATA block, for both assistants (ADR-064 §11).
 *
 * The values come from the database, but some (a patient's name, a test
 * name, a visit type) are free text somebody typed, so they are neutralised:
 * `JSON.stringify` escapes quotes and newlines, and the angle brackets are
 * replaced so no value can close the block or open a fake one. The line
 * separators and control characters JSON leaves raw, format characters and
 * ignorable characters are escaped the same way: they could look like a new
 * line to a model or hide text from a reader. Blank characters that take up
 * width stay. The value itself is unchanged for whoever parses it.
 *
 * This lowers the risk of an instruction hidden in stored text. It is not
 * the control: that is the model having no authority to act (ADR-064 §6).
 */
export function dataItem(value: Record<string, string | number | boolean | null>): string {
  return JSON.stringify(value).replace(UNSAFE, escapeUnits);
}
