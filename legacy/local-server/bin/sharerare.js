#!/usr/bin/env node
'use strict';
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const QRCode = require('qrcode');
const { Store } = require('../src/store');
const { createApp } = require('../src/server');
const { lanAddresses } = require('../src/net');
const { advertise } = require('../src/discovery');

const HELP = `Sharerare - share files on your local network

Usage: sharerare [options]

  -p, --port <n>        Port to listen on (default 4040, next free one if taken)
  -d, --dir <path>      Where shared files are kept (default ~/Sharerare)
  -n, --name <text>     Name shown to visitors (default: this computer's name)
      --pin <code>      Require a PIN from other devices
      --host-uploads    Only this computer can add files (others just download)
      --max-file <size> Max size of one file, e.g. 500M, 20G (default 50G)
      --quota <size>    Max total size of all shared files (default: unlimited)
      --no-mdns         Don't advertise sharerare.local on the network
      --open            Open the app in your browser after starting
  -h, --help            Show this help
`;

function parseSize(s) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i.exec(String(s).trim());
  if (!m) throw new Error(`Invalid size: ${s}`);
  const mult = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[m[2].toLowerCase()];
  return Math.round(Number(m[1]) * mult);
}

function parseArgs(argv) {
  const o = { port: 4040, dir: path.join(os.homedir(), 'Sharerare'), name: null, pin: null,
    uploads: 'everyone', maxFile: parseSize('50G'), quota: Infinity, mdns: true, open: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '-p': case '--port': o.port = Number(next()); break;
      case '-d': case '--dir': o.dir = path.resolve(next()); break;
      case '-n': case '--name': o.name = next(); break;
      case '--pin': o.pin = next(); break;
      case '--host-uploads': o.uploads = 'host'; break;
      case '--max-file': o.maxFile = parseSize(next()); break;
      case '--quota': o.quota = parseSize(next()); break;
      case '--no-mdns': o.mdns = false; break;
      case '--open': o.open = true; break;
      case '-h': case '--help': process.stdout.write(HELP); process.exit(0);
      default: throw new Error(`Unknown option: ${a}`);
    }
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('Invalid port');
  return o;
}

// Friendly machine name ("Anna's MacBook Air"), not a DHCP-assigned hostname/IP.
function computerName() {
  if (process.platform === 'darwin') {
    try {
      const n = require('node:child_process').execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim();
      if (n) return n;
    } catch {}
  }
  const h = os.hostname().replace(/\.local$/, '');
  return require('node:net').isIP(h) ? 'This computer' : h;
}

function listen(server, port, tries = 10) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      if (err.code === 'EADDRINUSE' && tries > 1) resolve(listen(server, port + 1, tries - 1));
      else reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port);
  });
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n\n${HELP}`);
    process.exit(2);
  }
  const name = opts.name || computerName();
  const log = (msg) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`);
  const store = new Store({ dir: opts.dir, maxFileSize: opts.maxFile, maxTotalSize: opts.quota });
  await store.init();

  let port = opts.port;
  let mdnsHost = null;
  const getUrls = () => [
    ...lanAddresses().filter((a) => !a.virtual).map((a) => `http://${a.address}:${port}`),
    ...(mdnsHost ? [`http://${mdnsHost}:${port}`] : []),
  ];
  const qrCache = new Map();
  const getQr = async (url) => {
    if (!url) return null;
    if (!qrCache.has(url)) qrCache.set(url, await QRCode.toString(url, { type: 'svg', margin: 1 }));
    return qrCache.get(url);
  };

  const server = createApp({ store, name, pin: opts.pin, uploads: opts.uploads, getUrls, getQr, log,
    extraHostNames: ['sharerare'] });
  port = await listen(server, opts.port);

  let mdns = { stop: async () => {} };
  if (opts.mdns) {
    const primary = lanAddresses().find((a) => !a.virtual);
    mdns = advertise({ port, name: `Sharerare on ${name}`, ip: primary?.address, log });
    mdnsHost = mdns.hostname;
  }

  const urls = getUrls();
  console.log(`\n  Sharerare is running - files stay on this computer and travel only over your LAN.\n`);
  console.log(`  On this computer:  http://localhost:${port}`);
  if (urls.length) {
    console.log(`  On other devices:  ${urls[0]}`);
    for (const u of urls.slice(1)) console.log(`                     ${u}`);
    console.log('\n' + (await QRCode.toString(urls[0], { type: 'terminal', small: true })));
  } else {
    console.log('  No LAN connection found - connect to Wi-Fi/Ethernet so other devices can reach you.');
  }
  console.log(`  Shared folder: ${opts.dir}`);
  if (opts.pin) console.log('  PIN protection: on');
  console.log('  Press Ctrl+C to stop.\n');

  if (opts.open) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    execFile(cmd, [`http://localhost:${port}`], () => {});
  }

  let stopping = false;
  const shutdown = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log('\n  Stopping...');
    server.closeSse();
    server.close();
    server.closeAllConnections?.();
    await mdns.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
