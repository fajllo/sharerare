# Sharerare

Share files on your local network. Start Sharerare on one computer and drop in a file. Any other device on the same Wi-Fi or wired network can open the address (or scan the QR code), see the file and download it. Other devices can share files back the same way.

**Everything stays on your LAN.** There is no cloud relay, account, CDN, external font or analytics. Files go from the host computer straight to the other device over plain HTTP on the local network. The server refuses any connection that doesn't come from a private address.

## Quick start

```bash
npm install
npm start            # starts on port 4040 and opens the page in your browser
```

Other devices open one of the addresses the terminal prints:

- `http://192.168.x.x:4040`: always works.
- `http://sharerare.local:4040`: works when the device supports mDNS/Bonjour (macOS, iOS, Windows 10+, most Linux, and Android 12+ in Chrome).
- The QR code in the terminal and on the host's page.

Only the host needs Sharerare installed. Other devices just use a browser.

### Options

```
sharerare [options]
  -p, --port <n>        Port (default 4040; uses the next free one if it's taken)
  -d, --dir <path>      Where shared files are kept (default ~/Sharerare)
  -n, --name <text>     Name shown to visitors (default: this computer's name)
      --pin <code>      Require a PIN from other devices
      --host-uploads    Only the host can add files; other devices can only download
      --max-file <size> Max size of one file, e.g. 500M, 20G (default 50G)
      --quota <size>    Max total size of all shared files (default: unlimited)
      --no-mdns         Don't advertise sharerare.local
      --open            Open the browser after starting
```

## Features

- Drag and drop anywhere on the page, a file picker, or paste with Ctrl/Cmd+V for files and text
- Share text and links as well as files, with an inline preview and a Copy button
- Live updates over Server-Sent Events: a new file appears on every open device right away
- Upload progress with speed, parallel uploads and cancel
- Thumbnails for images
- Resumable downloads (HTTP Range), so large video files can also be streamed
- Unicode file names (Polish letters, emoji) are kept on download
- Files persist across restarts. Partial uploads left by a crash are cleaned up on start
- Works on phones and in light or dark mode

## Security model

Sharerare is designed for a trusted home or office network.

| Threat | Mitigation |
|---|---|
| Exposure to the internet (port forward, public IP) | Requests from non-private IPs get a 403 |
| DNS rebinding from a malicious website | `Host` header must be an IP, `localhost`, `*.local` or this machine's name |
| CSRF from other sites | Cross-origin `Origin` on any write is refused, and cookies are `SameSite=Strict` |
| Path traversal in file names | Blobs are stored under random IDs and names are sanitised |
| Stored XSS via uploaded HTML or SVG | Always served as `application/octet-stream` + `attachment` + `nosniff` + `CSP: sandbox`. Only raster images display inline |
| Strangers deleting your files | Only the host (localhost) or the device that uploaded a file can delete it |
| Disk filling up | Per-file limit plus an optional total quota, enforced while streaming |
| PIN brute force | 5 attempts per minute per IP. PIN is compared in constant time |

Known limitation: traffic is plain HTTP, so on an untrusted network (café Wi-Fi) others on that network could sniff transfers. Use `--pin` and avoid sensitive files there, or see the roadmap below.

## Architecture

```
 Host computer                                    Other device (any browser)
┌──────────────────────────────┐                 ┌───────────────────────┐
│ node bin/sharerare.js        │◄── HTTP (LAN) ──│ http://192.168.x.x    │
│  ├─ src/server.js  HTTP API  │                 │  or sharerare.local   │
│  ├─ src/store.js   files     │── SSE events ──►│  public/ (vanilla JS) │
│  ├─ src/net.js     LAN guards│                 └───────────────────────┘
│  └─ src/discovery.js  mDNS ──┼── multicast 224.0.0.251:5353 (link-local only)
└──────────────────────────────┘
```

| Endpoint | |
|---|---|
| `GET /api/info` | Host name, URLs, limits and QR code (host only) |
| `GET /api/files` | List of shared files |
| `PUT /api/files` | Upload (raw body, `X-File-Name`, `X-Uploader`, optional `X-Kind: text`) |
| `GET /api/files/:id` | Download (supports `Range`, and `?preview=1` for safe images) |
| `DELETE /api/files/:id` | Remove one file (uploader or host) |
| `DELETE /api/files` | Clear all files (host only) |
| `GET /api/events` | Server-Sent Events stream (`changed`) |
| `POST /api/auth` | Unlock with the PIN |

Runtime dependencies are `bonjour-service` (mDNS fallback) and `qrcode`, and nothing else. Node 18 or newer is required.

## Tests

```bash
npm test
```

The suite has 27 tests covering round-trip byte equality (including 64 MB), Unicode names, path traversal, Range, size limits with and without Content-Length, quota, delete permissions, PIN and lockout, host-only mode, SSE, CSRF, DNS rebinding, non-LAN refusal, inline-type safety, parallel uploads, aborted uploads, persistence, and a check that the UI never references external hosts.

---

## Research: is this feasible, and what's the best way to build it?

**Yes, it's very feasible.** Serving files over HTTP to devices on the same LAN is a well-understood pattern. The main decisions are how other devices **find** the share, and whether they need to **install anything**.

### Options considered

| Approach | Examples | Other device needs | Verdict |
|---|---|---|---|
| **HTTP server on the host + browser UI** | `python -m http.server`, dufs, Sharerare | Only a browser | ✅ **Chosen.** Zero install on phones and other PCs, simple and robust |
| Native app on every device + own protocol | LocalSend (Flutter, REST over HTTPS + multicast discovery), AirDrop, Quick Share | The app installed | Best UX and encryption, but every device needs an install, and it's much more work (per-platform builds, signing) |
| WebRTC in the browser + signaling server | Snapdrop / PairDrop | Browser, **plus a signaling server**, often on the internet | ❌ Needs a server to introduce peers. A public one breaks the "LAN only" requirement, and a self-hosted one is just our HTTP server with extra steps |
| SMB/AFP network share | Windows/macOS file sharing | OS support and credentials | Clunky setup, poor on phones |

### Discovery

- **Direct IP + QR code** always works. That's why the host shows a QR code.
- **mDNS / Bonjour** (`sharerare.local`, `_http._tcp`) uses multicast on the local link and never leaves the LAN. On macOS, Node's own multicast socket is often blocked (`EHOSTUNREACH`, a Local Network privacy restriction), so Sharerare registers through the OS daemon (`dns-sd -P` → mDNSResponder). On Linux it uses `avahi-publish`. It falls back to `bonjour-service` (pure JS) elsewhere. The `dns-sd` path is verified on macOS. The Avahi and `bonjour-service` paths aren't tested yet.
- **Gotchas:** some routers enable client/AP isolation (guest Wi-Fi), which blocks device-to-device traffic entirely. The host's firewall must allow incoming connections on the port (macOS asks the first time).

### Roadmap / ideas

1. **Desktop wrapper** (Tauri or Electron): a tray icon and a native drag target, so you don't need a terminal. The server in `src/` is reusable as is.
2. **HTTPS on the LAN** with a self-signed certificate and fingerprint shown in the QR code (similar to LocalSend), to protect against sniffing on shared networks.
3. Folder upload (zip on the fly), auto-expiry of files, and "download all as zip".
4. **Native clients** that discover the host via the `_http._tcp` + `app=sharerare` TXT record.
