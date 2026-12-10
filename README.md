# CanvasDeck

A Morphy-style desktop app: run Claude Code, Codex and plain shells side by side on an infinite canvas, next to markdown notes and live "cards" (mini-apps your agents build). Everything is stored as plain files in a vault folder.

## Install (Windows)

Download `CanvasDeck-Setup-x.y.z.exe` from the [latest release](https://github.com/MateiCosmin88/canvasdeck/releases/latest) and run it.
Windows SmartScreen may warn that the app is unrecognised (it isn't code-signed): click **More info → Run anyway**.

The app checks for updates on launch and every hour, downloads them in the background, and shows **Restart & update** when one is ready.

## Releasing an update

1. Bump `version` in `package.json` (e.g. `1.0.1`).
2. Commit and push to `main`.
3. GitHub Actions creates tag `v1.0.1`, builds the installer on Windows and publishes the release; installed apps pick it up automatically.

## Run from source

1. Install Node.js 20 or newer.
2. Install the agents you want and sign in once in a normal terminal:
   - `npm install -g @anthropic-ai/claude-code`, then run `claude` and log in
   - `npm install -g @openai/codex`, then run `codex` and log in
3. In this folder, run:
   ```
   npm install
   npm start
   ```
4. Optional: `npm run dist` builds the installer locally into `dist/` (on Windows).

Terminals use `@lydell/node-pty`, which ships prebuilt binaries, so you don't need Visual Studio build tools.

## Using it

| Action | How |
|---|---|
| Pan | Drag empty space, or scroll |
| Zoom | Ctrl + scroll, or the − / + buttons |
| New agent | **＋ Agent**: pick Claude Code, Codex or Shell, plus an optional project folder |
| New note | **＋ Note**, or double-click empty space. Click ✎ / 👁 to switch between editing and preview. |
| New live card | **＋ Card**: describe a mini-app. An agent opens beside it and writes `cards/<name>.html`, and the card reloads every time the file is saved. |
| Change a card | 🛠 on the card opens an agent with your requested change |
| Rename a panel | Double-click its title |
| Full screen | ⤢ (Esc to restore) |
| Copy / paste in a terminal | Ctrl+Shift+C / Ctrl+Shift+V |
| Restart an agent | ↻ |
| Command palette | **Ctrl+K**: search commands, canvases, every panel (on any canvas) and vault files |
| Browser panel | **🌐 Browser** or Ctrl+Shift+B. 📱 toggles a phone-sized view. Ctrl+click a `localhost` link in a terminal to open it here. |
| Sketch | **✏ Sketch**: pen, line, arrow, box, ellipse, text, eraser (keys V P L A R O T E). **➜ Agent** types the PNG path into an agent so it can build what you drew. |
| Files | The sidebar **Files** list shows everything in the vault. Click to open: `.md` as a note, `.html` as a card, `.sketch` as a sketch, anything else in its default app. |
| Voice typing | Hold **Ctrl+Shift+Space** and talk, or tap it to start/stop (Esc cancels). The text is typed into the agent you last clicked. Runs offline with whisper.cpp, downloaded on first use (~150 MB). |

Other shortcuts (when you're not typing in a panel): Ctrl+N new agent, Ctrl+B hide sidebar, Ctrl+= / Ctrl+- / Ctrl+0 zoom, F6 / Shift+F6 next / previous agent, Delete closes the selected panel.

The sidebar lists your canvases and agents. Click an agent to jump to it.

## Agents

Claude Code, Codex, Gemini CLI, GitHub Copilot, Grok, OpenCode, Antigravity, Ollama (local, through `codex --oss`), a plain shell, or any **custom command** (e.g. `aider`, `ollama run llama3`). Each one needs its own CLI installed and signed in once.

## Assistant & the `deck` command

**✦ Assistant** opens an agent (Claude by default; Shift+click to choose another) that knows how to control CanvasDeck. Ask it to start other agents, hand them tasks, wait for them, build cards, write notes or arrange the canvas.

It does this with `deck`, a small CLI that every terminal inside CanvasDeck has on its PATH, so any agent (or you) can use it:

```
deck status                      # panels, ids, working/idle
deck spawn claude --cwd C:\code\app --prompt "fix the failing tests"
deck send <id> "now update the README"
deck wait <id>; deck read <id>
deck card "Sprint board"         # prints the HTML file path to write
deck note "Plan" --text "# Plan\n- …"
```

`deck` talks to the app through files in `%APPDATA%\CanvasDeck\bridge` (no network port). Agents keep running in the background when you switch canvases.

## Vault layout

By default the vault is `Documents\CanvasDeck Vault`. Use **Change vault…** to pick a different folder.

```
canvases/<name>.json   layout of each canvas (panel positions, agent, folder)
notes/<id>.md          notes
cards/<name>.html      live cards
sketches/<id>.sketch   sketches (one shape per line) + <id>.sketch.png
```

Closing a panel removes it from the canvas but leaves its file in the vault.

## Code map

- `src/main.js`: window, vault file access (restricted to the vault folder), pty terminals, and the watcher on the cards folder
- `src/preload.js`: the IPC bridge (`window.api`)
- `src/renderer/app.js`: canvas, panels, terminals (xterm.js), notes (marked), cards (sandboxed iframes), deck ops
- `src/renderer/web.js`, `sketch.js`, `files.js`, `voice.js`, `palette.js`: browser panel, sketch panel, file sidebar, voice typing, Ctrl+K palette + shortcuts

## Known limits

- Agents restart fresh when you reopen a canvas. Run `claude --continue` inside the panel to resume the last session.
- Agents aren't isolated with git worktrees, so two agents working in the same repo can edit the same files.
- Terminal text selection can be slightly off when zoomed away from 100%. Use ⤢ for precise work.
