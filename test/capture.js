// Is the overlay really missing from a shared screen? Paints it magenta and
// looks for it in a live screen stream (what browsers use for sharing) and in
// a still capture. The unprotected window is the control: it must be visible.
process.env.COPILOT_TEST = '1';
const path = require('path');
const { app, BrowserWindow, desktopCapturer, screen, session } = require('electron');
const { createOverlay, setClickThrough } = require('../main');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let rect;
const isMagenta = (a, g, c) => a > 200 && g < 80 && c > 200;

async function still() {
  const { width, height } = screen.getPrimaryDisplay().size;
  const [s] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
  const b = s.thumbnail.toBitmap();
  let n = 0;
  for (let i = 0; i < b.length; i += 4) if (isMagenta(b[i], b[i + 1], b[i + 2])) n++;
  return n;
}

app.whenReady().then(async () => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_r, cb) => {
    const [s] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    cb({ video: s });
  });
  const viewer = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await viewer.loadFile(path.join(__dirname, '..', 'overlay.html'));
  await viewer.webContents.executeJavaScript(`(async () => {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true });
    window.v = document.createElement('video'); v.muted = true; v.srcObject = s; await v.play();
  })()`, true);
  const stream = () => viewer.webContents.executeJavaScript(`(() => {
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    const x = c.getContext('2d'); x.drawImage(v, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    // Overlay area in captured pixels; magenta elsewhere is other screen content.
    const k = c.width / ${screen.getPrimaryDisplay().size.width}, R = ${JSON.stringify(rect)};
    let n = 0, outside = 0, lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      const px = (i / 4) % c.width / k, py = Math.floor(i / 4 / c.width) / k;
      const inside = px >= R.x && px < R.x + R.width && py >= R.y && py < R.y + R.height;
      if (d[i] > 200 && d[i+1] < 80 && d[i+2] > 200) { if (inside) n++; else outside++; }
      if (d[i] + d[i+1] + d[i+2] > 30) lit++;
    }
    return { n, outside, lit, share: +(n / (R.width * R.height * k * k)).toFixed(4) };
  })()`);

  async function measure(protect) {
    const w = createOverlay({ protect });
    await w.loadURL('data:text/html,<body style="margin:0;background:rgb(255,0,255)">');
    // The same spot without the overlay: whatever is pink here is not ours.
    const before = await stream();
    w.showInactive();
    await wait(2500);
    const r = { before, stream: await stream(), still: await still() };
    // The same again after the hotkeys that hide/show it and toggle the mouse.
    w.hide(); await wait(300); w.showInactive();
    setClickThrough(w, false); setClickThrough(w, true);
    w.setBounds({ ...w.getBounds(), height: 560 }); // the overlay grows for long messages
    await wait(1500);
    r.after = { stream: await stream(), still: await still() };
    w.destroy();
    await wait(500);
    console.log(protect ? 'protected  ' : 'unprotected', JSON.stringify(r));
    return r;
  }
  const probe = createOverlay(); rect = probe.getBounds(); probe.destroy();
  const off = await measure(false), on = await measure(true);
  const control = [off, off.after].every((r) => r.stream.n > 50000 && r.still > 50000);
  const hidden = [on, on.after].every((r) => r.stream.n < 500 && r.still < 500 && r.stream.lit > 10000);
  console.log(!control ? 'capture: INCONCLUSIVE, control window was not seen' : hidden ? 'capture: overlay is hidden' : 'capture: FAILED, overlay is visible');
  app.exit(control && hidden ? 0 : 1);
}).catch((e) => { console.error(e); app.exit(1); });
