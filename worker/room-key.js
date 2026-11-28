// Pure helpers shared by the Worker and its tests.

// Pairing codes: 6 chars, no look-alikes (0/O, 1/I).
export const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
// Peer ids are random per page load, generated in the browser.
export const PEER_RE = /^[a-z0-9]{20,40}$/;
// A secret a page sends with its peer id, so only it can reconnect under that id.
export const KEY_RE = /^[a-z0-9]{16,40}$/;

function expandIPv6(ip) {
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const fill = tail === undefined ? [] : new Array(Math.max(0, 8 - h.length - t.length)).fill('0');
  return [...h, ...fill, ...t].map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}

// Private, loopback and link-local addresses. Cloudflare never reports one of
// these as the visitor's address, so they only show up under `wrangler dev`,
// where the dev server sees each device's own LAN address instead of a shared
// public one.
function isLocalAddress(ip) {
  if (!ip.includes(':')) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  const groups = expandIPv6(ip);
  if (groups.join(':') === '0:0:0:0:0:0:0:1') return true; // ::1
  const first = parseInt(groups[0], 16);
  return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00; // fe80::/10, fc00::/7
}

// Devices behind the same router share a public address, so that address is
// the "network". IPv4: the address itself. IPv6: the /64 prefix, because every
// device gets its own address inside it. Local addresses all map to one
// network, so discovery behaves under `wrangler dev` the way it does deployed.
export function networkKey(ip) {
  if (!ip) return 'unknown';
  ip = ip.trim().split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1];
  if (isLocalAddress(ip)) return 'local';
  if (!ip.includes(':')) return ip;
  return expandIPv6(ip).slice(0, 4).join(':');
}

// What a client is told about its own network, so two devices that don't find
// each other can be compared: a short label derived from the network key (the
// same on every device in that network room), the address family, and the
// provider name Cloudflare reports ("Orange Polska", "iCloud Private Relay").
const LABEL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export async function networkInfo(ip, provider) {
  const key = networkKey(ip);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`sharerare-net:${key}`)));
  const id = [...digest.slice(0, 4)].map((b) => LABEL_ALPHABET[b % LABEL_ALPHABET.length]).join('');
  if (key === 'local') return { id, family: null, via: 'local dev server' };
  if (key === 'unknown') return { id, family: null, via: null };
  return { id, family: key.includes(':') ? 'IPv6' : 'IPv4', via: typeof provider === 'string' && provider ? provider.slice(0, 60) : null };
}

// Which room a socket belongs to: an explicit pairing code, or the network.
export function roomName({ code, ip }) {
  if (code != null && code !== '') return CODE_RE.test(code) ? `code:${code}` : null;
  return `net:${networkKey(ip)}`;
}

// Pairing codes are short, so guessing them has to be slow: each network (an
// IPv4 address or an IPv6 /64) gets a budget of code-room connections a
// minute. `limiter` is a Workers rate limiter ({ limit({ key }) -> { success } }).
// The network room needs no budget (its name is the caller's own address),
// and neither does the local dev server.
export async function mayJoin({ code, ip, limiter }) {
  if (code == null || code === '' || !limiter) return true;
  const key = networkKey(ip);
  if (key === 'local') return true;
  try {
    return (await limiter.limit({ key })).success !== false;
  } catch {
    return true; // a limiter that is down must not take pairing down with it
  }
}
