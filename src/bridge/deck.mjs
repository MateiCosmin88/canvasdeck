#!/usr/bin/env node
// deck — control CanvasDeck from any terminal/agent on this computer.
// Writes a JSON request into the bridge folder; CanvasDeck runs it and writes a result file.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import url from 'node:url';

const HELP = `deck — control CanvasDeck (the app must be running)

  deck status                          list panels (agents, notes, cards) with ids and state
  deck agents                          list agent types you can spawn
  deck spawn <agent> [--prompt "…"] [--cwd <folder>] [--title "…"]
                                       open a new agent panel (claude, codex, gemini, copilot,
                                       grok, opencode, antigravity, ollama, shell)
  deck send <id> "text"                type a message into an agent and press Enter
  deck read <id> [--lines 60]          read the last lines of an agent's terminal
  deck wait <id> [--timeout 600]       wait until the agent finishes its turn (goes quiet)
  deck close <id>                      close a panel
  deck note "<title>" --text "…"       create a markdown note on the canvas
  deck card "<name>" [--w 440 --h 340] create a live card; prints the HTML file path to write
  deck place <id> --x 0 --y 0 [--w --h] move / resize a panel
  deck focus <id>                      scroll the canvas to a panel
  deck canvases                        list canvases
  deck canvas "<name>"                 open (or create) a canvas
  deck vault                           print the vault folder
  deck skills | deck skill <name> [--agent claude] [--cwd …]   list / run a saved skill
  deck flows  | deck flow <name>                               list / run a saved flow

  Add --json to any command for raw JSON output.`;

const argv = process.argv.slice(2);
if (!argv.length || ['-h', '--help', 'help'].includes(argv[0])) { console.log(HELP); process.exit(0); }

const op = { op: argv[0] };
const pos = [];
let json = false;
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') json = true;
  else if (a.startsWith('--')) {
    const k = a.slice(2);
    const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    op[k] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  } else pos.push(a);
}
const POSITIONAL = {
  spawn: ['agent', 'prompt'], send: ['id', 'text'], read: ['id'], wait: ['id'], close: ['id'],
  note: ['title', 'text'], card: ['name'], place: ['id'], focus: ['id'], canvas: ['name'],
  skill: ['name'], flow: ['name'],
};
(POSITIONAL[op.op] || []).forEach((k, i) => {
  if (pos[i] === undefined || op[k] !== undefined) return;
  op[k] = i === POSITIONAL[op.op].length - 1 ? pos.slice(i).join(' ') : pos[i];
});

function defaultBridge() {
  const base = process.platform === 'win32' ? process.env.APPDATA
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
  return path.join(base, 'CanvasDeck', 'bridge');
}
const bridge = process.env.DECK_BRIDGE || defaultBridge();
const ipc = path.join(bridge, 'ipc');
if (!fs.existsSync(ipc)) { console.error('CanvasDeck bridge not found. Is CanvasDeck running?'); process.exit(2); }

async function call(o, timeoutMs) {
  const name = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const req = path.join(ipc, name + '.tmp');
  fs.writeFileSync(req, JSON.stringify({ caller: process.env.DECK_PANEL || null, ops: [o] }));
  fs.renameSync(req, path.join(ipc, name + '.json'));
  const res = path.join(ipc, name + '.result.json');
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fs.existsSync(res)) {
      const r = JSON.parse(fs.readFileSync(res, 'utf8'));
      fs.unlinkSync(res);
      return r.results[0];
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  try { fs.unlinkSync(path.join(ipc, name + '.json')); } catch {}
  return { ok: false, error: 'No answer from CanvasDeck (is it running?)' };
}

function print(r) {
  if (json) return console.log(JSON.stringify(r, null, 2));
  if (r.ok === false) { console.error('Error: ' + r.error); return; }
  if (r.text !== undefined) return console.log(r.text);
  if (r.panels) {
    if (!r.panels.length) return console.log('(canvas is empty)');
    for (const p of r.panels) {
      const state = p.kind === 'agent' ? (p.running ? (p.busy ? 'working' : 'idle') : 'exited') : p.kind;
      console.log(`${p.id}  ${(p.canvas || "").padEnd(10)} ${p.kind.padEnd(5)} ${String(p.agent || '').padEnd(11)} ${state.padEnd(8)} ${p.title}${p.cwd ? '  [' + p.cwd + ']' : ''}${p.file ? '  ' + p.file : ''}`);
    }
    return console.log(`canvas: ${r.canvas}`);
  }
  if (r.list) return r.list.forEach((x) => console.log(typeof x === 'string' ? x : Object.values(x).join('  ')));
  const { ok, ...rest } = r;
  console.log(Object.keys(rest).length ? JSON.stringify(rest, null, 2) : 'ok');
}

if (op.op === 'wait') {
  // Poll until the agent has been quiet for a few seconds (finished its turn).
  const limit = Date.now() + (op.timeout || 600) * 1000;
  await new Promise((r) => setTimeout(r, 1500));
  let r;
  for (;;) {
    r = await call({ op: 'status' }, 20000);
    const p = r.panels?.find((x) => x.id === op.id);
    if (!p) { print({ ok: false, error: 'No panel with id ' + op.id }); process.exit(1); }
    if (!p.running || !p.busy) { print({ ok: true, text: p.running ? 'idle' : 'exited' }); break; }
    if (Date.now() > limit) { print({ ok: false, error: 'timed out (still working)' }); process.exit(1); }
    await new Promise((r) => setTimeout(r, 1500));
  }
} else {
  const r = await call(op, 30000);
  print(r);
  process.exit(r.ok === false ? 1 : 0);
}
