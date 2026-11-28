// Copies the few third-party browser assets into public/ so the site has no
// build step and never loads anything from another origin.
import { copyFileSync, mkdirSync } from 'node:fs';

const copies = [
  ['node_modules/uqr/dist/index.mjs', 'public/vendor/uqr.js'],
  ['node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'public/fonts/inter-latin.woff2'],
  ['node_modules/@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2', 'public/fonts/inter-latin-ext.woff2'],
];
mkdirSync('public/vendor', { recursive: true });
mkdirSync('public/fonts', { recursive: true });
for (const [from, to] of copies) {
  copyFileSync(from, to);
  console.log(`${from} -> ${to}`);
}
