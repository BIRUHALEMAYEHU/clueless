const { app, BrowserWindow, globalShortcut, desktopCapturer, session, screen, clipboard, ipcMain, safeStorage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// Installed: personal files go to %APPDATA%\\Clueless. From source: this folder.
const dataDir = process.env.DATA_DIR || (app.isPackaged ? app.getPath('userData') : __dirname);
process.env.DATA_DIR = dataDir;
const ai = require('./ai');
const { startServer } = require('./server');

let settingsWin, friendLink = '', linkError = '';
const OVERLAY_HEIGHT = 340;
let win, srv, tunnel, clickThrough = true, opacity = 0.92;

function createOverlay({ protect = true } = {}) {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 560;
  const w = new BrowserWindow({
    width, height: OVERLAY_HEIGHT,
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

// The AI key, encrypted by Windows for this user account.
const keyFile = path.join(dataDir, 'ai-key.bin');
function loadKey() {
  try { if (!ai.hasKey()) ai.setKey(safeStorage.decryptString(fs.readFileSync(keyFile))); } catch {}
}

const settingsState = () => ({ link: friendLink, linkError, hasKey: ai.hasKey() });
function pushState() { if (settingsWin) settingsWin.webContents.send('state', settingsState()); }

const actions = {
  state: settingsState,
  'copy-link': () => clipboard.writeText(friendLink),
  'save-key': async (key) => {
    try {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is not available, so the key was not saved.');
      await ai.checkKey(String(key));
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(keyFile, safeStorage.encryptString(String(key)));
      ai.setKey(String(key));
      srv.setSettings({ ai: true });
      pushState();
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  },
  'remove-key': () => { fs.rmSync(keyFile, { force: true }); ai.setKey(''); srv.setSettings({ ai: false }); pushState(); },
  getKey: () => shell.openExternal('https://console.groq.com/keys'),
  notes: () => openFolder('context'),
  reports: () => openFolder('reports'),
  hide: () => settingsWin && settingsWin.close(),
  quit: () => app.quit(),
};
ipcMain.handle('settings', (e, name, arg) => {
  if (!settingsWin || e.sender !== settingsWin.webContents || !Object.hasOwn(actions, name)) return undefined;
  return actions[name](arg);
});
function openFolder(name) {
  const dir = path.join(dataDir, name);
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
}

async function openSettings() {
  if (settingsWin) { settingsWin.show(); settingsWin.focus(); return settingsWin; }
  const w = (settingsWin = new BrowserWindow({
    width: 620, height: Math.min(780, screen.getPrimaryDisplay().workArea.height), title: 'Clueless',
    autoHideMenuBar: true, backgroundColor: '#eef1ef',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js') },
  }));
  w.setContentProtection(true); // it shows a private link
  w.on('closed', () => { settingsWin = null; });
  await w.loadFile(path.join(__dirname, 'settings.html'));
  return w;
}

// A new address takes a few seconds to exist. Opening it earlier fails, and the
// friend's computer may remember that failure, so wait before showing the link.
async function addressExists(host) {
  for (const end = Date.now() + 60000; Date.now() < end;) {
    try {
      const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) });
      if ((await r.json()).Answer) return;
    } catch {}
    await new Promise((done) => setTimeout(done, 1500));
  }
}

function startTunnel(port) {
  const exe = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'bin', 'cloudflared.exe');
  const fail = (text) => { linkError = text; friendLink = ''; tell({ t: 'error', text }); pushState(); };
  if (!fs.existsSync(exe)) { fail('cloudflared.exe is missing. Reinstall the app.'); return; }
  tunnel = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
  let found = false;
  tunnel.stderr.on('data', async (d) => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (!m || found) return;
    found = true;
    await addressExists(new URL(m[0]).hostname);
    if (!tunnel) return;
    friendLink = `${m[0]}/?k=${srv.helperToken}`;
    if (!app.isPackaged) console.log('\nFriend link:\n' + friendLink + '\n');
    tell({ t: 'status', text: 'Friend link ready (Ctrl+Alt+P)' });
    pushState();
  });
  tunnel.on('error', (e) => fail('Friend link failed: ' + e.message));
  tunnel.on('exit', () => { tunnel = null; fail('Friend link stopped. Check the internet and restart the app.'); });
}

// The overlay grows to fit long messages (up to 60% of the screen, never past its
// bottom edge) and shrinks back to its normal size afterwards.
ipcMain.on('overlay-height', (e, wanted) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const max = Math.max(OVERLAY_HEIGHT, Math.min(Math.round(area.height * 0.6), area.y + area.height - b.y));
  const height = Math.min(max, Math.max(OVERLAY_HEIGHT, Math.ceil(Number(wanted) || 0)));
  if (height !== b.height) win.setBounds({ ...b, height });
});

function hotkeys() {
  const move = (dx, dy) => { const [x, y] = win.getPosition(); win.setPosition(x + dx, y + dy); };
  const keys = {
    H: () => (win.isVisible() ? win.hide() : win.showInactive()),
    A: () => srv.answer({ to: 'host' }),
    S: () => srv.answer({ to: 'host', screen: true }),
    P: () => openSettings(),
    E: () => (ai.hasKey() ? srv.setSettings({ ai: !srv.settings.ai }) : openSettings()),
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
  loadKey();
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

// The installer sometimes leaves out the shortcuts, so add them if they are missing.
// The desktop one is only added on first run, in case the user deletes it later.
function ensureShortcuts() {
  if (!app.isPackaged) return;
  const link = { target: process.execPath, description: 'Clueless', appUserModelId: 'com.biruhalemayehu.clueless' };
  const menu = path.join(app.getPath('appData'), 'Microsoft/Windows/Start Menu/Programs/Clueless.lnk');
  const desktop = path.join(app.getPath('desktop'), 'Clueless.lnk');
  const marker = path.join(dataDir, 'first-run-done');
  try {
    if (!fs.existsSync(menu)) shell.writeShortcutLink(menu, 'create', link);
    if (!fs.existsSync(marker)) {
      if (!fs.existsSync(desktop)) shell.writeShortcutLink(desktop, 'create', link);
      fs.writeFileSync(marker, '');
    }
  } catch (e) { console.warn('Shortcuts:', e.message); }
}

function saveReport() {
  const text = srv.report();
  if (!text) return;
  const dir = path.join(dataDir, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `interview-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.md`);
  fs.writeFileSync(file, text);
  console.log('Report saved: ' + file);
}

app.on('window-all-closed', () => app.quit());

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (tunnel) tunnel.kill();
  if (srv) { if (!process.env.COPILOT_TEST) saveReport(); srv.close(); }
});

if (!process.env.COPILOT_TEST) {
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    // Opening the app again brings back its window.
    app.on('second-instance', () => { if (srv) openSettings(); });
    app.whenReady().then(ensureShortcuts).then(() => start()).then(openSettings).catch((e) => { console.error(e); app.quit(); });
  }
}

module.exports = { start, createOverlay, setClickThrough, openSettings };
