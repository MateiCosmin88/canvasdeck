/* Command palette (Ctrl+K) and global keyboard shortcuts. Loaded last: also boots the app. */
const COMMANDS = [
  { name: 'New agent…', key: 'Ctrl+N', run: () => createAgent() },
  { name: 'Open assistant', key: 'Ctrl+Shift+A', run: () => openAssistant() },
  { name: 'Change assistant AI…', run: () => openAssistant(true) },
  { name: 'New note', run: () => createNote() },
  { name: 'New live card…', run: () => createCard() },
  { name: 'New sketch', run: () => createSketch() },
  { name: 'New browser panel', key: 'Ctrl+Shift+B', run: () => createWeb() },
  { name: 'New canvas…', run: () => document.getElementById('newCanvas').click() },
  { name: 'Voice typing (hold to talk)', key: 'Ctrl+Shift+Space', run: () => voiceStart() },
  { name: 'Toggle sidebar', key: 'Ctrl+B', run: () => toggleSidebar() },
  { name: 'Next agent', key: 'F6', run: () => cycleAgent(1) },
  { name: 'Previous agent', key: 'Shift+F6', run: () => cycleAgent(-1) },
  { name: 'Zoom in', key: 'Ctrl+=', run: () => document.getElementById('zoomIn').click() },
  { name: 'Zoom out', key: 'Ctrl+-', run: () => document.getElementById('zoomOut').click() },
  { name: 'Reset zoom', key: 'Ctrl+0', run: () => document.getElementById('zoomReset').click() },
  { name: 'Close focused panel', key: 'Delete', run: () => { const p = focusedPanel(); p && removePanel(p.model.id); } },
  { name: 'Open vault folder', run: () => api.reveal(vaultDir) },
  { name: 'Check for updates', run: () => api.updateCheck() },
  { name: 'Keyboard shortcuts', run: () => showShortcuts() },
];

function focusedPanel() {
  const el = document.querySelector('.panel.focused');
  return el && [...allPanels.values()].find((p) => p.el === el);
}
function toggleSidebar() {
  document.body.classList.toggle('no-sidebar');
  try { localStorage.setItem('sidebar', document.body.classList.contains('no-sidebar') ? 'off' : 'on'); } catch {}
}
function cycleAgent(dir) {
  const agents = [...state.panels.values()].filter((p) => p.model.kind === 'agent');
  if (!agents.length) return;
  const cur = agents.indexOf(focusedPanel());
  const next = agents[(cur + dir + agents.length) % agents.length];
  panTo(next);
}
function showShortcuts() {
  modal('Keyboard shortcuts', COMMANDS.filter((c) => c.key).map((c) => ({ name: c.name, label: `${c.key}  —  ${c.name}`, type: 'info' }))
    .concat([{ name: 'x', label: 'Ctrl+click a link in a terminal — opens it (localhost in a browser panel)', type: 'info' },
             { name: 'y', label: 'Ctrl+scroll — zoom canvas · drag empty space — pan · Esc — leave full screen', type: 'info' }]));
}

// ---- fuzzy match: all query chars in order; bonus for word starts / consecutive ----
function fuzzy(q, s) {
  if (!q) return 1;
  q = q.toLowerCase(); const t = s.toLowerCase();
  let score = 0, j = 0, prev = -2;
  for (let i = 0; i < t.length && j < q.length; i++) {
    if (t[i] === q[j]) { score += (i === prev + 1 ? 3 : 1) + (i === 0 || /[\s\-_/·.]/.test(t[i - 1]) ? 2 : 0); prev = i; j++; }
  }
  return j === q.length ? score / (1 + t.length * 0.01) : 0;
}

const pal = { el: null, input: null, list: null, items: [], sel: 0 };
async function openPalette() {
  if (!pal.el) {
    pal.el = document.createElement('div');
    pal.el.id = 'palette';
    pal.el.innerHTML = '<div class="pal-box"><input class="pal-input" placeholder="Search canvases, panels, files, commands…" spellcheck="false"><ul class="pal-list"></ul></div>';
    document.body.appendChild(pal.el);
    pal.input = pal.el.querySelector('input');
    pal.list = pal.el.querySelector('ul');
    pal.input.addEventListener('input', () => { pal.sel = 0; renderPalette(); });
    pal.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); pal.sel = Math.min(pal.sel + 1, pal.shown.length - 1); renderPalette(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); pal.sel = Math.max(pal.sel - 1, 0); renderPalette(); }
      else if (e.key === 'Enter') { e.preventDefault(); runPalette(pal.shown[pal.sel]); }
      else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    });
    pal.el.addEventListener('mousedown', (e) => { if (e.target === pal.el) closePalette(); });
  }
  const canvases = await api.canvasList();
  pal.items = [
    ...COMMANDS.map((c) => ({ kind: 'Command', label: c.name, hint: c.key || '', run: c.run })),
    ...[...allPanels.values()].map((p) => ({
      kind: p.model.kind === 'agent' ? (AGENTS[p.model.agent] || 'Agent') : p.model.kind[0].toUpperCase() + p.model.kind.slice(1),
      label: p.model.title, hint: p.canvas !== state.canvas ? p.canvas : '',
      run: async () => { if (p.canvas !== state.canvas) await openCanvas(p.canvas); panTo(p); },
    })),
    ...canvases.map((c) => ({ kind: 'Canvas', label: c, hint: c === state.canvas ? 'current' : '', run: () => openCanvas(c) })),
    ...vaultFiles.map((f) => ({ kind: 'File', label: f, hint: '', run: () => openVaultFile(f) })),
  ];
  pal.sel = 0; pal.input.value = '';
  pal.el.hidden = false;
  renderPalette();
  pal.input.focus();
}
function renderPalette() {
  const q = pal.input.value.trim();
  pal.shown = pal.items.map((it) => ({ it, s: fuzzy(q, it.label) + (q ? 0 : it.kind === 'Command' ? 0.5 : 0) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.it);
  pal.list.innerHTML = '';
  pal.shown.forEach((it, i) => {
    const li = document.createElement('li');
    li.className = i === pal.sel ? 'sel' : '';
    li.innerHTML = '<span class="pal-kind"></span><span class="pal-label"></span><span class="pal-hint"></span>';
    li.children[0].textContent = it.kind; li.children[1].textContent = it.label; li.children[2].textContent = it.hint;
    li.onmousemove = () => { if (pal.sel !== i) { pal.sel = i; renderPalette(); } };
    li.onclick = () => runPalette(it);
    pal.list.appendChild(li);
  });
  pal.list.children[pal.sel]?.scrollIntoView({ block: 'nearest' });
}
function closePalette() { if (pal.el) pal.el.hidden = true; }
function runPalette(it) { if (!it) return; closePalette(); it.run(); }

// ---- global shortcuts ----
const inTextBox = (e) => {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.closest?.('.xterm') || t.tagName === 'WEBVIEW');
};
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  // Always available, even inside terminals:
  if (e.ctrlKey && !e.shiftKey && k === 'k') { e.preventDefault(); e.stopPropagation(); pal.el && !pal.el.hidden ? closePalette() : openPalette(); return; }
  if (e.ctrlKey && e.shiftKey && k === 'a') { e.preventDefault(); e.stopPropagation(); openAssistant(); return; }
  if (e.ctrlKey && e.shiftKey && k === 'b') { e.preventDefault(); e.stopPropagation(); createWeb(); return; }
  if (e.key === 'F6') { e.preventDefault(); cycleAgent(e.shiftKey ? -1 : 1); return; }
  if (!document.getElementById('modal').hidden || (pal.el && !pal.el.hidden)) return;
  if (inTextBox(e)) return;
  // Canvas-level shortcuts (not while typing in a terminal/note/input):
  if (e.ctrlKey && k === 'n') { e.preventDefault(); createAgent(); }
  else if (e.ctrlKey && k === 'b') { e.preventDefault(); toggleSidebar(); }
  else if (e.ctrlKey && (k === '=' || k === '+')) { e.preventDefault(); document.getElementById('zoomIn').click(); }
  else if (e.ctrlKey && k === '-') { e.preventDefault(); document.getElementById('zoomOut').click(); }
  else if (e.ctrlKey && k === '0') { e.preventDefault(); document.getElementById('zoomReset').click(); }
  else if (k === 'delete' && !e.ctrlKey) { const p = focusedPanel(); if (p && !p.el.querySelector('.sk-wrap:focus')) { e.preventDefault(); removePanel(p.model.id); } }
}, true);

try { if (localStorage.getItem('sidebar') === 'off') document.body.classList.add('no-sidebar'); } catch {}
document.getElementById('openPalette').onclick = () => openPalette();
document.getElementById('micBtn').onclick = () => (voice.rec ? voiceStop() : voiceStart());

boot().then(refreshFiles);
