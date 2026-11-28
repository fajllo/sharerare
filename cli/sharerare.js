#!/usr/bin/env node
// Sharerare from the terminal. This is a peer like any browser tab: it joins
// the same pairing rooms and speaks the same protocol (it runs the very same
// public/js/mesh.js), so files travel directly between devices. Nothing is
// uploaded.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';
import { RTCPeerConnection } from 'node-datachannel/polyfill';
import { FastPath } from './fast.js';
import { filterSdp, fmtSize, freePath, isAllowedCandidate, looksBinary, safeName, typeOf } from './lan.js';
import { buildRows, initialState, press, render, selectedEntries, withRows } from './picker.js';

globalThis.RTCPeerConnection = RTCPeerConnection;
const { Mesh, cleanDir, cleanLabel, isCode, randomCode, randomId } = await import('../public/js/mesh.js');
const { buildZip, cleanSegment, crc32: crc32js, uniquePath } = await import('../public/js/zip.js');
// Node's own CRC-32 (22.2+) is ~10x faster than the portable one, which would
// otherwise cap the fast path at ~330 MB/s. Same result either way.
const crc32 = zlib.crc32 ?? crc32js;
const { renderUnicodeCompact } = await import('../public/vendor/uqr.js');

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `Sharerare: send files between devices on the same network.

Usage
  sharerare send <file|folder...>   Share files or whole folders until Ctrl+C
  sharerare note <text...>          Share a note or a link (or pipe text in)
  sharerare ls                      List nearby devices and what they share
  sharerare get                     Pick what to download from a list
  sharerare get <name...>           Download files by name (or part of it)
  sharerare get --all [--zip]       Download everything, optionally as one .zip
  sharerare cat <name>              Print a shared file or note to the terminal

Pairing (when a device doesn't appear by itself)
  --pair              send/note: show a QR code and a code to pair a phone or
                      another computer with this terminal
  --code <CODE>       Join another device's code (from its "Pair a device")
  --hidden            Don't appear on the network; only paired devices see you
  --internet          Allow a direct link over the internet with paired devices
                      that allow it too (each side learns the other's public IP)

Speed (between two terminals)
  Files go over a direct TLS socket instead of WebRTC, many times faster. The
  key for it is made per file and sent inside the encrypted WebRTC link. If
  the socket can't connect, WebRTC is used as before.
  --port <port>       get: port to listen on for it (default: any free port),
                      for a firewall rule
  --webrtc-only       Always use WebRTC

Other options
  --from <device>     get/cat: only from this device (name or part of it)
  -o, --out <dir>     get: folder to save into (default: current folder)
  --zip [name]        get: save everything as one .zip
  --name <name>       How this device appears to others (default: host name)
  --url <url>         Sharerare site to pair through
                      (default: $SHARERARE_URL or https://sharerare.fsdrlabs.tech)
  --wait <seconds>    How long to look for devices (default: 15)
  --json              ls: machine-readable output
  -v, --version       Print the version
  -h, --help          Show this help

Files travel directly between the devices, never through a server.`;

// A native client sees every address of this machine, including public ones,
// so it filters what it offers and accepts: local addresses only, unless
// --internet is on and the other device is paired.
class CliMesh extends Mesh {
  filterFor(peer) {
    return { internet: this.wan && this.paired(peer) };
  }

  signalTo(peer, data) {
    const options = this.filterFor(peer);
    if (data?.candidate && !isAllowedCandidate(data.candidate.candidate, options)) return;
    if (data?.sdp?.sdp) data = { ...data, sdp: { ...data.sdp, sdp: filterSdp(data.sdp.sdp, options) } };
    return super.signalTo(peer, data);
  }

  async onRtcSignal(peer, data) {
    const options = this.filterFor(peer);
    if (data?.candidate && !isAllowedCandidate(data.candidate.candidate, options)) return;
    if (data?.sdp?.sdp) data = { ...data, sdp: { ...data.sdp, sdp: filterSdp(data.sdp.sdp, options) } };
    return super.onRtcSignal(peer, data);
  }

  // File bytes between two terminals go over a TLS socket (cli/fast.js).
  fastOffer(peer, d) { return this.fast ? this.fast.offer(peer, d) : null; }
  fastServe(peer, upload, blob, offer) { return this.fast ? this.fast.serve(peer, upload, blob, offer) : false; }
}

let logLink = (text) => process.stderr.write(`${text}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Chunks are ArrayBuffers from WebRTC and Buffers from the fast path.
const asBytes = (chunk) => (chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk);
const err = (text) => process.stderr.write(`${text}\n`);
const out = (text) => process.stdout.write(`${text}\n`);
const tty = process.stderr.isTTY;
const peerName = (peer) => peer?.hello?.name || 'New device';
const shortPath = (file) => {
  const rel = path.relative(process.cwd(), file);
  return rel && !rel.startsWith('..') ? rel : file;
};

function fail(message, code = 1) {
  err(`sharerare: ${message}`);
  process.exit(code);
}

// --zip takes an optional name: "--zip" alone, or "--zip photos.zip".
const argv = process.argv.slice(2);
const zipAt = argv.indexOf('--zip');
let zipName = null;
if (zipAt >= 0) {
  const next = argv[zipAt + 1];
  zipName = next && !next.startsWith('-') && /\.zip$/i.test(next) ? next : '';
  argv.splice(zipAt, zipName ? 2 : 1);
}

let args;
try {
  args = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      from: { type: 'string' }, out: { type: 'string', short: 'o' }, code: { type: 'string' },
      hidden: { type: 'boolean' }, pair: { type: 'boolean' }, internet: { type: 'boolean' },
      name: { type: 'string' }, url: { type: 'string' }, wait: { type: 'string' },
      port: { type: 'string' }, 'webrtc-only': { type: 'boolean' },
      json: { type: 'boolean' }, all: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
} catch (e) {
  fail(`${e.message}\nRun "sharerare --help" for usage.`, 2);
}
const { values: opt, positionals } = args;
const [command, ...rest] = positionals;
if (opt.version) { out(VERSION); process.exit(0); }
if (opt.help || !command) { out(HELP); process.exit(command || opt.help ? 0 : 2); }
const COMMANDS = ['send', 'note', 'ls', 'get', 'cat'];
if (!COMMANDS.includes(command)) fail(`unknown command "${command}". Run "sharerare --help".`, 2);

let origin;
try { origin = new URL(opt.url || process.env.SHARERARE_URL || 'https://sharerare.fsdrlabs.tech').origin; } catch { fail('--url is not a valid address', 2); }
const code = opt.code ? opt.code.replace(/[\s-]/g, '').toUpperCase() : null;
if (code && !isCode(code)) fail('that pairing code does not look right. Codes have 6 letters and digits, like K7M 2QX.', 2);
if (opt.pair && !['send', 'note'].includes(command)) fail('--pair works with send and note, which stay open long enough to be scanned. Use --code to join another device.', 2);
if (opt.hidden && !code && !opt.pair) fail('--hidden needs --code or --pair, otherwise no device could find this one.', 2);
if (zipName !== null && command !== 'get') fail('--zip works with get.', 2);
const waitMs = Math.max(2, Number(opt.wait) || 15) * 1000;
const fastPort = opt.port === undefined ? 0 : Number(opt.port);
if (!Number.isInteger(fastPort) || fastPort < 0 || fastPort > 65535) fail('--port must be a number from 1 to 65535.', 2);
if (opt.port !== undefined && opt['webrtc-only']) fail('--port and --webrtc-only don\'t go together.', 2);
const myName = cleanLabel(opt.name || defaultName(), 40) || 'Terminal';

// The name people know this computer by, plus "Terminal" so it can be told
// apart from a browser tab on the same machine. The host name alone can be an
// IP address (macOS sets it from the network when none is configured).
function defaultName() {
  let name = '';
  try {
    if (process.platform === 'darwin') name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    else if (process.platform === 'win32') name = process.env.COMPUTERNAME || '';
  } catch {}
  if (!name) name = os.hostname().replace(/\.(local|lan|home)$/i, '');
  const looksLikeAddress = /^[\d.]+$|^[0-9a-f:]+$/i.test(name) || /^localhost$/i.test(name);
  if (!name || looksLikeAddress) name = { darwin: 'Mac', win32: 'Windows PC', linux: 'Linux' }[process.platform] || 'Computer';
  return `${name.slice(0, 28)} · Terminal`;
}
const myCode = opt.pair ? randomCode() : null;

// ---------- the mesh ----------

const shelf = new Map(); // id -> { meta, blob }
const mesh = new CliMesh({
  origin,
  getHello: () => ({ name: myName, device: 'cli', ...(opt['webrtc-only'] ? {} : { tcp: 1 }) }),
  getShelf: () => [...shelf.values()].map((entry) => entry.meta),
  getBlob: (id) => shelf.get(id)?.blob ?? null,
});
mesh.wan = Boolean(opt.internet);
if (!opt['webrtc-only']) mesh.fast = new FastPath(mesh, { port: fastPort });

async function start() {
  mesh.setRooms([...(opt.hidden ? [] : ['']), ...(code ? [code] : []), ...(myCode ? [myCode] : [])]);
  const deadline = Date.now() + 10_000;
  while (![...mesh.signals.values()].every((s) => s.listed)) {
    if (Date.now() > deadline) fail(`can't reach ${origin}. Check the internet connection (it is only needed to pair; files stay local).`);
    await sleep(50);
  }
}

// Wait until every device we were told about is linked (and has sent its
// list) or has been given up on. Strangers that only share our public address
// and never link don't hold us up for long.
async function settle() {
  const deadline = Date.now() + waitMs;
  await sleep(300); // devices that join a moment after us
  for (;;) {
    const peers = [...mesh.peers.values()];
    const pending = peers.filter((p) => p.state === 'connecting' || (p.state === 'connected' && !p.synced));
    if (!pending.length || Date.now() > deadline) return peers.filter((p) => p.state === 'connected' || p.linked || mesh.paired(p));
    await sleep(100);
  }
}

function stop(exitCode = 0) {
  mesh.broadcast({ t: 'bye' });
  for (const signal of mesh.signals.values()) signal.close();
  setTimeout(() => process.exit(exitCode), 150);
}

const where = () => (mesh.net ? ` on network ${mesh.net.id}${mesh.net.via ? ` (${mesh.net.via})` : ''}` : '');

function entries(peers) {
  const list = [];
  for (const peer of peers) {
    if (peer.state !== 'connected') continue;
    for (const item of peer.shelf) list.push({ peer, item });
  }
  list.sort((a, b) => b.item.addedAt - a.item.addedAt || a.item.name.localeCompare(b.item.name));
  if (!opt.from) return list;
  const q = opt.from.toLowerCase();
  return list.filter(({ peer }) => peerName(peer).toLowerCase().includes(q));
}

function explainNobody(peers) {
  if (!peers.length) {
    err(`No devices found${where()}.`);
    err('Open Sharerare on another device on the same network, or pass --code with the code from its "Pair a device" panel.');
  } else if (!peers.some((p) => p.state === 'connected')) {
    err(`Found ${peers.length === 1 ? 'a device' : `${peers.length} devices`} but could not link directly. Both sides must be on the same network (guest Wi-Fi often blocks this).`);
  }
}

async function nearby() {
  await start();
  const peers = await settle();
  const list = entries(peers);
  if (!list.length) {
    explainNobody(peers);
    if (peers.some((p) => p.state === 'connected')) err(opt.from ? `Nothing is shared by a device matching "${opt.from}".` : 'Nothing is shared right now.');
    stop(1);
    return null;
  }
  return list;
}

// One shared item per query: exact name or id first, then part of the name.
function pick(list, queries) {
  const picked = [];
  for (const query of queries) {
    const q = query.toLowerCase();
    const full = (item) => (item.dir ? `${item.dir}/${item.name}` : item.name);
    const exact = list.filter(({ item }) => item.name === query || full(item) === query || item.id === query);
    const loose = exact.length ? exact : list.filter(({ item }) => full(item).toLowerCase().includes(q) || (item.text || '').toLowerCase().includes(q));
    if (!loose.length) { err(`No shared file matches "${query}". Run "sharerare ls" to see what is shared.`); stop(1); return null; }
    if (loose.length > 1) {
      err(`"${query}" matches ${loose.length} files. Be more specific, or add --from <device>:`);
      for (const { peer, item } of loose) err(`  ${item.dir ? `${item.dir}/` : ''}${safeName(item.name)}  (${peerName(peer)})`);
      stop(2);
      return null;
    }
    picked.push(loose[0]);
  }
  return picked;
}

// ---------- ls ----------

async function ls() {
  await start();
  const peers = await settle();
  const list = entries(peers);
  if (opt.json) {
    out(JSON.stringify({
      network: mesh.net,
      devices: peers.map((p) => ({ id: p.id, name: peerName(p), state: p.state, paired: mesh.paired(p), route: p.route ?? null })),
      items: list.map(({ peer, item }) => ({ id: item.id, name: item.name, size: item.size, kind: item.kind, text: item.text, type: item.type, device: peerName(peer), deviceId: peer.id })),
    }, null, 2));
    return stop(0);
  }
  explainNobody(peers);
  if (peers.length) {
    out(`Devices${where()}`);
    for (const p of peers) {
      const count = p.shelf.length;
      const state = p.state === 'connected' ? (count ? `${count} shared` : 'nothing shared') : "can't reach";
      out(`  ${p.state === 'connected' ? '●' : '○'} ${peerName(p).padEnd(28)} ${state}${p.route === 'internet' ? '  (over the internet)' : ''}`);
    }
  }
  if (list.length) {
    // Notes are shown as written (links keep their slashes); file names are cleaned.
    const label = (item) => (item.kind === 'text' ? item.text.split('\n')[0].replace(/[\u0000-\u001f\u007f]/g, '') : `${item.dir ? `${item.dir}/` : ''}${safeName(item.name)}`);
    const width = Math.min(60, Math.max(...list.map(({ item }) => label(item).length)));
    out('\nShared');
    for (const { peer, item } of list) {
      out(`  ${label(item).slice(0, 60).padEnd(width)}  ${(item.kind === 'text' ? 'note' : fmtSize(item.size)).padStart(8)}  ${peerName(peer)}`);
    }
  }
  stop(peers.some((p) => p.state === 'connected') || !peers.length ? 0 : 1);
}

// ---------- receiving ----------

let drawn = 0;
function progress(d) {
  if (!tty) return;
  const now = performance.now();
  if (now - drawn < 100 && d.received !== d.size) return; // chunks arrive faster than a terminal redraws
  drawn = now;
  const pct = d.size ? Math.floor((d.received / d.size) * 100) : 0;
  const via = d.route === 'tcp' ? ' · TLS' : '';
  process.stderr.write(`\r  ${safeName(d.name).slice(0, 40).padEnd(40)} ${String(pct).padStart(3)}%  ${d.speed ? `${fmtSize(d.speed)}/s${via}` : ''}      `);
}

// Streams one shared file into `sink` ({ write, close, abort }).
function receive(peer, item, sink) {
  return new Promise((resolve) => {
    const d = mesh.download(peer.id, item, { sink });
    if (!d) { sink.abort(); return resolve({ ok: false, error: 'that device is not linked any more' }); }
    const onProgress = (e) => e.detail === d && progress(d);
    const onTransfer = (e) => {
      if (e.detail !== d || d.state === 'starting' || d.state === 'active') return;
      mesh.removeEventListener('progress', onProgress);
      mesh.removeEventListener('transfer', onTransfer);
      if (tty) process.stderr.write('\r\x1b[K');
      resolve(d.state === 'done' ? { ok: true, size: d.size } : { ok: false, error: d.error || d.state });
    };
    mesh.addEventListener('progress', onProgress);
    mesh.addEventListener('transfer', onTransfer);
  });
}

// Writes to `<target>.part` and renames when complete. Keeps a running CRC
// for the .zip, which costs nothing next to the network.
function fileSink(target) {
  const part = `${target}.part`;
  const fd = fs.openSync(part, 'wx');
  let open = true;
  const sink = {
    crc: 0,
    write: (chunk) => {
      const bytes = asBytes(chunk);
      sink.crc = crc32(bytes, sink.crc);
      fs.writeSync(fd, bytes);
    },
    close: () => { fs.closeSync(fd); open = false; fs.renameSync(part, target); },
    abort: () => {
      try { if (open) fs.closeSync(fd); } catch {}
      open = false;
      try { fs.unlinkSync(part); } catch {}
    },
  };
  return sink;
}

// A bare `get` in a terminal: a list to pick from. The list stays live: files
// that devices add or remove while it is open come and go.
function choose() {
  return new Promise((resolve) => {
    const title = () => `Shared nearby${where()}`;
    const rowsNow = () => buildRows(entries([...mesh.peers.values()]), peerName);
    let state = initialState(rowsNow());
    const draw = () => process.stderr.write(`\x1b[H\x1b[2J${render(state, { height: process.stderr.rows || 24, width: process.stderr.columns || 80, title: title() })}`);
    const onShelf = () => { state = withRows(state, rowsNow()); draw(); };
    const names = { up: 'up', down: 'down', pageup: 'pageup', pagedown: 'pagedown', home: 'home', end: 'end', space: 'space', return: 'enter', enter: 'enter', escape: 'escape', backspace: 'backspace' };
    const onKey = (text, key = {}) => {
      if (key.ctrl && key.name === 'c') return finish(null);
      const name = names[key.name] || (text && text.length === 1 && text >= ' ' ? text : null);
      if (!name) return;
      const result = press(state, name, Math.max(3, (process.stderr.rows || 24) - 6));
      state = result.state;
      if (result.action === 'quit') return finish([]);
      if (result.action === 'download') return finish(selectedEntries(state));
      draw();
    };
    function finish(chosen) {
      process.stdin.off('keypress', onKey);
      process.stderr.off('resize', draw);
      mesh.removeEventListener('shelf', onShelf);
      mesh.removeEventListener('peers', onShelf);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write('\x1b[?25h\x1b[?1049l'); // cursor back, leave the full-screen view
      if (chosen === null) { stop(130); return resolve(null); }
      resolve(chosen);
    }
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('keypress', onKey);
    process.stderr.on('resize', draw);
    mesh.addEventListener('shelf', onShelf);
    mesh.addEventListener('peers', onShelf);
    process.stderr.write('\x1b[?1049h\x1b[?25l'); // full-screen view, hide the cursor
    draw();
  });
}

// Where a file from a shared folder goes: the same folders under `dir`.
function folderFor(dir, item) {
  const parts = cleanDir(item.dir).split('/').filter(Boolean).map(safeName);
  const target = path.join(dir, ...parts);
  if (target !== dir && !target.startsWith(dir + path.sep)) return dir; // never outside
  fs.mkdirSync(target, { recursive: true });
  return target;
}

const interactive = () => process.stdin.isTTY && process.stderr.isTTY;

async function get() {
  if (!opt.all && !rest.length && !interactive()) fail('say which file, or use --all. Run "sharerare ls" to see what is shared.', 2);
  const dir = path.resolve(opt.out || '.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`${dir} is not a folder`, 2);
  const list = await nearby();
  if (!list) return;
  const wanted = opt.all ? list : rest.length ? pick(list, rest) : await choose();
  if (!wanted) return;
  if (!wanted.length) { err('Nothing selected.'); return stop(0); }
  if (zipName !== null) return getZip(wanted, dir);

  let failed = 0;
  for (const { peer, item } of wanted) {
    if (item.kind === 'text') {
      out(item.text ?? '');
      continue;
    }
    const target = freePath(folderFor(dir, item), safeName(item.name), fs.existsSync);
    let sink;
    try { sink = fileSink(target); } catch (e) { failed++; err(`✗ can't write ${target}: ${e.code || e.message}`); continue; }
    const result = await receive(peer, item, sink);
    if (interrupted) return;
    if (result.ok) err(`✓ ${shortPath(target)}  ${fmtSize(result.size)}  from ${peerName(peer)}`);
    else { failed++; err(`✗ ${safeName(item.name)}: ${result.error}`); }
  }
  await sleep(600); // let the last "done" reach the sender
  stop(failed ? 1 : 0);
}

// Everything into one .zip: files arrive into a temporary folder (with their
// CRC computed on the way), then the archive is written in one pass. A folder
// per device when they come from more than one.
async function getZip(wanted, dir) {
  const files = wanted.filter(({ item }) => item.kind !== 'text');
  if (!files.length) { err('Only notes are shared, and notes are not put in a .zip.'); return stop(1); }
  const devices = new Set(files.map(({ peer }) => peer.id));
  const label = devices.size === 1 ? peerName(files[0].peer) : 'Sharerare';
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const target = freePath(dir, safeName(zipName || `${cleanSegment(label)} ${stamp}.zip`), fs.existsSync);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sharerare-zip-'));
  const used = new Set();
  const entries = [];
  let failed = 0;
  try {
    for (const [i, { peer, item }] of files.entries()) {
      const file = path.join(temp, String(i));
      const sink = fileSink(file);
      const result = await receive(peer, item, sink);
      if (interrupted) return;
      if (!result.ok) { failed++; err(`✗ ${safeName(item.name)}: ${result.error}`); continue; }
      entries.push({
        path: uniquePath(`${devices.size > 1 ? `${cleanSegment(peerName(peer))}/` : ''}${item.dir ? `${cleanDir(item.dir).split('/').map(cleanSegment).join('/')}/` : ''}${cleanSegment(item.name)}`, used),
        blob: await fs.openAsBlob(file),
        crc: sink.crc,
        size: result.size,
        date: new Date(item.addedAt || Date.now()),
      });
    }
    if (!entries.length) { err('Nothing could be downloaded, so no .zip was made.'); return stop(1); }
    const part = `${target}.part`;
    await pipeline(Readable.fromWeb(buildZip(entries).stream()), fs.createWriteStream(part, { flags: 'wx' }));
    fs.renameSync(part, target);
    const total = entries.reduce((n, e) => n + e.size, 0);
    err(`✓ ${shortPath(target)}  ${entries.length} file${entries.length === 1 ? '' : 's'}, ${fmtSize(total)}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  await sleep(600);
  stop(failed ? 1 : 0);
}

// The terminal's "preview": print one shared file (or note) to stdout.
async function cat() {
  if (rest.length !== 1) fail('say which file: sharerare cat <name>', 2);
  const list = await nearby();
  if (!list) return;
  const picked = pick(list, rest);
  if (!picked) return;
  const [{ peer, item }] = picked;
  if (item.kind === 'text') {
    process.stdout.write(item.text.endsWith('\n') ? item.text : `${item.text}\n`);
    return stop(0);
  }
  let checked = !process.stdout.isTTY;
  let binary = false;
  let pending = Promise.resolve();
  const sink = {
    write: (chunk) => {
      const bytes = asBytes(chunk);
      if (!checked) {
        checked = true;
        if (looksBinary(bytes)) { binary = true; throw new Error('binary'); }
      }
      // On a terminal, a file from another device may not drive it: escape
      // and other control bytes are left out. Piped or redirected, every byte goes through.
      const shown = process.stdout.isTTY ? bytes.filter((b) => b >= 0x20 ? b !== 0x7f : b === 0x09 || b === 0x0a) : bytes;
      if (!process.stdout.write(shown)) pending = new Promise((resolve) => process.stdout.once('drain', resolve));
    },
    close: () => {},
    abort: () => {},
  };
  const result = await receive(peer, item, sink);
  if (interrupted) return;
  if (binary) {
    err(`${safeName(item.name)} isn't text. Save it with: sharerare get "${item.name}" (or redirect: sharerare cat "${item.name}" > file)`);
    return stop(1);
  }
  await pending;
  if (!result.ok) { err(`✗ ${safeName(item.name)}: ${result.error}`); return stop(1); }
  await sleep(600);
  stop(0);
}

// ---------- sharing ----------

function showPairing() {
  const link = `${origin}/#${myCode}`;
  const qr = renderUnicodeCompact(link, { border: 2, ecc: 'L' });
  err('');
  err('Pair a phone or another computer: scan this, open the link, or type the code.');
  err('');
  err(qr.split('\n').map((line) => `  ${line}`).join('\n'));
  err('');
  err(`  Code  ${myCode.slice(0, 3)} ${myCode.slice(3)}`);
  err(`  Link  ${link}`);
  if (opt.internet) err('  Over the internet too, if the other device allows it ("Allow links over the internet").');
  err('');
}

async function share() {
  // Listen before joining: on a fast local network a link can be up before
  // start() returns.
  const known = new Map(); // peer id -> last state we printed
  const names = new Map(); // peer id -> name, kept for the "left" line
  mesh.addEventListener('peers', () => {
    for (const peer of mesh.peers.values()) {
      const state = peer.state === 'connected' && !peer.hello ? 'connecting' : peer.state;
      const shown = `${state}:${peer.route || ''}`;
      if (known.get(peer.id) === shown) continue;
      known.set(peer.id, shown);
      if (state === 'connected') {
        names.set(peer.id, peerName(peer));
        logLink(`● ${peerName(peer)} linked${peer.route === 'internet' ? ' over the internet' : ''}`);
      } else if (state === 'unreachable' && (peer.linked || mesh.paired(peer))) {
        logLink(`○ can't reach ${peer.hello ? peerName(peer) : 'a paired device'} directly right now (asleep, or on another network?)`);
      }
    }
    for (const [id, shown] of known) {
      if (mesh.peers.has(id)) continue;
      known.delete(id);
      // Phones drop the link whenever the browser goes to the background or
      // the page is opened again; it comes back by itself.
      if (shown.startsWith('connected')) logLink(`○ ${names.get(id) || 'a device'} left (closed, reloaded or in the background)`);
    }
  });

  const seen = new WeakMap(); // upload -> 'started' | 'ended'
  mesh.addEventListener('upload', (e) => {
    const u = e.detail;
    if (!u) return;
    const meta = shelf.get(u.itemId)?.meta;
    const name = meta ? (meta.dir ? `${meta.dir}/${meta.name}` : meta.name) : 'file';
    // A device that has just left is no longer in the list: use the name it had.
    const who = mesh.peers.has(u.peerId) ? peerName(mesh.peers.get(u.peerId)) : names.get(u.peerId) || 'A device';
    if (!seen.has(u)) { seen.set(u, 'started'); logLink(`→ ${who} is ${u.preview ? 'previewing' : 'downloading'} ${name}`); }
    if (!mesh.uploads.has(u) && seen.get(u) !== 'ended') {
      seen.set(u, 'ended');
      if (u.done) logLink(`✓ ${who} ${u.preview ? 'previewed' : 'got'} ${name} (${fmtSize(u.size)}${u.route === 'tcp' ? ', over TLS' : ''})`);
      else if (!u.preview) logLink(`✗ ${who} stopped downloading ${name}`);
    }
  });
  mesh.addEventListener('saved', (e) => {
    const name = shelf.get(e.detail.itemId)?.meta.name;
    if (name) logLink(`✓ ${peerName(mesh.peers.get(e.detail.peerId))} saved ${name}`);
  });

  const report = [];
  const realLog = logLink;
  logLink = (text) => report.push(text); // hold until the header is out, so the log reads in order
  await start();
  const items = [...shelf.values()].map((x) => x.meta);
  const bytes = items.reduce((n, x) => n + (x.size || 0), 0);
  const what = sharedFolders.length === 1 && items.every((x) => x.dir)
    ? `the folder ${sharedFolders[0]} (${items.length} file${items.length === 1 ? '' : 's'}, ${fmtSize(bytes)})`
    : items.length === 1 ? (items[0].kind === 'text' ? 'a note' : items[0].name) : `${items.length} files (${fmtSize(bytes)})`;
  err(`Sharing ${what} as "${myName}"${opt.hidden ? ' (hidden from the network)' : where()}.`);
  if (myCode) showPairing();
  else err(opt.hidden ? 'Paired devices can download it. Ctrl+C to stop.' : 'Open Sharerare on another device on this network to download. Ctrl+C to stop.');
  if (myCode) err('Ctrl+C to stop.');
  logLink = realLog;
  for (const line of report) realLog(line);
}

// Browsers show up to 500 items per device, so that is the most one run shares.
const MAX_ITEMS = 500;

// Every file in a folder, with its folder relative to the shared folder's
// parent ("Holiday/day 2"). Hidden files and links are left out.
function walk(root) {
  const base = path.dirname(path.resolve(root));
  const found = [];
  const visit = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) found.push({ file: full, dir: path.relative(base, folder).split(path.sep).join('/') });
    }
  };
  visit(path.resolve(root));
  return found;
}

async function send() {
  if (!rest.length) fail('say what to share: sharerare send <file or folder...>', 2);
  const files = [];
  const folders = [];
  for (const target of rest) {
    let stat;
    try { stat = fs.statSync(target); } catch { fail(`${target}: no such file or folder`, 2); }
    if (stat.isDirectory()) {
      folders.push(path.basename(path.resolve(target)));
      files.push(...walk(target));
    } else if (stat.isFile()) files.push({ file: target, dir: '' });
    else fail(`${target} is not a file or a folder`, 2);
  }
  if (!files.length) fail('there are no files in that folder (hidden files are left out).', 2);
  if (files.length > MAX_ITEMS) err(`That is ${files.length} files; sharing the first ${MAX_ITEMS}. Zip the rest, or share subfolders one at a time.`);
  const addedAt = Date.now();
  for (const [i, { file, dir }] of files.slice(0, MAX_ITEMS).entries()) {
    const id = randomId(16);
    const name = path.basename(file);
    const size = fs.statSync(file).size;
    shelf.set(id, {
      blob: await fs.openAsBlob(file),
      // Newest first in browsers: keep the folder's order by counting down.
      meta: { id, name, dir: dir || undefined, size, type: typeOf(name), kind: 'file', addedAt: addedAt - i },
    });
  }
  sharedFolders = folders;
  await share();
}
let sharedFolders = [];

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function note() {
  let text = rest.join(' ');
  if (!text && !process.stdin.isTTY) text = await readStdin();
  text = text.trim().slice(0, 20_000);
  if (!text) fail('say what to share: sharerare note "text or a link" (or pipe it in)', 2);
  const blob = new Blob([text], { type: 'text/plain' });
  const firstLine = text.split('\n')[0].replace(/^https?:\/\//, '').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 40).trim();
  const id = randomId(12);
  shelf.set(id, { blob, meta: { id, name: `${firstLine || 'note'}.txt`, size: blob.size, type: 'text/plain', kind: 'text', text, addedAt: Date.now() } });
  await share();
}

// Ctrl+C. In the middle of a download: stop it here and now, which closes
// the file and removes its .part, rather than hoping the other device hangs
// up before this process is gone. That is an interrupted command (130).
let interrupted = false;
process.on('SIGINT', () => {
  if (tty) process.stderr.write('\n');
  interrupted = true;
  const busy = [...mesh.downloads.values()].filter((d) => d.state === 'starting' || d.state === 'active');
  for (const d of busy) mesh.cancelDownload(d.key);
  if (busy.length) err(`Stopped. ${busy.length === 1 ? `${safeName(busy[0].name)} was` : `${busy.length} files were`} not saved.`);
  stop(busy.length ? 130 : 0);
});
process.on('SIGTERM', () => stop(0));
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') stop(0); }); // "sharerare cat x | head"

await { send, note, ls, get, cat }[command]();
