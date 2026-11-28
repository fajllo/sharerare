'use strict';
// mDNS / Bonjour advertising (multicast on the local link only, never leaves
// the LAN) so other machines can open http://sharerare.local:<port>.
//
// Preferred: the OS's own mDNS daemon (macOS mDNSResponder via `dns-sd`,
// Linux Avahi via `avahi-publish`). It owns port 5353, already has the
// "Local Network" permission on macOS, and survives sleep/wake. Fallback:
// the pure-JS bonjour-service responder (Windows, or Linux without Avahi).

const { spawn, spawnSync } = require('node:child_process');

const hasCmd = (cmd) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd]).status === 0;

function spawnQuiet(cmd, args, log) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (d) => log(`! ${cmd}: ${String(d).trim()}`));
  child.on('error', (err) => log(`! ${cmd} failed: ${err.message}`));
  process.once('exit', () => child.kill()); // never leave an orphaned advert behind
  return child;
}

function advertise({ port, name, ip, hostLabel = 'sharerare', log = () => {} }) {
  const hostname = `${hostLabel}.local`;
  const txt = ['app=sharerare', 'path=/'];

  if (process.platform === 'darwin' && ip && hasCmd('dns-sd')) {
    // -P registers the service AND an A record for hostname -> ip.
    const child = spawnQuiet('dns-sd', ['-P', name, '_http._tcp', 'local', String(port), hostname, ip, ...txt], log);
    return { hostname, via: 'dns-sd', stop: async () => child.kill() };
  }

  if (process.platform === 'linux' && ip && hasCmd('avahi-publish')) {
    const svc = spawnQuiet('avahi-publish', ['-s', name, '_http._tcp', String(port), ...txt], log);
    const addr = spawnQuiet('avahi-publish', ['-a', '-R', hostname, ip], log);
    return { hostname, via: 'avahi', stop: async () => { svc.kill(); addr.kill(); } };
  }

  let bonjour;
  let reported = false;
  try {
    const { Bonjour } = require('bonjour-service');
    bonjour = new Bonjour({}, (err) => {
      if (!reported) log(`! mDNS error: ${err.message} (other devices can still use the IP address)`);
      reported = true;
    });
  } catch (err) {
    log(`! mDNS unavailable: ${err.message}`);
    return { hostname: null, via: null, stop: async () => {} };
  }
  bonjour.publish({ name, type: 'http', port, host: hostname, txt: { app: 'sharerare', path: '/' }, probe: true })
    .on('error', (err) => log(`! mDNS publish failed: ${err.message}`));
  return {
    hostname,
    via: 'bonjour-service',
    stop: () =>
      new Promise((resolve) => {
        setTimeout(resolve, 1000).unref();
        try {
          bonjour.unpublishAll(() => bonjour.destroy(() => resolve()));
        } catch {
          resolve();
        }
      }),
  };
}

module.exports = { advertise };
