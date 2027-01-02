/** Arabic digits (٠-٩, ۰-۹) as 0-9, the digits records are kept in: for search text. */
export function asciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xf));
}
