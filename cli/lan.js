// Helpers for the command-line client. Pure, so they can be unit tested.
import path from 'node:path';

// Is this address on a local network? Private IPv4, IPv6 unique-local and
// link-local, and mDNS names (browsers hide their local addresses behind
// those). Everything else is a public address.
export function isLanAddress(address) {
  if (typeof address !== 'string' || !address) return false;
  const a = address.toLowerCase().split('%')[0];
  if (a.endsWith('.local')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) {
    const [x, y] = a.split('.').map(Number);
    return x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254);
  }
  if (a.includes(':')) {
    const first = parseInt(a.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80; // fc00::/7, fe80::/10
  }
  return false;
}

// The address inside an ICE candidate line ("candidate:1 1 UDP 2122 192.168.1.7 5000 typ host").
export function candidateAddress(line) {
  const parts = String(line || '').replace(/^a=/, '').trim().split(/\s+/);
  return parts[0]?.startsWith('candidate:') && parts.length >= 8 ? parts[4] : null;
}

// A browser never offers its public address here, because it has no STUN
// server to learn it from and hides local ones behind mDNS. A native client
// sees every address of the machine, so it must leave the public ones out
// itself: with a public IPv6 address two paired devices could otherwise link
// across the internet.
export const isLanCandidate = (line) => {
  const address = candidateAddress(line);
  return address !== null && isLanAddress(address) && /\btyp host\b/.test(line);
};

// With --internet, a paired device may also use the address a STUN server
// reported (srflx) or one learned during the checks (prflx). A relay never.
export const isAllowedCandidate = (line, { internet = false } = {}) => {
  if (isLanCandidate(line)) return true;
  if (!internet) return false;
  return candidateAddress(line) !== null && /\btyp (host|srflx|prflx)\b/.test(line);
};

export const filterSdp = (sdp, options) => String(sdp).split(/\r?\n/)
  .filter((line) => !line.startsWith('a=candidate:') || isAllowedCandidate(line.slice(2), options))
  .join('\r\n');

export const lanOnlySdp = (sdp) => filterSdp(sdp, { internet: false });

// Does this look like text? (For "cat" to a terminal.)
export const looksBinary = (bytes) => {
  const sample = bytes.subarray(0, 8000);
  for (const b of sample) if (b === 0) return true;
  return false;
};

// A file name from another device is untrusted: keep only its last path
// segment and drop anything that could escape the folder or confuse a terminal.
export function safeName(name) {
  let base = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop().trim();
  base = base.replace(/^\.+/, '').slice(0, 200);
  return base || 'file';
}

// Never overwrite: "report.pdf" -> "report (1).pdf".
export function freePath(dir, name, exists) {
  const { name: stem, ext } = path.parse(name);
  let candidate = path.join(dir, name);
  for (let n = 1; exists(candidate) || exists(`${candidate}.part`); n++) candidate = path.join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

export function fmtSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`;
}

const TYPES = {
  pdf: 'application/pdf', zip: 'application/zip', json: 'application/json', txt: 'text/plain', md: 'text/markdown',
  csv: 'text/csv', html: 'text/html', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg',
  m4a: 'audio/mp4', wav: 'audio/wav', doc: 'application/msword', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const typeOf = (name) => TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
