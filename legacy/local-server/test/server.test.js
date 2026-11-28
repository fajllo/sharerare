'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { Store } = require('../src/store');
const { createApp } = require('../src/server');

// Spin up an isolated server. Requests carry `x-test-role: guest` to act as
// another device on the LAN (in tests every socket is loopback).
async function boot(opts = {}, storeOpts = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sharerare-test-'));
  const store = new Store({ dir, ...storeOpts });
  await store.init();
  const server = createApp({ store, name: 'TestHost', isHost: (req) => req.headers['x-test-role'] !== 'guest', ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    server.closeSse();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await fsp.rm(dir, { recursive: true, force: true });
  };
  return { server, store, dir, base, close };
}

// Minimal client that keeps its own cookie jar, like a separate browser.
function client(base, { guest = false } = {}) {
  const jar = {};
  return async (p, init = {}) => {
    const headers = { ...(init.headers || {}) };
    if (guest) headers['x-test-role'] = 'guest';
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + p, { ...init, headers, duplex: init.body?.getReader ? 'half' : undefined });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return res;
  };
}

const upload = (req, name, body, extra = {}) =>
  req('/api/files', {
    method: 'PUT',
    headers: { 'x-file-name': encodeURIComponent(name), 'x-uploader': encodeURIComponent('Tester'), 'content-type': 'application/pdf', ...extra },
    body,
  });

test('upload → list → download round trip, byte-exact', async (t) => {
  const s = await boot();
  t.after(s.close);
  const host = client(s.base);
  const guest = client(s.base, { guest: true });
  const data = crypto.randomBytes(3 * 1024 * 1024 + 17);

  const up = await upload(host, 'report.pdf', data);
  assert.equal(up.status, 201);
  const item = await up.json();
  assert.equal(item.size, data.length);
  assert.equal(item.sha256, crypto.createHash('sha256').update(data).digest('hex'));
  assert.equal(item.name, 'report.pdf');

  const list = await (await guest('/api/files')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, item.id);
  assert.equal(list[0].uploader, 'Tester');
  assert.equal(list[0].mine, false);
  assert.equal(list[0].canDelete, false);
  assert.equal(list[0].ownerToken, undefined, 'owner tokens must never leak');

  const dl = await guest(`/api/files/${item.id}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  assert.match(dl.headers.get('content-disposition'), /^attachment; filename="report.pdf"/);
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(data));
});

test('unicode file names survive the round trip', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const name = 'Zażółć gęślą jaźń 🎉 (final).docx';
  const item = await (await upload(req, name, Buffer.from('x'))).json();
  assert.equal(item.name, name);
  const dl = await req(`/api/files/${item.id}`);
  const cd = dl.headers.get('content-disposition');
  const star = /filename\*=UTF-8''(.+)$/.exec(cd)[1];
  assert.equal(decodeURIComponent(star), name);
});

test('path traversal in file name cannot escape storage', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const item = await (await upload(req, '../../../../tmp/evil.sh', Buffer.from('echo pwned'))).json();
  assert.equal(item.name, 'evil.sh');
  const blobs = await fsp.readdir(path.join(s.dir, 'files'));
  assert.deepEqual(blobs, [item.id]);
  assert.equal(fs.existsSync(path.join(s.dir, 'evil.sh')), false);
});

test('range requests resume downloads (HTTP 206)', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const data = Buffer.from('0123456789abcdefghij');
  const item = await (await upload(req, 'r.bin', data)).json();
  const part = await req(`/api/files/${item.id}`, { headers: { range: 'bytes=5-9' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 5-9/${data.length}`);
  assert.equal(await part.text(), '56789');
  const bad = await req(`/api/files/${item.id}`, { headers: { range: 'bytes=999-' } });
  assert.equal(bad.status, 416);
});

test('per-file size limit: rejected early via Content-Length and while streaming', async (t) => {
  const s = await boot({}, { maxFileSize: 1000 });
  t.after(s.close);
  const req = client(s.base);
  const early = await upload(req, 'big.bin', Buffer.alloc(1001));
  assert.equal(early.status, 413);

  // Chunked upload with no Content-Length: the byte counter must stop it.
  const stream = new ReadableStream({
    start(c) { for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(400)); c.close(); },
  });
  const chunked = await upload(req, 'big2.bin', stream);
  assert.equal(chunked.status, 413);
  assert.equal((await (await req('/api/files')).json()).length, 0);
  const left = await fsp.readdir(path.join(s.dir, 'files'));
  assert.deepEqual(left, [], 'no partial files left behind');
});

test('total quota returns 507', async (t) => {
  const s = await boot({}, { maxTotalSize: 1500 });
  t.after(s.close);
  const req = client(s.base);
  assert.equal((await upload(req, 'a', Buffer.alloc(1000))).status, 201);
  assert.equal((await upload(req, 'b', Buffer.alloc(1000))).status, 507);
  assert.equal((await upload(req, 'c', Buffer.alloc(400))).status, 201);
});

test('delete permissions: uploader or host only', async (t) => {
  const s = await boot();
  t.after(s.close);
  const host = client(s.base);
  const alice = client(s.base, { guest: true });
  const bob = client(s.base, { guest: true });
  await alice('/api/info'); // get a device cookie

  const a = await (await upload(alice, 'alice.txt', Buffer.from('a'))).json();
  assert.equal(a.mine, true);
  assert.equal(a.canDelete, true);

  const bobView = (await (await bob('/api/files')).json())[0];
  assert.equal(bobView.canDelete, false);
  assert.equal((await bob(`/api/files/${a.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await alice(`/api/files/${a.id}`, { method: 'DELETE' })).status, 200);

  const b = await (await upload(bob, 'bob.txt', Buffer.from('b'))).json();
  assert.equal((await host(`/api/files/${b.id}`, { method: 'DELETE' })).status, 200);

  await upload(bob, 'x', Buffer.from('x'));
  await upload(bob, 'y', Buffer.from('y'));
  assert.equal((await bob('/api/files', { method: 'DELETE' })).status, 403);
  const cleared = await host('/api/files', { method: 'DELETE' });
  assert.deepEqual(await cleared.json(), { removed: 2 });
  assert.deepEqual(await fsp.readdir(path.join(s.dir, 'files')), []);
});

test('PIN protection with lockout; host is never asked', async (t) => {
  const s = await boot({ pin: '4821' });
  t.after(s.close);
  const host = client(s.base);
  const guest = client(s.base, { guest: true });

  assert.equal((await host('/api/files')).status, 200);
  const info = await (await guest('/api/info')).json();
  assert.equal(info.needsPin, true);
  assert.equal((await guest('/api/files')).status, 401);
  assert.equal((await upload(guest, 'x', Buffer.from('x'))).status, 401);

  const tryPin = (pin) => guest('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
  assert.equal((await tryPin('0000')).status, 403);
  assert.equal((await tryPin('4821')).status, 200);
  assert.equal((await guest('/api/files')).status, 200);
  assert.equal((await (await guest('/api/info')).json()).needsPin, false);

  const attacker = client(s.base, { guest: true });
  const tryA = (pin) => attacker('/api/auth', { method: 'POST', body: JSON.stringify({ pin }) });
  for (let i = 0; i < 5; i++) assert.equal((await tryA(String(i))).status, 403);
  assert.equal((await tryA('4821')).status, 429, 'locked out after 5 attempts');
});

test('host-only upload mode', async (t) => {
  const s = await boot({ uploads: 'host' });
  t.after(s.close);
  const guest = client(s.base, { guest: true });
  assert.equal((await (await guest('/api/info')).json()).canUpload, false);
  assert.equal((await upload(guest, 'x', Buffer.from('x'))).status, 403);
  assert.equal((await upload(client(s.base), 'x', Buffer.from('x'))).status, 201);
});

test('live updates over Server-Sent Events', async (t) => {
  const s = await boot();
  t.after(s.close);
  const events = [];
  const got = new Promise((resolve, reject) => {
    const req = http.get(`${s.base}/api/events`, { headers: { 'x-test-role': 'guest' } }, (res) => {
      assert.equal(res.headers['content-type'], 'text/event-stream');
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        events.push(chunk);
        if (events.join('').includes('event: changed')) { req.destroy(); resolve(); }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    setTimeout(() => reject(new Error('no event')), 3000).unref();
  });
  await new Promise((r) => setTimeout(r, 100));
  await upload(client(s.base), 'live.txt', Buffer.from('hi'));
  await got;
  assert.match(events.join(''), /event: hello/);
});

test('CSRF and DNS-rebinding guards', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const cross = await upload(req, 'x', Buffer.from('x'), { origin: 'http://evil.example.com' });
  assert.equal(cross.status, 403);
  const same = await upload(req, 'x', Buffer.from('x'), { origin: s.base });
  assert.equal(same.status, 201);

  // Raw request with a foreign Host header (what a rebinding attack looks like).
  const status = await new Promise((resolve) => {
    http.get(`${s.base}/api/files`, { headers: { host: 'attacker.example.com' } }, (res) => { res.resume(); resolve(res.statusCode); });
  });
  assert.equal(status, 403);
});

test('requests from outside the LAN are refused', async (t) => {
  const s = await boot();
  t.after(s.close);
  const handler = s.server.listeners('request')[0];
  const call = (ip) => new Promise((resolve) => {
    const res = {
      headersSent: false, status: 0, headers: {},
      setHeader() {}, writeHead(code) { this.status = code; this.headersSent = true; },
      end(body) { resolve({ status: this.status, body: String(body) }); },
    };
    handler({ socket: { remoteAddress: ip }, headers: { host: '192.168.1.2:4040' }, method: 'GET', url: '/api/files' }, res);
  });
  const outside = await call('8.8.8.8');
  assert.equal(outside.status, 403);
  assert.match(outside.body, /local network/);
  assert.equal((await call('::ffff:192.168.1.50')).status, 200);
});

test('dangerous types are never rendered inline', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const html = await (await upload(req, 'x.html', Buffer.from('<script>alert(1)</script>'), { 'content-type': 'text/html' })).json();
  assert.equal(html.previewable, false);
  const r = await req(`/api/files/${html.id}?preview=1`);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  assert.match(r.headers.get('content-security-policy'), /sandbox/);

  const svg = await (await upload(req, 'x.svg', Buffer.from('<svg/>'), { 'content-type': 'image/svg+xml' })).json();
  assert.equal(svg.previewable, false);

  const png = await (await upload(req, 'x.png', Buffer.from('fake'), { 'content-type': 'image/png' })).json();
  assert.equal(png.previewable, true);
  const p = await req(`/api/files/${png.id}?preview=1`);
  assert.equal(p.headers.get('content-type'), 'image/png');
  assert.match(p.headers.get('content-disposition'), /^inline/);
});

test('text snippets are shared with an inline preview', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const text = 'https://example.com/meeting\nzobacz to 👀';
  const item = await (await upload(req, 'link.txt', Buffer.from(text), { 'x-kind': 'text' })).json();
  assert.equal(item.kind, 'text');
  assert.equal(item.text, text);
  assert.equal((await (await req('/api/files')).json())[0].text, text);
});

test('many parallel uploads keep the index consistent', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const bodies = Array.from({ length: 12 }, (_, i) => crypto.randomBytes(50_000 + i));
  const res = await Promise.all(bodies.map((b, i) => upload(req, `f${i}.bin`, b)));
  assert.ok(res.every((r) => r.status === 201));
  const list = await (await req('/api/files')).json();
  assert.equal(list.length, 12);
  const index = JSON.parse(await fsp.readFile(path.join(s.dir, 'index.json'), 'utf8'));
  assert.equal(index.length, 12);
});

test('aborted upload leaves nothing behind', async (t) => {
  const s = await boot();
  t.after(s.close);
  const { port } = s.server.address();
  await new Promise((resolve) => {
    const r = http.request({ port, host: '127.0.0.1', method: 'PUT', path: '/api/files',
      headers: { 'x-file-name': 'half.bin', 'content-length': 1_000_000 } });
    r.on('error', () => {});
    r.write(Buffer.alloc(100_000));
    setTimeout(() => { r.destroy(); setTimeout(resolve, 200); }, 100);
  });
  assert.deepEqual(await fsp.readdir(path.join(s.dir, 'files')), []);
  assert.equal(s.store.list().length, 0);
});

test('files persist across restarts; orphans are cleaned', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sharerare-persist-'));
  try {
    const a = new Store({ dir });
    await a.init();
    const { Readable } = require('node:stream');
    const item = await a.add(Readable.from([Buffer.from('keep me')]), { name: 'keep.txt' });
    await fsp.writeFile(path.join(dir, 'files', 'deadbeef.part'), 'junk');
    const b = new Store({ dir });
    await b.init();
    assert.equal(b.get(item.id).name, 'keep.txt');
    assert.deepEqual(await fsp.readdir(path.join(dir, 'files')), [item.id]);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('UI is self-contained: no requests to external hosts', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const page = await req('/');
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src 'self'/);
  for (const f of ['index.html', 'app.js', 'style.css']) {
    const src = await fsp.readFile(path.join(__dirname, '..', 'public', f), 'utf8');
    // Only allowed absolute URLs: SVG namespace and the regex for linkifying user text.
    const urls = (src.match(/https?:\/\/[^\s'"`)<>]+/g) || []).filter((u) => !u.startsWith('http://www.w3.org/'));
    assert.deepEqual(urls.filter((u) => !/^https\?:/.test(u)), [], `${f} references external URLs`);
  }
});

test('large file (64 MB) streams without corruption', async (t) => {
  const s = await boot();
  t.after(s.close);
  const req = client(s.base);
  const data = crypto.randomBytes(64 * 1024 * 1024);
  const item = await (await upload(req, 'big.iso', data)).json();
  const dl = Buffer.from(await (await req(`/api/files/${item.id}`)).arrayBuffer());
  assert.equal(dl.length, data.length);
  assert.equal(crypto.createHash('sha256').update(dl).digest('hex'), item.sha256);
});
