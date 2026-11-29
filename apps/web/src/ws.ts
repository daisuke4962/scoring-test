// Tiny WebSocket client with auto-reconnect. Same for phones and the instructor page.
//
// Two things a phone on the open internet needs that a phone in the room rarely did:
// - A connection can die without either end being told (a phone switching masts, a tunnel hiccup).
//   So every few seconds a ping goes out, and if nothing at all has come back for a while the socket
//   is dropped and a new one opened.
// - A press sent into a dead socket is lost. So a message sent with sendReliable() carries an id and
//   is kept until the server acknowledges that id, and everything not yet acknowledged is sent
//   again after each reconnect. The server counts each id once.
import type { ClientMessage, ServerMessage } from '@scoring-test/shared';

export type Listener = (msg: ServerMessage) => void;
type Reliable = Extract<ClientMessage, { id: string }>;

const PING_EVERY_MS = 3000;
const SILENT_LIMIT_MS = 9000;

export class Socket {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private stopped = false;
  private retry = 0;
  private lastHeard = 0;
  private pinger = 0;
  private pending = new Map<string, Reliable>();
  connected = false;
  onStatus: (connected: boolean) => void = () => {};
  /** How many reliable messages are still waiting for the server. */
  onPending: (count: number) => void = () => {};

  constructor(private hello: () => ClientMessage) {}

  start() {
    this.stopped = false;
    this.open();
    window.clearInterval(this.pinger);
    this.pinger = window.setInterval(() => this.heartbeat(), PING_EVERY_MS);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  stop() {
    this.stopped = true;
    window.clearInterval(this.pinger);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.pending.clear();
    this.ws?.close();
  }

  private open() {
    // An old socket that is being replaced must not reconnect behind our back when it finally closes.
    if (this.ws) { const old = this.ws; old.onclose = old.onmessage = old.onopen = old.onerror = null; try { old.close(); } catch { /* gone */ } }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.lastHeard = performance.now();
      this.connected = true;
      this.onStatus(true);
      ws.send(JSON.stringify(this.hello()));
      for (const m of this.pending.values()) ws.send(JSON.stringify(m));
    };
    ws.onmessage = ev => {
      this.lastHeard = performance.now();
      let msg: ServerMessage;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'pong') return;
      if (msg.type === 'ack') {
        if (this.pending.delete(msg.id)) this.onPending(this.pending.size);
        return;
      }
      for (const l of this.listeners) l(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.onStatus(false);
      if (this.stopped) return;
      const delay = Math.min(8000, 500 * 2 ** this.retry++);
      setTimeout(() => { if (this.ws === ws && !this.stopped) this.open(); }, delay);
    };
    ws.onerror = () => ws.close();
  }

  private heartbeat() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (performance.now() - this.lastHeard > SILENT_LIMIT_MS) { this.reconnectNow(); return; }
    ws.send(JSON.stringify({ type: 'ping' } satisfies ClientMessage));
  }

  /** Back from the background, a phone's socket is often dead without knowing it. Check at once. */
  private onVisible = () => {
    if (document.visibilityState !== 'visible' || this.stopped) return;
    if (performance.now() - this.lastHeard > PING_EVERY_MS * 1.5) this.reconnectNow();
  };

  private reconnectNow() {
    this.connected = false;
    this.onStatus(false);
    this.open();
  }

  send(msg: ClientMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Send now if possible, and again after every reconnect until the server acknowledges it. */
  sendReliable(msg: Reliable) {
    this.pending.set(msg.id, msg);
    this.onPending(this.pending.size);
    this.send(msg);
  }

  on(l: Listener) { this.listeners.add(l); return () => this.listeners.delete(l); }
}
