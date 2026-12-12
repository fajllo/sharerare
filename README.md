# Sharerare

Send files between devices on the same network, straight from the browser. Open the page on two devices, drop a file on one, download it on the other. Nothing to install.

**Files never pass through a server.** The page and a small "introduction" service run on Cloudflare. The files themselves travel directly between the two browsers over an encrypted WebRTC link on your local network.

## Run it locally

```bash
npm install
npm run dev
```

Then open `http://localhost:8787` in two browser windows. To try a phone, open the `http://192.168.x.x:8787` address that the dev server prints (same Wi‑Fi). Open that same address on the computer too if you want to pair by QR, because the QR link points at whatever address the page was opened from.

## Deployed

Live at **https://sharerare.fsdrlabs.tech** (first deployed 27 Nov 2026).

To run your own copy, change `routes` in [wrangler.jsonc](wrangler.jsonc) to a domain on your own Cloudflare account (or remove it to use your `workers.dev` address), then deploy. Point the CLI at it with `--url` or `SHARERARE_URL`.

```bash
npx wrangler deploy
node scripts/live-check.mjs https://sharerare.fsdrlabs.tech
```

The first command publishes the Worker, the Durable Object and the static page in one step. The second opens the live site in two Chrome windows and checks that they link directly and can share a note. The Durable Object uses the SQLite backend, which Cloudflare offers on the free Workers plan.

The custom domain is set in `wrangler.jsonc` (`routes` with `custom_domain: true`); Wrangler creates the DNS record and certificate. A brand-new hostname can take a few minutes, and on some networks up to half an hour, before every DNS resolver answers for it.

The page is public: anyone can open it, and each visitor sees only devices on their own network.

## How it works

```
   Device A (browser)                Cloudflare                 Device B (browser)
  ┌──────────────────┐   WebSocket  ┌────────────┐  WebSocket   ┌──────────────────┐
  │ public/ (static) │◄────────────►│ Worker +   │◄────────────►│ public/ (static) │
  │                  │  ids, SDP,   │ Room (DO)  │  ids, SDP,   │                  │
  │                  │  ICE (~KBs)  └────────────┘  ICE (~KBs)  │                  │
  │                  │                                          │                  │
  │                  │◄══════ WebRTC data channels (DTLS) ═════►│                  │
  └──────────────────┘   device names, file lists, file bytes   └──────────────────┘
                              directly over the local network
```

1. **Finding each other.** Each browser opens a WebSocket to the Worker. Devices that reach Cloudflare from the same public address (the same router) land in the same room. A 6-character pairing code or QR link puts devices in a private room instead, for cases where the address differs.
2. **Linking.** The room relays WebRTC offers, answers and ICE candidates between the two browsers. That is all it ever sees.
3. **Sharing.** Once the direct link is up, device names, the list of shared files and the file bytes travel over it. A file is read from disk in the sender's tab and streamed in 256 KB pieces with backpressure.

### What Cloudflare sees, and what it doesn't

| Sees | Never sees |
|---|---|
| Your public IP and provider name (to pick the room and label your network) | File contents |
| With "Allow links over the internet" on: Cloudflare's STUN server sees your public address | |
| A random id per tab | File names and sizes |
| WebRTC connection setup data (SDP, ICE candidates) | Device names |
| Between devices paired by code: whether each allows internet links, and its network label | Text notes and links you share |

### Why transfers stay on the local network

By default there is **no STUN and no TURN server** (`ICE_SERVERS = []` in [public/js/mesh.js](public/js/mesh.js)). Without them a browser only offers its local-network addresses, so a link can only form between devices that can reach each other directly. If they can't, the app says so and the transfer doesn't happen. A test asserts that devices met through the network have no ICE servers configured and that the selected route is not a relay.

**Opt-in: links over the internet.** "Allow links over the internet" in the pairing panel lets two devices on different networks connect, with three limits:

- Only devices **paired by code**, never strangers who merely share your public address.
- Only when **both** devices have it on. Each side asks a STUN server (`stun.cloudflare.com`) for its own public address, which is then shared with the other side, so each learns the other's public IP.
- Still **direct**: STUN only tells a device its public address; the bytes go device to device, encrypted. There is no TURN relay, so when no direct path exists (common on mobile data, where carriers put many phones behind one address) the link fails as before.

Paired devices tell each other, through the pairing room and before any link, whether they allow internet links and which network they are on. So when two phones on mobile data are paired, the page says at once what is missing ("Allow internet link" here, or "Waiting for … to allow internet links"), instead of trying for a while and then suggesting Wi‑Fi. When both allow it and the link still fails, it says that mobile data often blocks direct links, and suggests the same Wi‑Fi or a hotspot from one phone.

On the same network the local route still wins, because WebRTC prefers it. A device chip says "· internet" when a link leaves the local network, and the route line under the chips draws it: your network, the internet, their network. A linked device is also told the name of this device's provider (the one the pairing service shows in the pairing panel), so its route line can name this network. Addresses on the line are read from the link in the browser and never sent anywhere. The command-line client stays LAN-only unless it is run with `--internet`, and it tells paired devices which of the two it is, like a page does.

**The page checks the addresses it is offered, too.** A browser only offers its own local addresses, but it would dial any address the other side sends. So every address a device offers is checked before it is used: a private or link-local IP address or an mDNS name is fine, anything else is dropped unless that device is paired and "Allow links over the internet" is on. Without that check, someone in the same pairing room (a stranger behind the same public address on a mobile carrier, a VPN or a hotel network, or someone who guessed a code) could have linked from anywhere just by offering a public address. As a second check, when a link comes up the route it actually uses is read from the browser, and a link that left the local network without being allowed to is dropped before the device's name or file list is sent. Two public IPv6 addresses in the same /64 count as local, because that is what most home routers hand out.

## What you get

- Drop anywhere, choose files, or paste (files and text)
- Links and notes shared as text, with Copy on the other side
- Live list of what nearby devices are sharing, with image thumbnails
- Progress with speed, cancel, retry, and several downloads at once
- **Download all**: everything in the list, or one device's files after clicking its chip (or its name on a row). Three run at a time, the rest wait as "Queued"
- **Download as .zip**: the same files in one archive, with a folder per device when several are shown. The archive is built in the browser as the files arrive (stored, not compressed, with ZIP64 for very large ones), so nothing extra is uploaded. On phones this is the easier option, since browsers there handle many separate downloads poorly
- **Preview** before saving (eye button, or `Space` on a row): images (including SVG and, in Safari, HEIC), video and audio the browser can play, PDFs where the browser has a viewer, text and code (first 1 MB), and CSV/TSV as a table (first 500 rows). `←` `→` step through the list. The file is fetched into memory, not saved; "Save" then writes it without fetching it again. Nothing in a file ever runs: HTML and SVG are shown as text or as an image, and only PDFs go into a frame, with a type the app sets itself
- **The route**, drawn under the device chips: this device, the local network (or the edge of each network and the internet between them), the other device. Each hop says what is known about it: a network goes by its provider's name, with the public address the link uses there; the middle hop has the round-trip time, the protocol and the encryption ("UDP · DTLS 1.3"), and the speed each way while bytes move; a device has its own address when the browser gives one (it usually keeps local ones to itself), else how much it has sent. Every ring is a button with the rest behind it: the full address and port, what a name stands for, the cipher. Dashes run along the line while bytes move, in the direction they go. It is on the page for the one linked device, or for the chip you pick when there are several. Nothing on it is made up: it comes from what the link reports about itself, what the pairing service says about this device's network, and what the other device says about its own. It is a sketch of the route, not a list of every router on it
- Pairing by code or QR, and a "Visible on this network" switch. Pairings are remembered on both devices, and hiding doesn't undo them: the pairing panel lists paired devices, and "Unpair all" gives this device a new code and forgets the codes it joined
- **Activity**: who received, previewed or requested which of your files, and what you received from whom. "Shared by you" rows say "Received by …". Kept only on this device (last 200 entries), with Clear. Names are what each device calls itself, so treat them as labels, not proof of identity
- The pairing panel shows which network the pairing service sees the device on (a short label plus the provider name), so you can tell why two devices don't find each other
- Works on phones
- Keyboard: `O` choose files, `I` pair, `/` filter, `↑` `↓` and `↵` on rows, `⌫` to stop sharing

## Command line

The same thing from a terminal, published to npm as **[`sharerare`](https://www.npmjs.com/package/sharerare)** (0.2.2, 29 Nov 2026). The CLI is a peer like any browser tab: it joins the same pairing rooms and runs the same protocol code as the page (`public/js/mesh.js`), so it shows up in the browser as a device and sees what browsers share. Files still travel directly between the devices.

```bash
npx sharerare send report.pdf            # from this folder without npm: node cli/sharerare.js
```

```bash
sharerare send report.pdf photos.zip     # share until Ctrl+C
sharerare send ~/Pictures/Holiday        # a whole folder, structure kept
sharerare send report.pdf --pair         # also show a QR code a phone can scan to pair
sharerare note "https://example.com"     # share a note or link (or pipe text in)
sharerare ls                             # devices nearby and what they share
sharerare get                            # pick from a list: arrows, Space, Enter
sharerare get report.pdf                 # download by name, or part of a name
sharerare get --all --from iPhone --zip  # everything from one device as one .zip
sharerare cat notes.md                   # print a shared text file or note
```

`--code K7M2QX` joins another device's code, `--hidden` stays off the network, `--internet` allows direct internet links with paired devices that allow it too. `--url http://localhost:8787` (or `SHARERARE_URL`) points it at a dev server. `sharerare --help` lists everything, and [cli/README.md](cli/README.md) is the page npm shows.

Differences from the browser:

- Downloads are written straight to disk (as `name.part`, renamed when complete), so file size is not limited by memory. `--zip` gathers files in a temporary folder with their CRC computed on the way, then writes the archive in one pass.
- An existing file is never overwritten: a second `report.pdf` is saved as `report (1).pdf`. Names sent by other devices are reduced to a plain file name first.
- A native program sees all of the machine's addresses, including a public IPv6 one. The CLI only offers and accepts local-network addresses, unless `--internet` is on and the other device is paired; it never accepts a relay.
- A bare `get` in a terminal opens a picker ([cli/picker.js](cli/picker.js)): grouped by device and folder, `Space` ticks a file or a whole folder, `/` filters, `Enter` downloads. Shared folders keep their structure in `get`, `--zip` and in the browser, where each row shows its folder. A file's folder is untrusted input: only plain segments survive (no `..`, no absolute paths), so nothing can be written outside the chosen folder.
- `cat` is the terminal's preview: it prints text and refuses binary files on a terminal (redirect them instead).
- **Between two terminals, files go over a direct TLS socket**, not the WebRTC data channel ([cli/fast.js](cli/fast.js)). 1 GB took about 2.5 s instead of 14 s (~400 vs ~75 MB/s, two processes on one machine). It is as private as the data channel:
  - The downloader makes a fresh random key and id for each file and sends them inside the WebRTC link, which is already encrypted end to end. Only that device learns them, and each key works once.
  - The socket is TLS 1.2 with `ECDHE-PSK-CHACHA20-POLY1305`: both sides prove they hold the key, and ECDHE gives forward secrecy. Standard OpenSSL, no crypto of our own.
  - Each side only talks to the address the WebRTC link already uses, taken from its own ICE stats, never from a message. So the local-network rule and the `--internet` rule carry over unchanged.
  - The downloader listens only while it waits for a sender, drops other addresses before TLS starts, and closes the port when nothing is expected.
  - If the socket can't connect (a firewall, NAT over the internet), the file goes over WebRTC as before. `--port` fixes the listening port for a firewall rule, and `--webrtc-only` turns the fast path off. Browsers never announce it, so they are never offered it.
- It needs Node 22 or newer and one native package, `node-datachannel` (prebuilt for macOS, Linux and Windows, x64 and ARM; no install scripts).

### Publishing the CLI

```bash
npm run pack:cli
```

builds `dist/npm/` (only the CLI, the shared protocol, ZIP and QR code, the README and licences) and packs it into `dist/sharerare-<version>.tgz`. A test checks the package contents. To publish, from an npm account:

```bash
npm login
npm publish ./dist/sharerare-0.2.2.tgz
```

The version lives in [cli/npm.json](cli/npm.json); raise it before each publish. The npm account needs two-factor authentication to publish. A brand-new package shows as `0.0.0-stage` for a minute or two while npm processes it.

## Trade-offs to know about

- **The sender's tab must stay open.** The file lives on the sender's device, not on a server. Close the tab and the file is gone for everyone. The app asks before you close a tab that others are linked to.
- **Both devices must be on the same network.** This is by design.
- **Speed is about 20 MB/s per link** in Chrome (measured locally). That is the browser's WebRTC data-channel ceiling, and slower than a plain HTTP download on a fast LAN. Tuning chunk size, buffering or the number of channels doesn't change it (measured: all ~45 MB/s on loopback). Two terminals skip it with a TLS socket (see Command line).
- **Large downloads.** Above 512 MiB, download each file individually in a browser with a save picker (desktop Chrome or Edge), or use the CLI. The receiver streams to disk and displays “Saved” after closing the writer and checking the file size. Remote previews and browser ZIPs are limited to 512 MiB of input. For smaller downloads and ZIPs, “Requested” means the browser took over. Check its download list for completion.
- **Automatic discovery depends on the public address.** It can miss a device that reaches the internet differently: a phone on mobile data, iCloud Private Relay, a VPN, or one device on IPv4 and the other on IPv6. Pairing by code covers those, and a pairing is remembered. A phone can also send one connection over Wi‑Fi and another over mobile data (seen on an iPhone while the home router could not resolve the site's name). The app notices when its own connections disagree, redials the network one twice, and says so in the pairing panel if it still disagrees.
- **Download all saves files one by one.** The browser may ask once to allow multiple downloads.
- **On mobile data you share a public address with strangers.** Carriers put many phones behind one address, so other people's Sharerare tabs can land in your network room. They can never link (no route between you), and devices that only share the network and have never linked are not shown, and are no longer redialed after a few tries. Devices paired by code are always shown, red if they can't be reached.
- **Leaving is announced, and silence counts as leaving.** A device that hides, unpairs or closes its tab says goodbye over the link, so the others drop it and its files at once. Every link also carries a heartbeat every 10 seconds; a link silent for 75 seconds is treated as gone. Both exist because Safari on iOS can take minutes to notice a closed WebRTC link (found when an iPhone kept showing a Mac that had hidden).
- **Tabs that go silent are dropped.** Phones suspend background tabs without closing their connection. The pairing service drops a connection it hasn't heard from in 150 seconds (clients ping every 25), so a closed or suspended tab doesn't linger as a device.
- **Anyone on the same network who opens the page sees your shared files**, the same as any LAN share. On a shared or public network, turn "Visible on this network" off and pair by code.
- **Guest Wi‑Fi with client isolation** blocks device-to-device traffic, so nothing peer-to-peer works there.

- **A network that gives its devices public IPv4 addresses** (some campuses) looks like the internet to the checks above. Devices there link through a pairing code with "Allow links over the internet" on.
- **Pairing codes are short** (6 characters, about a billion). Connections to code rooms are limited to 120 a minute per network (per IPv4 address or IPv6 /64), which makes guessing one a matter of years rather than hours. A code is still a shared secret: "Unpair all" makes a new one.
- **Only the tab that opened a peer id can reconnect under it.** Each page sends a random key with its peer id, and the signaling server refuses another socket for that id with a different key. Clients from before this (CLI 0.1.x) send no key and can still replace each other.

## Tests

```bash
npm test
```

83 tests. The signaling, presence, end-to-end, CLI and package ones run against the real Worker under `wrangler dev`:

- **Room logic** (7): grouping by IPv4 address and IPv6 /64, local addresses sharing one network under `wrangler dev`, pairing-code validation, the network label never containing the address.
- **Signaling** (8): introductions, each client told its network label (and unable to forge it), relay only to the addressed peer with a server-stamped sender, room isolation, reconnect without a false "left", keep-alive, refusal of bad ids, bad codes and cross-origin sockets, strict CSP, no external hosts in any asset.
- **End to end in real Chrome** (13): two devices link directly; Download all for everything and for one picked device, with the queue; Download as .zip from two devices (folders, duplicate names, CRCs checked by Python's `zipfile`); hiding while paired and "Unpair all"; hiding drops the device on the other side even when its link can't close; a silent link is dropped; the pairing panel closes on a phone (close button, tap above the sheet); the internet opt-in (STUN only for paired devices that allow it, local route still used on the same network); the activity log on both sides, across a reload; preview of an image, an HTML file (shown as text, its scripts never run), a CSV table and a WAV file, with arrow keys, Save without a second transfer, and Space/Esc; the network label in the pairing panel and the explanation when a linked device is seen on another network; the redial when a device's own sockets disagree; a 48 MB file and a file with a Polish name arrive byte-exact; notes, remove, undo and rename propagate; a device leaving takes its files with it; a hidden device is reachable only by code; pairing-form errors; an unreachable device that only shares the network stays hidden, a paired one is shown as unreachable, and neither disturbs healthy links.

- **Paired devices on different networks** (1): a page tells a device that opened its code whether it allows internet links and which network it is on, before any link, and tells a stranger behind the same address nothing; the line under the chips goes from "is on another network" with the "Allow internet link" button, to "Waiting for … to allow internet links", to "Can't reach … over the internet", and stays there through retries; what a device says about itself is read only from a paired device and only as a yes/no and a network label. The pairing-form test also puts the QR full screen and back, with `Esc` and with a tap.

- **Sections and tells** (1, plus assertions in the tests above): a section that is on the page from the start comes in once and is never replayed, and one that shows up later fades in for 220ms; an empty page has no Activity section; (i) opens the rest of a line, `Esc` closes the tip before the pairing panel, and (i) in a switch row leaves the switch alone.

- **The route line** (1 in Chrome, 5 on its words): with one linked device the route to it is drawn by itself (You, Local network, the device) with a round-trip time, the network's label, the protocol and the encryption; a ring opens the rest of its hop; dashes run out of the sender and into the receiver during a 24 MB transfer, the middle hop gives the speed meanwhile, and afterwards each end says how much it sent; on a slow link the dashes keep running while a queued burst is still leaving; with two linked devices there is no line until a chip is picked; a link that crosses the internet gets the edge of each network, named by its provider, with the public address the link reports, and the internet between them; when a device leaves, the line goes back to the one that is left. The words themselves: an address only where the link gave one, a public one on the network's hop and never on the device's, an IPv6 address cut short on the line and whole behind the ring, plain words for a network nobody named, nothing invented when nothing is known.

- **Device kinds** (3): this device as phone, tablet or computer from the user agent (an iPad in desktop mode included); another device from the kind it says, only if that is a known kind, else from its name; a glyph and a label for every kind. One more end-to-end test checks the chips in Chrome: the kind and glyph on each, a made-up kind ignored, and two devices leaving at once each powering down in place with their names intact.

- **Where a link may go, and what a name may contain** (7): local addresses are private IPs and mDNS names only; an offered public address is refused unless internet links are allowed with that device; the route a link took (a public end is "internet", two IPv6 addresses in one /64 are not); the round trip of a link in milliseconds, or nothing when the browser doesn't say; what a link reports about itself (addresses, protocol, encryption), with a hidden local address, an out-of-range port or an unknown value left out; names lose control and text-reordering characters, notes keep only tabs and line breaks. Why a paired device has no link, as the one thing to do about it (allow internet links here, wait for the other side, or change network). In Chrome: a device that offers only a public address is never dialled, and a link whose route left the network is dropped before a name or a file list is sent, then links normally on a local route.
- **Hardening** (5): pairing-code connections are budgeted per network (not the network room, not the dev server, and a broken limiter never blocks pairing); the reconnect key format; a peer id can't be taken over without its key, while the tab itself still reconnects without a false "left"; a port that swallows the fast path's connection costs one wait, not one per file, and an empty file never tries; a device with escape sequences in its name, file names and a note can't drive the terminal (`ls`, `cat`, `get`); Ctrl+C in the middle of a download exits 130 with no `.part` left, and the sender still names who stopped.
- **Presence** (1): a socket that stops pinging is dropped and announced as gone; one that pings stays.
- **ZIP writer** (3): CRC-32, archives with UTF-8 names read back byte-exact by Python's `zipfile`, with and without ZIP64 records, safe and unique names.
- **Picker** (4): rows grouped by device and nested folders, ticking files and folders, filter, Enter/quit, a list that changes underneath, fits the terminal.
- **Command line** (9): folders shared with their structure, downloaded into the same folders and zipped with them, shown with their folder in Chrome; the default device name (computer name + "Terminal", never an IP address); local-address filtering and the `--internet` rules (never a relay), safe file names, usage errors, CLI to CLI (send, ls, get, `--all`, byte-exact, no overwriting), pairing from the terminal with `--pair`, notes, `cat`, `get --zip` checked by Python's `zipfile`, and CLI to a real Chrome in both directions, including a browser pairing by opening the terminal's QR link.
- **Fast path** (6): TLS socket only to an address WebRTC was allowed to use (local, or public with `--internet`; never loopback or link-local), offers that aren't exactly a port, a 256-bit key and an id are ignored, a wrong key, a wrong id or a plain TLS client is refused, a key works once, the right key from another address is refused, the port closes when nothing is expected, and browsers, previews and public addresses get no offer. CLI to CLI also checks that the file went over TLS, that `--webrtc-only` stays on WebRTC, and that a browser never gets the TLS path.
- **npm package** (1): exactly the files it needs, one dependency, no e-mail in the metadata, runs from the packed layout.

The end-to-end tests need Google Chrome installed (set `CHROME_PATH` if it isn't in the default location). They are skipped if Chrome is missing.

### Verified on real devices

Checked by hand on 27 Nov 2026 with a phone and a computer on the same Wi‑Fi, against the local dev server:

- **The two devices linked**, first by QR pairing and then by themselves after a refresh. The browsers used their default settings, so this exercised the `.local` (mDNS) address-hiding path that the automated tests bypass with `--disable-features=WebRtcHideLocalIpsWithMdns`.
- **A file shared on one device downloaded on the other.**

### Verified on the deployed site

- **A phone and a computer found each other automatically** on https://sharerare.fsdrlabs.tech (27 Nov 2026), after the home router had caught up with the new hostname.

Checked on 27 Nov 2026 with `scripts/live-check.mjs`, from one machine: on both addresses, signaling over `wss`, two Chrome windows grouped by their real public address and linked directly (host to host, no ICE servers), a note shared across, security headers and all assets served.

### Found on real devices

- **An iPhone did not auto-discover on the deployed site** (27 Nov 2026). Live logs showed its network-room connection arriving over mobile data while its pairing-code connections arrived over the home Wi‑Fi. The home router could not resolve the brand-new hostname at that moment, so iOS sent that connection over cellular. The router recovered within the hour. The network label and the redial described under trade-offs came out of this.

### Not verified yet

- **The CLI against a phone or a second computer**, and `--internet` across two real networks. It was tested CLI to CLI and CLI to Chrome on one machine, including through the deployed site.

- **The redial on a real phone.** It is covered by a test that fakes the disagreement; the real situation has not recurred to confirm it.
- **Previews on a phone**, especially PDFs (Android Chrome has no built-in PDF viewer, so it shows a "Save it to open it" note) and large videos (the whole file is fetched first).
- **Download as .zip on a phone**, and how iOS and Android handle saving a large archive built in the page.

- **Two physical devices against the deployed site.** They were verified against the dev server, and the deployed site was verified from one machine, but not the two together.
- Safari and Firefox, beyond whichever browsers the devices above used.
- Large files (hundreds of MB and up) between physical devices, especially onto a phone.

## Project layout

```
worker/index.js      Worker entry + Room Durable Object (signaling)
worker/room-key.js   Pure helpers: which room a connection belongs to
public/              The whole client: index.html, styles.css, js/, fonts/, vendor/
  js/mesh.js         Signaling client, WebRTC links, transfer protocol
  js/app.js          UI
  js/motion.js       Animation helpers (FLIP lists, enter/leave, springs)
  js/device.js       What kind of device a chip is, and its glyph
  js/zip.js          ZIP writer for "Download as .zip"
  js/preview.js      What can be previewed, and the safe way to show it
  _headers           CSP and security headers
test/                Room logic, signaling and Chrome end-to-end tests
cli/sharerare.js     Command-line client (send, ls, get)
cli/fast.js          Fast path between two terminals: files over TLS-PSK
cli/lan.js           Its helpers: address filter, safe file names
cli/npm.json         npm package metadata (name, version)
cli/README.md        The README npm shows
scripts/vendor.js    Copies the QR library and Inter font into public/
scripts/shots.mjs    Dev tool: screenshots of the main UI states
scripts/icons.mjs    Renders apple-touch-icon.png from the logo
scripts/pack-cli.mjs Builds and packs the npm package into dist/
scripts/live-check.mjs  Dev tool: link-and-share check against a deployed site
docs/logo/           The two generated logo candidates (the first one is in use)
DESIGN.md            Design decisions: colour, type, motion, signature details
legacy/local-server/ The first version (Node server on the host). See below.
```

There is no build step. The client is plain ES modules. Two third-party assets are vendored into `public/` so the page loads nothing from another origin: the `uqr` QR generator and the Inter font.

## The earlier version

[legacy/local-server/](legacy/local-server/) holds the first Sharerare: a Node server that runs on one computer and keeps the files there. It needs Node on the host, but files stay available after the sender closes the browser, it works with no internet at all, and plain HTTP downloads are faster. It has its own README and tests (`npm install && npm test` inside that folder). Delete the folder if you don't need it.

## Ideas for later

1. Keep shared files across a page reload (store them in IndexedDB).
2. Send a whole folder.
3. Light theme.
4. An optional TURN relay for paired devices when no direct path exists (paid per GB; bytes stay encrypted end to end, but they would pass through a server).

## Licence

MIT, see [LICENSE](LICENSE). Bundled third-party files keep their own licences, in [third-party/](third-party/): the [Inter](https://github.com/rsms/inter) font (SIL Open Font License 1.1) and the [uqr](https://github.com/unjs/uqr) QR code generator (MIT).
