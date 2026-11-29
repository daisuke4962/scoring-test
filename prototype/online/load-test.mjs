// Connection-limit test for the quick tunnel.
//
//   node prototype/online/load-test.mjs <https://xxx.trycloudflare.com> <people> [seconds=60]
//
// Opens <people> WebSockets (staggered 50 ms apart). Each sends a ping every 2 s and a tap-sized
// message every 3 s, like a trainee. Meanwhile one plain page request goes out every second, to see
// whether open WebSockets use up the 200 in-flight request limit (an over-limit request gets 429).
import WebSocket from 'ws';

const [base, nArg, secArg] = process.argv.slice(2);
if (!base || !nArg) { console.error('usage: node load-test.mjs <url> <people> [seconds]'); process.exit(1); }
const N = Number(nArg), SECONDS = Number(secArg || 60);
const wsUrl = base.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';

const res = { opened: 0, failed: 0, closedEarly: 0, failReasons: {}, rtt: [], http: {} };
const socks = [];
const t0 = Date.now();

function open(i) {
  const ws = new WebSocket(wsUrl);
  let timers = [];
  ws.on('open', () => {
    res.opened++;
    ws.send(JSON.stringify({ type: 'hello', name: `bot-${i}`, bot: true }));
    timers.push(setInterval(() => ws.send(JSON.stringify({ type: 'ping', c: performance.now() })), 2000));
    timers.push(setInterval(() => ws.send(JSON.stringify({ type: 'tap', runId: 'bot', raw: 1.234, est: 1.234 })), 3000));
  });
  ws.on('message', d => { const m = JSON.parse(String(d)); if (m.type === 'pong') res.rtt.push(performance.now() - m.c); });
  let counted = false;
  const fail = k => { if (counted) return; counted = true; res.failed++; res.failReasons[k] = (res.failReasons[k] || 0) + 1; };
  ws.on('unexpected-response', (req, r) => { fail('HTTP ' + r.statusCode); req.destroy(); });
  ws.on('error', e => { if (!ws._wasOpen) fail(e.code || e.message); });
  ws.on('close', () => { timers.forEach(clearInterval); if (Date.now() - t0 < SECONDS * 1000 && ws._wasOpen) res.closedEarly++; });
  ws.once('open', () => { ws._wasOpen = true; });
  socks.push(ws);
}

for (let i = 0; i < N; i++) setTimeout(() => open(i), i * 50);

const probe = setInterval(async () => {
  try {
    const r = await fetch(base.replace(/\/$/, '') + '/api/state');
    res.http[r.status] = (res.http[r.status] || 0) + 1;
  } catch (e) { res.http.error = (res.http.error || 0) + 1; }
}, 1000);

const status = setInterval(() => {
  const live = socks.filter(s => s.readyState === WebSocket.OPEN).length;
  process.stdout.write(`\r${Math.round((Date.now() - t0) / 1000)}s  open now: ${live}/${N}  failed: ${res.failed}  page requests: ${JSON.stringify(res.http)}   `);
}, 1000);

setTimeout(() => {
  clearInterval(probe); clearInterval(status);
  const live = socks.filter(s => s.readyState === WebSocket.OPEN).length;
  const r = [...res.rtt].sort((a, b) => a - b);
  const p = q => r.length ? Math.round(r[Math.min(r.length - 1, Math.floor(r.length * q))]) : null;
  console.log('\n');
  console.log(JSON.stringify({
    people: N, seconds: SECONDS, openedEver: res.opened, openAtEnd: live, failed: res.failed, closedEarly: res.closedEarly,
    failReasons: res.failReasons, pageRequests: res.http, rttMs: { n: r.length, p50: p(0.5), p95: p(0.95), max: p(1) },
  }, null, 2));
  socks.forEach(s => s.terminate());
  setTimeout(() => process.exit(0), 300);
}, SECONDS * 1000);
