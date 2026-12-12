import test from 'node:test';
import assert from 'node:assert/strict';
import { Mesh } from '../public/js/mesh.js';

function transfer(t, sink, size = 2) {
  const mesh = new Mesh({ origin: 'http://localhost' });
  t.after(() => clearInterval(mesh.beat));
  const messages = [];
  const channel = { send: (s) => messages.push(JSON.parse(s)), close() {} };
  const peer = { state: 'connected', rx: 0, pc: { createDataChannel: () => channel } };
  mesh.peers.set('peer', peer);
  const d = mesh.download('peer', { id: 'file', size }, { sink });
  channel.onmessage({ data: JSON.stringify({ size }) });
  const push = (n) => channel.onmessage({ data: Uint8Array.of(n).buffer });
  return { d, messages, push, mesh, channel };
}

test('ordered writes and successful close precede the final acknowledgement', async (t) => {
  const order = [];
  const gate = Promise.withResolvers();
  const close = Promise.withResolvers();
  const { d, push, messages } = transfer(t, {
    disk: true,
    async write(data) { order.push(new Uint8Array(data)[0]); await gate.promise; },
    close() { order.push('close'); return close.promise; },
  });
  push(1);
  push(2);
  assert.equal(d.state, 'saving');
  assert.deepEqual(order, [1]);
  gate.resolve();
  await d.pending;
  assert.deepEqual(order, [1, 2, 'close']);
  assert.deepEqual(messages, []);
  close.resolve();
  await close.promise;
  assert.equal(d.state, 'done');
  assert.deepEqual(messages, [{ done: true }]);
});

test('write rejection aborts once, without closing, acknowledging or writing queued bytes', async (t) => {
  const order = [];
  const { push, d, messages } = transfer(t, {
    disk: true,
    async write() { order.push('write'); throw new Error('disk full'); },
    close() { order.push('close'); },
    async abort() { order.push('abort'); throw new Error('already closed'); },
  });
  push(1);
  push(2);
  await d.pending;
  assert.equal(d.state, 'error');
  assert.deepEqual(order, ['write', 'abort']);
  assert.deepEqual(messages, []);
});

test('cancelling during a write ignores a late resolution', async (t) => {
  const gate = Promise.withResolvers();
  const { push, d, messages, mesh } = transfer(t, {
    disk: true, write: () => gate.promise, abort() {},
  });
  push(1);
  mesh.cancelDownload(d.key);
  gate.resolve();
  await d.pending;
  assert.equal(d.state, 'cancelled');
  assert.deepEqual(messages, []);
});

test('byte counts on either side of 4 GiB stay exact across the final write', async (t) => {
  for (const size of [2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1, 4.5 * 1024 ** 3]) {
    const { d, push, messages } = transfer(t, { write() {}, close() {} }, size);
    // Arithmetic only. Start one byte before the expected end.
    d.received = d.written = size - 1;
    push(42);
    assert.equal(d.received, size);
    assert.equal(d.state, 'done');
    assert.deepEqual(messages, [{ done: true }]);
  }
});
