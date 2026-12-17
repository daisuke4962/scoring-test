import { useEffect, useState } from 'react';

/** Counts down from what the server last said, so the clock moves between its messages. */
export function useCountdown(remainingMs: number | null, key: unknown): number | null {
  const [left, setLeft] = useState<number | null>(remainingMs);
  useEffect(() => {
    if (remainingMs == null) { setLeft(null); return; }
    const end = Date.now() + remainingMs;
    setLeft(remainingMs);
    const timer = window.setInterval(() => setLeft(Math.max(0, end - Date.now())), 500);
    return () => clearInterval(timer);
  }, [remainingMs, key]);
  return left;
}
export const mmss = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return { m: String(Math.floor(s / 60)), s: String(s % 60).padStart(2, '0') };
};
