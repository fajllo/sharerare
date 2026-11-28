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

// Element leaves: lifted out of the flow so its neighbours can close the gap
// (FLIP), then fades faster than it arrived.
export function leave(el) {
  if (el._leaving) return;
  const { offsetTop: top, offsetLeft: left, offsetWidth: width, offsetHeight: height } = el;
  el._leaving = true;
  el.inert = true;
  Object.assign(el.style, { position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px`, margin: '0', pointerEvents: 'none', zIndex: '0' });
  const frames = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }];
  el.animate(frames, { duration: 150, easing: EASE_IN, fill: 'forwards' }).finished.catch(() => {}).finally(() => el.remove());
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
// Call inside flip() so additions and removals animate.
export function reconcile(container, items, { key, create, update }) {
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
  for (const el of existing.values()) leave(el);
  let ref = container.firstElementChild;
  for (const el of next) {
    while (ref && ref._leaving) ref = ref.nextElementSibling;
    if (el === ref) { ref = ref.nextElementSibling; continue; }
    container.insertBefore(el, ref);
  }
  for (const el of next) {
    if (el._fresh !== undefined) { enter(el, el._fresh); delete el._fresh; }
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
