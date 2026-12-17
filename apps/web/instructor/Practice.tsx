import { useMemo, useState } from 'react';
import {
  DISCIPLINES, LEVELS, eligible,
  type ClientMessage, type Discipline, type ExamInfo, type Level, type PracticeOpen, type PracticeRecord, type QuizBank,
} from '@scoring-test/shared';
import { fmt, type Dict, type Lang } from '../src/i18n';
import { localStamp } from '../src/format';
import { JoinCards, useNetMode } from './Join';
import { saveCsv } from './Exam';
import type { Info } from './types';

interface Props {
  t: Dict; lang: Lang; info: Info; bank: QuizBank; exam: ExamInfo | null; open: PracticeOpen | null;
  records: PracticeRecord[]; send: (m: ClientMessage) => void; setOnline: (on: boolean) => void;
}

const when = (ms: number, lang: Lang) =>
  new Date(ms).toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-GB', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Practice: trainees work through questions on their own, and every finished run is kept here. */
export function Practice({ t, lang, info, bank, exam, open, records, send, setOnline }: Props) {
  const q = t.quiz, p = q.practice;
  const { netMode, chooseNetMode } = useNetMode(info, setOnline);
  const [disciplines, setDisciplines] = useState<Discipline[]>(open?.disciplines ?? ['kyorugi']);
  const [levels, setLevels] = useState<Level[]>(open?.levels ?? ['basic', 'standard']);
  const [nameFilter, setNameFilter] = useState('');
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? (list.length > 1 ? list.filter(x => x !== v) : list) : [...list, v]);
  const count = eligible(bank.items, disciplines, levels).length;
  const changed = !open || open.disciplines.join() !== disciplines.join() || open.levels.join() !== levels.join();

  const shown = useMemo(() => {
    const f = nameFilter.trim().toLowerCase();
    return records.filter(r => !f || r.name.toLowerCase().includes(f)).slice().reverse();
  }, [records, nameFilter]);
  const what = (r: PracticeRecord) => `${q[r.discipline]} · ${r.level === 'mixed' ? p.mixed : q[r.level]}${r.retry ? ` · ${p.retry}` : ''}`;
  const missedText = (r: PracticeRecord) => r.missed.map(m => m.article || (lang === 'ja' ? m.ja ?? m.en : m.en ?? m.ja)).join(' / ');

  function csv() {
    const head = ['at', 'name', 'discipline', 'level', 'retry', 'correct', 'total', 'percent', 'missedArticles', 'missedQuestions'];
    const rows = shown.slice().reverse().map(r => [
      localStamp(r.at), r.name, r.discipline, r.level, r.retry ? 1 : 0, r.correct, r.total,
      r.total ? Math.round((r.correct / r.total) * 1000) / 10 : 0,
      r.missed.map(m => m.article).join(' / '),
      r.missed.map(m => (lang === 'ja' ? m.ja ?? m.en : m.en ?? m.ja) ?? '').join(' / '),
    ]);
    saveCsv([head, ...rows], `rules-practice-${localStamp(Date.now()).slice(0, 10)}.csv`);
  }

  return (
    <>
      <div className="col">
        <JoinCards t={t} info={info} netMode={netMode} chooseNetMode={chooseNetMode} setOnline={setOnline} />
      </div>
      <div className="col">
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{p.title}</h2>
            {open && <span className="pill on">{p.isOpen}</span>}
          </div>
          <div className="status">{p.intro}</div>
          {exam ? <div className="msg info">{p.examOn}</div> : (
            <>
              <h3 className="quiz-step">{p.range}</h3>
              <div className="settings-row"><span>{q.discipline}</span>
                <span className="row">{DISCIPLINES.map(d => (
                  <label key={d} className="row check"><input type="checkbox" checked={disciplines.includes(d)} onChange={() => setDisciplines(v => toggle(v, d))} />{q[d]}</label>
                ))}</span>
              </div>
              <div className="settings-row"><span>{q.level}</span>
                <span className="row">{LEVELS.map(l => (
                  <label key={l} className="row check"><input type="checkbox" checked={levels.includes(l)} onChange={() => setLevels(v => toggle(v, l))} />{q[l]}</label>
                ))}</span>
              </div>
              <div className={count ? 'status' : 'msg err'}>{count ? fmt(p.available, { n: count }) : p.none}</div>
              <div className="row">
                <button className="btn primary" disabled={!count || !changed} onClick={() => send({ type: 'practiceOpen', open: { disciplines, levels } })}>{open ? p.reopen : p.open}</button>
                {open && <button className="btn" onClick={() => send({ type: 'practiceClose' })}>{p.close}</button>}
              </div>
            </>
          )}
        </div>

        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{p.records} <span className="muted">· {shown.length}</span></h2>
            <div className="row">
              <input className="field" style={{ height: 32, fontSize: 13, width: 140 }} placeholder={p.filterName} value={nameFilter} onChange={e => setNameFilter(e.target.value)} />
              <button className="btn" style={{ height: 32, fontSize: 13 }} disabled={!shown.length} onClick={csv}>{p.saveCsv}</button>
            </div>
          </div>
          <div className="status">{p.recordsHelp}</div>
          {shown.length === 0 ? <div className="status">{p.noRecords}</div> : (
            <div className="taps-wrap">
              <table className="taps">
                <thead><tr><th>{p.colWhen}</th><th>{p.colName}</th><th>{p.colWhat}</th><th className="n">{p.colScore}</th><th>{p.colMissed}</th></tr></thead>
                <tbody>
                  {shown.slice(0, 500).map(r => (
                    <tr key={r.id}>
                      <td className="mono">{when(r.at, lang)}</td>
                      <td>{r.name}</td>
                      <td>{what(r)}</td>
                      <td className="n">{r.correct} / {r.total}</td>
                      <td className="muted">{missedText(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
