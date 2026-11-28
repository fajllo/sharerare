'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const state = { info: null, files: [], seen: new Set(), firstLoad: true, filter: '', skew: 0 };

  // ---------- helpers ----------
  const fmtSize = (n) => {
    if (n == null) return '-';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
  };
  const fmtAgo = (t) => {
    const s = Math.round((Date.now() + state.skew - t) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString();
  };
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null) n.append(k);
    return n;
  };
  const svgIcon = (d) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p);
    return s;
  };
  const ICON = {
    down: 'M12 4v12m-5-5 5 5 5-5M5 20h14',
    trash: 'M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3',
    copy: 'M9 9h10v10H9zM5 15V5h10',
  };

  function toast(msg, bad = false) {
    const t = el('div', { class: `toast${bad ? ' bad' : ''}` }, msg);
    $('toasts').append(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, bad ? 4200 : 2400);
  }

  // Clipboard API needs a secure context; on plain-http LAN pages fall back to execCommand.
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    const ta = el('textarea', { readonly: true });
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, { credentials: 'same-origin', ...opts });
    const serverNow = Date.parse(res.headers.get('date'));
    if (serverNow) state.skew = serverNow - Date.now(); // devices on a LAN often disagree on time
    const body = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    if (!res.ok) { const e = new Error(body?.error || res.statusText); e.status = res.status; throw e; }
    return body;
  }

  // ---------- device name ----------
  function defaultDeviceName() {
    const ua = navigator.userAgent;
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
      : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux' : 'Device';
    const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
    return br ? `${os} · ${br}` : os;
  }
  const deviceName = () => localStorage.getItem('sr-name') || defaultDeviceName();
  function renderMe() { $('me-name').textContent = deviceName(); }
  $('me').addEventListener('click', () => {
    $('name-input').value = deviceName();
    $('name-dialog').showModal();
    $('name-input').select();
  });
  $('name-dialog').addEventListener('close', () => {
    if ($('name-dialog').returnValue === 'ok' && $('name-input').value.trim()) {
      localStorage.setItem('sr-name', $('name-input').value.trim().slice(0, 40));
      renderMe();
    }
  });

  // ---------- file kind ----------
  function kindOf(f) {
    if (f.kind === 'text') return ['k-txt', 'TXT'];
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const short = ext.length && ext.length <= 4 && f.name.includes('.') ? ext : 'file';
    if (/^image\//.test(f.type)) return ['k-img', short];
    if (/^video\//.test(f.type)) return ['k-vid', short];
    if (/^audio\//.test(f.type)) return ['k-aud', short];
    if (/^(zip|rar|7z|gz|tgz|tar|xz|bz2|dmg|iso)$/.test(ext)) return ['k-zip', short];
    if (/^(pdf|docx?|xlsx?|pptx?|odt|ods|key|pages|numbers|rtf|csv|md)$/.test(ext)) return ['k-doc', short];
    if (/^(js|ts|py|go|rs|c|cpp|h|java|json|html|css|sh|rb|php|swift|kt|yml|yaml|xml|sql)$/.test(ext)) return ['k-code', short];
    return ['', short];
  }

  function linkify(text) {
    const frag = document.createDocumentFragment();
    const re = /\bhttps?:\/\/[^\s<>"']+/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      frag.append(text.slice(last, m.index));
      frag.append(el('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, m[0]));
      last = m.index + m[0].length;
    }
    frag.append(text.slice(last));
    return frag;
  }

  // ---------- render list ----------
  function renderFiles() {
    const list = $('files');
    const q = state.filter.toLowerCase();
    const shown = state.files.filter((f) => !q || f.name.toLowerCase().includes(q) || f.uploader.toLowerCase().includes(q) || (f.text || '').toLowerCase().includes(q));
    list.replaceChildren(...shown.map((f) => {
      const [kcls, label] = kindOf(f);
      const thumb = el('div', { class: `thumb ${kcls}` });
      if (f.previewable && f.size < 25 * 1024 * 1024) {
        const img = el('img', { src: `/api/files/${f.id}?preview=1`, alt: '', loading: 'lazy', decoding: 'async' });
        img.addEventListener('error', () => { img.remove(); thumb.textContent = label; });
        thumb.append(img);
      } else thumb.textContent = label;

      const actions = el('div', { class: 'f-actions' });
      if (f.kind === 'text' && f.text != null) {
        actions.append(el('button', { class: 'btn icon', type: 'button', title: 'Copy text', 'aria-label': `Copy ${f.name}`,
          onclick: async () => toast((await copyText(f.text)) ? 'Copied' : 'Could not copy - select the text manually', false) }, svgIcon(ICON.copy)));
      }
      actions.append(el('a', { class: 'btn accent', href: `/api/files/${f.id}`, download: f.name, 'aria-label': `Download ${f.name}` }, svgIcon(ICON.down), 'Download'));
      if (f.canDelete) {
        actions.append(el('button', { class: 'btn icon ghost danger', type: 'button', title: 'Remove', 'aria-label': `Remove ${f.name}`,
          onclick: (e) => removeFile(f, e.currentTarget.closest('.file')) }, svgIcon(ICON.trash)));
      }

      const meta = el('div', { class: 'f-meta' },
        el('span', {}, fmtSize(f.size)),
        el('span', { class: f.mine ? 'you' : null }, f.mine ? 'from you' : `from ${f.uploader}`),
        el('span', { title: new Date(f.createdAt).toLocaleString() }, fmtAgo(f.createdAt)));
      const body = el('div', { class: 'f-body' }, el('div', { class: 'f-name', title: f.name }, f.name), meta);
      if (f.kind === 'text' && f.text) body.append(el('div', { class: 'f-text' }, linkify(f.text)));

      const fresh = !state.firstLoad && !state.seen.has(f.id);
      return el('li', { class: `file${fresh ? ' fresh' : ''}`, 'data-id': f.id }, thumb, body, actions);
    }));
    for (const f of state.files) state.seen.add(f.id);
    state.firstLoad = false;

    $('count').textContent = state.files.length;
    $('empty').hidden = state.files.length > 0;
    $('clear-all').hidden = !(state.info?.isHost && state.files.length > 1);
    $('stat-files').textContent = state.files.length;
    $('stat-size').textContent = fmtSize(state.files.reduce((a, f) => a + f.size, 0));
    document.title = state.files.length ? `(${state.files.length}) Sharerare` : 'Sharerare';
  }

  let loadSeq = 0;
  async function loadFiles() {
    const seq = ++loadSeq;
    try {
      const files = await api('/api/files');
      if (seq !== loadSeq) return;
      const before = new Set(state.files.map((f) => f.id));
      const incoming = files.filter((f) => !before.has(f.id) && !f.mine);
      state.files = files;
      renderFiles();
      if (!state.firstLoad && before.size && incoming.length) {
        toast(incoming.length === 1 ? `${incoming[0].uploader} shared ${incoming[0].name}` : `${incoming.length} new files`);
      }
    } catch (e) {
      if (e.status === 401) return showPin();
      toast(`Could not load files: ${e.message}`, true);
    }
  }

  async function removeFile(f, row) {
    try {
      await api(`/api/files/${f.id}`, { method: 'DELETE' });
      row?.classList.add('leaving');
      setTimeout(loadFiles, 250);
    } catch (e) { toast(e.message, true); }
  }

  $('clear-all').addEventListener('click', async () => {
    if (!confirm(`Remove all ${state.files.length} shared files?`)) return;
    try { await api('/api/files', { method: 'DELETE' }); loadFiles(); } catch (e) { toast(e.message, true); }
  });
  $('filter').addEventListener('input', (e) => { state.filter = e.target.value; renderFiles(); });

  // ---------- uploads ----------
  const queue = [];
  let active = 0;
  const MAX_PARALLEL = 2;

  function enqueue(files) {
    if (!state.info?.canUpload) return toast('Only the host can add files here', true);
    for (const file of files) {
      if (state.info.maxFileSize && file.size > state.info.maxFileSize) {
        toast(`${file.name} is larger than the ${fmtSize(state.info.maxFileSize)} limit`, true);
        continue;
      }
      queue.push(makeUploadRow(file));
    }
    pump();
  }

  function makeUploadRow(file, kind = 'file') {
    const bar = el('i');
    const meta = el('span', { class: 'up-meta' }, 'Waiting…');
    const cancel = el('button', { class: 'btn ghost', type: 'button' }, 'Cancel');
    const row = el('li', { class: 'up' }, el('span', { class: 'up-name' }, file.name || 'note.txt'), el('span', {}, meta, ' ', cancel), el('div', { class: 'bar' }, bar));
    $('uploads').append(row);
    const job = { file, kind, row, bar, meta, cancel, xhr: null, cancelled: false };
    cancel.addEventListener('click', () => {
      job.cancelled = true;
      if (job.xhr) job.xhr.abort();
      else { queue.splice(queue.indexOf(job), 1); row.remove(); }
    });
    return job;
  }

  function pump() {
    while (active < MAX_PARALLEL && queue.length) {
      const job = queue.shift();
      active++;
      upload(job).finally(() => { active--; pump(); });
    }
  }

  function upload(job) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      job.xhr = xhr;
      const started = performance.now();
      xhr.open('PUT', '/api/files');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(job.file.name || 'note.txt'));
      xhr.setRequestHeader('X-Uploader', encodeURIComponent(deviceName()));
      if (job.kind === 'text') xhr.setRequestHeader('X-Kind', 'text');
      xhr.setRequestHeader('Content-Type', job.file.type || 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        const pct = (e.loaded / e.total) * 100;
        const secs = (performance.now() - started) / 1000;
        const speed = secs > 0.3 ? e.loaded / secs : 0;
        job.bar.style.width = `${pct}%`;
        job.meta.textContent = `${Math.floor(pct)}% · ${fmtSize(e.loaded)} of ${fmtSize(e.total)}${speed ? ` · ${fmtSize(speed)}/s` : ''}`;
      };
      const finish = (ok, msg) => {
        job.row.classList.add(ok ? 'done' : 'err');
        job.meta.textContent = msg;
        job.cancel.remove();
        if (ok) job.bar.style.width = '100%';
        setTimeout(() => job.row.remove(), ok ? 900 : 5000);
        resolve();
      };
      xhr.onload = () => {
        if (xhr.status === 201) { finish(true, 'Shared'); loadFiles(); return; }
        let msg = `Failed (${xhr.status})`;
        try { msg = JSON.parse(xhr.responseText).error || msg; } catch {}
        if (xhr.status === 401) showPin();
        toast(`${job.file.name || 'Text'}: ${msg}`, true);
        finish(false, msg);
      };
      xhr.onerror = () => { toast(`${job.file.name}: connection lost`, true); finish(false, 'Connection lost'); };
      xhr.onabort = () => finish(false, 'Cancelled');
      job.meta.textContent = 'Starting…';
      xhr.send(job.file);
    });
  }

  // Drop zone + whole-window drag & drop
  const drop = $('drop');
  $('file-input').addEventListener('change', (e) => { enqueue([...e.target.files]); e.target.value = ''; });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file-input').click(); } });
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('dropveil').classList.add('on'); drop.classList.add('over'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropveil').classList.remove('on'); drop.classList.remove('over'); } });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0; $('dropveil').classList.remove('on'); drop.classList.remove('over');
    const items = [...(e.dataTransfer.items || [])];
    const dirs = items.filter((i) => i.webkitGetAsEntry?.()?.isDirectory).length;
    const files = [...e.dataTransfer.files].filter((f, idx) => !items[idx]?.webkitGetAsEntry?.()?.isDirectory);
    if (dirs) toast('Folders can\'t be shared directly - zip them first', true);
    if (files.length) enqueue(files);
  });

  // Paste files or text anywhere (except while typing in an input)
  window.addEventListener('paste', (e) => {
    if (e.target.closest?.('input, textarea')) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); enqueue(files); return; }
    const text = e.clipboardData?.getData('text');
    if (text?.trim()) { e.preventDefault(); shareText(text); }
  });

  // Text sharing
  const noteInput = $('note-input');
  const autosize = () => { noteInput.style.height = 'auto'; noteInput.style.height = `${Math.min(noteInput.scrollHeight, 200)}px`; $('note-send').disabled = !noteInput.value.trim(); };
  noteInput.addEventListener('input', autosize);
  noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('note-form').requestSubmit(); });
  $('note-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!noteInput.value.trim()) return;
    shareText(noteInput.value);
    noteInput.value = ''; autosize();
  });
  function shareText(text) {
    if (!state.info?.canUpload) return toast('Only the host can add things here', true);
    const firstLine = text.trim().split('\n')[0].replace(/^https?:\/\//, '').slice(0, 40).trim();
    const name = `${firstLine.replace(/[\\/:*?"<>|]+/g, '-') || 'note'}.txt`;
    const blob = new Blob([text], { type: 'text/plain' });
    blob.name = name;
    const job = makeUploadRow(Object.assign(blob, { name }), 'text');
    queue.push(job); pump();
  }

  // ---------- live updates ----------
  let es;
  function connectEvents() {
    es?.close();
    es = new EventSource('/api/events');
    es.addEventListener('hello', () => { setLive(true); loadFiles(); });
    es.addEventListener('changed', () => loadFiles());
    es.onerror = () => {
      setLive(false);
      // EventSource retries on its own; re-check PIN state in case that's why.
      api('/api/info').then((i) => { if (i.needsPin) { es.close(); showPin(); } }).catch(() => {});
    };
  }
  function setLive(on) {
    $('live').className = `live ${on ? 'on' : 'off'}`;
    $('live-label').textContent = on ? 'Live' : 'Reconnecting';
  }
  setInterval(() => { if (state.files.length) renderFiles(); }, 60_000); // refresh "x min ago"

  // ---------- host panel ----------
  function renderInfo(info) {
    $('host-name').textContent = info.isHost ? `Sharing from this computer · ${info.name}` : `Connected to ${info.name}`;
    $('stat-max').textContent = info.maxFileSize ? fmtSize(info.maxFileSize) : 'none';
    $('drop').classList.toggle('disabled', !info.canUpload);
    $('note-form').hidden = !info.canUpload;
    if (matchMedia('(pointer: coarse)').matches) {
      $('drop').querySelector('strong').textContent = 'Tap to pick files or photos';
      $('drop-hint').textContent = 'They appear on every connected device';
    }
    if (!info.canUpload) $('drop-hint').textContent = 'The host has turned off uploads from other devices';
    if (info.isHost) {
      $('connect').hidden = false;
      if (info.qr) $('qr').innerHTML = info.qr; // SVG generated by our own server
      else $('qr').hidden = true;
      $('urls').replaceChildren(...(info.urls.length ? info.urls : ['No network connection']).map((u) =>
        el('li', {}, el('code', { title: u }, u), info.urls.length ? el('button', { class: 'btn', type: 'button',
          onclick: async () => toast((await copyText(u)) ? 'Address copied' : 'Copy failed') }, 'Copy') : null)));
    }
  }

  // ---------- PIN ----------
  function showPin() {
    $('app').hidden = true;
    $('pin-gate').hidden = false;
    $('pin-host').textContent = state.info?.name || 'this share';
    setTimeout(() => $('pin-input').focus(), 50);
  }
  $('pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('pin-error').textContent = '';
    try {
      await api('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: $('pin-input').value }) });
      $('pin-gate').hidden = true;
      start();
    } catch (err) {
      $('pin-error').textContent = err.message;
      const card = $('pin-form');
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
      $('pin-input').select();
    }
  });

  // ---------- boot ----------
  async function start() {
    renderMe();
    try {
      state.info = await api('/api/info');
    } catch (e) {
      toast(`Can't reach Sharerare: ${e.message}`, true);
      setTimeout(start, 3000);
      return;
    }
    if (state.info.needsPin) return showPin();
    renderInfo(state.info);
    $('app').hidden = false;
    connectEvents();
  }
  start();
})();
