import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DISCIPLINES, LEVELS, PROMPT_SOFT_MAX, buildPrompt, extractQuestions,
  type ClientMessage, type Discipline, type Level, type QuizBank, type QuizImportResult, type QuizProblem,
} from '@scoring-test/shared';
import { fmt, type Dict, type Lang } from '../src/i18n';
import { NumberField } from '../src/NumberField';

// The request's settings are remembered on this PC: the same instructor makes batch after batch.
const KEY = 'st.quizPrompt';
export interface Saved { discipline: Discipline; counts: Record<Level, number>; edition: string; scope: string }
function loadSaved(): Saved {
  const fallback: Saved = { discipline: 'kyorugi', counts: { basic: 10, standard: 5, hard: 0 }, edition: '', scope: '' };
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null') as Partial<Saved> | null;
    if (!v) return fallback;
    return {
      discipline: DISCIPLINES.includes(v.discipline as Discipline) ? v.discipline as Discipline : fallback.discipline,
      counts: { ...fallback.counts, ...(v.counts ?? {}) },
      edition: typeof v.edition === 'string' ? v.edition : '',
      scope: typeof v.scope === 'string' ? v.scope : '',
    };
  } catch { return fallback; }
}

/** The request's settings, shared by copy-and-paste and the API, and remembered on this PC. */
export function usePromptSettings() {
  const [s, setS] = useState<Saved>(loadSaved);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not remembered */ } }, [s]);
  return [s, setS] as const;
}

/** Discipline, edition, how many of each level, and the part of the rules to draw from. */
export function PromptFields({ t, s, setS }: { t: Dict; s: Saved; setS: (f: (v: Saved) => Saved) => void }) {
  const q = t.quiz, a = q.ai;
  const total = s.counts.basic + s.counts.standard + s.counts.hard;
  const setCount = (l: Level, n: number) => setS(v => ({ ...v, counts: { ...v.counts, [l]: n } }));
  return (
    <>
      <div className="quiz-meta">
        <label className="field-label"><span className="status">{q.discipline}</span>
          <select className="sel" value={s.discipline} onChange={e => setS(v => ({ ...v, discipline: e.target.value as Discipline }))}>
            {DISCIPLINES.map(d => <option key={d} value={d}>{q[d]}</option>)}
          </select>
        </label>
        <label className="field-label"><span className="status">{q.edition}</span>
          <input className="field quiz-input" value={s.edition} maxLength={200} placeholder={q.editionPlaceholder}
            onChange={e => setS(v => ({ ...v, edition: e.target.value }))} />
        </label>
      </div>
      <div className="status">{a.editionHelp}</div>
      <div className="row quiz-counts">
        {LEVELS.map(l => (
          <label key={l} className="row" style={{ gap: 6 }}>
            <span>{q[l]}</span>
            <NumberField value={s.counts[l]} min={0} max={50} step={1} label={q[l]} onCommit={n => setCount(l, Math.round(n))} />
          </label>
        ))}
        <b>{fmt(a.total, { n: total })}</b>
      </div>
      {total === 0 && <div className="msg info">{a.none}</div>}
      {total > PROMPT_SOFT_MAX && <div className="msg info">{fmt(a.tooMany, { max: PROMPT_SOFT_MAX })}</div>}
      <label className="field-label"><span className="status">{a.scope}</span>
        <input className="field quiz-input" value={s.scope} maxLength={300} placeholder={a.scopePlaceholder}
          onChange={e => setS(v => ({ ...v, scope: e.target.value }))} />
      </label>
    </>
  );
}

/** What reading the questions in gave: counts, the ones that could not be used, and what next. */
export function ImportResult({ t, r, truncated, onReview }: { t: Dict; r: QuizImportResult; truncated: boolean; onReview: () => void }) {
  const q = t.quiz, a = q.ai;
  return (
    <>
      <div className="msg info pre-line">
        {fmt(a.result, { added: r.added, duplicates: r.duplicates, invalid: r.invalid.length })}
        {r.invalid.slice(0, 10).map(bad => '\n' + fmt(q.invalidAt, { n: bad.index + 1, why: q.problems[bad.problem] })).join('')}
        {r.invalid.length > 10 ? '\n…' : ''}
      </div>
      {truncated && <div className="msg err">{a.truncated}</div>}
      {r.added > 0 && (
        <>
          <div className="status">{a.reviewHelp}</div>
          <div className="row"><button className="btn" onClick={onReview}>{a.review}</button></div>
        </>
      )}
    </>
  );
}

let refSeq = 0;

/** Copy-and-paste with any chat AI: build the request, then read the answer back into drafts. */
export function AiPaste({ t, lang, bank, send, replies, onClose, onReview }: {
  t: Dict; lang: Lang; bank: QuizBank; send: (m: ClientMessage) => void;
  replies: Record<string, { result?: QuizImportResult; problem?: QuizProblem }>;
  onClose: () => void; onReview: () => void;
}) {
  const q = t.quiz;
  const a = q.ai;
  const [s, setS] = usePromptSettings();
  const total = s.counts.basic + s.counts.standard + s.counts.hard;
  const prompt = useMemo(
    () => buildPrompt({ ...s, lang: lang === 'ja' ? 'ja' : 'en' }, bank.items),
    [s, lang, bank.items],
  );

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const promptRef = useRef<HTMLTextAreaElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyState('copied');
    } catch {
      // Older setups without the clipboard API: select it and use the old command.
      const el = promptRef.current;
      el?.select();
      setCopyState(el && document.execCommand('copy') ? 'copied' : 'failed');
    }
  }
  useEffect(() => setCopyState('idle'), [prompt]);

  const [answer, setAnswer] = useState('');
  const [ref, setRef] = useState<string | null>(null);
  const [result, setResult] = useState<{ r: QuizImportResult; truncated: boolean } | null>(null);
  const [notFound, setNotFound] = useState(false);
  const truncatedRef = useRef(false);

  function read() {
    setResult(null); setNotFound(false);
    const found = extractQuestions(answer);
    if (!found.questions.length) { setNotFound(true); return; }
    // What the request fixed need not be repeated by the AI: fill it in where it left it out.
    const data = found.questions.map(x => {
      const o = (x && typeof x === 'object' ? { ...(x as Record<string, unknown>) } : x) as Record<string, unknown>;
      if (o && typeof o === 'object') {
        if (!o.discipline) o.discipline = s.discipline;
        if (!o.edition && s.edition.trim()) o.edition = s.edition.trim();
      }
      return o;
    });
    truncatedRef.current = found.truncated;
    const r = `ai${Date.now().toString(36)}${(refSeq++).toString(36)}`;
    setRef(r);
    send({ type: 'quizImport', ref: r, data, source: 'paste' });
  }
  useEffect(() => {
    const r = ref && replies[ref]?.result;
    if (!r) return;
    setRef(null);
    setResult({ r, truncated: truncatedRef.current });
    if (r.added) setAnswer('');
  }, [ref, replies]);

  return (
    <div className="card quiz-editor">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{a.title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label={q.cancel}>×</button>
      </div>
      <div className="status">{a.intro}</div>

      <h3 className="quiz-step">{a.step1}</h3>
      <PromptFields t={t} s={s} setS={setS} />

      <h3 className="quiz-step">{a.step2}</h3>
      <textarea ref={promptRef} className="field quiz-area mono quiz-prompt" rows={8} readOnly value={prompt} />
      <div className="row">
        <button className="btn primary" disabled={total === 0} onClick={copy}>{a.copy}</button>
        {copyState === 'copied' && <span className="pill on">{a.copied}</span>}
        {copyState === 'failed' && <span className="warn">{a.copyFailed}</span>}
      </div>

      <h3 className="quiz-step">{a.step3}</h3>
      <ol className="steps">{a.steps.map(line => <li key={line}>{line}</li>)}</ol>
      <ul className="steps muted">{a.notes.map(line => <li key={line}>{line}</li>)}</ul>

      <h3 className="quiz-step">{a.step4}</h3>
      <textarea className="field quiz-area" rows={6} value={answer} placeholder={a.pastePlaceholder}
        onChange={e => { setAnswer(e.target.value); setNotFound(false); }} />
      <div className="row">
        <button className="btn primary" disabled={!answer.trim() || !!ref} onClick={read}>{a.read}</button>
      </div>
      {notFound && <div className="msg err">{a.notFound}</div>}
      {result && <ImportResult t={t} r={result.r} truncated={result.truncated} onReview={onReview} />}
    </div>
  );
}
