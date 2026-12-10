/* Sketch panels: quick drawings stored as plain JSON (one shape per line) + a PNG preview agents can read. */
const SK_COLORS = ['#e6e6e6', '#f7768e', '#ff9e64', '#e0af68', '#9ece6a', '#7aa2f7', '#bb9af7'];
const SK_WIDTHS = [2, 4, 8];
const SK_TOOLS = [['select', '⬚', 'V'], ['pen', '✎', 'P'], ['line', '╱', 'L'], ['arrow', '➚', 'A'], ['rect', '▭', 'R'], ['ellipse', '◯', 'O'], ['text', 'T', 'T'], ['eraser', '⌫', 'E']];
const SK_BG = '#1b1f27';

function skBounds(s) {
  if (s.t === 'pen') {
    const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1]);
    return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
  }
  if (s.t === 'text') {
    const h = s.size * 1.3, w = Math.max(10, s.text.length * s.size * 0.58);
    return { x1: s.x, y1: s.y - s.size, x2: s.x + w, y2: s.y - s.size + h };
  }
  return { x1: Math.min(s.x1, s.x2), y1: Math.min(s.y1, s.y2), x2: Math.max(s.x1, s.x2), y2: Math.max(s.y1, s.y2) };
}
function skHit(s, x, y, pad = 6) {
  if (s.t === 'pen') return s.pts.some((p) => Math.hypot(p[0] - x, p[1] - y) < pad + s.w);
  const b = skBounds(s);
  return x >= b.x1 - pad && x <= b.x2 + pad && y >= b.y1 - pad && y <= b.y2 + pad;
}
function skMove(s, dx, dy) {
  if (s.t === 'pen') s.pts = s.pts.map(([x, y]) => [x + dx, y + dy]);
  else if (s.t === 'text') { s.x += dx; s.y += dy; }
  else { s.x1 += dx; s.x2 += dx; s.y1 += dy; s.y2 += dy; }
}
function skDraw(ctx, s, selected) {
  ctx.strokeStyle = ctx.fillStyle = s.c;
  ctx.lineWidth = s.w; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  if (s.t === 'pen') {
    const p = s.pts;
    ctx.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length - 1; i++) { // smooth with midpoints
      const mx = (p[i][0] + p[i + 1][0]) / 2, my = (p[i][1] + p[i + 1][1]) / 2;
      ctx.quadraticCurveTo(p[i][0], p[i][1], mx, my);
    }
    if (p.length > 1) ctx.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
    ctx.stroke();
  } else if (s.t === 'line' || s.t === 'arrow') {
    ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    if (s.t === 'arrow') {
      const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1), L = 10 + s.w * 2;
      ctx.beginPath();
      ctx.moveTo(s.x2, s.y2); ctx.lineTo(s.x2 - L * Math.cos(a - 0.45), s.y2 - L * Math.sin(a - 0.45));
      ctx.moveTo(s.x2, s.y2); ctx.lineTo(s.x2 - L * Math.cos(a + 0.45), s.y2 - L * Math.sin(a + 0.45));
      ctx.stroke();
    }
  } else if (s.t === 'rect') {
    ctx.strokeRect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1));
  } else if (s.t === 'ellipse') {
    ctx.ellipse((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2, Math.abs(s.x2 - s.x1) / 2, Math.abs(s.y2 - s.y1) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.t === 'text') {
    ctx.font = `${s.size}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(s.text, s.x, s.y);
  }
  if (selected) {
    const b = skBounds(s);
    ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = '#7aa2f7'; ctx.lineWidth = 1;
    ctx.strokeRect(b.x1 - 4, b.y1 - 4, b.x2 - b.x1 + 8, b.y2 - b.y1 + 8); ctx.restore();
  }
}

PANEL_KINDS.sketch = {
  async mount(p) {
    const m = p.model;
    p.el.querySelector('.sub').textContent = m.file.split('/').pop();
    const raw = (await api.read(m.file)) || '';
    let shapes = [];
    let unreadable = false;
    try { shapes = raw.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { unreadable = true; }
    const st = { tool: 'pen', color: SK_COLORS[0], width: SK_WIDTHS[1], sel: null, undo: [], redo: [] };

    const bar = document.createElement('div');
    bar.className = 'sk-bar';
    bar.innerHTML =
      SK_TOOLS.map(([t, icon, key]) => `<button data-tool="${t}" title="${t} (${key})">${icon}</button>`).join('') +
      '<span class="sk-sep"></span>' +
      SK_COLORS.map((c) => `<button data-color="${c}" class="sk-color" style="--c:${c}"></button>`).join('') +
      '<span class="sk-sep"></span>' +
      SK_WIDTHS.map((w) => `<button data-width="${w}" title="width ${w}"><i style="height:${w}px"></i></button>`).join('') +
      '<span class="sk-sep"></span><button data-a="undo" title="Undo (Ctrl+Z)">↶</button><button data-a="redo" title="Redo (Ctrl+Y)">↷</button>' +
      '<button data-a="clear" title="Clear">🗑</button><button data-a="copy" title="Copy PNG to clipboard">📋</button>' +
      '<button data-a="send" title="Send to an agent">➜ Agent</button>';
    const wrap = document.createElement('div');
    wrap.className = 'sk-wrap';
    wrap.tabIndex = 0;
    const cv = document.createElement('canvas');
    wrap.appendChild(cv);
    p.body.append(bar, wrap);
    if (unreadable) { wrap.innerHTML = '<div class="card-empty">This .sketch file isn\'t readable — left unchanged.</div>'; return; }
    const ctx = cv.getContext('2d');

    const render = (preview) => {
      const dpr = devicePixelRatio || 1;
      const W = wrap.clientWidth, H = wrap.clientHeight;
      if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = SK_BG; ctx.fillRect(0, 0, W, H);
      for (const s of shapes) skDraw(ctx, s, s === st.sel);
      if (preview) skDraw(ctx, preview, false);
    };
    const syncBar = () => {
      bar.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === st.tool));
      bar.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === st.color));
      bar.querySelectorAll('[data-width]').forEach((b) => b.classList.toggle('on', +b.dataset.width === st.width));
      wrap.style.cursor = st.tool === 'select' ? 'default' : st.tool === 'text' ? 'text' : 'crosshair';
    };
    const pngBase64 = () => {
      // Export at 1x, cropped to the drawing (+margin) so agents get a tight picture.
      const all = shapes.map(skBounds);
      const b = all.length ? { x1: Math.min(...all.map((q) => q.x1)) - 20, y1: Math.min(...all.map((q) => q.y1)) - 20, x2: Math.max(...all.map((q) => q.x2)) + 20, y2: Math.max(...all.map((q) => q.y2)) + 20 } : { x1: 0, y1: 0, x2: 200, y2: 120 };
      const c = document.createElement('canvas');
      c.width = Math.max(50, Math.ceil(b.x2 - b.x1)); c.height = Math.max(50, Math.ceil(b.y2 - b.y1));
      const x = c.getContext('2d');
      x.fillStyle = SK_BG; x.fillRect(0, 0, c.width, c.height);
      x.translate(-b.x1, -b.y1);
      for (const s of shapes) skDraw(x, s, false);
      return { b64: c.toDataURL('image/png').split(',')[1], canvas: c };
    };
    const save = debounce(async () => {
      await api.write(m.file, shapes.map((s) => JSON.stringify(s)).join('\n') + '\n');
      await api.writeBase64(m.file + '.png', pngBase64().b64);
    }, 500);
    const commit = () => { st.redo = []; save(); render(); };
    const snapshot = () => { st.undo.push(JSON.stringify(shapes)); if (st.undo.length > 200) st.undo.shift(); };
    p.sketchPng = async () => { await api.write(m.file, shapes.map((s) => JSON.stringify(s)).join('\n') + '\n'); return api.writeBase64(m.file + '.png', pngBase64().b64); };

    const pos = (e) => {
      const r = cv.getBoundingClientRect();
      const k = r.width / cv.clientWidth || 1; // canvas zoom
      return [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
    };
    let drag = null;
    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); wrap.focus();
      const [x, y] = pos(e);
      const t = st.tool;
      if (t === 'select') {
        st.sel = [...shapes].reverse().find((s) => skHit(s, x, y)) || null;
        if (st.sel) { snapshot(); drag = { t: 'move', x, y }; }
        render(); return;
      }
      if (t === 'eraser') { snapshot(); drag = { t: 'erase' }; eraseAt(x, y); return; }
      if (t === 'text') { addText(x, y); return; }
      snapshot();
      drag = t === 'pen' ? { t, shape: { t: 'pen', c: st.color, w: st.width, pts: [[x, y]] } }
        : { t, shape: { t, c: st.color, w: st.width, x1: x, y1: y, x2: x, y2: y } };
    });
    const eraseAt = (x, y) => {
      const n = shapes.length;
      shapes = shapes.filter((s) => !skHit(s, x, y, 8));
      if (shapes.length !== n) render();
    };
    addEventListener('mousemove', (e) => {
      if (!drag) return;
      let [x, y] = pos(e);
      if (drag.t === 'move') { skMove(st.sel, x - drag.x, y - drag.y); drag.x = x; drag.y = y; render(); return; }
      if (drag.t === 'erase') { eraseAt(x, y); return; }
      const s = drag.shape;
      if (s.t === 'pen') { s.pts.push([x, y]); render(s); return; }
      if (e.shiftKey) {
        const dx = x - s.x1, dy = y - s.y1;
        if (s.t === 'rect' || s.t === 'ellipse') { const d = Math.max(Math.abs(dx), Math.abs(dy)); x = s.x1 + Math.sign(dx || 1) * d; y = s.y1 + Math.sign(dy || 1) * d; }
        else { const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), L = Math.hypot(dx, dy); x = s.x1 + L * Math.cos(a); y = s.y1 + L * Math.sin(a); }
      }
      s.x2 = x; s.y2 = y; render(s);
    });
    addEventListener('mouseup', () => {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.shape) {
        const s = d.shape, b = skBounds(s);
        if (s.t === 'pen' ? s.pts.length > 1 : (b.x2 - b.x1) + (b.y2 - b.y1) > 3) shapes.push(s);
        else st.undo.pop();
      }
      commit();
    });
    const addText = (x, y) => {
      const inp = document.createElement('input');
      inp.className = 'sk-text';
      const size = 12 + st.width * 3;
      Object.assign(inp.style, { left: x + 'px', top: (y - size) + 'px', color: st.color, fontSize: size + 'px' });
      wrap.appendChild(inp);
      setTimeout(() => inp.focus(), 0);
      let done = false;
      const finish = (keep) => {
        if (done) return; done = true;
        if (keep && inp.value.trim()) { snapshot(); shapes.push({ t: 'text', c: st.color, w: 1, size, x, y, text: inp.value }); commit(); }
        inp.remove(); wrap.focus();
      };
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
      inp.addEventListener('blur', () => finish(true));
      inp.addEventListener('mousedown', (e) => e.stopPropagation());
    };
    const undo = () => { if (!st.undo.length) return; st.redo.push(JSON.stringify(shapes)); shapes = JSON.parse(st.undo.pop()); st.sel = null; save(); render(); };
    const redo = () => { if (!st.redo.length) return; st.undo.push(JSON.stringify(shapes)); shapes = JSON.parse(st.redo.pop()); st.sel = null; save(); render(); };
    wrap.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (e.ctrlKey && k === 'y') { e.preventDefault(); redo(); return; }
      if (e.ctrlKey && k === 'a') { e.preventDefault(); return; }
      if ((k === 'delete' || k === 'backspace') && st.sel) { snapshot(); shapes = shapes.filter((s) => s !== st.sel); st.sel = null; commit(); return; }
      if (st.sel && k.startsWith('arrow')) {
        e.preventDefault(); const d = e.shiftKey ? 10 : 1;
        skMove(st.sel, k === 'arrowleft' ? -d : k === 'arrowright' ? d : 0, k === 'arrowup' ? -d : k === 'arrowdown' ? d : 0);
        save(); render(); return;
      }
      if (e.ctrlKey || e.altKey) return;
      const tool = SK_TOOLS.find(([, , key]) => key.toLowerCase() === k);
      if (tool) { st.tool = tool[0]; st.sel = null; syncBar(); render(); }
    });
    bar.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tool) { st.tool = b.dataset.tool; st.sel = null; }
      if (b.dataset.color) { st.color = b.dataset.color; if (st.sel) { snapshot(); st.sel.c = st.color; commit(); } }
      if (b.dataset.width) { st.width = +b.dataset.width; if (st.sel && st.sel.t !== 'text') { snapshot(); st.sel.w = st.width; commit(); } }
      const a = b.dataset.a;
      if (a === 'undo') undo();
      if (a === 'redo') redo();
      if (a === 'clear' && shapes.length) { snapshot(); shapes = []; st.sel = null; commit(); }
      if (a === 'copy') {
        const { canvas } = pngBase64();
        canvas.toBlob((blob) => navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {}));
        b.textContent = '✓'; setTimeout(() => (b.textContent = '📋'), 900);
      }
      if (a === 'send') sendSketchToAgent(p);
      syncBar(); render(); wrap.focus();
    });
    new ResizeObserver(() => requestAnimationFrame(() => render())).observe(wrap);
    syncBar();
    requestAnimationFrame(() => render());
  },
};

// Types "Build what this sketch shows: <png>" into an agent's input (not sent — you can edit first).
async function sendSketchToAgent(p) {
  const agents = [...allPanels.values()].filter((x) => x.model.kind === 'agent' && x.session);
  if (!agents.length) { toast('Start an agent first, then send the sketch to it.'); return; }
  const res = await modal('Send sketch to…', [
    { name: 'id', label: 'Agent', type: 'select', options: Object.fromEntries(agents.map((x) => [x.model.id, x.model.title + (x.canvas !== state.canvas ? ' · ' + x.canvas : '')])), value: agents[0].model.id },
  ]);
  if (!res) return;
  const png = await p.sketchPng();
  const target = allPanels.get(res.id);
  api.ptyWrite(target.session, `Build what this sketch shows: ${png} `);
  if (target.canvas !== state.canvas) await openCanvas(target.canvas);
  panTo(target);
}

async function createSketch(x, y) {
  const id = uid();
  const pos = x != null ? { x, y } : centerSpot(620, 440);
  return addPanel({ id, kind: 'sketch', title: 'Sketch', file: `sketches/${id}.sketch`, x: pos.x, y: pos.y, w: 620, h: 440 });
}

function toast(msg, ms = 3500) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}
