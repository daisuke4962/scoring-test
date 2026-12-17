import { useEffect, useState } from 'react';
import { fmt, type Dict } from '../src/i18n';
import type { Info } from './types';

// How phones reach this PC. In the room the app cannot switch networks itself; the mode picks the
// setup steps to show and how many trainees fit in one group. Online opens the online link, and
// everyone takes part at once. Shared by the scoring test and the rules test.
export type RoomMode = 'wifi' | 'tether';
export type NetMode = RoomMode | 'online';
const NET_MODES: NetMode[] = ['wifi', 'tether', 'online'];
export const SEATS: Record<RoomMode, number> = { wifi: 5, tether: 4 };
const netLabel = (t: Dict, m: NetMode) => (m === 'wifi' ? t.netWifi : m === 'tether' ? t.netTether : t.netOnline);
const netSteps = (t: Dict, m: NetMode) => (m === 'wifi' ? t.stepsWifi : m === 'tether' ? t.stepsTether : t.stepsOnline);
function loadNetMode(): RoomMode {
  try { return localStorage.getItem('st.netMode') === 'tether' ? 'tether' : 'wifi'; } catch { return 'wifi'; }
}

/** The network mode, remembered on this PC. Online is the server's state, not a local choice. */
export function useNetMode(info: Info, setOnline: (on: boolean) => void) {
  const [roomMode, setRoomMode] = useState<RoomMode>(loadNetMode);
  const netMode: NetMode = info.online ? 'online' : roomMode;
  function chooseNetMode(m: NetMode) {
    if (m === 'online') { setOnline(true); return; }
    if (info.online) setOnline(false);
    setRoomMode(m);
    try { localStorage.setItem('st.netMode', m); } catch { /* private mode: just not remembered */ }
  }
  return { netMode, chooseNetMode };
}

/** The network card and the join card (QR code, session code, link), with the QR across the screen. */
export function JoinCards({ t, info, netMode, chooseNetMode, setOnline }: {
  t: Dict; info: Info; netMode: NetMode; chooseNetMode: (m: NetMode) => void; setOnline: (on: boolean) => void;
}) {
  const [addrIndex, setAddrIndex] = useState(0);
  const [bigQr, setBigQr] = useState(false);   // the QR across the whole screen, for a room
  const [copied, setCopied] = useState(false);
  const tunnel = info.tunnel;
  const address = info.addresses[addrIndex] ?? info.addresses[0];
  // What the big QR shows: the online link when online, the room's address otherwise.
  const bigTarget = netMode === 'online'
    ? (tunnel.url && tunnel.qr ? { url: tunnel.url, qr: tunnel.qr } : null)
    : (address ? { url: address.url, qr: address.qr } : null);
  // iPhone Personal Hotspot always hands out 172.20.10.x, so this PC being on one is easy to spot.
  const onIphoneHotspot = !!address?.address.startsWith('172.20.10.');

  useEffect(() => {
    if (!bigQr) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setBigQr(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bigQr]);
  function copyLink() {
    if (!tunnel.url) return;
    navigator.clipboard.writeText(tunnel.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  }

  return (
    <>
      <div className="card">
        <h2>{t.network}</h2>
        <div className="seg" role="group" aria-label={t.howPhonesConnect}>
          {NET_MODES.map(m => (
            <button key={m} aria-pressed={netMode === m} onClick={() => chooseNetMode(m)}>{netLabel(t, m)}</button>
          ))}
        </div>
        <ol className="steps">
          {netSteps(t, netMode).map(s => <li key={s}>{s}</li>)}
        </ol>
        {netMode === 'wifi' && onIphoneHotspot && (
          <div className="msg info">
            {t.onIphoneHotspot}{' '}
            <button style={{ color: 'inherit', textDecoration: 'underline', fontWeight: 700 }} onClick={() => chooseNetMode('tether')}>{t.switchToTether}</button>
          </div>
        )}
      </div>

      <div className="card">
        <h2>{t.join}</h2>
        {netMode === 'online' ? (
          tunnel.state === 'up' && tunnel.url && tunnel.qr ? (
            <>
              <button className="qr-open" onClick={() => setBigQr(true)} aria-label={t.showBig}>
                <img src={tunnel.qr} alt={t.qrAlt} />
              </button>
              <div className="code">{info.session}</div>
              <div className="tunnel-url">{tunnel.url}</div>
              <div className="row">
                <button className="btn primary" onClick={copyLink}>{copied ? t.copied : t.copyLink}</button>
                <button className="btn" onClick={() => setBigQr(true)}>{t.showBig}</button>
              </div>
            </>
          ) : tunnel.state === 'error' ? (
            <>
              <div className="msg err">{tunnel.error === 'missing' ? t.tunnelMissing : fmt(t.tunnelFailed, { why: tunnel.error ?? '' })}</div>
              {tunnel.error !== 'missing' && <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setOnline(true)}>{t.tryAgain}</button>}
            </>
          ) : <div className="status">{t.tunnelStarting}</div>
        ) : !address ? <div className="msg err">{t.noAddress}</div> : (
          <>
            <button className="qr-open" onClick={() => setBigQr(true)} aria-label={t.showBig}>
              <img src={address.qr} alt={t.qrAlt} />
            </button>
            <div className="code">{info.session}</div>
            <div className="url">{address.url}</div>
            <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setBigQr(true)}>{t.showBig}</button>
            {info.addresses.length > 1 && (
              <>
                <div className="status">{t.tryOtherNetwork}</div>
                <div className="row">
                  {info.addresses.map((a, i) => (
                    <button key={a.url} className={'btn' + (a === address ? ' primary' : '')} style={{ height: 36, fontSize: 13 }} onClick={() => setAddrIndex(i)}>
                      {a.label}{a.primary ? ' ★' : ''}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
      {bigQr && bigTarget && (
        <div className="qr-full" onClick={() => setBigQr(false)}>
          <img src={bigTarget.qr} alt={t.qrAlt} />
          <div className="qr-full-code">{info.session}</div>
          <div className="qr-full-url">{bigTarget.url}</div>
          <div className="qr-full-help">{t.bigQrHelp}</div>
        </div>
      )}
    </>
  );
}
