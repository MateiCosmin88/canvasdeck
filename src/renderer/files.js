/* Vault file browser in the sidebar: click a file to put it on the canvas (or open it). */
let vaultFiles = [];

function fileIcon(f) {
  if (f.endsWith('.md')) return '📝';
  if (f.endsWith('.html')) return '🧩';
  if (f.endsWith('.sketch')) return '✏️';
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(f)) return '🖼';
  if (f.endsWith('.json')) return '⚙';
  return '📄';
}

async function refreshFiles() {
  try { vaultFiles = await api.vaultList(); } catch { return; }
  renderFiles();
}
function renderFiles() {
  const ul = document.getElementById('fileList');
  if (!ul) return;
  const q = (document.getElementById('fileFilter').value || '').toLowerCase();
  const items = vaultFiles.filter((f) => !q || f.toLowerCase().includes(q)).slice(0, 400);
  ul.innerHTML = '';
  let lastDir = null;
  for (const f of items) {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
    if (dir !== lastDir) {
      lastDir = dir;
      const h = document.createElement('li');
      h.className = 'file-dir';
      h.textContent = dir ? dir + '/' : 'vault/';
      ul.appendChild(h);
    }
    const li = document.createElement('li');
    li.className = 'file';
    li.title = f;
    li.textContent = `${fileIcon(f)} ${f.split('/').pop()}`;
    li.onclick = () => openVaultFile(f);
    ul.appendChild(li);
  }
  if (!items.length) ul.innerHTML = '<li class="file-dir">No files</li>';
}

async function openVaultFile(rel) {
  const here = [...state.panels.values()].find((p) => p.model.file === rel);
  if (here) { panTo(here); return here; }
  const name = rel.split('/').pop();
  const base = name.replace(/\.[^.]+$/, '');
  if (rel.endsWith('.md')) {
    const pos = centerSpot(420, 360);
    return addPanel({ id: uid(), kind: 'note', title: base, file: rel, x: pos.x, y: pos.y, w: 420, h: 360 });
  }
  if (rel.endsWith('.html')) {
    const pos = centerSpot(440, 340);
    return addPanel({ id: uid(), kind: 'card', title: base, file: rel, x: pos.x, y: pos.y, w: 440, h: 340 });
  }
  if (rel.endsWith('.sketch')) {
    const pos = centerSpot(620, 440);
    return addPanel({ id: uid(), kind: 'sketch', title: base, file: rel, x: pos.x, y: pos.y, w: 620, h: 440 });
  }
  api.openPath(await api.absPath(rel));
}

document.getElementById('fileFilter').addEventListener('input', renderFiles);
document.getElementById('refreshFiles').onclick = refreshFiles;
setInterval(() => { if (document.hasFocus()) refreshFiles(); }, 5000);
