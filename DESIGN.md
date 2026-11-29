# DESIGN.md — Sharerare

> Someone with a file on one device and a need for it on another, right now, should feel quick and sure, so Sharerare behaves like a small piece of network gear: quiet graphite, and link lights that tell the truth.

## Assumed — please correct

These calls were made without a full interview, from "more refined, Linear-style, with refined animations; the old UI was over-designed".

- Dark only. No light theme yet.
- English UI copy.
- The principle taken from Linear is speed as a feeling: dense but calm, keyboard-first, restraint with colour, short snap springs. Its look (indigo accent, logo, layout) is not copied.
- Colour means link state and nothing else. There is no brand hue.
- No command palette. Single-key shortcuts cover the few actions there are.
- Asked for later (28 Nov 2026): "fancy" animation when devices appear and disappear, different per kind of device. Read as: the device strip is where the product is alive, so it may do more than a row does, but it stays gear, not a cartoon. Each motion is something that device really does (a lid opens, a phone is picked up, a prompt blinks), it plays once, and it is over in about half a second.

- Asked for later (28 Nov 2026, after a phone screenshot): "UI is cluttered with text, maybe icons that explain what is going on, more text on hover". Read as: status and empty states were paragraphs, and four of them on one phone screen is a wall. Each is now one line (a "tell"), with the rest behind ⓘ. Then asked for the pairing panel too: its lead, switch notes and footer went the same way. The one fact that stays in plain sight is what a switch gives away ("Paired devices see your public IP").
- Reported (29 Nov 2026): two phones on mobile data, paired by QR; one showed the other amber, then nothing happened. Internet links were off (the default), so the link could never form, and the page only said "same Wi‑Fi". Now paired devices tell each other through the pairing room whether they allow internet links, and the page says what is missing.
- Asked for later (29 Nov 2026): "can the path files have to take from one device to the other be visualised somehow?" Read as: the page says "direct" in words, and nothing shows it. So the device strip gets a route line: this device, what is between, the other device, drawn from what the link itself reports. It is a sketch of the route, not a traceroute: a browser can't list every router, so the hops are the ones that are certainly there (the local network, or the edge of each network and the internet between them). Chosen without asking: it is on the page by itself when one device is linked (the common case), and for the picked chip when there are more. If that is one line too many, the other option is "only for a picked chip".
- Asked for the same day (29 Nov 2026), with a screenshot of the line over the internet ("You, Your network, Internet, Their network, iPhone"): "can the network diagram have data? I don't like it this generic". Read as: the hops were the same words for everyone. Each hop now says what is known about it, from the link, the pairing service and the other device: a provider's name for a network, an address, the protocol and encryption, the speed, how much was sent. Chosen without asking: addresses are on the line itself, not only behind the ring, because an address is the data a network diagram is expected to carry. It is this device's own screen, and the other device's public address is already something a paired device sees (the switch says so). If that is too much for a screen that gets shared, the other option is addresses behind the ring only.
- Asked for later (28 Nov 2026, same day): "not a fan of the three-row layout" (Nearby, Shared by you and Activity stacked, each with a header, a count of 0 and an empty line). Chosen from three options (sections only when filled, tabs, one merged list): a section is on the page only when something is in it. Tabs cost a tap per look and hide sending from receiving; one merged list meant rethinking "Download all", the filter and the keys.

## 1. People & moment

- Primary user: one person with two or three of their own devices, or two people at the same desk.
- Context: opened for 30 seconds to move one thing, several times a week. Desktop and phone equally.
- The one job: a file dropped here is on the other device in two actions (drop, then Download).
- The riskiest moment: the other device doesn't appear. Protected by an empty state whose one line is the thing to do, a pairing code and QR one key away (`I`), and a one-line hint under the chips when a device is found but can't be reached, with the fix behind ⓘ.

## 2. Personality

- Feels: quick, sure, unbothered.
- Is like: the front panel of a good network switch. Nothing decorative, and the lights mean something.
- Never: playful, promotional, or chatty. No hero headline, no illustrations.
- Voice: short declarative sentences that say what is true and what to do next.
  - Button: "Download", "Pair a device", "Copy link"
  - Error: "Can't reach Office iMac · Retrying", and behind ⓘ: "Check that both devices are on the same Wi‑Fi. Guest networks often block direct links."
  - Empty: "Open Sharerare on another device on this Wi‑Fi", and behind ⓘ: "It appears here by itself. Not showing up? Use “Pair a device” at the top."
- A line on the page is at most about seven words. If it needs a second sentence, that sentence goes behind ⓘ.

## 3. Visual system

### Colour

| Token | Value | Use |
|---|---|---|
| `--bg` | `#08090a` | page |
| `--raise` / `--raise-2` | `#0e0f11` / `#15161a` | composer, chips / popover, toasts |
| `--ink` | `#f3f4f5` | names, primary text |
| `--ink-2` / `--ink-3` / `--ink-4` | `#c5c8ce` / `#8c9199` / `#686c75` | body / secondary / tertiary and glyphs |
| `--line` / `--line-2` | white 7% / 12% | hairlines / raised borders |
| `--led` | `#46e08f` | a live direct link, bytes moving, "Saved", switch on |
| `--amber` | `#f0b648` | linking in progress |
| `--red` | `#f0646a` | can't reach, failed |

Rules:
- Green, amber and red appear only as link state. They are never decoration. One exception, asked for after a phone test: "Download all / .zip" is tinted green (outline, text, 8% fill), because a grey outline button got lost on a small screen. Green there still means "bytes will move over the link". Nothing else gets the tint.
- Link lights live on device chips and the wordmark only. File rows carry no dots. The route line under the chips is part of the same strip: its wire is a grey hairline, and it turns green only where and while bytes move.
- A device chip also carries a 14px line glyph for the kind of device: phone, tablet, computer, terminal, or a plain square when it doesn't say. It is drawn in the chip's text colour (never a state colour), so it dims with the chip when the device can't be reached. The kind comes from the device itself (`device` in its hello, checked against the known kinds), or from its name for pages that don't send one.
- Tells (status and empty lines) start with a 16px line glyph that says what kind of thing is going on, drawn in `--ink-4`, never in a state colour: Wi‑Fi (nothing found yet), the logo's two dots with three points between them (linking) or a slash between them (no link), a tray (linked, nothing shared), a globe (on another network), a magnifier (no matches). One glyph per line, and only on lines that stand alone. File rows still carry none.
- One bright (white) button on screen at a time: the action of the row under the pointer or focus. Everything else is a quiet outline. The green "Download all / .zip" pair in the Nearby header is tinted, never filled.

### Type

- Inter Variable, self-hosted (latin + latin-ext for Polish). Base 13px/1.5, tracking −0.006em. Weights 400 body, 510 names and buttons, 590 wordmark and popover title.
- Numbers, sizes, speeds, counts and the pairing code use the system monospace with tabular figures, so they don't jitter as they change.

### Space, shape, depth

- One 736px column. 4px spacing scale. Rows are 46px with hairline separators, not cards.
- A section is on the page when something is in it. An empty page is the device strip, the composer and one tell under it. "Shared by you" arrives with the first thing you add, "Activity" with the first transfer, and Nearby gets its header (count, "Download all", filter) with its first row. No header ever sits over nothing, and no count reads 0, with one exception: while Nearby is narrowed (a picked chip or a filter) its header stays, so the way back is in reach.
- Radius: 6–7px controls, 10px composer, 12px popover, full-round device chips.
- Depth only where something floats: the popover, toasts and tips get a shadow. Nothing else does.
- One soft top glow on the page. No textures, no gradients on surfaces.

## 4. Motion

- Character: **snap**. Tool-like, crisp, about 3% overshoot.
- Spring: `--spring`, a `linear()` curve for stiffness 520, damping 34, settling in 360ms. Falls back to `cubic-bezier(.22, 1, .36, 1)`.
- Durations: micro 120ms (press, hover), standard 220ms, large 380ms (things that travel).
- Enter: 6px rise from a 4px blur, 340ms, batches staggered 28ms. Exit: 150ms fade, always faster than enter.
- Device chips are the exception to the plain enter and exit, because a device arriving is the event the whole page waits for:
  - Arrive: the chip snaps out from 84% with the spring (420ms) while it clears from a 5px blur. Then the glyph arrives in its own way, once: a phone is lifted in from below at a tilt, a tablet turns upright, a computer opens its lid, a terminal gets its prompt and a cursor that blinks three times while its name is typed in. Unknown kinds just pop.
  - Link up: one green ring leaves the chip as the beam crosses the divider. Green, because it is the link coming up.
  - Leave: the light goes out at once, the glyph leaves the way it came (the lid closes, the phone drops, the tablet turns away, the prompt goes dark), then the chip drops 3px into a blur. 300ms in all, still faster than it arrived.
  - Several chips leaving together each leave from where they stood. Everything that leaves is measured before any of it is lifted out of the flow (rows too).
  - Going unreachable has no motion: the light turns red and the glyph dims. Reduced motion: chips fade, glyphs and the ring don't move.
- The route line is traced once when it is drawn: the wire runs from this device to the other at a steady pace (320ms) and each hop lands with the spring as the wire reaches it. Everything under the line (the divider, the composer, the sections) slides to make room with the spring, 360ms, and slides back when it goes. While bytes move, dashes with a brighter head run along the wire the way the bytes go: out on a lane just above it, in on a lane just below, so both at once stay readable. They stop 600ms after the last byte. On the sending side a byte counts when it has left the device, not when it was queued: a slow link is fed in bursts, and the dashes must not stop between them. Reduced motion: no trace, and the dashes stand still.
- Lists use FLIP: when a row arrives or leaves, its neighbours slide to their new place. A second change mid-flight retargets.
- Only `transform`, `opacity` and (briefly) `filter` are animated.
- Reduced motion: every movement becomes a short fade. Link lights stop blinking and hold a steady dimmed amber.
- Never animate: text being read, the layout of a row during a transfer (the meta column has a fixed width for this).

## 5. Interaction rules

- Press: scale 0.97 over 120ms, on pointer down.
- Hover: row background white 4%. Focus-visible: 1.5px white ring on controls, a 2px left bar on rows.
- Destructive: removing your own item is instant with a 6-second "Undo" toast. No confirm dialogs.
- Progress: a hairline along the bottom of the row plus percent and speed in the meta column. No spinners.
- Errors: inline next to the cause. A shake only on the pairing-code field.
- The tell under the composer says, in this order of need: nothing found ("Open Sharerare on another device on this Wi‑Fi"), linking ("Linking to …"), linked with nothing to fetch ("Nothing from … yet"). When a device is found but can't be reached, the line under the chips says so and this one stays silent. When Nearby has rows there is no tell.
- What "Shared by you" and "Activity" mean (how long a share lasts, where the log is kept) sits behind ⓘ next to their count, there when the section is.
- A section leaves after its last row has finished leaving, and comes in with a 220ms fade while its first row rises. Only the first paint pours.
- Tells: a status or empty state is one line: glyph, a few words, ⓘ. The rest is a tip under the line (above it when there is no room). With a mouse it opens on hover or keyboard focus of the line after 140ms and leaves with the pointer; a click or a tap toggles it, and it then stays until a tap anywhere, `Esc` or a resize. One tip at a time. The tip is 300px at most, never wider than the window less 12px a side, and enters in 140ms from 4px away, leaves in 110ms. The rest is always in the page for screen readers, so the tip itself is hidden from them.
- Paired devices with no link get the line that says what to do, in this order: "<device> is on another network" with an "Allow internet link" button (the only button a tell gets, a quiet one, because the fix is one tap here); "Waiting for <device> to allow internet links" (the fix is on the other device: the tip says where); "Can't reach <device> over the internet · Retrying" (both allow it, and the networks block it: the tip suggests the same Wi‑Fi or a hotspot). It stays said through retries. The same-Wi‑Fi advice is only for devices met on the network.
- The route line sits under the chips: a 27px ring per hop on a hairline, and under each ring two lines: what the hop is (11.5px), then what is known about it (10.5px mono, `--ink-4`). The ends are the two devices with their chip glyphs ("You", and the other device's name). Between them, on the local network: one hop, "Local network". Over the internet: this network, "Internet", the other network, each network under its provider's name ("Your network" and "Their network" when nobody named it). The data line: a device's own address when the browser gives one, else "sent 48 MB" once it has sent something; a network's public address on this link, else its label; on the middle hop the network label, protocol and encryption ("K7QD · UDP · DTLS 1.3"), which gives way to the speed ("↑ 3.2 MB/s", updated twice a second) while bytes move. A hop nobody said anything about has one line. The middle hop's name carries the round-trip time in mono and a small ⓘ as the sign that there is more. Every hop is a tell and its ring is the button: the tip sits clear of the whole line, centred on the hop, and has the full address and port, what a name stands for and who reported it, the cipher, the counts. On phones a link over the internet puts the two networks on a second row under the other three, and only they keep their data line. Labels are cut short with an ellipsis before they meet the next one. It is shown for the one linked device, or for the picked chip when several are linked; never for a device without a link, because the line under the chips already says why.
- A tell never repeats another one on screen. Found a device but no link: the line under the chips says "Can't reach …", and nothing below the composer says it again.
- The filter field always has a hairline frame and a raised fill, so it reads as a field next to the tinted button (it vanished on phones when it only had a frame on focus).
- Device chips are filters: clicking one narrows Nearby to that device (clicking its name on a row does the same), and "Download all" then reads "Download all from <device>". It always acts on what the list shows. While a batch waits, the same button reads "Cancel N queued".
- "Download all" and ".zip" are one segmented control. While a .zip is being built it reads "Zipping 3 of 9 | Cancel". On phones the label never names the device (the picked chip already does).
- Preview is a full-window viewer on the page background: a 52px bar (name, size and device, `n / N`, ‹ ›, Save, ×) and the content centred below it. While a file arrives, the bar's bottom hairline is the wire. Images fit the window; a click toggles actual size. `Space` opens and closes it from a row, like Quick Look. Save is the one bright button in the viewer.
- Rows that can be previewed have a labelled "Preview" button next to Download (on phones, a 34px framed eye button), and the thumbnail and name open the preview too. A bare eye icon was too small to notice.
- The pairing panel has a close button. On phones it is a bottom sheet that never covers the top 96px (dimmed, tap to close) and scrolls inside.
- The pairing panel says who is paired, right under "Visible on this network", with "Unpair all", because hiding does not undo a pairing and that surprised people.
- The pairing panel is labels and controls: one lead line, the code, the join field, two switches, the network. What each one means is behind its ⓘ. Two things are never behind ⓘ: what a switch gives away ("Paired devices see your public IP", under the internet switch) and a problem ("This device is using two connections at once…", under the network line, only when it is true).
- The pairing QR is drawn by the app (`public/js/qr.js`), not the library: round dots, rounded corner squares, solid alignment marks, and the logo (●—●) in the middle on a cleared patch about 7% of the code, at error correction H. Black on white only: colour on a QR costs contrast for nothing. The corner squares and alignment marks are never dotted, because readers look for unbroken rings there (a dotted alignment mark failed to decode at large sizes). Full screen it has about four modules of white around it.
- The QR in the pairing panel is a button: a tap puts it full screen, on the page background, as large as the window allows (520px at most), with the code under it in mono. It grows out of the panel's QR with the spring (420ms) and shrinks back into it faster (240ms). A tap anywhere or `Esc` puts it away and leaves the panel open. While it is up the screen is kept awake (Wake Lock, where the browser has it), because the other phone may take a while to focus.
- In a switch row the words flip the switch and only ⓘ opens the tip. A tap on a tip closes the tip and nothing else: it never reaches what is under it, and it never closes the panel.
- Activity is the last group: 36px rows, time (mono), a direction arrow (green when it left this device), one sentence, size. Twelve shown, "Show all" for the rest.
- ⓘ is a 20px button with a 38px touch target. The text of the line opens the tip too.
- Keyboard: `O` choose files, `⌘V` paste, `I` pair, `/` filter, `↑` `↓` move between rows, `↵` run the row's action, `Space` preview, `←` `→` step through previews, `⌫` stop sharing, `Esc` close.
- Closing the tab while others are linked and you're sharing asks for confirmation, because it takes your files offline.

## 6. Key flows

### Share and fetch
1. Open on two devices on the same network. Each shows the other as a chip: amber blinking while linking, steady green when the direct link is up. A beam sweeps the divider once.
2. Drop files anywhere. A viewfinder frame closes on the window and names who will see them. "Shared by you" appears and the rows pour into it.
3. On the other device the rows appear under "Nearby". Download fills a hairline along the row; both devices' link lights flicker with the real throughput, and dashes run along the route line from the sender to the receiver.
4. Done: the row flashes once, a check draws itself, the file is saved. "Save again" stays for two minutes.

Failure path: if the sender leaves, its rows leave too and the download reports "The other device disconnected". Retry is the row's action.

### Pair by code
`I` opens the popover from the button's corner. The six-character code settles in letter by letter. Scan the QR or type the code on the other device. Bad codes explain themselves ("That's this device's own code. Enter it on the other device.").

## 7. Signature details

1. **Link lights that tell the truth.** The dot on a device chip is driven by the actual connection state, and it flickers only when bytes are actually moving on that link, sampled ten times a second.
2. **The wire.** Progress is a hairline on the row's own bottom border, with a brighter head. It reads as signal on a line, not as a progress bar.
3. **The viewfinder.** Dragging a file over the window brings four corner brackets in from the centre with the snap spring.
4. **The code settles.** The pairing code resolves character by character when the popover opens.
6. **Devices arrive as what they are.** The glyph on a chip plays one small true thing when the device shows up, and the reverse when it goes: a lid, a pick-up, a turn, a prompt.
7. **The route line.** The way to the other device, hop by hop, with what is really known about each hop: who the provider is, the address, the round trip, the encryption, the speed. It only moves when bytes do, and in the direction they go.
5. The logo is the link: two dots and the line between them (`public/icon.svg`). In the top bar it is live: the right dot is the summary light (green if anything is linked, amber while linking or offline, dim when alone), and the left dot and line brighten when linked.

## 8. Don'ts

- No colour that isn't link state.
- No second bright button in view.
- No dots, badges or icons on rows that repeat what the device strip already says.
- No hop on the route line that the link didn't report, and no made-up routers. A name or a number is on it only if the link, the pairing service or the other device said it; otherwise the hop keeps plain words. A public address goes on the network's hop, never under a device.
- No bounce on errors or on the unreachable state.
- No header over an empty list, and no "0".
- No paragraph where a line will do. Nothing important only behind ⓘ: the line itself says what is happening or what to do.
- No marketing copy. The only promise on the page is the footer: "Direct, device to device. Nothing is uploaded."
