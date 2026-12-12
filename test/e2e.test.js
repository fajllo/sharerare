// End-to-end: real Chrome windows, the real Worker (via wrangler dev), real
// WebRTC data channels. Each "device" is an isolated browser context.
//
// Note on the Chrome flag below: browsers hide local IPs in ICE candidates
// behind mDNS names. Resolving those needs multicast, which sandboxed/CI
// environments often block, so the test asks Chrome for plain host
// candidates. Production browsers use the mDNS path.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { startDev, sleep } from './helpers.js';

const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((p) => p && existsSync(p));

const skip = CHROME ? false : 'Chrome not found (set CHROME_PATH)';
let dev, browser;
const downloads = mkdtempSync(path.join(tmpdir(), 'sharerare-dl-'));

before(async () => {
  if (skip) return;
  dev = await startDev(8792);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--no-first-run', '--window-size=1100,900'],
  });
});
after(async () => {
  await browser?.close();
  await dev?.stop();
  rmSync(downloads, { recursive: true, force: true });
});

// A fresh "device": own storage, own pairing code, downloads into its own folder.
async function device(name, { hash = '', storage = {} } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const dir = path.join(downloads, name);
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: context.id });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.evaluateOnNewDocument((n, extra) => {
    localStorage.setItem('sr-name', n);
    for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
  }, name, storage);
  await page.goto(`${dev.base}/${hash}`);
  return { name, page, context, dir, errors, close: () => context.close() };
}

const linkedNames = (d) => d.page.evaluate(() => [...window.sharerare.mesh.peers.values()].filter((p) => p.state === 'connected').map((p) => p.hello?.name).sort());
const waitLinked = (d, names, timeout = 15_000) => d.page.waitForFunction(
  (expected) => JSON.stringify([...window.sharerare.mesh.peers.values()].filter((p) => p.state === 'connected' && p.hello).map((p) => p.hello.name).sort()) === JSON.stringify(expected),
  { timeout }, [...names].sort());
const rowNames = (d, list) => d.page.$$eval(`#${list} .row .name`, (els) => els.map((e) => e.textContent));

// Drops generated files onto the page the way a user would.
function drop(d, specs) {
  return d.page.evaluate(async (files) => {
    const dt = new DataTransfer();
    for (const f of files) {
      let body;
      if (f.pattern) {
        body = new Uint8Array(f.pattern);
        for (let i = 0; i < body.length; i++) body[i] = (i * 31 + (i >> 8)) & 255;
      } else body = f.text;
      dt.items.add(new File([body], f.name, { type: f.type || '' }));
    }
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, specs);
}

function expectedPattern(size) {
  const body = Buffer.alloc(size);
  for (let i = 0; i < size; i++) body[i] = (i * 31 + (i >> 8)) & 255;
  return createHash('sha256').update(body).digest('hex');
}

async function waitForFile(file, size, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (existsSync(file) && statSync(file).size === size) return;
    await sleep(100);
  }
  throw new Error(`download did not arrive: ${file} (have: ${existsSync(path.dirname(file)) ? readdirSync(path.dirname(file)) : 'no dir'})`);
}

test('two devices on one network link directly and see each other', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);

  // The link is a real peer connection with a local candidate pair, and no relay.
  const pair = await a.page.evaluate(async () => {
    const [peer] = window.sharerare.mesh.peers.values();
    const stats = [...(await peer.pc.getStats()).values()];
    const chosen = stats.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    const local = stats.find((s) => s.id === chosen.localCandidateId);
    const remote = stats.find((s) => s.id === chosen.remoteCandidateId);
    return { local: local.candidateType, remote: remote.candidateType, ice: peer.pc.getConfiguration().iceServers };
  });
  assert.deepEqual(pair.ice, [], 'no STUN/TURN servers configured');
  assert.notEqual(pair.local, 'relay');
  assert.notEqual(pair.remote, 'relay');

  assert.match(await a.page.$eval('#bar-status', (e) => e.textContent), /Linked to Phone/);
  assert.equal(await a.page.$eval('#brand-led', (e) => e.classList.contains('on')), true);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('a dropped file appears on the other device and downloads byte-exact', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);

  const SIZE = 48 * 1024 * 1024 + 123;
  await drop(a, [
    { name: 'wideo z wakacji 🎬.bin', pattern: SIZE, type: 'application/octet-stream' },
    { name: 'Zażółć gęślą jaźń.txt', text: 'pchnąć w tę łódź jeża', type: 'text/plain' },
  ]);
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 2);
  assert.deepEqual((await rowNames(b, 'nearby')).sort(), ['Zażółć gęślą jaźń.txt', 'wideo z wakacji 🎬.bin'].sort());
  assert.deepEqual((await rowNames(a, 'mine')).sort(), ['Zażółć gęślą jaźń.txt', 'wideo z wakacji 🎬.bin'].sort());
  assert.equal(await b.page.$eval('#nearby-count', (e) => e.textContent), '2');
  assert.equal(await b.page.$eval('#nearby .row .from-name', (e) => e.textContent), 'Laptop');

  // Click "Download" on both rows, like a user.
  const started = performance.now();
  // Preview the text file first: Download must then save it (from memory) like any other.
  await b.page.$$eval('#nearby .row', (rows) => rows.find((r) => r.querySelector('.name').textContent.endsWith('.txt')).querySelector('.btn.peek').click());
  await b.page.waitForFunction(() => document.querySelector('#viewer-body pre')?.textContent === 'pchnąć w tę łódź jeża');
  await b.page.keyboard.press('Escape');
  await b.page.$$eval('#nearby .row .actions .btn:not(.peek)', (buttons) => buttons.forEach((x) => x.click()));
  const big = path.join(b.dir, 'wideo z wakacji 🎬.bin');
  const small = path.join(b.dir, 'Zażółć gęślą jaźń.txt');
  await Promise.all([waitForFile(big, SIZE), waitForFile(small, Buffer.byteLength('pchnąć w tę łódź jeża'))]);
  const seconds = (performance.now() - started) / 1000;
  t.diagnostic(`48 MB over WebRTC in ${seconds.toFixed(2)}s (${(SIZE / 1048576 / seconds).toFixed(0)} MB/s)`);

  assert.equal(createHash('sha256').update(readFileSync(big)).digest('hex'), expectedPattern(SIZE));
  assert.equal(readFileSync(small, 'utf8'), 'pchnąć w tę łódź jeża');
  await b.page.waitForFunction(() => [...document.querySelectorAll('#nearby .row .meta')].filter((e) => e.textContent === 'Requested').length === 2);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('Download all: everything shown, or one device after picking its chip', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Tablet');
  const c = await device('Receiver');
  t.after(() => Promise.all([a.close(), b.close(), c.close()]));
  await Promise.all([waitLinked(a, ['Receiver', 'Tablet']), waitLinked(b, ['Laptop', 'Receiver']), waitLinked(c, ['Laptop', 'Tablet'])]);

  const KB = 1024;
  const fromLaptop = [1, 2, 3, 4, 5].map((n) => ({ name: `laptop-${n}.bin`, pattern: (4000 + n) * KB }));
  const fromTablet = [1, 2].map((n) => ({ name: `tablet-${n}.bin`, pattern: (300 + n) * KB }));
  await drop(a, fromLaptop);
  await drop(b, fromTablet);
  await a.page.type('#note-input', 'a note is not a download');
  await a.page.keyboard.press('Enter');
  await c.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 8);
  const label = () => c.page.$eval('#get-all', (e) => (e.hidden ? null : e.textContent));
  assert.equal(await label(), 'Download all');

  // Pick the tablet's chip: the list narrows and the button names the device.
  const chip = await c.page.evaluateHandle(() => [...document.querySelectorAll('#devices button.chip')].find((x) => x.textContent.includes('Tablet')));
  await chip.click();
  await c.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 2);
  assert.equal(await label(), 'Download all from Tablet');
  assert.equal(await c.page.$eval('#devices .chip.picked', (e) => e.getAttribute('aria-pressed')), 'true');
  await c.page.click('#get-all');
  for (const f of fromTablet) await waitForFile(path.join(c.dir, f.name), f.pattern);
  await sleep(600);
  assert.deepEqual(readdirSync(c.dir).sort(), ['tablet-1.bin', 'tablet-2.bin'], 'only the picked device was downloaded');

  // Back to all devices (the device name on a row toggles the same filter).
  await c.page.click('#nearby .row .from-name');
  await c.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 8);
  assert.equal(await label(), 'Download all', 'five files left to fetch');

  // Download all: at most three run at once, the rest wait as "Queued".
  const peak = await c.page.evaluate(async () => {
    document.querySelector('#get-all').click();
    const running = [...window.sharerare.mesh.downloads.values()].filter((d) => d.state === 'starting' || d.state === 'active').length;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { running, queued: document.querySelectorAll('#nearby .row.queued').length, label: document.querySelector('#get-all').textContent };
  });
  assert.equal(peak.running, 3, 'three start at once');
  assert.equal(peak.queued, 2, 'the rest wait');
  assert.equal(peak.label, 'Cancel 2 queued');
  for (const f of fromLaptop) await waitForFile(path.join(c.dir, f.name), f.pattern);
  for (const f of [...fromLaptop, ...fromTablet]) {
    assert.equal(createHash('sha256').update(readFileSync(path.join(c.dir, f.name))).digest('hex'), expectedPattern(f.pattern), f.name);
  }
  assert.equal(readdirSync(c.dir).length, 7, 'each file saved once, the note is not a file');
  await c.page.waitForFunction(() => [...document.querySelectorAll('#nearby .row .meta')].filter((e) => e.textContent === 'Requested').length === 7);
  assert.equal(await label(), null, 'nothing left to download');
  assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
});

// Reads a .zip with Python's zipfile, which also checks every CRC.
function readZip(file) {
  const py = 'import sys,zipfile,hashlib,json\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({"bad":z.testzip(),"files":sorted([i.filename,hashlib.sha256(z.read(i)).hexdigest()] for i in z.infolist())}))';
  return JSON.parse(execFileSync('python3', ['-I', '-c', py, file], { encoding: 'utf8' }));
}

test('Download as .zip: one archive, a folder per device, byte-exact', { skip }, async (t) => {
  const a = await device('Studio Mac');
  const b = await device('iPad');
  const c = await device('Zipper');
  t.after(() => Promise.all([a.close(), b.close(), c.close()]));
  await Promise.all([waitLinked(c, ['Studio Mac', 'iPad']), waitLinked(a, ['Zipper', 'iPad']), waitLinked(b, ['Studio Mac', 'Zipper'])]);

  const KB = 1024;
  const fromMac = [{ name: 'Zażółć raport.bin', pattern: 3000 * KB + 7 }, { name: 'same.bin', pattern: 10 * KB }, { name: 'same.bin', pattern: 11 * KB }];
  const fromPad = [{ name: 'sketch.bin', pattern: 900 * KB }, { name: 'same.bin', pattern: 12 * KB }];
  await drop(a, fromMac);
  await drop(b, fromPad);
  await a.page.type('#note-input', 'notes stay out of the zip');
  await a.page.keyboard.press('Enter');
  await c.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 6);
  assert.equal(await c.page.$eval('#get-zip', (e) => (e.hidden ? null : e.textContent)), '.zip');

  await c.page.click('#get-zip');
  await c.page.waitForFunction(() => /^Zipping \d of 5$/.test(document.querySelector('#get-all').textContent), { timeout: 5000 });
  assert.equal(await c.page.$eval('#get-zip', (e) => e.textContent), 'Cancel');
  const end = Date.now() + 30_000;
  let zip;
  while (!(zip = existsSync(c.dir) && readdirSync(c.dir).find((f) => f.endsWith('.zip') && !f.endsWith('.crdownload'))) && Date.now() < end) await sleep(100);
  assert.ok(zip, 'a .zip was saved');
  assert.match(zip, /^Sharerare \d{4}-\d\d-\d\d \d\d\.\d\d\.zip$/);
  await sleep(500);
  assert.deepEqual(readdirSync(c.dir), [zip], 'only the archive, no loose files');
  const hash = (size) => expectedPattern(size);
  const result = readZip(path.join(c.dir, zip));
  assert.equal(result.bad, null);
  // Same-named files get " (1)"; which one does depends on list order.
  assert.deepEqual(result.files.map(([n]) => n), ['Studio Mac/Zażółć raport.bin', 'Studio Mac/same (1).bin', 'Studio Mac/same.bin', 'iPad/same.bin', 'iPad/sketch.bin']);
  assert.deepEqual(result.files.map(([, h]) => h).sort(), [3000 * KB + 7, 10 * KB, 11 * KB, 12 * KB, 900 * KB].map(hash).sort());
  assert.equal(Object.fromEntries(result.files)['iPad/sketch.bin'], hash(900 * KB));
  await c.page.waitForFunction(() => [...document.querySelectorAll('#nearby .row .meta')].filter((e) => e.textContent === 'Requested').length === 5);

  // One device picked: its files at the top level, named after it.
  rmSync(c.dir, { recursive: true, force: true });
  const chip = await c.page.evaluateHandle(() => [...document.querySelectorAll('#devices button.chip')].find((x) => x.textContent.includes('iPad')));
  await chip.click();
  await c.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 2);
  assert.equal(await c.page.$eval('#get-zip', (e) => e.textContent), 'Download as .zip', 'items already saved: only the zip is offered');
  await c.page.click('#get-zip');
  const end2 = Date.now() + 20_000;
  let zip2;
  while (!(zip2 = existsSync(c.dir) && readdirSync(c.dir).find((f) => f.endsWith('.zip') && !f.endsWith('.crdownload'))) && Date.now() < end2) await sleep(100);
  assert.match(zip2, /^iPad \d{4}-/);
  await sleep(300);
  assert.deepEqual(readZip(path.join(c.dir, zip2)).files.map(([n]) => n), ['same.bin', 'sketch.bin']);
  assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
});

test('preview: images, text, tables and audio open in the viewer; nothing from a file runs', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Viewer');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Viewer']), waitLinked(b, ['Laptop'])]);

  // Real files, built in the sender's page.
  await a.page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 40 });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#46e08f';
    ctx.fillRect(0, 0, 64, 40);
    const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    // One second of silence as a WAV file.
    const rate = 8000;
    const wav = new DataView(new ArrayBuffer(44 + rate));
    const str = (o, t) => [...t].forEach((c, i) => wav.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF'); wav.setUint32(4, 36 + rate, true); str(8, 'WAVE'); str(12, 'fmt ');
    wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true); wav.setUint32(28, rate, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true);
    str(36, 'data'); wav.setUint32(40, rate, true);
    for (let i = 0; i < rate; i++) wav.setUint8(44 + i, 128);
    const files = [
      new File([png], 'swatch.png', { type: 'image/png' }),
      new File(['<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\nline two'], 'page.html', { type: 'text/html' }),
      new File(['name,size\n"Smith, J",12\nżółw,"3"\n'], 'people.csv'),
      new File([wav.buffer], 'silence.wav'),
      new File([new Uint8Array(5000)], 'blob.bin'),
    ];
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 5);
  assert.equal(await b.page.$$eval('#nearby .row.previewable', (rows) => rows.length), 4, 'blob.bin has no preview');
  const rowWith = (name) => b.page.evaluateHandle((n) => [...document.querySelectorAll('#nearby .row')].find((r) => r.querySelector('.name').textContent === n), name);

  const order = await b.page.$$eval('#nearby .row.previewable .name', (n) => n.map((x) => x.textContent));
  assert.deepEqual([...order].sort(), ['page.html', 'people.csv', 'silence.wav', 'swatch.png']);

  // What each file must look like in the viewer.
  const checks = {
    'page.html': async () => {
      // Shown as text; nothing in it runs.
      await b.page.waitForFunction(() => document.querySelector('#viewer-body pre')?.textContent.includes('<script>'), { timeout: 10_000 });
      assert.equal(await b.page.evaluate(() => window.pwned), undefined);
      assert.equal(await b.page.$$eval('#viewer-body img, #viewer-body script, #viewer-body iframe', (x) => x.length), 0);
    },
    'people.csv': async () => {
      await b.page.waitForFunction(() => document.querySelectorAll('#viewer-body table tr').length === 3, { timeout: 10_000 });
      assert.deepEqual(await b.page.$$eval('#viewer-body table tr', (rows) => rows.map((r) => [...r.cells].map((c) => c.textContent))), [['name', 'size'], ['Smith, J', '12'], ['żółw', '3']]);
    },
    'silence.wav': () => b.page.waitForFunction(() => document.querySelector('#viewer-body audio')?.duration > 0.9, { timeout: 10_000 }),
    'swatch.png': () => b.page.waitForFunction(() => document.querySelector('#viewer-body img')?.naturalWidth === 64, { timeout: 10_000 }),
  };

  // Open the first one, then step through with the arrow key.
  await (await rowWith(order[0])).$eval('.btn.peek', (x) => x.click());
  for (const [i, name] of order.entries()) {
    if (i > 0) await b.page.keyboard.press('ArrowRight');
    await b.page.waitForFunction((n) => document.querySelector('#viewer-name').textContent === n, {}, name);
    await checks[name]();
    assert.match(await b.page.$eval('#viewer-meta', (e) => e.textContent), /Laptop/);
    assert.equal(await b.page.$eval('#viewer-count', (e) => e.textContent), `${i + 1} / 4`);
    assert.equal(await b.page.$eval('#viewer-prev', (e) => e.disabled), i === 0);
    assert.equal(await b.page.$eval('#viewer-next', (e) => e.disabled), i === 3);
  }
  assert.ok(!existsSync(b.dir) || readdirSync(b.dir).length === 0, 'previews do not save files');

  // Save writes the previewed bytes without fetching them again.
  await b.page.click('#viewer-save');
  const last = path.join(b.dir, order[3]);
  for (let i = 0; i < 100 && !existsSync(last); i++) await sleep(100);
  assert.ok(existsSync(last));
  assert.equal(await b.page.$eval('#viewer-save', (e) => e.textContent), 'Save again');
  assert.equal(await a.page.evaluate(() => window.sharerare.mesh.uploads.size), 0, 'nothing sent again');

  // Esc closes; focus goes back to the row. Space on a row reopens it.
  await b.page.keyboard.press('Escape');
  await b.page.waitForFunction(() => document.querySelector('#viewer').hidden);
  assert.equal(await b.page.evaluate(() => document.activeElement?.querySelector('.name')?.textContent), order[3]);
  await b.page.keyboard.press(' ');
  await b.page.waitForFunction(() => !document.querySelector('#viewer').hidden);
  await b.page.keyboard.press(' ');
  await b.page.waitForFunction(() => document.querySelector('#viewer').hidden);
  await b.page.waitForFunction((n) => [...document.querySelectorAll('#nearby .row')].find((r) => r.querySelector('.name').textContent === n)?.querySelector('.meta')?.textContent === 'Requested', {}, order[3]);

  // Your own files preview straight from memory.
  await a.page.click('#mine .row.previewable .btn.peek');
  await a.page.waitForFunction(() => document.querySelector('#viewer-body img, #viewer-body pre, #viewer-body table, #viewer-body audio'));
  assert.equal(await a.page.$eval('#viewer-save', (e) => e.hidden), true, 'nothing to save: it is yours');
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('hiding does not undo a pairing; "Unpair all" does', { skip }, async (t) => {
  const a = await device('Laptop');
  const code = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  const b = await device('Phone', { hash: `#${code}` }); // paired by opening the QR link
  const c = await device('Tablet'); // on the network, not paired
  t.after(() => Promise.all([a.close(), b.close(), c.close()]));
  await Promise.all([waitLinked(a, ['Phone', 'Tablet']), waitLinked(b, ['Laptop', 'Tablet'])]);

  // Laptop hides: the unpaired tablet loses it, the paired phone keeps it, and the panel says why.
  await a.page.click('#pair-btn');
  await a.page.waitForSelector('#pair:not([hidden])');
  assert.match(await a.page.$eval('#paired-names', (e) => e.textContent), /Paired with Phone/);
  await a.page.click('#visible');
  await Promise.all([waitLinked(c, ['Phone']), waitLinked(b, ['Laptop', 'Tablet'])]);
  await a.page.waitForFunction(() => /Phone can still see you because you are paired/.test(document.querySelector('#toasts').textContent));

  // Unpair all: a new code, and the phone is gone too.
  await a.page.click('#unpair');
  await waitLinked(b, ['Tablet']);
  await waitLinked(a, []);
  const fresh = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  assert.notEqual(fresh, code);
  await a.page.waitForFunction((c) => document.querySelector('#code').textContent.replace(' ', '') === c, {}, fresh);
  assert.equal(await a.page.$eval('#paired-line', (e) => e.hidden), true);
  assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
});

test('internet links are opt-in, only for paired devices, and the same network still links locally', { skip }, async (t) => {
  const a = await device('Laptop', { storage: { 'sr-wan': '1' } });
  const code = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  // Hidden from the network, so it can only meet the laptop through the code.
  const b = await device('Phone', { hash: `#${code}`, storage: { 'sr-wan': '1', 'sr-visible': '0' } });
  const c = await device('Tablet', { storage: { 'sr-wan': '1' } }); // allows it, but isn't paired
  t.after(() => Promise.all([a.close(), b.close(), c.close()]));
  await Promise.all([waitLinked(a, ['Phone', 'Tablet']), waitLinked(b, ['Laptop'])]);

  const servers = (d, name) => d.page.evaluate((n) => {
    const p = [...window.sharerare.mesh.peers.values()].find((x) => x.hello?.name === n);
    return p.pc.getConfiguration().iceServers.map((s) => [s.urls].flat().join());
  }, name);
  assert.deepEqual(await servers(a, 'Phone'), ['stun:stun.cloudflare.com:3478'], 'paired and allowed: STUN');
  assert.deepEqual(await servers(b, 'Laptop'), ['stun:stun.cloudflare.com:3478']);
  assert.deepEqual(await servers(a, 'Tablet'), [], 'network only: never');
  assert.deepEqual(await servers(c, 'Laptop'), []);

  // Same network: the local route wins, and the chip doesn't say "internet".
  await a.page.waitForFunction(() => [...window.sharerare.mesh.peers.values()].find((x) => x.hello?.name === 'Phone')?.route === 'lan', { timeout: 10_000 });
  assert.equal(await a.page.$$eval('#devices .chip .route', (els) => els.map((e) => e.textContent).join('')), '');
  await drop(a, [{ name: 'over-lan.txt', text: 'still local' }]);
  await b.page.waitForFunction(() => document.querySelector('#nearby .row .name')?.textContent === 'over-lan.txt');

  // Turning it off: new links to the phone go back to no servers at all.
  await a.page.click('#pair-btn');
  await a.page.waitForSelector('#pair:not([hidden])');
  assert.equal(await a.page.$eval('#wan', (e) => e.checked), true);
  await a.page.click('#wan');
  assert.equal(await a.page.evaluate(() => localStorage.getItem('sr-wan')), '0');
  assert.deepEqual(await a.page.evaluate(() => window.sharerare.mesh.iceServersFor([...window.sharerare.mesh.peers.values()].find((x) => x.hello?.name === 'Phone'))), []);
  assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
});

test('activity: the sender sees who received, previewed and requested what; it survives a reload', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);
  // Nothing happened yet: no Activity section at all.
  assert.equal(await a.page.$eval('#log-group', (e) => getComputedStyle(e).display), 'none');

  await drop(a, [{ name: 'report.bin', pattern: 4096 }, { name: 'notes.txt', text: 'hello' }]);
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 2);
  const rowOn = (d, list, name) => d.page.evaluateHandle((l, n) => [...document.querySelectorAll(`#${l} .row`)].find((r) => r.querySelector('.name').textContent === n), list, name);
  const logText = (d) => d.page.$$eval('#log .log-text', (els) => els.map((e) => e.textContent));

  // A plain download.
  await (await rowOn(b, 'nearby', 'report.bin')).$eval('.actions .btn:not(.peek)', (x) => x.click());
  await a.page.waitForFunction(() => document.querySelector('#log .log-text')?.textContent === 'Phone received report.bin');
  assert.deepEqual(await logText(b), ['Received report.bin from Laptop']);
  await a.page.waitForFunction(() => [...document.querySelectorAll('#mine .row')].some((r) => r.querySelector('.from').textContent === 'Received by Phone'));

  // A preview, then Save from the viewer.
  await (await rowOn(b, 'nearby', 'notes.txt')).$eval('.btn.peek', (x) => x.click());
  await b.page.waitForFunction(() => document.querySelector('#viewer-body pre')?.textContent === 'hello');
  await a.page.waitForFunction(() => document.querySelector('#log .log-text')?.textContent === 'Phone previewed notes.txt');
  await b.page.click('#viewer-save');
  await a.page.waitForFunction(() => document.querySelector('#log .log-text')?.textContent === 'Phone requested notes.txt');
  assert.deepEqual(await logText(a), ['Phone requested notes.txt', 'Phone previewed notes.txt', 'Phone received report.bin']);
  assert.deepEqual(await logText(b), ['Requested notes.txt from Laptop', 'Received report.bin from Laptop']);
  assert.equal(await a.page.$eval('#log-count', (e) => e.textContent), '3');
  assert.match(await a.page.$eval('#log .log-size', (e) => e.textContent), /B$/);

  // Kept across a reload; Clear empties it, Undo brings it back.
  a.page.once('dialog', (dialog) => dialog.accept()); // "leave? you are sharing files"
  await a.page.reload();
  await a.page.waitForFunction(() => document.querySelectorAll('#log .log-row').length === 3);
  await a.page.click('#log-clear');
  await a.page.waitForFunction(() => document.querySelectorAll('#log .log-row').length === 0 && getComputedStyle(document.querySelector('#log-group')).display === 'none');
  await a.page.evaluate(() => [...document.querySelectorAll('#toasts button')].find((x) => x.textContent === 'Undo').click());
  await a.page.waitForFunction(() => document.querySelectorAll('#log .log-row').length === 3);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('hiding says goodbye: the other side drops the device even if it never notices the link closing', { skip }, async (t) => {
  const a = await device('Mac');
  const b = await device('iPhone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['iPhone']), waitLinked(b, ['Mac'])]);
  await drop(a, [{ name: 'README.md', text: '# hi' }]);
  await b.page.waitForFunction(() => document.querySelector('#nearby .row .name')?.textContent === 'README.md');

  // Make the Mac unable to close its connections, like a link the other
  // browser never sees go down (Safari on iOS can take minutes).
  await a.page.evaluate(() => { RTCPeerConnection.prototype.close = () => {}; RTCDataChannel.prototype.close = () => {}; });
  await a.page.click('#pair-btn');
  await a.page.waitForSelector('#pair:not([hidden])');
  await a.page.click('#visible');
  await b.page.waitForFunction(() => !window.sharerare.mesh.peers.size && !document.querySelector('#nearby .row'), { timeout: 3000 });
  assert.equal(await b.page.$$eval('#devices li:not(.depart)', (els) => els.length), 1, 'only "You" is left (the chip that left may still be powering down)');
});

test('a link that goes silent is noticed and dropped', { skip }, async (t) => {
  const a = await device('Mac');
  const b = await device('iPhone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['iPhone']), waitLinked(b, ['Mac'])]);
  await drop(a, [{ name: 'README.md', text: '# hi' }]);
  await b.page.waitForFunction(() => document.querySelector('#nearby .row .name')?.textContent === 'README.md');
  await b.page.evaluate(() => { window.sharerare.mesh.heartbeat = { every: 300, timeout: 1500 }; });
  // The Mac stops talking (a frozen tab, a dead link) without closing anything.
  await a.page.evaluate(() => { window.sharerare.mesh.send = () => {}; window.sharerare.mesh.checkLinks = () => {}; });
  await b.page.waitForFunction(() => {
    const mac = [...window.sharerare.mesh.peers.values()].find((p) => p.hello?.name === 'Mac');
    return (!mac || mac.state !== 'connected') && !document.querySelector('#nearby .row');
  }, { timeout: 6000 });
});

test('the pairing panel closes easily on a phone', { skip }, async (t) => {
  const p = await device('Phone');
  t.after(() => p.close());
  await p.page.setViewport({ width: 375, height: 700, isMobile: true, hasTouch: true });
  await p.page.click('#pair-btn');
  await p.page.waitForSelector('#pair:not([hidden])');
  const box = await p.page.$eval('#pair', (e) => { const r = e.getBoundingClientRect(); return { top: r.top, height: r.height, scroll: e.scrollHeight > e.clientHeight }; });
  assert.ok(box.top >= 90, `room above the sheet to tap away (top ${box.top})`);
  assert.equal(await p.page.$eval('#pair-scrim', (e) => getComputedStyle(e).display), 'block');
  await p.page.touchscreen.tap(187, 40); // the dimmed area above the sheet
  await p.page.waitForFunction(() => document.querySelector('#pair').hidden);
  assert.equal(await p.page.$eval('#pair-scrim', (e) => e.hidden), true);
  await p.page.click('#pair-btn');
  await p.page.waitForSelector('#pair:not([hidden])');
  await p.page.click('#pair-close');
  await p.page.waitForFunction(() => document.querySelector('#pair').hidden);
  assert.deepEqual(p.errors, []);
});

test('text notes sync instantly; removing and undo propagate', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);

  await a.page.type('#note-input', 'https://example.com/spotkanie');
  await a.page.keyboard.press('Enter');
  await b.page.waitForFunction(() => document.querySelector('#nearby .row .name a')?.textContent === 'example.com/spotkanie');
  assert.equal(await b.page.$eval('#nearby .row .name a', (e) => e.href), 'https://example.com/spotkanie');
  assert.equal(await b.page.$eval('#nearby .row .meta', (e) => e.textContent), 'Link');
  assert.equal(await b.page.$eval('#nearby .row .actions .btn', (e) => e.textContent), 'Copy');

  // A removes it: it disappears on B. Undo brings it back.
  await a.page.click('#mine .row .remove');
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 0);
  assert.match(await b.page.$eval('#nearby-empty', (e) => e.textContent), /Nothing from Laptop yet/);
  await a.page.click('.toast .btn');
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 1);

  // Renaming a device shows up on the other one.
  await a.page.click('.chip.me .nm');
  await a.page.keyboard.type('Studio Mac');
  await a.page.keyboard.press('Enter');
  await b.page.waitForFunction(() => document.querySelector('#nearby .row .from-name')?.textContent === 'Studio Mac');
});

test('when a device leaves, its files vanish from the others', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => b.close());
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);
  await drop(a, [{ name: 'gone-soon.txt', text: 'x' }]);
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 1);
  await a.close();
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 0 && document.querySelectorAll('#devices li').length === 1, { timeout: 15_000 });
  assert.match(await b.page.$eval('#nearby-empty', (e) => e.textContent), /Open Sharerare on another device on this Wi‑Fi/);
});

test('a section comes in once: nothing on the page replays its entrance, a new section fades in', { skip }, async (t) => {
  const a = await device('Laptop');
  t.after(() => a.close());
  // Count entrances from the very first frame.
  await a.page.evaluateOnNewDocument(() => {
    window.entrances = {};
    document.addEventListener('animationstart', (e) => {
      if (e.target.classList?.contains('group')) window.entrances[e.target.id] = (window.entrances[e.target.id] || 0) + 1;
    }, true);
  });
  await a.page.reload();
  await a.page.waitForFunction(() => document.documentElement.classList.contains('settled'), { timeout: 5000 });
  await sleep(400);
  // Nearby was there from the start (its one line). The other two are not on the page.
  assert.deepEqual(await a.page.evaluate(() => window.entrances), { 'nearby-group': 1 });
  assert.equal(await a.page.$eval('#nearby-group', (e) => getComputedStyle(e).opacity), '1');

  // The first thing added brings "Shared by you" in, with the short fade and no pour.
  await drop(a, [{ name: 'first.txt', text: 'hello' }]);
  await a.page.waitForFunction(() => window.entrances['mine-group'] === 1);
  assert.deepEqual(await a.page.$eval('#mine-group', (e) => {
    const timing = e.getAnimations()[0]?.effect.getTiming() ?? {};
    return [timing.duration, timing.delay];
  }), [220, 0]);
  assert.deepEqual(await a.page.evaluate(() => window.entrances), { 'nearby-group': 1, 'mine-group': 1 });
  assert.deepEqual(a.errors, []);
});

test('device chips say what kind of device it is, and a device that leaves powers down', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Desk');
  const c = await device('Third');
  t.after(() => Promise.all([a.close(), b.close().catch(() => {}), c.close().catch(() => {})]));
  await waitLinked(a, ['Desk', 'Third']);

  // Every chip carries its kind and the glyph for it; "You" has one too.
  const chips = () => a.page.$$eval('#devices .chip', (els) => els.map((e) => [e.querySelector('.nm').textContent, e.dataset.device, [...e.querySelectorAll('.dev *')].map((p) => p.getAttribute('class')).join(' ')]));
  await a.page.waitForFunction(() => document.querySelectorAll('#devices .chip[data-device="computer"]').length === 3);
  assert.deepEqual((await chips()).map((x) => x.slice(1)), Array(3).fill(['computer', 'g-lid g-base']));
  assert.match(await a.page.$eval('#devices button.chip', (e) => e.title), /^Computer\. Linked directly on this network\./);

  // A device says what it is in its hello. Only known kinds count; otherwise
  // the name decides (a page from before the glyphs, a made-up kind).
  const says = (d, hello) => d.page.evaluate((h) => { const { mesh } = window.sharerare; mesh.getHello = () => h; mesh.announce(); }, hello);
  const kindOn = (name) => a.page.evaluate((n) => [...document.querySelectorAll('#devices button.chip')].find((e) => e.querySelector('.nm').textContent === n)?.dataset.device, name);
  await says(b, { name: 'Pocket', device: 'phone' });
  await a.page.waitForFunction(() => document.querySelector('#devices .chip[data-device="phone"] .nm')?.textContent === 'Pocket');
  await says(c, { name: 'Build box · Terminal', device: '<svg onload=alert(1)>' });
  await a.page.waitForFunction(() => document.querySelector('#devices .chip[data-device="cli"] .nm')?.textContent === 'Build box · Terminal');
  assert.equal(await kindOn('Pocket'), 'phone');
  assert.equal(await a.page.$$eval('#devices .chip[data-device="cli"] .dev *', (els) => els.map((p) => p.getAttribute('class')).join(' ')), 'g-body g-prompt g-cursor');

  // Both leave at once: each chip powers down where it stood (not piled onto
  // the first one), keeps its whole name, and is gone a moment later.
  await a.page.evaluate(() => {
    window.left = [];
    new MutationObserver((list) => {
      for (const m of list) if (m.target.tagName === 'LI' && m.target.classList.contains('depart')) window.left.push({ at: m.target.style.left, name: m.target.querySelector('.nm').textContent, cut: m.target.querySelector('.nm').scrollWidth > m.target.querySelector('.nm').clientWidth + 1 });
    }).observe(document.getElementById('devices'), { subtree: true, attributes: true, attributeFilter: ['class'] });
    for (const peer of [...window.sharerare.mesh.peers.values()]) window.sharerare.mesh.removePeer(peer);
  });
  await a.page.waitForFunction(() => document.querySelectorAll('#devices li').length === 1, { timeout: 5_000 });
  const left = await a.page.evaluate(() => window.left);
  assert.equal(left.length, 2);
  assert.notEqual(left[0].at, left[1].at, 'each leaves from its own place');
  assert.deepEqual(left.map((x) => x.cut), [false, false], 'names are not cut short on the way out');
  assert.deepEqual([...a.errors], []);
});

test('the route line: the way to a linked device hop by hop, and dashes while bytes move', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);
  const hops = (d) => d.page.$$eval('#path .hop', (els) => els.map((e) => e.querySelector('.hop-name').textContent));
  const shown = (d, yes) => d.page.waitForFunction((want) => !document.getElementById('path').hidden === want, {}, yes);
  const pick = (d, name) => d.page.$$eval('#devices button.chip', (chips, n) => chips.find((c) => c.querySelector('.nm').textContent === n).click(), name);

  // One linked device: the route to it is on the page by itself.
  await Promise.all([shown(a, true), shown(b, true)]);
  assert.deepEqual(await hops(a), ['You', 'Local network', 'Phone']);
  assert.deepEqual(await hops(b), ['You', 'Local network', 'Laptop']);
  const rest = (d, hop) => d.page.$eval(`#path .hop.${hop} .tell-rest`, (e) => e.textContent);
  const data = (d, hop) => d.page.$eval(`#path .hop.${hop} .hop-data`, (e) => e.textContent);
  assert.match(await rest(a, 'mid'), /straight between this device and Phone over the local network/);
  // The time is a round trip the browser measured on the link.
  await a.page.waitForFunction(() => /^(<1|\d+) ms$/.test(document.querySelector('#path .path-rtt').textContent), { timeout: 15_000 });
  // Under each hop, what is known about it, and nothing made up: the network's
  // label, the protocol and the encryption the link itself reports.
  assert.match(await data(a, 'mid'), /^[A-HJ-NP-Z2-9]{4} · UDP · DTLS 1\.[23]$/);
  assert.match(await rest(a, 'mid'), /One round trip takes (<1|\d+) ms\. The link runs over UDP, encrypted with DTLS 1\.[23] \(TLS_[A-Z0-9_]+\)\.$/);
  // Each ring is a button with the rest behind it.
  await a.page.click('#path .hop.them .hop-node');
  await a.page.waitForFunction(() => document.querySelector('.tip.on')?.textContent.startsWith('Phone: computer.'));
  assert.equal(await a.page.$eval('#path .hop.them .hop-node', (e) => `${e.getAttribute('aria-label')} ${e.getAttribute('aria-expanded')}`), 'Phone: more true');
  await a.page.keyboard.press('Escape');
  await a.page.waitForFunction(() => !document.querySelector('.tip.on'));
  // It never covers or moves the page sideways.
  assert.equal(await a.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // Bytes move: dashes run out of the sender, and into the receiver. Then they stop.
  await drop(a, [{ name: 'film.bin', pattern: 24 * 1024 * 1024 }]);
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 1);
  await b.page.$eval('#nearby .row .actions .btn:not(.peek)', (button) => button.click());
  await Promise.all([
    a.page.waitForFunction(() => document.getElementById('path').matches('.tx:not(.rx)')),
    b.page.waitForFunction(() => document.getElementById('path').matches('.rx:not(.tx)')),
    // While they run, the middle hop gives the speed, the way the bytes go.
    a.page.waitForFunction(() => /^↑ [\d.]+ (B|KB|MB)\/s$/.test(document.querySelector('#path .hop.mid .hop-data').textContent)),
    b.page.waitForFunction(() => /^↓ [\d.]+ (B|KB|MB)\/s$/.test(document.querySelector('#path .hop.mid .hop-data').textContent)),
  ]);
  await waitForFile(path.join(b.dir, 'film.bin'), 24 * 1024 * 1024);
  await Promise.all([a, b].map((d) => d.page.waitForFunction(() => !document.getElementById('path').matches('.tx, .rx'))));
  // Then the line is back to what the link is, and each end says how much it has sent.
  await a.page.waitForFunction(() => /UDP/.test(document.querySelector('#path .hop.mid .hop-data').textContent));
  await a.page.waitForFunction(() => /Sent to Phone: 24 MB\.$/.test(document.querySelector('#path .hop.me .tell-rest').textContent));
  await b.page.waitForFunction(() => /Sent to you: 24 MB\.$/.test(document.querySelector('#path .hop.them .tell-rest').textContent));

  // A slow link: a file is queued in bursts (2 MB, then a wait while it
  // leaves). The dashes run for as long as bytes are leaving, not only at the
  // moment they are queued. Here one burst takes two seconds to leave.
  const leaving = await a.page.evaluate(async () => {
    const { mesh } = window.sharerare;
    const peer = [...mesh.peers.values()].find((p) => p.state === 'connected');
    const upload = { peerId: peer.id, channel: { bufferedAmount: 2_000_000 } };
    peer.tx += 2_000_000;
    mesh.uploads.add(upload);
    const seen = [];
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      upload.channel.bufferedAmount -= 100_000;
      if (i >= 3) seen.push(document.getElementById('path').matches('.tx:not(.rx)'));
    }
    mesh.uploads.delete(upload);
    return seen;
  });
  assert.ok(leaving.every(Boolean), `dashes stopped while bytes were still leaving: ${leaving.map(Number).join('')}`);
  await a.page.waitForFunction(() => !document.getElementById('path').matches('.tx, .rx'));

  // Two linked devices: a route is the way to one of them, so one has to be picked.
  const c = await device('Tablet');
  t.after(() => c.close().catch(() => {})); // closed below, unless something fails first
  await Promise.all([waitLinked(a, ['Phone', 'Tablet']), waitLinked(c, ['Laptop', 'Phone'])]);
  await shown(a, false);
  await pick(a, 'Tablet');
  await shown(a, true);
  assert.deepEqual(await hops(a), ['You', 'Local network', 'Tablet']);
  await pick(a, 'Phone');
  await a.page.waitForFunction(() => document.querySelector('#path .hop.them .hop-name')?.textContent === 'Phone');
  await pick(a, 'Phone');
  await shown(a, false);

  // A link that crosses the internet (the link says which): the edge of each network, and the internet between.
  await pick(a, 'Tablet');
  await shown(a, true);
  await a.page.evaluate(() => {
    const { mesh } = window.sharerare;
    [...mesh.peers.values()].find((p) => p.hello?.name === 'Tablet').route = 'internet';
    mesh.emit('peers');
  });
  await a.page.waitForFunction(() => document.querySelectorAll('#path .hop').length === 5);
  // Each network goes by its provider's name: this one's from the pairing service, the other from that device's hello.
  assert.deepEqual(await hops(a), ['You', 'local dev server', 'Internet', 'local dev server', 'Tablet']);
  assert.match(await rest(a, 'mid'), /across the internet/);
  // A network nobody named keeps plain words. An address is shown only where
  // the link reports one, and a public one is said to be visible to the other device.
  await a.page.evaluate(() => {
    const { mesh } = window.sharerare;
    const peer = [...mesh.peers.values()].find((p) => p.hello?.name === 'Tablet');
    mesh.measure = async () => null; // the link here is local: stand in for what it would report across the internet
    mesh.net = { ...mesh.net, via: null };
    peer.hello = { ...peer.hello, via: '', net: 'ZM4T' };
    peer.facts = {
      rtt: 81, protocol: 'UDP', tls: 'DTLS 1.3', cipher: 'TLS_AES_128_GCM_SHA256',
      local: { address: '83.24.117.206', port: 61022, public: true, behindNat: true, network: null },
      remote: { address: '2a00:f41:1c8a:22b0:d5a:6e1f:90aa:b3e4', port: 49152, public: true, behindNat: false, network: null },
    };
    mesh.emit('peers');
  });
  await a.page.waitForFunction(() => document.querySelector('#path .hop.edge .hop-name').textContent === 'Your network');
  assert.deepEqual(await hops(a), ['You', 'Your network', 'Internet', 'Their network', 'Tablet']);
  assert.deepEqual(await a.page.$$eval('#path .hop-data', (els) => els.map((e) => e.textContent)), ['', '83.24.117.206', 'UDP · DTLS 1.3', '2a00:f41:…:b3e4', '']);
  assert.match(await a.page.$$eval('#path .hop.edge .tell-rest', (els) => els[0].textContent), /Your public address on this link is 83\.24\.117\.206, port 61022\. Tablet can see it\.$/);
  assert.match(await a.page.$$eval('#path .hop.edge .tell-rest', (els) => els[1].textContent), /which the pairing service calls ZM4T\. Its public address on this link is 2a00:f41:1c8a:22b0:d5a:6e1f:90aa:b3e4, port 49152\.$/);
  assert.equal(await a.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // The device goes: so does the way to it.
  await c.close();
  await shown(a, true); // Phone is the only one linked again
  await a.page.waitForFunction(() => document.querySelector('#path .hop.them .hop-name')?.textContent === 'Phone');
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('a device that offers a public address is not dialled, and a link that left the network says nothing', { skip }, async (t) => {
  const { RTCPeerConnection } = await import('node-datachannel/polyfill');
  globalThis.RTCPeerConnection ??= RTCPeerConnection;
  const { Mesh } = await import('../public/js/mesh.js');
  const noCandidates = (sdp) => sdp.split(/\r?\n/).filter((l) => !l.startsWith('a=candidate:')).join('\r\n');
  // Someone in the same room who is not on this network: offers one public
  // address (TEST-NET-3 stands in for their host) and never dials ours.
  class Outsider extends Mesh {
    signalTo(peer, data) {
      if (data?.sdp?.sdp) data = { ...data, sdp: { ...data.sdp, sdp: noCandidates(data.sdp.sdp) } };
      if (data?.candidate) {
        const parts = data.candidate.candidate.split(' ');
        if (parts[2].toLowerCase() !== 'udp' || this.offered?.has(peer.id)) return;
        (this.offered ??= new Set()).add(peer.id);
        parts[4] = '203.0.113.9';
        data = { ...data, candidate: { ...data.candidate, candidate: parts.slice(0, 8).join(' ') } };
      }
      return super.signalTo(peer, data);
    }
    async onRtcSignal(peer, data) {
      if (data?.candidate) return;
      if (data?.sdp?.sdp) data = { ...data, sdp: { ...data.sdp, sdp: noCandidates(data.sdp.sdp) } };
      return super.onRtcSignal(peer, data);
    }
  }

  const a = await device('Laptop');
  await drop(a, [{ name: 'private.txt', text: 'not for strangers' }]);
  const outsider = new Outsider({ origin: dev.base, getHello: () => ({ name: 'Outsider' }), getShelf: () => [], getBlob: () => null });
  outsider.setRooms(['']);
  t.after(async () => {
    clearInterval(outsider.beat);
    for (const signal of outsider.signals.values()) signal.close();
    for (const peer of outsider.peers.values()) outsider.closePc(peer);
    await a.close();
  });

  // The page has the outsider's description and has been sent its address...
  await a.page.waitForFunction((id) => window.sharerare.mesh.peers.get(id)?.pc?.remoteDescription, { timeout: 10_000 }, outsider.id);
  for (let i = 0; i < 100 && !outsider.offered?.size; i++) await sleep(50);
  assert.equal(outsider.offered?.size, 1, 'the public address was offered');
  await sleep(1200);
  // ...and never took it: internet links are off, and this device isn't paired.
  const dialled = await a.page.evaluate(async (id) => {
    const stats = await window.sharerare.mesh.peers.get(id).pc.getStats();
    const out = [];
    stats.forEach((s) => { if (s.type === 'remote-candidate') out.push(s.address ?? s.ip ?? '?'); });
    return out;
  }, outsider.id);
  assert.deepEqual(dialled, [], 'nothing outside the local network is dialled');
  assert.notEqual(await a.page.evaluate((id) => window.sharerare.mesh.peers.get(id)?.state, outsider.id), 'connected');

  // Second line of defence: a link that did come up, but over a route that
  // left the network, is dropped before a name or a file list is sent.
  await a.page.evaluate(() => { window.sharerare.mesh.routeOf = async () => 'internet'; });
  const b = await device('Phone');
  t.after(() => b.close());
  await b.page.waitForFunction(() => window.sharerare.mesh.peers.size >= 1);
  await sleep(2500);
  assert.deepEqual(await linkedNames(a), []);
  const heard = await b.page.evaluate(() => [...window.sharerare.mesh.peers.values()].map((p) => [p.hello?.name ?? null, p.shelf.length]));
  assert.ok(heard.every(([name, files]) => name !== 'Laptop' && files === 0), `the phone learned nothing: ${JSON.stringify(heard)}`);
  assert.deepEqual(await rowNames(b, 'nearby'), []);

  // The same two on a local route link as always.
  await a.page.evaluate(() => { delete window.sharerare.mesh.routeOf; });
  await Promise.all([waitLinked(a, ['Phone'], 30_000), b.page.waitForFunction(() => document.querySelector('#nearby .row .name')?.textContent === 'private.txt', { timeout: 30_000 })]);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('a hidden device is reachable only through its pairing code', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);
  const code = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);

  // C is not visible on the network, but opens A's pairing link.
  const c = await device('Tablet', { hash: `#${code}`, storage: { 'sr-visible': '0' } });
  t.after(() => c.close());
  await Promise.all([waitLinked(c, ['Laptop']), waitLinked(a, ['Phone', 'Tablet'])]);
  await sleep(1500);
  assert.deepEqual(await linkedNames(b), ['Laptop'], 'B never sees the hidden device');
  assert.equal(await c.page.evaluate(() => location.hash), '', 'code is removed from the address bar');

  // A turns visibility off: B (network-only) is dropped, C (paired) stays.
  await a.page.click('#pair-btn');
  await a.page.waitForSelector('#pair:not([hidden])');
  assert.match(await a.page.$eval('#qr', (e) => e.innerHTML), /^<svg/);
  await a.page.waitForFunction((expected) => document.querySelector('#code').textContent === expected, {}, `${code.slice(0, 3)} ${code.slice(3)}`);
  await a.page.click('#visible');
  await Promise.all([waitLinked(a, ['Tablet']), waitLinked(b, [])]);
});

test('the pairing panel names the network; a device seen on another one is explained', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);

  await a.page.click('#pair-btn');
  await a.page.waitForSelector('#pair:not([hidden])');
  const label = await a.page.$eval('#net-id', (e) => e.textContent);
  assert.match(label, /^[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(await a.page.$eval('#net-line', (e) => e.hidden), false);
  assert.match(await a.page.$eval('#net-via', (e) => e.textContent), /local dev server/);
  // Nothing wrong with the network: the explanation waits behind (i).
  assert.equal(await a.page.$eval('#net-note', (e) => e.hidden), true);
  await a.page.click('#net-line .tell-more');
  assert.match(await a.page.$eval('.tip.on', (e) => e.textContent), /appear by themselves when it is the same on both/);
  assert.equal(await a.page.$eval('#pair', (e) => e.hidden), false);
  // (i) inside a switch's label explains the switch and leaves it alone; the label still belongs to the switch.
  await a.page.click('#pair .switch-row[for="wan"] .tell-more');
  assert.match(await a.page.$eval('.tip.on', (e) => e.textContent), /each side learns the other's public IP/);
  assert.equal(await a.page.$eval('#wan', (e) => e.checked), false);
  await a.page.keyboard.press('Escape');
  assert.equal(await a.page.$eval('.tip', (e) => e.classList.contains('on')), false);
  assert.equal(await a.page.$eval('#pair', (e) => e.hidden), false, 'Esc closed the tip, not the panel');
  assert.deepEqual(await a.page.$$eval('#pair .switch-row', (els) => els.map((e) => e.control?.id)), ['visible', 'wan']);
  assert.equal(await b.page.evaluate(() => window.sharerare.mesh.net.id), label, 'same network, same label');
  assert.equal(await a.page.$eval('#devices-hint', (e) => e.textContent), '');

  // The phone's signaling moves to another route (say, mobile data): the
  // direct link stays up, and the laptop explains why it wouldn't auto-appear.
  await b.page.evaluate(() => {
    const m = window.sharerare.mesh;
    m.net = { id: 'ZZZZ', family: 'IPv6', via: 'Some Mobile Carrier' };
    m.announce();
  });
  await a.page.waitForFunction(() => /Phone is on another network/.test(document.querySelector('#devices-hint').textContent), { timeout: 5000 });
  assert.deepEqual(await linkedNames(a), ['Phone']);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('sockets seen on two networks: the network room is redialled, then the panel says so', { skip }, async (t) => {
  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);

  // The phone's pairing-code socket reports another network than its
  // network-room socket (one went over mobile data, one over Wi-Fi).
  await b.page.evaluate(() => {
    const m = window.sharerare.mesh;
    const code = [...m.signals.keys()].find((room) => room);
    window.firstHomeSocket = m.signals.get('').ws;
    m.onSignalMessage(m.signals.get(code), { t: 'peers', peers: [], net: { id: 'ZZZZ', family: 'IPv4', via: 'Some Mobile Carrier' } });
  });
  assert.equal(await b.page.evaluate(() => window.sharerare.mesh.split), null, 'not reported before a redial was tried');
  await b.page.waitForFunction(() => window.sharerare.mesh.signals.get('').ws !== window.firstHomeSocket, { timeout: 5000 });
  // The redial lands on the same network again, twice, so it is reported.
  await b.page.waitForFunction(() => window.sharerare.mesh.split?.length === 2, { timeout: 10_000 });
  assert.equal(await b.page.evaluate(() => window.sharerare.mesh.netRedials), 2);
  await b.page.click('#pair-btn');
  await b.page.waitForSelector('#pair:not([hidden])');
  assert.equal(await b.page.$eval('#net-note', (e) => e.hidden), false, 'a problem is said out loud');
  assert.match(await b.page.$eval('#net-note', (e) => e.textContent), /two connections at once \(local dev server and Some Mobile Carrier\)/);
  // The direct link survived the redials.
  assert.deepEqual(await linkedNames(a), ['Phone']);
  assert.deepEqual(await linkedNames(b), ['Laptop']);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('pairing form rejects bad codes with a clear reason', { skip }, async (t) => {
  const a = await device('Laptop');
  t.after(() => a.close());
  await a.page.keyboard.press('i');
  await a.page.waitForSelector('#pair:not([hidden])');
  await a.page.type('#join-input', 'abc');
  await a.page.keyboard.press('Enter');
  assert.match(await a.page.$eval('#join-error', (e) => e.textContent), /6 letters and digits/);
  const own = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  await a.page.$eval('#join-input', (e) => { e.value = ''; });
  await a.page.type('#join-input', own);
  await a.page.keyboard.press('Enter');
  assert.match(await a.page.$eval('#join-error', (e) => e.textContent), /own code/);

  // The QR goes full screen and back; Esc puts it away, then closes the panel.
  await a.page.click('#qr');
  await a.page.waitForSelector('#qr-full:not([hidden]) svg');
  assert.equal(await a.page.$eval('#qr-full-code', (e) => e.textContent.replace(' ', '')), own);
  await a.page.keyboard.press('Escape');
  await a.page.waitForSelector('#qr-full[hidden]');
  assert.equal(await a.page.$eval('#pair', (e) => e.hidden), false, 'the panel stays');
  await a.page.click('#qr');
  await a.page.waitForSelector('#qr-full:not([hidden])');
  await a.page.mouse.click(10, 10);
  await a.page.waitForSelector('#qr-full[hidden]');
  assert.equal(await a.page.$eval('#pair', (e) => e.hidden), false, 'a tap on the full-screen QR is not a tap outside the panel');

  await a.page.keyboard.press('Escape');
  await a.page.waitForSelector('#pair[hidden]');
});

test('unreachable devices: hidden when only the network is shared, shown when paired', { skip }, async (t) => {
  // Signaling-only clients: announced like devices but never answering, which
  // is what a device on another network looks like (on mobile data, strangers
  // behind the same carrier address).
  const stranger = new WebSocket(`${dev.ws}/ws?peer=${'z'.repeat(24)}`);
  await new Promise((r) => { stranger.onopen = r; });
  t.after(() => stranger.close());

  const a = await device('Laptop');
  const b = await device('Phone');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([waitLinked(a, ['Phone']), waitLinked(b, ['Laptop'])]);
  assert.ok(await a.page.evaluate(() => window.sharerare.mesh.peers.has('z'.repeat(24))), 'the stranger is known');
  assert.equal(await a.page.$$eval('#devices li', (els) => els.length), 2, 'but not shown: you + Phone');
  await a.page.waitForFunction(() => window.sharerare.mesh.peers.get('z'.repeat(24))?.state === 'unreachable', { timeout: 20_000 });
  assert.equal(await a.page.$$eval('#devices li', (els) => els.length), 2);
  assert.equal(await a.page.$eval('#devices-hint', (e) => e.textContent), '', 'no warning about a stranger');
  assert.equal(await a.page.$eval('#bar-status', (e) => e.textContent), 'Linked to Phone');

  // Someone who opened our pairing code is expected: shown, amber, then red.
  const code = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  const paired = new WebSocket(`${dev.ws}/ws?peer=${'y'.repeat(24)}&room=${code}`);
  await new Promise((r) => { paired.onopen = r; });
  t.after(() => paired.close());
  await a.page.waitForFunction((id) => document.querySelector(`#devices li[data-key="${id}"] .led.wait`), {}, 'y'.repeat(24));
  await a.page.waitForFunction(() => document.querySelector('#devices .led.bad'), { timeout: 20_000 });
  // Paired and out of reach, with internet links off here: say so, and offer the switch.
  assert.match(await a.page.$eval('#devices-hint .tell-text', (e) => e.textContent), /^Can't reach .+$/);
  assert.equal(await a.page.$eval('#devices-hint .hint-action', (e) => e.textContent), 'Allow internet link');
  // Why is one tap away, and always there for screen readers.
  assert.match(await a.page.$eval('#devices-hint .tell-rest', (e) => e.textContent), /both have to allow it/);
  assert.equal(await a.page.$eval('.tip', (e) => e.classList.contains('on')), false);
  await a.page.click('#devices-hint .tell-more');
  assert.match(await a.page.$eval('.tip.on', (e) => e.textContent), /both have to allow it/);
  assert.equal(await a.page.$eval('#devices-hint .tell-more', (e) => e.getAttribute('aria-expanded')), 'true');
  await a.page.keyboard.press('Escape');
  assert.equal(await a.page.$eval('.tip', (e) => e.classList.contains('on')), false);
  assert.equal(await a.page.$eval('#devices-hint .tell-more', (e) => e.getAttribute('aria-expanded')), 'false');
  // The healthy link is untouched and still transfers.
  await drop(a, [{ name: 'still-works.txt', text: 'ok' }]);
  await b.page.waitForFunction(() => document.querySelector('#nearby .row .name')?.textContent === 'still-works.txt');

  paired.close();
  await a.page.waitForFunction(() => document.querySelectorAll('#devices li').length === 2 && !document.querySelector('#devices-hint').textContent);
});

test('paired devices on different networks tell each other what is missing; a stranger is told nothing', { skip }, async (t) => {
  // Two signaling-only clients: one behind the same address (a stranger), one
  // that opened our pairing code and says it is on another network.
  const listen = async (url) => {
    const socket = new WebSocket(url);
    const got = [];
    socket.onmessage = (e) => { const msg = JSON.parse(e.data); if (msg.t === 'signal') got.push(msg.data); };
    await new Promise((r) => { socket.onopen = r; });
    t.after(() => socket.close());
    return { socket, got, about: () => got.filter((d) => d.about).map((d) => d.about) };
  };
  const stranger = await listen(`${dev.ws}/ws?peer=${'z'.repeat(24)}`);
  const a = await device('Laptop');
  t.after(() => a.close());
  const me = await a.page.evaluate(() => window.sharerare.mesh.id);
  const code = await a.page.evaluate(() => localStorage.getItem('sr-code'));
  const phone = await listen(`${dev.ws}/ws?peer=${'y'.repeat(24)}&room=${code}`);
  const say = (from, about) => from.socket.send(JSON.stringify({ t: 'signal', to: me, data: { about } }));
  const hint = () => a.page.$eval('#devices-hint', (e) => e.querySelector('.tell-text')?.textContent ?? '');
  const hintIs = (re, timeout = 5000) => a.page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#devices-hint .tell-text')?.textContent ?? ''), { timeout }, re.source);

  // The page introduces itself to the paired device, before any link, and to nobody else.
  await a.page.waitForFunction(() => window.sharerare.mesh.peers.has('y'.repeat(24)) && window.sharerare.mesh.peers.has('z'.repeat(24)) && window.sharerare.mesh.net);
  for (let i = 0; i < 40 && !phone.about().length; i++) await sleep(50);
  assert.equal(phone.about()[0].wan, false);
  assert.match(phone.about()[0].net, /^[A-HJ-NP-Z2-9]{4}$/);

  // Another network, and internet links are off here: said at once, with the fix.
  say(phone, { wan: false, net: 'ZZZZ' });
  await hintIs(/is on another network$/);
  assert.equal(await a.page.$eval('#devices-hint .hint-action', (e) => e.textContent), 'Allow internet link');
  assert.doesNotMatch(await a.page.$eval('#nearby-empty', (e) => (e.hidden ? '' : e.textContent)), /Linking to/, 'it can not link as things stand');

  // One tap allows it here, the other side is told, and now it is their turn.
  await a.page.click('#devices-hint .hint-action');
  await hintIs(/^Waiting for .+ to allow internet links$/);
  assert.equal(await a.page.$eval('#wan', (e) => e.checked), true, 'the switch in the panel follows');
  for (let i = 0; i < 40 && !phone.about().some((x) => x.wan); i++) await sleep(50);
  assert.equal(phone.about().at(-1).wan, true);

  // They allow it too: it tries, and when no direct path exists it says so and keeps saying it.
  say(phone, { wan: true, net: 'ZZZZ' });
  await a.page.waitForFunction(() => !/Waiting for/.test(document.querySelector('#devices-hint').textContent));
  await hintIs(/over the internet · Retrying$/, 30_000);
  await sleep(1500);
  assert.match(await hint(), /over the internet · Retrying$/);

  // What a device says about itself is read only from a paired device, and only in the expected shape.
  say(stranger, { wan: true, net: 'ZZZZ' });
  say(phone, { wan: 'yes', net: '<b>x</b>' });
  await a.page.waitForFunction(() => window.sharerare.mesh.peers.get('y'.repeat(24)).about.wan === false);
  assert.deepEqual(await a.page.evaluate(() => [window.sharerare.mesh.peers.get('y'.repeat(24)).about, window.sharerare.mesh.peers.get('z'.repeat(24)).about ?? null]), [{ wan: false, net: null }, null]);
  assert.deepEqual(stranger.about(), [], 'the stranger was told nothing');
  assert.deepEqual(a.errors, []);
});


test('a blocked browser download never claims to be saved', { skip }, async (t) => {
  const a = await device('Source');
  const b = await device('Receiver');
  t.after(() => Promise.all([a.close(), b.close()]));
  const cdp = await b.page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId: b.context.id, eventsEnabled: true });
  const cancelled = new Promise((resolve) => cdp.on('Browser.downloadProgress', (e) => {
    if (e.state === 'canceled') resolve(e.receivedBytes);
  }));
  await drop(a, [{ name: 'blocked.bin', pattern: 12345 }]);
  await b.page.waitForSelector('#nearby .row .primary');
  await b.page.click('#nearby .row .primary');
  assert.equal(await cancelled, 0);
  assert.equal(await b.page.$eval('#nearby .meta', (e) => e.textContent), 'Requested');
  assert.doesNotMatch(await b.page.$eval('#log', (e) => e.textContent), /Saved|Downloaded/);
  assert.equal(existsSync(path.join(b.dir, 'blocked.bin')), false);
});

test('large remote files require a picker, including batch, ZIP and preview', { skip }, async (t) => {
  const a = await device('Source');
  const b = await device('Receiver');
  t.after(() => Promise.all([a.close(), b.close()]));
  await waitLinked(a, ['Receiver']);
  await a.page.evaluate(() => {
    for (const size of [512 * 1024 ** 2 + 1, 4500000000]) {
      const id = String(size);
      window.sharerare.shelf.set(id, { id, name: id + '.mp4', kind: 'file', size, addedAt: Date.now() });
    }
    window.sharerare.mesh.announce();
  });
  await b.page.waitForFunction(() => document.querySelectorAll('#nearby .row').length === 2);
  await b.page.evaluate(() => { window.showSaveFilePicker = undefined; });
  await b.page.click('#nearby .row .primary');
  await b.page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('desktop Chrome'));
  await b.page.click('#get-all');
  await b.page.click('#get-zip');
  assert.equal(await b.page.$('#nearby .peek'), null);
  assert.equal(await b.page.evaluate(() => window.sharerare.mesh.downloads.size), 0);
  assert.equal(await b.page.$('#nearby .saved'), null);
});

test('failed final write shows Retry and does not acknowledge a save', { skip }, async (t) => {
  const a = await device('Source');
  const b = await device('Receiver');
  t.after(() => Promise.all([a.close(), b.close()]));
  await drop(a, [{ name: 'retry.bin', pattern: 12345 }]);
  await b.page.waitForSelector('#nearby .row .primary');
  // Inject a failing sink for a small transfer to exercise the real UI and channel.
  await b.page.evaluate(() => {
    const { mesh } = window.sharerare;
    const [peer] = mesh.peers.values();
    mesh.download(peer.id, peer.shelf[0], { sink: {
      disk: true, async write() {}, async abort() { window.aborted = true; },
      close: () => new Promise((_, reject) => { window.failClose = () => reject(new Error('full')); }),
    } });
  });
  await b.page.waitForFunction(() => window.failClose && document.querySelector('#nearby .meta').textContent === 'Saving…');
  assert.equal(await a.page.evaluate(() => window.sharerare.mesh.uploads.size), 1);
  await b.page.evaluate(() => window.failClose());
  await b.page.waitForFunction(() => window.aborted && document.querySelector('#nearby .meta').textContent === 'Failed');
  assert.equal(await b.page.$eval('#nearby .actions button', (e) => e.textContent), 'Retry');
  await a.page.waitForFunction(() => window.sharerare.mesh.uploads.size === 0);
  assert.doesNotMatch(await a.page.$eval('#log', (e) => e.textContent), /received|saved|downloaded/);
  assert.equal(await b.page.$('#nearby .saved'), null);
  assert.equal(await b.page.$('#log .log-text'), null);
});
