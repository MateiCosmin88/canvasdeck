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
// Agent CLIs. prompt: how an initial prompt is passed ('arg' positional, a flag, or 'type' = typed in after start).
const AGENTS = {
  claude:      { name: 'Claude Code', cmd: 'claude',      prompt: 'arg',      color: '#d97757' },
  codex:       { name: 'Codex',       cmd: 'codex',       prompt: 'arg',      color: '#10a37f' },
  gemini:      { name: 'Gemini CLI',  cmd: 'gemini',      prompt: '-i',       color: '#4f8df7' },
  copilot:     { name: 'Copilot',     cmd: 'copilot',     prompt: '-i',       color: '#a371f7' },
  grok:        { name: 'Grok',        cmd: 'grok',        prompt: 'type',     color: '#e6e6e6' },
  opencode:    { name: 'OpenCode',    cmd: 'opencode',    prompt: '--prompt', color: '#f5a623' },
  antigravity: { name: 'Antigravity', cmd: 'agy',         prompt: 'type',     color: '#34a853' },
  ollama:      { name: 'Ollama (local, via Codex)', cmd: 'codex --oss', prompt: 'arg', color: '#cfcfcf' },
  shell:       { name: 'Shell',       cmd: '',            prompt: 'type',     color: '#8b949e' },
  custom:      { name: 'Custom command…', cmd: '',        prompt: 'type',     color: '#8b949e' },
};
const oneLine = (s) => s.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim();
function agentLaunch(agent, prompt, command) {
  const a = AGENTS[agent] || AGENTS.shell;
  const bin = agent === 'custom' ? (command || '') : a.cmd;
  if (!bin) return { cmd: null, typed: prompt || null };
  if (!prompt) return { cmd: bin, typed: null };
  // One line, no double quotes: Windows PowerShell 5.1 splits native args on embedded quotes.
  if (a.prompt === 'arg') return { cmd: `${bin} ${shellQuote(oneLine(prompt))}`, typed: null };
  if (a.prompt === 'type') return { cmd: bin, typed: prompt };
  return { cmd: `${bin} ${a.prompt} ${shellQuote(oneLine(prompt))}`, typed: null };
}
function termEnv(id) {
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const cur = env[key] || '';
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  return {
    ...env, PATH: bridgeBin() + path.delimiter + cur, TERM: 'xterm-256color', COLORTERM: 'truecolor',
    DECK_PANEL: id.split(':')[0], DECK_BRIDGE: bridgeDir(),
  };
}
const tails = new Map(); // id -> recent output (for `deck read`)
function createTerm({ id, cwd, cols, rows, agent, prompt, command }) {
  if (terms.has(id)) return;
  const sh = isWin ? 'powershell.exe' : (process.env.SHELL || 'bash');
  const args = isWin ? ['-NoLogo', '-ExecutionPolicy', 'Bypass'] : ['-l'];
  const dir = cwd && fs.existsSync(cwd) ? cwd : vault;
  const p = pty.spawn(sh, args, {
    name: 'xterm-256color', cols: cols || 100, rows: rows || 30, cwd: dir,
    env: termEnv(id),
  });
  terms.set(id, p);
  tails.set(id, '');
  p.onData((d) => {
    win?.webContents.send('pty:data', id, d);
    const t = (tails.get(id) || '') + d;
    tails.set(id, t.length > 60000 ? t.slice(-60000) : t);
    activity(id, d);
  });
  p.onExit(({ exitCode }) => { terms.delete(id); win?.webContents.send('pty:exit', id, exitCode); });
  const { cmd, typed } = agentLaunch(agent, prompt, command);
  // Launch through the shell so PATH and .cmd shims (npm globals on Windows) resolve.
  const t0 = isWin ? 600 : 150;
  if (cmd) setTimeout(() => p.write(cmd + '\r'), t0);
  if (typed) setTimeout(() => sendText(id, typed), cmd ? t0 + 5000 : t0);
}
// Type text into a terminal and submit it. Enter is sent separately so TUIs treat it as "submit", not a pasted newline.
function sendText(id, text) {
  const p = terms.get(id);
  if (!p) return false;
  p.write(oneLine(text));
  setTimeout(() => p.write('\r'), 200);
  return true;
}
const stripAnsi = (s) => s.replace(/\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]|\r/g, '');
// Activity: when each terminal last printed something. "busy" = printed within the last few seconds.
const lastOut = new Map();
function activity(id, d) {
  // Ignore tiny cursor-blink/redraw chunks so an idle TUI doesn't look busy.
  if (stripAnsi(d).trim().length < 2 && d.length < 40) return;
  lastOut.set(id, Date.now());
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
ipcMain.handle('pty:activity', () => Object.fromEntries([...terms.keys()].map((id) => [id, lastOut.get(id) || 0])));
ipcMain.handle('agents:list', () => Object.entries(AGENTS).map(([id, a]) => ({ id, name: a.name, color: a.color })));
ipcMain.handle('pty:send', (_e, id, text) => sendText(id, text));
ipcMain.handle('pty:tail', (_e, id, lines = 60) => {
  const out = stripAnsi(tails.get(id) || '').split('\n').map((l) => l.trimEnd());
  while (out.length && !out[out.length - 1]) out.pop();
  return out.slice(-lines).join('\n');
});
ipcMain.on('pty:write', (_e, id, d) => terms.get(id)?.write(d));
ipcMain.on('pty:resize', (_e, id, c, r) => { try { terms.get(id)?.resize(Math.max(c, 2), Math.max(r, 2)); } catch {} });
ipcMain.on('pty:kill', (_e, id) => { terms.get(id)?.kill(); terms.delete(id); });

// ---------- deck bridge: lets any agent control CanvasDeck ----------
// Same idea as a local file-based control channel: an agent runs `deck <op>`; the CLI drops a JSON request
// into bridge/ipc, the app performs it and writes <name>.result.json. No network port.
const bridgeDir = () => path.join(app.getPath('userData'), 'bridge');
const bridgeBin = () => path.join(bridgeDir(), 'bin');
const assistantDir = () => path.join(app.getPath('userData'), 'assistant');
let bridgeWatcher;
const pendingOps = new Map();
function setupBridge() {
  const ipc = path.join(bridgeDir(), 'ipc');
  fs.mkdirSync(ipc, { recursive: true });
  fs.mkdirSync(bridgeBin(), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'bridge', 'deck.mjs'), path.join(bridgeBin(), 'deck.mjs'));
  fs.writeFileSync(path.join(bridgeBin(), 'deck.cmd'), '@node "%~dp0deck.mjs" %*\r\n');
  fs.writeFileSync(path.join(bridgeBin(), 'deck.ps1'), '& node "$PSScriptRoot\\deck.mjs" @args\r\n');
  const sh = path.join(bridgeBin(), 'deck');
  fs.writeFileSync(sh, '#!/bin/sh\nexec node "$(dirname "$0")/deck.mjs" "$@"\n'); try { fs.chmodSync(sh, 0o755); } catch {}
  // Assistant working folder with its standing instructions.
  fs.mkdirSync(assistantDir(), { recursive: true });
  const guide = fs.readFileSync(path.join(__dirname, 'bridge', 'ASSISTANT.md'), 'utf8').replace('{{VAULT}}', vault);
  fs.writeFileSync(path.join(assistantDir(), 'AGENTS.md'), guide);
  fs.writeFileSync(path.join(assistantDir(), 'CLAUDE.md'), '@AGENTS.md\n');
  fs.writeFileSync(path.join(assistantDir(), 'GEMINI.md'), guide);
  for (const f of fs.readdirSync(ipc)) try { fs.unlinkSync(path.join(ipc, f)); } catch {}
  const handle = async (file) => {
    const full = path.join(ipc, file);
    let req;
    try { req = JSON.parse(fs.readFileSync(full, 'utf8')); fs.unlinkSync(full); } catch { return; }
    const results = [];
    for (const op of req.ops || []) results.push(await runOp(op, req.caller));
    const out = path.join(ipc, file.replace(/\.json$/, '.result.json'));
    fs.writeFileSync(out + '.tmp', JSON.stringify({ ok: results.every((r) => r.ok !== false), results }, null, 2));
    fs.renameSync(out + '.tmp', out);
  };
  bridgeWatcher = fs.watch(ipc, (_e, file) => {
    if (file && file.endsWith('.json') && !file.endsWith('.result.json')) setTimeout(() => handle(file), 30);
  });
}
// Ops are executed by the renderer, which owns the canvas.
function runOp(op, caller) {
  if (!win) return { ok: false, error: 'CanvasDeck window not open' };
  const reqId = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const t = setTimeout(() => { pendingOps.delete(reqId); resolve({ ok: false, error: 'timeout' }); }, 15000);
    pendingOps.set(reqId, (r) => { clearTimeout(t); resolve(r); });
    win.webContents.send('deck:op', reqId, op, caller);
  });
}
ipcMain.on('deck:op-result', (_e, reqId, result) => { pendingOps.get(reqId)?.(result); pendingOps.delete(reqId); });
ipcMain.handle('assistant:dir', () => assistantDir());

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
  try { setupBridge(); } catch (e) { console.error('bridge setup failed', e); }
  setupUpdater();
});
// One window only: a second launch focuses the existing one.
if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => {
  for (const p of terms.values()) try { p.kill(); } catch {}
  app.quit();
});
