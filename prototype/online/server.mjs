// Online-mode prototype server. Not part of the app build.
//
//   node prototype/online/server.mjs            local only  (http://localhost:8790)
//   node prototype/online/server.mjs --tunnel   also opens a Cloudflare quick tunnel
//
// It answers three questions:
//   1. Is YouTube's playback position precise enough for judging? (taps on flashes, YouTube vs local file)
//   2. Can a phone on mobile data join through the tunnel?
//   3. How many people can be connected at once? (see load-test.mjs)
//
// The video never goes through the tunnel: /clip.mp4 and the host pages answer only local requests.
import express from 'express';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKS, LEAD, TOLERANCE } from './marks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, 'out');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.PORT || 8790);
const WANT_TUNNEL = process.argv.includes('--tunnel');
const SETTINGS = join(OUT, 'settings.json');
const LOG = join(OUT, `log-${new Date().toISOString().slice(0, 10)}.jsonl`);

let settings = existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, 'utf8')) : { youtubeId: '' };
let tunnelUrl = '';
let tunnelQr = '';
let tunnelState = WANT_TUNNEL ? 'starting' : 'off';

const log = rec => appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...rec }) + '\n');

// A request that came through Cloudflare carries these headers. Local requests never do.
const viaTunnel = req => Boolean(req.headers['cf-ray'] || req.headers['cf-connecting-ip']);
const localOnly = (req, res, next) => viaTunnel(req) ? res.status(404).end() : next();

const app = express();
app.use(express.json());
app.get('/', (_req, res) => res.sendFile(join(here, 'public', 'trainee.html')));
app.get('/host', localOnly, (_req, res) => res.sendFile(join(here, 'public', 'host.html')));
app.get('/clip.mp4', localOnly, (_req, res) => res.sendFile(join(OUT, 'sync-clip.mp4')));

app.get('/api/state', (req, res) => {
  res.json({ youtubeId: settings.youtubeId, marks: MARKS, lead: LEAD, tolerance: TOLERANCE, viaTunnel: viaTunnel(req) });
});
app.get('/api/host', localOnly, (_req, res) => {
  res.json({ ...settings, tunnelUrl, tunnelQr, tunnelState, clients: clientList(), runs: summarizeRuns() });
});
app.post('/api/youtube', localOnly, (req, res) => {
  const id = parseYoutubeId(String(req.body?.id || ''));
  if (!id) return res.status(400).json({ error: 'not a YouTube URL or ID' });
  settings.youtubeId = id;
  writeFileSync(SETTINGS, JSON.stringify(settings, null, 2));
  res.json({ youtubeId: id });
});
// sendBeacon from a page that is going away (it cannot rely on the WebSocket any more).
app.post('/api/diag', express.text({ type: '*/*', limit: '8kb' }), (req, res) => {
  try { log({ type: 'diag-beacon', ...JSON.parse(req.body) }); } catch {}
  res.status(204).end();
});
app.post('/api/reset', localOnly, (_req, res) => { runs.clear(); res.json({ ok: true }); });

function parseYoutubeId(s) {
  s = s.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
  return m ? m[1] : '';
}

// ---- connections -------------------------------------------------------------------------
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const clients = new Map();   // ws -> info
let nextId = 1;

wss.on('connection', (ws, req) => {
  const info = { id: nextId++, name: '', ua: '', bot: false, via: viaTunnel(req) ? 'tunnel' : 'local', rtt: [], joinedAt: Date.now() };
  clients.set(ws, info);
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong', c: msg.c })); return; }
    if (msg.type === 'rtt') { info.rtt.push(msg.ms); if (info.rtt.length > 30) info.rtt.shift(); return; }
    if (msg.type === 'hello') {
      Object.assign(info, { key: String(msg.key || ''), name: String(msg.name || '').slice(0, 40), ua: String(msg.ua || '').slice(0, 200), bot: Boolean(msg.bot) });
      if (!info.bot) log({ type: 'hello', client: info.id, key: info.key, name: info.name, ua: info.ua, via: info.via, reconnect: Boolean(msg.reconnect) });
      return;
    }
    if (info.bot) return;
    if (msg.type === 'diag') { const { type, ...rest } = msg; log({ type: 'diag', client: info.id, ...rest }); return; }
    if (msg.type === 'run-start') {
      // A resent run-start after reconnecting must not wipe the taps already received.
      if (!runs.has(msg.runId)) runs.set(msg.runId, { runId: msg.runId, client: info.id, name: info.name, ua: info.ua, via: info.via, mode: msg.mode, how: msg.how, taps: [], tapIds: new Set(), samples: null, startedAt: Date.now() });
      log({ type: 'run-start', client: info.id, ...msg });
    } else if (msg.type === 'tap') {
      // Every tap has an ID and is acknowledged. The phone resends unacknowledged taps after a
      // reconnect, so the same tap may arrive twice; it only counts once.
      const run = runs.get(msg.runId);
      const dup = run ? run.tapIds.has(msg.id) : false;
      if (run && !dup) { run.tapIds.add(msg.id); run.taps.push({ raw: msg.raw, est: msg.est }); }
      ws.send(JSON.stringify({ type: 'ack', id: msg.id }));
      log({ type: 'tap', client: info.id, dup, ...msg });
    } else if (msg.type === 'samples') {
      const run = runs.get(msg.runId);
      if (run) run.samples = msg.samples;
      if (msg.id) ws.send(JSON.stringify({ type: 'ack', id: msg.id }));
      log({ type: 'samples', client: info.id, runId: msg.runId, n: msg.samples?.length });
      writeFileSync(join(OUT, `samples-${msg.runId}.json`), JSON.stringify(msg.samples));
    } else if (msg.type === 'note') {
      const run = runs.get(msg.runId);
      if (run) run.how = msg.how ?? run.how;
      log({ type: 'note', client: info.id, ...msg });
    }
  });
  ws.on('close', (code, reason) => {
    clients.delete(ws);
    if (!info.bot) log({ type: 'close', client: info.id, key: info.key, code, reason: String(reason || ''), openSec: Math.round((Date.now() - info.joinedAt) / 1000) });
  });
});

function clientList() {
  const list = [...clients.values()];
  const people = list.filter(c => !c.bot).map(c => ({ id: c.id, name: c.name, ua: c.ua, via: c.via, rtt: median(c.rtt) }));
  return { total: list.length, bots: list.length - people.length, people };
}

// ---- analysis ----------------------------------------------------------------------------
const runs = new Map();

/** For each mark, the first tap inside the judging window. Delta = tap time - mark, in seconds. */
function matchTaps(times) {
  const deltas = [];
  let extra = times.length;
  for (const m of MARKS) {
    const hit = times.filter(t => t >= m - LEAD && t <= m + TOLERANCE).sort((a, b) => a - b)[0];
    if (hit !== undefined) { deltas.push(hit - m); extra--; } else deltas.push(null);
  }
  return { deltas, extra };
}

/**
 * How fresh the reported position is. While the video plays, position - wall clock should stay constant.
 * holdMs: longest time the reported value stayed the same. spread: p95 of |offset - median| in ms.
 */
function sampleStats(samples) {
  if (!samples || samples.length < 20) return null;
  // Split into stretches of uninterrupted playback; a buffering stall (playing = 0) ends a stretch.
  const segs = [];
  let cur = [];
  for (const s of samples) {   // [perfMs, raw, playing]
    if (s[2]) cur.push(s); else if (cur.length) { segs.push(cur); cur = []; }
  }
  if (cur.length) segs.push(cur);
  let hold = 0, changes = 0, durMs = 0;
  const dev = [];
  for (const seg of segs) {
    if (seg.length < 10) continue;
    let holdStart = seg[0][0], last = seg[0][1];
    for (const [p, v] of seg) {
      if (v !== last) { hold = Math.max(hold, p - holdStart); holdStart = p; last = v; changes++; }
    }
    durMs += seg.at(-1)[0] - seg[0][0];
    const offsets = seg.map(([p, v]) => v * 1000 - p);
    const med = median(offsets);
    for (const o of offsets) dev.push(Math.abs(o - med));
  }
  if (!durMs) return null;
  dev.sort((a, b) => a - b);
  return {
    holdMs: Math.round(hold), updatesPerSec: +(changes / (durMs / 1000)).toFixed(1),
    spreadP95Ms: Math.round(dev[Math.floor(dev.length * 0.95)]), stalls: Math.max(0, segs.length - 1),
  };
}

function stats(deltas) {
  const d = deltas.filter(x => x !== null);
  if (!d.length) return { hits: 0 };
  const mean = d.reduce((a, b) => a + b, 0) / d.length;
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / d.length);
  return { hits: d.length, meanMs: Math.round(mean * 1000), sdMs: Math.round(sd * 1000), minMs: Math.round(Math.min(...d) * 1000), maxMs: Math.round(Math.max(...d) * 1000) };
}

function summarizeRuns() {
  return [...runs.values()].sort((a, b) => b.startedAt - a.startedAt).map(r => {
    const raw = matchTaps(r.taps.map(t => t.raw));
    const est = matchTaps(r.taps.map(t => t.est));
    return {
      runId: r.runId, name: r.name, via: r.via, mode: r.mode, how: r.how, ua: r.ua, taps: r.taps.length, marks: MARKS.length,
      raw: { ...stats(raw.deltas), extra: raw.extra, deltas: raw.deltas.map(x => x === null ? null : Math.round(x * 1000)) },
      est: { ...stats(est.deltas), extra: est.extra, deltas: est.deltas.map(x => x === null ? null : Math.round(x * 1000)) },
      position: sampleStats(r.samples),
    };
  });
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

// ---- tunnel ------------------------------------------------------------------------------
let tunnelProc = null;
function startTunnel() {
  const exe = join(here, 'bin', 'cloudflared.exe');
  if (!existsSync(exe)) { tunnelState = 'missing cloudflared.exe'; console.error('bin/cloudflared.exe not found'); return; }
  tunnelProc = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { windowsHide: true });
  const onData = async buf => {
    const text = String(buf);
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && !tunnelUrl) {
      tunnelUrl = m[0];
      tunnelQr = await QRCode.toDataURL(tunnelUrl, { margin: 1, width: 360 });
      tunnelState = 'up';
      console.log(`\n  tunnel: ${tunnelUrl}\n`);
      log({ type: 'tunnel', url: tunnelUrl });
    }
    if (/ERR|error/i.test(text)) process.stderr.write('[cloudflared] ' + text);
  };
  tunnelProc.stdout.on('data', onData);
  tunnelProc.stderr.on('data', onData);
  tunnelProc.on('exit', code => { tunnelState = `stopped (${code})`; tunnelUrl = ''; console.log('cloudflared exited', code); });
}

function shutdown() {
  if (tunnelProc && !tunnelProc.killed) tunnelProc.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => { if (tunnelProc && !tunnelProc.killed) tunnelProc.kill(); });

server.listen(PORT, () => {
  console.log(`  host page: http://localhost:${PORT}/host`);
  console.log(`  log:       ${LOG}`);
  if (WANT_TUNNEL) startTunnel();
});
