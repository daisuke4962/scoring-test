// Keep a phone's screen on while it is being used to score. Only works over https (online mode) and
// on localhost; in the room, over plain http, browsers refuse it and trainees turn auto-lock off.
// The browser drops the lock whenever the page is hidden, so it is taken again on coming back.
// Kept free of the rest of the app so the poomsae app can take it as it is.

interface Sentinel { release(): Promise<void> }
type WakeNav = Navigator & { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } };

let wanted = false;
let lock: Sentinel | null = null;

async function take() {
  const nav = navigator as WakeNav;
  if (!wanted || lock || !nav.wakeLock || document.visibilityState !== 'visible') return;
  try {
    const l = await nav.wakeLock.request('screen');
    lock = l;
    (l as unknown as EventTarget).addEventListener?.('release', () => { if (lock === l) lock = null; });
  } catch { /* not allowed here (plain http) or refused; nothing to do */ }
}

/** Ask for the screen to stay on from now on. Call it from a tap. */
export function keepScreenOn() {
  if (!wanted) {
    wanted = true;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') take(); });
  }
  take();
}
