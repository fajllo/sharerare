// A small ZIP writer for "Download all as .zip".
//
// Files are stored, not compressed: what people share (photos, video, PDFs,
// archives) is usually compressed already, and storing keeps this fast and
// lets the archive be assembled from Blobs without copying bytes. The CRC is
// computed while the bytes arrive, so nothing is read twice. ZIP64 records
// are added only when a size, offset or count needs them.

const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  TABLE[n] = c >>> 0;
}

export function crc32(bytes, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const COALESCE = 32 * 1024 * 1024;

// Receives one file's bytes from the mesh (see Mesh#download's `sink`).
export class EntrySink {
  constructor() {
    this.crc = 0;
    this.size = 0;
    this.parts = [];
    this.loose = [];
    this.looseBytes = 0;
    this.blob = null;
  }

  write(buffer) {
    const bytes = new Uint8Array(buffer);
    this.crc = crc32(bytes, this.crc);
    this.size += bytes.length;
    this.loose.push(buffer);
    this.looseBytes += bytes.length;
    if (this.looseBytes >= COALESCE) this.fold();
  }

  fold() {
    if (!this.loose.length) return;
    this.parts.push(new Blob(this.loose));
    this.loose = [];
    this.looseBytes = 0;
  }

  close() {
    this.fold();
    this.blob = new Blob(this.parts);
    this.parts = [];
  }

  abort() {
    this.parts = [];
    this.loose = [];
    this.blob = null;
  }
}

// "a/b.txt" twice becomes "a/b.txt" and "a/b (1).txt". Case-insensitive,
// because the archive is usually unpacked on a case-insensitive disk.
export function uniquePath(path, used) {
  const slash = path.lastIndexOf('/') + 1;
  const dir = path.slice(0, slash);
  const file = path.slice(slash);
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : '';
  let candidate = path;
  for (let n = 1; used.has(candidate.toLowerCase()); n++) candidate = `${dir}${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

// Names from other devices are untrusted: no absolute paths, no "..", no
// characters that unpack badly on Windows or macOS.
export function cleanSegment(name) {
  const s = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 180);
  return s || 'file';
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

// entries: [{ path, blob, crc, size, date? }] -> Blob (application/zip)
// `limit` exists for tests: it forces ZIP64 records on small archives.
export function buildZip(entries, { limit = MAX32 } = {}) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = enc.encode(entry.path);
    const { time, date } = dosDateTime(entry.date);
    const big = entry.size >= limit;
    const local = new DataView(new ArrayBuffer(30 + name.length + (big ? 20 : 0)));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, big ? 45 : 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, entry.crc >>> 0, true);
    local.setUint32(18, big ? MAX32 : entry.size, true);
    local.setUint32(22, big ? MAX32 : entry.size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, big ? 20 : 0, true);
    new Uint8Array(local.buffer).set(name, 30);
    if (big) {
      const x = 30 + name.length;
      local.setUint16(x, 0x0001, true);
      local.setUint16(x + 2, 16, true);
      local.setBigUint64(x + 4, BigInt(entry.size), true);
      local.setBigUint64(x + 12, BigInt(entry.size), true);
    }
    parts.push(local.buffer, entry.blob);

    const farOffset = offset >= limit;
    const extra = (big ? 16 : 0) + (farOffset ? 8 : 0);
    const head = new DataView(new ArrayBuffer(46 + name.length + (extra ? extra + 4 : 0)));
    head.setUint32(0, 0x02014b50, true);
    head.setUint16(4, 0x0300 | 45, true); // made by Unix, spec 4.5
    head.setUint16(6, big || farOffset ? 45 : 20, true);
    head.setUint16(8, 0x0800, true);
    head.setUint16(10, 0, true);
    head.setUint16(12, time, true);
    head.setUint16(14, date, true);
    head.setUint32(16, entry.crc >>> 0, true);
    head.setUint32(20, big ? MAX32 : entry.size, true);
    head.setUint32(24, big ? MAX32 : entry.size, true);
    head.setUint16(28, name.length, true);
    head.setUint16(30, extra ? extra + 4 : 0, true);
    head.setUint32(38, (0o100644 << 16) >>> 0, true); // a regular file, rw-r--r--
    head.setUint32(42, farOffset ? MAX32 : offset, true);
    new Uint8Array(head.buffer).set(name, 46);
    if (extra) {
      let x = 46 + name.length;
      head.setUint16(x, 0x0001, true);
      head.setUint16(x + 2, extra, true);
      x += 4;
      if (big) {
        head.setBigUint64(x, BigInt(entry.size), true);
        head.setBigUint64(x + 8, BigInt(entry.size), true);
        x += 16;
      }
      if (farOffset) head.setBigUint64(x, BigInt(offset), true);
    }
    central.push(head.buffer);
    offset += local.byteLength + entry.size;
  }

  const cdStart = offset;
  const cdSize = central.reduce((n, b) => n + b.byteLength, 0);
  parts.push(...central);
  const count = entries.length;
  const zip64 = count >= MAX16 || cdStart >= limit || cdSize >= limit;

  if (zip64) {
    const rec = new DataView(new ArrayBuffer(56 + 20));
    rec.setUint32(0, 0x06064b50, true);
    rec.setBigUint64(4, 44n, true);
    rec.setUint16(12, 0x0300 | 45, true);
    rec.setUint16(14, 45, true);
    rec.setBigUint64(24, BigInt(count), true);
    rec.setBigUint64(32, BigInt(count), true);
    rec.setBigUint64(40, BigInt(cdSize), true);
    rec.setBigUint64(48, BigInt(cdStart), true);
    rec.setUint32(56, 0x07064b50, true); // locator
    rec.setBigUint64(64, BigInt(cdStart + cdSize), true);
    rec.setUint32(72, 1, true);
    parts.push(rec.buffer);
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, zip64 ? MAX16 : count, true);
  end.setUint16(10, zip64 ? MAX16 : count, true);
  end.setUint32(12, zip64 ? MAX32 : cdSize, true);
  end.setUint32(16, zip64 ? MAX32 : cdStart, true);
  parts.push(end.buffer);
  return new Blob(parts, { type: 'application/zip' });
}
