import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startDev, sleep } from './helpers.js';

let dev;
before(async () => { dev = await startDev(8791); });
after(async () => { await dev?.stop(); });

const id = (n) => String(n).padStart(4, '0') + 'a'.repeat(20);

// A signaling client that records everything it receives.
function client(peer, room) {
  const ws = new WebSocket(`${dev.ws}/ws?peer=${peer}${room ? `&room=${room}` : ''}`);
  const inbox = [];
  const waiters = [];
  ws.onmessage = (e) => {
    const msg = e.data === 'pong' ? { t: 'pong' } : JSON.parse(e.data);
    inbox.push(msg);
    for (const w of [...waiters]) if (w.match(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
  };
  const next = (match, ms = 3000) => {
    const hit = inbox.find(match);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { match, resolve };
      waiters.push(w);
      setTimeout(() => reject(new Error(`timed out waiting; inbox=${JSON.stringify(inbox)}`)), ms);
    });
  };
  const open = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('socket failed')); });
  return { ws, inbox, next, open, send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)), close: () => ws.close() };
}

test('static site is served with a strict CSP and no third-party hosts', async () => {
  const res = await fetch(dev.base);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  for (const p of ['/', '/js/app.js', '/js/mesh.js', '/js/motion.js', '/js/device.js', '/js/qr.js', '/js/route.js', '/styles.css']) {
    const text = await (await fetch(dev.base + p)).text();
    const hosts = (text.match(/\b(?:https?|wss?):\/\/[a-z0-9.-]+\.[a-z]{2,}/gi) || []).filter((u) => !u.includes('www.w3.org'));
    assert.deepEqual(hosts, [], `${p} references an external host`);
  }
});

test('peers in the same network room are introduced to each other', async () => {
  const a = client(id(1));
  await a.open;
  assert.deepEqual((await a.next((m) => m.t === 'peers')).peers, []);
  const b = client(id(2));
  await b.open;
  assert.deepEqual((await b.next((m) => m.t === 'peers')).peers, [id(1)]);
  assert.equal((await a.next((m) => m.t === 'join')).peer, id(2));
  b.close();
  assert.equal((await a.next((m) => m.t === 'leave')).peer, id(2));
  a.close();
});

test('each client is told which network it is seen on, and a client cannot forge it', async () => {
  const a = client(id(31));
  await a.open;
  const net = (await a.next((m) => m.t === 'peers')).net;
  assert.match(net.id, /^[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(net.via, 'local dev server');
  // Same label in a pairing-code room: it describes the client, not the room.
  const b = client(id(32), 'K7M2QX');
  await b.open;
  assert.equal((await b.next((m) => m.t === 'peers')).net.id, net.id);
  a.close(); b.close();

  // A header sent by the client is overwritten by the Worker.
  const forged = await new Promise((resolve, reject) => {
    const req = http.request(`${dev.base}/ws?peer=${id(33)}`, {
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'X-Sharerare-Net': '{"id":"ZZZZ","via":"forged"}' },
    });
    req.on('upgrade', (res, socket) => {
      let buf = Buffer.alloc(0);
      socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        const text = buf.toString('utf8');
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end > start) { socket.destroy(); resolve(text.slice(start, end + 1)); }
      });
    });
    req.on('response', (res) => reject(new Error(`no upgrade: ${res.statusCode}`)));
    req.on('error', reject);
    req.end();
  });
  assert.equal(JSON.parse(forged).net.id, net.id);
});

test('signals are relayed only to the addressed peer, with a trusted sender id', async () => {
  const a = client(id(11));
  const b = client(id(12));
  const c = client(id(13));
  await Promise.all([a.open, b.open, c.open]);
  a.send({ t: 'signal', to: id(12), from: 'forged', data: { sdp: { type: 'offer', sdp: 'v=0' } } });
  const got = await b.next((m) => m.t === 'signal');
  assert.equal(got.from, id(11), 'server stamps the real sender');
  assert.deepEqual(got.data, { sdp: { type: 'offer', sdp: 'v=0' } });
  await sleep(200);
  assert.equal(c.inbox.some((m) => m.t === 'signal'), false, 'third peer must not see it');
  // Garbage is ignored and doesn't kill the socket.
  a.send('not json');
  a.send({ t: 'signal', to: 'nope', data: 1 });
  a.send({ t: 'signal', to: id(12), data: 'x'.repeat(20_000) });
  a.send({ t: 'signal', to: id(12), data: { ok: 1 } });
  assert.deepEqual((await b.next((m) => m.t === 'signal' && m.data?.ok)).data, { ok: 1 });
  assert.equal(b.inbox.filter((m) => m.t === 'signal').length, 2, 'oversized message was dropped');
  for (const x of [a, b, c]) x.close();
});

test('pairing-code rooms are isolated from the network room and from each other', async () => {
  const net = client(id(21));
  const k1 = client(id(22), 'K7M2QX');
  await Promise.all([net.open, k1.open]);
  await k1.next((m) => m.t === 'peers');
  const k1b = client(id(23), 'K7M2QX');
  const k2 = client(id(24), 'ZZZ222');
  await Promise.all([k1b.open, k2.open]);
  assert.deepEqual((await k1b.next((m) => m.t === 'peers')).peers, [id(22)]);
  assert.deepEqual((await k2.next((m) => m.t === 'peers')).peers, []);
  await sleep(200);
  assert.equal(net.inbox.some((m) => m.t === 'join'), false);
  assert.equal(k2.inbox.some((m) => m.t === 'join'), false);
  for (const x of [net, k1, k1b, k2]) x.close();
});

test('a reconnecting tab replaces its old socket without a false "leave"', async () => {
  const watcher = client(id(31), 'ABCDEF');
  await watcher.open;
  const first = client(id(32), 'ABCDEF');
  await first.open;
  await watcher.next((m) => m.t === 'join' && m.peer === id(32));
  const second = client(id(32), 'ABCDEF');
  await second.open;
  await second.next((m) => m.t === 'peers');
  await sleep(400);
  assert.equal(watcher.inbox.some((m) => m.t === 'leave'), false);
  assert.deepEqual((await second.next((m) => m.t === 'peers')).peers, [id(31)]);
  second.close();
  assert.equal((await watcher.next((m) => m.t === 'leave')).peer, id(32));
  watcher.close();
});

test('only the tab that holds the key can reconnect under its peer id', async () => {
  const watcher = client(id(61), 'ABCDEG');
  await watcher.open;
  const key = 'k'.repeat(24);
  const mine = client(`${id(62)}&key=${key}`, 'ABCDEG');
  await mine.open;
  await watcher.next((m) => m.t === 'join' && m.peer === id(62));

  // Everyone in the room is told this peer id. Knowing it is not enough.
  assert.equal(await upgrade(`/ws?peer=${id(62)}&room=ABCDEG`), 409, 'no key');
  assert.equal(await upgrade(`/ws?peer=${id(62)}&key=${'x'.repeat(24)}&room=ABCDEG`), 409, 'another key');
  assert.equal(await upgrade(`/ws?peer=${id(62)}&key=nope&room=ABCDEG`), 400, 'not a key');
  await sleep(300);
  assert.equal(mine.ws.readyState, 1, 'the real tab was not kicked');
  assert.equal(watcher.inbox.some((m) => m.t === 'leave'), false);

  // The tab itself reconnects as before, without a false "leave".
  const again = client(`${id(62)}&key=${key}`, 'ABCDEG');
  await again.open;
  await again.next((m) => m.t === 'peers');
  await sleep(300);
  assert.ok(mine.ws.readyState >= 2, 'its old socket was replaced (closing or closed)');
  assert.equal(watcher.inbox.some((m) => m.t === 'leave'), false);
  again.close();
  assert.equal((await watcher.next((m) => m.t === 'leave')).peer, id(62));
  watcher.close();
});

test('keep-alive ping is answered', async () => {
  const a = client(id(41), 'ABCDEG');
  await a.open;
  a.send('ping');
  await a.next((m) => m.t === 'pong');
  a.close();
});

// Raw upgrade request so we can set headers a browser would set.
function upgrade(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${dev.base}${pathname}`, {
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); });
    req.on('error', reject);
    req.end();
  });
}

test('bad requests are refused', async () => {
  assert.equal(await upgrade(`/ws?peer=${id(51)}`), 101);
  assert.equal(await upgrade('/ws?peer=short'), 400);
  assert.equal(await upgrade(`/ws?peer=${id(52)}&room=lowercase`), 400);
  assert.equal(await upgrade(`/ws?peer=${id(53)}`, { Origin: 'https://evil.example' }), 403);
  assert.equal((await fetch(`${dev.base}/ws?peer=${id(54)}`)).status, 426);
  assert.equal((await fetch(`${dev.base}/nope`)).status, 404);
});
