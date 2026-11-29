// The route line's words (public/js/route.js): what each hop is called and
// what is said about it, from what the link, the pairing service and the other
// device reported. Nothing is made up when they said nothing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtRtt, routeHops, shortAddress } from '../public/js/route.js';

const size = (n) => `${Math.round(n / 1048576)} MB`;
const names = (hops) => hops.map((h) => h.name);
const lines = (hops) => hops.map((h) => h.data);
const nothing = { address: null, port: null, public: null, behindNat: false, network: null };

test('a local link: this device, the local network, the other device', () => {
  const hops = routeHops({
    route: 'lan',
    facts: { rtt: 0.4, protocol: 'UDP', tls: 'DTLS 1.3', cipher: 'TLS_AES_128_GCM_SHA256', local: { ...nothing, network: 'Wi‑Fi' }, remote: nothing },
    me: { net: { id: 'K7QD', family: 'IPv4', via: 'Orange Polska' }, sent: 0 },
    them: { name: 'Phone', kindLabel: 'Phone', net: 'K7QD', via: 'Orange Polska', sent: 0 },
  }, size);
  assert.deepEqual(hops.map((h) => h.cls), ['me', 'mid', 'them']);
  assert.deepEqual(names(hops), ['You', 'Local network', 'Phone']);
  // A browser keeps local addresses to itself: the ends say how they are connected, or nothing.
  assert.deepEqual(lines(hops), ['Wi‑Fi', 'K7QD · UDP · DTLS 1.3', '']);
  assert.equal(hops[0].rest, 'This device, on Wi‑Fi. The browser keeps its local address to itself.');
  assert.match(hops[1].rest, /over the local network, encrypted\..* One round trip takes <1 ms\. The link runs over UDP, encrypted with DTLS 1\.3 \(TLS_AES_128_GCM_SHA256\)\.$/);
  assert.equal(hops[2].rest, 'Phone: phone.');
});

test('each end says its own address when the link reports one, else how much it has sent', () => {
  const facts = { rtt: 2, protocol: 'UDP', tls: 'DTLS 1.2', cipher: null, local: { ...nothing, address: '192.168.1.7', port: 5000, public: false }, remote: { ...nothing, address: '192.168.1.20', port: 6000, public: false } };
  const withAddresses = routeHops({ route: 'lan', facts, me: { net: null, sent: 3 * 1048576 }, them: { name: 'Mac', sent: 48 * 1048576 } }, size);
  assert.deepEqual(lines(withAddresses), ['192.168.1.7', 'UDP · DTLS 1.2', '192.168.1.20']);
  assert.equal(withAddresses[0].rest, 'This device. Its end of the link is 192.168.1.7, port 5000. Sent to Mac: 3 MB.');
  assert.equal(withAddresses[2].rest, 'Mac. Its end of the link is 192.168.1.20, port 6000. Sent to you: 48 MB.');
  const without = routeHops({ route: 'lan', facts: { ...facts, local: nothing, remote: nothing }, me: { sent: 3 * 1048576 }, them: { name: 'Mac', sent: 48 * 1048576 } }, size);
  assert.deepEqual(lines(without), ['sent 3 MB', 'UDP · DTLS 1.2', 'sent 48 MB']);
});

test('across the internet: each network by its provider, with the public address the link reports', () => {
  const hops = routeHops({
    route: 'internet',
    facts: {
      rtt: 81, protocol: 'UDP', tls: 'DTLS 1.3', cipher: null,
      local: { address: '83.24.117.206', port: 61022, public: true, behindNat: true, network: null },
      remote: { address: '2a00:f41:1c8a:22b0:d5a:6e1f:90aa:b3e4', port: 49152, public: true, behindNat: false, network: null },
    },
    me: { net: { id: 'K7QD', family: 'IPv4', via: 'Orange Polska' }, sent: 0 },
    them: { name: 'iPhone', kindLabel: 'Phone', net: 'ZM4T', via: 'T-Mobile Polska', sent: 0 },
  }, size);
  assert.deepEqual(hops.map((h) => h.cls), ['me', 'edge', 'mid', 'edge', 'them']);
  assert.deepEqual(names(hops), ['You', 'Orange Polska', 'Internet', 'T-Mobile Polska', 'iPhone']);
  // A public address belongs to the network's hop, never to the device's: an end with one says nothing.
  assert.deepEqual(lines(hops), ['', '83.24.117.206', 'UDP · DTLS 1.3', '2a00:f41:…:b3e4', '']);
  assert.equal(hops[0].rest, 'This device. Its own address stays inside your network.');
  assert.equal(hops[1].rest, 'Orange Polska: the network this device is on, which the pairing service calls K7QD. Your public address on this link is 83.24.117.206, port 61022. iPhone can see it.');
  // The other network's name is that device's word for it, and the tip says so. The full address is there.
  assert.equal(hops[3].rest, 'T-Mobile Polska: the network iPhone is on, which the pairing service calls ZM4T. The name is what iPhone reports. Its public address on this link is 2a00:f41:1c8a:22b0:d5a:6e1f:90aa:b3e4, port 49152.');
});

test('nothing is made up: unnamed networks keep plain words, unknown facts leave the line empty', () => {
  const bare = routeHops({ route: 'internet', facts: null, me: {}, them: { name: 'Mac' } }, size);
  assert.deepEqual(names(bare), ['You', 'Your network', 'Internet', 'Their network', 'Mac']);
  assert.deepEqual(lines(bare), ['', '', '', '', '']);
  assert.equal(bare[1].rest, 'The network this device is on.');
  assert.equal(bare[3].rest, 'The network Mac is on.');
  // No address: the network's label and family stand in for it.
  const labelled = routeHops({ route: 'internet', facts: null, me: { net: { id: 'K7QD', family: 'IPv6', via: null } }, them: { name: 'Mac', net: 'ZM4T' } }, size);
  assert.deepEqual(lines(labelled), ['', 'K7QD · IPv6', '', 'ZM4T', '']);
  // A route the browser won't name is one direct hop.
  const unknown = routeHops({ route: null, facts: null, me: {}, them: {} }, size);
  assert.deepEqual(names(unknown), ['You', 'Direct link', 'the other device']);
  assert.match(unknown[1].rest, /^Files travel straight between this device and the other device, encrypted\. No server carries them\.$/);
});

test('addresses and times as they are written', () => {
  assert.equal(shortAddress('192.168.1.7'), '192.168.1.7');
  assert.equal(shortAddress('fe80::1'), 'fe80::1');
  assert.equal(shortAddress('2a02:a31a:e13f:9c80:1cf3:8a2b:77de:1f3c'), '2a02:a31a:…:1f3c');
  assert.equal(shortAddress(null), '');
  assert.deepEqual([fmtRtt(null), fmtRtt(0), fmtRtt(0.6), fmtRtt(47.6)], ['', '<1 ms', '<1 ms', '48 ms']);
});
