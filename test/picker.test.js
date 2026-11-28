// The interactive picker behind a bare `sharerare get`, without a terminal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRows, initialState, press, render, selectedEntries, visible, withRows } from '../cli/picker.js';

const peer = (id, name) => ({ id, hello: { name } });
const mac = peer('m'.repeat(24), 'Mac');
const phone = peer('p'.repeat(24), 'iPhone');
let n = 0;
const file = (p, name, dir, size = 1000) => ({ peer: p, item: { id: `f${String(++n).padStart(9, '0')}`, name, dir, size, kind: 'file' } });

const list = [
  file(mac, 'b.txt', 'Holiday/day 2'),
  file(mac, 'a.jpg', 'Holiday', 2_000_000),
  file(mac, 'loose.pdf', undefined),
  file(phone, 'IMG_1.heic', undefined),
  { peer: mac, item: { id: 'note0000001', name: 'n.txt', kind: 'text', text: 'hi' } },
];
const keys = (...actions) => actions.reduce((acc, key) => press(acc.state, key), { state: initialState(buildRows(list, (p) => p.hello.name)) });
const names = (state) => selectedEntries(state).map((e) => e.item.name).sort();

test('rows: a header per device and folder, files under them, notes left out', () => {
  const rows = buildRows(list, (p) => p.hello.name);
  assert.deepEqual(rows.map((r) => `${r.type}:${'  '.repeat(r.depth)}${r.label}`), [
    'device:Mac', 'file:  loose.pdf', 'folder:  Holiday/', 'file:    a.jpg', 'folder:    day 2/', 'file:      b.txt',
    'device:iPhone', 'file:  IMG_1.heic',
  ]);
  assert.equal(rows.find((r) => r.label === 'Holiday/').keys.length, 2, 'a folder includes its subfolders');
  // A folder that only holds subfolders still gets a header.
  const deep = buildRows([file(mac, 'x.raw', 'Trip/2026/raw')], (p) => p.hello.name);
  assert.deepEqual(deep.map((r) => `${'  '.repeat(r.depth)}${r.label}`), ['Trip/', '  2026/', '    raw/', '      x.raw']);
});

test('space ticks a file and moves on; on a folder it ticks everything in it', () => {
  assert.deepEqual(names(keys('down', 'space').state), ['loose.pdf']);
  assert.equal(keys('down', 'space').state.cursor, 2, 'moved to the next row');
  assert.deepEqual(names(keys('down', 'down', 'space').state), ['a.jpg', 'b.txt']);
  assert.deepEqual(names(keys('down', 'down', 'space', 'space').state), [], 'again unticks');
  assert.deepEqual(names(keys('space').state), ['a.jpg', 'b.txt', 'loose.pdf'], 'a device header ticks all its files');
});

test('a selects all shown; the filter narrows; Enter downloads; q quits', () => {
  assert.equal(names(keys('a').state).length, 4);
  assert.deepEqual(names(keys('a', 'a').state), []);
  const filtered = keys('/', 'h', 'e', 'i', 'c', 'enter');
  assert.deepEqual(visible(filtered.state).map((r) => r.label), ['iPhone', 'IMG_1.heic']);
  assert.deepEqual(names(press(filtered.state, 'a').state), ['IMG_1.heic']);
  assert.equal(press(filtered.state, 'escape').state.filter, '', 'Esc clears the filter first');
  // Enter with nothing ticked takes the highlighted row.
  const quick = keys('down', 'enter');
  assert.equal(quick.action, 'download');
  assert.deepEqual(names(quick.state), ['loose.pdf']);
  assert.equal(keys('q').action, 'quit');
  assert.equal(keys('/', 'q').action, null, 'q types into the filter');
});

test('the list can change underneath; the screen fits the terminal', () => {
  const ticked = keys('a').state;
  const fewer = withRows(ticked, buildRows(list.slice(1), (p) => p.hello.name));
  assert.deepEqual(names(fewer), ['IMG_1.heic', 'a.jpg', 'loose.pdf'], 'selection kept for files still there');
  const screen = render(keys('down', 'space').state, { height: 12, width: 60, title: 'Shared nearby' }).split('\n');
  assert.equal(screen.length, 12);
  assert.ok(screen.every((line) => line.length <= 60));
  assert.match(screen.join('\n'), /\[x\] {3}loose\.pdf/);
  assert.match(screen.at(-2), /1 selected/);
});
