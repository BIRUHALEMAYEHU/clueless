// Speech-to-text and answers through any OpenAI-compatible API (Groq by default).
const fs = require('fs');
const path = require('path');

function loadEnv(file = path.join(__dirname, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
loadEnv();

const cfg = () => ({
  key: process.env.AI_KEY || '',
  base: (process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
  model: process.env.AI_MODEL || 'openai/gpt-oss-120b',
  stt: process.env.STT_MODEL || 'whisper-large-v3-turbo',
  effort: process.env.AI_REASONING ?? 'low',
});
const hasKey = () => Boolean(cfg().key);
const setKey = (key) => { process.env.AI_KEY = key; };

// Ask the service whether it accepts this key, before saving it.
async function checkKey(key) {
  let res;
  try { res = await fetch(`${cfg().base}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) }); } catch { throw new Error('Could not reach the AI service. Check your internet.'); }
  if (res.status === 401) throw new Error('This key was not accepted. Copy it again from Groq.');
  await check(res);
}

async function check(res) {
  if (res.ok) return res;
  const body = await res.text();
  let msg = body.slice(0, 200);
  try { msg = JSON.parse(body).error.message; } catch {}
  throw new Error(`${res.status} ${msg}`);
}

// Whisper tends to invent these when a clip is nearly silent.
const PHANTOM = /^(thank you|thanks for watching|you|bye)[.! ]*$/i;

async function transcribe(audio) {
  const c = cfg();
  const form = new FormData();
  form.append('file', new Blob([audio], { type: 'audio/webm' }), 'a.webm');
  form.append('model', c.stt);
  form.append('language', 'en');
  form.append('response_format', 'json');
  form.append('prompt', 'Senior software engineer interview: architecture, APIs, databases, caching, concurrency.');
  const res = await check(await fetch(`${c.base}/audio/transcriptions`, {
    method: 'POST', headers: { Authorization: `Bearer ${c.key}` }, body: form,
    signal: AbortSignal.timeout(20000),
  }));
  const text = ((await res.json()).text || '').trim();
  return PHANTOM.test(text) ? '' : text;
}

// Project notes come from context/ (.md or .txt). When they are too long for the
// free tier's tokens-per-minute limit, keep the sections that best match the question.
const words = (s) => new Set((s.toLowerCase().match(/[a-z][a-z0-9_]{2,}/g) || []).filter((w) => !STOP.has(w)));
const STOP = new Set('the and for you your how what why when where which would with this that have has are was were does did can could should from into about tell explain describe there their they then than'.split(' '));

function notes(query = '', limit = 9000) {
  const dir = path.join(process.env.DATA_DIR || __dirname, process.env.CONTEXT_DIR || 'context');
  if (!fs.existsSync(dir)) return '';
  const parts = [];
  for (const f of fs.readdirSync(dir).filter((x) => /\.(md|txt)$/i.test(x)).sort()) {
    let cur = '';
    const flush = () => { if (cur.trim()) parts.push({ i: parts.length, text: `[${f}] ${cur.trim()}` }); cur = ''; };
    for (const para of fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n\s*\r?\n/)) {
      if (/^#/.test(para) || cur.length + para.length > 1200) flush();
      cur += para.slice(0, 3000) + '\n\n';
    }
    flush();
  }
  const q = words(query);
  for (const p of parts) p.score = [...words(p.text)].filter((w) => q.has(w)).length;
  let used = 0;
  return parts.sort((x, y) => y.score - x.score || x.i - y.i)
    .filter((p) => (used + p.text.length <= limit ? (used += p.text.length, true) : false))
    .sort((x, y) => x.i - y.i).map((p) => p.text).join('\n\n');
}

function isQuestion(text) {
  return /\?/.test(text) || /\b(how (would|do|did|does|can|could|should)|why (did|do|does|is|would|not)|what (is|are|would|happens|if)|can you|could you|tell me|walk me|explain|describe|talk about)\b/i.test(text);
}

// Free vision models change often, so ask the service what this key can use.
let visionModel;
async function findVisionModel() {
  if (process.env.VISION_MODEL) return process.env.VISION_MODEL;
  if (visionModel) return visionModel;
  const c = cfg();
  const res = await check(await fetch(`${c.base}/models`, { headers: { Authorization: `Bearer ${c.key}` }, signal: AbortSignal.timeout(10000) }));
  const ids = (await res.json()).data.map((m) => m.id);
  for (const re of [/qwen3\.\d+-27b/i, /llama-4-(maverick|scout)/i, /-vl-|vision/i]) {
    visionModel = ids.find((id) => re.test(id));
    if (visionModel) return visionModel;
  }
  throw new Error('No screen-reading model found. Set VISION_MODEL in .env');
}

const RULES = `You help a candidate in a senior software engineer interview.
Never invent personal experience or facts about the project. If the notes do not cover something, say so and give the general reasoning. The transcript comes from speech recognition, so fix obvious mishearings silently. No markdown.
Write everything so it can be read aloud as it stands: no symbols or code, "version 2" not "v2", and technical names spelled the way they are said, letter by letter with hyphens for abbreviations (A-P-I, web R-T-C, Next J-S, S-Q-L).`;

const STYLES = {
  hint: `Give only prompts the candidate can glance at while talking in their own words.
First line: the direct answer in at most 10 words.
Then 3-5 lines starting with "- ", at most 8 words each: key reasoning, one real trade-off, one failure case.`,
  full: `Format:
SAY: 2-4 short sentences in plain spoken English, direct answer first.
POINTS: 3-5 brief bullets with specifics and one real trade-off.
IF ASKED WHY: one or two sentences.`,
};

async function* answer({ question, transcript, signal, style = 'hint', image }) {
  const c = cfg();
  const n = notes(`${question} ${transcript.slice(-4).join(' ')}`);
  const user = [
    n && `Project notes:\n${n}`,
    `Interview so far:\n${transcript.join('\n').slice(-3000) || '(nothing yet)'}`,
    image && 'The image is the shared screen. Use the code, diagram or question shown on it.',
    question ? `Answer this: ${question}` : 'Answer the most recent question from the interviewer.',
  ].filter(Boolean).join('\n\n');
  const model = image ? await findVisionModel() : c.model;
  const body = {
    model, stream: true, max_tokens: image ? 3000 : 1200,
    messages: [
      { role: 'system', content: `${RULES}\n\n${STYLES[style] || STYLES.hint}` },
      { role: 'user', content: image
        ? [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image.toString('base64')}` } }]
        : user },
    ],
  };
  if (!image && c.effort) body.reasoning_effort = c.effort;
  if (/qwen/i.test(model)) body.reasoning_format = 'hidden';
  const res = await check(await fetch(`${c.base}/chat/completions`, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const d = line.replace(/^data:\s*/, '').trim();
      if (!line.startsWith('data:') || !d || d === '[DONE]') continue;
      const piece = JSON.parse(d).choices?.[0]?.delta?.content;
      if (piece) yield piece;
    }
  }
}

module.exports = { hasKey, setKey, checkKey, transcribe, answer, notes, isQuestion };
