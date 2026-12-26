// Runs the real overlay plus a hidden window acting as the friend's browser.
process.env.COPILOT_TEST = '1';
// Fake key and a dead address: this test must not contact a real AI service.
process.env.AI_KEY = 'test';
process.env.AI_BASE_URL = 'http://127.0.0.1:9';
process.env.SNIPPETS_FILE = require('path').join(require('os').tmpdir(), `snips-e2e-${process.pid}.json`);
const { app, BrowserWindow } = require('electron');
const { start } = require('../main');
const t0 = Date.now();
const step = (name) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${name}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const { win, srv } = await start({ useTunnel: false });
  step('overlay started');
  const friend = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  friend.webContents.setAudioMuted(true);
  await friend.loadURL(`http://127.0.0.1:${srv.port}/?k=${srv.helperToken}`);
  const js = (w, code) => w.webContents.executeJavaScript(code, true);
  await js(friend, `document.getElementById('join').click()`);
  step('friend joined');
  let live = false;
  for (let i = 0; i < 40 && !live; i++) {
    await wait(500);
    live = await js(friend, `document.getElementById('state').textContent === 'Live' && document.getElementById('video').videoWidth > 0`);
  }
  await js(friend, `(() => { const n = document.getElementById('note'); n.value = 'typed by friend'; n.dispatchEvent(new Event('input')); })()`);
  await wait(400);
  step('connection checked');
  const noteOk = await js(win, `document.getElementById('note').textContent === 'typed by friend'`);
  // Friend's voice: a test tone stands in for the microphone, muted on this PC.
  await js(win, `(() => { voice.muted = true; window.level = () => new Promise((res) => {
    const c = new AudioContext(), a = c.createAnalyser(); c.createMediaStreamSource(voice.srcObject).connect(a);
    setTimeout(() => { const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); c.close(); res(Math.max(...b.map(Math.abs))); }, 400); }); })()`);
  await js(friend, `navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination(); g.gain.value = 0.3; o.connect(g).connect(d); o.start(); return d.stream; }; document.getElementById('talk').click()`);
  // On a busy PC the first sound can take a while, so wait for it and report the delay.
  const spokeAt = Date.now();
  let voiceOn = 0;
  while (voiceOn <= 0.05 && Date.now() - spokeAt < 12000) voiceOn = await js(win, 'level()');
  const voiceDelayMs = Date.now() - spokeAt;
  const talkOn = await js(win, 'talking');
  await js(friend, `document.getElementById('talk').click()`);
  await wait(1000);
  const voiceOff = await js(win, 'level()');
  const talkOff = await js(win, 'talking');
  step('voice checked');
  // AI off stops recording completely; the friend's tools still work.
  const earsOn = await js(win, 'Boolean(ears)');
  await js(friend, `document.getElementById('aiOn').click(); document.getElementById('quality').value = 'light'; document.getElementById('quality').onchange()`);
  await wait(800);
  const aiOff = await js(win, `!ears && !settings.ai && pc.getSenders().find((s) => s.track.kind === 'video').getParameters().encodings[0].maxFramerate === 2`);
  await js(friend, `document.getElementById('note').value = 'Cache answer\\ncache-aside'; document.getElementById('saveNote').click(); document.getElementById('note').value = ''; document.querySelector('.snip .send').click()`);
  srv.signal('Need help');
  await wait(500);
  const tools = (await js(win, `document.getElementById('note').textContent.includes('cache-aside')`)) &&
    (await js(friend, `!document.getElementById('signal').hidden && document.getElementById('linesPanel').hidden`));
  if (process.env.SHOT) {
    const shoot = async (name) => require('fs').writeFileSync(`${process.env.SHOT}/${name}.png`, (await friend.webContents.capturePage()).toPNG());
    await js(friend, `document.getElementById('video').style.visibility = 'hidden'`); // keep the real screen out of the picture
    friend.setContentSize(1280, 720); await wait(500); await shoot('ai-off');
    srv.setSettings({ ai: true }); await wait(500); await shoot('ai-on');
    srv.setSettings({ ai: false }); await wait(300);
  }
  step('AI off and friend tools checked');
  srv.setSettings({ ai: true });
  await wait(300);
  const earsBack = await js(win, 'Boolean(ears)');
  // Screen reading: the overlay must return a real JPEG of the screen.
  const snapSize = await js(win, `drawScreen(1920, 0.8).then((b) => b ? b.size : 0)`);
  step('screen picture checked');
  require('fs').rmSync(process.env.SNIPPETS_FILE, { force: true });
  // Long message: the overlay grows, follows the newest line, then shrinks back.
  const h0 = win.getBounds().height;
  const longText = Array.from({ length: 40 }, (_, i) => 'line ' + (i + 1)).join('\n');
  await js(friend, `(() => { const n = document.getElementById('note'); n.value = ${JSON.stringify(longText)}; n.dispatchEvent(new Event('input')); })()`);
  await wait(800);
  const grown = win.getBounds().height;
  const follows = await js(win, 'atBottom()');
  await js(friend, `document.getElementById('clear').click()`);
  await wait(800);
  const shrunk = win.getBounds().height;
  const r = {
    grow: grown > h0 && follows && shrunk === h0, h0, grown, shrunk,
    aiToggle: earsOn && aiOff && earsBack, tools,
    snap: snapSize > 5000 && snapSize < 2900000, snapSize,
    voice: voiceOn > 0.05 && voiceOff < 0.01 && talkOn && !talkOff, voiceOn, voiceOff, voiceDelayMs,
    live,
    note: noteOk,
    audio: await js(win, `stream.getAudioTracks().length === 1`),
    // Still-image fallback: drop the direct connection and wait for a frame.
    fallback: await js(win, `hangUp()`).then(() => wait(3500)).then(() => js(friend, `document.getElementById('still').naturalWidth > 0`)),
    focusable: win.isFocusable(),
    protected: win.isContentProtected ? win.isContentProtected() : 'n/a',
  };
  console.log(JSON.stringify(r));
  const ok = r.live && r.grow && r.aiToggle && r.tools && r.snap && r.voice && r.note && r.audio && r.fallback && !r.focusable;
  console.log(ok ? 'e2e: all passed' : 'e2e: FAILED');
  app.exit(ok ? 0 : 1);
}).catch((e) => { console.error(e); app.exit(1); });
