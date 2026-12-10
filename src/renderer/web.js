/* Browser panels: a <webview> with address bar, back/forward/reload and a phone view. */
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';

function normalizeUrl(input) {
  const s = input.trim();
  if (!s) return 'about:blank';
  if (/^[a-z]+:\/\//i.test(s) || s.startsWith('about:')) return s;
  if (/^[a-zA-Z]:\\|^\//.test(s)) return 'file:///' + s.replace(/\\/g, '/').replace(/^\/+/, '');
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.|10\.)/.test(s)) return 'http://' + s;
  return 'https://' + s;
}

PANEL_KINDS.web = {
  mount(p) {
    const m = p.model;
    p.el.querySelector('.sub').textContent = '';
    const bar = document.createElement('div');
    bar.className = 'web-bar';
    bar.innerHTML = `
      <button data-a="back" title="Back">◀</button><button data-a="fwd" title="Forward">▶</button>
      <button data-a="reload" title="Reload">↻</button>
      <input class="web-url" spellcheck="false" placeholder="Address or localhost:3000" />
      <button data-a="phone" title="Phone view">📱</button><button data-a="ext" title="Open in your browser">↗</button>`;
    const holder = document.createElement('div');
    holder.className = 'web-holder';
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:web');
    wv.setAttribute('allowpopups', '');
    wv.className = 'web-view';
    holder.appendChild(wv);
    p.body.append(bar, holder);
    const url = bar.querySelector('.web-url');
    url.value = m.url || '';
    const applyPhone = () => {
      holder.classList.toggle('phone', !!m.phone);
      bar.querySelector('[data-a=phone]').classList.toggle('on', !!m.phone);
    };
    let ready = false;
    wv.addEventListener('dom-ready', () => {
      if (!ready) { ready = true; if (m.phone) wv.setUserAgent(PHONE_UA); }
    }, { once: false });
    const go = (u) => { m.url = normalizeUrl(u); url.value = m.url; wv.src = m.url; saveCanvas(); };
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { go(url.value); wv.focus(); } });
    wv.addEventListener('did-navigate', (e) => { m.url = e.url; url.value = e.url; saveCanvas(); });
    wv.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) { m.url = e.url; url.value = e.url; saveCanvas(); } });
    wv.addEventListener('page-title-updated', (e) => { p.el.querySelector('.sub').textContent = e.title; });
    wv.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3 || !e.isMainFrame) return; // aborted (redirects) / subframes
      p.el.querySelector('.sub').textContent = `⚠ ${e.errorDescription || 'Failed to load'} — press ↻ to retry`;
    });
    bar.addEventListener('click', (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (!a) return;
      if (a === 'back' && wv.canGoBack()) wv.goBack();
      if (a === 'fwd' && wv.canGoForward()) wv.goForward();
      if (a === 'reload') wv.reload();
      if (a === 'ext' && m.url) api.openExternal(m.url);
      if (a === 'phone') {
        m.phone = !m.phone; applyPhone(); saveCanvas();
        try { wv.setUserAgent(m.phone ? PHONE_UA : ''); wv.reload(); } catch {}
      }
    });
    applyPhone();
    wv.src = m.url ? normalizeUrl(m.url) : 'about:blank';
    if (!m.url) setTimeout(() => url.focus(), 50);
    p.webview = wv;
  },
};

async function createWeb(url = '', near) {
  const w = 760, h = 560;
  const pos = near ? { x: near.model.x + near.model.w + 40, y: near.model.y } : centerSpot(w, h);
  return addPanel({ id: uid(), kind: 'web', title: 'Browser', url: url ? normalizeUrl(url) : '', x: pos.x, y: pos.y, w, h });
}
