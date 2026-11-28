'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isPrivateIp, isLoopback, normalizeIp, isAllowedHostHeader, lanAddresses } = require('../src/net');
const { sanitizeName } = require('../src/store');
const { parseRange, contentDisposition } = require('../src/server');

test('private / LAN addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.1.10', '10.0.0.5', '172.16.0.1', '172.31.255.255',
    '192.168.68.114', '169.254.3.3', '100.64.1.1', 'fd12::1', 'fe80::1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
});

test('internet addresses are rejected', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.0.1', '193.168.0.1', '2001:4860::8888', '::ffff:8.8.8.8', '', 'garbage']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('loopback + normalisation', () => {
  assert.equal(normalizeIp('::ffff:10.0.0.1'), '10.0.0.1');
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('192.168.1.1'), false);
});

test('Host header guard blocks DNS rebinding names', () => {
  assert.equal(isAllowedHostHeader('192.168.1.5:4040'), true);
  assert.equal(isAllowedHostHeader('localhost:4040'), true);
  assert.equal(isAllowedHostHeader('sharerare.local:4040'), true);
  assert.equal(isAllowedHostHeader('[::1]:4040'), true);
  assert.equal(isAllowedHostHeader('evil.example.com'), false);
  assert.equal(isAllowedHostHeader('localhost.evil.com:4040'), false);
  assert.equal(isAllowedHostHeader(undefined), false);
});

test('lanAddresses returns only private IPv4', () => {
  for (const a of lanAddresses()) assert.equal(isPrivateIp(a.address), true);
});

test('sanitizeName strips paths and dangerous characters, keeps unicode', () => {
  assert.equal(sanitizeName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeName('..\\..\\win.ini'), 'win.ini');
  assert.equal(sanitizeName('.bashrc'), 'bashrc');
  assert.equal(sanitizeName('..'), 'file');
  assert.equal(sanitizeName(''), 'file');
  assert.equal(sanitizeName('a<b>:c"d|e?f*.txt'), 'a_b__c_d_e_f_.txt');
  assert.equal(sanitizeName('zażółć gęślą jaźń 🎉.pdf'), 'zażółć gęślą jaźń 🎉.pdf');
  assert.equal(sanitizeName('bad\u0000name\n.txt'), 'bad_name_.txt');
  const long = sanitizeName('ą'.repeat(300) + '.mp4');
  assert.ok(Buffer.byteLength(long) <= 200);
  assert.ok(long.endsWith('.mp4'));
});

test('parseRange', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=50-500', 100), { start: 50, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), 'invalid');
  assert.equal(parseRange('bytes=5-2', 100), 'invalid');
  assert.equal(parseRange('bytes=0-1,5-6', 100), null);
});

test('contentDisposition encodes unicode safely', () => {
  const h = contentDisposition('raport "Q4" żółw.pdf', false);
  assert.match(h, /^attachment; filename="raport _Q4_ ___w.pdf"; filename\*=UTF-8''/);
  assert.ok(h.includes(encodeURIComponent('żółw')));
  assert.ok(!/[^\x20-\x7e]/.test(h), 'header must be ASCII');
});
