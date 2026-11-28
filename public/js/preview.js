// What the browser can show by itself, and how to show it.
//
// Safety: files come from other devices, so nothing here ever runs them.
// Images (SVG included) go into <img>, where scripts never run. HTML, SVG and
// anything else that is text is shown as text. Only PDFs go into a frame, and
// only with a type we set ourselves, so a file can't pick how it is rendered.

const EXT = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg', 'heic', 'heif'],
  video: ['mp4', 'm4v', 'webm', 'mov', 'ogv'],
  audio: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'weba'],
  pdf: ['pdf'],
  table: ['csv', 'tsv'],
  text: [
    'txt', 'md', 'markdown', 'log', 'json', 'jsonl', 'ndjson', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'html', 'htm', 'svelte', 'vue', 'py', 'rb', 'go', 'rs', 'java',
    'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'kql', 'r', 'lua', 'pl', 'srt',
    'vtt', 'gitignore', 'dockerfile', 'makefile', 'tex', 'rst', 'adoc', 'diff', 'patch', 'eml', 'ics', 'vcf',
  ],
};

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', weba: 'audio/webm', pdf: 'application/pdf',
};

// Big files are fine to preview on a computer, but a phone holds the whole
// file in memory first.
export const PREVIEW_LIMIT = 2 * 1024 ** 3;
const TEXT_LIMIT = 1024 * 1024;
const TABLE_ROWS = 500;

const extOf = (name) => {
  const base = String(name || '').toLowerCase().split('/').pop();
  if (!base.includes('.')) return base; // "Dockerfile", "Makefile"
  return base.split('.').pop();
};

export function previewKind(item) {
  if (!item || item.kind === 'text' || item.size > PREVIEW_LIMIT) return null;
  const ext = extOf(item.name);
  for (const [kind, list] of Object.entries(EXT)) if (list.includes(ext)) return kind;
  const type = String(item.type || '');
  if (/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) return 'image';
  if (/^video\//.test(type)) return 'video';
  if (/^audio\//.test(type)) return 'audio';
  if (/^text\//.test(type) || /json|xml|javascript/.test(type)) return 'text';
  return null;
}

// The type we serve a blob with is ours, never the sender's.
function typed(blob, item, kind) {
  const ext = extOf(item.name);
  const type = kind === 'pdf' ? 'application/pdf' : kind === 'text' || kind === 'table' ? 'text/plain' : MIME[ext] || '';
  return new Blob([blob], { type });
}

// Minimal CSV/TSV reader: quoted fields, doubled quotes, newlines in quotes.
export function parseTable(text, delimiter = ',', maxRows = TABLE_ROWS) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (rows.length >= maxRows) return { rows, more: i < text.length - 1 };
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return { rows, more: false };
}

const looksBinary = (text) => {
  const sample = text.slice(0, 8000);
  let odd = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;
    if (code === 0xfffd) odd++;
  }
  return odd > sample.length * 0.1;
};

function note(text) {
  const p = document.createElement('p');
  p.className = 'viewer-note';
  p.textContent = text;
  return p;
}

// Renders a preview into `box`. Returns a function that releases it.
export async function renderPreview(box, blob, item, { onUnsupported } = {}) {
  const kind = previewKind(item);
  const url = URL.createObjectURL(typed(blob, item, kind));
  const release = () => URL.revokeObjectURL(url);
  const cannot = (why) => {
    box.replaceChildren(note(why));
    onUnsupported?.();
  };

  if (kind === 'image') {
    const img = document.createElement('img');
    img.className = 'viewer-image';
    img.alt = item.name;
    img.decoding = 'async';
    img.src = url;
    // Click toggles between "fit" and actual size.
    img.addEventListener('click', () => box.classList.toggle('actual'));
    img.addEventListener('error', () => cannot("This browser can't show this image. Save it to open it in another app."), { once: true });
    box.replaceChildren(img);
  } else if (kind === 'video' || kind === 'audio') {
    const media = document.createElement(kind);
    media.className = `viewer-${kind}`;
    media.controls = true;
    media.preload = 'metadata';
    media.playsInline = true;
    media.src = url;
    media.addEventListener('error', () => cannot(`This browser can't play this ${kind === 'video' ? 'video' : 'audio file'}. Save it to open it in another app.`), { once: true });
    box.replaceChildren(media);
  } else if (kind === 'pdf') {
    if (navigator.pdfViewerEnabled === false) {
      cannot("This browser can't show PDFs inside a page. Save it to open it.");
    } else {
      const frame = document.createElement('iframe');
      frame.className = 'viewer-pdf';
      frame.title = item.name;
      frame.src = url;
      box.replaceChildren(frame);
    }
  } else if (kind === 'text' || kind === 'table') {
    const text = await blob.slice(0, TEXT_LIMIT).text();
    if (looksBinary(text)) {
      cannot("This doesn't look like text, so there is nothing to show. Save it to open it.");
    } else if (kind === 'table') {
      const { rows, more } = parseTable(text, extOf(item.name) === 'tsv' ? '\t' : ',');
      const table = document.createElement('table');
      table.className = 'viewer-table';
      rows.forEach((cells, r) => {
        const tr = table.insertRow();
        for (const cell of cells) {
          const td = document.createElement(r === 0 ? 'th' : 'td');
          td.textContent = cell;
          tr.append(td);
        }
      });
      const wrap = document.createElement('div');
      wrap.className = 'viewer-text';
      wrap.append(table);
      if (more || blob.size > TEXT_LIMIT) wrap.append(note(`Showing the first ${rows.length} rows.`));
      box.replaceChildren(wrap);
    } else {
      const pre = document.createElement('pre');
      pre.className = 'viewer-code';
      pre.textContent = text; // as text, never as markup
      const wrap = document.createElement('div');
      wrap.className = 'viewer-text';
      wrap.append(pre);
      if (blob.size > TEXT_LIMIT) wrap.append(note('Showing the first 1 MB.'));
      box.replaceChildren(wrap);
    }
  } else {
    cannot('No preview for this kind of file.');
  }
  return release;
}
