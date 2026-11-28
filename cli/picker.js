// The interactive list behind a bare `sharerare get`: pick files (or whole
// folders) with the keyboard. Pure state and rendering, so it can be tested
// without a terminal; cli/sharerare.js wires it to the keyboard.

import { fmtSize } from './lan.js';

const keyOf = (entry) => `${entry.peer.id}:${entry.item.id}`;
const pathOf = (item) => (item.dir ? `${item.dir}/${item.name}` : item.name);

// Rows: a header per device (when there are several), a header per folder,
// then the files. A header selects everything under it.
export function buildRows(entries, nameOf) {
  const files = entries.filter((e) => e.item.kind !== 'text');
  const devices = [...new Set(files.map((e) => e.peer.id))];
  const rows = [];
  for (const id of devices) {
    const mine = files.filter((e) => e.peer.id === id)
      .sort((a, b) => (a.item.dir || '').localeCompare(b.item.dir || '') || a.item.name.localeCompare(b.item.name));
    if (devices.length > 1) rows.push({ type: 'device', label: nameOf(mine[0].peer), keys: mine.map(keyOf), depth: 0 });
    const base = devices.length > 1 ? 1 : 0;
    const shown = new Set(); // folders that already have a header
    for (const e of mine) {
      const parts = (e.item.dir || '').split('/').filter(Boolean);
      // A header for each folder on the way down, nested under its parent.
      parts.forEach((part, i) => {
        const dir = parts.slice(0, i + 1).join('/');
        if (shown.has(dir)) return;
        shown.add(dir);
        const under = mine.filter((x) => x.item.dir === dir || (x.item.dir || '').startsWith(`${dir}/`));
        rows.push({ type: 'folder', label: `${part}/`, dir, keys: under.map(keyOf), depth: base + i });
      });
      rows.push({ type: 'file', key: keyOf(e), entry: e, label: e.item.name, path: pathOf(e.item), size: e.item.size, depth: base + parts.length });
    }
  }
  return rows;
}

export function initialState(rows) {
  return { rows, cursor: 0, top: 0, selected: new Set(), filter: '', filtering: false };
}

// Keeps the cursor and the selection when the list changes underneath (a
// device adds or removes files while the picker is open).
export function withRows(state, rows) {
  const keys = new Set(rows.filter((r) => r.type === 'file').map((r) => r.key));
  const selected = new Set([...state.selected].filter((k) => keys.has(k)));
  const next = { ...state, rows, selected };
  return { ...next, cursor: Math.min(state.cursor, Math.max(0, visible(next).length - 1)) };
}

export function visible(state) {
  const q = state.filter.toLowerCase();
  if (!q) return state.rows;
  const hits = new Set(state.rows.filter((r) => r.type === 'file' && `${r.path}\n${r.entry.peer.hello?.name || ''}`.toLowerCase().includes(q)).map((r) => r.key));
  return state.rows.filter((r) => (r.type === 'file' ? hits.has(r.key) : r.keys.some((k) => hits.has(k))));
}

export function selectedEntries(state) {
  return state.rows.filter((r) => r.type === 'file' && state.selected.has(r.key)).map((r) => r.entry);
}

// key: 'up' | 'down' | 'pageup' | 'pagedown' | 'home' | 'end' | 'space' |
// 'enter' | 'escape' | 'backspace' | 'quit' | a single printable character.
// Returns { state, action } where action is null, 'download' or 'quit'.
export function press(state, key, page = 10) {
  const rows = visible(state);
  const move = (to) => ({ state: { ...state, cursor: Math.max(0, Math.min(rows.length - 1, to)) }, action: null });

  if (state.filtering) {
    if (key === 'enter' || key === 'down') return { state: { ...state, filtering: false, cursor: 0 }, action: null };
    if (key === 'escape') return { state: { ...state, filtering: false, filter: '', cursor: 0 }, action: null };
    if (key === 'backspace') return { state: { ...state, filter: state.filter.slice(0, -1), cursor: 0 }, action: null };
    if (key === 'quit') return { state, action: 'quit' };
    if (key === 'space') return { state: { ...state, filter: `${state.filter} `, cursor: 0 }, action: null };
    if (key.length === 1) return { state: { ...state, filter: state.filter + key, cursor: 0 }, action: null };
    return { state, action: null };
  }

  switch (key) {
    case 'up': case 'k': return move(state.cursor - 1);
    case 'down': case 'j': return move(state.cursor + 1);
    case 'pageup': return move(state.cursor - page);
    case 'pagedown': return move(state.cursor + page);
    case 'home': case 'g': return move(0);
    case 'end': case 'G': return move(rows.length - 1);
    case '/': return { state: { ...state, filtering: true }, action: null };
    case 'escape':
      if (state.filter) return { state: { ...state, filter: '', cursor: 0 }, action: null };
      return { state, action: 'quit' };
    case 'q': case 'quit': return { state, action: 'quit' };
    case 'space': {
      const row = rows[state.cursor];
      if (!row) return { state, action: null };
      const keys = row.type === 'file' ? [row.key] : row.keys;
      const selected = new Set(state.selected);
      const on = !keys.every((k) => selected.has(k));
      for (const k of keys) (on ? selected.add(k) : selected.delete(k));
      // Move on after ticking a file, like most list pickers.
      return { state: { ...state, selected, cursor: row.type === 'file' ? Math.min(rows.length - 1, state.cursor + 1) : state.cursor }, action: null };
    }
    case 'a': {
      // Everything shown (respecting the filter), or nothing if it already is.
      const keys = rows.filter((r) => r.type === 'file').map((r) => r.key);
      const selected = new Set(state.selected);
      const on = !keys.every((k) => selected.has(k));
      for (const k of keys) (on ? selected.add(k) : selected.delete(k));
      return { state: { ...state, selected }, action: null };
    }
    case 'enter': {
      // Nothing ticked: Enter takes what is under the cursor.
      if (!state.selected.size) {
        const row = rows[state.cursor];
        if (!row) return { state, action: null };
        const selected = new Set(row.type === 'file' ? [row.key] : row.keys);
        return { state: { ...state, selected }, action: 'download' };
      }
      return { state, action: 'download' };
    }
    default: return { state, action: null };
  }
}

const fit = (text, width) => (text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text.padEnd(width));

// The whole screen as text. `height` and `width` are the terminal's size.
export function render(state, { height = 24, width = 80, title = '' } = {}) {
  const rows = visible(state);
  const bodyHeight = Math.max(3, height - 5);
  let top = state.top;
  if (state.cursor < top) top = state.cursor;
  if (state.cursor >= top + bodyHeight) top = state.cursor - bodyHeight + 1;
  top = Math.max(0, Math.min(top, Math.max(0, rows.length - bodyHeight)));
  state.top = top; // remembered for the next frame

  const lines = [];
  lines.push(fit(title || 'Choose what to download', width));
  lines.push(fit(state.filtering ? `Filter: ${state.filter}█` : state.filter ? `Filter: ${state.filter}  (Esc clears)` : '', width));
  for (let i = top; i < Math.min(rows.length, top + bodyHeight); i++) {
    const row = rows[i];
    const here = i === state.cursor ? '›' : ' ';
    const keys = row.type === 'file' ? [row.key] : row.keys;
    const count = keys.filter((k) => state.selected.has(k)).length;
    const box = count === 0 ? '[ ]' : count === keys.length ? '[x]' : '[-]';
    const indent = '  '.repeat(row.depth);
    if (row.type === 'file') {
      const size = fmtSize(row.size).padStart(9);
      lines.push(fit(`${here} ${box} ${indent}${fit(row.label, Math.max(8, width - 18 - indent.length))}${size}`, width));
    } else {
      const total = row.keys.length;
      lines.push(fit(`${here} ${box} ${indent}${row.type === 'device' ? '● ' : ''}${row.label}  (${total} file${total === 1 ? '' : 's'})`, width));
    }
  }
  if (!rows.length) lines.push(fit(state.filter ? '  Nothing matches the filter.' : '  Nothing is shared right now. Waiting…', width));
  while (lines.length < height - 2) lines.push(''.padEnd(width));
  const chosen = selectedEntries(state);
  const bytes = chosen.reduce((n, e) => n + (e.item.size || 0), 0);
  lines.push(fit(chosen.length ? `${chosen.length} selected · ${fmtSize(bytes)}` : 'Nothing selected: Enter takes the highlighted row', width));
  lines.push(fit('↑↓ move · space select · a all · / filter · enter download · q quit', width));
  return lines.join('\n');
}
