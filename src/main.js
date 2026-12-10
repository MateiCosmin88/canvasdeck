// CanvasDeck main process: vault files, terminals (node-pty), card file watching.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const pty = require('@lydell/node-pty');
const { autoUpdater } = require('electron-updater');

const isWin = process.platform === 'win32';
const configPath = () => path.join(app.getPath('userData'), 'config.json');
let win;
let vault;
let cardWatcher;
const terms = new Map(); // id -> pty

// ---------- config / vault ----------
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return {}; }
}
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}
function setVault(dir) {
  vault = dir;
  for (const sub of ['canvases', 'notes', 'cards']) fs.mkdirSync(path.join(vault, sub), { recursive: true });
  const cfg = loadConfig(); cfg.vault = vault; saveConfig(cfg);
  watchCards();
}
function inVault(rel) {
  const full = path.resolve(vault, rel);
  if (full !== vault && !full.startsWith(vault + path.sep)) throw new Error('Path outside vault: ' + rel);
  return full;
}
function watchCards() {
  if (cardWatcher) cardWatcher.close();
  const dir = path.join(vault, 'cards');
  const timers = {};
  cardWatcher = fs.watch(dir, (_evt, file) => {
    if (!file) return;
    clearTimeout(timers[file]);
    timers[file] = setTimeout(() => win?.webContents.send('card:changed', 'cards/' + file), 250);
  });
}

// ---------- terminals ----------
function shellQuote(s) {
  return isWin ? `'${s.replace(/'/g, "''")}'` : `'${s.replace(/'/g, `'\\''`)}'`;
}
function agentCommand(agent, prompt) {
  const bin = { claude: 'claude', codex: 'codex' }[agent];
  if (!bin) return null; // plain shell
  if (!prompt) return bin;
  // One line, no double quotes: Windows PowerShell 5.1 splits native args on embedded quotes.
  const clean = prompt.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim();
  return `${bin} ${shellQuote(clean)}`;
}
function createTerm({ id, cwd, cols, rows, agent, prompt }) {
  if (terms.has(id)) return;
  const sh = isWin ? 'powershell.exe' : (process.env.SHELL || 'bash');
  const args = isWin ? ['-NoLogo', '-ExecutionPolicy', 'Bypass'] : ['-l'];
  const dir = cwd && fs.existsSync(cwd) ? cwd : vault;
  const p = pty.spawn(sh, args, {
    name: 'xterm-256color', cols: cols || 100, rows: rows || 30, cwd: dir,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  terms.set(id, p);
  p.onData((d) => win?.webContents.send('pty:data', id, d));
  p.onExit(({ exitCode }) => { terms.delete(id); win?.webContents.send('pty:exit', id, exitCode); });
  const cmd = agentCommand(agent, prompt);
  // Launch through the shell so PATH and .cmd shims (npm globals on Windows) resolve.
  if (cmd) setTimeout(() => p.write(cmd + '\r'), isWin ? 600 : 150);
}

// ---------- IPC ----------
ipcMain.handle('vault:get', () => vault);
ipcMain.handle('vault:choose', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Choose vault folder' });
  if (r.canceled) return null;
  setVault(r.filePaths[0]);
  return vault;
});
ipcMain.handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choose project folder' });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('canvas:list', () =>
  fs.readdirSync(path.join(vault, 'canvases')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort());
ipcMain.handle('file:read', (_e, rel) => {
  const f = inVault(rel);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
});
ipcMain.handle('file:write', (_e, rel, content) => {
  const f = inVault(rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
  return true;
});
ipcMain.handle('file:exists', (_e, rel) => fs.existsSync(inVault(rel)));
ipcMain.handle('file:url', (_e, rel) => pathToFileURL(inVault(rel)).href);
ipcMain.handle('file:abs', (_e, rel) => inVault(rel));
ipcMain.handle('file:reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('pty:create', (_e, opts) => createTerm(opts));
ipcMain.on('pty:write', (_e, id, d) => terms.get(id)?.write(d));
ipcMain.on('pty:resize', (_e, id, c, r) => { try { terms.get(id)?.resize(Math.max(c, 2), Math.max(r, 2)); } catch {} });
ipcMain.on('pty:kill', (_e, id) => { terms.get(id)?.kill(); terms.delete(id); });

// ---------- auto-update (GitHub Releases) ----------
let updateState = { status: 'idle' };
function sendUpdate(s) { updateState = s; win?.webContents.send('update:status', s); }
function setupUpdater() {
  if (!app.isPackaged) { updateState = { status: 'dev' }; return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => sendUpdate({ status: 'checking' }));
  autoUpdater.on('update-available', (i) => sendUpdate({ status: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => sendUpdate({ ...updateState, status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-not-available', () => sendUpdate({ status: 'latest' }));
  autoUpdater.on('update-downloaded', (i) => sendUpdate({ status: 'ready', version: i.version, notes: i.releaseNotes || '' }));
  autoUpdater.on('error', (e) => sendUpdate({ status: 'error', message: String(e?.message || e).split('\n')[0] }));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(check, 60 * 60 * 1000); // hourly
}
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('update:get', () => updateState);
ipcMain.handle('update:check', () => {
  if (!app.isPackaged) return sendUpdate({ status: 'dev' });
  return autoUpdater.checkForUpdates().catch((e) => sendUpdate({ status: 'error', message: String(e.message || e) }));
});
ipcMain.handle('update:install', () => {
  for (const p of terms.values()) try { p.kill(); } catch {}
  autoUpdater.quitAndInstall(false, true);
});

// ---------- app ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 950, backgroundColor: '#0f1115', title: 'CanvasDeck',
    autoHideMenuBar: true, icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  // Kill terminals only when the main page reloads (Ctrl+R), not when a card iframe loads.
  win.webContents.on('did-start-navigation', (e, _url, isInPlace, isMainFrame) => {
    const main = e.isMainFrame ?? isMainFrame;
    const same = e.isSameDocument ?? isInPlace;
    if (!main || same || !terms.size) return;
    for (const p of terms.values()) try { p.kill(); } catch {}
    terms.clear();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Links clicked inside cards/terminals open in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(() => {
  setVault(loadConfig().vault || path.join(app.getPath('documents'), 'CanvasDeck Vault'));
  createWindow();
  setupUpdater();
});
// One window only: a second launch focuses the existing one.
if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => {
  for (const p of terms.values()) try { p.kill(); } catch {}
  app.quit();
});
