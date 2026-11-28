'use strict';
const os = require('node:os');
const net = require('node:net');

// Normalise IPv4-mapped IPv6 ("::ffff:192.168.1.5") to plain IPv4.
function normalizeIp(ip) {
  if (!ip) return '';
  return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

function isLoopback(ip) {
  ip = normalizeIp(ip);
  return ip === '::1' || /^127\./.test(ip);
}

// True for addresses that can only come from the local network:
// loopback, RFC 1918, link-local, CGNAT (Tailscale etc.), IPv6 ULA / link-local.
function isPrivateIp(ip) {
  ip = normalizeIp(ip);
  if (isLoopback(ip)) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (net.isIPv6(ip)) {
    const first = parseInt(ip.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

// LAN IPv4 addresses of this machine, most likely Wi-Fi/Ethernet first.
function lanAddresses() {
  const out = [];
  for (const [ifname, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (!isPrivateIp(a.address) || a.address.startsWith('169.254.')) continue;
      // Skip common virtual adapters (Docker, VMs, VPN bridges).
      const virtual = /^(docker|br-|veth|vmnet|vboxnet|utun|bridge|awdl|llw)/i.test(ifname);
      out.push({ ifname, address: a.address, virtual });
    }
  }
  const rank = (x) => (x.virtual ? 2 : x.address.startsWith('192.168.') ? 0 : 1);
  return out.sort((x, y) => rank(x) - rank(y));
}

// Host header must point at us: an IP literal, localhost, a .local mDNS name,
// or this machine's hostname. Blocks DNS-rebinding attacks from web pages.
function isAllowedHostHeader(host, extraNames = []) {
  if (!host) return false;
  let h = host.toLowerCase();
  if (h.startsWith('[')) h = h.slice(1, h.indexOf(']'));
  else h = h.replace(/:\d+$/, '');
  if (net.isIP(h)) return true;
  if (h === 'localhost' || h.endsWith('.local')) return true;
  const names = [os.hostname().toLowerCase(), ...extraNames.map((n) => n.toLowerCase())];
  return names.includes(h) || names.includes(h.replace(/\.local$/, ''));
}

module.exports = { normalizeIp, isLoopback, isPrivateIp, lanAddresses, isAllowedHostHeader };
