// Relay, access control and AI flow against a fake AI API. No internet needed.
const http = require('http');
const assert = require('assert');
const WebSocket = require('ws');

(async () => {
  const bodies = [];
  const fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url.endsWith('/audio/transcriptions')) return res.end(JSON.stringify({ text: 'How does your cache work?' }));
      if (req.url.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b' }, { id: 'qwen/qwen3.6-27b' }] }));
      bodies.push(JSON.parse(Buffer.concat(chunks)));
      res.write('data: {"choices":[{"delta":{"content":"SAY: "}}]}\n\ndata: {"choi');
      setTimeout(() => res.end('ces":[{"delta":{"content":"cache-aside"}}]}\n\ndata: [DONE]\n\n'), 50);
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.AI_KEY = 'test';
  process.env.AI_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  const fs = require('fs'), path = require('path');
  const dir = fs.mkdtempSync(path.join(__dirname, 'ctx-'));
  process.env.CONTEXT_DIR = path.relative(path.join(__dirname, '..'), dir);
  fs.writeFileSync(path.join(dir, 'a.md'), Array.from({ length: 30 }, (_, i) => `# Part ${i}\n${'filler '.repeat(100)}`).join('\n\n') + '\n\n# Cache\nRedis cache holds sessions');
  const ai = require('../ai');
  const picked = ai.notes('How does the cache work?');
  fs.rmSync(dir, { recursive: true });
  assert(/Redis cache/.test(picked) && picked.length < 9500, 'relevant notes must be kept');
  assert(ai.isQuestion('Walk me through the login flow') && !ai.isQuestion('Okay, sounds good.'));
  const snips = path.join(require('os').tmpdir(), `snips-${process.pid}.json`);
  process.env.SNIPPETS_FILE = snips;
  const srv = await require('../server').startServer();
  const base = `127.0.0.1:${srv.port}`;

  assert.equal((await fetch(`http://${base}/`)).status, 404);
  assert.equal((await fetch(`http://${base}/?k=${srv.hostToken}`)).status, 404);
  assert.equal((await fetch(`http://${base}/?k=${srv.helperToken}`)).status, 200);
  await new Promise((r) => { const w = new WebSocket(`ws://${base}/?k=bad`); w.on('error', r); w.on('open', () => assert.fail('bad token accepted')); });

  const open = (k) => new Promise((r) => {
    const w = new WebSocket(`ws://${base}/?k=${k}`);
    w.got = [];
    w.on('message', (d, bin) => w.got.push(bin ? { bin: d } : JSON.parse(d)));
    w.on('open', () => r(w));
  });
  const until = async (w, f) => {
    for (let i = 0; i < 100; i++) { const m = w.got.find(f); if (m) return m; await new Promise((r) => setTimeout(r, 30)); }
    assert.fail('timed out: ' + f);
  };
  const host = await open(srv.hostToken), helper = await open(srv.helperToken);
  await until(host, (m) => m.t === 'helper-joined');
  helper.send(JSON.stringify({ t: 'note', text: 'hello' }));
  await until(host, (m) => m.t === 'note' && m.text === 'hello');
  helper.send(JSON.stringify({ t: 'talk', on: true }));
  await until(host, (m) => m.t === 'talk' && m.on === true);
  host.send(Buffer.from([2, 9, 9]));
  await until(helper, (m) => m.bin && m.bin[0] === 2);
  host.send(Buffer.from([1, 9, 9]));
  await until(helper, (m) => m.t === 'line' && /cache/.test(m.text));
  assert(!helper.got.some((m) => m.bin && m.bin[0] === 1), 'audio must not be relayed while live');
  helper.send(JSON.stringify({ t: 'ask', question: '' }));
  await until(helper, (m) => m.t === 'ai' && m.done && m.text === 'SAY: cache-aside');
  assert(!host.got.some((m) => m.t === 'ai'), 'draft must stay with the friend');
  srv.answer({ to: 'host' });
  await until(host, (m) => m.t === 'ai' && m.done);

  // Screen reading: server asks for a picture and sends it to a vision model.
  host.on('message', (d, bin) => { if (!bin && JSON.parse(d).t === 'snap') host.send(Buffer.from([4, 255, 216, 255])); });
  helper.got.length = 0;
  helper.send(JSON.stringify({ t: 'ask', screen: true }));
  await until(helper, (m) => m.t === 'ai' && m.done);
  const last = bodies[bodies.length - 1];
  assert.equal(last.model, 'qwen/qwen3.6-27b');
  assert.equal(last.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,/9j/');

  // Auto draft goes to the friend after a question.
  helper.got.length = 0;
  helper.send(JSON.stringify({ t: 'settings', auto: true, style: 'full' }));
  await until(host, (m) => m.t === 'settings' && m.auto && m.style === 'full');
  host.send(Buffer.from([1, 9, 9]));
  await until(helper, (m) => m.t === 'ai' && m.done && m.auto);
  assert(/SAY:/.test(bodies[bodies.length - 1].messages[0].content), 'full style must be used');
  const report = srv.report();
  assert(/friend\*\* hello/.test(report) && /heard\*\* How does your cache/.test(report) && /Questions detected \(approximate\): 2/.test(report), report);

  // Signals, saved answers, and AI fully off.
  srv.signal('Need help');
  await until(helper, (m) => m.t === 'signal' && m.text === 'Need help');
  helper.send(JSON.stringify({ t: 'save-snippets', list: [{ title: 'Cache', text: 'cache-aside' }] }));
  helper.got.length = 0;
  helper.send(JSON.stringify({ t: 'settings', ai: false, quality: 'light' }));
  await until(helper, (m) => m.t === 'settings' && !m.ai && m.quality === 'light');
  host.send(Buffer.from([1, 9, 9]));
  helper.send(JSON.stringify({ t: 'ask' }));
  await until(helper, (m) => m.t === 'error' && m.text === 'AI is off');
  await new Promise((r) => setTimeout(r, 400));
  assert(!helper.got.some((m) => m.t === 'line' || m.t === 'ai'), 'nothing may reach the AI while it is off');
  const again = await open(srv.helperToken);
  await until(again, (m) => m.t === 'snippets' && m.list[0].text === 'cache-aside');
  fs.unlinkSync(snips);
  again.close();
  await until(host, (m) => m.t === 'helper-left');
  console.log('server: all passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
