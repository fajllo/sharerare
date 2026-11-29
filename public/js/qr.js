// The pairing QR code, drawn here rather than by the library: round dots,
// rounded corner squares, and the logo (two devices and the line between
// them) in the middle. Black on white only, so any camera reads it.
//
// The logo sits on a patch of cleared data modules, wider than tall like the
// logo itself. Error correction is at its highest level (H: up to 30% of the
// code can be lost), and the patch is about 7% of it. Only data modules are
// cleared: the corner squares, timing and alignment marks stay whole.

import { encode } from '../vendor/uqr.js';

const INK = '#08090a';
const DATA = 0;     // QrCodeDataType.Data
const POSITION = 2; // QrCodeDataType.Position: the three corner squares
const ALIGNMENT = 4; // QrCodeDataType.Alignment: the small squares readers line up on

const odd = (n) => (n % 2 ? n : n + 1);
const num = (n) => +n.toFixed(3);

// A rounded square ring of `size` around (x, y), `t` thick, as one path.
function ring(x, y, size, t, r) {
  const outer = roundRect(x, y, size, size, r);
  const inner = roundRect(x + t, y + t, size - 2 * t, size - 2 * t, Math.max(0, r - t * 0.8));
  return outer + inner;
}
function roundRect(x, y, w, h, r) {
  return `M${num(x + r)} ${num(y)}h${num(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${num(h - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${r}h${num(-(w - 2 * r))}a${r} ${r} 0 0 1 ${-r} ${-r}v${num(-(h - 2 * r))}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

// Returns the SVG as a string (made here from our own link, never from input).
export function qrSVG(text, { label = 'QR code' } = {}) {
  const { size, data, types } = encode(text, { ecc: 'H', border: 0 });
  const w = odd(Math.round(size * 0.36));
  const h = odd(Math.round(size * 0.18));
  const x0 = (size - w) / 2;
  const y0 = (size - h) / 2;
  const cleared = (x, y) => x >= x0 && x < x0 + w && y >= y0 && y < y0 + h && types[y][x] === DATA;

  const r = 0.43; // dot radius, in modules
  let dots = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!data[y][x] || types[y][x] === POSITION || types[y][x] === ALIGNMENT || cleared(x, y)) continue;
      dots += `M${num(x + 0.5 - r)} ${y + 0.5}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    }
  }
  let corners = '';
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    corners += ring(x, y, 7, 1, 2.2) + roundRect(x + 2, y + 2, 3, 3, 1);
  }
  // Alignment marks are solid too: readers look for an unbroken ring there,
  // and a ring of separate dots is not one.
  for (let y = 2; y < size - 2; y++) {
    for (let x = 2; x < size - 2; x++) {
      if (types[y][x] !== ALIGNMENT || !data[y][x] || types[y - 2][x - 2] !== ALIGNMENT || types[y + 2][x + 2] !== ALIGNMENT || types[y - 2][x + 2] !== ALIGNMENT || types[y + 2][x - 2] !== ALIGNMENT) continue;
      if (data[y - 1][x]) continue; // the centre is the dark module with a light one around it
      corners += ring(x - 2, y - 2, 5, 1, 1.5) + roundRect(x, y, 1, 1, 0.5);
    }
  }
  // The logo: two dots and the line between them, across the patch.
  const cx = size / 2;
  const cy = size / 2;
  const span = w * 0.3;
  const dot = h * 0.26;
  const logo = `<path d="M${num(cx - span)} ${num(cy)}H${num(cx + span)}" stroke="${INK}" stroke-width="${num(h * 0.12)}" stroke-linecap="round"/>`
    + `<circle cx="${num(cx - span)}" cy="${num(cy)}" r="${num(dot)}" fill="${INK}"/><circle cx="${num(cx + span)}" cy="${num(cy)}" r="${num(dot)}" fill="${INK}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${label}">`
    + `<path d="${corners}" fill="${INK}" fill-rule="evenodd"/><path d="${dots}" fill="${INK}"/>${logo}</svg>`;
}
