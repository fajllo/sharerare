// Sharerare signaling Worker.
//
// Its only job is to introduce browsers to each other: it relays WebRTC
// session descriptions and ICE candidates (a few KB per connection) between
// peers in the same room. File names, file contents and device names travel
// over the direct peer-to-peer link and never reach this Worker.

import { DurableObject } from 'cloudflare:workers';
import { KEY_RE, PEER_RE, mayJoin, networkInfo, roomName } from './room-key.js';

const MAX_PEERS_PER_ROOM = 32;
const MAX_MESSAGE_BYTES = 16 * 1024;
// Clients ping every 25 s (background tabs at least once a minute). Phones
// suspend background tabs without closing their sockets, so a socket that has
// been silent this long belongs to a tab that is gone: drop it, or it lingers
// in the room as a device nobody can reach.
const SILENT_MS = 150_000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/ws') return env.ASSETS.fetch(request);

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    // Only our own page may open signaling sockets.
    const origin = request.headers.get('Origin');
    if (origin) {
      let host = '';
      try { host = new URL(origin).host; } catch {}
      if (host !== url.host) return new Response('Cross-origin socket refused', { status: 403 });
    }
    const peer = url.searchParams.get('peer') || '';
    if (!PEER_RE.test(peer)) return new Response('Bad peer id', { status: 400 });
    const key = url.searchParams.get('key');
    if (key !== null && !KEY_RE.test(key)) return new Response('Bad key', { status: 400 });

    const ip = request.headers.get('CF-Connecting-IP');
    const name = roomName({ code: url.searchParams.get('room'), ip });
    if (!name) return new Response('Bad room code', { status: 400 });
    if (!(await mayJoin({ code: url.searchParams.get('room'), ip, limiter: env.CODE_JOINS }))) {
      return new Response('Too many pairing attempts from this network. Try again in a minute.', { status: 429 });
    }

    // Tell the client which network we see it on (shown in the pairing panel).
    const headers = new Headers(request.headers);
    headers.set('X-Sharerare-Net', JSON.stringify(await networkInfo(ip, request.cf?.asOrganization)));
    return env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(new Request(request, { headers }));
  },
};

// One Room per network (or per pairing code). Uses the WebSocket Hibernation
// API, so an idle room costs nothing while sockets stay open.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.silentMs = Number(env.SILENT_MS) || SILENT_MS;
    // Keep-alives are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // When we last heard from a socket: its last keep-alive, or its last message.
  lastHeard(ws) {
    const ping = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
    return Math.max(ping, ws.deserializeAttachment()?.seen ?? 0);
  }

  async sweepSoon() {
    if ((await this.ctx.storage.getAlarm()) == null) {
      await this.ctx.storage.setAlarm(Date.now() + Math.min(60_000, this.silentMs / 2));
    }
  }

  async alarm() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      if (now - this.lastHeard(ws) <= this.silentMs) continue;
      this.left(ws);
      try { ws.close(4001, 'silent'); } catch {}
    }
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
    if (open.length) await this.ctx.storage.setAlarm(Date.now() + Math.min(60_000, this.silentMs / 2));
  }

  peerOf(ws) {
    return ws.deserializeAttachment()?.peer;
  }

  broadcast(message, except) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(text); } catch {}
    }
  }

  async fetch(request) {
    const params = new URL(request.url).searchParams;
    const peer = params.get('peer');
    const key = params.get('key') || null;

    // A reconnecting tab replaces its old socket, and only that tab can: peer
    // ids are announced to the whole room, the key that came with one is not.
    // (Clients from before keys send none, and can still replace each other.)
    const mine = this.ctx.getWebSockets(peer);
    if (mine.some((old) => { const a = old.deserializeAttachment(); return a && !a.gone && (a.key ?? null) !== key; })) {
      return new Response('Peer id in use', { status: 409 });
    }
    for (const old of mine) {
      try { old.close(4000, 'replaced'); } catch {}
    }
    const others = this.ctx.getWebSockets()
      .map((ws) => ws.deserializeAttachment())
      .filter((a) => a?.peer && a.peer !== peer && !a.gone)
      .map((a) => a.peer);
    if (others.length >= MAX_PEERS_PER_ROOM) return new Response('Room is full', { status: 503 });

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [peer]);
    server.serializeAttachment({ peer, key, seen: Date.now() });
    let net = null;
    try { net = JSON.parse(request.headers.get('X-Sharerare-Net')); } catch {}
    server.send(JSON.stringify({ t: 'peers', peers: [...new Set(others)], net }));
    this.broadcast({ t: 'join', peer }, server);
    await this.sweepSoon();
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_BYTES) return;
    let msg;
    try { msg = JSON.parse(message); } catch { return; }
    if (msg?.t !== 'signal' || typeof msg.to !== 'string' || !PEER_RE.test(msg.to)) return;
    const attachment = ws.deserializeAttachment();
    const from = attachment?.peer;
    if (Date.now() - (attachment?.seen ?? 0) > 10_000) ws.serializeAttachment({ ...attachment, seen: Date.now() });
    const text = JSON.stringify({ t: 'signal', from, data: msg.data });
    for (const target of this.ctx.getWebSockets(msg.to)) {
      try { target.send(text); } catch {}
    }
  }

  webSocketClose(ws) {
    this.left(ws);
    try { ws.close(); } catch {}
  }

  webSocketError(ws) {
    this.left(ws);
  }

  left(ws) {
    const attachment = ws.deserializeAttachment();
    const peer = attachment?.peer;
    if (!peer || attachment.gone) return;
    ws.serializeAttachment({ ...attachment, gone: true }); // announce a socket's departure once
    // If the same tab already reconnected on a new socket, it hasn't left.
    const stillHere = this.ctx.getWebSockets(peer).some((other) => other !== ws && !other.deserializeAttachment()?.gone);
    if (!stillHere) this.broadcast({ t: 'leave', peer }, ws);
  }
}
