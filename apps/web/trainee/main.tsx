import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PROTOCOL_VERSION, type PhoneExam, type PhonePractice, type PracticeQuestion, type RulesMode, type JudgeResult, type Mark, type QuestionCue, type Side, type TapValue, type VideoInfo } from '@scoring-test/shared';
import { Socket } from '../src/ws';
import { fmt, say, serverError, sideLabel, useLang, valueLabel, type Msg } from '../src/i18n';
import { LangSelect } from '../src/LangSelect';
import { TapPanel, flash } from '../src/TapPanel';
import { ResultView } from '../src/ResultView';
import { Help } from '../src/Help';
import { YouTubeClip } from '../src/youtube';
import { keepScreenOn } from '../src/wakeLock';
import { RulesPhone } from './RulesPhone';

type Phase = 'join' | 'wait' | 'loading' | 'ready' | 'playing' | 'grace' | 'done' | 'result' | 'needsTap';
interface LocalTap { time: number; side: Side; value: TapValue }
// Where this phone plays the clip from: the file on the instructor's PC (in the room), its YouTube
// copy (joined through the online link), or nowhere (online, and the clip has no YouTube copy).
type Source = 'file' | 'yt' | 'none';

function App() {
  const { lang, setLang, t } = useLang();
  const params = new URLSearchParams(location.search);
  const [session] = useState(params.get('s') || '');
  const [name, setName] = useState(() => localStorage.getItem('st.name') || '');
  const [joined, setJoined] = useState(false);
  const [released, setReleased] = useState(false);   // this group has been let go
  const [connected, setConnected] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const [error, setError] = useState<Msg | null>(null);
  const [phase, setPhaseState] = useState<Phase>('join');
  const [video, setVideo] = useState<VideoInfo | null>(null);
  const [source, setSource] = useState<Source>('file');
  const [muted, setMuted] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [taps, setTaps] = useState<LocalTap[]>([]);
  const [outcome, setOutcome] = useState<{ marks: Mark[]; result: JudgeResult } | null>(null);
  // The rules test takes the phone over while the instructor runs an exam or opens practice.
  const [rulesMode, setRulesMode] = useState<RulesMode>('none');
  const [exam, setExam] = useState<PhoneExam | null>(null);
  const [practice, setPractice] = useState<PhonePractice | null>(null);
  const [practiceSet, setPracticeSet] = useState<{ ref: string; runId: string; questions: PracticeQuestion[] } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ytHostRef = useRef<HTMLDivElement>(null);
  const ytRef = useRef<YouTubeClip | null>(null);
  const sockRef = useRef<Socket | null>(null);
  const traineeIdRef = useRef<string | null>(sessionStorage.getItem('st.id'));
  // The socket and media listeners outlive renders, so what they need lives in refs.
  const phaseRef = useRef<Phase>('join');
  const cueRef = useRef<QuestionCue | null>(null);
  const sourceRef = useRef<Source>('file');
  const youtubeRef = useRef<string | null>(null);
  const toleranceRef = useRef(1);
  const graceRef = useRef<{ start: number; timer: number } | null>(null);
  const loadedUrlRef = useRef('');
  const unlockedRef = useRef(false);
  const playWantedRef = useRef<string | null>(null);   // Play arrived; start as soon as the clip is ready
  const tapSeq = useRef(0);
  const lastTap = useRef({ key: '', at: 0 });

  function setPhase(p: Phase) { phaseRef.current = p; setPhaseState(p); }
  function clearGrace() {
    if (graceRef.current) { clearTimeout(graceRef.current.timer); graceRef.current = null; }
  }

  // ---- the player, whichever it is ----
  function clipTime(): number {
    return sourceRef.current === 'yt' ? ytRef.current?.time ?? 0 : videoRef.current?.currentTime ?? 0;
  }
  function pauseClip() {
    if (sourceRef.current === 'yt') ytRef.current?.pause();
    else videoRef.current?.pause();
  }
  function youtube(): YouTubeClip | null {
    if (!ytRef.current && ytHostRef.current) {
      const clip = new YouTubeClip(ytHostRef.current);
      // Also fires when the trainee had to press YouTube's own play button.
      clip.onPlaying = () => {
        const cue = cueRef.current, p = phaseRef.current;
        if (cue && playWantedRef.current === cue.id && (p === 'ready' || p === 'needsTap')) setPhase('playing');
      };
      clip.onEnded = () => beginGrace();
      ytRef.current = clip;
    }
    return ytRef.current;
  }

  // The question's stretch is over: hold the last frame but keep taking presses for the accepted
  // time, so a point scored near the end is judged as fairly as one in the middle. Then report.
  function beginGrace() {
    if (phaseRef.current !== 'playing') return;
    pauseClip();
    setPhase('grace');
    graceRef.current = { start: performance.now(), timer: window.setTimeout(finish, toleranceRef.current * 1000) };
  }
  function finish() {
    graceRef.current = null;
    const cue = cueRef.current; if (!cue) return;
    setPhase('done');
    sockRef.current?.send({ type: 'ended', questionId: cue.id });
  }
  function startPlay(questionId: string) {
    const cue = cueRef.current;
    if (!cue || cue.id !== questionId) return;
    playWantedRef.current = questionId;
    // Online, Play does not wait for everyone: a phone still loading starts as soon as it is ready.
    if (phaseRef.current === 'loading') return;
    clearGrace(); setOutcome(null); setTaps([]); setError(null);
    if (sourceRef.current === 'yt') {
      const clip = youtube(); if (!clip) return;
      clip.play(cue.start).then(how => {
        if (playWantedRef.current !== questionId) return;
        if (how === 'blocked') { setPhase('needsTap'); return; }
        setMuted(how === 'muted');
        if (phaseRef.current !== 'playing') setPhase('playing');
      }).catch((e: Error) => setError({ key: 'playFailed', vars: { msg: e.message } }));
      return;
    }
    const v = videoRef.current; if (!v) return;
    v.currentTime = cue.start;
    v.play().then(() => setPhase('playing')).catch((e: DOMException) => {
      // A phone that never got a tap of its own can still refuse; ask for one rather than fail.
      if (e?.name === 'NotAllowedError') setPhase('needsTap');
      else setError({ key: 'playFailed', vars: { msg: e.message } });
    });
  }
  function tapToPlay() {
    const v = videoRef.current; if (!v) return;
    unlockedRef.current = true; setUnlocked(true);
    v.play().then(() => setPhase('playing')).catch((e: DOMException) => setError({ key: 'playFailed', vars: { msg: e.message } }));
  }
  function stopPlay() {
    clearGrace();
    playWantedRef.current = null;
    pauseClip();
    if (['playing', 'grace', 'needsTap'].includes(phaseRef.current)) setPhase('ready');
  }
  function unmute() {
    ytRef.current?.unmute();
    setMuted(ytRef.current?.muted ?? false);
  }

  // The tap that joins is also the gesture that lets the clip play later, so joining is one tap.
  function unlock() {
    const v = videoRef.current; if (!v) return;
    v.muted = true;
    if (!v.currentSrc) v.load();
    v.play().then(() => { v.pause(); v.muted = false; }).catch(() => { v.muted = false; });
    unlockedRef.current = true; setUnlocked(true);
    keepScreenOn();
    sockRef.current?.send({ type: 'ready' });
  }

  /** The clip for the question in hand is ready: tell the instructor, and start if Play came already. */
  function reportLoaded(videoId: string) {
    sockRef.current?.send({ type: 'loaded', videoId });
    if (phaseRef.current === 'loading') setPhase('ready');
    const cue = cueRef.current;
    if (cue && playWantedRef.current === cue.id && phaseRef.current === 'ready') startPlay(cue.id);
  }

  function join(who = name) {
    if (!who.trim() || !session) return;
    localStorage.setItem('st.name', who.trim());
    unlock();
    const sock = new Socket(() => ({ type: 'hello', role: 'trainee', version: PROTOCOL_VERSION, name: who.trim(), session, traineeId: traineeIdRef.current || undefined }));
    sock.onStatus = setConnected;
    sock.onPending = setUnsent;
    sock.on(msg => {
      switch (msg.type) {
        case 'welcome':
          traineeIdRef.current = msg.traineeId; sessionStorage.setItem('st.id', msg.traineeId);
          setJoined(true); setReleased(false); setError(null);
          if (phaseRef.current === 'join') setPhase('wait');
          if (unlockedRef.current) sock.send({ type: 'ready' });
          // Finished while the connection was down: say so again, or this phone is never judged.
          if (phaseRef.current === 'done' && cueRef.current) sock.send({ type: 'ended', questionId: cueRef.current.id });
          break;
        case 'error': setError(serverError(msg.code, msg.name)); break;
        case 'load': {
          const src: Source = msg.youtube === undefined ? 'file' : msg.youtube ? 'yt' : 'none';
          // After a reconnect the server sends the question in hand again. Mid-question, keep going.
          const p = phaseRef.current;
          if (cueRef.current?.id === msg.question.id && src === sourceRef.current && (msg.youtube ?? null) === youtubeRef.current && ['ready', 'playing', 'grace', 'done', 'result', 'needsTap'].includes(p)) {
            sock.send({ type: 'loaded', videoId: msg.video.id });
            break;
          }
          clearGrace();
          playWantedRef.current = null;
          cueRef.current = msg.question; toleranceRef.current = msg.tolerance;
          sourceRef.current = src; setSource(src);
          youtubeRef.current = msg.youtube ?? null;
          setOutcome(null); setTaps([]); setError(null); setMuted(false);
          setPhase('loading');
          setVideo(msg.video);
          break;
        }
        case 'rulesMode':
          setRulesMode(msg.mode);
          if (msg.mode !== 'exam') setExam(null);
          if (msg.mode !== 'practice') setPractice(null);
          if (msg.mode !== 'none') { clearGrace(); playWantedRef.current = null; pauseClip(); }
          break;
        case 'examPhone': setExam(msg.exam); break;
        case 'practicePhone': setPractice(msg.practice); break;
        case 'practiceSet': setPracticeSet({ ref: msg.ref, runId: msg.runId, questions: msg.questions }); break;
        case 'play': startPlay(msg.questionId); break;
        case 'stop': stopPlay(); break;
        case 'result':
          if (msg.questionId === cueRef.current?.id && msg.traineeId === traineeIdRef.current) {
            setOutcome({ marks: msg.marks, result: msg.result });
            setPhase('result');
          }
          break;
        case 'released':
          // This group is done. Go back to the join screen so the phone can be handed on.
          clearGrace();
          pauseClip();
          sessionStorage.removeItem('st.id');
          traineeIdRef.current = null;
          sock.stop();
          sockRef.current = null;
          cueRef.current = null;
          playWantedRef.current = null;
          setJoined(false); setReleased(true); setConnected(false); setUnsent(0);
          setName(''); setVideo(null); setOutcome(null); setTaps([]); setError(null);
          setRulesMode('none'); setExam(null); setPractice(null);
          setPhase('join');
          break;
      }
    });
    sock.start();
    sockRef.current = sock;
  }

  // If the page reloads mid-session (phone locked, browser evicted the tab), rejoin on our own.
  // The server keeps our id, so the instructor sees the same person come back, not a new one.
  useEffect(() => {
    const saved = localStorage.getItem('st.name');
    if (session && saved && sessionStorage.getItem('st.id')) join(saved);
    return () => { clearGrace(); ytRef.current?.destroy(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When a question arrives, make sure its clip is ready to play before reporting "loaded".
  // The same file for the next question is already there, so report straight away.
  useEffect(() => {
    if (!video) return;
    const cue = cueRef.current;
    const src = sourceRef.current;
    if (src === 'none') {
      sockRef.current?.send({ type: 'loadError', videoId: video.id, message: 'no YouTube copy' });
      setError({ key: 'notOnline' });
      return;
    }
    if (src === 'yt') {
      const clip = youtube(), id = youtubeRef.current;
      if (!clip || !id || !cue) return;
      let current = true;
      clip.prepare(id, cue.start).then(() => { if (current) reportLoaded(video.id); }).catch((e: Error) => {
        if (!current) return;
        sockRef.current?.send({ type: 'loadError', videoId: video.id, message: e.message });
        setError({ key: 'youtubeFailed' });
      });
      return () => { current = false; };
    }
    const v = videoRef.current; if (!v) return;
    if (loadedUrlRef.current === video.url && v.readyState >= 3) { reportLoaded(video.id); return; }
    const onCan = () => { loadedUrlRef.current = video.url; reportLoaded(video.id); };
    const onErr = () => {
      sockRef.current?.send({ type: 'loadError', videoId: video.id, message: 'cannot play this file' });
      setError({ key: 'cannotPlayHere' });
    };
    v.addEventListener('canplaythrough', onCan, { once: true });
    v.addEventListener('error', onErr, { once: true });
    v.preload = 'auto'; v.src = video.url; v.load();
    return () => { v.removeEventListener('canplaythrough', onCan); v.removeEventListener('error', onErr); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video]);

  // Stop at the end of the question's stretch (or of the clip) and start the grace time.
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    const check = () => {
      const cue = cueRef.current;
      if (sourceRef.current === 'file' && phaseRef.current === 'playing' && cue && (v.currentTime >= cue.end - 0.05 || v.ended)) beginGrace();
    };
    v.addEventListener('timeupdate', check);
    v.addEventListener('ended', check);
    // The YouTube player has no timeupdate event, so it is watched instead.
    const watch = window.setInterval(() => {
      const cue = cueRef.current;
      if (sourceRef.current === 'yt' && phaseRef.current === 'playing' && cue && clipTime() >= cue.end - 0.05) beginGrace();
    }, 50);
    return () => { v.removeEventListener('timeupdate', check); v.removeEventListener('ended', check); clearInterval(watch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function tap(side: Side, value: TapValue, el: HTMLButtonElement) {
    const cue = cueRef.current, p = phaseRef.current;
    if (!cue || (p !== 'playing' && p !== 'grace')) return;
    const key = side + value, now = performance.now();
    if (lastTap.current.key === key && now - lastTap.current.at < 70) return;   // touch bounce only
    lastTap.current = { key, at: now };
    flash(el);
    // During the grace time the video is paused at the end, so count on from there.
    const time = p === 'grace' && graceRef.current ? cue.end + (now - graceRef.current.start) / 1000 : clipTime();
    const id = `${traineeIdRef.current ?? 'x'}:${cue.id}:${++tapSeq.current}`;
    sockRef.current?.sendReliable({ type: 'tap', id, questionId: cue.id, side, value, videoTime: time, wallTime: Date.now() });
    setTaps(list => [...list.slice(-4), { time, side, value }]);
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch {} }
  }

  // Split around the placeholder so the session code can be bold in any word order.
  const [before, after = ''] = t.enterName.split('{code}');
  const joinForm = (
    <div className="join-form">
      {released && <div className="msg info">{t.groupDone}</div>}
      {/* Without a session code there is nothing to join: only say where the right link comes from. */}
      {!session ? <div className="msg err">{t.openFromQr}</div> : <>
        <p>{before}<b>{session}</b>{after}</p>
        <input className="field" placeholder={t.yourName} value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && join()} />
        <button className="btn primary wide" onClick={() => join()} disabled={!name.trim()}>{t.join}</button>
      </>}
      {error && <div className="msg err">{say(t, error)}</div>}
    </div>
  );

  const ytBlocked = phase === 'needsTap' && source === 'yt';
  const overlay =
    !joined ? joinForm
    : !unlocked ? <button className="btn primary" onClick={unlock}>{t.readyBtn}</button>
    : ytBlocked ? t.pressYoutubePlay
    : phase === 'needsTap' ? <button className="btn primary" onClick={tapToPlay}>{t.tapToPlay}</button>
    : phase === 'wait' ? t.waitInstructor
    : phase === 'loading' ? fmt(t.loadingClip, { name: video?.name ?? '' })
    : phase === 'ready' ? t.loadedWait
    : phase === 'done' ? t.judgingNow
    : phase === 'result' && outcome ? <ResultView t={t} marks={outcome.marks} result={outcome.result} />
    : null;
  const overlayClass = 'overlay'
    + (!joined ? ' join-overlay' : '')
    + (joined && phase === 'result' ? ' result-overlay' : '')
    + (ytBlocked ? ' hint' : '');
  const active = phase === 'playing' || phase === 'grace';
  const last = taps[taps.length - 1];

  return (
    <div className="play">
      <div className="bar">
        <span><b>{joined ? name : 'Scoring Test'}</b> · {session}</span>
        <span>{joined && rulesMode !== 'none' ? '' : joined && last ? `${last.time.toFixed(2)}s ${sideLabel(t, last.side)} ${valueLabel(t, last.value)}` : joined ? t.phase[phase] : ''}</span>
        <span className="status">
          {muted && <button className="sound" onClick={unmute}>{t.soundOn}</button>}
          {unsent > 0 && <span className="unsent">{fmt(t.unsent, { n: unsent })}</span>}
          {joined && <><span className={'dot' + (connected ? ' on' : '')} />{connected ? t.online : t.reconnecting}</>}
          <Help t={t} sections={t.help.trainee} />
          <LangSelect lang={lang} setLang={setLang} label={t.language} />
        </span>
      </div>
      {joined && rulesMode !== 'none' && (
        <RulesPhone t={t} lang={lang} mode={rulesMode} exam={exam} practice={practice} practiceSet={practiceSet}
          sock={sockRef.current} traineeId={traineeIdRef.current} />
      )}
      <div className="arena" style={joined && rulesMode !== 'none' ? { display: 'none' } : undefined}>
        <div className="stage">
          <video ref={videoRef} playsInline style={source === 'file' ? undefined : { display: 'none' }} />
          <div ref={ytHostRef} className="yt-host" style={source === 'yt' ? undefined : { display: 'none' }} />
          {overlay && <div className={overlayClass}>{overlay}</div>}
          {joined && error && <div className="overlay">{say(t, error)}</div>}
        </div>
        <TapPanel side="chung" t={t} disabled={!active} onTap={tap} />
        <TapPanel side="hong" t={t} disabled={!active} onTap={tap} />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
