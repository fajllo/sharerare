import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GLYPHS, KINDS, KIND_LABEL, kindOf, ownKind } from '../public/js/device.js';

test('this device: phone, tablet or computer from what the browser says', () => {
  assert.equal(ownKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1', 5), 'phone');
  assert.equal(ownKind('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari/604.1', 5), 'tablet');
  // An iPad in desktop mode calls itself a Mac; a Mac has no touch screen.
  assert.equal(ownKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5), 'tablet');
  assert.equal(ownKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/142.0 Safari/537.36', 0), 'computer');
  assert.equal(ownKind('Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/142.0 Mobile Safari/537.36', 5), 'phone');
  assert.equal(ownKind('Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/142.0 Safari/537.36', 5), 'tablet');
  assert.equal(ownKind('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0', 10), 'computer'); // a touch laptop
  assert.equal(ownKind(), 'computer');
});

test('another device: what it says if that is a known kind, else its name, else unknown', () => {
  assert.equal(kindOf({ name: 'Anything', device: 'cli' }), 'cli');
  assert.equal(kindOf({ name: 'iPhone · Safari', device: 'tablet' }), 'tablet', 'what it says wins over the name');
  // Untrusted: anything but a known kind is ignored.
  for (const device of ['', 'Phone', 'toaster', '"><svg onload=1>', 7, null, undefined, {}]) {
    assert.equal(kindOf({ name: 'Mac · Chrome', device }), 'computer');
  }
  // Pages from before the glyphs say nothing; their default names still tell.
  assert.equal(kindOf({ name: 'iPhone · Safari' }), 'phone');
  assert.equal(kindOf({ name: 'Android · Chrome' }), 'phone');
  assert.equal(kindOf({ name: 'iPad · Safari' }), 'tablet');
  assert.equal(kindOf({ name: 'Windows PC · Edge' }), 'computer');
  assert.equal(kindOf({ name: 'Filip MacBook · Terminal' }), 'cli');
  assert.equal(kindOf({ name: 'Kitchen' }), 'device');
  assert.equal(kindOf({}), 'device');
  assert.equal(kindOf(null), 'device', 'not introduced yet');
});

test('every kind has a glyph and a label', () => {
  for (const kind of [...KINDS, 'device']) {
    assert.ok(GLYPHS[kind]?.length >= 2, kind);
    assert.ok(KIND_LABEL[kind], kind);
    for (const [tag, attrs] of GLYPHS[kind]) {
      assert.match(tag, /^(rect|path|circle)$/);
      assert.match(attrs.class, /^g-[a-z]+$/);
    }
  }
});
