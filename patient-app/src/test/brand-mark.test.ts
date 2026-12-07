import fs from 'node:fs';
import path from 'node:path';

/**
 * The patient app's brand glyph (`assets/brand/medora-mark*.png`, drawn by
 * `<Icon name="medora">`) is a raster of the web app's official artwork,
 * `MEDORA_GLYPHS.ligature` in frontend/src/shared/components/branding/
 * medoraLogoPaths.ts. These are the facts that keep it that artwork rather
 * than a lookalike: every density has the mark's own proportions, and is
 * white-on-transparent so the tint (any theme colour) is the only colour.
 *
 * Reads the web tree's source rather than importing it, like parity.test.ts
 * reads the backend's; when that tree is absent the proportion check skips,
 * loudly.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const BRAND = path.join(ROOT, 'assets', 'brand');
const LOGO_PATHS = path.resolve(
  ROOT,
  '..',
  'frontend',
  'src',
  'shared',
  'components',
  'branding',
  'medoraLogoPaths.ts',
);
const webPresent = fs.existsSync(LOGO_PATHS);

/** Width, height and colour type from a PNG's IHDR chunk. */
function pngHeader(file: string): { width: number; height: number; colorType: number } {
  const bytes = fs.readFileSync(file);
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25]! };
}

const DENSITIES = [
  ['medora-mark.png', 64],
  ['medora-mark@2x.png', 128],
  ['medora-mark@3x.png', 192],
] as const;

describe('the Medora brand glyph asset', () => {
  it.each(DENSITIES)('%s is %ipx wide, white on transparent (RGBA)', (file, width) => {
    const header = pngHeader(path.join(BRAND, file));
    expect(header.width).toBe(width);
    // Colour type 6 = RGBA: the alpha carries the shape, the tint the colour.
    expect(header.colorType).toBe(6);
  });

  (webPresent ? it : it.skip)('keeps the official mark’s proportions at every density', () => {
    const source = fs.readFileSync(LOGO_PATHS, 'utf8');
    const viewBox = /MEDORA_MARK_VIEWBOX = '([^']+)'/.exec(source)?.[1];
    expect(viewBox).toBeDefined();
    const [, , w, h] = viewBox!.split(' ').map(Number) as [number, number, number, number];

    for (const [file] of DENSITIES) {
      const header = pngHeader(path.join(BRAND, file));
      expect(header.height).toBe(Math.round((header.width * h) / w));
    }
  });
});
