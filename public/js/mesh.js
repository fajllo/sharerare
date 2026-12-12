// Sharerare mesh: signaling + direct WebRTC links + the file transfer protocol.
//
// What goes where:
//   Signaling server (Cloudflare): random peer ids, SDP, ICE candidates. Nothing else.
//   Direct link (WebRTC, DTLS-encrypted): device names, file lists, file bytes.
//
// By default there is no STUN or TURN server. Without them a browser only
// offers its local-network addresses, so a link can only form between devices
// that can reach each other directly on the local network.
//
// Opt-in ("Allow links over the internet"): for devices paired by code, and
// only when this device has the setting on, a STUN server tells the browser
// its public address so two devices on different networks can still connect
// directly. On the same network the local route still wins (it has the
// highest priority). There is never a TURN relay: bytes never pass through a
// server either way.

const ICE_SERVERS = [];
const STUN = [{ urls: 'stun:stun.cloudflare.com:3478' }];
const CONNECT_TIMEOUT = 12_000;
const RETRY_DELAYS = [3_000, 8_000, 20_000, 45_000];
// Heartbeat on every live link. Some browsers (Safari on iOS) take minutes to
// notice that the other side closed or vanished, so silence means gone.
// Generous, because background tabs may only run timers once a minute.
const HEARTBEAT_EVERY = 10_000;
const HEARTBEAT_TIMEOUT = 75_000;
const BUFFER_HIGH = 2 * 1024 * 1024;
const BUFFER_LOW = 512 * 1024;
const READ_BLOCK = 4 * 1024 * 1024;
// The WebRTC send buffer only measures network congestion. Limit uncommitted
// disk writes independently, including when an older sender ignores credits.
const WRITE_WINDOW = 16 * 1024 * 1024;
const COALESCE_BYTES = 32 * 1024 * 1024;
const MAX_SHELF_ITEMS = 500;
const MAX_TEXT = 20_000;

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomFrom(alphabet, length) {
  // Rejection sampling keeps the distribution uniform.
  const out = [];
  const limit = 256 - (256 % alphabet.length);
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < limit && out.length < length) out.push(alphabet[b % alphabet.length]);
    }
  }
  return out.join('');
}
export const randomId = (length = 24) => randomFrom(ID_ALPHABET, length);
export const randomCode = () => randomFrom(CODE_ALPHABET, 6);
export const isCode = (s) => /^[A-HJ-NP-Z2-9]{6}$/.test(s);

const bare = (address) => String(address || '').toLowerCase().split('%')[0];
const isIPv4 = (a) => /^\d+\.\d+\.\d+\.\d+$/.test(a);
const isIPv6 = (a) => a.includes(':') && /^[0-9a-f:.]+$/.test(a);

// An address a device on the local network can have: a private, link-local,
// unique-local or loopback IP address, or an mDNS name (browsers hide their
// local addresses behind those). Strict on purpose: a public address is not
// local, and neither is any other host name.
export function isLocalAddress(address) {
  const a = bare(address);
  if (/^[a-z0-9-]+\.local$/.test(a)) return true;
  if (isIPv4(a)) {
    const [x, y] = a.split('.').map(Number);
    return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254);
  }
  if (isIPv6(a)) {
    const first = parseInt(a.split(':')[0] || '0', 16);
    return a === '::1' || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

// The address in an ICE candidate line ("candidate:1 1 UDP 2122 192.168.1.7 5000 typ host").
export function candidateAddress(line) {
  const parts = String(line || '').replace(/^a=/, '').trim().split(/\s+/);
  return parts[0]?.startsWith('candidate:') && parts.length >= 8 ? parts[4] : null;
}

// May a link use the address in this candidate? A local one always. Any
// other only with `internet`: a paired device, and "Allow links over the
// internet" on. A browser only ever offers local addresses of its own, but
// it would happily dial whatever address the other side sends, so what
// arrives is checked too. Without this, anyone in the same pairing room (a
// stranger behind the same public address, or someone who guessed a code)
// could link from anywhere by offering a public address.
export function candidateAllowed(line, { internet = false } = {}) {
  const address = candidateAddress(line);
  return address !== null && (internet || isLocalAddress(address));
}

// Why a paired device has no link, in words the page can act on. Two devices
// on different networks (two phones on mobile data, say) can only link over
// the internet, and only when both allow it.
//   'allow'   this device doesn't allow internet links (and needs to)
//   'theirs'  this one does, the other doesn't (yet)
//   'carrier' both do, and it still fails: no direct path (common on mobile
//             data, where carriers put phones behind a shared address)
//   'lan'     not paired, or nothing known about the other side: the old
//             same-Wi-Fi advice
//   null      nothing wrong yet (linked, or still trying on the same network)
// `about` is what the other device said through the pairing room ({ wan, net }),
// `tried` whether an attempt to link has failed since anything changed.
export function whyNoLink({ state, paired, about, tried = false }, { wan, net }) {
  if (state === 'connected') return null;
  const apart = !!(about?.net && net && about.net !== net);
  // On the same network a link can still come up by itself: wait for it to fail.
  if (!apart && state !== 'unreachable') return null;
  if (!paired) return 'lan';
  if (!wan) return 'allow';
  if (about && !about.wan) return 'theirs';
  // Stays said while it retries: the next try goes the same way.
  if (about?.wan) return state === 'unreachable' || tried ? 'carrier' : null;
  return state === 'unreachable' ? 'lan' : null; // an older page that says nothing
}

const hextets = (a) => {
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  return [...h, ...(tail === undefined ? [] : new Array(Math.max(0, 8 - h.length - t.length)).fill('0')), ...t].map((g) => parseInt(g, 16) || 0);
};

// Which way a link goes, from the two candidates of the route it uses:
// 'internet' when either end is an address learned from a STUN server or a
// relay, or a public address. Two public IPv6 addresses in the same /64 are
// neighbours on one network (most home routers hand those out), so that is
// still 'lan'. An end the browser doesn't name (mDNS) counts as local.
export function routeOfPair(local, remote) {
  const ends = [local, remote].filter(Boolean);
  if (ends.some((c) => c.candidateType === 'srflx' || c.candidateType === 'relay')) return 'internet';
  const [l, r] = [local, remote].map((c) => bare(c?.address ?? c?.ip));
  const isPublic = (a) => (isIPv4(a) || isIPv6(a)) && !isLocalAddress(a);
  if (!isPublic(l) && !isPublic(r)) return 'lan';
  const neighbours = isIPv6(l) && isIPv6(r) && !isIPv4(l) && !isIPv4(r) && hextets(l).slice(0, 4).join(':') === hextets(r).slice(0, 4).join(':');
  return neighbours ? 'lan' : 'internet';
}

// How long a round trip over a link takes, in milliseconds, from the route it
// uses (the browser measures it with its own keep-alive checks). Null when
// the browser doesn't say, or says something that can't be true.
export function rttOfPair(pair) {
  const seconds = pair?.currentRoundTripTime;
  return typeof seconds === 'number' && seconds >= 0 && seconds < 60 ? seconds * 1000 : null;
}

// What a link says about itself, for the page's route line: the address at
// each end (when the browser gives one: it keeps local ones to itself), how
// each end was reached, the protocol and the encryption. Everything here comes
// from the browser's own report of the route in use, never from the other
// device, and anything that isn't what it should be is left out.
const DTLS = { FEFD: 'DTLS 1.2', FEFC: 'DTLS 1.3' };
const NETWORKS = { wifi: 'Wi‑Fi', ethernet: 'Ethernet', cellular: 'Mobile data', vpn: 'VPN' };
function endOfLink(candidate) {
  const raw = typeof candidate?.address === 'string' ? bare(candidate.address) : '';
  const address = isIPv4(raw) || isIPv6(raw) ? raw : null;
  return {
    address,
    port: address && Number.isInteger(candidate.port) && candidate.port > 0 && candidate.port < 65536 ? candidate.port : null,
    public: address ? !isLocalAddress(address) : null,
    // 'host' is the device's own address; the others are the address its network gave it
    behindNat: ['srflx', 'prflx'].includes(candidate?.candidateType),
    network: NETWORKS[candidate?.networkType] ?? null,
  };
}
export function linkFacts(found) {
  const protocol = String(found?.local?.protocol || '').toLowerCase();
  const cipher = String(found?.transport?.dtlsCipher || '');
  return {
    rtt: rttOfPair(found?.pair),
    protocol: protocol === 'udp' || protocol === 'tcp' ? protocol.toUpperCase() : null,
    tls: DTLS[found?.transport?.tlsVersion] ?? null,
    cipher: /^[A-Z0-9_]{4,60}$/.test(cipher) ? cipher : null,
    local: endOfLink(found?.local),
    remote: endOfLink(found?.remote),
  };
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
// Names from other devices end up in a terminal as well as on a page: no
// control characters (a terminal obeys them) and none that reorder text.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
export const cleanLabel = (v, max) => (typeof v === 'string' ? v.replace(UNSAFE, '').trim().slice(0, max) : '');
// A note keeps its tabs and line breaks, and nothing else a terminal would act on.
export const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').slice(0, max) : '');
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

// A file's folder inside a shared folder ("Holiday/day 2"). Untrusted: only
// plain segments survive, so it can never point outside where it is saved.
export function cleanDir(dir) {
  if (typeof dir !== 'string') return '';
  return dir.split(/[\\/]+/)
    .map((part) => part.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100))
    .filter((part) => part && part !== '.' && part !== '..')
    .slice(0, 16)
    .join('/')
    .slice(0, 300);
}

// Everything a peer tells us is untrusted input.
function cleanShelf(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of items.slice(0, MAX_SHELF_ITEMS)) {
    if (!raw || typeof raw !== 'object') continue;
    const id = str(raw.id, 40);
    if (!/^[a-z0-9]{8,40}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const thumb = str(raw.thumb, 40_000);
    out.push({
      id,
      name: cleanLabel(raw.name, 255) || 'file',
      dir: raw.kind === 'text' ? undefined : cleanDir(raw.dir) || undefined,
      size: num(raw.size),
      type: /^[\w.+-]+\/[\w.+-]+$/.test(raw.type) ? raw.type.slice(0, 100) : 'application/octet-stream',
      kind: raw.kind === 'text' ? 'text' : 'file',
      text: raw.kind === 'text' ? cleanText(raw.text, MAX_TEXT) : undefined,
      thumb: /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(thumb) ? thumb : undefined,
      addedAt: num(raw.addedAt),
    });
  }
  return out;
}

// What the signaling server says about the network it sees a socket on.
function cleanNet(raw) {
  if (!raw || typeof raw !== 'object' || !/^[A-Z2-9]{4}$/.test(raw.id)) return null;
  return { id: raw.id, family: raw.family === 'IPv4' || raw.family === 'IPv6' ? raw.family : null, via: str(raw.via, 60) || null };
}

// One WebSocket to one signaling room, with automatic reconnect.
class Signal {
  constructor(origin, room, peerId, { key, onMessage, onState }) {
    this.origin = origin;
    this.room = room;
    this.peerId = peerId;
    this.key = key;
    this.onMessage = onMessage;
    this.onState = onState;
    this.open = false;
    this.closed = false;
    this.attempts = 0;
    this.net = null; // the network the server sees this socket on
    this.connect();
  }

  // Drop the socket and let the normal reconnect open a fresh one.
  redial() {
    if (!this.closed && this.ws?.readyState === 1) this.ws.close();
  }

  connect() {
    if (this.closed) return;
    const { protocol, host } = new URL(this.origin);
    const scheme = protocol === 'https:' ? 'wss' : 'ws';
    // The key proves a reconnect is ours: nobody else can take over this peer id.
    const query = `peer=${this.peerId}${this.key ? `&key=${this.key}` : ''}${this.room ? `&room=${this.room}` : ''}`;
    const ws = (this.ws = new WebSocket(`${scheme}://${host}/ws?${query}`));
    ws.onopen = () => {
      this.open = true;
      this.attempts = 0;
      this.ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25_000);
      this.onState(this);
    };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.onMessage(this, msg);
    };
    ws.onclose = () => {
      clearInterval(this.ping);
      const wasOpen = this.open;
      this.open = false;
      if (wasOpen || this.attempts === 0) this.onState(this);
      if (this.closed) return;
      const delay = Math.min(15_000, 700 * 2 ** this.attempts++) * (0.8 + Math.random() * 0.4);
      this.timer = setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => {};
  }

  send(message) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    try { this.ws?.close(); } catch {}
  }
}

export class Mesh extends EventTarget {
  // getHello(): { name, device }      what we tell peers about ourselves
  // getShelf(): [{ id, name, ... }]    metadata of what we're sharing
  // getBlob(id): Blob | null           the bytes behind a shelf item
  // origin: the site to signal through. Defaults to the page's own; the
  // command-line client (cli/) passes it, since it has no page.
  constructor({ getHello, getShelf, getBlob, origin = location.origin }) {
    super();
    this.origin = origin;
    this.id = randomId();
    this.key = randomId(); // known to us and the signaling server only
    this.getHello = getHello;
    this.getShelf = getShelf;
    this.getBlob = getBlob;
    this.net = null;   // { id, family, via }: the network the signaling server sees us on
    this.split = null; // [net, net, ...] when our sockets are seen on different networks
    this.netRedials = 0;
    this.wan = false; // allow internet links with paired devices (see top of file)
    this.heartbeat = { every: HEARTBEAT_EVERY, timeout: HEARTBEAT_TIMEOUT };
    this.beat = setInterval(() => this.checkLinks(), 1_000);
    this.peers = new Map();
    this.signals = new Map();
    this.downloads = new Map(); // `${peerId}:${itemId}` -> download
    this.uploads = new Set();
    if (typeof addEventListener === 'function') addEventListener('pagehide', () => this.broadcast({ t: 'bye' }));
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  // ---------- rooms ----------

  // rooms: array of '' (this network) and/or pairing codes.
  setRooms(rooms) {
    const wanted = new Set(rooms);
    for (const [room, signal] of this.signals) {
      if (wanted.has(room)) continue;
      signal.close();
      this.signals.delete(room);
      for (const peer of [...this.peers.values()]) {
        if (!peer.rooms.delete(room)) continue;
        // We chose to leave this room (hiding, unpairing): drop peers we only
        // knew through it, and tell them, so they drop us too.
        if (peer.rooms.size === 0) this.removePeer(peer, { farewell: true });
      }
    }
    for (const room of wanted) {
      if (this.signals.has(room)) continue;
      this.signals.set(room, new Signal(this.origin, room, this.id, {
        key: this.key,
        onMessage: (signal, msg) => this.onSignalMessage(signal, msg),
        onState: () => this.emit('signal'),
      }));
    }
    this.emit('signal');
  }

  get online() {
    return [...this.signals.values()].some((s) => s.open);
  }

  onSignalMessage(signal, msg) {
    const room = signal.room;
    if (msg.t === 'peers' && Array.isArray(msg.peers)) {
      signal.net = cleanNet(msg.net);
      signal.listed = true; // the room has told us who is in it
      this.reviewNet();
      const present = new Set(msg.peers);
      for (const peer of [...this.peers.values()]) {
        if (peer.rooms.has(room) && !present.has(peer.id)) this.roomLeave(peer, room);
      }
      for (const id of present) this.roomJoin(id, room);
    } else if (msg.t === 'join') {
      this.roomJoin(msg.peer, room);
    } else if (msg.t === 'leave') {
      const peer = this.peers.get(msg.peer);
      if (peer) this.roomLeave(peer, room);
    } else if (msg.t === 'signal') {
      const peer = this.roomJoin(msg.from, room);
      if (peer && msg.data) this.onRtcSignal(peer, msg.data).catch(() => {});
    }
  }

  // Each room has its own socket, and a phone may send one over Wi-Fi and
  // another over mobile data (seen in practice when Wi-Fi DNS hiccups). The
  // network room's socket decides who finds us, so if it disagrees with the
  // others, redial it a couple of times to give it a chance to take the same
  // route. If it still disagrees, `split` lets the UI say so.
  reviewNet() {
    const home = this.signals.get('');
    const seen = [...this.signals.values()].map((s) => s.net).filter(Boolean);
    const net = home?.net ?? seen[0] ?? null;
    const others = [...new Map(seen.filter((n) => net && n.id !== net.id).map((n) => [n.id, n])).values()];
    if (!others.length) this.netRedials = 0;
    else if (home?.net && this.netRedials < 2) {
      this.netRedials++;
      clearTimeout(this.netTimer);
      this.netTimer = setTimeout(() => home.redial(), 1_200);
    }
    const split = others.length && this.netRedials >= 2 ? [net, ...others] : null;
    const changed = this.net?.id !== net?.id || (this.split?.length ?? 0) !== (split?.length ?? 0);
    this.net = net;
    this.split = split;
    if (changed) {
      this.broadcast(this.helloMessage());
      for (const peer of this.peers.values()) this.tellAbout(peer);
      this.emit('signal');
    }
  }

  // Through the pairing room, before any link: whether this device allows
  // internet links, and the network the pairing service sees it on. Only to
  // paired devices; a stranger behind the same address learns nothing.
  tellAbout(peer) {
    if (this.paired(peer)) this.signalTo(peer, { about: { wan: this.wan, net: this.net?.id ?? null } });
  }

  helloMessage() {
    // `via` is the provider's name, as the pairing service told this device.
    return { t: 'hello', ...this.getHello(), net: this.net?.id, via: this.net?.via || undefined };
  }

  roomJoin(id, room) {
    if (typeof id !== 'string' || id === this.id) return null;
    let peer = this.peers.get(id);
    if (!peer) {
      peer = {
        id,
        rooms: new Set([room]),
        initiator: this.id < id, // deterministic: exactly one side makes the offer
        state: 'connecting',
        hello: null,
        shelf: [],
        pc: null,
        ctrl: null,
        sid: null,
        queued: [],
        retry: 0,
        rx: 0,
        tx: 0,
        since: Date.now(),
      };
      this.peers.set(id, peer);
      this.emit('peers');
      this.tellAbout(peer);
      if (peer.initiator) this.connect(peer);
      else this.armTimeout(peer);
    } else {
      const fresh = !peer.rooms.has(room);
      peer.rooms.add(room);
      if (fresh && room !== '') this.tellAbout(peer);
      if (peer.state === 'unreachable' && peer.initiator) this.connect(peer);
    }
    return peer;
  }

  roomLeave(peer, room) {
    peer.rooms.delete(room);
    // A live direct link outlives the signaling socket (e.g. the internet
    // dropped but the LAN is fine). Only forget peers we can't talk to.
    if (peer.rooms.size === 0 && peer.state !== 'connected') this.removePeer(peer);
  }

  signalTo(peer, data) {
    for (const room of peer.rooms) {
      const signal = this.signals.get(room);
      if (signal?.open) return signal.send({ t: 'signal', to: peer.id, data });
    }
  }

  // ---------- WebRTC link ----------

  iceServersFor(peer) {
    return this.wan && this.paired(peer) ? STUN : ICE_SERVERS;
  }

  setWan(on) {
    if (this.wan === on) return;
    this.wan = on;
    for (const peer of this.peers.values()) {
      if (!this.paired(peer)) continue;
      this.tellAbout(peer);
      if (on && peer.state !== 'connected') {
        // Try again now that an internet route is allowed.
        peer.retry = 0;
        if (peer.initiator) this.connect(peer);
        else this.signalTo(peer, { poke: true });
      } else if (!on && peer.route === 'internet') this.linkLost(peer);
    }
  }

  // May this device link over the internet with that one? Only when it was
  // paired by code and "Allow links over the internet" is on here.
  internetOk(peer) {
    return this.wan && this.paired(peer);
  }

  // The route a link uses right now, as the browser reports it: the pair of
  // addresses it settled on (one at each end), or null.
  async pairOf(pc) {
    try {
      const stats = await pc.getStats();
      let pair = null;
      let transport = null;
      stats.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) { transport = s; pair = stats.get(s.selectedCandidatePairId); } });
      if (!pair) stats.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
      return pair ? { pair, transport, local: stats.get(pair.localCandidateId), remote: stats.get(pair.remoteCandidateId) } : null;
    } catch {
      return null;
    }
  }

  // Which way the bytes go: 'lan' or 'internet' (null if the browser won't
  // say). Shown on the device chip, and checked before a link is used.
  async routeOf(pc) {
    const found = await this.pairOf(pc);
    return found ? routeOfPair(found.local, found.remote) : null;
  }

  // What a live link reports now (linkFacts): the round trip in ms, the
  // addresses, the protocol, the encryption. Kept on the peer as `facts` (and
  // the round trip as `rtt`) for the page's route line; null until known.
  async measure(peer) {
    const pc = peer.pc;
    if (!pc || peer.state !== 'connected') return null;
    const found = await this.pairOf(pc);
    if (peer.pc !== pc) return null;
    peer.facts = linkFacts(found);
    peer.rtt = peer.facts.rtt;
    return peer.rtt;
  }

  // How many bytes have left this device for a peer. `peer.tx` counts what
  // was handed to the link, and that comes in bursts: pump() fills a
  // channel's buffer, then waits for it to drain. What still waits in a
  // buffer has not gone anywhere, so it is not counted until it has.
  sentTo(peer) {
    let waiting = 0;
    for (const upload of this.uploads) if (upload.peerId === peer.id) waiting += upload.channel?.bufferedAmount || 0;
    return Math.max(0, peer.tx - waiting);
  }

  newPc(peer, sid) {
    this.closePc(peer);
    const pc = (peer.pc = new RTCPeerConnection({ iceServers: this.iceServersFor(peer) }));
    peer.sid = sid;
    peer.queued = [];
    pc.onicecandidate = (e) => {
      if (e.candidate && peer.pc === pc) this.signalTo(peer, { candidate: e.candidate.toJSON(), sid });
    };
    pc.onconnectionstatechange = () => {
      if (peer.pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'failed') this.linkLost(peer);
      else if (s === 'disconnected') {
        // Often recovers by itself (Wi-Fi roam, sleep). Give it a moment.
        clearTimeout(peer.graceTimer);
        peer.graceTimer = setTimeout(() => {
          if (peer.pc === pc && pc.connectionState !== 'connected') this.linkLost(peer);
        }, 6_000);
      } else if (s === 'connected') clearTimeout(peer.graceTimer);
    };
    pc.ondatachannel = (e) => {
      if (peer.pc !== pc) return;
      if (e.channel.label === 'ctrl') this.setupCtrl(peer, e.channel);
      else this.serveFile(peer, e.channel);
    };
    return pc;
  }

  closePc(peer) {
    clearTimeout(peer.connectTimer);
    clearTimeout(peer.graceTimer);
    const pc = peer.pc;
    peer.pc = null;
    peer.ctrl = null;
    peer.rtt = null;
    peer.facts = null;
    if (pc) {
      pc.onicecandidate = pc.onconnectionstatechange = pc.ondatachannel = null;
      try { pc.close(); } catch {}
    }
  }

  armTimeout(peer) {
    clearTimeout(peer.connectTimer);
    peer.connectTimer = setTimeout(() => {
      if (peer.state === 'connecting') this.linkLost(peer);
    }, CONNECT_TIMEOUT);
  }

  async connect(peer) {
    clearTimeout(peer.retryTimer);
    const sid = randomId(8);
    const pc = this.newPc(peer, sid);
    this.setState(peer, 'connecting');
    this.armTimeout(peer);
    this.setupCtrl(peer, pc.createDataChannel('ctrl'));
    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (peer.pc === pc) this.signalTo(peer, { sdp: pc.localDescription.toJSON(), sid });
    } catch {
      if (peer.pc === pc) this.linkLost(peer);
    }
  }

  async onRtcSignal(peer, data) {
    if (data.about && typeof data.about === 'object') {
      if (!this.paired(peer)) return; // only paired devices say this, and only to us
      const before = peer.about;
      peer.about = { wan: data.about.wan === true, net: typeof data.about.net === 'string' && /^[A-Z2-9]{4}$/.test(data.about.net) ? data.about.net : null };
      // The first word from them: answer, so they know about us too.
      if (!before) this.tellAbout(peer);
      // They just allowed internet links, and so do we: try again now.
      if (peer.about.wan && !before?.wan && this.internetOk(peer) && peer.state !== 'connected') {
        peer.retry = 0;
        if (peer.initiator && peer.state !== 'connecting') this.connect(peer);
      }
      this.emit('peers');
      return;
    }
    // Addresses the other side offers are untrusted: keep the local ones.
    const filter = { internet: this.internetOk(peer) };
    if (data.candidate && !candidateAllowed(data.candidate.candidate, filter)) return;
    if (typeof data.sdp?.sdp === 'string') {
      const sdp = data.sdp.sdp.split(/\r?\n/).filter((line) => !line.startsWith('a=candidate:') || candidateAllowed(line, filter)).join('\r\n');
      data = { ...data, sdp: { ...data.sdp, sdp } };
    }
    if (data.poke) {
      // The other side lost the link and asks us (the initiator) to redial.
      if (peer.initiator && peer.pc?.connectionState !== 'connected' && peer.state !== 'connecting') this.connect(peer);
      return;
    }
    if (data.sdp?.type === 'offer') {
      if (peer.initiator) return; // never happens with honest peers
      const pc = this.newPc(peer, data.sid);
      this.setState(peer, 'connecting');
      this.armTimeout(peer);
      await pc.setRemoteDescription(data.sdp);
      await pc.setLocalDescription(await pc.createAnswer());
      if (peer.pc !== pc) return;
      this.signalTo(peer, { sdp: pc.localDescription.toJSON(), sid: data.sid });
      await this.flushCandidates(peer);
    } else if (data.sdp?.type === 'answer') {
      if (data.sid !== peer.sid || peer.pc?.signalingState !== 'have-local-offer') return;
      await peer.pc.setRemoteDescription(data.sdp);
      await this.flushCandidates(peer);
    } else if (data.candidate) {
      if (data.sid !== peer.sid || !peer.pc) {
        // May belong to an offer that is still in flight.
        if (!peer.initiator) (peer.early ??= []).push(data);
        return;
      }
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate).catch(() => {});
      else peer.queued.push(data.candidate);
    }
  }

  async flushCandidates(peer) {
    const early = (peer.early || []).filter((d) => d.sid === peer.sid).map((d) => d.candidate);
    peer.early = [];
    const list = [...early, ...peer.queued];
    peer.queued = [];
    for (const c of list) await peer.pc?.addIceCandidate(c).catch(() => {});
  }

  setupCtrl(peer, channel) {
    const pc = peer.pc;
    peer.ctrl = channel;
    channel.onopen = async () => {
      if (peer.pc !== pc) return;
      // Before a word is said: a link that left the local network is dropped
      // unless that is allowed with this device. Offered addresses are
      // filtered already (onRtcSignal); this also covers a route the browser
      // found by itself, from where the other side's packets came.
      const route = await this.routeOf(pc);
      if (peer.pc !== pc || channel.readyState !== 'open') return;
      if (route === 'internet' && !this.internetOk(peer)) return this.linkLost(peer);
      clearTimeout(peer.connectTimer);
      peer.retry = 0;
      peer.linked = true; // has had a working direct link at least once
      peer.heard = Date.now();
      peer.beatSent = Date.now();
      peer.route = route;
      this.send(peer, this.helloMessage());
      this.send(peer, { t: 'shelf', items: this.getShelf() });
      this.setState(peer, 'connected');
    };
    channel.onmessage = (e) => {
      if (peer.pc !== pc || typeof e.data !== 'string') return;
      peer.heard = Date.now();
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.t === 'hb') return;
      if (msg.t === 'hello') {
        peer.hello = {
          name: cleanLabel(msg.name, 40) || 'Unnamed device',
          device: cleanLabel(msg.device, 20),
          net: /^[A-Z2-9]{4}$/.test(msg.net) ? msg.net : null,
          via: cleanLabel(msg.via, 60), // what it says its provider is: a label, not a fact
          tcp: msg.tcp === 1, // can take files over a direct TLS socket (cli/fast.js)
        };
        this.emit('peers');
      } else if (msg.t === 'shelf') {
        peer.shelf = cleanShelf(msg.items);
        peer.synced = true; // we have this peer's list at least once
        this.emit('shelf');
      } else if (msg.t === 'bye') {
        this.removePeer(peer);
      } else if (msg.t === 'requested' && typeof msg.id === 'string') {
        this.emit('requested', { peerId: peer.id, itemId: msg.id.slice(0, 40) });
      } else if (msg.t === 'saved' && typeof msg.id === 'string') {
        // The other device saved something it had only previewed.
        this.emit('saved', { peerId: peer.id, itemId: msg.id.slice(0, 40) });
      }
    };
    channel.onclose = () => {
      if (peer.pc === pc && this.peers.has(peer.id)) this.linkLost(peer);
    };
  }

  send(peer, message) {
    if (peer.ctrl?.readyState === 'open') {
      try { peer.ctrl.send(JSON.stringify(message)); } catch {}
    }
  }

  broadcast(message) {
    for (const peer of this.peers.values()) this.send(peer, message);
  }

  // Call whenever our own shelf or name changes.
  announce() {
    this.broadcast(this.helloMessage());
    this.broadcast({ t: 'shelf', items: this.getShelf() });
  }

  // Runs every second: send heartbeats, and give up on links that went quiet.
  checkLinks() {
    const now = Date.now();
    for (const peer of [...this.peers.values()]) {
      if (peer.state !== 'connected' || !peer.heard) continue;
      if (now - peer.heard > this.heartbeat.timeout) { this.linkLost(peer); continue; }
      if (now - (peer.beatSent || 0) >= this.heartbeat.every) {
        peer.beatSent = now;
        this.send(peer, { t: 'hb' });
      }
    }
  }

  setState(peer, state) {
    if (peer.state === state) return;
    const was = peer.state;
    peer.state = state;
    this.emit('peers', { peer, was });
  }

  linkLost(peer) {
    this.closePc(peer);
    this.failTransfers(peer.id);
    if (peer.rooms.size === 0) return this.removePeer(peer);
    peer.shelf = [];
    this.setState(peer, 'unreachable');
    this.emit('shelf');
    // Someone who only shares our public address and has never linked is most
    // likely on another network behind the same address (a mobile carrier
    // puts many phones behind one). Stop dialing after a few tries; a fresh
    // "join" from them starts over.
    if (!peer.linked && !this.paired(peer) && peer.retry >= RETRY_DELAYS.length) return;
    const delay = RETRY_DELAYS[Math.min(peer.retry++, RETRY_DELAYS.length - 1)];
    clearTimeout(peer.retryTimer);
    peer.retryTimer = setTimeout(() => {
      if (!this.peers.has(peer.id) || peer.state === 'connected') return;
      if (peer.initiator) this.connect(peer);
      else this.signalTo(peer, { poke: true });
    }, delay);
  }

  // Known through a pairing code, not only through the shared network.
  paired(peer) {
    return [...peer.rooms].some((room) => room !== '');
  }

  removePeer(peer, { farewell = false } = {}) {
    if (!this.peers.delete(peer.id)) return;
    clearTimeout(peer.retryTimer);
    if (farewell && peer.ctrl?.readyState === 'open') {
      // Say goodbye, give it a moment to leave, then close.
      this.send(peer, { t: 'bye' });
      setTimeout(() => this.closePc(peer), 300);
    } else this.closePc(peer);
    this.failTransfers(peer.id);
    this.emit('peers', { peer, removed: true });
    this.emit('shelf');
  }

  failTransfers(peerId) {
    for (const d of this.downloads.values()) {
      if (d.peerId === peerId && (d.state === 'starting' || d.state === 'active')) this.endDownload(d, 'error', 'The other device disconnected');
    }
    for (const u of [...this.uploads]) {
      if (u.peerId === peerId) this.endUpload(u);
    }
  }

  // ---------- receiving a file ----------

  // A preview was passed to the browser's download manager.
  tellRequested(peerId, itemId) {
    const peer = this.peers.get(peerId);
    if (peer) this.send(peer, { t: 'requested', id: itemId });
  }

  // A sink accepts write(ArrayBuffer), close() and abort(). Disk sinks opt
  // into flow control. The CLI and ZIP sinks still complete synchronously.
  download(peerId, item, { sink = null, preview = false } = {}) {
    const peer = this.peers.get(peerId);
    const key = `${peerId}:${item.id}`;
    const existing = this.downloads.get(key);
    if (existing && (existing.state === 'starting' || existing.state === 'active' || existing.state === 'saving')) return existing;
    if (!peer?.pc || peer.state !== 'connected') return null;

    const d = {
      key, peerId, itemId: item.id, name: item.name, type: item.type,
      size: item.size, received: 0, state: 'starting', error: null, blob: null,
      startedAt: performance.now(), speed: 0, parts: [], loose: [], looseBytes: 0, channel: null, sink,
      preview, asPreview: preview, // asPreview never changes: it says how the bytes were asked for
    };
    this.downloads.set(key, d);
    const channel = (d.channel = peer.pc.createDataChannel(`file:${randomId(8)}`));
    channel.binaryType = 'arraybuffer';
    channel.onopen = async () => {
      // A subclass (the command-line client) may offer a faster path for the
      // bytes. The answer comes back the same way, so a browser never sees it.
      const fast = this.fastOffer && !preview ? await Promise.resolve().then(() => this.fastOffer(peer, d)).catch(() => null) : null;
      if (d.state !== 'starting' || channel.readyState !== 'open') return d.fastClose?.();
      channel.send(JSON.stringify({ get: item.id, ...(preview ? { preview: true } : {}), ...(sink?.disk ? { credits: true } : {}), ...(fast ? { tcp: fast } : {}) }));
    };
    channel.onmessage = (e) => {
      if (d.state !== 'starting' && d.state !== 'active') return;
      if (typeof e.data === 'string') {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.err) return this.endDownload(d, 'error', 'No longer shared');
        if (d.state === 'starting' && Number.isFinite(msg.size)) {
          if (!Number.isSafeInteger(msg.size) || msg.size !== d.size) {
            return this.endDownload(d, 'error', 'The file changed on the other device');
          }
          d.state = 'active';
          d.startedAt = performance.now();
          if (d.size === 0) return this.finishDownload(d);
          this.emit('transfer', d);
        }
        return;
      }
      this.receive(d, peer, e.data);
    };
    channel.onclose = () => {
      if (d.state === 'starting' || d.state === 'active') this.endDownload(d, 'error', 'Connection lost');
    };
    this.emit('transfer', d);
    return d;
  }

  // File bytes, from the data channel or a faster path (cli/fast.js).
  receive(d, peer, data) {
    if (d.state !== 'active') return;
    const bytes = data.byteLength;
    d.received += bytes;
    peer.rx += bytes;
    if (d.received > d.size) return this.endDownload(d, 'error', 'Transfer was corrupted');
    if (d.sink) {
      // Existing CLI and ZIP sinks are synchronous. Serialize async writes,
      // and release credit only after the corresponding bytes reach the sink.
      if (d.received - (d.written || 0) > 4 * WRITE_WINDOW) {
        return this.endDownload(d, 'error', 'Disk too slow. Refresh both devices and retry');
      }
      const written = d.received;
      try {
        const pending = d.pending
          ? d.pending.then(() => { if (d.state === 'active' || d.state === 'saving') return d.sink.write(data); })
          : d.sink.write(data);
        if (pending?.then) {
          d.pending = Promise.resolve(pending).then(() => {
            d.written = written;
            if (d.sink.disk && d.state === 'active' && written - (d.credited || 0) >= READ_BLOCK) {
              d.credited = written;
              d.channel.send(JSON.stringify({ written }));
            }
          }).catch(() => {
            if (d.state === 'active' || d.state === 'saving') this.endDownload(d, 'error', 'Could not write the file');
          });
        } else d.written = written;
      } catch { return this.endDownload(d, 'error', 'Could not write the file'); }
    } else {
      d.loose.push(data);
      d.looseBytes += bytes;
      // Fold chunks into a Blob now and then so the browser can move them
      // off the JS heap (Chrome spills large blobs to disk).
      try {
        if (d.looseBytes >= COALESCE_BYTES) this.coalesce(d);
      } catch { return this.endDownload(d, 'error', 'Could not buffer the file'); }
    }
    const elapsed = (performance.now() - d.startedAt) / 1000;
    d.speed = elapsed > 0.25 ? d.received / elapsed : 0;
    if (d.received === d.size) this.finishDownload(d);
    else this.emit('progress', d);
  }

  coalesce(d) {
    if (!d.loose.length) return;
    d.parts.push(new Blob(d.loose));
    d.loose = [];
    d.looseBytes = 0;
  }

  async finishDownload(d) {
    try {
      if (d.sink) {
        if (d.pending || d.sink.disk) {
          d.state = 'saving';
          this.emit('transfer', d);
          await d.pending;
          if (d.state !== 'saving') return;
        }
        const closed = d.sink.close();
        if (closed?.then) await closed;
      } else {
        this.coalesce(d);
        d.blob = new Blob(d.parts, { type: d.type });
        d.parts = [];
      }
    } catch { return this.endDownload(d, 'error', 'Could not finish writing the file. Check free space and retry'); }
    if (d.state !== 'saving' && d.state !== 'active') return;
    try { d.channel.send(JSON.stringify({ done: true })); } catch {}
    this.endDownload(d, 'done');
  }

  endDownload(d, state, error = null) {
    d.state = state;
    d.error = error;
    try { d.fastClose?.(); } catch {}
    if (state !== 'done') {
      d.parts = []; d.loose = []; d.blob = null;
      try { Promise.resolve(d.sink?.abort()).catch(() => {}); } catch {}
    }
    const channel = d.channel;
    // Let the 'done' message flush before closing.
    setTimeout(() => { try { channel?.close(); } catch {} }, state === 'done' ? 500 : 0);
    this.emit('transfer', d);
  }

  cancelDownload(key) {
    const d = this.downloads.get(key);
    if (d && (d.state === 'starting' || d.state === 'active')) this.endDownload(d, 'cancelled');
  }

  forgetDownload(key) {
    this.cancelDownload(key);
    this.downloads.delete(key);
  }

  // ---------- sending a file ----------

  serveFile(peer, channel) {
    channel.binaryType = 'arraybuffer';
    let upload = null;
    channel.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (upload?.credits && Number.isSafeInteger(msg.written) && msg.written > upload.written && msg.written <= upload.sent) {
        upload.written = msg.written;
        upload.resume?.();
        return;
      }
      if (msg.done) {
        if (upload) { upload.sent = upload.size; upload.done = true; this.endUpload(upload); }
        try { channel.close(); } catch {}
        return;
      }
      if (typeof msg.get !== 'string' || upload) return;
      const blob = this.getBlob(msg.get);
      if (!blob) {
        channel.send(JSON.stringify({ err: 'gone' }));
        return;
      }
      upload = { peerId: peer.id, itemId: msg.get, size: blob.size, sent: 0, channel, preview: msg.preview === true, done: false };
      upload.credits = msg.credits === true;
      upload.written = 0;
      this.uploads.add(upload);
      channel.send(JSON.stringify({ size: blob.size }));
      this.emit('upload', upload);
      // The downloader offered a faster path (cli/fast.js); fall back to the
      // data channel when this side can't use it or can't reach it.
      const fast = msg.tcp && this.fastServe ? Promise.resolve().then(() => this.fastServe(peer, upload, blob, msg.tcp)).catch(() => false) : Promise.resolve(false);
      fast.then((used) => used || this.pump(peer, upload, blob)).catch(() => this.endUpload(upload));
    };
    channel.onclose = () => upload && this.endUpload(upload);
  }

  async pump(peer, upload, blob) {
    const channel = upload.channel;
    const max = peer.pc?.sctp?.maxMessageSize || 65_536;
    const chunk = Math.max(16_384, Math.min(max, 256 * 1024));
    channel.bufferedAmountLowThreshold = BUFFER_LOW;
    for (let offset = 0; offset < blob.size; offset += READ_BLOCK) {
      while (upload.credits && offset - upload.written >= WRITE_WINDOW) {
        if (!this.uploads.has(upload) || channel.readyState !== 'open') return;
        await new Promise((resolve) => { upload.resume = resolve; });
        upload.resume = null;
      }
      const block = await blob.slice(offset, offset + READ_BLOCK).arrayBuffer();
      for (let i = 0; i < block.byteLength; i += chunk) {
        if (channel.readyState !== 'open') return;
        if (channel.bufferedAmount > BUFFER_HIGH) {
          await new Promise((resolve, reject) => {
            const done = () => { channel.removeEventListener('close', fail); resolve(); };
            const fail = () => { channel.removeEventListener('bufferedamountlow', done); reject(new Error('closed')); };
            channel.addEventListener('bufferedamountlow', done, { once: true });
            channel.addEventListener('close', fail, { once: true });
          });
        }
        const piece = new Uint8Array(block, i, Math.min(chunk, block.byteLength - i));
        channel.send(piece);
        upload.sent += piece.byteLength;
        peer.tx += piece.byteLength;
      }
      this.emit('upload', upload);
    }
  }

  endUpload(upload) {
    if (!this.uploads.delete(upload)) return;
    upload.resume?.();
    this.emit('upload', upload);
  }
}
