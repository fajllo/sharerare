// What kind of device a chip stands for: a phone, a tablet, a computer or a
// terminal. Each kind has its own glyph, and arrives and leaves in its own way
// (styles.css, "device glyphs"). Pure, so it can be unit tested.

export const KINDS = ['phone', 'tablet', 'computer', 'cli'];

// This device, from what the browser says about itself. An iPad in desktop
// mode calls itself a Mac, but a Mac has no touch screen.
export function ownKind(ua = '', touchPoints = 0) {
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return 'tablet';
  if (/iPhone|iPod/.test(ua)) return 'phone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'phone' : 'tablet';
  return 'computer';
}

// Another device, from its hello. `device` is untrusted: only known kinds
// count. A device that doesn't say (an older page) is guessed from its name,
// which by default reads "iPhone · Safari" or "Office iMac · Terminal".
export function kindOf(hello) {
  if (!hello) return 'device';
  if (KINDS.includes(hello.device)) return hello.device;
  const name = String(hello.name || '');
  if (/· Terminal$|\bterminal\b|\bcli\b/i.test(name)) return 'cli';
  if (/iPad|\btablet\b/i.test(name)) return 'tablet';
  if (/iPhone|Android|\bphone\b|Pixel|Galaxy/i.test(name)) return 'phone';
  if (/Mac|Windows|Linux|\bPC\b|laptop|desktop|book/i.test(name)) return 'computer';
  return 'device';
}

// 16×16 line drawings, as [tag, attributes] parts. The class on a part is what
// the arrive and depart animations move: a lid, a prompt, a cursor.
export const GLYPHS = {
  phone: [
    ['rect', { class: 'g-body', x: 4.5, y: 1.75, width: 7, height: 12.5, rx: 1.75 }],
    ['path', { class: 'g-mark', d: 'M7.25 11.75h1.5' }],
  ],
  tablet: [
    ['rect', { class: 'g-body', x: 2.75, y: 2, width: 10.5, height: 12, rx: 1.75 }],
    ['path', { class: 'g-mark', d: 'M7.25 11.5h1.5' }],
  ],
  computer: [
    ['rect', { class: 'g-lid', x: 3.25, y: 3, width: 9.5, height: 6.75, rx: 1.25 }],
    ['path', { class: 'g-base', d: 'M1.75 12.5h12.5' }],
  ],
  cli: [
    ['rect', { class: 'g-body', x: 1.75, y: 2.75, width: 12.5, height: 10.5, rx: 1.75 }],
    ['path', { class: 'g-prompt', d: 'M4.75 6.25 6.75 8l-2 1.75' }],
    ['path', { class: 'g-cursor', d: 'M8.5 9.9h2.75' }],
  ],
  device: [
    ['rect', { class: 'g-body', x: 3, y: 3, width: 10, height: 10, rx: 3 }],
    ['circle', { class: 'g-mark', cx: 8, cy: 8, r: 1 }],
  ],
};

export const KIND_LABEL = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer', cli: 'Terminal', device: 'Device' };
