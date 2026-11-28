'use strict';
// File store: blobs live on disk under <dir>/files/<id>, metadata in <dir>/index.json.
// Files are stored under random ids, never under the user-supplied name, so a
// malicious filename can never escape the storage directory.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

class TooLargeError extends Error {
  constructor(limit) {
    super(`File exceeds the ${limit} byte limit`);
    this.code = 'TOO_LARGE';
  }
}

class QuotaError extends Error {
  constructor() {
    super('Shared storage is full');
    this.code = 'QUOTA';
  }
}

// Strip path components, control chars and characters that are illegal on
// common filesystems; keep unicode (Polish letters etc.) intact.
function sanitizeName(raw) {
  let name = String(raw ?? '').normalize('NFC');
  name = name.split(/[\\/]/).pop();
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  name = name.replace(/^\.+/, ''); // no hidden files / "..": leading dots dropped
  if (!name) name = 'file';
  if (Buffer.byteLength(name) > 200) {
    const ext = path.extname(name).slice(0, 20);
    let base = name.slice(0, name.length - ext.length);
    while (Buffer.byteLength(base + ext) > 200) base = base.slice(0, -1);
    name = base + ext;
  }
  return name;
}

class Store {
  constructor({ dir, maxFileSize = Infinity, maxTotalSize = Infinity }) {
    this.dir = dir;
    this.filesDir = path.join(dir, 'files');
    this.indexPath = path.join(dir, 'index.json');
    this.maxFileSize = maxFileSize;
    this.maxTotalSize = maxTotalSize;
    this.items = new Map();
    this.reserved = 0; // bytes of uploads in flight, counted against quota
  }

  async init() {
    await fsp.mkdir(this.filesDir, { recursive: true });
    try {
      const list = JSON.parse(await fsp.readFile(this.indexPath, 'utf8'));
      for (const item of list) {
        // Drop index entries whose blob vanished.
        try {
          await fsp.access(this.blobPath(item.id));
          this.items.set(item.id, item);
        } catch {}
      }
    } catch {}
    // Remove orphaned blobs / partial uploads left by a crash.
    for (const f of await fsp.readdir(this.filesDir)) {
      if (!this.items.has(f)) await fsp.rm(path.join(this.filesDir, f), { force: true });
    }
    await this.persist();
  }

  blobPath(id) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('bad id');
    return path.join(this.filesDir, id);
  }

  usedBytes() {
    let total = 0;
    for (const i of this.items.values()) total += i.size;
    return total;
  }

  list() {
    return [...this.items.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id) {
    return this.items.get(id) || null;
  }

  // Stream `readable` to disk. `expectedSize` (Content-Length) lets us reject
  // early; the byte counter enforces the limit even without it.
  async add(readable, { name, type, uploader, ownerToken, expectedSize }) {
    const limit = this.maxFileSize;
    if (expectedSize != null && expectedSize > limit) throw new TooLargeError(limit);
    const reserve = expectedSize ?? 0;
    if (this.usedBytes() + this.reserved + reserve > this.maxTotalSize) throw new QuotaError();
    this.reserved += reserve;

    const id = crypto.randomBytes(12).toString('hex');
    const tmp = path.join(this.filesDir, `${id}.part`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    const store = this;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > limit) return cb(new TooLargeError(limit));
        if (store.usedBytes() + store.reserved - reserve + size > store.maxTotalSize) return cb(new QuotaError());
        hash.update(chunk);
        cb(null, chunk);
      },
    });

    try {
      await pipeline(readable, meter, fs.createWriteStream(tmp, { flags: 'wx' }));
      await fsp.rename(tmp, this.blobPath(id));
    } catch (err) {
      await fsp.rm(tmp, { force: true });
      throw err;
    } finally {
      this.reserved -= reserve;
    }

    const item = {
      id,
      name: sanitizeName(name),
      type: String(type || 'application/octet-stream').slice(0, 100),
      size,
      sha256: hash.digest('hex'),
      uploader: String(uploader || 'Unknown device').slice(0, 60),
      ownerToken: ownerToken || null,
      createdAt: Date.now(),
    };
    this.items.set(id, item);
    await this.persist();
    return item;
  }

  async remove(id) {
    if (!this.items.has(id)) return false;
    this.items.delete(id);
    await fsp.rm(this.blobPath(id), { force: true });
    await this.persist();
    return true;
  }

  async clear() {
    const ids = [...this.items.keys()];
    for (const id of ids) await this.remove(id);
    return ids.length;
  }

  // Writes are serialized so concurrent uploads never race on the temp file.
  persist() {
    this._chain = (this._chain || Promise.resolve()).then(async () => {
      const tmp = `${this.indexPath}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(this.list(), null, 2));
      await fsp.rename(tmp, this.indexPath);
    });
    return this._chain;
  }
}

module.exports = { Store, sanitizeName, TooLargeError, QuotaError };
