const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const AUDIO = 1, JPEG = 2, AUDIO_RELAY = 3, SNAP = 4;
let settings = { ai: false, quality: 'balanced' };
let screenVideo;
let ws, stream, pc, helperOn = false, cueTimer, heard = [];

function status(text, bad) { $('status').textContent = text; $('status').className = bad ? 'bad' : ''; }
const rtcUp = () => pc && pc.connectionState === 'connected';
const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

function connect() {
  ws = new WebSocket(`ws://127.0.0.1:${q.get('port')}/?k=${q.get('k')}`);
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = () => setTimeout(connect, 1000);
}

// Keep the newest text in view while the friend types, unless the user scrolled
// up to reread; then ask for a taller window if the text doesn't fit.
const atBottom = () => { const s = $('scroll'); return s.scrollTop + s.clientHeight >= s.scrollHeight - 8; };
let fitQueued = false;
function fit(follow) {
  if (follow) $('scroll').scrollTop = $('scroll').scrollHeight;
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    const s = $('scroll');
    // Measure the text itself: a scroll area never reports less than its own height.
    const text = $('ai').getBoundingClientRect().bottom - $('note').getBoundingClientRect().top;
    window.app.fitHeight(document.documentElement.clientHeight - s.clientHeight + text);
    if (follow) requestAnimationFrame(() => { s.scrollTop = s.scrollHeight; });
  });
}

function handle(m) {
  if (m.t === 'line') {
    heard = [...heard, m.text].slice(-3);
    $('heardText').textContent = heard.join(' ');
  } else if (m.t === 'note') {
    const follow = !m.fresh && atBottom();
    $('note').textContent = m.text;
    if (m.fresh) $('scroll').scrollTop = 0;
    fit(follow);
  } else if (m.t === 'ai') {
    $('ai').textContent = m.text || 'Thinking…';
    fit(false);
  } else if (m.t === 'cue') {
    $('cue').textContent = m.text;
    $('cue').style.display = 'block';
    clearTimeout(cueTimer);
    cueTimer = setTimeout(() => { $('cue').style.display = 'none'; }, 6000);
  } else if (m.t === 'scroll') $('scroll').scrollBy(0, m.by);
  else if (m.t === 'status') status(m.text);
  else if (m.t === 'error') status(m.text, true);
  else if (m.t === 'helper-joined') { helperOn = true; $('friend').textContent = 'Friend: online'; call(); applyQuality(); updateListening(); }
  else if (m.t === 'helper-left') { helperOn = false; $('friend').textContent = 'Friend: offline'; hangUp(); applyQuality(); updateListening(); if (!settings.ai) status('Friend left and AI is off (Ctrl+Alt+E)', true); }
  else if (m.t === 'talk') setTalking(Boolean(m.on));
  else if (m.t === 'mute-voice') { voice.muted = !voice.muted; status(voice.muted ? 'Friend voice muted' : 'Friend voice on'); }
  else if (m.t === 'settings') {
    settings = m;
    if (!m.ai) $('ai').textContent = '';
    status(!m.ai ? 'AI off' : `AI on, auto ${m.auto ? 'on' : 'off'}, ${m.style === 'hint' ? 'short hints' : 'full answers'}`);
    applyQuality(); updateListening();
  }
  else if (m.t === 'snap') snap();
  else if (m.t === 'rtc') onRtc(m);
}

// The friend's voice, played in your headphones. System audio capture would pick
// it up too, so transcription pauses while they talk.
const voice = new Audio();
let talking = false, resuming = false, resumeTimer;
function setTalking(on) {
  if (on === talking) return;
  talking = on;
  clearTimeout(resumeTimer);
  resuming = !on;
  if (!on) resumeTimer = setTimeout(() => { resuming = false; updateListening(); }, 600);
  updateListening();
  status(on ? 'Friend is talking' : 'Listening');
}

function hangUp() { setTalking(false); if (pc) { pc.close(); pc = null; } }

// Live video and audio straight to the friend.
async function call() {
  hangUp();
  if (!stream) return;
  const me = (pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] }));
  pc.ontrack = (e) => { voice.srcObject = new MediaStream([e.track]); voice.play().catch((err) => status('Voice: ' + err.message, true)); };
  pc.onicecandidate = (e) => e.candidate && send({ t: 'rtc', ice: e.candidate.toJSON() });
  pc.onconnectionstatechange = () => {
    if (pc !== me) return;
    $('friend').textContent = me.connectionState === 'connected' ? 'Friend: live' : 'Friend: online (slow mode)';
    applyQuality(); updateListening();
  };
  for (const track of stream.getTracks()) {
    pc.addTrack(track, stream);
    if (track.kind === 'video') track.contentHint = 'detail';
  }
  if (pc !== me) return;
  await pc.setLocalDescription(await pc.createOffer());
  send({ t: 'rtc', sdp: me.localDescription.toJSON() });
}

// Video is the heaviest work on this PC, so the friend can turn it down. With
// nobody watching, one frame a second is enough for reading the screen.
const QUALITY = {
  sharp: { fps: 8, bitrate: 1500000, scale: 1 },
  balanced: { fps: 5, bitrate: 1000000, scale: 1 },
  light: { fps: 2, bitrate: 400000, scale: 1.5 },
};
async function applyQuality() {
  if (!stream) return;
  const q = QUALITY[settings.quality];
  await stream.getVideoTracks()[0].applyConstraints({ frameRate: { max: helperOn ? q.fps : 1 }, width: { max: 1920 }, height: { max: 1080 } }).catch(() => {});
  const sender = pc && pc.getSenders().find((s) => s.track && s.track.kind === 'video');
  if (!sender) return;
  const p = sender.getParameters();
  if (!p.encodings || !p.encodings[0]) return;
  Object.assign(p.encodings[0], { maxBitrate: q.bitrate, maxFramerate: q.fps, scaleResolutionDownBy: q.scale });
  await sender.setParameters(p).catch(() => {});
}

let iceQueue = [];
async function onRtc(m) {
  if (!pc) return;
  try {
    if (m.sdp) {
      await pc.setRemoteDescription(m.sdp);
      for (const c of iceQueue) await pc.addIceCandidate(c);
      iceQueue = [];
    } else if (m.ice) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.ice); else iceQueue.push(m.ice);
    }
  } catch (e) { console.warn('rtc', e); }
}

async function sendBlob(kind, blob) {
  const body = new Uint8Array(await blob.arrayBuffer());
  const out = new Uint8Array(body.length + 1);
  out[0] = kind; out.set(body, 1);
  if (ws && ws.readyState === 1) ws.send(out);
}

function drawScreen(maxWidth, quality) {
  const v = screenVideo;
  if (!v || !v.videoWidth) return Promise.resolve(null);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxWidth / v.videoWidth);
  canvas.width = v.videoWidth * scale; canvas.height = v.videoHeight * scale;
  canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
  return new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
}
async function snap() { const b = await drawScreen(1920, 0.8); if (b) sendBlob(SNAP, b); }

// If a direct connection fails, send a still image every 1.5 s through the tunnel.
function stillFrames() {
  setInterval(async () => {
    if (!helperOn || rtcUp()) return;
    const b = await drawScreen(1366, 0.6);
    if (b) sendBlob(JPEG, b);
  }, 1500);
}

// Recording is only needed for the AI, or to send sound when there is no direct
// connection. Otherwise it is fully stopped to save CPU.
let earsTrack, ears = null;
function updateListening() {
  const want = earsTrack && !talking && !resuming && (settings.ai || (helperOn && !rtcUp()));
  if (want && !ears) ears = startEars(earsTrack);
  else if (!want && ears) { ears.stop(); ears = null; }
}

// Cut the audio at pauses so each clip is roughly one sentence.
function startEars(audioTrack) {
  const src = new MediaStream([audioTrack]);
  const ctx = new AudioContext();
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  ctx.createMediaStreamSource(src).connect(an);
  const buf = new Float32Array(an.fftSize);
  let rec, startedAt, lastLoud, spoke;
  const begin = () => {
    const r = new MediaRecorder(src, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
    const clip = { keep: false };
    r.ondataavailable = (e) => { if (clip.keep && e.data.size) sendBlob(rtcUp() || !helperOn ? AUDIO : AUDIO_RELAY, e.data); };
    r.clip = clip;
    r.start();
    rec = r; startedAt = Date.now(); lastLoud = 0; spoke = 0;
  };
  const end = () => { rec.clip.keep = spoke >= 3; if (rec.state !== 'inactive') rec.stop(); };
  begin();
  const timer = setInterval(() => {
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const now = Date.now(), age = now - startedAt;
    if (Math.sqrt(sum / buf.length) > 0.008) { lastLoud = now; spoke += 1; }
    const pause = spoke >= 3 && now - lastLoud > 800 && age > 3000;
    if (pause || age > 12000) { end(); begin(); }
  }, 100);
  return { stop() { clearInterval(timer); end(); ctx.close(); } };
}

async function startCapture() {
  stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { max: 8 }, width: { max: 1920 }, height: { max: 1080 } }, audio: true,
  });
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = new MediaStream(stream.getVideoTracks());
  video.play();
  screenVideo = video;
  stillFrames();
  const audio = stream.getAudioTracks()[0];
  earsTrack = audio;
  updateListening();
  applyQuality();
  status(audio ? (settings.ai ? 'Listening' : 'Ready, AI off') : 'No system audio found', !audio);
  if (helperOn) call();
  return { video: stream.getVideoTracks().length, audio: stream.getAudioTracks().length };
}

window.app.onMsg(handle);
connect();
