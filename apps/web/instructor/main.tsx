import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PROTOCOL_VERSION, type Attempt, type ClientMessage, type JudgeSettings, type Mark, type Question, type AiState, type ExamInfo, type PracticeOpen, type PracticeRecord, type QuizBank, type QuizImportResult, type QuizProblem, type TapRecord, type TraineeInfo } from '@scoring-test/shared';
import { Socket } from '../src/ws';
import { say, serverError, useLang, type Msg } from '../src/i18n';
import { LangSelect } from '../src/LangSelect';
import { Help } from '../src/Help';
import { Author } from './Author';
import { Run } from './Run';
import { Rules } from './Rules';
import type { AiReply } from './AiApi';
import type { Info, MarksEntry } from './types';

type Tab = 'author' | 'run' | 'rules';
function loadTab(): Tab {
  try {
    const v = localStorage.getItem('st.tab');
    return v === 'run' || v === 'rules' ? v : 'author';
  } catch { return 'author'; }
}
type QuizReply = { id?: string; problem?: QuizProblem; result?: QuizImportResult };

function App() {
  const { lang, setLang, t } = useLang();
  const [tab, setTabState] = useState<Tab>(loadTab);
  const [info, setInfo] = useState<Info | null>(null);
  const [connected, setConnected] = useState(false);
  const [trainees, setTrainees] = useState<TraineeInfo[]>([]);
  const [taps, setTaps] = useState<TapRecord[]>([]);
  const [marks, setMarks] = useState<Record<string, MarksEntry>>({});
  const [current, setCurrent] = useState<Question | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);   // every play of this session
  const [selected, setSelected] = useState('');   // the clip, shared by both tabs
  const [notice, setNotice] = useState<Msg | null>(null);
  const [uploading, setUploading] = useState(false);
  const [quizBank, setQuizBank] = useState<QuizBank | null>(null);
  const [quizReplies, setQuizReplies] = useState<Record<string, QuizReply>>({});
  const [exam, setExam] = useState<ExamInfo | null>(null);
  const [practice, setPractice] = useState<PracticeOpen | null>(null);
  const [records, setRecords] = useState<PracticeRecord[]>([]);
  const [ai, setAi] = useState<AiState | null>(null);
  const [aiReplies, setAiReplies] = useState<Record<string, AiReply>>({});
  const sockRef = useRef<Socket | null>(null);

  useEffect(() => {
    const sock = new Socket(() => ({ type: 'hello', role: 'instructor', version: PROTOCOL_VERSION }));
    sock.onStatus = setConnected;
    sock.on(msg => {
      switch (msg.type) {
        case 'info':
          setInfo({ session: msg.session, appVersion: msg.appVersion, addresses: msg.addresses, videos: msg.videos, settings: msg.settings, current: msg.current, group: msg.group, online: msg.online, tunnel: msg.tunnel });
          setCurrent(msg.current);
          setSelected(s => s || msg.videos[0]?.id || '');
          break;
        case 'trainees': setTrainees(msg.list); break;
        case 'tap': setTaps(list => [msg.tap, ...list].slice(0, 200)); break;
        case 'marks': setMarks(m => ({ ...m, [msg.videoId]: { duration: msg.duration, marks: msg.marks } })); break;
        case 'attempts': setAttempts(msg.list); break;
        case 'attempt':
          setAttempts(list => (list.some(a => a.id === msg.attempt.id)
            ? list.map(a => (a.id === msg.attempt.id ? msg.attempt : a))
            : [...list, msg.attempt]));
          break;
        case 'error': setNotice(serverError(msg.code, msg.name)); break;
        case 'ended': break;
        case 'quiz': setQuizBank(msg.bank); break;
        case 'quizSaved': setQuizReplies(r => ({ ...r, [msg.ref]: { id: msg.id } })); break;
        case 'quizRefused': setQuizReplies(r => ({ ...r, [msg.ref]: { problem: msg.problem } })); break;
        case 'quizImported': setQuizReplies(r => ({ ...r, [msg.ref]: { result: msg.result } })); break;
        case 'examInfo': setExam(msg.exam); break;
        case 'practiceInfo': setPractice(msg.open); break;
        case 'practiceRecords': setRecords(msg.list); break;
        case 'practiceRecord': setRecords(list => [...list, msg.record]); break;
        case 'aiState': setAi(msg.state); break;
        case 'aiModels': setAiReplies(r => ({ ...r, [msg.ref]: { models: msg.models } })); break;
        case 'aiProgress': setAiReplies(r => ({ ...r, [msg.ref]: { ...r[msg.ref], progress: { chars: msg.chars, seconds: msg.seconds } } })); break;
        case 'aiDone': setAiReplies(r => ({ ...r, [msg.ref]: { ...r[msg.ref], outcome: msg.outcome } })); break;
        case 'aiFailed': setAiReplies(r => ({ ...r, [msg.ref]: { ...r[msg.ref], problem: msg.problem, detail: msg.detail } })); break;
      }
    });
    sock.start();
    sockRef.current = sock;
    return () => sock.stop();
  }, []);

  // Every clip's marks, not only the open one: a test can draw its questions from all of them.
  // Each reply fills one entry in, so this settles after one round of requests.
  useEffect(() => {
    if (!connected || !info) return;
    for (const v of info.videos) if (!marks[v.id]) sockRef.current?.send({ type: 'getMarks', videoId: v.id });
  }, [connected, info, marks]);

  const send = useCallback((m: ClientMessage) => sockRef.current?.send(m), []);
  /** Save to disk only (autosave while marking). */
  const saveMarks = useCallback((videoId: string, duration: number | null, list: Mark[]) => {
    send({ type: 'saveMarks', videoId, duration, marks: list });
  }, [send]);
  /** Make these the clip's marks everywhere on this page, and save them. */
  const commitMarks = useCallback((videoId: string, duration: number | null, list: Mark[]) => {
    setMarks(m => ({ ...m, [videoId]: { duration, marks: list } }));
    send({ type: 'saveMarks', videoId, duration, marks: list });
  }, [send]);
  const saveSettings = useCallback((s: JudgeSettings) => send({ type: 'saveSettings', settings: s }), [send]);
  const loadQuestion = useCallback((q: Question) => {
    setCurrent(q); setTaps([]);
    send({ type: 'load', question: q });
  }, [send]);
  const play = useCallback((questionId: string) => { setTaps([]); send({ type: 'play', questionId }); }, [send]);
  const stop = useCallback(() => send({ type: 'stop' }), [send]);
  const nextGroup = useCallback(() => send({ type: 'nextGroup' }), [send]);
  const setOnline = useCallback((on: boolean) => send({ type: 'setOnline', on }), [send]);
  const setYoutube = useCallback((videoId: string, link: string) => send({ type: 'setYoutube', videoId, link }), [send]);

  function setTab(next: Tab) {
    setTabState(next);
    try { localStorage.setItem('st.tab', next); } catch { /* not remembered */ }
  }

  async function upload(file: File) {
    setUploading(true); setNotice(null);
    try {
      const res = await fetch('/api/video?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
      const j = await res.json();
      if (j.video) setSelected(j.video.id);
    } catch (e) { setNotice({ key: 'uploadFailed', vars: { msg: (e as Error).message } }); }
    setUploading(false);
  }

  return (
    <div className="inst">
      <header className="inst-head">
        <h1>Scoring Test{info && <span className="ver"> v{info.appVersion}</span>}</h1>
        <div className="seg" role="group" aria-label={t.tabsLabel}>
          <button aria-pressed={tab === 'author'} onClick={() => setTab('author')}>{t.tabAuthor}</button>
          <button aria-pressed={tab === 'run'} onClick={() => setTab('run')}>{t.tabRun}</button>
          <button aria-pressed={tab === 'rules'} onClick={() => setTab('rules')}>{t.tabRules}</button>
        </div>
        <div className="row">
          <Help t={t} sections={t.help.instructor} />
          <LangSelect lang={lang} setLang={setLang} label={t.language} />
        </div>
      </header>

      {notice && (
        <div className="msg err inst-wide row" style={{ justifyContent: 'space-between' }}>
          <span>{say(t, notice)}</span>
          <button onClick={() => setNotice(null)} aria-label={t.close}>×</button>
        </div>
      )}

      {!info ? (
        <div className="status inst-wide"><span className={'dot' + (connected ? ' on' : '')} />{connected ? t.connected : t.connecting}</div>
      ) : tab === 'rules' ? (
        <Rules t={t} lang={lang} bank={quizBank} send={send} replies={quizReplies}
          info={info} exam={exam} practice={practice} records={records} setOnline={setOnline} ai={ai} aiReplies={aiReplies} />
      ) : tab === 'author' ? (
        <Author
          t={t} videos={info.videos} selected={selected} onSelect={setSelected} entry={marks[selected]}
          saveMarks={saveMarks} commitMarks={commitMarks} settings={info.settings} saveSettings={saveSettings}
          upload={upload} uploading={uploading} setYoutube={setYoutube}
        />
      ) : (
        <>
        {(exam || practice) && (
          <div className="msg info inst-wide row" style={{ justifyContent: 'space-between' }}>
            <span>{t.rulesOnPhones}</span>
            <button className="btn" style={{ height: 32, fontSize: 13 }} onClick={() => setTab('rules')}>{t.tabRules}</button>
          </div>
        )}
        <Run
          t={t} info={info} trainees={trainees} taps={taps} selected={selected} onSelect={setSelected}
          entry={marks[selected]} settings={info.settings} saveSettings={saveSettings}
          marks={marks} current={current} attempts={attempts} loadQuestion={loadQuestion} play={play} stop={stop} nextGroup={nextGroup} setOnline={setOnline}
        />
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
