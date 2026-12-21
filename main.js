const { app, BrowserWindow, globalShortcut, desktopCapturer, session, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { startServer } = require('./server');

let win, srv, tunnel, clickThrough = true, opacity = 0.92;

function createOverlay({ protect = true } = {}) {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 560;
  const w = new BrowserWindow({
    width, height: 340,
    // Top centre, close to the webcam, so your eyes stay near the camera.
    x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + 8,
    // Not "transparent: true": combined with setOpacity, Windows stops drawing the window.
    frame: false, backgroundColor: '#14191a', hasShadow: false, resizable: false,
    skipTaskbar: true, focusable: false, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  if (protect) w.setContentProtection(true); // leaves the window out of screen captures
  setClickThrough(w, true);
  return w;
}

// Changing click-through resets the window's opacity, so set it again.
function setClickThrough(w, on) {
  w.setIgnoreMouseEvents(on);
  w.setOpacity(opacity);
}

const tell = (msg) => { if (win && !win.isDestroyed()) win.webContents.send('msg', msg); };

function startTunnel(port) {
  const exe = path.join(__dirname, 'bin', 'cloudflared.exe');
  if (!fs.existsSync(exe)) { tell({ t: 'error', text: 'bin/cloudflared.exe is missing' }); return; }
  tunnel = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
  let found = false;
  tunnel.stderr.on('data', (d) => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (!m || found) return;
    found = true;
    const link = `${m[0]}/?k=${srv.helperToken}`;
    clipboard.writeText(link);
    console.log('\nFriend link (copied to clipboard):\n' + link + '\n');
    tell({ t: 'status', text: 'Link copied. Send it to your friend.' });
  });
  tunnel.on('error', (e) => tell({ t: 'error', text: 'Tunnel: ' + e.message }));
  tunnel.on('exit', () => { tunnel = null; tell({ t: 'error', text: 'Tunnel closed. Restart the app.' }); });
}

function hotkeys() {
  const move = (dx, dy) => { const [x, y] = win.getPosition(); win.setPosition(x + dx, y + dy); };
  const keys = {
    H: () => (win.isVisible() ? win.hide() : win.showInactive()),
    A: () => srv.answer({ to: 'host' }),
    S: () => srv.answer({ to: 'host', screen: true }),
    E: () => srv.setSettings({ ai: !srv.settings.ai }),
    1: () => srv.signal('Need help'),
    2: () => srv.signal('Got it, thanks'),
    3: () => srv.signal('Shorter please'),
    G: () => srv.setSettings({ auto: !srv.settings.auto }),
    T: () => srv.setSettings({ style: srv.settings.style === 'hint' ? 'full' : 'hint' }),
    J: () => move(-60, 0), L: () => move(60, 0), I: () => move(0, -60), K: () => move(0, 60),
    U: () => tell({ t: 'scroll', by: -120 }), O: () => tell({ t: 'scroll', by: 120 }),
    V: () => tell({ t: 'mute-voice' }),
    M: () => {
      clickThrough = !clickThrough;
      setClickThrough(win, clickThrough);
      tell({ t: 'status', text: clickThrough ? 'Mouse passes through' : 'Mouse can use overlay' });
    },
    '-': () => win.setOpacity((opacity = Math.max(0.3, opacity - 0.1))),
    '=': () => win.setOpacity((opacity = Math.min(1, opacity + 0.1))),
    Q: () => app.quit(),
  };
  for (const [k, fn] of Object.entries(keys)) {
    if (!globalShortcut.register(`Control+Alt+${k}`, fn)) {
      console.warn(`Ctrl+Alt+${k} is already used by another program`);
    }
  }
}

async function start({ useTunnel = true } = {}) {
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    cb({ video: source, audio: 'loopback' }); // loopback = what comes out of your speakers
  });
  srv = await startServer({ onStatus: (text) => tell({ t: 'status', text }) });
  win = createOverlay();
  await win.loadFile(path.join(__dirname, 'overlay.html'), { query: { port: String(srv.port), k: srv.hostToken } });
  win.showInactive();
  hotkeys();
  // The "true" counts as a user gesture, which screen capture requires.
  await win.webContents.executeJavaScript('startCapture()', true)
    .catch((e) => tell({ t: 'error', text: 'Capture: ' + e.message }));
  if (useTunnel) startTunnel(srv.port);
  return { win, srv };
}

function saveReport() {
  const text = srv.report();
  if (!text) return;
  const dir = path.join(__dirname, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `interview-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.md`);
  fs.writeFileSync(file, text);
  console.log('Report saved: ' + file);
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (tunnel) tunnel.kill();
  if (srv) { if (!process.env.COPILOT_TEST) saveReport(); srv.close(); }
});

if (!process.env.COPILOT_TEST) {
  if (!app.requestSingleInstanceLock()) app.quit();
  else app.whenReady().then(() => start()).catch((e) => { console.error(e); app.quit(); });
}

module.exports = { start, createOverlay, setClickThrough };
