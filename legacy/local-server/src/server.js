'use strict';
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { normalizeIp, isLoopback, isPrivateIp, isAllowedHostHeader } = require('./net');
const { TooLargeError, QuotaError } = require('./store');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
// Only these types may be shown inline (thumbnails). Everything else is a forced download.
const INLINE_SAFE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/;
const TEXT_PREVIEW_MAX = 20 * 1024;

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// RFC 6266 / 5987: ASCII fallback + UTF-8 filename* for Polish letters, emoji etc.
function contentDisposition(name, inline) {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

function createApp(opts) {
  const {
    store,
    name = 'Sharerare',
    pin = null,
    uploads = 'everyone', // 'everyone' | 'host'
    allowPublicIps = false,
    isHost = (req) => isLoopback(req.socket.remoteAddress),
    getUrls = () => [],
    getQr = async () => null,
    extraHostNames = [],
    log = () => {},
  } = opts;

  const secret = crypto.randomBytes(32);
  const authToken = crypto.createHmac('sha256', secret).update('pin-ok').digest('hex');
  const sseClients = new Set();
  const pinAttempts = new Map(); // ip -> { count, resetAt }

  function broadcast(event, data = {}) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) res.write(msg);
  }

  function send(res, status, body, headers = {}) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    const payload = isJson ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(payload);
  }

  const fail = (res, status, error, headers) => send(res, status, { error }, headers);

  function publicItem(item, ctx) {
    const mine = !!item.ownerToken && item.ownerToken === ctx.clientId;
    return {
      id: item.id,
      name: item.name,
      type: item.type,
      size: item.size,
      sha256: item.sha256,
      uploader: item.uploader,
      createdAt: item.createdAt,
      kind: item.kind || 'file',
      text: item.text,
      previewable: INLINE_SAFE.test(item.type),
      mine,
      canDelete: ctx.host || mine,
    };
  }

  function checkPin(req, res, ctx) {
    if (!pin || ctx.host || ctx.cookies.sr_auth === authToken) return true;
    fail(res, 401, 'PIN required');
    return false;
  }

  async function handleAuth(req, res, ctx) {
    const now = Date.now();
    const rec = pinAttempts.get(ctx.ip) || { count: 0, resetAt: now + 60_000 };
    if (now > rec.resetAt) Object.assign(rec, { count: 0, resetAt: now + 60_000 });
    if (rec.count >= 5) return fail(res, 429, 'Too many attempts, wait a minute');
    rec.count++;
    pinAttempts.set(ctx.ip, rec);

    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1000) return fail(res, 413, 'Body too large');
    }
    let given;
    try { given = String(JSON.parse(body).pin ?? ''); } catch { return fail(res, 400, 'Bad JSON'); }
    const a = Buffer.from(crypto.createHash('sha256').update(given).digest());
    const b = Buffer.from(crypto.createHash('sha256').update(String(pin)).digest());
    if (!pin || !crypto.timingSafeEqual(a, b)) return fail(res, 403, 'Wrong PIN');
    pinAttempts.delete(ctx.ip);
    send(res, 200, { ok: true }, {
      'Set-Cookie': `sr_auth=${authToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
    });
  }

  async function handleInfo(req, res, ctx) {
    const urls = getUrls();
    send(res, 200, {
      name,
      isHost: ctx.host,
      needsPin: !!pin && !ctx.host && ctx.cookies.sr_auth !== authToken,
      canUpload: uploads === 'everyone' || ctx.host,
      maxFileSize: Number.isFinite(store.maxFileSize) ? store.maxFileSize : null,
      quota: Number.isFinite(store.maxTotalSize) ? store.maxTotalSize : null,
      used: store.usedBytes(),
      urls,
      qr: ctx.host ? await getQr(urls[0]) : null,
    });
  }

  async function handleUpload(req, res, ctx) {
    if (uploads !== 'everyone' && !ctx.host) return fail(res, 403, 'Only the host can upload');
    let fileName;
    try { fileName = decodeURIComponent(req.headers['x-file-name'] || ''); } catch { return fail(res, 400, 'Bad file name'); }
    let uploader = '';
    try { uploader = decodeURIComponent(req.headers['x-uploader'] || ''); } catch {}
    const len = req.headers['content-length'];
    const kind = req.headers['x-kind'] === 'text' ? 'text' : 'file';
    try {
      const item = await store.add(req, {
        name: fileName || (kind === 'text' ? 'note.txt' : 'file'),
        type: kind === 'text' ? 'text/plain; charset=utf-8' : req.headers['content-type'],
        uploader: uploader || (ctx.host ? 'Host' : ctx.ip),
        ownerToken: ctx.clientId,
        expectedSize: len != null ? Number(len) : undefined,
      });
      if (kind === 'text') {
        item.kind = 'text';
        if (item.size <= TEXT_PREVIEW_MAX) item.text = await fsp.readFile(store.blobPath(item.id), 'utf8');
        await store.persist();
      }
      log(`+ ${item.name} (${item.size} B) from ${item.uploader} [${ctx.ip}]`);
      broadcast('changed', { added: item.id });
      send(res, 201, publicItem(item, ctx));
    } catch (err) {
      if (err instanceof TooLargeError) return fail(res, 413, err.message, { Connection: 'close' });
      if (err instanceof QuotaError) return fail(res, 507, err.message, { Connection: 'close' });
      if (err.code === 'ERR_STREAM_PREMATURE_CLOSE' || err.code === 'ECONNRESET' || req.aborted) {
        log(`x upload aborted by ${ctx.ip}`);
        return res.destroy();
      }
      throw err;
    }
  }

  function handleDownload(req, res, ctx, item) {
    const url = new URL(req.url, 'http://x');
    const inline = url.searchParams.get('preview') === '1' && INLINE_SAFE.test(item.type);
    const file = store.blobPath(item.id);
    const headers = {
      'Content-Type': inline ? item.type : item.kind === 'text' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
      'Content-Disposition': contentDisposition(item.name, inline),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-cache',
      ETag: `"${item.sha256}"`,
      'Content-Security-Policy': "sandbox; default-src 'none'",
    };
    if (req.headers['if-none-match'] === headers.ETag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const range = req.headers.range ? parseRange(req.headers.range, item.size) : null;
    if (range === 'invalid') {
      return fail(res, 416, 'Range not satisfiable', { 'Content-Range': `bytes */${item.size}` });
    }
    let stream;
    if (range) {
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${item.size}`,
        'Content-Length': range.end - range.start + 1,
      });
      stream = fs.createReadStream(file, { start: range.start, end: range.end });
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': item.size });
      stream = fs.createReadStream(file);
    }
    if (req.method === 'HEAD') return res.end();
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  function handleEvents(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\nevent: hello\ndata: {}\n\n');
    sseClients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
  }

  async function serveStatic(req, res, entry) {
    const [file, type] = entry;
    const body = await fsp.readFile(path.join(PUBLIC_DIR, file));
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function route(req, res) {
    const ip = normalizeIp(req.socket.remoteAddress);

    // 1. Only local-network clients, unless explicitly overridden.
    if (!allowPublicIps && !isPrivateIp(ip)) return fail(res, 403, 'Sharerare only serves the local network');
    // 2. DNS-rebinding guard.
    if (!isAllowedHostHeader(req.headers.host, extraHostNames)) return fail(res, 403, 'Unknown host');
    // 3. CSRF guard: state-changing requests from other origins are refused.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin) {
      let originHost = '';
      try { originHost = new URL(req.headers.origin).host; } catch {}
      if (originHost !== req.headers.host) return fail(res, 403, 'Cross-origin request refused');
    }

    const cookies = parseCookies(req.headers.cookie);
    let clientId = /^[a-f0-9]{32}$/.test(cookies.sr_id || '') ? cookies.sr_id : null;
    if (!clientId) {
      clientId = crypto.randomBytes(16).toString('hex');
      res.setHeader('Set-Cookie', `sr_id=${clientId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`);
    }
    const ctx = { ip, cookies, clientId, host: !!isHost(req) };

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );

    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const m = req.method;

    if ((m === 'GET' || m === 'HEAD') && STATIC[p]) return serveStatic(req, res, STATIC[p]);
    if (p === '/api/info' && m === 'GET') return handleInfo(req, res, ctx);
    if (p === '/api/auth' && m === 'POST') return handleAuth(req, res, ctx);

    if (!p.startsWith('/api/')) return fail(res, 404, 'Not found');
    if (!checkPin(req, res, ctx)) return;

    if (p === '/api/events' && m === 'GET') return handleEvents(req, res);
    if (p === '/api/files' && m === 'GET') return send(res, 200, store.list().map((i) => publicItem(i, ctx)));
    if (p === '/api/files' && m === 'PUT') return handleUpload(req, res, ctx);
    if (p === '/api/files' && m === 'DELETE') {
      if (!ctx.host) return fail(res, 403, 'Only the host can clear everything');
      const n = await store.clear();
      broadcast('changed', {});
      return send(res, 200, { removed: n });
    }

    const fm = /^\/api\/files\/([a-f0-9]{24})$/.exec(p);
    if (fm) {
      const item = store.get(fm[1]);
      if (!item) return fail(res, 404, 'File not found');
      if (m === 'GET' || m === 'HEAD') return handleDownload(req, res, ctx, item);
      if (m === 'DELETE') {
        if (!publicItem(item, ctx).canDelete) return fail(res, 403, 'Only the host or the uploader can delete this');
        await store.remove(item.id);
        log(`- ${item.name} [${ctx.ip}]`);
        broadcast('changed', { removed: item.id });
        return send(res, 200, { ok: true });
      }
    }
    return fail(res, 404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      log(`! ${err.stack || err}`);
      if (!res.headersSent) fail(res, 500, 'Internal error');
      else res.destroy();
    });
  });
  // Large files over Wi-Fi can take a long time: no request timeout, but keep
  // a header timeout so idle sockets don't pile up.
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.timeout = 0;
  server.on('close', () => { for (const r of sseClients) r.end(); });
  server.closeSse = () => { for (const r of sseClients) r.end(); sseClients.clear(); };
  return server;
}

module.exports = { createApp, parseRange, contentDisposition };
