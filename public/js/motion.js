// Motion helpers. Character: "snap" (see DESIGN.md). Everything here animates
// transform/opacity only, is interruptible, and collapses to quick fades under
// prefers-reduced-motion.

const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
export const reduced = () => reducedQuery.matches;

export const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
export const EASE_IN = 'cubic-bezier(.55, 0, 1, .45)';

// The CSS spring token, if this browser understands linear() easing.
export const SPRING = (() => {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--spring').trim();
  try {
    document.documentElement.animate([], { duration: 1, easing: value }).cancel();
    return value || EASE_OUT;
  } catch {
    return EASE_OUT;
  }
})();

// Element appears: rises 6px out of a slight blur. `index` staggers a batch.
export function enter(el, index = 0) {
  el._entering = true;
  const frames = reduced()
    ? [{ opacity: 0 }, { opacity: 1 }]
    : [{ opacity: 0, transform: 'translateY(6px) scale(.985)', filter: 'blur(4px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }];
  const anim = el.animate(frames, { duration: reduced() ? 120 : 340, delay: Math.min(index, 8) * 28, easing: EASE_OUT, fill: 'backwards' });
  anim.finished.catch(() => {}).finally(() => { el._entering = false; });
}

// Takes a leaving element out of the flow where it stands, so its neighbours
// can close the gap (FLIP) while it plays its exit.
// Where an element sits in its list. The width keeps its fraction of a pixel:
// rounded down, a chip's name would no longer fit and gain an ellipsis.
const boxOf = (el) => ({ top: el.offsetTop, left: el.offsetLeft, width: parseFloat(getComputedStyle(el).width) || el.offsetWidth, height: el.offsetHeight });
function liftOut(el, { top, left, width, height } = boxOf(el)) {
  el._leaving = true;
  el.inert = true;
  Object.assign(el.style, { position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px`, margin: '0', pointerEvents: 'none', zIndex: '0' });
}

// Element leaves: fades faster than it arrived.
export function leave(el, box) {
  if (el._leaving) return;
  liftOut(el, box);
  const frames = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }];
  el.animate(frames, { duration: 150, easing: EASE_IN, fill: 'forwards' }).finished.catch(() => {}).finally(() => el.remove());
}

// A device chip powers up: it snaps out to full size while it clears. The
// glyph inside then arrives in its own way (CSS, by kind of device).
export function enterDevice(el, index = 0) {
  el._entering = true;
  const delay = Math.min(index, 8) * 45;
  if (reduced()) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, delay, fill: 'backwards' })
      .finished.catch(() => {}).finally(() => { el._entering = false; });
    return;
  }
  el.animate([{ opacity: 0, filter: 'blur(5px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 260, delay, easing: EASE_OUT, fill: 'backwards' });
  el.animate([{ transform: 'translateY(5px) scale(.84)' }, { transform: 'none' }], { duration: 420, delay, easing: SPRING, fill: 'backwards' })
    .finished.catch(() => {}).finally(() => { el._entering = false; });
}

// A device chip powers down: the light goes out and the glyph leaves first
// (CSS, `.depart`), then the chip itself drops away. Still faster than it came.
export function leaveDevice(el, box) {
  if (el._leaving) return;
  liftOut(el, box);
  el.firstElementChild?.classList.remove('arrive', 'linked-now'); // a chip that leaves mid-arrival
  el.classList.add('depart');
  const frames = reduced()
    ? [{ opacity: 1 }, { opacity: 0 }]
    : [
      { opacity: 1, transform: 'none', filter: 'blur(0)' },
      { opacity: 1, transform: 'none', filter: 'blur(0)', offset: 0.4 },
      { opacity: 0, transform: 'translateY(3px) scale(.9)', filter: 'blur(4px)' },
    ];
  el.animate(frames, { duration: reduced() ? 120 : 300, easing: reduced() ? 'linear' : EASE_IN, fill: 'forwards' })
    .finished.catch(() => {}).finally(() => el.remove());
}

// Plays a one-shot CSS animation tied to a class, restarting it if it is
// already running, and takes the class off again afterwards.
export function once(el, cls, ms) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  (el._once ??= {});
  clearTimeout(el._once[cls]);
  el._once[cls] = setTimeout(() => { el.classList.remove(cls); delete el._once[cls]; }, ms);
}

// Text typed in, a character at a time (a terminal's name). Every character
// is laid out from the start and only switched on, so nothing shifts.
export function typeIn(el, text) {
  if (reduced()) { el.textContent = text; return; }
  const chars = [...text];
  const step = Math.min(34, 460 / Math.max(1, chars.length));
  el.replaceChildren(...chars.map((char, i) => {
    const span = document.createElement('span');
    span.textContent = char;
    span.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 40, delay: 140 + i * step, easing: 'steps(1, end)', fill: 'backwards' });
    return span;
  }));
}

// FLIP: run `mutate`, then slide every [data-flip] element from where it was
// to where it now is. Measuring includes in-flight transforms, so a second
// change mid-animation retargets instead of jumping.
export function flip(mutate) {
  const before = new Map();
  for (const el of document.querySelectorAll('[data-flip]')) {
    if (!el._leaving) before.set(el, el.getBoundingClientRect());
  }
  mutate();
  if (reduced()) return;
  for (const el of document.querySelectorAll('[data-flip]')) {
    const a = before.get(el);
    if (!a || el._leaving || el._entering || !a.width) continue;
    for (const anim of el.getAnimations()) if (anim.id === 'flip') anim.cancel();
    const b = el.getBoundingClientRect();
    if (!b.width) continue;
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const anim = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 360, easing: SPRING });
    anim.id = 'flip';
  }
}

// Keyed list update that keeps existing nodes (and their focus) in place.
// Call inside flip() so additions and removals animate. `enter` and `leave`
// replace how a new node arrives and how a removed one goes.
export function reconcile(container, items, { key, create, update, enter: enterEl = enter, leave: leaveEl = leave }) {
  const existing = new Map();
  for (const el of container.children) if (!el._leaving) existing.set(el.dataset.key, el);
  const next = [];
  let fresh = 0;
  for (const item of items) {
    const k = key(item);
    let el = existing.get(k);
    if (el) existing.delete(k);
    else {
      el = create(item);
      el.dataset.key = k;
      el.dataset.flip = '';
      el._fresh = fresh++;
    }
    update(el, item);
    next.push(el);
  }
  // Measure everything that leaves before lifting any of it out: once one is
  // out of the flow the rest move up, and they would all leave from one spot.
  const leaving = [...existing.values()];
  const boxes = leaving.map(boxOf);
  leaving.forEach((el, i) => leaveEl(el, boxes[i]));
  let ref = container.firstElementChild;
  for (const el of next) {
    while (ref && ref._leaving) ref = ref.nextElementSibling;
    if (el === ref) { ref = ref.nextElementSibling; continue; }
    container.insertBefore(el, ref);
  }
  for (const el of next) {
    if (el._fresh !== undefined) { enterEl(el, el._fresh); delete el._fresh; }
  }
}

// A number that changes ticks instead of jumping.
export function tick(el, value) {
  const text = String(value);
  if (el.textContent === text) return;
  const up = Number(text) >= Number(el.textContent);
  el.textContent = text;
  if (reduced()) return;
  el.animate([{ transform: `translateY(${up ? 45 : -45}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: EASE_OUT });
}

// Characters settle into place one by one (used for the pairing code).
export function scramble(el, text, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789') {
  cancelAnimationFrame(el._scramble);
  if (reduced()) { el.textContent = text; return; }
  const start = performance.now();
  const step = (now) => {
    const t = now - start;
    let out = '';
    let done = true;
    for (let i = 0; i < text.length; i++) {
      const settleAt = 140 + i * 55;
      if (text[i] === ' ' || t >= settleAt) out += text[i];
      else { out += alphabet[Math.floor(Math.random() * alphabet.length)]; done = false; }
    }
    el.textContent = out;
    if (!done) el._scramble = requestAnimationFrame(step);
  };
  el._scramble = requestAnimationFrame(step);
}

// Popover: opens from its trigger corner, closes faster than it opened.
export function popIn(el) {
  el.hidden = false;
  for (const a of el.getAnimations()) a.cancel();
  const frames = reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(-4px) scale(.97)' }, { opacity: 1, transform: 'none' }];
  el.animate(frames, { duration: reduced() ? 100 : 260, easing: SPRING });
}
export function popOut(el) {
  if (el.hidden) return;
  for (const a of el.getAnimations()) a.cancel();
  const frames = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-3px) scale(.98)' }];
  el.animate(frames, { duration: 120, easing: EASE_IN }).finished.then(() => { el.hidden = true; }).catch(() => {});
}
