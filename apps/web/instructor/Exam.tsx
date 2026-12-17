import { useEffect, useMemo, useState } from 'react';
import {
  COUNT_MAX, COUNT_MIN, DEFAULT_EXAM, DISCIPLINES, LEVELS, cleanExamSettings, eligible, questionStats, textFor,
  type ClientMessage, type ExamInfo, type ExamSettings, type PracticeOpen, type QuizBank, type Reveal,
} from '@scoring-test/shared';
import { fmt, type Dict, type Lang } from '../src/i18n';
import { NumberField } from '../src/NumberField';
import { localStamp } from '../src/format';
import { mmss, useCountdown } from '../src/countdown';
import { JoinCards, useNetMode } from './Join';
import type { Info } from './types';

const KEY = 'st.examSettings';
function loadSettings(): ExamSettings {
  try { return cleanExamSettings(JSON.parse(localStorage.getItem(KEY) || 'null') ?? DEFAULT_EXAM); } catch { return DEFAULT_EXAM; }
}

export function csvCell(v: string | number) {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function saveCsv(rows: (string | number)[][], name: string) {
  const csv = rows.map(r => r.map(csvCell).join(',')).join('\r\n');
  // The leading mark is what makes Excel on Windows read the names as UTF-8.
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Props {
  t: Dict; lang: Lang; info: Info; bank: QuizBank; exam: ExamInfo | null; practice: PracticeOpen | null;
  send: (m: ClientMessage) => void; setOnline: (on: boolean) => void;
}

/** The rules test's exam: everyone answers the same questions on their phones at once. */
export function Exam({ t, lang, info, bank, exam, practice, send, setOnline }: Props) {
  const { netMode, chooseNetMode } = useNetMode(info, setOnline);
  return (
    <>
      <div className="col">
        <JoinCards t={t} info={info} netMode={netMode} chooseNetMode={chooseNetMode} setOnline={setOnline} />
      </div>
      <div className="col">
        {exam
          ? <Running t={t} lang={lang} exam={exam} send={send} session={info.session} />
          : <Setup t={t} bank={bank} practice={practice} send={send} />}
      </div>
    </>
  );
}

function Setup({ t, bank, practice, send }: { t: Dict; bank: QuizBank; practice: PracticeOpen | null; send: (m: ClientMessage) => void }) {
  const q = t.quiz, e = q.exam;
  const [s, setS] = useState<ExamSettings>(loadSettings);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not remembered */ } }, [s]);
  const pool = eligible(bank.items, s.disciplines, s.levels).length;
  const short = Math.max(0, s.count - pool);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? (list.length > 1 ? list.filter(x => x !== v) : list) : [...list, v]);

  function start() {
    if (practice && !confirm(e.confirmStartPractice)) return;
    send({ type: 'examStart', settings: s });
  }

  return (
    <div className="card">
      <h2>{e.settings}</h2>
      <div className="settings-row"><span>{e.disciplines}</span>
        <span className="row">{DISCIPLINES.map(d => (
          <label key={d} className="row check"><input type="checkbox" checked={s.disciplines.includes(d)}
            onChange={() => setS(v => ({ ...v, disciplines: toggle(v.disciplines, d) }))} />{q[d]}</label>
        ))}</span>
      </div>
      <div className="settings-row"><span>{e.levels}</span>
        <span className="row">{LEVELS.map(l => (
          <label key={l} className="row check"><input type="checkbox" checked={s.levels.includes(l)}
            onChange={() => setS(v => ({ ...v, levels: toggle(v.levels, l) }))} />{q[l]}</label>
        ))}</span>
      </div>
      <label className="settings-row"><span>{e.count}</span>
        <NumberField label={e.count} value={s.count} min={COUNT_MIN} max={COUNT_MAX} step={1} onCommit={n => setS(v => ({ ...v, count: Math.round(n) }))} />
      </label>
      <label className="settings-row"><span>{e.order}</span>
        <select className="sel sm" value={s.shuffle ? 'shuffle' : 'same'} onChange={ev => setS(v => ({ ...v, shuffle: ev.target.value === 'shuffle' }))}>
          <option value="shuffle">{e.orderShuffle}</option>
          <option value="same">{e.orderSame}</option>
        </select>
      </label>
      <div className="settings-row"><span>{e.timeLimit}</span>
        <span className="row">
          <select className="sel sm" value={s.minutes ? 'on' : 'off'} onChange={ev => setS(v => ({ ...v, minutes: ev.target.value === 'on' ? 20 : null }))}>
            <option value="off">{e.noLimit}</option>
            <option value="on">{e.set}</option>
          </select>
          {s.minutes && <><NumberField label={e.minutesField} value={s.minutes} min={1} max={180} step={1} onCommit={n => setS(v => ({ ...v, minutes: Math.round(n) }))} /><span className="status">{e.minutesField}</span></>}
        </span>
      </div>
      <div className="settings-row"><span>{e.passLine}</span>
        <span className="row">
          <select className="sel sm" value={s.passPct ? 'on' : 'off'} onChange={ev => setS(v => ({ ...v, passPct: ev.target.value === 'on' ? 80 : null }))}>
            <option value="off">{e.noPass}</option>
            <option value="on">{e.set}</option>
          </select>
          {s.passPct && <><NumberField label={e.passPct} value={s.passPct} min={1} max={100} step={1} onCommit={n => setS(v => ({ ...v, passPct: Math.round(n) }))} /><span className="status">{e.passPct}</span></>}
        </span>
      </div>
      <label className="settings-row"><span>{e.reveal}</span>
        <select className="sel sm" value={s.reveal} onChange={ev => setS(v => ({ ...v, reveal: ev.target.value as Reveal }))}>
          <option value="submit">{e.revealSubmit}</option>
          <option value="publish">{e.revealPublish}</option>
          <option value="never">{e.revealNever}</option>
        </select>
      </label>
      <div className="status">{fmt(e.available, { n: pool })}</div>
      {short > 0 && <div className="msg err">{fmt(e.short, { n: short })}</div>}
      <div className="row"><button className="btn primary" disabled={short > 0} onClick={start}>{e.start}</button></div>
      <div className="status">{e.notice}</div>
    </div>
  );
}

function Running({ t, lang, exam, send, session }: { t: Dict; lang: Lang; exam: ExamInfo; send: (m: ClientMessage) => void; session: string }) {
  const q = t.quiz, e = q.exam;
  const left = useCountdown(exam.remainingMs, exam);
  const open = exam.state === 'open';
  const notSubmitted = exam.takers.filter(x => !x.submitted).length;
  const total = exam.questions.length;
  const stats = useMemo(() => questionStats(exam), [exam]);
  const rows = useMemo(
    () => (open ? exam.takers : [...exam.takers].sort((a, b) => b.score.correct - a.score.correct)),
    [exam.takers, open],
  );
  const qText = (id: string) => { const it = exam.questions.find(x => x.id === id); return it ? textFor(it, lang).q : id; };

  function csv() {
    const head = ['exam', 'startedAt', 'name', 'correct', 'total', 'percent', 'pass', 'submittedAt',
      ...exam.questions.map((x, i) => `Q${i + 1}${x.article ? ' ' + x.article : ''}`)];
    const body = exam.takers.map(x => [
      exam.id, localStamp(exam.startedAt), x.name, x.score.correct, x.score.total, x.score.pct,
      x.score.passed == null ? '' : x.score.passed ? 'pass' : 'fail',
      x.submittedAt ? localStamp(x.submittedAt) : '',
      ...exam.questions.map(qq => (x.answers[qq.id] === undefined ? '' : x.answers[qq.id] === qq.answer ? 1 : 0)),
    ]);
    const questions = [[], ['no', 'article', 'question', 'right', 'answered', 'of'],
      ...exam.questions.map((x, i) => {
        const st = stats.find(s => s.q.id === x.id)!;
        return [i + 1, x.article, textFor(x, lang).q, st.right, st.answered, st.total];
      })];
    saveCsv([head, ...body, ...questions], `rules-exam-${session}-${localStamp(exam.startedAt).slice(0, 16).replace(/[:T]/g, '-')}.csv`);
  }

  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2>{open ? e.running : e.closed}{left != null && open && <span className="muted"> · {fmt(e.remaining, mmss(left))}</span>}</h2>
          <span className="status">{fmt(e.submittedOf, { n: exam.takers.filter(x => x.submitted).length, total: exam.takers.length })}</span>
        </div>
        <div className="status">
          {exam.settings.disciplines.map(d => q[d]).join('・')} · {exam.settings.levels.map(l => q[l]).join('・')} · {total}
          {exam.settings.passPct != null && <> · {e.passLine} {exam.settings.passPct}%</>}
        </div>
        <div className="row">
          {open && <button className="btn primary" onClick={() => { if (confirm(fmt(e.confirmClose, { n: notSubmitted }))) send({ type: 'examClose' }); }}>{e.close}</button>}
          {!open && exam.settings.reveal === 'publish' && (
            exam.published
              ? <span className="pill on">{e.published}</span>
              : <button className="btn primary" onClick={() => send({ type: 'examPublish' })}>{e.publish}</button>
          )}
          {!open && <button className="btn" onClick={() => { if (confirm(e.confirmEnd)) send({ type: 'examEnd' }); }}>{e.end}</button>}
          <button className="btn" disabled={!exam.takers.length} onClick={csv}>{e.saveCsv}</button>
        </div>
        <div className="status">{e.recordNote}</div>
      </div>

      <div className="card">
        <h2>{open ? fmt(e.takers, { n: exam.takers.length }) : e.results}</h2>
        {exam.takers.length === 0 ? <div className="status">{e.nobody}</div> : (
          <div className="taps-wrap">
            <table className="taps">
              <thead><tr>
                <th>{e.colName}</th><th></th>
                <th className="n">{open ? '' : e.colScore}</th><th className="n">{open ? '' : e.colPct}</th>
                {exam.settings.passPct != null && !open && <th>{e.colPass}</th>}
              </tr></thead>
              <tbody>
                {rows.map(x => (
                  <tr key={x.traineeId}>
                    <td>{x.name}{!x.connected && open && <span className="pill off" style={{ marginLeft: 6 }}>{t.offline}</span>}</td>
                    <td>{x.submitted ? <span className="pill on">{e.submitted}</span> : <span className="status">{fmt(e.progress, { n: x.answered, total })}</span>}</td>
                    <td className="n">{open ? '' : `${x.score.correct} / ${x.score.total}`}</td>
                    <td className="n">{open ? '' : x.score.pct}</td>
                    {exam.settings.passPct != null && !open && <td>{x.score.passed ? <span className="pill on">{e.pass}</span> : <span className="pill off">{e.fail}</span>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!open && exam.takers.length > 0 && (
        <div className="card">
          <h2>{e.byQuestion}</h2>
          <ul className="quiz-list">
            {stats.map(st => (
              <li key={st.q.id} className="quiz-stat">
                <div className="quiz-bar"><span style={{ width: `${st.total ? (st.right / st.total) * 100 : 0}%` }} /></div>
                <span className="mono">{fmt(e.rightOf, { n: st.right, total: st.total })}</span>
                <span className="quiz-q">{qText(st.q.id)}</span>
                <span className="muted">{st.q.article}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
