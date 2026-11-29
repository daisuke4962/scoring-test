// The online link: a Cloudflare quick tunnel from a public https address to this PC.
//
// Kept apart from the rest of the server on purpose, so the poomsae app can take it as it is.
// It needs no account: cloudflared asks Cloudflare for a random *.trycloudflare.com address and
// forwards it here. The address changes every time, and Cloudflare promises no uptime, so this
// keeps the tunnel open while it is wanted, opens it again when it drops, and reports every change.
//
// Limits worth knowing (measured on 2026-11-29): a quick tunnel takes 200 requests in flight, and an
// open WebSocket counts as one for as long as it is open. Past that, Cloudflare answers 429.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';

export type TunnelState = 'off' | 'starting' | 'up' | 'error';
export interface TunnelStatus {
  state: TunnelState;
  url: string | null;         // https://<random>.trycloudflare.com, once known
  error: string | null;       // 'missing' | 'spawn' | 'exited' | 'timeout'
}

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
// cloudflared prints the address first and registers with Cloudflare's edge a moment later.
// The address works only after that, so "up" waits for it (or for this long, whichever is first).
const REGISTER_RE = /Registered tunnel connection/i;
const REGISTER_GRACE_MS = 8000;
const START_TIMEOUT_MS = 45000;

export class Tunnel {
  status: TunnelStatus = { state: 'off', url: null, error: null };
  private proc: ChildProcess | null = null;
  private wanted = false;
  private retry = 0;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private exe: string,
    private port: number,
    private onChange: (s: TunnelStatus) => void,
    private log: (...parts: unknown[]) => void = console.log,
  ) {}

  /** Open the tunnel, and keep it open until stop(). Calling it again while open does nothing. */
  start() {
    if (this.wanted) return;
    this.wanted = true;
    this.retry = 0;
    this.spawn();
  }

  /** Close the tunnel. Safe to call at any time, including while the process is exiting. */
  stop() {
    this.wanted = false;
    this.clearTimers();
    this.kill();
    this.set({ state: 'off', url: null, error: null });
  }

  private spawn() {
    this.clearTimers();
    if (!existsSync(this.exe)) {
      this.log(`tunnel: cloudflared not found at ${this.exe}`);
      this.set({ state: 'error', url: null, error: 'missing' });
      this.wanted = false;   // nothing to retry until it is installed
      return;
    }
    this.set({ state: 'starting', url: null, error: null });
    let url: string | null = null;
    let proc: ChildProcess;
    try {
      // 127.0.0.1, not localhost: the server listens on IPv4, and localhost may resolve to ::1.
      proc = spawn(this.exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.log('tunnel: could not start cloudflared', err);
      this.set({ state: 'error', url: null, error: 'spawn' });
      this.again();
      return;
    }
    this.proc = proc;

    const up = () => {
      if (this.proc !== proc || !url || this.status.state === 'up') return;
      this.retry = 0;
      this.clearTimers();
      this.log(`tunnel: up at ${url}`);
      this.set({ state: 'up', url, error: null });
    };
    const onOutput = (buf: Buffer) => {
      const text = String(buf);
      const m = text.match(URL_RE);
      if (m && !url) {
        url = m[0];
        this.timers.push(setTimeout(up, REGISTER_GRACE_MS));
      }
      if (REGISTER_RE.test(text)) up();
      if (/\bERR\b/.test(text)) this.log('cloudflared:', text.trim().split('\n')[0]);
    };
    proc.stdout?.on('data', onOutput);
    proc.stderr?.on('data', onOutput);
    proc.on('error', err => {
      this.log('tunnel: cloudflared failed', err.message);
    });
    proc.on('exit', code => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (!this.wanted) return;
      this.log(`tunnel: cloudflared exited (${code})`);
      this.set({ state: 'error', url: null, error: 'exited' });
      this.again();
    });
    // No address at all after this long: start over.
    this.timers.push(setTimeout(() => {
      if (this.proc !== proc || this.status.state === 'up') return;
      this.log('tunnel: no address in time, starting again');
      this.kill();
      this.set({ state: 'error', url: null, error: 'timeout' });
      this.again();
    }, START_TIMEOUT_MS));
  }

  /** Try again after a pause that grows: 2, 4, 8, 16, then every 30 seconds. */
  private again() {
    if (!this.wanted) return;
    const delay = Math.min(30000, 2000 * 2 ** this.retry++);
    this.timers.push(setTimeout(() => { if (this.wanted) this.spawn(); }, delay));
  }

  private kill() {
    const p = this.proc;
    this.proc = null;
    if (p && p.exitCode === null) { try { p.kill(); } catch { /* already gone */ } }
  }

  private clearTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private set(s: TunnelStatus) {
    const same = s.state === this.status.state && s.url === this.status.url && s.error === this.status.error;
    this.status = s;
    if (!same) this.onChange(s);
  }
}

/** Did this request come in through Cloudflare (the online link) rather than the room's network? */
export function viaTunnel(headers: Record<string, string | string[] | undefined>): boolean {
  return Boolean(headers['cf-ray'] || headers['cf-connecting-ip']);
}
