/**
 * Whether a text can be the reference of a signed decision, such as a document
 * number (ADR-065). It refuses what people write when there is none: nothing,
 * a word for "not yet", an example, a single letter repeated.
 *
 * It cannot tell whether the document exists or who signed it. That is checked
 * by the person who sets it, and by whoever reviews the release.
 */

const MIN_LENGTH = 6;
const MIN_DISTINCT = 4;

/** Refused as a word of their own: they are also parts of ordinary words. */
const NO_REFERENCE_WORDS: ReadonlySet<string> = new Set([
  'none', 'null', 'nil', 'not', 'nothing', 'undefined', 'empty', 'blank', 'true', 'false', 'yes', 'ok',
  'tbd', 'tba', 'tbc', 'todo', 'fixme', 'wip', 'later', 'soon', 'temp', 'tmp', 'test', 'tests', 'testing', 'demo', 'fake', 'mock',
  'draft', 'foo', 'bar', 'xxx', 'abc', 'asdf', 'qwerty', 'awaiting', 'waiting', 'wait', 'required', 'optional', 'missing',
  'لا', 'قيد', 'معلق', 'انتظار', 'تجريبي', 'مسودة',
]);

/** Refused anywhere, also joined to something else. */
const NO_REFERENCE_PARTS: readonly string[] = [
  'pending', 'placeholder', 'changeme', 'replaceme', 'example', 'sample', 'dummy', 'unknown', 'unsigned', 'unapproved',
  'notapproved', 'notsigned', 'notyet', 'nodecision', 'noapproval', 'noreference', 'temporary', 'synthetic', 'testreference', 'yourreference',
];

export function isDecisionReference(value: string): boolean {
  const text = value.normalize('NFKC').toLowerCase().trim();
  if (text.length < MIN_LENGTH || /\p{C}/u.test(text)) return false;
  // A document number has a number in it, and something that says of what.
  if (!/\p{L}/u.test(text) || !/\p{N}/u.test(text)) return false;
  const joined = text.replace(/[^\p{L}\p{N}]/gu, '');
  if (/(?<!\p{L})n[^\p{L}\p{N}]?a(?!\p{L})/u.test(text)) return false;
  if (new Set(joined).size < MIN_DISTINCT) return false;
  if (NO_REFERENCE_PARTS.some((part) => joined.includes(part))) return false;
  return !(text.match(/\p{L}+/gu) ?? []).some((word) => NO_REFERENCE_WORDS.has(word));
}
