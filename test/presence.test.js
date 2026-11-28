// Tabs that go silent (a phone suspends a background tab without closing its
// socket) are dropped from the room, so they don't linger as devices nobody
// can reach. Runs with a short silence limit.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDev, sleep } from './helpers.js';

let dev;
before(async () => { dev = await startDev(8795, ['--var', 'SILENT_MS:3000']); });
after(async () => { await dev?.stop(); });

function client(peer, { ping = false } = {}) {
  const ws = new WebSocket(`${dev.ws}/ws?peer=${peer}`);
  const inbox = [];
  ws.onmessage = (e) => { if (e.data !== 'pong') inbox.push(JSON.parse(e.data)); };
  const closed = new Promise((r) => { ws.onclose = (e) => r(e.code); });
  const open = new Promise((r) => { ws.onopen = r; });
  const timer = ping ? setInterval(() => ws.readyState === 1 && ws.send('ping'), 1000) : null;
  return { ws, inbox, open, closed, stop: () => { clearInterval(timer); ws.close(); } };
}

test('a silent socket is dropped and announced as gone; a pinging one stays', async () => {
  const alive = client('a'.repeat(24), { ping: true });
  await alive.open;
  const silent = client('s'.repeat(24));
  await silent.open;

  const end = Date.now() + 15_000;
  while (!alive.inbox.some((m) => m.t === 'leave' && m.peer === 's'.repeat(24)) && Date.now() < end) await sleep(100);
  assert.ok(alive.inbox.some((m) => m.t === 'leave' && m.peer === 's'.repeat(24)), 'the others are told it left');
  // (The close frame itself may arrive later; what matters is that the room let go.)
  assert.equal(alive.ws.readyState, WebSocket.OPEN, 'the pinging client is kept');

  // A newcomer no longer sees the silent one.
  const late = client('l'.repeat(24), { ping: true });
  await late.open;
  await sleep(300);
  assert.deepEqual(late.inbox.find((m) => m.t === 'peers').peers, ['a'.repeat(24)]);
  alive.stop();
  late.stop();
});
