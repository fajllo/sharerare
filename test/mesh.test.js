// The rules in public/js/mesh.js that decide where a link may go and what a
// name from another device may contain. Pure functions, no network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateAddress, candidateAllowed, cleanLabel, cleanText, isLocalAddress, linkFacts, routeOfPair, rttOfPair, whyNoLink } from '../public/js/mesh.js';

const line = (address, typ = 'host') => `candidate:1 1 UDP 2122260223 ${address} 50000 typ ${typ}`;

test('a local address is a private IP or an mDNS name, and nothing else', () => {
  for (const a of ['192.168.1.7', '10.0.0.5', '172.20.1.1', '169.254.3.4', '127.0.0.1', 'fd12::1', 'fe80::1%en0', '::1', '3f2c9a0e-7b1d-4c55-9d2e-1a2b3c4d5e6f.local']) {
    assert.equal(isLocalAddress(a), true, a);
  }
  // Public addresses, carrier NAT, and host names that are not mDNS.
  for (const a of ['203.0.113.9', '83.12.4.201', '100.64.0.1', '172.32.0.1', '2a02:a31a::1', 'evil.example', 'evil.example.local.', 'a.b.local', 'localhost', '', null, undefined]) {
    assert.equal(isLocalAddress(a), false, String(a));
  }
});

test('an address another device offers is only dialled if it is local, unless internet links are allowed with it', () => {
  assert.equal(candidateAddress(line('192.168.1.7')), '192.168.1.7');
  assert.equal(candidateAddress(`a=${line('192.168.1.7')}`), '192.168.1.7');
  assert.equal(candidateAllowed(line('192.168.1.7')), true);
  assert.equal(candidateAllowed(line('3f2c9a0e-7b1d-4c55-9d2e-1a2b3c4d5e6f.local')), true);
  for (const bad of [line('203.0.113.9'), line('2a02:a31a::1'), line('203.0.113.9', 'srflx'), line('evil.example'), '', 'candidate:', null, undefined, 42]) {
    assert.equal(candidateAllowed(bad), false, String(bad));
  }
  assert.equal(candidateAllowed(line('203.0.113.9', 'srflx'), { internet: true }), true, 'paired, and allowed on this device');
  assert.equal(candidateAllowed('', { internet: true }), false, 'still has to be a candidate');
});

test('the route a link took: lan, or internet when an end is public', () => {
  const host = (address) => ({ candidateType: 'host', address });
  assert.equal(routeOfPair(host('192.168.1.7'), host('192.168.1.9')), 'lan');
  assert.equal(routeOfPair(host(undefined), host('a1b2c3d4.local')), 'lan', 'ends the browser hides behind mDNS');
  assert.equal(routeOfPair(host('192.168.1.7'), { candidateType: 'prflx', address: '203.0.113.9' }), 'internet');
  assert.equal(routeOfPair({ candidateType: 'srflx', address: '192.168.1.7' }, host('192.168.1.9')), 'internet');
  assert.equal(routeOfPair(host('192.168.1.7'), { candidateType: 'relay', ip: '10.0.0.1' }), 'internet');
  assert.equal(routeOfPair(host('192.168.1.7'), { candidateType: 'host', ip: '83.12.4.201' }), 'internet', 'older browsers say ip');
  // Home routers hand out public IPv6 addresses: the same /64 is the same network.
  assert.equal(routeOfPair(host('2a02:a31a:e13d:4c00:1c2d:3e4f:5a6b:7c8d'), host('2a02:a31a:e13d:4c00::25')), 'lan');
  assert.equal(routeOfPair(host('2a02:a31a:e13d:4c00::1'), host('2a02:a31a:e13d:4c01::1')), 'internet', 'the next /64 is somewhere else');
  assert.equal(routeOfPair(host('2a02:a31a:e13d:4c00::1'), host('83.12.4.201')), 'internet');
  assert.equal(routeOfPair(undefined, undefined), 'lan');
});

test('the round trip of a link, in milliseconds, or nothing when the browser does not say', () => {
  assert.equal(rttOfPair({ currentRoundTripTime: 0.048 }), 48);
  assert.equal(rttOfPair({ currentRoundTripTime: 0 }), 0, 'two windows on one machine');
  for (const pair of [undefined, null, {}, { currentRoundTripTime: '0.01' }, { currentRoundTripTime: -1 }, { currentRoundTripTime: NaN }, { currentRoundTripTime: 3600 }]) {
    assert.equal(rttOfPair(pair), null, JSON.stringify(pair));
  }
});

test('what a link reports about itself: addresses, protocol, encryption, and nothing it did not say', () => {
  const facts = linkFacts({
    pair: { currentRoundTripTime: 0.081 },
    transport: { tlsVersion: 'FEFC', dtlsCipher: 'TLS_AES_128_GCM_SHA256' },
    local: { address: '83.24.117.206', port: 61022, protocol: 'udp', candidateType: 'srflx', networkType: 'wifi' },
    remote: { address: '192.168.1.20', port: 49152, protocol: 'udp', candidateType: 'host' },
  });
  assert.deepEqual(facts, {
    rtt: 81, protocol: 'UDP', tls: 'DTLS 1.3', cipher: 'TLS_AES_128_GCM_SHA256',
    local: { address: '83.24.117.206', port: 61022, public: true, behindNat: true, network: 'Wi‑Fi' },
    remote: { address: '192.168.1.20', port: 49152, public: false, behindNat: false, network: null },
  });
  // A browser that hides local addresses gives a name or nothing: no address is shown, and no port without one.
  for (const address of ['', undefined, 'a1b2c3d4-0000-4000-8000-123456789abc.local', 'example.com', '<b>1.2.3.4</b>']) {
    assert.deepEqual(linkFacts({ local: { address, port: 5000 } }).local, { address: null, port: null, public: null, behindNat: false, network: null }, String(address));
  }
  assert.equal(linkFacts({ local: { address: '10.0.0.2', port: 70000 } }).local.port, null);
  assert.equal(linkFacts({ local: { address: 'FE80::1%en0', port: 5000 } }).local.address, 'fe80::1');
  // Anything that isn't what it should be is left out, and nothing at all is fine.
  const odd = linkFacts({ pair: {}, transport: { tlsVersion: '<script>', dtlsCipher: 'x"onload=1' }, local: { protocol: 'quic', networkType: 'carrier pigeon' } });
  assert.deepEqual([odd.rtt, odd.protocol, odd.tls, odd.cipher, odd.local.network], [null, null, null, null, null]);
  assert.equal(linkFacts(null).local.address, null);
  assert.equal(linkFacts({ transport: { tlsVersion: 'FEFD' } }).tls, 'DTLS 1.2');
});

test('names from other devices cannot drive a terminal or reorder text', () => {
  assert.equal(cleanLabel('Office iMac', 40), 'Office iMac');
  assert.equal(cleanLabel('Zażółć · Chrome', 40), 'Zażółć · Chrome');
  assert.equal(cleanLabel('evil\x1b]0;PWNED\x07\x1b[2K\rFAKE', 40), 'evil]0;PWNED[2KFAKE');
  assert.equal(cleanLabel('a\u009b31mb‮gnp.exe⁦', 40), 'a31mbgnp.exe');
  assert.equal(cleanLabel('  x\n\ty  ', 40), 'xy');
  assert.equal(cleanLabel('x'.repeat(60), 40).length, 40);
  for (const v of [null, undefined, 7, {}, ['a']]) assert.equal(cleanLabel(v, 40), '');
  // A note keeps its lines and tabs, and loses the rest.
  assert.equal(cleanText('one\n\ttwo\r\nthree\x1b[2J\x07', 100), 'one\n\ttwo\nthree[2J');
  assert.equal(cleanText(null, 100), '');
});

test('why a device has no link: what the page tells the person to do', () => {
  const here = (wan) => ({ wan, net: 'AAAA' });
  const peer = (state, about, paired = true) => ({ state, paired, about });
  // Two phones on mobile data, paired by code: different networks.
  assert.equal(whyNoLink(peer('connecting', { wan: false, net: 'BBBB' }), here(false)), 'allow', 'said at once, no point waiting');
  assert.equal(whyNoLink(peer('connecting', { wan: false, net: 'BBBB' }), here(true)), 'theirs');
  assert.equal(whyNoLink(peer('connecting', { wan: true, net: 'BBBB' }), here(true)), null, 'both allow it: let it try');
  assert.equal(whyNoLink(peer('unreachable', { wan: true, net: 'BBBB' }), here(true)), 'carrier');
  assert.equal(whyNoLink({ ...peer('connecting', { wan: true, net: 'BBBB' }), tried: true }, here(true)), 'carrier', 'still said while it retries');
  // The same network: give the local link its chance first.
  assert.equal(whyNoLink(peer('connecting', { wan: false, net: 'AAAA' }), here(false)), null);
  assert.equal(whyNoLink(peer('unreachable', { wan: false, net: 'AAAA' }), here(false)), 'allow', 'one carrier address for two phones looks like one network');
  // Not paired, or an older page that says nothing about itself.
  assert.equal(whyNoLink(peer('unreachable', null, false), here(true)), 'lan');
  assert.equal(whyNoLink(peer('unreachable', null), here(true)), 'lan');
  assert.equal(whyNoLink(peer('unreachable', null), here(false)), 'allow');
  assert.equal(whyNoLink(peer('connected', { wan: false, net: 'BBBB' }), here(false)), null);
});
