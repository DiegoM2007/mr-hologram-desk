// Runs the desk from your own PC, with Claude Code answering instead of an API key.
//
//   node tools/claude-bridge.mjs              for the headset, on your home network (HTTPS)
//   node tools/claude-bridge.mjs --local      for this PC only (http://localhost:8443)
//   node tools/claude-bridge.mjs --new-code   makes a new pairing code
//
// For your own use only: requests count against the plan that this PC's Claude Code is signed in to.
// Claude gets no tools here, so it can't read files or run commands. It can only answer with model edits.
//
// With whisper.cpp on this PC, speech is turned into text here instead of in the headset's browser. Put its folder,
// with program/ and models/ in it, in .private/bridge/whisper.txt or DESK_WHISPER. Recordings are never saved.
//
// Models that Claude builds are also kept on this PC, in .private/builds or the folder named in
// .private/bridge/builds.txt or DESK_BUILDS. The page sends them. Claude can't reach that folder.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEM, TOOLS } from '../voice.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRIVATE = path.join(ROOT, '.private', 'bridge');
const LOCAL = process.argv.includes('--local');
const PORT = Number(process.env.DESK_PORT) || 8443;
const MODEL = process.env.DESK_MODEL || 'sonnet';
const CLAUDE = process.env.DESK_CLAUDE || 'claude';      // a .mjs file here is a fake, for tests
const REPLY_LIMIT = 300_000;                             // ms
const MAX_BODY = 1_500_000;                                // bytes
const MAX_BUILD = 80_000_000;                             // bytes
const MAX_AUDIO = 700_000;                               // bytes, about 20 s
const MAX_WRONG = 10;                                    // wrong codes, then the bridge must be restarted

const PROTOCOL = `

You have no callable tools here. Instead, reply with one JSON object and nothing else, with no code fence:
{"say": "what to read aloud", "actions": [{"tool": "edit_parts", "input": {}}], "more": false}

- "actions" run in order. Use an empty list when nothing should change.
- Set "more" to true only when you need the results before you can finish, for example the parts of a model you just switched to. You then get a <results> block and reply again in the same format. "say" is only read aloud when "more" is false.
- look_at_whiteboard and look_at_sketch give you a picture together with the <results> block, so always set "more" to true with them.
- If an action fails you get its error in a <results> block. Correct it.

The tools, with the JSON schema of each input:
${TOOLS.map((t) => `${t.name}: ${t.description}\n${JSON.stringify(t.inputSchema)}`).join('\n')}`;

mkdirSync(PRIVATE, { recursive: true });

/* ---------------------------------------------------------- pairing code */
const codeFile = path.join(PRIVATE, 'code.txt');
if (process.argv.includes('--new-code') || !existsSync(codeFile)) {
  writeFileSync(codeFile, String(randomInt(0, 1e8)).padStart(8, '0'));
}
const CODE = readFileSync(codeFile, 'utf8').trim();
let wrong = 0;
function checkCode(given) {
  if (wrong >= MAX_WRONG) throw Object.assign(new Error('Too many wrong codes. Restart the bridge on your PC.'), { status: 429 });
  const a = Buffer.from(String(given ?? '').replace(/\D/g, '')), b = Buffer.from(CODE);
  if (a.length === b.length && timingSafeEqual(a, b)) { wrong = 0; return; }
  wrong++;
  throw Object.assign(new Error('That code is not right. Check the window on your PC.'), { status: 401 });
}

/* ----------------------------------------------------------- Claude Code */
// Only the plan sign-in is used: any API key on this PC is kept away from Claude Code.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/i.test(k)));
const cwd = path.join(tmpdir(), 'mr-hologram-desk-bridge');
mkdirSync(cwd, { recursive: true });

// How much of the plan is used, as Claude Code reports it with each reply. Kept so it shows at the next start.
const usageFile = path.join(PRIVATE, 'usage.json');
let usage = null;
try { usage = JSON.parse(readFileSync(usageFile, 'utf8')); } catch { /* no request yet */ }
function noteUsage(windows) {
  const pick = (w) => (Number.isFinite(w?.utilization) ? { used: w.utilization, resets: w.resetsAt * 1000 } : null);
  const next = { session: pick(windows?.five_hour), week: pick(windows?.seven_day) };
  if (!next.session && !next.week) return;
  usage = next;
  try { writeFileSync(usageFile, JSON.stringify(usage)); } catch { /* only for the next start */ }
}

let session = null;
function startSession() {
  const args = ['-p', '--model', MODEL, '--effort', 'low', '--tools', '', '--safe-mode', '--strict-mcp-config',
    '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--system-prompt', SYSTEM + PROTOCOL];
  const fake = CLAUDE.endsWith('.mjs');
  const child = spawn(fake ? process.execPath : CLAUDE, fake ? [CLAUDE, ...args] : args, { cwd, env, windowsHide: true });
  const s = { child, waiting: null, dead: false };
  const fail = (message) => {
    s.dead = true;
    if (session === s) session = null;
    s.waiting?.reject(new Error(message));
    s.waiting = null;
    child.kill();
  };
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      let m = null;
      try { m = JSON.parse(buffer.slice(0, end)); } catch { /* not a message */ }
      buffer = buffer.slice(end + 1);
      if (m?.type === 'system' && m.subtype === 'init') {
        if (m.apiKeySource && m.apiKeySource !== 'none') return fail('Claude Code is set to use an API key, so nothing was sent.');
        if (m.tools?.length) return fail('Claude Code started with tools, so nothing was sent.');
      }
      if (m?.type === 'rate_limit_event') noteUsage(m.rate_limit_info?.unifiedWindows);
      if (m?.type !== 'result') continue;
      if (m.is_error) return fail(explain(String(m.result ?? m.subtype)));
      s.waiting?.resolve(String(m.result ?? ''));
      s.waiting = null;
    }
  });
  child.stderr.on('data', () => {});
  child.stdin.on('error', () => {});
  child.on('error', (err) => fail(err.code === 'ENOENT' ? 'Claude Code is not installed on the PC.' : err.message));
  child.on('exit', () => { if (!s.dead) fail('Claude Code stopped. Try again.'); });
  return s;
}
function explain(text) {
  if (/authenticat|oauth|log ?in|401/i.test(text)) return 'Claude Code on your PC needs you to sign in again. Run: claude auth login';
  if (/limit/i.test(text)) return 'Your Claude plan’s limit was reached. ' + text.slice(0, 160);
  return 'Claude Code returned an error. ' + text.slice(0, 200);
}
function endSession() {
  const s = session;
  session = null;
  if (s) { s.dead = true; s.waiting?.reject(new Error('Stopped.')); s.waiting = null; s.child.kill(); }
}
function askClaude(text, image) {
  session ??= startSession();
  const s = session;
  if (s.waiting) throw Object.assign(new Error('Claude is still working on the last request.'), { status: 409 });
  return new Promise((resolve, reject) => {
    const limit = setTimeout(() => { reject(new Error('Claude took too long. Try again.')); if (session === s) endSession(); }, REPLY_LIMIT);
    s.waiting = {
      resolve: (v) => { clearTimeout(limit); resolve(v); },
      reject: (e) => { clearTimeout(limit); reject(e); },
    };
    const content = image ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } }, { type: 'text', text }] : text;
    s.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
  });
}
function parseReply(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  try {
    const r = JSON.parse(text.slice(from, to + 1));
    const actions = (Array.isArray(r.actions) ? r.actions : [])
      .filter((a) => TOOLS.some((t) => t.name === a?.tool))
      .map((a) => ({ tool: a.tool, input: a.input && typeof a.input === 'object' ? a.input : {} }));
    return { say: String(r.say ?? ''), actions, more: r.more === true };
  } catch { return null; }
}
async function reply(text, image) {
  return parseReply(await askClaude(text, image))
    ?? parseReply(await askClaude('That was not the JSON object I need. Reply again with only the JSON object.'))
    ?? (() => { throw new Error('Claude’s reply could not be read. Try saying it another way.'); })();
}

/* ---------------------------------------------------------- built models */
const buildsNote = path.join(PRIVATE, 'builds.txt');
const builds = (() => {
  const dir = process.env.DESK_BUILDS || (existsSync(buildsNote) ? readFileSync(buildsNote, 'utf8').trim() : '') || path.join(ROOT, '.private', 'builds');
  try { for (const sub of ['deleted', 'stl']) mkdirSync(path.join(dir, sub), { recursive: true }); return dir; }
  catch (err) { console.error('Built models can’t be kept in ' + dir + ': ' + err.message); return null; }
})();
// Files are named by the app's own random id, so a request can't point anywhere else. Their date is the build's own.
const BUILD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const buildFile = (id) => path.join(builds, id + '.desk');
const dateOf = (file) => { const s = statSync(file, { throwIfNoEntry: false }); return s ? Math.round(s.mtimeMs) : 0; };
function listBuilds() {
  const kept = {}, deleted = {};
  for (const name of readdirSync(builds)) {
    const id = name.slice(0, -5);
    if (name.endsWith('.desk') && BUILD_ID.test(id)) kept[id] = dateOf(buildFile(id));
  }
  for (const name of readdirSync(path.join(builds, 'deleted'))) {
    const [id, when] = name.split('.');
    if (BUILD_ID.test(id) && Number(when)) deleted[id] = Math.max(deleted[id] ?? 0, Number(when));
  }
  return { kept, deleted };
}
/** A new file in the "stl" folder. The name keeps only letters, digits, spaces and dashes, and nothing is ever replaced. */
async function saveStl(url, req) {
  const bytes = await readBytes(req, MAX_BUILD);
  if (bytes.length < 84 || bytes.length !== 84 + bytes.readUInt32LE(80) * 50) throw Object.assign(new Error('Bad request.'), { status: 400 });
  const plain = (url.searchParams.get('name') ?? '').normalize('NFC').replace(/[^\p{L}\p{N} -]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'modelo';
  const safe = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(plain) ? 'modelo ' + plain : plain;
  for (let n = 1; ; n++) {
    const name = safe + (n > 1 ? ` ${n}` : '') + '.stl';
    try { writeFileSync(path.join(builds, 'stl', name), bytes, { flag: 'wx' }); return { ok: true, name }; }
    catch (err) { if (err.code !== 'EEXIST' || n > 999) throw err; }
  }
}
async function handleBuilds(action, url, req, res, send) {
  if (action === 'stl') return send(200, await saveStl(url, req));
  const id = url.searchParams.get('id') ?? '', time = Number(url.searchParams.get('time'));
  if (action === 'list') return send(200, listBuilds());
  if (!BUILD_ID.test(id)) throw Object.assign(new Error('Bad request.'), { status: 400 });
  const file = buildFile(id);
  if (action === 'get') {
    if (!existsSync(file)) throw Object.assign(new Error('Not found.'), { status: 404 });
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': statSync(file).size });
    return createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }
  if (!Number.isSafeInteger(time) || time <= 0) throw Object.assign(new Error('Bad request.'), { status: 400 });
  if (action === 'put') {
    const bytes = await readBytes(req, MAX_BUILD);
    if (bytes.toString('latin1', 0, 4) !== 'HDB1') throw Object.assign(new Error('Bad request.'), { status: 400 });
    if (dateOf(file) < time) {                    // an older copy never replaces a newer one
      const part = path.join(builds, `${id}.${randomBytes(4).toString('hex')}.part`);
      writeFileSync(part, bytes);
      utimesSync(part, time / 1000, time / 1000);
      renameSync(part, file);                     // all or nothing
    }
    return send(200, { ok: true });
  }
  if (action === 'delete') {                      // nothing is erased: it goes to the "deleted" folder
    if (existsSync(file) && dateOf(file) <= time) renameSync(file, path.join(builds, 'deleted', `${id}.${time}.desk`));
    return send(200, { ok: true });
  }
  throw Object.assign(new Error('Not found.'), { status: 404 });
}

/* --------------------------------------------------------------- Whisper */
const whisperNote = path.join(PRIVATE, 'whisper.txt');
const whisper = (() => {
  const dir = process.env.DESK_WHISPER || (existsSync(whisperNote) ? readFileSync(whisperNote, 'utf8').trim() : '');
  if (!dir) return null;
  const program = ['program/Release/whisper-server.exe', 'program/whisper-server'].map((f) => path.join(dir, f)).find((f) => existsSync(f));
  const models = path.join(dir, 'models');
  const model = existsSync(models) && readdirSync(models).find((f) => f.endsWith('.bin'));
  if (!program || !model) { console.error('Whisper was not found in ' + dir); return null; }
  return { dir, program, model: path.join(models, model), child: null, url: null };
})();
/** Starts Whisper for this PC only, at an address that other programs and websites can't guess. */
function startWhisper() {
  if (whisper.url) return whisper.url;
  const starting = whisper.url = (async () => {
    const port = await new Promise((resolve, reject) => {
      const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    });
    const secret = '/' + randomBytes(16).toString('hex');
    const child = whisper.child = spawn(whisper.program, ['-m', whisper.model, '--host', '127.0.0.1', '--port', String(port), '--request-path', secret,
      '-t', '6', '-nt', '-sns', '-nf'], { cwd: whisper.dir, windowsHide: true, stdio: 'ignore' });
    let gone = false;
    const end = () => { gone = true; if (whisper.url === starting) whisper.url = null; };
    child.on('error', end).on('exit', end);
    for (let i = 0; i < 150 && !gone; i++) {
      try { await fetch(`http://127.0.0.1:${port}${secret}/`); return `http://127.0.0.1:${port}${secret}/inference`; }
      catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    end();
    child.kill();
    throw new Error('Whisper did not start on your PC.');
  })();
  return starting;
}
async function hear(wav, language) {
  const form = new FormData();
  form.append('file', new Blob([wav]), 'speech.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('language', language);
  form.append('prompt', language === 'es' ? 'Le hablo a Claude.' : 'Talking to Claude.');
  // Looking only at the length of the recording, instead of the usual 30 s, is about three times faster.
  form.append('audio_ctx', String(Math.min(1500, Math.max(512, Math.ceil((wav.length / 32000) * 50) + 64))));
  try {
    const res = await fetch(await startWhisper(), { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
    const { text } = await res.json();
    if (typeof text !== 'string') throw new Error('no text');
    // Whisper describes noise in brackets, and invents subtitle credits when nobody speaks.
    const said = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪/g, ' ').replace(/\s+/g, ' ').trim();
    return /amara\.org|subt[ií]tul|¡?suscr[ií]bete/i.test(said) || !/[\p{L}\p{N}]/u.test(said) ? '' : said;
  } catch { throw new Error('Your PC could not turn that into text. Try again.'); }
}

/* ---------------------------------------------------------------- server */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function serveFile(url, res) {
  let name;
  try { name = decodeURIComponent(url.pathname).slice(1) || 'index.html'; } catch { name = ''; }
  // Only the app itself, never the rest of this folder.
  const allowed = name === 'index.html' || name === 'voice.js' || name === 'workshop.js' || name === 'physics.js' || /^models\/(?!.*(^|\/)\.)[^\\:]+$/.test(name);
  const file = path.join(ROOT, name);
  if (!allowed || !TYPES[path.extname(file)] || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  if (name === 'index.html') res.end(readFileSync(file, 'utf8').replace('<head>', '<head>\n<meta name="claude-bridge" content="1">'));
  else createReadStream(file).pipe(res);
}
async function readBytes(req, max) {
  if (Number(req.headers['content-length']) > max) throw Object.assign(new Error('That request is too large.'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > max) throw Object.assign(new Error('That request is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readBody(req) {
  const bytes = await readBytes(req, MAX_BODY);
  try { return JSON.parse(bytes.toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Bad request.'), { status: 400 }); }
}
async function handle(req, res) {
  const url = new URL(req.url, 'http://desk');
  if (req.method === 'GET') return serveFile(url, res);
  const send = (status, body) => { if (!res.writableEnded && !res.destroyed) res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
  try {
    if (req.method !== 'POST' || !url.pathname.startsWith('/claude/')) throw Object.assign(new Error('Not found.'), { status: 404 });
    checkCode(req.headers['x-desk-code']);          // a custom header, so other websites can't send it
    if (url.pathname === '/claude/hear' && whisper) {
      const wav = await readBytes(req, MAX_AUDIO);
      if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF') throw Object.assign(new Error('Bad request.'), { status: 400 });
      return send(200, { text: await hear(wav, url.searchParams.get('language') === 'en' ? 'en' : 'es') });
    }
    if (url.pathname.startsWith('/claude/builds/') && builds) return await handleBuilds(url.pathname.slice(15), url, req, res, send);
    const body = await readBody(req);
    if (url.pathname === '/claude/connect') {
      endSession();
      session = startSession();                     // warm, so the first request is quicker
      if (whisper) startWhisper().catch(() => {});
      return send(200, { ok: true, usage, hears: !!whisper, keeps: !!builds });
    }
    // The only pictures are the user's own drawings: PNGs.
    const picture = body.image === undefined || (typeof body.image === 'string' && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(body.image));
    if (url.pathname !== '/claude/ask' || typeof body.text !== 'string' || !picture) throw Object.assign(new Error('Bad request.'), { status: 400 });
    if (body.fresh && !session?.waiting) endSession();
    let done = false;
    res.on('close', () => { if (!done) { endSession(); session = startSession(); } });   // the user pressed Stop
    try {
      const answer = await reply(body.text, body.image);
      done = true;
      send(200, { ...answer, usage });
    } catch (err) { done = true; throw err; }
  } catch (err) { send(err.status ?? 502, { error: err.message, ...(err.status === 401 || err.status === 429 ? {} : { usage }) }); }
}

/* ----------------------------------------------------------------- start */
const lan = Object.entries(networkInterfaces())
  .filter(([name]) => !/tailscale|vethernet|wsl|virtual|vmware|loopback/i.test(name))
  .flatMap(([, list]) => list).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address);

/** A certificate made on this PC: WebXR and the microphone need HTTPS. */
function certificate() {
  const key = path.join(PRIVATE, 'key.pem'), cert = path.join(PRIVATE, 'cert.pem'), names = path.join(PRIVATE, 'names.txt');
  const wanted = lan.join(',');
  if (!existsSync(cert) || !existsSync(key) || !existsSync(names) || readFileSync(names, 'utf8') !== wanted) {
    const openssl = ['C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe'].find((f) => existsSync(f)) ?? 'openssl';
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365', '-subj', '/CN=MR Hologram Desk',
      '-addext', 'subjectAltName=' + ['DNS:localhost', ...lan.map((ip) => 'IP:' + ip)].join(','), '-keyout', key, '-out', cert], { stdio: 'ignore' });
    writeFileSync(names, wanted);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
const server = LOCAL ? http.createServer(handle) : https.createServer(certificate(), handle);
server.on('error', (err) => { console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is the bridge already running?` : err.message); process.exit(1); });
server.listen(PORT, LOCAL ? '127.0.0.1' : process.env.DESK_HOST || '0.0.0.0', () => {
  const links = LOCAL ? [`http://localhost:${PORT}`] : lan.map((ip) => `https://${ip}:${PORT}`);
  console.log(`\n  MR Hologram Desk, with Claude Code\n\n  Open:  ${links.join('\n     or  ')}\n  Code:  ${CODE.slice(0, 4)} ${CODE.slice(4)}\n\n  Voice: ${whisper ? 'Whisper, on this PC' : 'the headset’s browser'}\n  Your models: ${builds ?? 'only in the headset’s browser'}\n\n  Keep this window open. Press Ctrl+C to stop.\n`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { endSession(); process.exit(0); });
process.on('exit', () => whisper?.child?.kill());
