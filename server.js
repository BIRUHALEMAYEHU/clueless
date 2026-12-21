// Local server: serves the friend's page and relays messages between the
// friend ("helper") and the overlay ("host"). Listens on 127.0.0.1 only; the
// Cloudflare tunnel is what makes it reachable, and every request needs a token.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const ai = require('./ai');

const AUDIO = 1, JPEG = 2, AUDIO_RELAY = 3, SNAP = 4;

function startServer({ port = 0, onStatus = () => {} } = {}) {
  const hostToken = crypto.randomBytes(16).toString('hex');
  const helperToken = crypto.randomBytes(16).toString('hex');
  let host = null, helper = null, answering = null;
  const transcript = [];
  const settings = { ai: ai.hasKey(), style: 'hint', auto: false, quality: 'balanced' };
  const snippetFile = process.env.SNIPPETS_FILE || path.join(process.env.DATA_DIR || __dirname, 'snippets.json');
  const session = createSession();
  let autoTimer, snapWaiter;

  const sendTo = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const both = (msg) => { sendTo(host, msg); sendTo(helper, msg); };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/' || url.searchParams.get('k') !== helperToken) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    fs.createReadStream(path.join(__dirname, 'helper.html')).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const k = new URL(req.url, 'http://x').searchParams.get('k');
    const role = k === hostToken ? 'host' : k === helperToken ? 'helper' : null;
    if (!role) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, role));
  });

  function connect(ws, role) {
    if (role === 'host') { host = ws; sendTo(ws, { t: 'settings', ...settings }); }
    else {
      if (helper) helper.close(4000, 'replaced');
      helper = ws;
      sendTo(ws, { t: 'history', lines: transcript });
      sendTo(ws, { t: 'settings', ...settings });
      sendTo(ws, { t: 'snippets', list: loadSnippets() });
      onStatus('Friend connected');
    }
    if (host && helper) sendTo(host, { t: 'helper-joined' });
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});
    ws.on('message', (data, binary) => (binary ? onBinary(role, data) : onJson(role, data)));
    ws.on('close', () => {
      if (role === 'host' && host === ws) host = null;
      if (role === 'helper' && helper === ws) {
        helper = null;
        sendTo(host, { t: 'helper-left' });
        onStatus('Friend disconnected');
      }
    });
  }

  function onBinary(role, data) {
    if (role !== 'host') return;
    const kind = data[0];
    if (kind === SNAP) { if (snapWaiter) snapWaiter(data.subarray(1)); return; }
    if ((kind === JPEG || kind === AUDIO_RELAY) && helper && helper.readyState === 1) {
      // Drop frames rather than building up lag on a slow connection.
      if (kind === AUDIO_RELAY || helper.bufferedAmount < 500000) helper.send(data);
    }
    if (kind === AUDIO || kind === AUDIO_RELAY) transcribe(data.subarray(1));
  }

  // Transcriptions run one after another so lines stay in order.
  let queue = Promise.resolve();
  function transcribe(audio) {
    if (!settings.ai || !ai.hasKey()) return;
    queue = queue.then(async () => {
      try {
        const text = await ai.transcribe(audio);
        if (!text) return;
        transcript.push(text);
        if (transcript.length > 400) transcript.shift();
        session.add('heard', text);
        both({ t: 'line', text });
        if (settings.auto) autoAnswer();
      } catch (e) { both({ t: 'error', text: 'Transcription: ' + e.message }); }
    });
  }

  // Wait for a pause, because one question often arrives as several lines.
  function autoAnswer() {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
      if (!settings.auto || !settings.ai) return;
      if (answering) { autoAnswer(); return; }
      if (ai.isQuestion(transcript.slice(-2).join(' '))) answer({ to: helper ? 'helper' : 'host', auto: true });
    }, 1500);
  }

  function setSettings(m) {
    if (['hint', 'full'].includes(m.style)) settings.style = m.style;
    if (['sharp', 'balanced', 'light'].includes(m.quality)) settings.quality = m.quality;
    if (typeof m.auto === 'boolean') settings.auto = m.auto;
    if (typeof m.ai === 'boolean') {
      settings.ai = m.ai && ai.hasKey();
      if (m.ai && !ai.hasKey()) both({ t: 'error', text: 'No AI key saved yet' });
      if (!settings.ai) { clearTimeout(autoTimer); if (answering) answering.abort(); }
    }
    both({ t: 'settings', ...settings });
  }

  // Saved answers live on this PC because the friend's link changes every time.
  function loadSnippets() {
    try { return JSON.parse(fs.readFileSync(snippetFile, 'utf8')); } catch { return []; }
  }
  function saveSnippets(list) {
    if (!Array.isArray(list)) return;
    const clean = list.slice(0, 100).map((s) => ({ title: String(s?.title || '').slice(0, 80), text: String(s?.text || '').slice(0, 4000) }));
    fs.writeFileSync(snippetFile, JSON.stringify(clean, null, 2));
  }

  // Silent message from the candidate to the friend.
  function signal(text) {
    const online = helper && helper.readyState === 1;
    if (online) sendTo(helper, { t: 'signal', text });
    sendTo(host, online ? { t: 'status', text: 'Sent: ' + text } : { t: 'error', text: 'Friend is offline' });
  }

  // Ask the overlay for one sharp picture of the screen (the overlay itself is not in it).
  function snapshot() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { snapWaiter = null; reject(new Error('no picture of the screen')); }, 5000);
      snapWaiter = (jpeg) => { clearTimeout(timer); snapWaiter = null; resolve(Buffer.from(jpeg)); };
      sendTo(host, { t: 'snap' });
    });
  }

  function onJson(role, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (role === 'host') {
      if (m.t === 'rtc') sendTo(helper, m);
    } else if (m.t === 'rtc' || m.t === 'note' || m.t === 'cue' || m.t === 'talk') {
      sendTo(host, m);
      if (m.t === 'talk') { if (m.on) session.add('friend spoke', ''); }
      else if (m.t !== 'rtc') session.add(m.t === 'cue' ? 'cue' : 'friend', String(m.text || ''));
    } else if (m.t === 'save-snippets') {
      saveSnippets(m.list);
    } else if (m.t === 'settings') {
      setSettings(m);
    } else if (m.t === 'ask') {
      answer({ question: String(m.question || '').slice(0, 4000), to: 'helper', screen: Boolean(m.screen) });
    }
  }

  // to: 'helper' sends the draft to the friend for review; 'host' goes straight to the overlay.
  async function answer({ question = '', to = 'host', screen = false, auto = false } = {}) {
    const out = (msg) => sendTo(to === 'host' ? host : helper, msg);
    if (!settings.ai) { out({ t: 'error', text: ai.hasKey() ? 'AI is off' : 'No AI key saved yet' }); return; }
    if (answering) answering.abort();
    const ctl = (answering = new AbortController());
    out({ t: 'ai', text: '', done: false, auto });
    let text = '';
    try {
      const image = screen ? await snapshot() : null;
      for await (const piece of ai.answer({ question, transcript, signal: ctl.signal, style: settings.style, image })) {
        if (ctl.signal.aborted) return;
        text += piece;
        out({ t: 'ai', text, done: false, auto });
      }
      out({ t: 'ai', text, done: true, auto });
      if (to === 'host') session.add('AI', text);
    } catch (e) {
      if (!ctl.signal.aborted) out({ t: 'error', text: 'AI: ' + e.message });
    } finally { if (answering === ctl) answering = null; }
  }

  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 20000);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      port: server.address().port,
      hostToken, helperToken, answer, settings, setSettings, signal, report: session.report,
      close: () => { clearInterval(beat); clearTimeout(autoTimer); for (const c of wss.clients) c.terminate(); server.close(); },
    }));
  });
}

// Timeline for the debrief: what was asked, and what help arrived when.
function createSession() {
  const t0 = Date.now(), events = [];
  function add(who, text) {
    if (who !== 'friend spoke' && !text.trim()) return;
    const last = events[events.length - 1];
    // The friend's typing arrives letter by letter; keep one entry per burst.
    if (who === 'friend' && last && last.who === 'friend' && Date.now() - last.end < 5000) {
      last.text = text; last.end = Date.now(); return;
    }
    events.push({ who, text, at: Date.now(), end: Date.now() });
  }
  function report() {
    if (!events.length) return '';
    const clock = (ms) => { const s = Math.round((ms - t0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const waits = [];
    let asked = null, questions = 0;
    for (const e of events) {
      if (e.who === 'heard') { if (ai.isQuestion(e.text)) { questions++; asked = e.at; } }
      else if (asked) { waits.push((e.at - asked) / 1000); asked = null; }
    }
    waits.sort((x, y) => x - y);
    const help = events.filter((e) => e.who !== 'heard').length;
    return [
      '# Mock interview: what the shared screen did not show', '',
      `- Started: ${new Date(t0).toLocaleString()}`,
      `- Questions detected (approximate): ${questions}`,
      `- Times help was given: ${help}`,
      waits.length ? `- Typical time from question to first help: ${waits[Math.floor(waits.length / 2)].toFixed(1)} s` : '',
      '', '## Timeline', '',
      ...events.map((e) => `- **${clock(e.at)} ${e.who}** ${e.text.trim().replace(/\s*\n\s*/g, ' / ')}`), '',
    ].join('\n');
  }
  return { add, report };
}

module.exports = { startServer };
