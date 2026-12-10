/* CanvasDeck renderer: infinite canvas with agent terminals, notes and live cards. */
const $ = (s) => document.querySelector(s);
const viewport = $('#viewport');
const world = $('#world');
const maxLayer = $('#maxLayer');

const PANEL_KINDS = {}; // extra panel types register here: { mount(p, opts), create(opts) }
let AGENTS = { claude: 'Claude Code', codex: 'Codex', shell: 'Shell' }; // id -> name (loaded from main)
let AGENT_COLORS = {};
const BUILDERS = ['claude', 'codex', 'gemini', 'copilot', 'opencode'];
const builderOptions = () => Object.fromEntries(BUILDERS.filter((k) => AGENTS[k]).map((k) => [k, AGENTS[k]]));
const state = { canvas: null, view: { x: 0, y: 0, z: 1 }, panels: new Map() }; // id -> {model, el, ...}
const sessions = new Map(); // pty session id -> panel id
const allPanels = new Map(); // every live panel on every opened canvas (agents keep running in the background)
const canvasCache = new Map(); // canvas name -> { panels: Map, view }
let topZ = 1;
let vaultDir = '';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'card';
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------------- persistence ----------------
async function saveNow() {
  if (!state.canvas) return;
  const panels = [...state.panels.values()].map((p) => p.model);
  await api.write(`canvases/${state.canvas}.json`, JSON.stringify({ view: state.view, panels }, null, 2));
}
const saveCanvas = debounce(saveNow, 400);

async function refreshCanvasList() {
  const names = await api.canvasList();
  const ul = $('#canvasList');
  ul.innerHTML = '';
  for (const n of names) {
    const li = document.createElement('li');
    li.textContent = n;
    li.classList.toggle('active', n === state.canvas);
    li.onclick = () => openCanvas(n);
    ul.appendChild(li);
  }
  return names;
}

async function openCanvas(name) {
  if (state.canvas) await saveNow();
  if (maxLayer.firstChild) world.appendChild(maxLayer.firstChild);
  // Park the current canvas: detach its panels but keep terminals running.
  if (state.canvas) {
    for (const p of state.panels.values()) p.el.remove();
    canvasCache.set(state.canvas, { panels: state.panels, view: state.view });
  }
  state.canvas = name;
  try { localStorage.setItem('lastCanvas', name); } catch {}
  const cached = canvasCache.get(name);
  if (cached) {
    state.panels = cached.panels; state.view = cached.view;
    applyView();
    for (const p of state.panels.values()) { world.appendChild(p.el); p.term && requestAnimationFrame(() => { try { p.fit.fit(); } catch {} }); }
  } else {
    state.panels = new Map();
    const raw = await api.read(`canvases/${name}.json`);
    const data = raw ? JSON.parse(raw) : { view: { x: 0, y: 0, z: 1 }, panels: [] };
    state.view = data.view || { x: 0, y: 0, z: 1 };
    applyView();
    for (const m of data.panels) await addPanel(m);
    if (!raw) await api.write(`canvases/${name}.json`, JSON.stringify({ view: state.view, panels: [] }));
  }
  $('#canvasName').textContent = name;
  refreshCanvasList();
  refreshRunning();
}

// ---------------- view: pan & zoom ----------------
function applyView() {
  const { x, y, z } = state.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  viewport.style.backgroundPosition = `${x}px ${y}px`;
  viewport.style.backgroundSize = `${24 * z}px ${24 * z}px`;
  $('#zoomLabel').textContent = Math.round(z * 100) + '%';
}
function zoomAt(factor, cx, cy) {
  const v = state.view;
  const z = Math.min(2.5, Math.max(0.2, v.z * factor));
  v.x = cx - ((cx - v.x) * z) / v.z;
  v.y = cy - ((cy - v.y) * z) / v.z;
  v.z = z;
  applyView(); saveCanvas();
}
function screenToWorld(sx, sy) {
  const r = viewport.getBoundingClientRect();
  return { x: (sx - r.left - state.view.x) / state.view.z, y: (sy - r.top - state.view.y) / state.view.z };
}
function centerSpot(w, h, offsetX = 0) {
  const r = viewport.getBoundingClientRect();
  const c = screenToWorld(r.left + r.width / 2, r.top + r.height / 2);
  const base = { x: Math.round(c.x - w / 2 + offsetX), y: Math.round(c.y - h / 2) };
  // Find the nearest free spot (spiral outwards) so new panels don't land on top of existing ones.
  const gap = 24, boxes = [...state.panels.values()].map((p) => p.model);
  const free = (x, y) => boxes.every((b) => x + w + gap <= b.x || b.x + b.w + gap <= x || y + h + gap <= b.y || b.y + b.h + gap <= y);
  if (free(base.x, base.y)) return base;
  const step = 60;
  for (let ring = 1; ring < 40; ring++) {
    let best = null;
    for (let i = -ring; i <= ring; i++) for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) {
      const x = base.x + dx * step, y = base.y + dy * step;
      if (!free(x, y)) continue;
      const d = Math.hypot(dx * 1.6, dy);  // prefer sideways (screens are wide)
      if (!best || d < best.d) best = { x, y, d };
    }
    if (best) return { x: best.x, y: best.y };
  }
  return base;
}

viewport.addEventListener('mousedown', (e) => {
  if (e.target !== viewport && e.target !== world) return;
  if (e.button !== 0 && e.button !== 1) return;
  e.preventDefault();
  document.querySelectorAll('.panel.focused').forEach((p) => p.classList.remove('focused'));
  const sx = e.clientX, sy = e.clientY, ox = state.view.x, oy = state.view.y;
  viewport.classList.add('panning');
  const move = (ev) => { state.view.x = ox + ev.clientX - sx; state.view.y = oy + ev.clientY - sy; applyView(); };
  const up = () => { viewport.classList.remove('panning'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveCanvas(); };
  addEventListener('mousemove', move); addEventListener('mouseup', up);
});
viewport.addEventListener('wheel', (e) => {
  const inBody = e.target.closest && e.target.closest('.panel-body');
  if (inBody && !e.ctrlKey) return; // let terminals/notes scroll themselves
  e.preventDefault();
  const r = viewport.getBoundingClientRect();
  if (e.ctrlKey) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  else { state.view.x -= e.deltaX; state.view.y -= e.deltaY; applyView(); saveCanvas(); }
}, { passive: false });
viewport.addEventListener('dblclick', (e) => {
  if (e.target !== viewport && e.target !== world) return;
  const p = screenToWorld(e.clientX, e.clientY);
  createNote(Math.round(p.x), Math.round(p.y));
});
$('#zoomIn').onclick = () => { const r = viewport.getBoundingClientRect(); zoomAt(1.2, r.width / 2, r.height / 2); };
$('#zoomOut').onclick = () => { const r = viewport.getBoundingClientRect(); zoomAt(1 / 1.2, r.width / 2, r.height / 2); };
$('#zoomReset').onclick = () => { state.view = { x: 0, y: 0, z: 1 }; applyView(); saveCanvas(); };

// ---------------- panel frame ----------------
async function addPanel(model, opts = {}) {
  const el = document.createElement('div');
  el.className = 'panel';
  el.dataset.kind = model.kind;
  if (model.agent) { el.dataset.agent = model.agent; el.style.setProperty('--kind', AGENT_COLORS[model.agent] || 'var(--shell)'); }
  if (model.assistant) el.classList.add('assistant');
  el.innerHTML = `
    <div class="panel-head">
      <span class="dot"></span><span class="title"></span><span class="sub"></span>
      <span class="actions"></span>
    </div>
    <div class="panel-body"></div>
    <div class="resize"></div>`;
  el.querySelector('.title').textContent = model.title;
  world.appendChild(el);
  const p = { model, el, body: el.querySelector('.panel-body'), actions: el.querySelector('.actions'), canvas: state.canvas };
  state.panels.set(model.id, p);
  allPanels.set(model.id, p);
  place(p);
  wireFrame(p);
  if (model.kind === 'agent') mountAgent(p, opts.prompt);
  if (model.kind === 'note') await mountNote(p, opts.edit);
  if (model.kind === 'card') await mountCard(p);
  if (PANEL_KINDS[model.kind]) await PANEL_KINDS[model.kind].mount(p, opts);
  addAction(p, '⤢', 'Maximize (Esc to restore)', () => toggleMax(p));
  addAction(p, '✕', 'Close panel (files stay in the vault)', () => removePanel(model.id));
  focusPanel(p);
  saveCanvas();
  refreshRunning();
  return p;
}
function place(p) {
  const m = p.model;
  Object.assign(p.el.style, { left: m.x + 'px', top: m.y + 'px', width: m.w + 'px', height: m.h + 'px' });
}
function addAction(p, label, title, fn, first = false) {
  const b = document.createElement('button');
  b.textContent = label; b.title = title; b.onclick = (e) => { e.stopPropagation(); fn(); };
  first ? p.actions.prepend(b) : p.actions.appendChild(b);
  return b;
}
function focusPanel(p) {
  document.querySelectorAll('.panel.focused').forEach((x) => x.classList.remove('focused'));
  p.el.classList.add('focused');
  p.el.style.zIndex = ++topZ;
}
function wireFrame(p) {
  const head = p.el.querySelector('.panel-head');
  const title = p.el.querySelector('.title');
  p.el.addEventListener('mousedown', () => focusPanel(p), true);

  head.addEventListener('mousedown', (e) => {
    if (e.target.closest('button') || title.isContentEditable || p.el.parentElement === maxLayer) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ox = p.model.x, oy = p.model.y, z = state.view.z;
    const move = (ev) => { p.model.x = Math.round(ox + (ev.clientX - sx) / z); p.model.y = Math.round(oy + (ev.clientY - sy) / z); place(p); };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveCanvas(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });

  p.el.querySelector('.resize').addEventListener('mousedown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = p.model.w, oh = p.model.h, z = state.view.z;
    const move = (ev) => {
      p.model.w = Math.max(240, Math.round(ow + (ev.clientX - sx) / z));
      p.model.h = Math.max(140, Math.round(oh + (ev.clientY - sy) / z));
      place(p);
    };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveCanvas(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });

  // Double-click the title to rename.
  title.addEventListener('dblclick', () => {
    title.contentEditable = 'true'; title.focus();
    document.getSelection().selectAllChildren(title);
  });
  const finish = () => {
    title.contentEditable = 'false';
    p.model.title = title.textContent.trim() || p.model.title;
    title.textContent = p.model.title;
    saveCanvas(); refreshRunning();
  };
  title.addEventListener('blur', finish);
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } });
}
function toggleMax(p) {
  if (p.el.parentElement === maxLayer) { world.appendChild(p.el); place(p); }
  else { maxLayer.innerHTML = ''; maxLayer.appendChild(p.el); }
  p.term && requestAnimationFrame(() => p.term.focus());
}
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && maxLayer.firstChild) {
    const id = [...state.panels.values()].find((p) => p.el === maxLayer.firstChild);
    if (id) toggleMax(id);
  }
});
maxLayer.addEventListener('mousedown', (e) => { if (e.target === maxLayer) toggleMax([...state.panels.values()].find((p) => p.el === maxLayer.firstChild)); });

function removePanel(id, { silent = false } = {}) {
  const p = allPanels.get(id);
  if (!p) return;
  canvasCache.get(p.canvas)?.panels.delete(id);
  if (p.session) { api.ptyKill(p.session); sessions.delete(p.session); }
  p.resizeObs?.disconnect();
  p.term?.dispose();
  p.el.remove();
  state.panels.delete(id);
  allPanels.delete(id);
  if (!silent) { saveCanvas(); refreshRunning(); }
}

// ---------------- agent / terminal panels ----------------
function mountAgent(p, prompt) {
  const m = p.model;
  p.el.querySelector('.sub').textContent = m.cwd ? m.cwd.split(/[\\/]/).filter(Boolean).pop() : 'vault';
  p.el.querySelector('.sub').title = m.cwd || vaultDir;
  const host = document.createElement('div');
  host.className = 'term-host';
  p.body.appendChild(host);
  const term = new Terminal({
    fontFamily: 'Cascadia Code, Consolas, monospace', fontSize: 13, cursorBlink: true, allowProposedApi: true,
    scrollback: 5000, theme: { background: '#171a21', foreground: '#d7dae0', cursor: '#7aa2f7', selectionBackground: '#33467c' },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  // Ctrl+click links: localhost opens in a browser panel, everything else in your normal browser.
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, url) => {
    if (!ev.ctrlKey) return;
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/.test(url) && typeof createWeb === 'function') createWeb(url, p);
    else api.openExternal(url);
  }));
  term.open(host);
  p.term = term; p.fit = fit;
  term.onData((d) => p.session && api.ptyWrite(p.session, d));
  // Ctrl+Shift+C / Ctrl+Shift+V for copy & paste inside terminals.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true;
    if (e.code === 'KeyC') { navigator.clipboard.writeText(term.getSelection()); return false; }
    if (e.code === 'KeyV') { navigator.clipboard.readText().then((t) => p.session && api.ptyWrite(p.session, t)); return false; }
    return true;
  });
  const doFit = () => {
    if (!host.offsetWidth || !host.offsetHeight) return;
    try { fit.fit(); } catch { return; }
    p.session && api.ptyResize(p.session, term.cols, term.rows);
  };
  p.resizeObs = new ResizeObserver(() => requestAnimationFrame(doFit));
  p.resizeObs.observe(host);
  addAction(p, '↻', 'Restart', () => startSession(p), true);
  requestAnimationFrame(() => { doFit(); startSession(p, prompt); });
}
function startSession(p, prompt) {
  if (p.session) { api.ptyKill(p.session); sessions.delete(p.session); }
  p.el.classList.remove('exited');
  p.term.reset();
  p.session = p.model.id + ':' + uid();
  sessions.set(p.session, p.model.id);
  api.ptyCreate({
    id: p.session, cwd: p.model.cwd || vaultDir, cols: p.term.cols, rows: p.term.rows,
    agent: p.model.agent, command: p.model.command, prompt,
  });
  refreshRunning();
}
api.onPtyData((sid, data) => { const p = allPanels.get(sessions.get(sid)); p?.term.write(data); });
api.onPtyExit((sid, code) => {
  const p = allPanels.get(sessions.get(sid));
  sessions.delete(sid);
  if (!p || p.session !== sid) return;
  p.session = null;
  p.el.classList.add('exited');
  p.term.write(`\r\n\x1b[90m[exited with code ${code} — press ↻ to restart]\x1b[0m\r\n`);
  refreshRunning();
});

async function createAgent(preset = {}) {
  const res = preset.agent ? preset : await modal('New agent', [
    { name: 'agent', label: 'Agent', type: 'select', options: AGENTS, value: 'claude' },
    { name: 'command', label: 'Command (only for "Custom command…", e.g. aider or ollama run llama3)', type: 'text', value: '' },
    { name: 'cwd', label: 'Project folder (empty = vault)', type: 'folder', value: '' },
    { name: 'title', label: 'Title', type: 'text', value: '' },
  ]);
  if (!res) return;
  if (!AGENTS[res.agent]) return { error: 'Unknown agent: ' + res.agent };
  if (res.agent === 'custom' && !res.command) return { error: 'Custom agent needs a command' };
  const w = preset.w || 720, h = preset.h || 460;
  const pos = preset.x != null ? preset : centerSpot(w, h);
  const folderName = res.cwd ? res.cwd.split(/[\\/]/).filter(Boolean).pop() : '';
  return addPanel({
    id: uid(), kind: 'agent', agent: res.agent, cwd: res.cwd || '', command: res.command || undefined,
    assistant: preset.assistant || undefined,
    title: res.title || (res.agent === 'custom' ? res.command : AGENTS[res.agent]) + (folderName ? ' · ' + folderName : ''),
    x: pos.x, y: pos.y, w, h,
  }, { prompt: preset.prompt });
}

// ---------------- notes ----------------
async function mountNote(p, startEditing) {
  const file = p.model.file;
  const text = (await api.read(file)) ?? '';
  const ta = document.createElement('textarea');
  ta.className = 'note-edit'; ta.value = text; ta.spellcheck = false;
  ta.placeholder = '# Title\n\nWrite markdown here…';
  const view = document.createElement('div');
  view.className = 'note-view';
  p.body.append(ta, view);
  const save = debounce(() => api.write(file, ta.value), 300);
  ta.addEventListener('input', save);
  const setMode = (edit) => {
    p.editing = edit;
    ta.hidden = !edit; view.hidden = edit;
    if (!edit) view.innerHTML = marked.parse(ta.value || '*Empty note — double-click to edit*');
    else ta.focus();
    btn.textContent = edit ? '👁' : '✎';
  };
  const btn = addAction(p, '✎', 'Toggle edit / preview', () => setMode(!p.editing), true);
  view.addEventListener('dblclick', () => setMode(true));
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); setMode(false); } });
  setMode(startEditing || !text);
}
function createNote(x, y) {
  const id = uid();
  const pos = x != null ? { x, y } : centerSpot(380, 300);
  return addPanel({ id, kind: 'note', title: 'Note', file: `notes/${id}.md`, x: pos.x, y: pos.y, w: 380, h: 300 }, { edit: true });
}

// ---------------- live cards ----------------
async function mountCard(p) {
  p.el.querySelector('.sub').textContent = p.model.file.replace('cards/', '');
  addAction(p, '↻', 'Reload card', () => loadCard(p), true);
  addAction(p, '🛠', 'Ask an agent to change this card', () => editCard(p), true);
  addAction(p, '📂', 'Show file', async () => api.reveal(await api.absPath(p.model.file)), true);
  await loadCard(p);
}
async function loadCard(p) {
  p.body.innerHTML = '';
  if (!(await api.exists(p.model.file))) {
    p.body.innerHTML = `<div class="card-empty">Waiting for an agent to write<br><b>${p.model.file}</b><br><br>It appears here automatically.</div>`;
    return;
  }
  const f = document.createElement('iframe');
  f.className = 'card-frame';
  f.sandbox = 'allow-scripts allow-forms allow-modals allow-popups';
  f.src = (await api.fileUrl(p.model.file)) + '?t=' + Date.now();
  p.body.appendChild(f);
}
api.onCardChanged((rel) => {
  for (const p of state.panels.values()) if (p.model.kind === 'card' && p.model.file === rel) loadCard(p);
});

function cardPrompt(fileName, w, h, desc, editing) {
  const base = editing
    ? `Edit the existing file ${fileName} in the current directory. Requested change: ${desc}.`
    : `Create a single self-contained HTML file named ${fileName} in the current directory. What it should be: ${desc}.`;
  return base + ` It is shown as a live mini-app card inside a ${w}x${h}px panel of a desktop app and reloads whenever the file is saved.` +
    ' Rules: keep all CSS and JS inline in that one file; use a dark theme that suits a #171a21 background and fills the panel;' +
    ' it must work offline when opened from file://; wrap any localStorage use in try/catch because storage may be blocked; only create or edit that one file.';
}
async function createCard() {
  const res = await modal('New live card', [
    { name: 'name', label: 'Name', type: 'text', value: '' },
    { name: 'desc', label: 'Describe the mini-app (dashboard, tracker, tool…)', type: 'textarea', value: '' },
    { name: 'builder', label: 'Built by', type: 'select', options: builderOptions(), value: 'claude' },
  ]);
  if (!res || !res.desc.trim()) return;
  let base = slug(res.name || res.desc.split(' ').slice(0, 4).join(' ')), file = `${base}.html`, n = 2;
  while (await api.exists('cards/' + file)) file = `${base}-${n++}.html`;
  const w = 440, h = 340;
  const pos = centerSpot(w, h, 300);
  await addPanel({ id: uid(), kind: 'card', title: res.name || base, file: 'cards/' + file, x: pos.x, y: pos.y, w, h });
  await createAgent({
    agent: res.builder, cwd: await api.absPath('cards'), title: `${AGENTS[res.builder]} · building ${file}`,
    x: pos.x - 700, y: pos.y - 40, w: 680, h: 420, prompt: cardPrompt(file, w, h, res.desc, false),
  });
}
async function editCard(p) {
  const res = await modal('Change card', [
    { name: 'desc', label: 'What should change?', type: 'textarea', value: '' },
    { name: 'builder', label: 'Agent', type: 'select', options: builderOptions(), value: 'claude' },
  ]);
  if (!res || !res.desc.trim()) return;
  const fileName = p.model.file.replace('cards/', '');
  await createAgent({
    agent: res.builder, cwd: await api.absPath('cards'), title: `${AGENTS[res.builder]} · editing ${fileName}`,
    x: p.model.x - 700, y: p.model.y, w: 680, h: 420, prompt: cardPrompt(fileName, p.model.w, p.model.h, res.desc, true),
  });
}

// ---------------- sidebar: running agents ----------------
function refreshRunning() {
  const ul = $('#runningList');
  ul.innerHTML = '';
  for (const p of allPanels.values()) {
    if (p.model.kind !== 'agent') continue;
    const li = document.createElement('li');
    li.textContent = p.model.title + (p.canvas !== state.canvas ? `  · ${p.canvas}` : '');
    li.style.setProperty('--dot', p.session ? (AGENT_COLORS[p.model.agent] || 'var(--shell)') : 'transparent');
    li.title = p.session ? 'Running' : 'Exited';
    li.onclick = async () => { if (p.canvas !== state.canvas) await openCanvas(p.canvas); panTo(p); };
    ul.appendChild(li);
  }
  if (!ul.children.length) ul.innerHTML = '<li style="color:var(--muted);cursor:default">No agents</li>';
}

// ---------------- modal ----------------
function modal(title, fields) {
  return new Promise((resolve) => {
    const box = $('#modal'), form = $('#modalForm');
    form.innerHTML = `<h3></h3>`;
    form.querySelector('h3').textContent = title;
    for (const f of fields) {
      if (f.type === 'info') { const d = document.createElement('div'); d.className = 'info'; d.textContent = f.label; form.appendChild(d); continue; }
      const label = document.createElement('label');
      label.textContent = f.label;
      let input;
      if (f.type === 'select') {
        input = document.createElement('select');
        for (const [v, t] of Object.entries(f.options)) input.add(new Option(t, v, false, v === f.value));
      } else if (f.type === 'textarea') {
        input = document.createElement('textarea');
      } else {
        input = document.createElement('input'); input.type = 'text';
      }
      input.name = f.name;
      if (f.type !== 'select') input.value = f.value || '';
      if (f.type === 'folder') {
        const row = document.createElement('div'); row.className = 'row';
        const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Browse…';
        b.onclick = async () => { const d = await api.pickFolder(); if (d) input.value = d; };
        row.append(input, b); label.appendChild(row);
      } else label.appendChild(input);
      form.appendChild(label);
    }
    const btns = document.createElement('div'); btns.className = 'btns';
    btns.innerHTML = `<button type="button" class="cancel">Cancel</button><button type="submit" class="primary">${fields.every((f) => f.type === 'info') ? 'OK' : 'Create'}</button>`;
    form.appendChild(btns);
    const close = (v) => { box.hidden = true; form.onsubmit = null; removeEventListener('keydown', esc, true); resolve(v); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    addEventListener('keydown', esc, true);
    btns.querySelector('.cancel').onclick = () => close(null);
    form.onsubmit = (e) => { e.preventDefault(); close(Object.fromEntries(new FormData(form))); };
    box.hidden = false;
    form.querySelector('input, textarea, select')?.focus();
  });
}

// ---------------- assistant ----------------
async function openAssistant(choose = false) {
  const existing = [...state.panels.values()].find((p) => p.model.assistant);
  if (existing && !choose) { panTo(existing); return existing; }
  let agent = null;
  try { agent = localStorage.getItem('assistantAgent'); } catch {}
  if (!agent || choose) {
    const res = await modal('Assistant', [
      { name: 'agent', label: 'Which AI runs the assistant?', type: 'select', options: builderOptions(), value: agent || 'claude' },
    ]);
    if (!res) return;
    agent = res.agent;
    try { localStorage.setItem('assistantAgent', agent); } catch {}
  }
  const r = viewport.getBoundingClientRect();
  const tl = screenToWorld(r.left + 30, r.top + 70);
  return createAgent({
    agent, cwd: await api.assistantDir(), title: '✦ Assistant', assistant: true,
    x: Math.round(tl.x), y: Math.round(tl.y), w: 640, h: 520,
  });
}
function panTo(p) {
  const r = viewport.getBoundingClientRect(), m = p.model, z = state.view.z;
  state.view.x = r.width / 2 - (m.x + m.w / 2) * z;
  state.view.y = r.height / 2 - (m.y + m.h / 2) * z;
  applyView(); saveCanvas(); focusPanel(p); p.term?.focus();
}

// ---------------- deck bridge ops (run by agents via the `deck` CLI) ----------------
const opPanel = (id) => {
  const p = allPanels.get(id);
  if (!p) throw new Error('No panel with id ' + id + ' (run deck status)');
  return p;
};
const DECK_OPS = {
  async status() {
    const act = await api.ptyActivity();
    const now = Date.now();
    const panels = [...allPanels.values()].map(({ model: m, session, canvas }) => ({
      id: m.id, kind: m.kind, canvas, agent: m.agent, title: m.title, cwd: m.cwd || undefined, file: m.file,
      running: m.kind === 'agent' ? !!session : undefined,
      busy: m.kind === 'agent' && session ? now - (act[session] || 0) < 4000 : undefined,
      x: m.x, y: m.y, w: m.w, h: m.h,
    }));
    return { canvas: state.canvas, panels };
  },
  agents: () => ({ list: Object.entries(AGENTS).filter(([k]) => k !== 'custom').map(([id, name]) => `${id.padEnd(12)} ${name}`) }),
  async spawn(o, caller) {
    const callerPanel = caller && state.panels.get(caller);
    const near = callerPanel ? { x: callerPanel.model.x + callerPanel.model.w + 40 + Math.floor(Math.random() * 60), y: callerPanel.model.y + Math.floor(Math.random() * 60) } : {};
    const p = await createAgent({
      agent: o.agent || 'claude', cwd: o.cwd && o.cwd !== true ? String(o.cwd) : '', title: o.title, prompt: o.prompt === true ? undefined : o.prompt,
      command: o.command, x: o.x ?? near.x, y: o.y ?? near.y, w: o.w, h: o.h,
    });
    if (p?.error) throw new Error(p.error);
    return { id: p.model.id, title: p.model.title };
  },
  async send(o) {
    const p = opPanel(o.id);
    if (!p.session) throw new Error('Agent has exited');
    await api.ptySend(p.session, String(o.text ?? ''));
    return { sent: true };
  },
  async read(o) {
    const p = opPanel(o.id);
    if (!p.session) throw new Error('Agent has exited');
    return { text: await api.ptyTail(p.session, o.lines || 60) };
  },
  close(o) { opPanel(o.id); removePanel(o.id); return { closed: o.id }; },
  async note(o) {
    const p = await createNote(o.x, o.y);
    p.model.title = o.title || 'Note';
    p.el.querySelector('.title').textContent = p.model.title;
    const text = typeof o.text === 'string' ? o.text.replace(/\\n/g, '\n') : `# ${p.model.title}\n`;
    await api.write(p.model.file, text);
    p.body.innerHTML = ''; p.actions.querySelector('[title^="Toggle"]')?.remove();
    await mountNote(p, false);
    saveCanvas();
    return { id: p.model.id, file: await api.absPath(p.model.file) };
  },
  async card(o, caller) {
    const name = o.name && o.name !== true ? String(o.name) : 'Card';
    let base = slug(name), file = `${base}.html`, n = 2;
    while (await api.exists('cards/' + file)) file = `${base}-${n++}.html`;
    const w = o.w || 440, h = o.h || 340;
    const cp = caller && state.panels.get(caller);
    const pos = o.x != null ? { x: o.x, y: o.y } : cp ? { x: cp.model.x + cp.model.w + 40, y: cp.model.y } : centerSpot(w, h);
    const p = await addPanel({ id: uid(), kind: 'card', title: name, file: 'cards/' + file, x: pos.x, y: pos.y, w, h });
    return { id: p.model.id, path: await api.absPath('cards/' + file), text: await api.absPath('cards/' + file) };
  },
  place(o) {
    const p = opPanel(o.id);
    for (const k of ['x', 'y', 'w', 'h']) if (typeof o[k] === 'number') p.model[k] = o[k];
    place(p); saveCanvas();
    return { id: o.id };
  },
  async focus(o) { const p = opPanel(o.id); if (p.canvas !== state.canvas) await openCanvas(p.canvas); panTo(p); return { id: o.id }; },
  async canvases() { return { list: await api.canvasList() }; },
  async canvas(o) {
    const name = String(o.name || '').replace(/[\\/:*?"<>|]/g, '-').trim();
    if (!name) throw new Error('Canvas name required');
    await openCanvas(name);
    return { canvas: name };
  },
  vault: () => ({ text: vaultDir }),
};
api.onDeckOp(async (reqId, op, caller) => {
  try {
    const fn = DECK_OPS[op.op];
    if (!fn) throw new Error(`Unknown command "${op.op}". Run deck --help`);
    api.deckResult(reqId, { ok: true, ...(await fn(op, caller)) });
  } catch (e) {
    api.deckResult(reqId, { ok: false, error: e.message || String(e) });
  }
});

// ---------------- toolbar & boot ----------------
document.querySelectorAll('[data-add]').forEach((b) => b.onclick = (e) => ({ agent: () => createAgent(), note: () => createNote(), card: createCard, sketch: () => createSketch(), web: () => createWeb(), assistant: () => openAssistant(e.shiftKey) })[b.dataset.add]());
$('#newCanvas').onclick = async () => {
  const res = await modal('New canvas', [{ name: 'name', label: 'Name', type: 'text', value: '' }]);
  if (res && res.name.trim()) openCanvas(res.name.trim().replace(/[\\/:*?"<>|]/g, '-'));
};
$('#changeVault').onclick = async () => {
  await saveNow();
  const v = await api.vaultChoose();
  if (v) {
    for (const id of [...allPanels.keys()]) removePanel(id, { silent: true });
    state.panels = new Map(); canvasCache.clear(); state.canvas = null;
    boot();
  }
};
$('#vaultPath').onclick = () => api.reveal(vaultDir);

// ---------------- updates ----------------
function showUpdate(s) {
  const msg = {
    dev: 'Updates work in the installed app',
    checking: 'Checking…',
    latest: 'Up to date',
    downloading: `Downloading v${s.version} ${s.percent ?? 0}%`,
    ready: `v${s.version} ready`,
    error: 'Update check failed: ' + (s.message || ''),
  }[s.status] || '';
  $('#updateMsg').textContent = msg;
  if (s.status === 'ready') {
    $('#updateBannerText').textContent = `CanvasDeck v${s.version} is ready.`;
    $('#updateBanner').hidden = false;
  }
}
api.onUpdate(showUpdate);
$('#checkUpdate').onclick = (e) => { e.preventDefault(); api.updateCheck(); };
$('#restartUpdate').onclick = async () => { await saveNow(); api.updateInstall(); };
$('#laterUpdate').onclick = () => { $('#updateBanner').hidden = true; };
api.version().then((v) => { $('#version').textContent = 'v' + v; });
api.updateGet().then(showUpdate);

async function boot() {
  const list = await api.agentsList();
  AGENTS = Object.fromEntries(list.map((a) => [a.id, a.name]));
  AGENT_COLORS = Object.fromEntries(list.map((a) => [a.id, a.color]));
  vaultDir = await api.vaultGet();
  $('#vaultPath').textContent = vaultDir;
  const names = await refreshCanvasList();
  let last = null;
  try { last = localStorage.getItem('lastCanvas'); } catch {}
  await openCanvas(names.includes(last) ? last : names[0] || 'Main');
}
// boot() is called from palette.js, the last script, so every panel type is registered first.
