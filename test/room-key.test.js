import test from 'node:test';
import assert from 'node:assert/strict';
import { networkKey, networkInfo, roomName, mayJoin, CODE_RE, KEY_RE, PEER_RE } from '../worker/room-key.js';

test('IPv4 devices behind one router share a network key', () => {
  assert.equal(networkKey('83.12.4.201'), '83.12.4.201');
  assert.equal(networkKey(' 83.12.4.201 '), '83.12.4.201');
  assert.equal(networkKey('::ffff:83.12.4.201'), '83.12.4.201');
  assert.notEqual(networkKey('83.12.4.201'), networkKey('83.12.4.202'));
});

test('IPv6 devices are grouped by their /64 prefix', () => {
  const a = networkKey('2a02:a31a:e13f:5c00:1c2d:3e4f:5a6b:7c8d');
  const b = networkKey('2a02:a31a:e13f:5c00:99aa:bbcc:ddee:ff00');
  assert.equal(a, '2a02:a31a:e13f:5c00');
  assert.equal(a, b);
  assert.notEqual(a, networkKey('2a02:a31a:e13f:5c01::1'));
  assert.equal(networkKey('2001:db8::1'), '2001:db8:0:0');
  assert.equal(networkKey('2001:0DB8:0000:0000:0000:0000:0000:0001'), '2001:db8:0:0');
});

test('local addresses share one network (wrangler dev only)', () => {
  for (const ip of ['127.0.0.1', '192.168.68.114', '192.168.1.7', '10.0.0.5', '172.16.0.1', '172.31.255.2',
    '169.254.10.1', '::1', '::ffff:192.168.1.7', 'fe80::1%en0', 'fd12:3456::1']) {
    assert.equal(networkKey(ip), 'local', ip);
  }
  // Public addresses next to the private ranges stay separate.
  for (const ip of ['172.15.0.1', '172.32.0.1', '192.167.1.1', '11.0.0.1', '100.64.0.1', '2001:db8::1']) {
    assert.notEqual(networkKey(ip), 'local', ip);
  }
});

test('missing address still yields a key', () => {
  assert.equal(networkKey(null), 'unknown');
  assert.equal(networkKey(''), 'unknown');
});

test('room name: pairing code wins, bad codes are rejected', () => {
  assert.equal(roomName({ code: 'K7M2QX', ip: '1.2.3.4' }), 'code:K7M2QX');
  assert.equal(roomName({ code: null, ip: '1.2.3.4' }), 'net:1.2.3.4');
  assert.equal(roomName({ code: '', ip: '1.2.3.4' }), 'net:1.2.3.4');
  for (const bad of ['k7m2qx', 'K7M2Q', 'K7M2QXX', 'K7M2Q0', 'K7M2QI', 'net:1.2', '../../x']) {
    assert.equal(roomName({ code: bad, ip: '1.2.3.4' }), null, bad);
  }
});

test('id formats', () => {
  assert.ok(CODE_RE.test('ABCDEF') && !CODE_RE.test('ABCDE1') && !CODE_RE.test('ABCDEO'));
  assert.ok(PEER_RE.test('a'.repeat(24)) && !PEER_RE.test('A'.repeat(24)) && !PEER_RE.test('short'));
});

test('network info: same network, same label; never the address itself', async () => {
  const a = await networkInfo('83.12.4.201', 'Orange Polska');
  const b = await networkInfo('::ffff:83.12.4.201', 'Orange Polska');
  const c = await networkInfo('83.12.4.202', 'Orange Polska');
  assert.match(a.id, /^[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, c.id);
  assert.deepEqual({ family: a.family, via: a.via }, { family: 'IPv4', via: 'Orange Polska' });
  assert.ok(!JSON.stringify(a).includes('83.12'));

  const v6 = await networkInfo('2a02:a31a:e13f:5c00:1c2d:3e4f:5a6b:7c8d', 'iCloud Private Relay');
  assert.equal(v6.family, 'IPv6');
  assert.equal(v6.id, (await networkInfo('2a02:a31a:e13f:5c00::9', null)).id);
  assert.equal((await networkInfo('1.2.3.4', undefined)).via, null);
  assert.equal((await networkInfo('1.2.3.4', 'x'.repeat(200))).via.length, 60);

  const local = await networkInfo('192.168.1.7', 'Whatever');
  assert.deepEqual({ family: local.family, via: local.via }, { family: null, via: 'local dev server' });
  assert.equal(local.id, (await networkInfo('127.0.0.1')).id);
});

test('guessing pairing codes is slowed down per network; the network room and the dev server are not', async () => {
  const calls = [];
  const limiter = (left) => ({ limit: async ({ key }) => { calls.push(key); return { success: left-- > 0 }; } });
  const two = limiter(2);
  assert.equal(await mayJoin({ code: 'K7M2QX', ip: '83.12.4.201', limiter: two }), true);
  assert.equal(await mayJoin({ code: 'K7M2QY', ip: '83.12.4.201', limiter: two }), true);
  assert.equal(await mayJoin({ code: 'K7M2QZ', ip: '83.12.4.201', limiter: two }), false, 'over the budget');
  // Counted per network: the address, or the /64 so a device can't just pick another IPv6 address.
  await mayJoin({ code: 'K7M2QX', ip: '2a02:a31a:e13d:4c00:1c2d:3e4f:5a6b:7c8d', limiter: limiter(1) });
  assert.deepEqual(calls, ['83.12.4.201', '83.12.4.201', '83.12.4.201', '2a02:a31a:e13d:4c00']);
  const none = limiter(0);
  assert.equal(await mayJoin({ code: null, ip: '83.12.4.201', limiter: none }), true, 'the network room');
  assert.equal(await mayJoin({ code: '', ip: '83.12.4.201', limiter: none }), true);
  assert.equal(await mayJoin({ code: 'K7M2QX', ip: '192.168.1.7', limiter: none }), true, 'local dev server');
  assert.equal(await mayJoin({ code: 'K7M2QX', ip: '83.12.4.201', limiter: undefined }), true, 'no limiter configured');
  assert.equal(await mayJoin({ code: 'K7M2QX', ip: '83.12.4.201', limiter: { limit: async () => { throw new Error('down'); } } }), true, 'a broken limiter does not stop pairing');
  assert.equal(calls.length, 4);
});

test('a reconnect key is 16 to 40 lowercase letters and digits', () => {
  assert.equal(KEY_RE.test('abcdefghijklmnop'), true);
  assert.equal(KEY_RE.test('a1'.repeat(12)), true);
  for (const bad of ['short', 'ABCDEFGHIJKLMNOP', 'abcdefghijklmno!', 'a'.repeat(41), '']) assert.equal(KEY_RE.test(bad), false, bad);
});
