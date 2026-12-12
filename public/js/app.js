import { Mesh, randomId, randomCode, isCode, whyNoLink } from './mesh.js';
import { flip, reconcile, tick, scramble, popIn, popOut, enter, enterDevice, leaveDevice, once, typeIn, reduced, EASE_IN, EASE_OUT, SPRING } from './motion.js';
import { GLYPHS, KIND_LABEL, kindOf, ownKind } from './device.js';
import { qrSVG } from './qr.js';
import { fmtRtt, routeHops } from './route.js';
import { buildZip, cleanSegment, EntrySink, uniquePath } from './zip.js';
import { previewKind, renderPreview } from './preview.js';

const $ = (id) => document.getElementById(id);

// ---------- small helpers ----------

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

const NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  x: 'M5 5l10 10M15 5 5 15',
  check: 'M4.5 10.5l3.5 3.5 7.5-8',
  link: 'M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.8m1.3 3a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.8',
  text: 'M5 6h10M5 10h10M5 14h6',
  eye: 'M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5ZM10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z',
  prev: 'M12 5 7 10l5 5',
  up: 'M10 15.5v-11m-4 4 4-4 4 4',
  down: 'M10 4.5v11m-4-4 4 4 4-4',
  next: 'M8 5l5 5-5 5',
  info: 'M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM10 9.25v4.25M10 6.5h.01',
  search: 'm14.5 14.5 3 3M9 15.5a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13Z',
  globe: 'M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM2.5 10h15M10 2.5c2 2.2 3 4.7 3 7.5s-1 5.3-3 7.5c-2-2.2-3-4.7-3-7.5s1-5.3 3-7.5Z',
  // A box with its lights and an antenna: the local network, or the edge of one.
  router: 'M4 10.5h12a1.5 1.5 0 0 1 1.5 1.5v2.5A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5V12A1.5 1.5 0 0 1 4 10.5ZM5.75 13.25h.01M8.5 13.25h.01M13.75 10.5V5.75M11.6 4.4a3.05 3.05 0 0 1 4.3 0',
  wifi: 'M10 15.5h.01M7.5 13a3.5 3.5 0 0 1 5 0M5 10.5a7 7 0 0 1 10 0M2.6 8a10.5 10.5 0 0 1 14.8 0',
  inbox: 'M3.5 11.5 5.7 5.3a1.2 1.2 0 0 1 1.1-.8h6.4a1.2 1.2 0 0 1 1.1.8l2.2 6.2m-13 0v3A1.5 1.5 0 0 0 5 16h10a1.5 1.5 0 0 0 1.5-1.5v-3m-13 0h3.75l.75 1.75h4l.75-1.75h3.75',
  // The logo's two devices, with the line between them still being made, or broken.
  linking: 'M1.75 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM14.25 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM8 10h.01M10 10h.01M12 10h.01',
  nolink: 'M1.75 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM14.25 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM8.6 13.25l2.8-6.5',
};
function icon(name, cls) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// A tell: one line that says what is going on. A glyph, a few words, and the
// rest behind (i). The rest is always in the page for screen readers; the tip
// shows it to everyone else.
let tellSeq = 0;
function tell(glyph, words, rest) {
  const node = el('span', { class: 'tell' }, icon(glyph, 'tell-icon'), el('span', { class: 'tell-text' }, words));
  if (rest) {
    const id = `tell-${++tellSeq}`;
    node.append(
      el('button', { class: 'tell-more', type: 'button', 'aria-label': 'More about this', 'aria-describedby': id, 'aria-expanded': 'false' }, icon('info')),
      el('span', { class: 'tell-rest', id }, rest));
  }
  return node;
}

// The tip: the rest of a tell. With a mouse it follows hover and keyboard
// focus; a click or a tap toggles it and it then stays until dismissed.
const tip = el('div', { class: 'tip', 'aria-hidden': 'true' });
document.body.append(tip);
const tipState = { host: null, pinned: false, timer: 0, snoozed: null };
const tellOf = (target) => {
  const host = target?.closest?.('.tell');
  return host?.querySelector('.tell-rest') ? host : null;
};
function openTip(host, pinned) {
  clearTimeout(tipState.timer);
  if (tipState.host && tipState.host !== host) tipState.host.querySelector('.tell-more')?.setAttribute('aria-expanded', 'false');
  tipState.host = host;
  tipState.pinned = pinned;
  tip.textContent = host.querySelector('.tell-rest').textContent;
  host.querySelector('.tell-more').setAttribute('aria-expanded', 'true');
  // Under the line and inside the window; above it when there is no room below.
  const edge = 12;
  const box = host.getBoundingClientRect();
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  // A hop on the route line: clear of the whole line, and centred on the hop.
  const line = host.closest('.path')?.getBoundingClientRect();
  const top = line?.top ?? box.top;
  const bottom = line?.bottom ?? box.bottom;
  const below = bottom + 6 + height <= innerHeight - edge || top - 6 - height < edge;
  const wanted = line ? box.left + box.width / 2 - width / 2 : box.left;
  const left = Math.max(edge, Math.min(wanted, document.documentElement.clientWidth - width - edge));
  tip.style.left = `${left + scrollX}px`;
  tip.style.top = `${(below ? bottom + 6 : top - 6 - height) + scrollY}px`;
  tip.classList.toggle('up', !below);
  tip.classList.add('on');
}
function closeTip() {
  clearTimeout(tipState.timer);
  if (!tipState.host) return;
  tipState.host.querySelector('.tell-more')?.setAttribute('aria-expanded', 'false');
  tipState.host = null;
  tipState.pinned = false;
  tip.classList.remove('on');
}
addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const host = tellOf(e.target);
  if (!host || host === tipState.host || host === tipState.snoozed) return;
  clearTimeout(tipState.timer);
  tipState.timer = setTimeout(() => openTip(host, false), 140);
});
addEventListener('pointerout', (e) => {
  if (e.pointerType !== 'mouse') return;
  const host = tellOf(e.target);
  if (!host || host.contains(e.relatedTarget)) return;
  clearTimeout(tipState.timer);
  if (tipState.snoozed === host) tipState.snoozed = null;
  if (tipState.host === host && !tipState.pinned) closeTip();
});
addEventListener('click', (e) => {
  const host = tellOf(e.target);
  if (!host || e.target.closest('a, button:not(.tell-more)')) return;
  // Inside a label the words belong to its control; only (i) opens the tip.
  if (host.closest('label') && !e.target.closest('.tell-more')) return;
  if (tipState.host === host) {
    closeTip();
    tipState.snoozed = host; // closed by hand: hover doesn't bring it straight back
  } else openTip(host, true);
});
addEventListener('pointerdown', (e) => {
  if (tipState.host && !tipState.host.contains(e.target) && !tip.contains(e.target)) closeTip();
});
// A tap on the tip closes it on the click, so the tap never lands on what is under it.
tip.addEventListener('click', closeTip);
addEventListener('focusin', (e) => {
  if (!e.target.matches?.('.tell-more:focus-visible')) return;
  const host = tellOf(e.target);
  if (host && host !== tipState.host) openTip(host, false);
});
addEventListener('focusout', (e) => {
  if (tipState.host && !tipState.pinned && tellOf(e.target) === tipState.host) closeTip();
});
addEventListener('resize', () => {
  closeTip();
  // Out of sight it still has a place: left where it was, it would hold a
  // narrower window wide. Moved once it has faded.
  setTimeout(() => { if (!tipState.host) tip.style.left = '0px'; }, 200);
});
// The tip is placed once. It lets go when its line scrolls inside a panel.
addEventListener('scroll', (e) => {
  if (tipState.host && (e.target !== document || tipState.host.closest('.pop'))) closeTip();
}, { capture: true, passive: true });

// The drawing on a device chip: a phone, a tablet, a computer or a terminal.
function deviceGlyph(kind) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'dev');
  for (const [tag, attrs] of GLYPHS[kind] || GLYPHS.device) {
    const part = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, v);
    svg.append(part);
  }
  return svg;
}

function fmtSize(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 || n >= 100 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, '')} ${units[i]}`;
}

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
};

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch {}
  const ta = el('textarea', { readonly: true, 'aria-hidden': 'true' });
  ta.value = text;
  Object.assign(ta.style, { position: 'fixed', opacity: '0', top: '0' });
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}

const urlOf = (text) => {
  const t = text.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  try { return new URL(t).href; } catch { return null; }
};

function defaultName() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${os} · ${browser}` : os;
}

// ---------- state ----------

const me = { name: store.get('sr-name') || defaultName(), kind: ownKind(navigator.userAgent, navigator.maxTouchPoints) };
const shelf = new Map(); // id -> { id, name, size, type, kind, text, thumb, addedAt, blob }
const saved = new Set(); // verified disk writes only
const requested = new Set(); // handed to the browser's download manager
const choosing = new Set();
let filter = '';
let only = null; // peer id: show (and download) just this device's items

let myCode = store.get('sr-code');
if (!isCode(myCode || '')) { myCode = randomCode(); store.set('sr-code', myCode); }
let joined = [];
try { joined = JSON.parse(store.get('sr-joined') || '[]').filter(isCode).slice(0, 8); } catch {}
let visible = store.get('sr-visible') !== '0';
let wan = store.get('sr-wan') === '1';

// A link like https://…/#K7M2QX pairs on open.
const hashCode = location.hash.slice(1).toUpperCase();
if (isCode(hashCode)) {
  if (hashCode !== myCode && !joined.includes(hashCode)) joined = [hashCode, ...joined].slice(0, 8);
  store.set('sr-joined', JSON.stringify(joined));
  history.replaceState(null, '', location.pathname);
}

const mesh = new Mesh({
  getHello: () => ({ name: me.name, device: me.kind }),
  getShelf: () => [...shelf.values()].map(({ blob, ...meta }) => meta),
  getBlob: (id) => shelf.get(id)?.blob ?? null,
});
mesh.wan = wan;
const rooms = () => [...(visible ? [''] : []), myCode, ...joined];

const peerName = (peer) => peer?.hello?.name || 'New device';
const linked = () => [...mesh.peers.values()].filter((p) => p.state === 'connected');
// Devices worth showing: linked now or before, or paired by code. A device that
// only shares our public address and has never linked stays out of sight: on
// mobile data that is usually a stranger behind the same carrier address.
const worthShowing = (p) => p.state === 'connected' || p.linked || mesh.paired(p);
const shownPeers = () => [...mesh.peers.values()].filter(worthShowing);
// Why a shown device has no link yet (see whyNoLink in mesh.js).
const whyNot = (p) => whyNoLink({ state: p.state, paired: mesh.paired(p), about: p.about, tried: p.retry > 0 }, { wan, net: mesh.net?.id });

// ---------- toasts ----------

function toast(message, { bad = false, action, onAction, ms = 2600 } = {}) {
  const node = el('div', { class: `toast${bad ? ' bad' : ''}` }, bad ? el('i', { class: 'led bad' }) : null, el('span', {}, message));
  let timer;
  const close = () => {
    clearTimeout(timer);
    const frames = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px)' }];
    node.animate(frames, { duration: 140, easing: EASE_IN }).finished.catch(() => {}).finally(() => node.remove());
  };
  if (action) node.append(el('button', { class: 'btn sm', type: 'button', onclick: () => { onAction(); close(); } }, action));
  $('toasts').append(node);
  enter(node);
  timer = setTimeout(close, action ? 6000 : bad ? 4500 : ms);
}

// ---------- sharing ----------

async function makeThumb(file) {
  if (!/^image\/(png|jpe?g|webp|gif|avif|bmp)$/.test(file.type) || file.size > 40 * 1024 * 1024) return null;
  try {
    const bmp = await createImageBitmap(file);
    const size = 56;
    const canvas = el('canvas', { width: size, height: size });
    const scale = Math.max(size / bmp.width, size / bmp.height);
    const w = bmp.width * scale;
    const h = bmp.height * scale;
    canvas.getContext('2d').drawImage(bmp, (size - w) / 2, (size - h) / 2, w, h);
    bmp.close?.();
    const data = canvas.toDataURL('image/webp', 0.72);
    return data.length < 30_000 ? data : null;
  } catch {
    return null;
  }
}

function shelfChanged() {
  mesh.announce();
  render();
}

function addFiles(files) {
  const list = [...files];
  if (!list.length) return;
  const now = Date.now();
  list.forEach((file, i) => {
    const item = { id: randomId(12), name: file.name || 'file', size: file.size, type: file.type || 'application/octet-stream', kind: 'file', addedAt: now + i, blob: file };
    shelf.set(item.id, item);
    makeThumb(file).then((thumb) => {
      if (!thumb || !shelf.has(item.id)) return;
      item.thumb = thumb;
      shelfChanged();
    });
  });
  shelfChanged();
  if (!linked().length) toast('Added. Nearby devices see it as soon as they link.');
}

function addText(text) {
  text = text.trim().slice(0, 20_000);
  if (!text) return;
  const blob = new Blob([text], { type: 'text/plain' });
  const firstLine = text.split('\n')[0].replace(/^https?:\/\//, '').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 40).trim();
  const item = { id: randomId(12), name: `${firstLine || 'note'}.txt`, size: blob.size, type: 'text/plain', kind: 'text', text, addedAt: Date.now(), blob };
  shelf.set(item.id, item);
  shelfChanged();
}

function removeMine(item) {
  if (!shelf.delete(item.id)) return;
  shelfChanged();
  toast(`Stopped sharing ${item.name}`, {
    action: 'Undo',
    onAction: () => { shelf.set(item.id, item); shelfChanged(); },
  });
}

// ---------- downloads ----------

// A Blob URL cannot report a failed or blocked browser download. Keep a
// conservative cap on the in-browser path, including remote previews and ZIPs.
const BUFFER_LIMIT = 512 * 1024 ** 2;
const needsDisk = (item) => item.size > BUFFER_LIMIT;

async function downloadToDisk(peerId, item, key) {
  if (choosing.has(key)) return;
  if (typeof window.showSaveFilePicker !== 'function') {
    toast('This browser cannot save files over 512 MiB directly. Open this page in desktop Chrome or Edge, or use the CLI.', { bad: true });
    return;
  }
  choosing.add(key);
  let writer, started = false;
  try {
    const handle = await window.showSaveFilePicker({ suggestedName: cleanSegment(item.name) });
    writer = await handle.createWritable();
    const sink = {
      disk: true,
      write: (chunk) => writer.write(chunk),
      abort: () => writer.abort(),
      async close() {
        await writer.close();
        if ((await handle.getFile()).size !== item.size) throw new Error('Incomplete file');
      },
    };
    if (!isBusy(mesh.downloads.get(key)) && mesh.download(peerId, item, { sink })) {
      started = true;
      return;
    }
    toast('That device is not linked right now', { bad: true });
  } catch (error) {
    if (error?.name !== 'AbortError') toast('Could not open the file for writing. Check permissions and try again.', { bad: true });
  } finally {
    choosing.delete(key);
    if (writer && !started) await writer.abort().catch(() => {});
  }
}

function startDownload(peerId, item) {
  const key = `${peerId}:${item.id}`;
  const existing = mesh.downloads.get(key);
  // Already arriving for a preview: keep it, and save it when it lands.
  if (isBusy(existing)) {
    if (!existing.sink) existing.preview = false;
    return;
  }
  if (existing?.state === 'done' && existing.blob) return saveToDisk(existing);
  saved.delete(key);
  requested.delete(key);
  queued.delete(key);
  if (needsDisk(item)) {
    updateNearbyRow(key);
    return downloadToDisk(peerId, item, key);
  }
  if (!mesh.download(peerId, item)) toast('That device is not linked right now', { bad: true });
}

// "Download all" lines files up and runs a few at a time, so one big batch
// doesn't open dozens of channels at once.
const queued = new Set(); // row keys, in order
const MAX_PARALLEL = 3;
const isBusy = (d) => d && (d.state === 'starting' || d.state === 'active' || d.state === 'saving');
const wanted = ({ key, item }) => {
  if (item.kind === 'text' || queued.has(key) || saved.has(key) || requested.has(key)) return false;
  return !isBusy(mesh.downloads.get(key));
};

function downloadAll(entries) {
  const pending = entries.filter(wanted);
  const batch = pending.filter((e) => !needsDisk(e.item));
  if (batch.length < pending.length) toast('Download files over 512 MiB individually to choose where to save each one.', { bad: true });
  if (!batch.length) return;
  for (const e of batch.filter((x) => mesh.downloads.get(x.key)?.blob)) saveToDisk(mesh.downloads.get(e.key)); // already here from a preview
  batch.splice(0, batch.length, ...batch.filter((x) => !mesh.downloads.get(x.key)?.blob));
  if (!batch.length) return render();
  for (const e of batch) queued.add(e.key);
  if (batch.length > 1) toast(`Downloading ${batch.length} files. If the browser asks, allow multiple downloads.`);
  pumpQueue();
  render();
}

function pumpQueue() {
  let running = [...mesh.downloads.values()].filter(isBusy).length;
  for (const key of [...queued]) {
    if (running >= MAX_PARALLEL) break;
    queued.delete(key);
    const entry = nearbyIndex.get(key);
    const sink = zipJob?.paths.has(key) ? new EntrySink() : null;
    if (!entry || needsDisk(entry.item) || !mesh.download(entry.peer.id, entry.item, { sink })) { // gone or unlinked: skip it
      if (sink) settleZip(key, null);
      continue;
    }
    running++;
  }
}

function clearQueue() {
  const keys = [...queued];
  queued.clear();
  const job = zipJob;
  zipJob = null;
  if (job) {
    for (const key of job.paths.keys()) {
      const d = mesh.downloads.get(key);
      if (isBusy(d) && d.sink) mesh.forgetDownload(key);
    }
    toast('Stopped the .zip');
  }
  for (const key of [...keys, ...(job ? job.paths.keys() : [])]) updateNearbyRow(key);
  renderBatch();
}

// "Download as .zip": the same queue, but each file streams into one archive
// that is saved once everything has arrived. Files from several devices go
// into a folder per device.
let zipJob = null;

function zipAll(entries) {
  if (zipJob) return;
  const files = entries.filter((e) => e.item.kind !== 'text' && !queued.has(e.key) && !isBusy(mesh.downloads.get(e.key)));
  if (!files.length) return;
  if (files.reduce((total, e) => total + e.item.size, 0) > BUFFER_LIMIT) {
    return toast('This ZIP would exceed 512 MiB. Download files individually instead.', { bad: true });
  }
  const devices = new Set(files.map((e) => e.peer.id));
  const used = new Set();
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const label = devices.size === 1 ? peerName(files[0].peer) : 'Sharerare';
  zipJob = {
    name: `${cleanSegment(label)} ${stamp}.zip`,
    paths: new Map(files.map((e) => [e.key, uniquePath(`${devices.size > 1 ? `${cleanSegment(peerName(e.peer))}/` : ''}${e.item.dir ? `${e.item.dir.split('/').map(cleanSegment).join('/')}/` : ''}${cleanSegment(e.item.name)}`, used)])),
    items: new Map(files.map((e) => [e.key, e.item])),
    ready: new Map(),
    failed: [],
  };
  for (const e of files) { saved.delete(e.key); requested.delete(e.key); queued.add(e.key); }
  pumpQueue();
  render();
}

// A file of the .zip has arrived (sink) or failed (null).
function settleZip(key, sink) {
  const job = zipJob;
  if (!job?.paths.has(key) || job.ready.has(key) || job.failed.includes(key)) return;
  const item = job.items.get(key);
  if (sink) job.ready.set(key, { path: job.paths.get(key), blob: sink.blob, crc: sink.crc, size: sink.size, date: new Date(item.addedAt || Date.now()) });
  else job.failed.push(key);
  if (job.ready.size + job.failed.length < job.paths.size) return renderBatch();
  zipJob = null;
  const entries = [...job.paths.keys()].filter((k) => job.ready.has(k)).map((k) => job.ready.get(k));
  if (entries.length) {
    try {
      saveBlob(buildZip(entries), job.name);
      for (const key of job.ready.keys()) { requested.add(key); updateNearbyRow(key); }
    } catch {
      toast('Could not start the ZIP download. Try downloading individual files.', { bad: true });
      return renderBatch();
    }
    const total = entries.reduce((n, e) => n + e.size, 0);
    toast(job.failed.length
      ? `Requested ${entries.length} of ${job.paths.size} files in ${job.name}. ${job.failed.length} could not be downloaded.`
      : `Download requested. Check your browser for ${job.name} (${entries.length} files, ${fmtSize(total)})`, { bad: job.failed.length > 0 });
  } else toast('None of the files could be downloaded, so no .zip was made', { bad: true });
  renderBatch();
}

function saveToDisk(d) {
  try {
    saveBlob(d.blob, d.name);
    if (d.asPreview && !requested.has(d.key)) {
      record({ dir: 'in', what: 'requested', who: peerName(mesh.peers.get(d.peerId)), file: d.name, size: d.size });
      mesh.tellRequested(d.peerId, d.itemId);
    }
    requested.add(d.key);
  } catch {
    toast('Could not start the download. Check browser permissions and try again.', { bad: true });
  }
  updateNearbyRow(d.key);
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function onTransfer(d) {
  const row = rowFor(d.key);
  if (d.state === 'done' && !d.logged && !d.asPreview) {
    d.logged = true;
    record({ dir: 'in', what: d.sink?.disk ? 'saved' : 'received', who: peerName(mesh.peers.get(d.peerId)), file: d.name, size: d.size });
  }
  if (d.sink?.disk && d.state === 'done') {
    saved.add(d.key);
    mesh.forgetDownload(d.key);
  } else if (d.sink instanceof EntrySink && !isBusy(d) && !d.handled) {
    // Part of a .zip: the bytes went into the archive, not to their own file.
    d.handled = true;
    if (d.state === 'done' && row) {
      row.classList.remove('flash');
      void row.offsetWidth;
      row.classList.add('flash');
    }
    if (d.state === 'error') toast(`${d.name}: ${d.error}`, { bad: true });
    if (d.state === 'done' || d.state === 'error') settleZip(d.key, d.state === 'done' ? d.sink : null);
    mesh.forgetDownload(d.key);
  } else if (d.state === 'done' && !d.handled) {
    d.handled = true;
    if (!d.preview) saveToDisk(d);
    if (row) {
      row.classList.remove('flash');
      void row.offsetWidth;
      row.classList.add('flash');
    }
    // Keep the bytes around briefly for "Save again", then let them go.
    setTimeout(function release() {
      if (mesh.downloads.get(d.key) !== d) return;
      if (viewer.key === d.key) return setTimeout(release, 30_000); // still on screen
      mesh.forgetDownload(d.key);
      updateNearbyRow(d.key);
    }, 120_000);
  }
  if (d.state === 'error' && !d.handled) {
    d.handled = true;
    toast(`${d.name}: ${d.error}`, { bad: true });
  }
  if (!isBusy(d) && queued.size) pumpQueue();
  updateNearbyRow(d.key);
  renderBatch();
  if (viewer.key === d.key) viewerShow();
}

// ---------- rendering ----------

const rowFor = (key) => document.querySelector(`.row[data-key="${key}"]`);

function glyphFor(item) {
  const glyph = el('span', { class: 'glyph', 'aria-hidden': 'true' });
  if (item.thumb) glyph.append(el('img', { src: item.thumb, alt: '' }));
  else if (item.kind === 'text') glyph.append(icon(urlOf(item.text || '') ? 'link' : 'text'));
  else {
    const ext = item.name.includes('.') ? item.name.split('.').pop() : '';
    glyph.textContent = ext && ext.length <= 4 ? ext : '···';
  }
  return glyph;
}

function nameFor(item) {
  if (item.kind !== 'text') return item.dir ? [el('span', { class: 'dir' }, `${item.dir}/`), item.name] : [item.name];
  const text = item.text || item.name;
  const url = urlOf(text);
  if (url) return [el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', tabindex: '-1' }, text.trim().replace(/^https?:\/\//, ''))];
  return [text.split('\n')[0]];
}

function setSignature(node, signature, build) {
  if (node._sig === signature) return;
  node._sig = signature;
  node.replaceChildren(...build().filter(Boolean));
}

function copyButton(text) {
  const button = el('button', { class: 'btn sm', type: 'button' }, 'Copy');
  button.addEventListener('click', async () => {
    const ok = await copyText(text);
    button.replaceChildren(ok ? icon('check', 'check') : '', ok ? 'Copied' : 'Press ⌘C');
    clearTimeout(button._t);
    button._t = setTimeout(() => button.replaceChildren('Copy'), 1400);
  });
  return button;
}

// ----- devices
const justLinked = new Set(); // peer ids whose link came up since the last render

function renderDevices() {
  const peers = shownPeers().sort((a, b) => a.since - b.since);
  reconcile($('devices'), [{ me: true }, ...peers], {
    key: (p) => (p.me ? 'me' : p.id),
    enter: enterDevice,
    leave: leaveDevice,
    create: (p) => (p.me
      ? el('li', {}, el('div', { class: 'chip me', 'data-device': me.kind }, deviceGlyph(me.kind), el('span', { class: 'who' }, 'You'), el('button', { class: 'link nm', type: 'button', title: 'Rename this device', onclick: startRename })))
      : el('li', {}, el('button', { class: 'chip', type: 'button', onclick: () => showOnly(p.id) }, el('i', { class: 'led' }), deviceGlyph('device'), el('span', { class: 'nm' }), el('span', { class: 'route' })))),
    update: (node, p) => {
      const nm = node.querySelector('.nm');
      const chip = node.firstElementChild;
      if (p.me) {
        if (nm) nm.textContent = me.name;
        if (!node._arrived) { node._arrived = true; once(chip, 'arrive', 1100); }
        return;
      }
      chip.className = `chip ${p.state}${only === p.id ? ' picked' : ''}${chip._once?.arrive ? ' arrive' : ''}${chip._once?.['linked-now'] ? ' linked-now' : ''}`;
      chip.setAttribute('aria-pressed', String(only === p.id));
      chip.querySelector('.led').className = `led ${p.state === 'connected' ? 'on' : p.state === 'connecting' ? 'wait' : 'bad'}`;

      // The glyph says what kind of device it is. It arrives in its own way,
      // once: when the chip appears, or when the device first says what it is.
      const kind = kindOf(p.hello);
      if (chip.dataset.device !== kind) {
        chip.dataset.device = kind;
        chip.querySelector('.dev').replaceWith(deviceGlyph(kind));
        once(chip, 'arrive', 1100);
      }
      // One ring off the chip when its link comes up, with the beam.
      if (justLinked.delete(p.id)) once(chip, 'linked-now', 720);

      const name = peerName(p);
      if (nm._text !== name) {
        nm._text = name;
        // A terminal's name is typed in the first time it is known.
        if (kind === 'cli' && p.hello && !nm._typed) { nm._typed = true; typeIn(nm, name); }
        else nm.textContent = name;
      }
      const overNet = p.state === 'connected' && p.route === 'internet';
      node.querySelector('.route').textContent = overNet ? 'internet' : '';
      const link = p.state === 'connected' ? (overNet ? 'Linked directly over the internet' : 'Linked directly on this network') : p.state === 'connecting' ? 'Linking…' : "Can't reach this device directly";
      chip.title = `${KIND_LABEL[kind]}. ${link}. ${only === p.id ? 'Showing only this device. Click to show all.' : 'Click to show only what this device shares, and the route to it.'}`;
    },
  });
  justLinked.clear();
}

// ----- the route line: the way bytes take to a linked device, hop by hop
// Drawn from what the link itself reports (mesh.js, linkFacts) and worded in
// route.js: who is at each hop, its address where the browser gives one, the
// round trip, the protocol and the encryption, and how much each end has sent.
// It is a sketch of the route, not a list of every router on it. Shown for the
// picked device, or for the only one that is linked.
function pathPeer() {
  const picked = only && mesh.peers.get(only);
  if (picked) return picked.state === 'connected' ? picked : null;
  const live = linked();
  return live.length === 1 ? live[0] : null;
}

const hopsOf = (peer) => routeHops({
  route: peer.route,
  facts: peer.facts,
  me: { net: mesh.net, sent: mesh.sentTo(peer) },
  them: { name: peerName(peer), kindLabel: KIND_LABEL[kindOf(peer.hello)], net: peer.hello?.net, via: peer.hello?.via, sent: peer.rx },
}, fmtSize);
const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };

// Returns true when the line came or went, so what is under it can slide.
function renderPath() {
  const box = $('path');
  const peer = pathPeer();
  if (!peer) {
    if (box.hidden) return false;
    box.hidden = true;
    box.classList.remove('tx', 'rx');
    setSignature(box, '', () => []);
    return true;
  }
  const came = box.hidden;
  box.hidden = false;
  const route = peer.route === 'lan' || peer.route === 'internet' ? peer.route : 'direct'; // or the browser won't say
  const sig = `${peer.id}:${route}`;
  const fresh = box._sig !== sig;
  box.dataset.route = route;
  const hops = hopsOf(peer);
  setSignature(box, sig, () => [
    el('div', { class: 'path-line' },
      el('i', { class: 'path-wire', 'aria-hidden': 'true' }, el('b', { class: 'flow out' }), el('b', { class: 'flow in' })),
      hops.map((h, i) => {
        // Every hop is a tell: its ring is the button, its name and a line of
        // data are under it, and the rest (what the name stands for, the full
        // address) is behind it.
        const hop = el('span', { class: `hop ${h.cls} tell` },
          el('button', { class: 'hop-node tell-more', type: 'button', 'aria-describedby': `hop-rest-${i}`, 'aria-expanded': 'false' }, h.glyph && icon(h.glyph)),
          el('span', { class: 'hop-label' },
            el('span', { class: 'hop-line' }, el('span', { class: 'hop-name' }), h.cls === 'mid' && [el('span', { class: 'path-rtt' }), icon('info', 'hop-more')]),
            el('span', { class: 'hop-data' })),
          el('span', { class: 'tell-rest', id: `hop-rest-${i}` }));
        hop.style.setProperty('--at', (i / (hops.length - 1)).toFixed(2)); // how far along the line: when it lands
        return hop;
      })),
  ]);
  // The ends are the two devices, drawn as on their chips.
  const kinds = { me: me.kind, them: kindOf(peer.hello) };
  for (const [end, kind] of Object.entries(kinds)) {
    const node = box.querySelector(`.hop.${end} .hop-node`);
    if (node.dataset.device !== kind) { node.dataset.device = kind; node.replaceChildren(deviceGlyph(kind)); }
  }
  box.setAttribute('aria-label', `Route to ${peerName(peer)}`);
  paintPath(peer, hops);
  if (fresh) {
    // Traced once, from this device to the other, when it is first drawn.
    once(box, 'trace', 1000);
    pathFlow.id = null;
    measurePath();
  }
  return came;
}

// The words and numbers on the line. They change while the line stays: a
// provider's name arrives, an address is learnt, a count goes up.
function paintPath(peer, hops = hopsOf(peer)) {
  const box = $('path');
  const nodes = box.querySelectorAll('.hop');
  if (nodes.length !== hops.length) return;
  hops.forEach((h, i) => {
    const node = nodes[i];
    setText(node.querySelector('.hop-name'), h.name);
    const data = node.querySelector('.hop-data');
    data.dataset.still = h.data;
    if (!data.dataset.live) setText(data, h.data);
    setText(node.querySelector('.tell-rest'), h.rest);
    node.querySelector('.tell-more').setAttribute('aria-label', `${h.name}: more`);
  });
  setText(box.querySelector('.path-rtt'), fmtRtt(peer.rtt));
  // An open tip keeps up with the hop it explains.
  if (tipState.host && box.contains(tipState.host)) setText(tip, tipState.host.querySelector('.tell-rest').textContent);
}

// The line, and whatever sits under it, makes room with one slide.
function renderPathSliding() {
  const anchor = $('composer');
  const from = anchor.getBoundingClientRect().top;
  if (!renderPath() || reduced()) return;
  const movers = document.querySelectorAll('#devices-hint, #beam, .app > .composer, .app > .group, .app > .foot');
  for (const node of movers) for (const anim of node.getAnimations()) if (anim.id === 'make-room') anim.cancel();
  const dy = from - anchor.getBoundingClientRect().top;
  if (Math.abs(dy) < 0.5) return;
  for (const node of movers) {
    node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 360, easing: SPRING }).id = 'make-room';
  }
}

// What the link reports (round trip, addresses, protocol), asked of it every
// two seconds while the line is on the page.
function measurePath() {
  const peer = !$('path').hidden && !document.hidden && pathPeer();
  if (!peer) return;
  mesh.measure(peer).then(() => {
    if (!$('path').hidden && pathPeer() === peer) paintPath(peer);
  });
}
setInterval(measurePath, 2000);

// Dashes run along the line while bytes move, the way they are going: out on
// the upper lane, in on the lower. Sampled with the link lights. Out is what
// has left this device (mesh.sentTo), not what was queued: on a slow link the
// queue is filled in a burst every second or two, and the dashes would stop
// between bursts while the file is still going out.
// While they run, the middle hop's line of data gives way to the speed, each
// way, over the last second.
const pathFlow = { id: null, rx: 0, tx: 0, rxAt: -1e9, txAt: -1e9, past: [], ticks: 0 };
function tickPath() {
  const box = $('path');
  const peer = box.hidden ? null : pathPeer();
  if (!peer) return;
  const now = performance.now();
  const tx = mesh.sentTo(peer);
  if (pathFlow.id !== peer.id) Object.assign(pathFlow, { id: peer.id, rx: peer.rx, tx, rxAt: -1e9, txAt: -1e9, past: [], ticks: 0 });
  if (peer.rx > pathFlow.rx) pathFlow.rxAt = now;
  if (tx > pathFlow.tx) pathFlow.txAt = now;
  pathFlow.rx = peer.rx;
  pathFlow.tx = tx;
  const rxOn = now - pathFlow.rxAt < 600;
  const txOn = now - pathFlow.txAt < 600;
  box.classList.toggle('rx', rxOn);
  box.classList.toggle('tx', txOn);
  pathFlow.past.push([now, peer.rx, tx]);
  if (pathFlow.past.length > 11) pathFlow.past.shift();
  const data = box.querySelector('.hop.mid .hop-data');
  if (!data) return;
  if (rxOn || txOn) {
    // A number that changes ten times a second can't be read: twice a second.
    if (data.dataset.live && pathFlow.ticks++ % 5) return;
    const [then, rxThen, txThen] = pathFlow.past[0];
    const seconds = Math.max(100, now - then) / 1000;
    const speed = (bytes) => `${fmtSize(bytes / seconds)}/s`;
    data.dataset.live = '1';
    setText(data, [txOn && `↑ ${speed(tx - txThen)}`, rxOn && `↓ ${speed(peer.rx - rxThen)}`].filter(Boolean).join('  '));
  } else if (data.dataset.live) {
    delete data.dataset.live;
    pathFlow.ticks = 0;
    setText(data, data.dataset.still || '');
  }
}

// Narrow "Nearby" to one device (click its chip, or its name on a row). Again to clear.
function showOnly(peerId) {
  only = only === peerId ? null : peerId;
  render();
}

function startRename() {
  const chip = document.querySelector('.chip.me');
  const button = chip.querySelector('.nm');
  const input = el('input', { maxlength: '40', value: me.name, 'aria-label': 'Device name', spellcheck: 'false' });
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim().slice(0, 40);
    if (commit && value && value !== me.name) {
      me.name = value;
      store.set('sr-name', value);
      mesh.announce();
    }
    button.textContent = me.name;
    input.replaceWith(button);
    button.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  button.replaceWith(input);
  input.focus();
  input.select();
}

// ----- nearby
function nearbyEntries() {
  const out = [];
  for (const peer of mesh.peers.values()) {
    if (peer.state !== 'connected') continue;
    for (const item of peer.shelf) out.push({ key: `${peer.id}:${item.id}`, peer, item });
  }
  out.sort((a, b) => b.item.addedAt - a.item.addedAt || a.item.name.localeCompare(b.item.name));
  return out;
}

const nearbyIndex = new Map();

function updateNearby(node, { key, peer, item }) {
  const d = mesh.downloads.get(key);
  const state = queued.has(key) ? 'queued' : d ? d.state : saved.has(key) ? 'saved' : requested.has(key) ? 'requested' : 'idle';
  const busy = !!isBusy(d);
  const handedOff = requested.has(key);
  node.className = `row ${busy ? 'active' : state}`;

  setSignature(node.querySelector('.glyph-slot'), `${item.thumb ? 't' : ''}${item.kind}${item.name}`, () => [glyphFor(item)]);
  setSignature(node.querySelector('.name'), item.kind === 'text' ? item.text : `${item.dir || ''}/${item.name}`, () => nameFor(item));
  node.querySelector('.name').title = item.kind === 'text' ? '' : item.dir ? `${item.dir}/${item.name}` : item.name;
  const from = node.querySelector('.from-name');
  from.textContent = peerName(peer);
  from.title = only === peer.id ? 'Show all devices' : 'Show only this device';
  from.onclick = () => showOnly(peer.id);

  const meta = node.querySelector('.meta');
  if (state === 'active' && d.size > 0) {
    const pct = Math.floor((d.received / d.size) * 100);
    meta.textContent = `${pct}%${d.speed ? ` · ${fmtSize(d.speed)}/s` : ''}`;
  } else if (state === 'starting') meta.textContent = 'Starting';
  else if (state === 'queued') meta.textContent = 'Queued';
  else if (state === 'error') meta.textContent = 'Failed';
  else if (state === 'saving') meta.textContent = 'Saving…';
  else if (handedOff) meta.textContent = 'Requested';
  else if (state === 'saved') setSignature(meta, 'saved', () => [el('span', { class: 'saved' }, icon('check', 'check'), 'Saved')]);
  else if (state === 'done') meta.textContent = fmtSize(item.size);
  else meta.textContent = item.kind === 'text' ? (urlOf(item.text || '') ? 'Link' : 'Note') : fmtSize(item.size);
  meta.title = handedOff ? 'Check your browser’s downloads to confirm the save' : '';
  if (state !== 'saved') meta._sig = null;

  node.querySelector('.wire b').style.transform = `scaleX(${busy && d.size ? d.received / d.size : state === 'done' ? 1 : 0})`;

  const canPreview = !needsDisk(item) && !!previewKind(item);
  node.classList.toggle('previewable', canPreview);
  setSignature(node.querySelector('.actions'), `${state}:${item.kind}:${handedOff ? 's' : ''}:${canPreview}`, () => {
    if (item.kind === 'text') return [copyButton(item.text || '')];
    if (state === 'saving') return [];
    if (busy) return [el('button', { class: 'btn sm ghost', type: 'button', onclick: () => mesh.cancelDownload(key) }, 'Cancel')];
    const eye = canPreview ? previewButton(() => openViewer(key)) : null;
    if (state === 'queued') return [el('button', { class: 'btn sm ghost', type: 'button', onclick: () => { queued.delete(key); updateNearbyRow(key); renderBatch(); } }, 'Cancel')];
    if (state === 'done') return [eye, el('button', { class: `btn sm${handedOff ? '' : ' primary'}`, type: 'button', onclick: () => saveToDisk(d) }, handedOff ? 'Save again' : 'Save')];
    const label = state === 'error' ? 'Retry' : state === 'saved' || handedOff ? 'Download again' : 'Download';
    return [eye, el('button', { class: `btn sm${state === 'idle' ? ' primary' : ''}`, type: 'button', onclick: () => startDownload(peer.id, item) }, label)];
  });
}

function previewButton(onclick) {
  return el('button', { class: 'btn sm ghost peek', type: 'button', title: 'Preview (Space)', onclick }, icon('eye'), el('span', { class: 'peek-label' }, 'Preview'));
}

function updateNearbyRow(key) {
  const node = rowFor(key);
  const entry = nearbyIndex.get(key);
  if (node && entry && !node._leaving) updateNearby(node, entry);
}

function renderNearby() {
  const all = nearbyEntries();
  nearbyIndex.clear();
  for (const e of all) nearbyIndex.set(e.key, e);
  for (const key of queued) {
    if (nearbyIndex.has(key)) continue;
    queued.delete(key);
    settleZip(key, null); // a queued file of the .zip is no longer shared
  }
  if (only && !mesh.peers.has(only)) only = null;
  const q = filter.trim().toLowerCase();
  const scoped = only ? all.filter(({ peer }) => peer.id === only) : all;
  const shown = q ? scoped.filter(({ item, peer }) => `${item.dir || ''}/${item.name}\n${item.text || ''}\n${peerName(peer)}`.toLowerCase().includes(q)) : scoped;
  shownEntries = shown;
  renderBatch();

  reconcile($('nearby'), shown, {
    key: (e) => e.key,
    create: () => el('li', { class: 'row', tabindex: '0' },
      el('span', { class: 'glyph-slot' }),
      el('span', { class: 'name' }),
      el('button', { class: 'from from-name', type: 'button', tabindex: '-1' }),
      el('span', { class: 'meta' }),
      el('span', { class: 'actions' }),
      el('i', { class: 'wire' }, el('b'))),
    update: updateNearby,
  });

  tick($('nearby-count'), all.length);
  $('filter').closest('.filter').classList.toggle('idle', all.length < 4 && !q);
  document.title = all.length ? `(${all.length}) Sharerare` : 'Sharerare';

  // With nothing to list, Nearby is one line: what is going on, and what to do
  // behind (i). Its header comes back with the first row, or while the list is
  // narrowed (so the filter and "Show all" stay in reach).
  $('nearby-group').classList.toggle('scoped', !!q || !!only);
  const empty = $('nearby-empty');
  const peers = shownPeers();
  const live = peers.filter((p) => p.state === 'connected');
  const linking = peers.filter((p) => p.state === 'connecting' && !whyNot(p));
  const names = (list) => (list.length === 1 ? peerName(list[0]) : `${list.length} devices`);
  empty.hidden = shown.length > 0;
  if (shown.length) return;
  let sig, build;
  if (q && scoped.length) {
    sig = `q:${q}`;
    build = () => [tell('search', `No matches for “${filter.trim()}”`)];
  } else if (only) {
    const who = peerName(mesh.peers.get(only));
    sig = `only:${who}`;
    build = () => [tell('inbox', [`Nothing from ${who} yet · `, el('button', { class: 'link', type: 'button', onclick: () => showOnly(only) }, 'Show all')])];
  } else if (live.length) {
    const who = names(live);
    sig = `live:${who}`;
    build = () => [tell('inbox', `Nothing from ${who} yet`, `Linked. When ${live.length === 1 ? 'it adds' : 'they add'} something, it appears here.`)];
  } else if (linking.length) {
    const who = names(linking);
    sig = `linking:${who}`;
    build = () => [tell('linking', `Linking to ${who}…`, 'Found on this network. Setting up a direct link.')];
  } else if (peers.length) {
    // Found, but no direct link. The line under the device chips says so, and why.
    empty.hidden = true;
    return;
  } else {
    sig = 'alone';
    build = () => [tell('wifi', 'Open Sharerare on another device on this Wi‑Fi', 'It appears here by itself. Not showing up? Use “Pair a device” at the top.')];
  }
  setSignature(empty, sig, build);
}

// ----- mine
function updateMine(node, item) {
  setSignature(node.querySelector('.glyph-slot'), `${item.thumb ? 't' : ''}${item.kind}${item.name}`, () => [glyphFor(item)]);
  setSignature(node.querySelector('.name'), item.kind === 'text' ? item.text : item.name, () => nameFor(item));
  node.querySelector('.name').title = item.kind === 'text' ? '' : item.name;

  const sending = [...mesh.uploads].filter((u) => u.itemId === item.id);
  const from = node.querySelector('.from');
  node.classList.toggle('active', sending.length > 0);
  if (sending.length) {
    const sent = sending.reduce((a, u) => a + u.sent, 0);
    const total = sending.reduce((a, u) => a + u.size, 0) || 1;
    const who = sending.length === 1 ? peerName(mesh.peers.get(sending[0].peerId)) : `${sending.length} devices`;
    from.textContent = `Sending to ${who}`;
    node.querySelector('.meta').textContent = `${Math.floor((sent / total) * 100)}%`;
    node.querySelector('.wire b').style.transform = `scaleX(${sent / total})`;
  } else {
    from.textContent = downloadedBy(item.id);
    node.querySelector('.meta').textContent = item.kind === 'text' ? (urlOf(item.text) ? 'Link' : 'Note') : fmtSize(item.size);
    node.querySelector('.wire b').style.transform = 'scaleX(0)';
  }
  node._item = item;
  node.classList.toggle('previewable', !!previewKind(item));
}

function renderMine() {
  const items = [...shelf.values()].sort((a, b) => b.addedAt - a.addedAt);
  reconcile($('mine'), items, {
    key: (item) => `mine:${item.id}`,
    create: () => {
      const node = el('li', { class: 'row mine', tabindex: '0' },
        el('span', { class: 'glyph-slot' }),
        el('span', { class: 'name' }),
        el('span', { class: 'from' }),
        el('span', { class: 'meta' }),
        el('span', { class: 'actions' }),
        el('i', { class: 'wire' }, el('b')));
      node.querySelector('.actions').append(
        previewButton(() => openViewer(`mine:${node._item.id}`)),
        el('button', { class: 'btn icon remove', type: 'button', 'aria-label': 'Stop sharing', title: 'Stop sharing', onclick: () => removeMine(node._item) }, icon('x')));
      return node;
    },
    update: updateMine,
  });
  tick($('mine-count'), items.length);
}

// ----- "Download all": acts on what the list currently shows
let shownEntries = [];
const narrow = matchMedia('(max-width: 600px)');
narrow.addEventListener('change', () => renderBatch());
const zippable = (entries) => entries.filter((e) => e.item.kind !== 'text' && !queued.has(e.key) && !isBusy(mesh.downloads.get(e.key)));
function renderBatch() {
  const all = $('get-all');
  const zip = $('get-zip');
  const ready = shownEntries.filter(wanted).length;
  const zipReady = zippable(shownEntries).length;
  const set = (button, label, title) => {
    if (button.textContent !== label) button.textContent = label;
    button.title = title;
  };
  if (zipJob) {
    const done = zipJob.ready.size + zipJob.failed.length;
    all.hidden = false;
    all.disabled = true;
    set(all, `Zipping ${done} of ${zipJob.paths.size}`, 'The ZIP download starts after every file arrives');
    zip.hidden = false;
    set(zip, 'Cancel', 'Stop making the .zip');
  } else if (queued.size) {
    all.hidden = false;
    all.disabled = false;
    set(all, `Cancel ${queued.size} queued`, 'Files already downloading keep going');
    zip.hidden = true;
  } else {
    const who = only && mesh.peers.has(only) ? peerName(mesh.peers.get(only)) : '';
    all.hidden = ready < 2;
    all.disabled = false;
    // On a phone the picked chip already says which device; keep the label short.
    set(all, who && !narrow.matches ? `Download all from ${who}` : filter.trim() ? `Download ${ready} shown` : 'Download all', `${ready} files${who ? ` from ${who}` : ''}, each downloaded separately`);
    zip.hidden = zipReady < 2;
    set(zip, all.hidden ? 'Download as .zip' : '.zip', `${zipReady} files in one .zip`);
  }
  $('batch').hidden = all.hidden && zip.hidden;
}
$('get-all').addEventListener('click', () => (queued.size && !zipJob ? clearQueue() : downloadAll(shownEntries)));
$('get-zip').addEventListener('click', () => (zipJob ? clearQueue() : zipAll(shownEntries)));

// ----- status line, LEDs
function renderStatus() {
  const peers = shownPeers();
  const live = peers.filter((p) => p.state === 'connected');
  const brand = $('brand-led');
  brand.className = `led ${!mesh.online && !live.length ? 'wait' : live.length ? 'on' : peers.length ? 'wait' : ''}`;
  $('bar-status').textContent = !mesh.online
    ? (live.length ? 'Pairing service offline. Links stay up.' : 'Connecting…')
    : live.length ? `Linked to ${live.length === 1 ? peerName(live[0]) : `${live.length} devices`}`
      : peers.length ? 'Linking…' : 'Looking for devices on this network';

  // Linked, but the pairing service sees them on another network than us: they
  // came in through a pairing code and would never show up by themselves.
  const apart = live.filter((p) => p.hello?.net && mesh.net && p.hello.net !== mesh.net.id);
  const hint = $('devices-hint');
  // The most useful thing to say about devices without a link, in this order:
  // something to do here, something to do there, then what can't be helped.
  const reasons = peers.map((p) => [p, whyNot(p)]).filter(([, why]) => why);
  const pick = (why) => reasons.filter(([, w]) => w === why).map(([p]) => p);
  const names = (list) => (list.length === 1 ? peerName(list[0]) : `${list.length} devices`);
  const allow = pick('allow');
  const theirs = pick('theirs');
  const carrier = pick('carrier');
  const lan = pick('lan');
  if (allow.length) {
    const who = names(allow);
    const apartNow = allow.some((p) => p.state !== 'unreachable');
    setSignature(hint, `allow:${who}:${apartNow}`, () => [tell(apartNow ? 'globe' : 'nolink',
      el('strong', {}, apartNow ? `${who} ${allow.length === 1 ? 'is' : 'are'} on another network` : `Can't reach ${who}`),
      'Devices on different networks, like two phones on mobile data, can only link over the internet, and both have to allow it. Each then learns the other’s public IP. Files still go straight between the devices.'),
    el('button', { class: 'btn sm hint-action', type: 'button', onclick: () => setWan(true) }, icon('globe'), 'Allow internet link')]);
  } else if (theirs.length) {
    const who = names(theirs);
    setSignature(hint, `theirs:${who}`, () => [tell('globe',
      [el('strong', {}, `Waiting for ${who}`), el('span', { class: 'dim' }, ' to allow internet links')],
      `On ${theirs.length === 1 ? who : 'each of them'}: Pair a device → turn on “Allow links over the internet” (in a terminal: run sharerare with --internet). It links by itself once that is on.`)]);
  } else if (carrier.length) {
    const who = names(carrier);
    setSignature(hint, `carrier:${who}`, () => [tell('nolink',
      [el('strong', {}, `Can't reach ${who} over the internet`), el('span', { class: 'dim' }, ' · Retrying')],
      'The networks between you block a direct link. Mobile data often does. Join the same Wi‑Fi, or turn on a hotspot on one phone and join it from the other.')]);
  } else if (lan.length) {
    const who = names(lan);
    setSignature(hint, `lost:${who}`, () => [tell('nolink',
      [el('strong', {}, `Can't reach ${who}`), el('span', { class: 'dim' }, ' · Retrying')],
      'Check that both devices are on the same Wi‑Fi. Guest networks often block direct links.')]);
  } else if (apart.length) {
    const one = apart.length === 1;
    const who = one ? peerName(apart[0]) : `${apart.length} devices`;
    setSignature(hint, `apart:${who}`, () => [tell('globe',
      `${who} ${one ? 'is' : 'are'} on another network`,
      `${one ? 'It reaches' : 'They reach'} the internet a different way than this device (mobile data, a VPN or iCloud Private Relay), so ${one ? 'it only appears' : 'they only appear'} through a pairing code. The pairing is remembered.`)]);
  } else setSignature(hint, '', () => []);
  renderNet();
}

// The pairing panel shows which network the pairing service sees us on.
function renderNet() {
  const n = mesh.net;
  $('net-line').hidden = !n;
  if (!n) return;
  $('net-id').textContent = n.id;
  $('net-via').textContent = [n.via, n.family].filter(Boolean).join(' · ');
  const routes = mesh.split?.map((s) => s.via || s.id).join(' and ');
  // Said out loud only when something is wrong; the rest is behind (i).
  $('net-note').hidden = !routes;
  $('net-note').textContent = routes
    ? `This device is using two connections at once (${routes}). Turn off mobile data or a VPN so it is found on Wi‑Fi.`
    : '';
}

let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    flip(() => {
      renderDevices();
      renderNearby();
      renderMine();
      renderStatus();
    });
    renderPathSliding();
    // A tip never outlives the line it explains.
    if (tipState.host && (!tipState.host.isConnected || !tipState.host.offsetParent)) closeTip();
  });
}

// Link lights flicker with real traffic: sampled ten times a second.
const lastBytes = new Map();
setInterval(() => {
  let any = false;
  for (const peer of mesh.peers.values()) {
    const total = peer.rx + mesh.sentTo(peer);
    const moved = total - (lastBytes.get(peer.id) ?? total);
    lastBytes.set(peer.id, total);
    const led = document.querySelector(`#devices li[data-key="${peer.id}"] .led`);
    if (!led) continue;
    if (moved > 0) { any = true; led.style.opacity = String(0.3 + Math.random() * 0.7); }
    else if (led.style.opacity) led.style.opacity = '';
  }
  const brand = $('brand-led');
  if (any) brand.style.opacity = String(0.35 + Math.random() * 0.65);
  else if (brand.style.opacity) brand.style.opacity = '';
  tickPath();
}, 100);

// ---------- mesh events ----------

mesh.addEventListener('peers', (e) => {
  const { peer, was, removed } = e.detail || {};
  if (peer && !removed && peer.state === 'connected' && was !== 'connected') {
    justLinked.add(peer.id);
    const beam = $('beam');
    beam.classList.remove('go');
    void beam.offsetWidth;
    beam.classList.add('go');
  }
  if (removed) lastBytes.delete(peer.id);
  render();
});
mesh.addEventListener('shelf', render);
mesh.addEventListener('signal', renderStatus);
mesh.addEventListener('transfer', (e) => onTransfer(e.detail));

const pending = new Set();
mesh.addEventListener('progress', (e) => {
  pending.add(e.detail.key);
  if (pending.size > 1) return;
  requestAnimationFrame(() => {
    for (const key of pending) updateNearbyRow(key);
    pending.clear();
  });
});
let uploadQueued = false;
const loggedUploads = new WeakSet();
mesh.addEventListener('upload', (e) => {
  const u = e.detail;
  if (u && !mesh.uploads.has(u) && !loggedUploads.has(u)) {
    loggedUploads.add(u);
    const item = shelf.get(u.itemId);
    const who = peerName(mesh.peers.get(u.peerId));
    const what = u.done ? (u.preview ? 'previewed' : 'received') : 'stopped';
    if (item && (u.done || !u.preview)) record({ dir: 'out', what, who, file: item.name, size: item.size, item: item.id });
  }
  if (uploadQueued) return;
  uploadQueued = true;
  requestAnimationFrame(() => {
    uploadQueued = false;
    for (const node of $('mine').children) if (node._item && !node._leaving) updateMine(node, node._item);
  });
});

// ---------- composer: choose, drop, paste, note ----------

const composer = $('composer');
$('drop').addEventListener('click', (e) => { if (e.target.id !== 'file-input') $('file-input').click(); });
$('file-input').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
composer.addEventListener('pointermove', (e) => {
  const r = composer.getBoundingClientRect();
  composer.style.setProperty('--mx', `${e.clientX - r.left}px`);
  composer.style.setProperty('--my', `${e.clientY - r.top}px`);
});

const frame = $('frame');
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
const setDragging = (on) => {
  if (on) {
    const n = linked().length;
    $('frame-label').textContent = n ? `Release to share with ${n === 1 ? peerName(linked()[0]) : `${n} devices`}` : 'Release to share';
  }
  frame.classList.toggle('on', on);
  composer.classList.toggle('over', on);
};
addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; setDragging(true); });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; setDragging(false); } });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  setDragging(false);
  const files = [];
  let folders = 0;
  for (const item of e.dataTransfer.items || []) {
    if (item.kind !== 'file') continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) { folders++; continue; }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  if (folders) toast("Folders can't be shared directly. Zip the folder first.", { bad: true });
  addFiles(files);
});

addEventListener('paste', (e) => {
  if (e.target.closest?.('input, textarea')) return;
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files); return; }
  const text = e.clipboardData?.getData('text');
  if (text?.trim()) { e.preventDefault(); addText(text); }
});

const note = $('note-input');
const sizeNote = () => {
  note.style.height = '26px';
  note.style.height = `${Math.min(note.scrollHeight, 160)}px`;
  $('note-send').disabled = !note.value.trim();
};
note.addEventListener('input', sizeNote);
note.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('note-form').requestSubmit(); }
});
$('note-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!note.value.trim()) return;
  addText(note.value);
  note.value = '';
  sizeNote();
});

$('filter').addEventListener('input', (e) => { filter = e.target.value; render(); });

// ---------- pairing popover ----------

const pair = $('pair');
const pairBtn = $('pair-btn');
const prettyCode = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;
const pairLink = () => `${location.origin}/#${myCode}`;

function openPair() {
  if (!pair.hidden) return;
  const r = pairBtn.getBoundingClientRect();
  pair.style.top = `${r.bottom + scrollY + 8}px`;
  pair.style.left = `${Math.max(12, r.right + scrollX - 324)}px`;
  $('qr').innerHTML = qrSVG(pairLink()); // SVG generated locally from our own link
  $('visible').checked = visible;
  $('wan').checked = wan;
  renderPaired();
  $('join-error').textContent = '';
  $('pair-scrim').hidden = false;
  popIn(pair);
  pairBtn.setAttribute('aria-expanded', 'true');
  scramble($('code'), prettyCode(myCode));
}
function closePair() {
  if (pair.hidden) return;
  if (tipState.host && pair.contains(tipState.host)) closeTip();
  if (!qrFull.hidden) closeQrFull();
  $('pair-scrim').hidden = true;
  popOut(pair);
  pairBtn.setAttribute('aria-expanded', 'false');
}
pairBtn.addEventListener('click', () => (pair.hidden ? openPair() : closePair()));
$('pair-close').addEventListener('click', () => { closePair(); pairBtn.focus({ focusVisible: false }); });
addEventListener('pointerdown', (e) => {
  if (!pair.hidden && !pair.contains(e.target) && !pairBtn.contains(e.target) && !tip.contains(e.target) && qrFull.hidden && !e.target.closest('.empty')) closePair();
});

// The QR code, full screen: easier to scan from across a desk, and the screen
// stays on while it is up. It grows out of the panel's QR and goes back into it.
const qrFull = $('qr-full');
const qrBig = $('qr-full-qr');
let qrClosing = false;
let wakeLock = null;
const keepAwake = () => navigator.wakeLock?.request('screen').then((lock) => { wakeLock = lock; }).catch(() => {});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !qrFull.hidden && !qrClosing) keepAwake();
});
// From the panel's QR to the big one: a translate and a scale, nothing else.
function qrTravel(from, to) {
  return `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
}
function openQrFull() {
  if (!qrFull.hidden) return;
  closeTip();
  qrBig.innerHTML = qrSVG(pairLink()); // SVG generated locally from our own link
  $('qr-full-code').textContent = prettyCode(myCode);
  const from = $('qr').getBoundingClientRect();
  qrFull.hidden = false;
  document.documentElement.classList.add('viewing');
  const to = qrBig.getBoundingClientRect();
  const bg = qrFull.querySelector('.qr-full-bg');
  const rest = [qrFull.querySelector('.qr-full-caption'), $('qr-full-close')];
  if (reduced() || !to.width || !from.width) {
    qrFull.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
  } else {
    bg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: EASE_OUT });
    qrBig.animate([{ transform: qrTravel(from, to) }, { transform: 'none' }], { duration: 420, easing: SPRING });
    for (const el of rest) el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 160, easing: EASE_OUT, fill: 'backwards' });
  }
  $('qr-full-close').focus({ focusVisible: false });
  keepAwake();
}
function closeQrFull() {
  if (qrFull.hidden || qrClosing) return;
  qrClosing = true;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  const done = () => {
    qrClosing = false;
    qrFull.hidden = true;
    for (const el of qrFull.querySelectorAll('*')) for (const anim of el.getAnimations()) anim.cancel();
    if (viewerEl.hidden) document.documentElement.classList.remove('viewing');
    if (!pair.hidden) $('qr').focus({ focusVisible: false });
  };
  const to = $('qr').getBoundingClientRect();
  const from = qrBig.getBoundingClientRect();
  if (reduced() || pair.hidden || !to.width || !from.width) {
    qrFull.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 }).finished.then(done, done);
    return;
  }
  // Faster than it came: the big QR shrinks back into the panel as the page shows through.
  const opts = { duration: 240, easing: EASE_IN, fill: 'forwards' };
  qrFull.querySelector('.qr-full-bg').animate([{ opacity: 1 }, { opacity: 0 }], opts);
  for (const el of [qrFull.querySelector('.qr-full-caption'), $('qr-full-close')]) el.animate([{ opacity: 1 }, { opacity: 0 }], { ...opts, duration: 120 });
  qrBig.animate([{ transform: 'none' }, { transform: qrTravel(to, from) }], opts).finished.then(done, done);
}
$('qr').addEventListener('click', openQrFull);
// A tap anywhere puts it away: the code, the page around it, or the ×.
qrFull.addEventListener('click', closeQrFull);
$('copy-link').addEventListener('click', async (e) => {
  const ok = await copyText(pairLink());
  const button = e.currentTarget;
  button.replaceChildren(ok ? icon('check', 'check') : '', ok ? 'Copied' : 'Copy failed');
  clearTimeout(button._t);
  button._t = setTimeout(() => button.replaceChildren('Copy link'), 1400);
});
$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('join-input').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fail = (message) => {
    $('join-error').textContent = message;
    const form = $('join-form');
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake');
    $('join-input').select();
  };
  if (!isCode(code)) return fail('Codes are 6 letters and digits, like K7M 2QX.');
  if (code === myCode) return fail("That's this device's own code. Enter it on the other device.");
  if (!joined.includes(code)) joined = [code, ...joined].slice(0, 8);
  store.set('sr-joined', JSON.stringify(joined));
  mesh.setRooms(rooms());
  $('join-input').value = '';
  closePair();
  toast('Paired. Looking for that device…');
});
$('join-input').addEventListener('input', () => { $('join-error').textContent = ''; });
$('visible').addEventListener('change', (e) => {
  visible = e.target.checked;
  store.set('sr-visible', visible ? '1' : '0');
  mesh.setRooms(rooms());
  const paired = pairedPeers();
  toast(visible ? 'Visible to devices on this network'
    : paired.length ? `Hidden from the network. ${listNames(paired)} can still see you because you are paired.`
      : 'Hidden. Only devices you pair with a code can see you.');
  renderPaired();
});

// Pairing is remembered on both sides, and hiding from the network doesn't
// undo it. Show who is paired and offer a clean break.
const pairedPeers = () => [...mesh.peers.values()].filter((p) => mesh.paired(p));
const listNames = (peers) => {
  const names = [...new Set(peers.map(peerName))];
  return names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
};
function renderPaired() {
  const peers = pairedPeers();
  const line = $('paired-line');
  line.hidden = !peers.length && !joined.length;
  if (line.hidden) return;
  $('paired-names').textContent = peers.length
    ? `Paired with ${listNames(peers)}`
    : 'Paired codes are remembered';
}
$('unpair').addEventListener('click', () => {
  // A new code locks out everyone who paired with the old one; forgetting the
  // codes we joined drops the rest.
  myCode = randomCode();
  store.set('sr-code', myCode);
  joined = [];
  store.set('sr-joined', '[]');
  mesh.setRooms(rooms());
  $('qr').innerHTML = qrSVG(pairLink()); // SVG generated locally from our own link
  scramble($('code'), prettyCode(myCode));
  renderPaired();
  render();
  toast('Unpaired. This device has a new code.');
});

function setWan(on) {
  wan = on;
  $('wan').checked = on;
  store.set('sr-wan', on ? '1' : '0');
  mesh.setWan(on);
  toast(on ? 'Paired devices that allow it too can link over the internet' : 'Links stay on this network');
  render();
}
$('wan').addEventListener('change', (e) => setWan(e.target.checked));

// ---------- activity: who downloaded what ----------
//
// Kept on this device only. Names are what each device calls itself.

const LOG_MAX = 200;
const LOG_SHOWN = 12;
let activity = [];
try {
  activity = JSON.parse(store.get('sr-log') || '[]')
    .filter((x) => x && typeof x.file === 'string' && typeof x.at === 'number')
    .slice(0, LOG_MAX);
} catch {}
let logExpanded = false;

function record(entry) {
  activity.unshift({ at: Date.now(), ...entry });
  activity.length = Math.min(activity.length, LOG_MAX);
  store.set('sr-log', JSON.stringify(activity));
  renderLog(true);
  render();
}

function downloadedBy(itemId) {
  const who = [...new Set(activity.filter((x) => x.dir === 'out' && x.item === itemId && (x.what === 'downloaded' || x.what === 'received' || x.what === 'saved')).map((x) => x.who))];
  if (!who.length) return '';
  return `Received by ${who.length <= 2 ? who.join(' and ') : `${who[0]} and ${who.length - 1} more`}`;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
function when(at) {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return today ? timeFmt.format(date) : `${dayFmt.format(date)} ${timeFmt.format(date)}`;
}

function logSentence(x) {
  const file = el('span', { class: 'log-file' }, x.file);
  const who = el('b', {}, x.who || 'A device');
  if (x.dir === 'out') {
    const verb = { downloaded: 'downloaded', previewed: 'previewed', saved: 'saved', stopped: 'stopped downloading' }[x.what] || x.what;
    return [who, ` ${verb} `, file];
  }
  return [x.what === 'saved' ? 'Saved ' : x.what === 'received' ? 'Received ' : x.what === 'requested' ? 'Requested ' : 'Downloaded ', file, ' from ', who];
}

function renderLog(fresh = false) {
  const list = $('log');
  const shown = logExpanded ? activity : activity.slice(0, LOG_SHOWN);
  list.replaceChildren(...shown.map((x, i) => {
    const li = el('li', { class: `log-row ${x.dir}${x.what === 'stopped' ? ' stopped' : ''}` },
      el('time', { datetime: new Date(x.at).toISOString() }, when(x.at)),
      el('span', { class: 'log-dir', title: x.dir === 'out' ? 'Sent from this device' : 'Received on this device' }, icon(x.dir === 'out' ? 'up' : 'down')),
      el('span', { class: 'log-text' }, ...logSentence(x)),
      el('span', { class: 'log-size' }, x.size ? fmtSize(x.size) : ''));
    if (fresh && i === 0) enter(li, 0);
    return li;
  }));
  tick($('log-count'), activity.length);
  $('log-clear').hidden = !activity.length;
  const more = $('log-more');
  more.hidden = activity.length <= LOG_SHOWN;
  more.textContent = logExpanded ? 'Show less' : `Show all ${activity.length}`;
}
$('log-more').addEventListener('click', () => { logExpanded = !logExpanded; renderLog(); });
$('log-clear').addEventListener('click', () => {
  const before = activity;
  activity = [];
  store.set('sr-log', '[]');
  renderLog();
  render();
  toast('Activity cleared', { action: 'Undo', onAction: () => { activity = before; store.set('sr-log', JSON.stringify(activity)); renderLog(); render(); } });
});
mesh.addEventListener('requested', (e) => {
  const item = shelf.get(e.detail.itemId);
  if (item) record({ dir: 'out', what: 'requested', who: peerName(mesh.peers.get(e.detail.peerId)), file: item.name, size: item.size, item: item.id });
});
renderLog();

// ---------- keyboard ----------

addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && tipState.host) { closeTip(); return; }
  if (!qrFull.hidden) {
    // Esc puts the QR away and leaves the panel open. Focus stays on the × meanwhile.
    if (e.key === 'Escape') { e.preventDefault(); closeQrFull(); } else if (e.key === 'Tab') e.preventDefault();
    return;
  }
  const typing = e.target.closest?.('input, textarea');
  if (!viewerEl.hidden) {
    if (e.key === 'Escape' || (e.key === ' ' && !typing)) { e.preventDefault(); closeViewer(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); viewerStep(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); viewerStep(1); }
    return;
  }
  if (e.key === 'Escape') {
    if (!pair.hidden) { closePair(); pairBtn.focus(); } else if (typing) e.target.blur();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

  const row = e.target.closest?.('.row');
  if (row && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    const all = [...document.querySelectorAll('.row')].filter((r) => !r._leaving);
    all[all.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    return;
  }
  if (row && e.target === row && e.key === ' ' && row.dataset.key) {
    e.preventDefault();
    if (row.classList.contains('previewable')) openViewer(row.dataset.key);
    return;
  }
  if (row && e.target === row && e.key === 'Enter') { row.querySelector('.actions .btn:not(.remove):not(.peek)')?.click(); return; }
  if (row && e.target === row && (e.key === 'Backspace' || e.key === 'Delete') && row._item) { removeMine(row._item); return; }

  const key = e.key.toLowerCase();
  if (key === 'i') { e.preventDefault(); pair.hidden ? openPair() : closePair(); }
  else if (key === 'o') { e.preventDefault(); $('file-input').click(); }
  else if (key === '/') { e.preventDefault(); $('filter').closest('.filter').classList.remove('idle'); $('filter').focus(); }
  else if (key === 'arrowdown' && !row) { document.querySelector('.row')?.focus(); }
});

// ---------- preview ----------
//
// Opens a file in a viewer on top of the page. A nearby file is fetched into
// memory first (not saved); "Save" then writes it without fetching it again.
// Left and right step through everything previewable in the same list.

const viewerEl = $('viewer');
const viewer = { key: null, release: null, rendered: null, back: null };

function viewerEntry(key) {
  if (key?.startsWith('mine:')) {
    const item = shelf.get(key.slice(5));
    return item ? { key, item, mine: true } : null;
  }
  const entry = nearbyIndex.get(key);
  return entry ? { ...entry, mine: false } : null;
}

// Everything previewable in the list the key belongs to, in on-screen order.
function viewerList(key) {
  const list = key.startsWith('mine:') ? '#mine' : '#nearby';
  return [...document.querySelectorAll(`${list} .row.previewable`)].filter((r) => !r._leaving).map((r) => r.dataset.key);
}

function openViewer(key) {
  const entry = viewerEntry(key);
  if (!entry || (!entry.mine && needsDisk(entry.item)) || !previewKind(entry.item)) return;
  if (viewerEl.hidden) {
    viewer.back = document.activeElement;
    document.documentElement.classList.add('viewing');
    popIn(viewerEl);
  }
  viewer.key = key;
  viewer.rendered = null;
  if (!entry.mine) {
    const d = mesh.downloads.get(key);
    if (!d || d.state === 'error' || d.state === 'cancelled') {
      // Queued by "Download all": fetch it now, and it still gets saved.
      const wasQueued = queued.delete(key);
      const started = mesh.download(entry.peer.id, entry.item, { preview: !wasQueued });
      if (started) { saved.delete(key); requested.delete(key); }
    } else if (isBusy(d) && !d.sink) d.preview = d.preview ?? !queued.has(key);
  }
  viewerShow();
  $('viewer-close').focus({ focusVisible: false });
}

function closeViewer() {
  if (viewerEl.hidden) return;
  const key = viewer.key;
  const d = mesh.downloads.get(key);
  // Closing a preview that is still arriving stops it, unless it was a real download.
  if (d?.preview && isBusy(d)) mesh.cancelDownload(key);
  viewer.release?.();
  viewer.release = null;
  viewer.key = null;
  viewer.rendered = null;
  document.documentElement.classList.remove('viewing');
  popOut(viewerEl);
  // Stop media right away instead of when the exit animation ends.
  for (const media of viewerEl.querySelectorAll('video, audio')) media.pause();
  const row = rowFor(key);
  (row || viewer.back)?.focus?.();
}

function viewerStep(delta) {
  const list = viewerList(viewer.key);
  const at = list.indexOf(viewer.key);
  const next = list[at + delta];
  if (!next) return;
  const d = mesh.downloads.get(viewer.key);
  if (d?.preview && isBusy(d)) mesh.cancelDownload(viewer.key);
  viewer.release?.();
  viewer.release = null;
  openViewer(next);
}

async function viewerShow() {
  const key = viewer.key;
  const entry = viewerEntry(key);
  if (!entry) return closeViewer();
  const { item } = entry;
  const d = entry.mine ? null : mesh.downloads.get(key);
  const blob = entry.mine ? item.blob : d?.state === 'done' ? d.blob : null;

  $('viewer-name').textContent = item.name;
  $('viewer-meta').textContent = [fmtSize(item.size), entry.mine ? 'Shared by you' : peerName(entry.peer)].join(' · ');
  const list = viewerList(key);
  const at = list.indexOf(key);
  $('viewer-prev').disabled = at <= 0;
  $('viewer-next').disabled = at < 0 || at >= list.length - 1;
  $('viewer-count').textContent = list.length > 1 && at >= 0 ? `${at + 1} / ${list.length}` : '';

  const save = $('viewer-save');
  save.hidden = entry.mine;
  save.disabled = !blob;
  save.textContent = requested.has(key) ? 'Save again' : 'Save';

  const wire = $('viewer-wire');
  const body = $('viewer-body');
  if (blob) {
    wire.style.transform = 'scaleX(0)';
    viewerEl.classList.remove('loading');
    if (viewer.rendered === key) return;
    viewer.rendered = key;
    viewer.release?.();
    body.classList.remove('actual');
    const release = await renderPreview(body, blob, item);
    if (viewer.key === key) viewer.release = release;
    else release();
    return;
  }
  viewerEl.classList.add('loading');
  if (!entry.mine && (d?.sink || (zipJob?.paths.has(key) && !d))) {
    wire.style.transform = 'scaleX(0)';
    viewer.rendered = null;
    body.replaceChildren(el('p', { class: 'viewer-note' }, 'This file is going into the .zip. Preview it once the .zip is saved.'));
    return;
  }
  const failed = d && (d.state === 'error' || d.state === 'cancelled');
  const progress = d && d.size ? d.received / d.size : 0;
  wire.style.transform = `scaleX(${progress})`;
  viewer.rendered = null;
  const status = failed
    ? [el('p', { class: 'viewer-note' }, `${d.error || 'Stopped'}.`), el('button', { class: 'btn sm', type: 'button', onclick: () => { mesh.forgetDownload(key); openViewer(key); } }, 'Try again')]
    : [el('p', { class: 'viewer-wait' }, el('span', {}, d?.state === 'active' ? `Receiving ${Math.floor(progress * 100)}%` : 'Starting'), d?.speed ? el('span', { class: 'mono' }, `${fmtSize(d.speed)}/s`) : null)];
  body.replaceChildren(...status.filter(Boolean));
}

$('viewer-close').addEventListener('click', closeViewer);
$('viewer-prev').addEventListener('click', () => viewerStep(-1));
$('viewer-next').addEventListener('click', () => viewerStep(1));
$('viewer-save').addEventListener('click', () => {
  const d = mesh.downloads.get(viewer.key);
  if (d?.blob) { saveToDisk(d); viewerShow(); }
});
// Click on the dark area around the content closes, like a lightbox.
$('viewer-body').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeViewer(); });
mesh.addEventListener('progress', (e) => { if (e.detail?.key === viewer.key) viewerShow(); });

// Closing the tab takes your files offline for everyone: say so.
addEventListener('beforeunload', (e) => {
  if (shelf.size && linked().length) e.preventDefault();
});

// ---------- go ----------

if (matchMedia('(pointer: coarse)').matches) $('drop-lead').textContent = 'Tap to choose files or photos';
if (!('RTCPeerConnection' in window)) {
  $('bar-status').textContent = "This browser can't make direct links (WebRTC is off).";
} else {
  mesh.setRooms(rooms());
}
render();
// Sections that show up later come in quietly, not with the first-paint pour.
setTimeout(() => document.documentElement.classList.add('settled'), 1200);

// Handy when debugging from the console; holds no secrets.
window.sharerare = { mesh, shelf };
