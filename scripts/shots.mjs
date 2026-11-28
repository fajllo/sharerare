// Dev tool: captures the main UI states from two really-linked Chrome windows.
// Usage: node scripts/shots.mjs <output-dir>   (starts its own local dev server)
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { startDev } from '../test/helpers.js';

const out = process.argv[2] || 'shots';
const dev = await startDev(8794);
const base = dev.base;
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--hide-scrollbars'],
});
async function device(name, viewport) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument((n) => localStorage.setItem('sr-name', n), name);
  await page.goto(base);
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`) });
const linked = (page, n) => page.waitForFunction((k) => [...window.sharerare.mesh.peers.values()].filter((p) => p.state === 'connected' && p.hello).length === k, {}, n);
const drop = (page, files) => page.evaluate(async (specs) => {
  const dt = new DataTransfer();
  for (const f of specs) {
    let body = f.text ?? new Uint8Array(f.size || 0);
    if (f.image) {
      const c = document.createElement('canvas'); c.width = 240; c.height = 180;
      const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 240, 180);
      gr.addColorStop(0, f.image[0]); gr.addColorStop(1, f.image[1]); g.fillStyle = gr; g.fillRect(0, 0, 240, 180);
      body = await new Promise((r) => c.toBlob(r, 'image/png'));
    }
    dt.items.add(new File([body], f.name, { type: f.type || '' }));
  }
  window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
}, files);

const desk = { width: 1180, height: 820, deviceScaleFactor: 2 };
const a = await device('MacBook Air', desk);
await sleep(900);
await shot(a, '01-alone');

const b = await device('iPhone', { width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const c = await device('Studio PC', desk);
await Promise.all([linked(a, 2), linked(b, 2), linked(c, 2)]);
await sleep(700);
await shot(a, '02-linked-empty');

await drop(c, [
  { name: 'Q4 board deck — final.key', size: 84_300_000, type: 'application/octet-stream' },
  { name: 'wakacje-2026.png', image: ['#f6b26b', '#6d4aff'], type: 'image/png' },
  { name: 'Faktura 11-2026.pdf', size: 248_000, type: 'application/pdf' },
]);
await b.type('#note-input', 'https://linear.app/method');
await b.keyboard.press('Enter');
await drop(b, [{ name: 'IMG_4821.heic', size: 3_400_000, type: 'image/heic' }, { name: 'zdjęcie.png', image: ['#46e08f', '#0e0f11'], type: 'image/png' }]);
await drop(a, [{ name: 'design-tokens.json', size: 18_400, type: 'application/json' }, { name: 'backup-2026-11.zip', size: 310_000_000, type: 'application/zip' }]);
await a.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 6);
await sleep(900);
await shot(a, '03-files');
await shot(b, '04-mobile-files');

// hover + focus states
await a.hover('#nearby .row:nth-child(2)');
await a.hover('#composer');
await sleep(300);
await shot(a, '05-composer-hover');

// transfer in flight: B and C both pull the big zip from A; A pulls the deck from C
await c.evaluate(() => [...document.querySelectorAll('#nearby .row')].find((r) => r.textContent.includes('backup')).querySelector('.btn').click());
await a.evaluate(() => [...document.querySelectorAll('#nearby .row')].find((r) => r.textContent.includes('board deck')).querySelector('.btn').click());
await a.waitForFunction(() => { const d = [...window.sharerare.mesh.downloads.values()][0]; return d && d.received / d.size > 0.25; });
await shot(a, '06-transfer');
await shot(c, '07-transfer-other-side');
await a.waitForFunction(() => document.querySelector('#nearby .saved'), { timeout: 60000 });
await sleep(200);
await shot(a, '08-done');

// pairing popover
await a.keyboard.press('i');
await sleep(700);
await shot(a, '09-pair');
await a.keyboard.press('Escape');

// drag frame
await a.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'x.txt')); window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true })); });
await sleep(500);
await shot(a, '10-drag');
await a.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'x.txt')); window.dispatchEvent(new DragEvent('dragleave', { dataTransfer: dt, bubbles: true })); });

// mobile: pair sheet
await b.tap('#pair-btn');
await sleep(700);
await shot(b, '11-mobile-pair');

// unreachable state (simulate: a peer that signaling knows but can't be reached)
const d = await device('Kitchen iPad', desk);
await linked(d, 3);
await d.evaluate(() => {
  const m = window.sharerare.mesh;
  const p = m.roomJoin('zzzz' + 'a'.repeat(20), '');
  p.hello = { name: 'Office iMac' };
  m.linkLost(p);
});
await sleep(600);
await shot(d, '12-unreachable');
await browser.close();
await dev.stop();
console.log('done ->', out);
