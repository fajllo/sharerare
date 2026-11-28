// Renders public/apple-touch-icon.png (iOS home screen) from the logo.
// iOS doesn't accept SVG there and rounds the corners itself, so this is a
// full-bleed square. Run after changing the logo: node scripts/icons.mjs
import { writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180"><defs><radialGradient id="g"><stop offset=".35" stop-color="#46e08f" stop-opacity=".45"/><stop offset="1" stop-color="#46e08f" stop-opacity="0"/></radialGradient></defs><rect width="180" height="180" fill="#08090a"/><path d="M52 90h76" stroke="#f3f4f5" stroke-width="6"/><circle cx="52" cy="90" r="15" fill="#f3f4f5"/><circle cx="128" cy="90" r="34" fill="url(#g)"/><circle cx="128" cy="90" r="15" fill="#52e894"/></svg>`;

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 180, height: 180, deviceScaleFactor: 1 });
await page.setContent(`<html><body style="margin:0">${SVG}</body></html>`);
writeFileSync(new URL('../public/apple-touch-icon.png', import.meta.url), await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 180, height: 180 } }));
await browser.close();
console.log('wrote public/apple-touch-icon.png');
