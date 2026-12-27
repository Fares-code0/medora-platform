/**
 * Generates the app icons from the Medora brand mark — checklist W-01.
 *
 * ── Why the icons are generated rather than committed by hand ────────
 *
 * The mark already exists, once, as vector geometry: `frontend/public/
 * favicon.svg` is the same logo `frontend/src/shared/components/branding/`
 * renders in the doctor and admin app. Hand-exporting a PNG from it would
 * make a second, unversioned copy of the brand that drifts the first time
 * someone adjusts the original — and "consistent with Medora branding on
 * both platforms" is exactly the thing that drift breaks.
 *
 * So this reads the vector and rasterises it. Re-run it after any change
 * to the mark and the five PNGs are regenerated from the one source:
 *
 *     node scripts/generate-app-icons.mjs
 *
 * `app-identity.test.ts` asserts the outputs exist, are square, are the
 * size the stores require, and are the ones `app.json` points at.
 *
 * ── Why it can rasterise an SVG without a rasteriser ─────────────────
 *
 * Because this particular path is not a general SVG path. It is a single
 * closed polygon: one `M`, 183 implicit `L`s and a `Z`, with no curves
 * and no subpaths. A scanline even-odd fill (which is what the source
 * declares, `fill-rule="evenodd"`) is therefore exact rather than an
 * approximation, and 4× supersampling is enough for clean edges at 1024.
 *
 * That is why there is no image dependency here. `pngjs` is already in
 * the tree as a transitive dependency and is only used to write the file.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PNG } from 'pngjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE_SVG = path.resolve(ROOT, '..', 'frontend', 'public', 'favicon.svg');
const OUT_DIR = path.join(ROOT, 'assets');

/** `tokens.css` `--color-primary`, and `app.json`'s fallback background. */
const BRAND = { r: 0x12, g: 0x68, b: 0xad };
const WHITE = { r: 0xff, g: 0xff, b: 0xff };

/**
 * `BRAND_GLOW.halo` in `src/theme/ai-launcher-tokens.ts`, the Medora AI
 * button's own light. A script cannot import the TypeScript; `brand-light.
 * test.tsx` fails if the images and the tokens disagree.
 */
const GLOW = { r: 90, g: 166, b: 234 };
const GLOW_STOPS = [
  [0, 0.45],
  [0.28, 0.32],
  [0.7, 0],
];

/** Edge quality. 4× in each axis is 16 samples per output pixel. */
const SUPERSAMPLE = 4;

function readPolygon(file) {
  const svg = fs.readFileSync(file, 'utf8');
  const match = /\sd="([^"]+)"/.exec(svg);
  if (match === null) throw new Error(`no path data in ${file}`);

  const numbers = match[1]
    .replace(/[MZmz]/g, ' ')
    .trim()
    .split(/\s+/)
    .map(Number);

  if (numbers.length % 2 !== 0 || numbers.some(Number.isNaN)) {
    throw new Error('the mark is no longer a plain polygon — this script cannot rasterise it');
  }

  const points = [];
  for (let i = 0; i < numbers.length; i += 2) points.push([numbers[i], numbers[i + 1]]);
  return points;
}

/**
 * An alpha mask of the polygon, scaled to occupy `coverage` of `size` and
 * centred. Even-odd fill, supersampled.
 */
function rasterise(points, size, coverage) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  // Fit the mark's own bounding box, not the viewBox: the viewBox has
  // padding the icon grid should not inherit.
  const scale = (size * coverage) / Math.max(maxX - minX, maxY - minY);
  const offsetX = (size - (maxX - minX) * scale) / 2 - minX * scale;
  const offsetY = (size - (maxY - minY) * scale) / 2 - minY * scale;

  const placed = points.map(([x, y]) => [x * scale + offsetX, y * scale + offsetY]);

  const samples = size * SUPERSAMPLE;
  const coverageCount = new Uint8Array(size * size);

  for (let sy = 0; sy < samples; sy += 1) {
    const y = (sy + 0.5) / SUPERSAMPLE;

    // Every edge this scanline crosses, as an x. Sorted, they pair up
    // into inside-spans — that is the even-odd rule.
    const crossings = [];
    for (let i = 0; i < placed.length; i += 1) {
      const [x1, y1] = placed[i];
      const [x2, y2] = placed[(i + 1) % placed.length];
      if (y1 === y2) continue;
      if (y < Math.min(y1, y2) || y >= Math.max(y1, y2)) continue;
      crossings.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
    if (crossings.length < 2) continue;
    crossings.sort((a, b) => a - b);

    const row = Math.floor(sy / SUPERSAMPLE) * size;
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      const from = crossings[pair];
      const to = crossings[pair + 1];
      const firstSample = Math.max(0, Math.ceil(from * SUPERSAMPLE - 0.5));
      const lastSample = Math.min(samples - 1, Math.floor(to * SUPERSAMPLE - 0.5));
      for (let sx = firstSample; sx <= lastSample; sx += 1) {
        coverageCount[row + Math.floor(sx / SUPERSAMPLE)] += 1;
      }
    }
  }

  const perPixel = SUPERSAMPLE * SUPERSAMPLE;
  const alpha = new Uint8Array(size * size);
  for (let i = 0; i < alpha.length; i += 1) {
    alpha[i] = Math.round((Math.min(coverageCount[i], perPixel) / perPixel) * 255);
  }
  return alpha;
}

/** The bare mark on transparency. */
function write(file, size, coverage, points, mark) {
  const alpha = rasterise(points, size, coverage);
  const png = new PNG({ width: size, height: size });

  for (let i = 0; i < size * size; i += 1) {
    png.data[i * 4] = mark.r;
    png.data[i * 4 + 1] = mark.g;
    png.data[i * 4 + 2] = mark.b;
    png.data[i * 4 + 3] = alpha[i];
  }

  fs.writeFileSync(file, PNG.sync.write(png));
  const kb = (fs.statSync(file).size / 1024).toFixed(1);
  console.log(`  ${path.relative(ROOT, file)}  ${size}×${size}  ${kb} kB`);
}

/**
 * `AI_LAUNCHER_DISC.background`: `radial-gradient(130% 130% at 30% 18%, …)`,
 * each stop at the token's own alpha over `BRAND`, its opaque fallback.
 */
const SURFACE_STOPS = [
  [0, { r: 22, g: 119, b: 200 }, 0.95],
  [0.4, { r: 18, g: 104, b: 173 }, 0.95],
  [1, { r: 14, g: 39, b: 64 }, 0.97],
].map(([at, c, a]) => [
  at,
  ['r', 'g', 'b'].map((channel) => c[channel] * a + BRAND[channel] * (1 - a)),
]);

/** `u` and `v` run 0 to 1 across the visible icon. */
function surfaceAt(u, v) {
  const t = Math.min(Math.hypot((u - 0.3) / 1.3, (v - 0.18) / 1.3), 1);
  for (let i = 1; i < SURFACE_STOPS.length; i += 1) {
    const [from, a] = SURFACE_STOPS[i - 1];
    const [to, b] = SURFACE_STOPS[i];
    if (t <= to) return a.map((value, c) => value + ((b[c] - value) * (t - from)) / (to - from));
  }
  return SURFACE_STOPS[SURFACE_STOPS.length - 1][1];
}

/**
 * The launcher's surface with its light at the centre, opaque, and the mark on
 * top when there is one. `visible` is the part of the canvas that is shown:
 * Android's adaptive layers are 108dp for a 72dp icon, so the gradient is laid
 * over that middle two thirds and simply continues underneath the crop.
 */
function writeSurface(file, size, visible, mark) {
  const alpha = mark === null ? null : rasterise(mark.points, size, mark.coverage);
  const png = new PNG({ width: size, height: size });
  const shown = size * visible;
  const inset = (size - shown) / 2;

  for (let i = 0; i < size * size; i += 1) {
    const x = (i % size) + 0.5;
    const y = Math.floor(i / size) + 0.5;
    const ground = surfaceAt((x - inset) / shown, (y - inset) / shown);
    const g = glowAt(Math.hypot(x - size / 2, y - size / 2), shown);
    const m = alpha === null ? 0 : alpha[i] / 255;
    [GLOW.r, GLOW.g, GLOW.b].forEach((light, c) => {
      const lit = ground[c] * (1 - g) + light * g;
      png.data[i * 4 + c] = Math.round(lit * (1 - m) + 255 * m);
    });
    png.data[i * 4 + 3] = 255;
  }

  // Colour type 2: RGB with no alpha CHANNEL at all, not merely one that is
  // always 255. That is what App Store Connect checks, and it is readable
  // straight out of the IHDR, so `app-identity.test.ts` can assert it.
  fs.writeFileSync(file, PNG.sync.write(png, { colorType: 2 }));
  const kb = (fs.statSync(file).size / 1024).toFixed(1);
  console.log(`  ${path.relative(ROOT, file)}  ${size}×${size}  ${kb} kB`);
}

/** CSS `radial-gradient(circle at 50% 50%)`: 100% is the box's corner. */
function glowAt(distance, size) {
  const t = distance / (size * Math.SQRT1_2);
  for (let i = 1; i < GLOW_STOPS.length; i += 1) {
    const [from, a] = GLOW_STOPS[i - 1];
    const [to, b] = GLOW_STOPS[i];
    if (t <= to) return a + ((b - a) * (t - from)) / (to - from);
  }
  return 0;
}

/** The mark over the glow, on transparency. The mark itself is unchanged. */
function writeLit(file, size, coverage, points, mark) {
  const alpha = rasterise(points, size, coverage);
  const png = new PNG({ width: size, height: size });
  const centre = size / 2;

  for (let i = 0; i < size * size; i += 1) {
    const m = alpha[i] / 255;
    const dx = (i % size) + 0.5 - centre;
    const dy = Math.floor(i / size) + 0.5 - centre;
    const g = glowAt(Math.hypot(dx, dy), size) * (1 - m);
    const a = m + g;
    const at = i * 4;
    const mix = (over, under) => (a === 0 ? 0 : Math.round((over * m + under * g) / a));
    png.data[at] = mix(mark.r, GLOW.r);
    png.data[at + 1] = mix(mark.g, GLOW.g);
    png.data[at + 2] = mix(mark.b, GLOW.b);
    png.data[at + 3] = Math.round(a * 255);
  }

  fs.writeFileSync(file, PNG.sync.write(png));
  const kb = (fs.statSync(file).size / 1024).toFixed(1);
  console.log(`  ${path.relative(ROOT, file)}  ${size}×${size}  ${kb} kB`);
}

const points = readPolygon(SOURCE_SVG);
fs.mkdirSync(OUT_DIR, { recursive: true });
console.log(`Medora app icons, from ${path.relative(path.resolve(ROOT, '..'), SOURCE_SVG)}:`);

// The store icon. Opaque, because iOS rejects an alpha channel, and
// 1024 because that is what App Store Connect and Play Console take.
// It wears the Medora AI button's surface and light.
writeSurface(path.join(OUT_DIR, 'icon.png'), 1024, 1, { points, coverage: 0.62 });

// Android's adaptive foreground. Transparent, over the background layer
// below, and small enough to survive every mask shape: the
// launcher may crop to a circle, and only the inner 66% is guaranteed.
write(path.join(OUT_DIR, 'adaptive-icon.png'), 1024, 0.44, points, WHITE);

// Its background: the same surface, which a colour in `app.json` cannot be.
writeSurface(path.join(OUT_DIR, 'adaptive-background.png'), 1024, 72 / 108, null);

// The splash mark. Transparent over `splash.backgroundColor`, and
// smaller again: a splash logo that fills the screen reads as an error.
write(path.join(OUT_DIR, 'splash.png'), 1024, 0.5, points, WHITE);

// The same mark, lit, which is what `app.json` shows. The light has faded out
// before the edge of the circle Android 12 and later crop a splash icon to.
writeLit(path.join(OUT_DIR, 'splash-lit.png'), 1024, 0.5, points, WHITE);
