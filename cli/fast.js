// The fast path between two command-line clients: file bytes over one TLS
// socket instead of a WebRTC data channel. WebRTC tops out around 45 MB/s
// (its SCTP stack), a TLS socket runs at disk or network speed.
//
// It keeps the same guarantees as the data channel:
//
//   Who: the downloader makes a fresh random key and identity for each file
//   and sends them to the sender inside the WebRTC link, which is already
//   DTLS-encrypted end to end. Only that device ever learns them. The socket
//   uses TLS 1.2 with ECDHE-PSK: both sides prove they hold the key (mutual
//   authentication), and the ECDHE exchange gives forward secrecy. No
//   certificates, no crypto of our own.
//
//   Where: each side only talks to the address the WebRTC link already uses,
//   taken from its own ICE stats, never from a message. So the local-network
//   rule (and the --internet rule for paired devices) carries over: an
//   address WebRTC was not allowed to use can't be used here either.
//
//   When: the downloader listens only while it is waiting for a sender, drops
//   connections from any other address before TLS starts, and each key works
//   once. If the socket can't be set up (a firewall, another route), the
//   bytes go over the data channel as before. A browser never sees any of
//   this: it doesn't announce `tcp` in its hello, so it is never offered.

import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { isLanAddress } from './lan.js';

const TLS = { ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };
const OFFER_TTL = 20_000;    // how long an offer waits for the sender
const CONNECT_TIMEOUT = 4_000; // how long the sender tries before falling back
const PROGRESS_EVERY = 4 * 1024 * 1024;
const READ_BLOCK = 1024 * 1024;

const bare = (address) => String(address || '').toLowerCase().replace(/^::ffff:/, '').split('%')[0];

// The two ends of the route the WebRTC link actually uses.
export async function linkAddresses(pc) {
  const stats = await pc.getStats();
  let pair = null;
  stats.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
  if (!pair) stats.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
  const remote = pair && stats.get(pair.remoteCandidateId);
  const address = bare(remote?.address ?? remote?.ip);
  return address ? { remote: address } : null;
}

// May bytes go to or come from this address? The same rule as for ICE
// candidates (cli/lan.js): local addresses, or any direct address when
// --internet is on and the device is paired. Link-local IPv6 needs an
// interface scope ICE stats don't give, so it stays on the data channel.
export const allowedAddress = (address, { internet = false } = {}) => {
  if (!address || address.startsWith('fe80:') || address === '127.0.0.1' || address === '::1') return false;
  return isLanAddress(address) || internet;
};

export const validOffer = (offer) => Boolean(offer) && Number.isInteger(offer.port) && offer.port > 0 && offer.port < 65536
  && /^[0-9a-f]{64}$/.test(offer.key) && /^[0-9a-f]{32}$/.test(offer.id);

export class FastPath {
  // mesh: the CliMesh. port: where to listen (0 = any free port).
  constructor(mesh, { port = 0, connectTimeout = CONNECT_TIMEOUT } = {}) {
    this.mesh = mesh;
    this.port = port;
    this.connectTimeout = connectTimeout;
    this.server = null;
    this.listening = null;
    this.pending = new Map(); // identity -> { key, address, attach, timer }
    this.sockets = new Set();
  }

  // ---------- downloader: listen, hand out a one-time key ----------

  async offer(peer, d) {
    if (!peer.hello?.tcp || !peer.pc) return null;
    const link = await linkAddresses(peer.pc);
    if (!link || !allowedAddress(link.remote, this.mesh.filterFor(peer))) return null;
    const port = await this.listen();
    if (!port) return null;
    const id = randomBytes(16).toString('hex');
    const key = randomBytes(32);
    const entry = {
      key, address: link.remote,
      attach: (socket) => this.attach(peer, d, socket),
      timer: setTimeout(() => this.forget(id), OFFER_TTL),
    };
    this.pending.set(id, entry);
    d.fastClose = () => {
      this.forget(id);
      if (d.socket) { d.socket.destroy(); d.socket = null; }
    };
    return { port, key: key.toString('hex'), id };
  }

  forget(id) {
    const entry = this.pending.get(id);
    if (entry) { clearTimeout(entry.timer); entry.key.fill(0); this.pending.delete(id); }
    this.idle();
  }

  listen() {
    if (this.listening) return this.listening;
    const server = (this.server = tls.createServer({
      ...TLS,
      handshakeTimeout: 5_000,
      pskCallback: (socket, identity) => {
        const entry = this.pending.get(identity);
        if (!entry || bare(socket.remoteAddress) !== entry.address) return null;
        socket.fastEntry = { ...entry, key: Buffer.from(entry.key) }; // one use only
        this.forget(identity);
        return socket.fastEntry.key;
      },
    }));
    // Drop anyone but the devices we are waiting for before TLS even starts.
    server.on('connection', (raw) => {
      const from = bare(raw.remoteAddress);
      if (![...this.pending.values()].some((e) => e.address === from)) raw.destroy();
    });
    server.on('secureConnection', (socket) => {
      const entry = socket.fastEntry;
      if (!entry) return socket.destroy();
      entry.key.fill(0);
      this.sockets.add(socket);
      socket.on('close', () => { this.sockets.delete(socket); this.idle(); });
      entry.attach(socket);
    });
    server.on('tlsClientError', () => {});
    const tryListen = (host) => new Promise((resolve) => {
      const onError = (e) => { server.off('listening', onListening); resolve(e); };
      const onListening = () => { server.off('error', onError); resolve(null); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen({ port: this.port, host, ipv6Only: false });
    });
    this.listening = (async () => {
      let error = await tryListen('::');
      if (error?.code === 'EAFNOSUPPORT' || error?.code === 'EADDRNOTAVAIL') error = await tryListen('0.0.0.0');
      if (error) { this.server = this.listening = null; return 0; }
      server.on('error', () => {});
      return server.address().port;
    })();
    return this.listening;
  }

  // Stop listening once nobody is expected and nothing is running.
  idle() {
    if (this.pending.size || this.sockets.size || !this.server) return;
    const server = this.server;
    const ready = this.listening;
    this.server = this.listening = null;
    ready.then(() => server.close()).catch(() => {});
  }

  attach(peer, d, socket) {
    if (d.state !== 'starting' && d.state !== 'active') return socket.destroy();
    d.socket = socket;
    d.route = 'tcp';
    socket.on('data', (bytes) => this.mesh.receive(d, peer, bytes));
    socket.on('error', () => {});
    socket.on('close', () => {
      d.socket = null;
      if (d.state === 'starting' || d.state === 'active') this.mesh.endDownload(d, 'error', 'Connection lost');
    });
    // The size comes over the data channel and may land after the first bytes.
    if (d.state === 'starting') {
      socket.pause();
      const onTransfer = (e) => {
        if (e.detail !== d || d.state === 'starting') return;
        this.mesh.removeEventListener('transfer', onTransfer);
        if (d.state === 'active') socket.resume();
      };
      this.mesh.addEventListener('transfer', onTransfer);
    }
  }

  // ---------- sender: connect back, stream the file ----------

  // Resolves true once the socket is up and the file is on its way, false
  // to have the caller use the data channel instead.
  async serve(peer, upload, blob, offer) {
    if (!validOffer(offer) || !peer.pc) return false;
    // Nothing to gain for an empty file. And a device whose port silently
    // swallowed one attempt (a firewall) would cost every later file the
    // same wait: stay on the data channel with it for as long as it is linked.
    if (!blob.size || peer.fastDown) return false;
    const link = await linkAddresses(peer.pc);
    if (!link || !allowedAddress(link.remote, this.mesh.filterFor(peer))) return false;
    const psk = Buffer.from(offer.key, 'hex');
    const socket = await new Promise((resolve) => {
      const s = tls.connect({
        ...TLS,
        host: link.remote,
        port: offer.port,
        pskCallback: () => ({ psk, identity: offer.id }),
        checkServerIdentity: () => undefined, // no certificate: the key is the identity
      });
      const timer = setTimeout(() => { s.destroy(); peer.fastDown = true; resolve(null); }, this.connectTimeout);
      s.once('secureConnect', () => { clearTimeout(timer); resolve(s); });
      s.once('error', () => { clearTimeout(timer); resolve(null); });
    });
    psk.fill(0);
    if (!socket) return false;
    if (upload.channel.readyState !== 'open') { socket.destroy(); return true; }
    upload.route = 'tcp';
    socket.on('error', () => {});
    upload.channel.addEventListener('close', () => socket.destroy(), { once: true });
    this.stream(peer, upload, blob, socket).catch(() => {
      socket.destroy();
      this.mesh.endUpload(upload);
    });
    return true;
  }

  async stream(peer, upload, blob, socket) {
    let reported = 0;
    for (let offset = 0; offset < blob.size; offset += READ_BLOCK) {
      const chunk = new Uint8Array(await blob.slice(offset, offset + READ_BLOCK).arrayBuffer());
      if (socket.destroyed) throw new Error('closed');
      if (!socket.write(chunk)) {
        await new Promise((resolve, reject) => {
          const drained = () => { socket.off('close', closed); resolve(); };
          const closed = () => { socket.off('drain', drained); reject(new Error('closed')); };
          socket.once('drain', drained);
          socket.once('close', closed);
        });
      }
      upload.sent += chunk.byteLength;
      peer.tx += chunk.byteLength;
      if (upload.sent - reported >= PROGRESS_EVERY) { reported = upload.sent; this.mesh.emit('upload', upload); }
    }
    socket.end();
    this.mesh.emit('upload', upload);
  }

  close() {
    for (const id of [...this.pending.keys()]) this.forget(id);
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
  }
}
