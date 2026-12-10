/* Voice typing: hold Ctrl+Shift+Space (or tap to start/stop, or the 🎤 button). Speech is transcribed
   locally by whisper.cpp and typed into the agent you're working with (not sent — press Enter yourself). */
const voice = { rec: null, chunks: [], stream: null, startedAt: 0, cancel: false, busy: false, target: null };
let lastAgentPanel = null;
document.addEventListener('mousedown', (e) => {
  const el = e.target.closest?.('.panel');
  const p = el && [...allPanels.values()].find((x) => x.el === el);
  if (p && p.model.kind === 'agent') lastAgentPanel = p.model.id;
}, true);

function voiceTarget() {
  const pick = (id) => { const p = allPanels.get(id); return p && p.session ? p : null; };
  return pick(lastAgentPanel) || [...state.panels.values()].find((p) => p.model.assistant && p.session)
    || [...state.panels.values()].find((p) => p.model.kind === 'agent' && p.session) || null;
}
function voicePill(text, cls = '') {
  let el = document.getElementById('voicePill');
  if (!el) { el = document.createElement('div'); el.id = 'voicePill'; document.body.appendChild(el); }
  el.className = cls; el.textContent = text; el.hidden = !text;
}

async function ensureVoice() {
  const st = await api.voiceStatus();
  if (st.ready) return true;
  if (!st.supported) { toast('Voice typing needs Windows (or DECK_WHISPER pointing at whisper-cli).'); return false; }
  const ok = await modal('Set up voice typing', [
    { name: 'info', label: 'Downloads whisper.cpp (~4 MB) and a speech model (~150 MB) once. After that, speech is transcribed on this PC and never leaves it. Type OK to continue.', type: 'text', value: 'OK' },
  ]);
  if (!ok) return false;
  const off = api.onVoiceProgress(({ stage, p }) => voicePill(`Downloading ${stage === 'model' ? 'speech model' : 'engine'}… ${Math.round(p * 100)}%`, 'busy'));
  try { await api.voiceSetup(); voicePill(''); toast('Voice typing ready — hold Ctrl+Shift+Space and talk.'); return true; }
  catch (e) { voicePill(''); toast('Voice setup failed: ' + e.message, 8000); return false; }
}

async function voiceStart() {
  if (voice.rec || voice.busy) return;
  voice.target = voiceTarget();
  if (!voice.target) { toast('Open an agent first — voice typing types into it.'); return; }
  if (!(await ensureVoice())) return;
  try { voice.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { toast('Microphone not available: ' + e.message, 6000); return; }
  voice.chunks = []; voice.cancel = false; voice.startedAt = Date.now();
  voice.rec = new MediaRecorder(voice.stream);
  voice.rec.ondataavailable = (e) => e.data.size && voice.chunks.push(e.data);
  voice.rec.onstop = voiceFinish;
  voice.rec.start();
  voicePill(`● Listening → ${voice.target.model.title}   (release or tap again to stop · Esc cancels)`, 'rec');
}
function voiceStop(cancel = false) {
  if (!voice.rec) return;
  voice.cancel = cancel;
  voice.rec.stop();
  voice.stream.getTracks().forEach((t) => t.stop());
  voice.rec = null;
}
async function voiceFinish() {
  if (voice.cancel || !voice.chunks.length) { voicePill(''); return; }
  voice.busy = true;
  voicePill('Transcribing…', 'busy');
  try {
    const wav = await toWav16k(new Blob(voice.chunks));
    const text = await api.voiceTranscribe(wav);
    const t = voice.target;
    if (text && t?.session) { api.ptyWrite(t.session, text + ' '); t.term?.focus(); }
    voicePill('');
    if (!text) toast('Didn\'t catch anything.');
  } catch (e) { voicePill(''); toast('Voice typing failed: ' + e.message, 7000); }
  voice.busy = false;
}
// Decode the recording, downmix + resample to 16 kHz mono, and encode as 16-bit PCM WAV (base64).
async function toWav16k(blob) {
  const buf = await blob.arrayBuffer();
  const ac = new AudioContext();
  const audio = await ac.decodeAudioData(buf);
  ac.close();
  const len = Math.ceil(audio.duration * 16000);
  const off = new OfflineAudioContext(1, Math.max(len, 1), 16000);
  const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, 16000, true); out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  const bytes = new Uint8Array(out.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Hold-to-talk / tap-to-toggle on Ctrl+Shift+Space.
let voiceKeyDownAt = 0;
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && e.ctrlKey && e.shiftKey) {
    e.preventDefault(); e.stopPropagation();
    if (e.repeat) return;
    voiceKeyDownAt = Date.now();
    if (voice.rec) voiceStop(); else voiceStart();
  } else if (e.key === 'Escape' && voice.rec) { e.preventDefault(); e.stopPropagation(); voiceStop(true); }
}, true);
addEventListener('keyup', (e) => {
  // Released after holding > 0.6 s → stop. A quick tap leaves it listening until the next tap.
  if (e.code === 'Space' && voice.rec && voiceKeyDownAt && Date.now() - voiceKeyDownAt > 600) { voiceKeyDownAt = 0; voiceStop(); }
}, true);
