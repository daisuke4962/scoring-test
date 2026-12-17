import { useEffect, useMemo, useRef, useState } from 'react';
import {
  availKey, newPerm,
  type Discipline, type Level, type Perm, type PhoneExam, type PhonePractice, type PhoneText,
  type PracticeQuestion, type QuizText, type RulesMode,
} from '@scoring-test/shared';
import { fmt, type Dict, type Lang } from '../src/i18n';
import { mmss, useCountdown } from '../src/countdown';
import type { Socket } from '../src/ws';

const LETTERS = ['A', 'B', 'C'];
/** The wording in the phone's language, or in the other one when the question has only that. */
function pick<T>(x: { ja: T | null; en: T | null }, lang: Lang): T {
  return (lang === 'ja' ? x.ja ?? x.en : x.en ?? x.ja)!;
}

let seq = 0;

interface Props {
  t: Dict;
  lang: Lang;
  mode: RulesMode;
  exam: PhoneExam | null;
  practice: PhonePractice | null;
  practiceSet: { ref: string; runId: string; questions: PracticeQuestion[] } | null;
  sock: Socket | null;
  traineeId: string | null;
}

/** The rules test on a phone: an exam the instructor runs, or practice on one's own. */
export function RulesPhone(props: Props) {
  const { t, mode, exam, practice } = props;
  const p = t.quiz.phone;
  return (
    <div className="rules-phone">
      <div className="rules-note">{p.unofficial}</div>
      {mode === 'exam' && exam ? <ExamView {...props} exam={exam} />
        : mode === 'practice' && practice ? <PracticeView {...props} practice={practice} />
          : <div className="rules-card status">{p.waitStart}</div>}
    </div>
  );
}

// ---------------- exam ----------------

function ExamView({ t, lang, exam, sock, traineeId }: Props & { exam: PhoneExam }) {
  const p = t.quiz.phone;
  const [idx, setIdx] = useState(0);
  // The places this phone chose. What the server holds is merged in, but a choice made here and
  // not yet confirmed stays (the socket sends it again until the server has it).
  const [mine, setMine] = useState<Record<string, number>>(exam.answers);
  const examId = useRef(exam.id);
  useEffect(() => {
    if (examId.current !== exam.id) { examId.current = exam.id; setMine(exam.answers); setIdx(0); return; }
    setMine(m => ({ ...exam.answers, ...m }));
  }, [exam]);
  const left = useCountdown(exam.remainingMs, exam);
  const locked = exam.submitted || exam.state === 'closed' || left === 0;
  const total = exam.questions.length;
  const answered = exam.questions.filter(q => mine[q.id] !== undefined).length;
  const q = exam.questions[Math.min(idx, total - 1)];

  function choose(place: number) {
    if (locked || !q) return;
    setMine(m => ({ ...m, [q.id]: place }));
    sock?.sendReliable({ type: 'examAnswer', id: `${traineeId}:${exam.id}:${q.id}:${++seq}`, examId: exam.id, qid: q.id, choice: place });
  }
  function submit() {
    const blank = total - answered;
    if (!confirm(blank ? fmt(p.confirmSubmitBlank, { n: blank }) : p.confirmSubmit)) return;
    sock?.sendReliable({ type: 'examSubmit', id: `${traineeId}:${exam.id}:submit`, examId: exam.id });
  }

  if (exam.result) return <ExamReview t={t} lang={lang} exam={exam} />;
  if (exam.submitted || exam.state === 'closed') {
    const waiting = exam.reveal === 'publish' && !exam.published;
    const msg = exam.state === 'closed' && !exam.submitted
      ? (waiting ? p.closedWait : p.closedDone)
      : exam.state === 'closed' ? (waiting ? p.closedWait : p.closedDone) : (waiting ? p.submittedWait : p.submittedDone);
    return <div className="rules-card"><h2>{p.examTitle}</h2><p>{msg}</p></div>;
  }

  return (
    <>
      <div className="rules-top">
        <b>{p.examTitle}</b>
        <span>{fmt(p.answered, { n: answered, total })}</span>
        {left != null && <span className={left < 60_000 ? 'warn' : ''}>{fmt(p.timeLeft, mmss(left))}</span>}
      </div>
      {q && <QuestionCard t={t} lang={lang} n={idx + 1} total={total} q={pick<PhoneText>(q, lang)} chosen={mine[q.id] ?? null} disabled={locked} onChoose={choose} />}
      <div className="rules-nav">
        <button className="btn" disabled={idx === 0} onClick={() => setIdx(i => i - 1)}>{p.prev}</button>
        {idx < total - 1
          ? <button className="btn primary" onClick={() => setIdx(i => i + 1)}>{p.next}</button>
          : <button className="btn primary" disabled={locked} onClick={submit}>{p.submit}</button>}
      </div>
      <div className="rules-dots" role="group">
        {exam.questions.map((x, i) => (
          <button key={x.id} aria-label={fmt(p.qOf, { n: i + 1, total })} aria-current={i === idx}
            className={'rules-dot' + (mine[x.id] !== undefined ? ' done' : '') + (i === idx ? ' here' : '')} onClick={() => setIdx(i)}>{i + 1}</button>
        ))}
      </div>
      {idx < total - 1 && <div className="rules-nav"><button className="btn" disabled={locked} onClick={submit}>{p.submit}</button></div>}
    </>
  );
}

function ExamReview({ t, lang, exam }: { t: Dict; lang: Lang; exam: PhoneExam }) {
  const p = t.quiz.phone;
  const r = exam.result!;
  return (
    <>
      <div className="rules-card">
        <h2>{p.examTitle}</h2>
        <div className="rules-score">{fmt(p.score, { correct: r.score.correct, total: r.score.total, pct: r.score.pct })}</div>
        {r.score.passed != null && <div className={'pill ' + (r.score.passed ? 'on' : 'off')}>{r.score.passed ? p.passed : p.failed}</div>}
      </div>
      {exam.questions.map((q, i) => {
        const rv = r.review.find(x => x.id === q.id);
        if (!rv) return null;
        const text = pick<PhoneText>(q, lang);
        const ok = rv.chosen === rv.correct;
        const why = pick(rv, lang)?.why;
        return (
          <div key={q.id} className={'rules-card review ' + (ok ? 'ok' : 'ng')}>
            <div className="rules-qno">{fmt(p.qOf, { n: i + 1, total: exam.questions.length })} · <b>{ok ? p.right : p.wrong}</b></div>
            <div className="rules-q">{text.q}</div>
            <ol className="rules-review-choices">
              {text.choices.map((c, k) => (
                <li key={k} className={(k === rv.correct ? 'correct' : '') + (k === rv.chosen && k !== rv.correct ? ' chosen' : '')}>
                  <b>{LETTERS[k]}</b> {c}
                </li>
              ))}
            </ol>
            <div className="status">{rv.chosen == null ? p.noAnswer : fmt(p.yourAnswer, { c: LETTERS[rv.chosen] })} · {fmt(p.correctIs, { c: LETTERS[rv.correct] })}</div>
            {why && <div className="rules-why">{why}</div>}
            {rv.article && <div className="status">{fmt(p.article, { a: rv.article })}</div>}
          </div>
        );
      })}
    </>
  );
}

function QuestionCard({ t, n, total, q, chosen, disabled, onChoose, marks }: {
  t: Dict; lang: Lang; n: number; total: number; q: PhoneText; chosen: number | null; disabled: boolean;
  onChoose: (place: number) => void;
  marks?: { correct: number };   // practice: once answered, show which was right
}) {
  const p = t.quiz.phone;
  return (
    <div className="rules-card">
      <div className="rules-qno">{fmt(p.qOf, { n, total })}</div>
      <div className="rules-q">{q.q}</div>
      <div className="rules-choices">
        {q.choices.map((c, i) => {
          const cls = 'rules-choice'
            + (chosen === i ? ' picked' : '')
            + (marks && i === marks.correct ? ' correct' : '')
            + (marks && chosen === i && i !== marks.correct ? ' wrong' : '');
          return (
            <button key={i} className={cls} disabled={disabled} aria-pressed={chosen === i} aria-label={`${LETTERS[i]} ${c}`} onClick={() => onChoose(i)}>
              <b>{LETTERS[i]}</b><span>{c}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- practice ----------------

interface Run { runId: string; questions: PracticeQuestion[]; perms: Record<string, Perm>; discipline: Discipline; level: Level | 'mixed' }

function PracticeView({ t, lang, practice, practiceSet, sock, traineeId }: Props & { practice: PhonePractice }) {
  const q = t.quiz, p = q.phone;
  const [discipline, setDiscipline] = useState<Discipline>(practice.disciplines[0]);
  const [level, setLevel] = useState<Level | 'mixed'>(practice.levels.length > 1 ? 'mixed' : practice.levels[0]);
  const [count, setCount] = useState(10);
  const [waitRef, setWaitRef] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});   // the question's own choice numbers
  const [done, setDone] = useState(false);
  const last = useRef<{ discipline: Discipline; level: Level | 'mixed' }>({ discipline, level });

  // Keep the choices inside what the instructor allows, if that changes.
  useEffect(() => {
    if (!practice.disciplines.includes(discipline)) setDiscipline(practice.disciplines[0]);
    if (level !== 'mixed' && !practice.levels.includes(level)) setLevel(practice.levels.length > 1 ? 'mixed' : practice.levels[0]);
  }, [practice, discipline, level]);

  const available = (level === 'mixed' ? practice.levels : [level]).reduce((n, l) => n + (practice.available[availKey(discipline, l)] ?? 0), 0);
  const counts = useMemo(() => {
    const opts = [10, 20, 30, 40, 50].filter(n => n <= available);
    return opts.length ? opts : available ? [available] : [];
  }, [available]);
  useEffect(() => { if (counts.length && !counts.includes(count)) setCount(counts[0]); }, [counts, count]);

  // The questions for the run this phone asked for.
  useEffect(() => {
    if (!practiceSet || practiceSet.ref !== waitRef) return;
    setWaitRef(null);
    const perms = Object.fromEntries(practiceSet.questions.map(x => [x.id, newPerm()]));
    setRun({ runId: practiceSet.runId, questions: practiceSet.questions, perms, ...last.current });
    setIdx(0); setAnswers({}); setDone(false);
  }, [practiceSet, waitRef]);

  function start(only?: string[]) {
    const ref = `pr${Date.now().toString(36)}${(seq++).toString(36)}`;
    const d = only ? run!.discipline : discipline, l = only ? run!.level : level;
    last.current = { discipline: d, level: l };
    setWaitRef(ref);
    // Asked while the connection was down: let the button be pressed again after a moment.
    window.setTimeout(() => setWaitRef(r => (r === ref ? null : r)), 5000);
    sock?.send({ type: 'practiceStart', ref, discipline: d, level: l, count: only ? only.length : count, only });
  }
  function finish() {
    if (!run) return;
    setDone(true);
    sock?.sendReliable({ type: 'practiceDone', id: `${traineeId}:${run.runId}`, runId: run.runId, answers });
  }

  if (!run) {
    return (
      <div className="rules-card">
        <h2>{p.practiceTitle}</h2>
        <div className="rules-sub">{p.setup}</div>
        <label className="field-label"><span className="status">{p.discipline}</span>
          <select className="sel" value={discipline} onChange={e => setDiscipline(e.target.value as Discipline)}>
            {practice.disciplines.map(d => <option key={d} value={d}>{q[d]}</option>)}
          </select>
        </label>
        <label className="field-label"><span className="status">{p.level}</span>
          <select className="sel" value={level} onChange={e => setLevel(e.target.value as Level | 'mixed')}>
            {practice.levels.length > 1 && <option value="mixed">{p.mixed}</option>}
            {practice.levels.map(l => <option key={l} value={l}>{q[l]}</option>)}
          </select>
        </label>
        {counts.length ? (
          <div className="field-label"><span className="status">{p.count}</span>
            <div className="seg">{counts.map(n => <button key={n} aria-pressed={count === n} onClick={() => setCount(n)}>{n}</button>)}</div>
          </div>
        ) : <div className="msg info">{p.noneHere}</div>}
        <button className="btn primary wide" disabled={!counts.length || !!waitRef} onClick={() => start()}>{p.start}</button>
      </div>
    );
  }

  const total = run.questions.length;
  if (done) {
    const missed = run.questions.filter(x => answers[x.id] !== x.answer);
    const correct = total - missed.length;
    return (
      <>
        <div className="rules-card">
          <h2>{p.practiceTitle}</h2>
          <div className="rules-score">{fmt(p.score, { correct, total, pct: Math.round((correct / total) * 1000) / 10 })}</div>
          {missed.length ? <div className="rules-sub">{p.missedList}</div> : <div>{p.allRight}</div>}
        </div>
        {missed.map(x => {
          const text = pick<QuizText>(x, lang);
          return (
            <div key={x.id} className="rules-card review ng">
              <div className="rules-q">{text.q}</div>
              <div className="status">{fmt(p.correctIs, { c: text.choices[x.answer] })}</div>
              {text.why && <div className="rules-why">{text.why}</div>}
              {x.article && <div className="status">{fmt(p.article, { a: x.article })}</div>}
            </div>
          );
        })}
        <div className="rules-nav">
          {missed.length > 0 && <button className="btn primary" disabled={!!waitRef} onClick={() => start(missed.map(x => x.id))}>{p.again}</button>}
          <button className="btn" onClick={() => { setRun(null); setDone(false); }}>{p.restart}</button>
        </div>
      </>
    );
  }

  const cur = run.questions[idx];
  const perm = run.perms[cur.id];
  const text = pick<QuizText>(cur, lang);
  const shown: PhoneText = { q: text.q, choices: perm.map(i => text.choices[i]) as PhoneText['choices'] };
  const chosenOriginal = answers[cur.id];
  const chosen = chosenOriginal === undefined ? null : perm.indexOf(chosenOriginal);
  const correctPlace = perm.indexOf(cur.answer);
  return (
    <>
      <div className="rules-top"><b>{p.practiceTitle}</b><span>{q[run.discipline]} · {run.level === 'mixed' ? p.mixed : q[run.level]}</span></div>
      <QuestionCard t={t} lang={lang} n={idx + 1} total={total} q={shown} chosen={chosen} disabled={chosen !== null}
        onChoose={place => setAnswers(a => ({ ...a, [cur.id]: perm[place] }))}
        marks={chosen !== null ? { correct: correctPlace } : undefined} />
      {chosen !== null && (
        <div className={'rules-card review ' + (chosen === correctPlace ? 'ok' : 'ng')}>
          <b>{chosen === correctPlace ? p.right : p.wrong}</b>
          {chosen !== correctPlace && <div className="status">{fmt(p.correctIs, { c: `${LETTERS[correctPlace]} ${shown.choices[correctPlace]}` })}</div>}
          {text.why && <div className="rules-why">{text.why}</div>}
          {cur.article && <div className="status">{fmt(p.article, { a: cur.article })}</div>}
        </div>
      )}
      <div className="rules-nav">
        {chosen !== null && (idx < total - 1
          ? <button className="btn primary" onClick={() => setIdx(i => i + 1)}>{p.nextQ}</button>
          : <button className="btn primary" onClick={finish}>{p.finish}</button>)}
      </div>
    </>
  );
}

