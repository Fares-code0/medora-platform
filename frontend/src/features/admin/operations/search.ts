import { asciiDigits } from '@/utils/digits';

/**
 * Whether any of a row's shown values contains the typed text. The boards are
 * fetched whole, so this narrows what is on screen and asks the server nothing.
 */
export function matchesSearch(search: string, values: readonly (string | null)[]): boolean {
  const wanted = asciiDigits(search.trim()).toLocaleLowerCase();
  return (
    wanted === '' ||
    values.some((value) => value !== null && asciiDigits(value).toLocaleLowerCase().includes(wanted))
  );
}
