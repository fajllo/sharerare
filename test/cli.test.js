// The command-line client: its helpers, CLI <-> CLI, and CLI <-> a real browser.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { startDev, sleep } from './helpers.js';
import { candidateAddress, filterSdp, fmtSize, freePath, isAllowedCandidate, isLanAddress, isLanCandidate, lanOnlySdp, looksBinary, safeName } from '../cli/lan.js';

const CLI = path.resolve('cli/sharerare.js');
const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p));
const tmp = mkdtempSync(path.join(tmpdir(), 'sharerare-cli-'));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
let dev;
const children = new Set();

before(async () => { dev = await startDev(8793); });
after(async () => {
  for (const child of children) child.kill('SIGKILL');
  await dev?.stop();
  rmSync(tmp, { recursive: true, force: true });
});

// Runs the CLI. `wait: false` returns the live process (for `send`).
function cli(args, { wait = true, cwd = tmp } = {}) {
  const child = spawn(process.execPath, [CLI, ...args, '--url', dev.base], { cwd });
  children.add(child);
  const result = { child, stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { result.stdout += d; });
  child.stderr.on('data', (d) => { result.stderr += d; });
  result.exited = new Promise((resolve) => child.on('exit', (code) => { children.delete(child); result.code = code; resolve(result); }));
  result.until = async (pattern, ms = 20_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (pattern.test(result.stderr) || pattern.test(result.stdout)) return;
      await sleep(50);
    }
    throw new Error(`timed out waiting for ${pattern}\nstderr: ${result.stderr}\nstdout: ${result.stdout}`);
  };
  result.stop = async () => { child.kill('SIGINT'); await result.exited; };
  return wait ? result.exited : result;
}

test('only local-network addresses are ever offered or accepted', () => {
  for (const a of ['192.168.1.7', '10.0.0.5', '172.16.0.1', '172.31.9.9', '169.254.3.4', 'fe80::1%en0', 'fd12:3456::1', '3f2a1c9e-1d2b-4c3d-8e9f-aabbccddeeff.local']) assert.equal(isLanAddress(a), true, a);
  for (const a of ['83.12.4.201', '172.32.0.1', '100.64.0.1', '2a02:a31a:e13f:5c00::1', '8.8.8.8', '127.0.0.1', '', null, 'example.com']) assert.equal(isLanAddress(a), false, String(a));

  const host = 'candidate:1 1 UDP 2122317823 192.168.68.114 53412 typ host';
  const publicV6 = 'candidate:2 1 UDP 2122317311 2a02:a31a:e13f:5c00:1c2d:3e4f:5a6b:7c8d 53412 typ host';
  const reflexive = 'candidate:3 1 UDP 1686052607 192.168.1.7 53412 typ srflx raddr 0.0.0.0 rport 0';
  assert.equal(candidateAddress(host), '192.168.68.114');
  assert.equal(candidateAddress('a=' + host), '192.168.68.114');
  assert.equal(candidateAddress('nonsense'), null);
  assert.equal(isLanCandidate(host), true);
  assert.equal(isLanCandidate(publicV6), false, 'a public IPv6 address would allow a link across the internet');
  assert.equal(isLanCandidate(reflexive), false);
  const sdp = ['v=0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', `a=${host}`, `a=${publicV6}`, 'a=end-of-candidates'].join('\r\n');
  assert.deepEqual(lanOnlySdp(sdp).split('\r\n'), ['v=0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', `a=${host}`, 'a=end-of-candidates']);
});

test('--internet lets a paired device use its public address, never a relay', () => {
  const host = 'candidate:1 1 UDP 2122317823 192.168.68.114 53412 typ host';
  const publicHost = 'candidate:2 1 UDP 2122317311 2a02:a31a:e13f:5c00::7 53412 typ host';
  const srflx = 'candidate:3 1 UDP 1686052607 203.0.113.7 53412 typ srflx raddr 192.168.68.114 rport 53412';
  const relay = 'candidate:4 1 UDP 41885439 198.51.100.9 3478 typ relay raddr 203.0.113.7 rport 53412';
  for (const [line, lan, internet] of [[host, true, true], [publicHost, false, true], [srflx, false, true], [relay, false, false]]) {
    assert.equal(isAllowedCandidate(line), lan, line);
    assert.equal(isAllowedCandidate(line, { internet: true }), internet, line);
  }
  const sdp = ['v=0', `a=${host}`, `a=${srflx}`, `a=${relay}`].join('\r\n');
  assert.deepEqual(filterSdp(sdp, { internet: true }).split('\r\n'), ['v=0', `a=${host}`, `a=${srflx}`]);
  assert.deepEqual(filterSdp(sdp).split('\r\n'), ['v=0', `a=${host}`]);
  assert.equal(looksBinary(new Uint8Array([104, 105, 0, 1])), true);
  assert.equal(looksBinary(new TextEncoder().encode('żółw\n')), false);
});

test('file names from other devices cannot escape the folder or overwrite', () => {
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('..\\..\\boot.ini'), 'boot.ini');
  assert.equal(safeName('.bashrc'), 'bashrc');
  assert.equal(safeName('a\u0000b\u001b[31m.txt'), 'ab[31m.txt');
  assert.equal(safeName(''), 'file');
  assert.equal(safeName('/'), 'file');
  assert.equal(safeName('Zażółć gęślą 🎬.pdf'), 'Zażółć gęślą 🎬.pdf');
  const taken = new Set([path.join('d', 'r.pdf'), path.join('d', 'r (1).pdf.part')]);
  assert.equal(freePath('d', 'r.pdf', (f) => taken.has(f)), path.join('d', 'r (2).pdf'));
  assert.equal(freePath('d', 'new.pdf', () => false), path.join('d', 'new.pdf'));
  assert.equal(fmtSize(0), '0 B');
  assert.equal(fmtSize(18 * 1024), '18 KB');
  assert.equal(fmtSize(1536 * 1024), '1.5 MB');
});

test('usage errors are explained and exit with code 2', async () => {
  assert.match((await cli([])).stdout, /Usage/);
  for (const [args, message] of [
    [['bogus'], /unknown command/],
    [['get'], /say which file, or use --all/],
    [['send'], /say what to share/],
    [['send', 'does-not-exist.bin'], /no such file/],
    [['ls', '--code', 'nope'], /pairing code does not look right/],
    [['ls', '--hidden'], /--hidden needs --code/],
  ]) {
    const r = await cli(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.stderr, message);
  }
});

test('CLI to CLI: send, ls, get by name, get --all; byte-exact, never overwriting', async (t) => {
  const src = path.join(tmp, 'src');
  const dst = path.join(tmp, 'dst');
  mkdirSync(src); mkdirSync(dst);
  const big = path.join(src, 'Zażółć raport.bin');
  writeFileSync(big, randomBytes(6 * 1024 * 1024 + 17));
  writeFileSync(path.join(src, 'notes.txt'), 'pchnąć w tę łódź jeża');

  const sender = cli(['send', big, path.join(src, 'notes.txt'), '--name', 'Sender'], { wait: false });
  t.after(() => sender.stop());
  await sender.until(/Sharing 2 files \(.*\) as "Sender"/);

  const listed = await cli(['ls', '--json', '--name', 'Lister']);
  assert.equal(listed.code, 0, listed.stderr);
  const json = JSON.parse(listed.stdout);
  assert.match(json.network.id, /^[A-HJ-NP-Z2-9]{4}$/);
  assert.deepEqual(json.devices.map((d) => [d.name, d.state]), [['Sender', 'connected']]);
  assert.deepEqual(json.items.map((i) => [i.name, i.size, i.device]).sort(), [['Zażółć raport.bin', 6 * 1024 * 1024 + 17, 'Sender'], ['notes.txt', 28, 'Sender']].sort());
  assert.match((await cli(['ls', '--name', 'Lister'])).stdout, /● Sender\s+2 shared[\s\S]*Zażółć raport\.bin\s+6 MB\s+Sender/);

  const got = await cli(['get', 'raport', '-o', dst, '--name', 'Getter']);
  assert.equal(got.code, 0, got.stderr);
  assert.match(got.stderr, /✓ .*Zażółć raport\.bin\s+6 MB\s+from Sender/);
  assert.equal(sha(path.join(dst, 'Zażółć raport.bin')), sha(big));
  // Two terminals: the bytes went over the TLS fast path (cli/fast.js).
  await sender.until(/✓ Getter got Zażółć raport\.bin \(6 MB, over TLS\)/);

  // --webrtc-only keeps them on the data channel, byte-exact too.
  const slow = mkdtempSync(path.join(tmp, 'slow-'));
  const viaRtc = await cli(['get', 'raport', '-o', slow, '--name', 'Slow', '--webrtc-only']);
  assert.equal(viaRtc.code, 0, viaRtc.stderr);
  assert.equal(sha(path.join(slow, 'Zażółć raport.bin')), sha(big));
  await sender.until(/✓ Slow got Zażółć raport\.bin \(6 MB\)\n/);

  // --all fetches both; the file that is already there is kept, not overwritten.
  const all = await cli(['get', '--all', '--from', 'send', '-o', dst, '--name', 'Getter']);
  assert.equal(all.code, 0, all.stderr);
  assert.deepEqual(readdirSync(dst).sort(), ['Zażółć raport (1).bin', 'Zażółć raport.bin', 'notes.txt']);
  assert.equal(sha(path.join(dst, 'Zażółć raport (1).bin')), sha(big));
  assert.equal(readFileSync(path.join(dst, 'notes.txt'), 'utf8'), 'pchnąć w tę łódź jeża');

  const missing = await cli(['get', 'no-such-thing', '-o', dst]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No shared file matches "no-such-thing"/);
  const vague = await cli(['get', 'o', '-o', dst]);
  assert.equal(vague.code, 2);
  assert.match(vague.stderr, /matches 2 files/);
  assert.equal(readdirSync(dst).filter((f) => f.endsWith('.part')).length, 0, 'no partial files left behind');
});

test('default name is the computer name plus "Terminal", never an IP address', async (t) => {
  const sender = cli(['note', 'name check', '--pair', '--hidden'], { wait: false });
  t.after(() => sender.stop());
  await sender.until(/Code {2}([A-HJ-NP-Z2-9]{3}) ([A-HJ-NP-Z2-9]{3})/);
  const name = sender.stderr.match(/Sharing a note as "([^"]+)"/)[1];
  assert.match(name, / · Terminal$/);
  assert.doesNotMatch(name, /^\d+\.\d+\.\d+\.\d+/);
  const code = sender.stderr.match(/Code {2}([A-HJ-NP-Z2-9]{3}) ([A-HJ-NP-Z2-9]{3})/).slice(1).join('');
  const listed = JSON.parse((await cli(['ls', '--json', '--code', code, '--hidden', '--name', 'Reader'])).stdout);
  assert.deepEqual(listed.devices.map((d) => d.name), [name]);
  await sender.stop();
  await sender.until(/./); // flushed
});

test('pair from the terminal; share a note; cat; get --all --zip', async (t) => {
  const dir = path.join(tmp, 'pair');
  const out = path.join(dir, 'out');
  mkdirSync(out, { recursive: true });
  const notes = path.join(dir, 'notes.md');
  const photo = path.join(dir, 'photo.bin');
  writeFileSync(notes, 'hello from the terminal\nżółw\n');
  writeFileSync(photo, randomBytes(400_000));

  // A hidden sender that can only be reached through the code it shows.
  const sender = cli(['send', notes, photo, '--pair', '--hidden', '--name', 'Sender'], { wait: false });
  t.after(() => sender.stop());
  await sender.until(/Code {2}[A-HJ-NP-Z2-9]{3} [A-HJ-NP-Z2-9]{3}/);
  const code = sender.stderr.match(/Code {2}([A-HJ-NP-Z2-9]{3}) ([A-HJ-NP-Z2-9]{3})/).slice(1).join('');
  assert.match(sender.stderr, new RegExp(`Link {2}${dev.base.replace(/[.]/g, '\\.')}/#${code}`));
  assert.match(sender.stderr, /[█▀▄]{20}/, 'a QR code is drawn');
  assert.match(sender.stderr, /hidden from the network/);

  // Not visible on the network...
  const blind = JSON.parse((await cli(['ls', '--json', '--wait', '3', '--name', 'Blind'])).stdout);
  assert.ok(!blind.devices.some((d) => d.name === 'Sender'));

  // ...but reachable through its code. A note joins in too.
  const noter = cli(['note', 'https://example.com/plan', '--code', code, '--hidden', '--name', 'Noter'], { wait: false });
  t.after(() => noter.stop());
  await noter.until(/Sharing a note/);
  const listed = await cli(['ls', '--code', code, '--hidden', '--name', 'Reader']);
  assert.match(listed.stdout, /https:\/\/example\.com\/plan\s+note\s+Noter/);
  assert.match(listed.stdout, /notes\.md\s+\d+ B\s+Sender/);

  const catted = await cli(['cat', 'notes.md', '--code', code, '--hidden', '--name', 'Reader']);
  assert.equal(catted.code, 0, catted.stderr);
  assert.equal(catted.stdout, 'hello from the terminal\nżółw\n');
  const catNote = await cli(['cat', 'example.com', '--code', code, '--hidden', '--name', 'Reader']);
  assert.equal(catNote.stdout, 'https://example.com/plan\n');
  await sender.until(/✓ Reader got notes\.md/);

  const zipped = await cli(['get', '--all', '--zip', 'all.zip', '--code', code, '--hidden', '--name', 'Reader', '-o', out]);
  assert.equal(zipped.code, 0, zipped.stderr);
  assert.match(zipped.stderr, /✓ .*all\.zip {2}2 files/);
  assert.deepEqual(readdirSync(out), ['all.zip'], 'just the archive; notes stay out of it');
  const py = 'import sys,zipfile,hashlib,json\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({"bad":z.testzip(),"files":sorted([i.filename,hashlib.sha256(z.read(i)).hexdigest()] for i in z.infolist())}))';
  const { execFileSync } = await import('node:child_process');
  const result = JSON.parse(execFileSync('python3', ['-I', '-c', py, path.join(out, 'all.zip')], { encoding: 'utf8' }));
  assert.equal(result.bad, null);
  assert.deepEqual(result.files, [['notes.md', sha(notes)], ['photo.bin', sha(photo)]], 'one device: no folders');
});

test('folders: shared with their structure, downloaded into the same folders, zipped with them', async (t) => {
  const root = path.join(tmp, 'folders');
  const holiday = path.join(root, 'Holiday');
  mkdirSync(path.join(holiday, 'day 2'), { recursive: true });
  writeFileSync(path.join(holiday, 'a.jpg'), randomBytes(50_000));
  writeFileSync(path.join(holiday, 'day 2', 'b.txt'), 'day two');
  writeFileSync(path.join(holiday, '.DS_Store'), 'hidden');
  writeFileSync(path.join(root, 'loose.pdf'), randomBytes(1000));

  const sender = cli(['send', holiday, path.join(root, 'loose.pdf'), '--pair', '--hidden', '--name', 'Folders'], { wait: false });
  t.after(() => sender.stop());
  await sender.until(/Code {2}[A-HJ-NP-Z2-9]{3} [A-HJ-NP-Z2-9]{3}/);
  assert.match(sender.stderr, /Sharing 3 files/);
  const code = sender.stderr.match(/Code {2}([A-HJ-NP-Z2-9]{3}) ([A-HJ-NP-Z2-9]{3})/).slice(1).join('');
  const as = ['--code', code, '--hidden', '--name', 'Reader'];

  const listed = await cli(['ls', ...as]);
  assert.match(listed.stdout, /Holiday\/a\.jpg/);
  assert.match(listed.stdout, /Holiday\/day 2\/b\.txt/);
  assert.doesNotMatch(listed.stdout, /DS_Store/, 'hidden files stay out');

  const out = path.join(root, 'out');
  mkdirSync(out);
  const got = await cli(['get', '--all', '-o', out, ...as]);
  assert.equal(got.code, 0, got.stderr);
  assert.equal(readFileSync(path.join(out, 'Holiday', 'day 2', 'b.txt'), 'utf8'), 'day two');
  assert.equal(sha(path.join(out, 'Holiday', 'a.jpg')), sha(path.join(holiday, 'a.jpg')));
  assert.ok(existsSync(path.join(out, 'loose.pdf')));

  // By path; and into a .zip with the folders.
  const one = await cli(['cat', 'day 2/b.txt', ...as]);
  assert.equal(one.stdout, 'day two');
  const zipped = await cli(['get', '--all', '--zip', 'h.zip', '-o', out, ...as]);
  assert.equal(zipped.code, 0, zipped.stderr);
  const py = 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint("\\n".join(sorted(i.filename for i in z.infolist())))';
  const { execFileSync } = await import('node:child_process');
  assert.deepEqual(execFileSync('python3', ['-I', '-c', py, path.join(out, 'h.zip')], { encoding: 'utf8' }).trim().split('\n'), ['Holiday/a.jpg', 'Holiday/day 2/b.txt', 'loose.pdf']);

  // Without a terminal, a bare "get" still explains itself instead of hanging.
  const bare = await cli(['get', ...as]);
  assert.equal(bare.code, 2);
  assert.match(bare.stderr, /say which file, or use --all/);
});

test('CLI and a real browser share files both ways', { skip: CHROME ? false : 'Chrome not found (set CHROME_PATH)' }, async (t) => {
  // Chrome runs with its default settings here: it hides its local address
  // behind an mDNS name, and the link still forms because the CLI offers a
  // plain local address the browser can reach.
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'] });
  t.after(() => browser.close());
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const dl = path.join(tmp, 'browser-downloads');
  await (await page.createCDPSession()).send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl, browserContextId: context.id });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.evaluateOnNewDocument(() => localStorage.setItem('sr-name', 'Browser'));
  await page.goto(dev.base);

  // Browser -> CLI
  const fromBrowser = randomBytes(3 * 1024 * 1024 + 5);
  await page.evaluate((bytes) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'from-browser.bin'));
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [...fromBrowser]);
  const out = path.join(tmp, 'from-browser');
  mkdirSync(out);
  const got = await cli(['get', 'from-browser.bin', '-o', out, '--name', 'Terminal']);
  assert.equal(got.code, 0, got.stderr);
  assert.equal(createHash('sha256').update(readFileSync(path.join(out, 'from-browser.bin'))).digest('hex'), createHash('sha256').update(fromBrowser).digest('hex'));

  // A phone scans the terminal's QR: the browser opens the link and pairs.
  const paired = cli(['send', path.join(out, 'from-browser.bin'), '--pair', '--hidden', '--name', 'Desk'], { wait: false });
  t.after(() => paired.stop());
  await paired.until(/Link {2}\S+#[A-HJ-NP-Z2-9]{6}/);
  const link = paired.stderr.match(/Link {2}(\S+#[A-HJ-NP-Z2-9]{6})/)[1];
  const phone = await (await browser.createBrowserContext()).newPage();
  await phone.evaluateOnNewDocument(() => { localStorage.setItem('sr-name', 'Phone'); localStorage.setItem('sr-visible', '0'); });
  await phone.goto(link);
  await phone.waitForFunction(() => [...document.querySelectorAll('#nearby .row .from-name')].some((n) => n.textContent === 'Desk'), { timeout: 20_000 });
  await paired.until(/● Phone linked/);
  await paired.stop();

  // A folder from the terminal shows its folder on each row in the browser.
  const album = path.join(tmp, 'Album');
  mkdirSync(path.join(album, 'raw'), { recursive: true });
  writeFileSync(path.join(album, 'raw', 'x.raw'), randomBytes(2000));
  const folder = cli(['send', album, '--pair', '--hidden', '--name', 'Desk'], { wait: false });
  t.after(() => folder.stop());
  await folder.until(/Link {2}\S+#[A-HJ-NP-Z2-9]{6}/);
  assert.match(folder.stderr, /Sharing the folder Album \(1 file/);
  const folderLink = folder.stderr.match(/Link {2}(\S+#[A-HJ-NP-Z2-9]{6})/)[1];
  const viewer = await (await browser.createBrowserContext()).newPage();
  await viewer.evaluateOnNewDocument(() => { localStorage.setItem('sr-name', 'Viewer'); localStorage.setItem('sr-visible', '0'); });
  await viewer.goto(folderLink);
  await viewer.waitForFunction(() => document.querySelector('#nearby .row .name .dir')?.textContent === 'Album/raw/', { timeout: 20_000 });
  assert.equal(await viewer.$eval('#nearby .row .name', (e) => e.textContent), 'Album/raw/x.raw');
  await folder.stop();

  // CLI -> browser
  const file = path.join(tmp, 'from-terminal.bin');
  writeFileSync(file, randomBytes(2 * 1024 * 1024 + 9));
  const sender = cli(['send', file, '--name', 'Terminal'], { wait: false });
  t.after(() => sender.stop());
  await page.waitForFunction(() => [...document.querySelectorAll('#nearby .row .name')].some((n) => n.textContent === 'from-terminal.bin'), { timeout: 20_000 });
  assert.equal(await page.$eval('#nearby .row .from-name', (e) => e.textContent), 'Terminal');
  await sender.until(/● Browser linked/);
  await page.click('#nearby .row .actions .btn');
  const saved = path.join(dl, 'from-terminal.bin');
  for (let i = 0; i < 200 && !(existsSync(saved) && readFileSync(saved).length === 2 * 1024 * 1024 + 9); i++) await sleep(100);
  assert.equal(sha(saved), sha(file));
  await sender.until(/✓ Browser got from-terminal\.bin \([^)]*\)\n/); // a browser never gets the TLS path
  assert.doesNotMatch(sender.stderr, /Browser got .*over TLS/);
  assert.deepEqual(errors, []);
});

test('names, file names and notes from another device cannot drive the terminal', async (t) => {
  const { RTCPeerConnection } = await import('node-datachannel/polyfill');
  globalThis.RTCPeerConnection ??= RTCPeerConnection;
  const { Mesh } = await import('../public/js/mesh.js');
  // A device that speaks the protocol but sends what it likes.
  const ESC = '\x1b';
  const now = Date.now();
  const mallory = new Mesh({
    origin: dev.base,
    getHello: () => ({ name: `Mallory${ESC}]0;PWNED\x07${ESC}[2K\rFAKE`, device: `cli${ESC}[31m` }),
    getShelf: () => [
      { id: 'evilfile0001', name: `in${ESC}[2Jvoice.txt`, dir: `do${ESC}[1Acs`, size: 4, type: 'text/plain', kind: 'file', addedAt: now },
      { id: 'evilnote0001', name: 'note.txt', size: 5, type: 'text/plain', kind: 'text', text: `first${ESC}]52;c;ZXZpbA==\x07\rline\n\tsecond`, addedAt: now - 1 },
    ],
    getBlob: () => new Blob(['data']),
  });
  mallory.setRooms(['']);
  t.after(() => {
    clearInterval(mallory.beat);
    for (const signal of mallory.signals.values()) signal.close();
    for (const peer of mallory.peers.values()) mallory.closePc(peer);
  });

  const control = /[\x00-\x09\x0b-\x1f\x7f\x9b]/; // anything but a line break
  const listed = await cli(['ls', '--name', 'Victim']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /Mallory\]0;PWNED\[2KFAKE/, 'the name is shown, as plain characters');
  assert.match(listed.stdout, /do\[1Acs\/in\[2Jvoice\.txt/);
  assert.doesNotMatch(listed.stdout + listed.stderr, control);

  const note = await cli(['cat', 'evilnote0001', '--name', 'Victim']);
  assert.equal(note.code, 0, note.stderr);
  assert.equal(note.stdout, 'first]52;c;ZXZpbA==line\n\tsecond\n', 'a note keeps its lines and tabs only');

  const out = mkdtempSync(path.join(tmp, 'evil-'));
  const got = await cli(['get', 'evilfile0001', '-o', out, '--name', 'Victim']);
  assert.equal(got.code, 0, got.stderr);
  assert.doesNotMatch(got.stdout + got.stderr.replace(/\t/g, ''), control);
  assert.equal(readFileSync(path.join(out, 'do[1Acs', 'in[2Jvoice.txt'), 'utf8'), 'data');
});

test('Ctrl+C in the middle of a download leaves no half file, and says so', async () => {
  const big = path.join(tmp, 'slow.bin');
  writeFileSync(big, randomBytes(160 * 1024 * 1024));
  const sender = cli(['send', big, '--name', 'Source'], { wait: false });
  await sender.until(/Sharing slow\.bin/);
  const out = mkdtempSync(path.join(tmp, 'quit-'));
  // WebRTC only: slow enough that the file is still arriving when Ctrl+C lands.
  const getter = cli(['get', 'slow.bin', '-o', out, '--name', 'Quitter', '--webrtc-only'], { wait: false });
  const part = path.join(out, 'slow.bin.part');
  for (let i = 0; i < 600 && !existsSync(part); i++) await sleep(25);
  assert.ok(existsSync(part), 'the download started');
  await sleep(200);
  getter.child.kill('SIGINT');
  await getter.exited;
  assert.equal(getter.code, 130, getter.stderr);
  assert.deepEqual(readdirSync(out), [], 'no .part and no half file');
  assert.match(getter.stderr, /Stopped\. slow\.bin was not saved\./);
  assert.doesNotMatch(getter.stderr, /disconnected|✓/);
  // The sender names who stopped, even though that device is gone by now.
  await sender.until(/✗ Quitter stopped downloading slow\.bin/);
  assert.doesNotMatch(sender.stderr, /New device stopped/);
  await sender.stop();
  rmSync(big);
});
