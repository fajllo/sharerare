// The TLS fast path between two terminals (cli/fast.js): who may connect,
// where bytes may go, and that a key is good for one file only.

import test from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import net from 'node:net';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { FastPath, allowedAddress, validOffer } from '../cli/fast.js';
import { isLanAddress } from '../cli/lan.js';

const TLS = { ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };

test('bytes only go where WebRTC was allowed to go', () => {
  for (const a of ['192.168.1.7', '10.0.0.5', '172.20.1.1', 'fd12::1']) assert.equal(allowedAddress(a), true, a);
  for (const a of ['83.12.4.201', '2a02:a31a::1', '100.64.0.1', '', null]) assert.equal(allowedAddress(a), false, String(a));
  assert.equal(allowedAddress('83.12.4.201', { internet: true }), true, '--internet with a paired device');
  for (const a of ['127.0.0.1', '::1', 'fe80::1']) assert.equal(allowedAddress(a, { internet: true }), false, a);
});

test('offers that are not exactly a port, a 256-bit key and an id are ignored', () => {
  const good = { port: 5000, key: 'ab'.repeat(32), id: 'cd'.repeat(16) };
  assert.equal(validOffer(good), true);
  for (const bad of [null, {}, { ...good, port: 0 }, { ...good, port: 70000 }, { ...good, port: '5000' }, { ...good, key: 'ab'.repeat(16) },
    { ...good, key: 'zz'.repeat(32) }, { ...good, id: '../x' }, { ...good, id: 'cd'.repeat(16) + 'x' }]) {
    assert.equal(validOffer(bad), false, JSON.stringify(bad));
  }
});

// A machine address that counts as local, to stand in for "the other device".
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && isLanAddress(i.address))?.address;

// A mesh and peer just real enough for FastPath: the WebRTC link "uses" `address`.
function fakes(address) {
  const mesh = new EventTarget();
  mesh.filterFor = () => ({ internet: false });
  mesh.emit = (type, detail) => mesh.dispatchEvent(new CustomEvent(type, { detail }));
  mesh.received = [];
  mesh.receive = (d, peer, bytes) => { mesh.received.push(Buffer.from(bytes)); };
  mesh.endDownload = (d, state) => { d.state = state; };
  mesh.endUpload = () => {};
  const stats = new Map([
    ['T', { type: 'transport', selectedCandidatePairId: 'P' }],
    ['P', { type: 'candidate-pair', remoteCandidateId: 'R' }],
    ['R', { type: 'remote-candidate', ip: address }],
  ]);
  const peer = { hello: { tcp: true }, pc: { getStats: async () => stats }, tx: 0, rx: 0 };
  return { mesh, peer };
}

const handshake = (port, options) => new Promise((resolve) => {
  const s = tls.connect({ ...TLS, host: lan, port, checkServerIdentity: () => undefined, ...options });
  s.once('secureConnect', () => resolve({ ok: true, socket: s, cipher: s.getCipher().name, protocol: s.getProtocol() }));
  s.once('error', (e) => resolve({ ok: false, error: e.message }));
  s.once('close', () => resolve({ ok: false, error: 'closed' }));
});

test('only the device holding the one-time key gets in, once', { skip: lan ? false : 'no local-network address on this machine' }, async (t) => {
  const { mesh, peer } = fakes(lan);
  const fast = new FastPath(mesh);
  t.after(() => fast.close());
  const d = { state: 'active' };
  const offer = await fast.offer(peer, d);
  assert.equal(validOffer(offer), true);
  const right = { psk: Buffer.from(offer.key, 'hex'), identity: offer.id };

  // A wrong key, or the right identity with a guessed key: refused.
  assert.equal((await handshake(offer.port, { pskCallback: () => ({ ...right, psk: randomBytes(32) }) })).ok, false);
  assert.equal((await handshake(offer.port, { pskCallback: () => ({ psk: right.psk, identity: 'ff'.repeat(16) }) })).ok, false);
  // No PSK at all (a normal TLS client): refused.
  assert.equal((await handshake(offer.port, {})).ok, false);

  // The wrong-key attempt used the identity up: the key works once, so even
  // the right one is refused now. (An attacker can't learn the identity: it
  // only travels inside the encrypted WebRTC link.)
  assert.equal((await handshake(offer.port, { pskCallback: () => right })).ok, false);

  // A fresh offer: the right key gets in, with forward-secret TLS 1.2 ECDHE-PSK.
  const d2 = { state: 'active' };
  const offer2 = await fast.offer(peer, d2);
  const ok = await handshake(offer2.port, { pskCallback: () => ({ psk: Buffer.from(offer2.key, 'hex'), identity: offer2.id }) });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.cipher, 'ECDHE-PSK-CHACHA20-POLY1305');
  assert.equal(ok.protocol, 'TLSv1.2');
  ok.socket.write('hello');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(Buffer.concat(mesh.received).toString(), 'hello');
  ok.socket.destroy();

  // ...and not a second time.
  assert.equal((await handshake(offer2.port, { pskCallback: () => ({ psk: Buffer.from(offer2.key, 'hex'), identity: offer2.id }) })).ok, false);
});

test('connections from an address the link does not use are dropped before TLS', { skip: lan ? false : 'no local-network address on this machine' }, async (t) => {
  const { mesh, peer } = fakes('192.168.250.250'); // the "device" is somewhere else
  const fast = new FastPath(mesh);
  t.after(() => fast.close());
  const offer = await fast.offer(peer, { state: 'active' });
  const r = await handshake(offer.port, { pskCallback: () => ({ psk: Buffer.from(offer.key, 'hex'), identity: offer.id }) });
  assert.equal(r.ok, false, 'the right key from the wrong address is still refused');
});

test('no listening socket is left once nothing is expected', { skip: lan ? false : 'no local-network address on this machine' }, async (t) => {
  const { mesh, peer } = fakes(lan);
  const fast = new FastPath(mesh);
  t.after(() => fast.close());
  const d = {};
  const offer = await fast.offer(peer, d);
  d.fastClose(); // the download ended (done, cancelled or fell back to WebRTC)
  await new Promise((r) => setTimeout(r, 100));
  const refused = await new Promise((resolve) => {
    const s = net.connect(offer.port, lan);
    s.once('connect', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(true));
  });
  assert.equal(refused, true, 'the port is closed again');
});

test('a browser, a preview or a public address gets no offer', async () => {
  const { mesh, peer } = fakes('83.12.4.201');
  const fast = new FastPath(mesh);
  assert.equal(await fast.offer(peer, {}), null, 'public address without --internet');
  const browser = fakes('192.168.1.7');
  browser.peer.hello = { name: 'Chrome' }; // a browser's hello has no tcp
  assert.equal(await new FastPath(browser.mesh).offer(browser.peer, {}), null);
  fast.close();
});

test('a port that swallows the connection costs one wait, not one per file; an empty file never tries', { skip: lan ? false : 'no local-network address on this machine' }, async (t) => {
  // Accepts and never answers, like a firewall that drops instead of refusing.
  const held = new Set();
  const hole = net.createServer((socket) => { held.add(socket); socket.on('error', () => {}); });
  await new Promise((resolve) => hole.listen(0, lan, resolve));
  t.after(() => { for (const s of held) s.destroy(); hole.close(); });

  const { mesh, peer } = fakes(lan);
  const fast = new FastPath(mesh, { connectTimeout: 300 });
  t.after(() => fast.close());
  const offer = { port: hole.address().port, key: 'ab'.repeat(32), id: 'cd'.repeat(16) };
  const upload = { channel: { readyState: 'open', addEventListener() {} }, sent: 0 };
  const file = new Blob(['x'.repeat(1000)]);

  let started = Date.now();
  assert.equal(await fast.serve(peer, upload, file, offer), false, 'falls back to the data channel');
  assert.ok(Date.now() - started >= 250, 'after waiting for the socket');
  assert.equal(held.size, 1);

  started = Date.now();
  assert.equal(await fast.serve(peer, upload, file, offer), false);
  assert.ok(Date.now() - started < 150, 'the next file does not wait again');
  assert.equal(held.size, 1, 'and does not try the port again');

  const other = fakes(lan); // a device that has not failed
  assert.equal(await fast.serve(other.peer, upload, new Blob([]), offer), false);
  assert.equal(held.size, 1, 'nothing is dialled for an empty file');
});
