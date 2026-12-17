import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DISCIPLINES, LEVELS, QUIZ_LANGS, cleanDraft, contentChanged, exportFile, textFor,
  type ClientMessage, type Discipline, type Level, type QuizBank, type QuizDraft, type QuizImportResult,
  type QuizItem, type QuizLang, type QuizProblem, type QuizStatus, type QuizText,
} from '@scoring-test/shared';
import { fmt, type Dict, type Lang } from '../src/i18n';
import { AiPaste } from './AiPaste';
import { AiApi, type AiReply } from './AiApi';
import { Exam } from './Exam';
import { Practice } from './Practice';
import type { Info } from './types';
import type { AiState, ExamInfo, PracticeOpen, PracticeRecord } from '@scoring-test/shared';

type Sub = 'bank' | 'exam' | 'practice';
function loadSub(): Sub {
  try { const v = localStorage.getItem('st.rulesSub'); return v === 'exam' || v === 'practice' ? v : 'bank'; } catch { return 'bank'; }
}

/** What the editor holds: every field as typed, both languages always present. */
interface Form {
  discipline: Discipline;
  level: Level;
  article: string;
  edition: string;
  answer: 0 | 1 | 2 | null;
  ja: QuizText;
  en: QuizText;
}
const blankText = (): QuizText => ({ q: '', choices: ['', '', ''], why: '' });
const isBlank = (x: QuizText) => !x.q.trim() && x.choices.every(c => !c.trim()) && !x.why.trim();
const LETTERS = ['A', 'B', 'C'] as const;

function formOf(item: QuizItem | null): Form {
  if (!item) return { discipline: 'kyorugi', level: 'basic', article: '', edition: '', answer: null, ja: blankText(), en: blankText() };
  return {
    discipline: item.discipline, level: item.level, article: item.article, edition: item.edition, answer: item.answer,
    ja: item.ja ? { ...item.ja, choices: [...item.ja.choices] } : blankText(),
    en: item.en ? { ...item.en, choices: [...item.en.choices] } : blankText(),
  };
}
/** The form as a question, the way the server will read it. An untouched language is left out. */
function rawOf(f: Form) {
  return {
    discipline: f.discipline, level: f.level, article: f.article, edition: f.edition, answer: f.answer,
    ja: isBlank(f.ja) ? null : f.ja, en: isBlank(f.en) ? null : f.en,
  };
}
const sameForm = (a: Form, b: Form) => JSON.stringify(rawOf(a)) === JSON.stringify(rawOf(b));

type StatusFilter = 'all' | 'draft' | 'checked' | 'adopted' | 'resting';
type LangFilter = 'all' | 'missingJa' | 'missingEn';

const when = (iso: string | null, lang: Lang) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
};

let refSeq = 0;
const nextRef = () => `r${Date.now().toString(36)}${(refSeq++).toString(36)}`;

interface Props {
  t: Dict;
  lang: Lang;
  bank: QuizBank | null;
  send: (m: ClientMessage) => void;
  /** Answers to this page's own requests, by ref. */
  replies: Record<string, { id?: string; problem?: QuizProblem; result?: QuizImportResult }>;
}
interface RulesProps extends Props {
  ai: AiState | null;
  aiReplies: Record<string, AiReply>;
  info: Info;
  exam: ExamInfo | null;
  practice: PracticeOpen | null;
  records: PracticeRecord[];
  setOnline: (on: boolean) => void;
}

/** The rules test: the question bank, the exam, and practice. */
export function Rules({ t, lang, bank, send, replies, info, exam, practice, records, setOnline, ai, aiReplies }: RulesProps) {
  const q = t.quiz;
  const [sub, setSubState] = useState<Sub>(loadSub);
  function setSub(s: Sub) { setSubState(s); try { localStorage.setItem('st.rulesSub', s); } catch { /* not remembered */ } }
  if (!bank) return <div className="status inst-wide">{t.connecting}</div>;
  if (!bank.accepted) {
    return (
      <div className="card inst-wide notice-card">
        <h2>{q.noticeTitle}</h2>
        <ul className="steps">{q.notice.map(line => <li key={line}>{line}</li>)}</ul>
        <div className="row"><button className="btn primary" onClick={() => send({ type: 'quizAccept' })}>{q.accept}</button></div>
      </div>
    );
  }
  return (
    <>
      <div className="inst-wide row" style={{ justifyContent: 'space-between' }}>
        <div className="seg sub-seg" role="group" aria-label={t.tabRules}>
          {(['bank', 'exam', 'practice'] as Sub[]).map(s => (
            <button key={s} aria-pressed={sub === s} onClick={() => setSub(s)}>
              {q.sub[s]}{s === 'exam' && exam ? ' ●' : s === 'practice' && practice ? ' ●' : ''}
            </button>
          ))}
        </div>
      </div>
      {sub === 'bank' && <Bank t={t} lang={lang} bank={bank} send={send} replies={replies} ai={ai} aiReplies={aiReplies} />}
      {sub === 'exam' && <Exam t={t} lang={lang} info={info} bank={bank} exam={exam} practice={practice} send={send} setOnline={setOnline} />}
      {sub === 'practice' && <Practice t={t} lang={lang} info={info} bank={bank} exam={exam} open={practice} records={records} send={send} setOnline={setOnline} />}
    </>
  );
}

function Bank({ t, lang, bank, send, replies, ai, aiReplies }: Props & { bank: QuizBank; ai: AiState | null; aiReplies: Record<string, AiReply> }) {
  const q = t.quiz;
  const [discipline, setDiscipline] = useState<Discipline | 'all'>('all');
  const [level, setLevel] = useState<Level | 'all'>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [langFilter, setLangFilter] = useState<LangFilter>('all');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // What the right column shows above the list: a question (its id, or 'new'), the AI panel, or nothing.
  const [open, setOpen] = useState<string | null>(null);
  const [importRef, setImportRef] = useState<string | null>(null);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [checker, setChecker] = useState(bank.checker);
  useEffect(() => setChecker(bank.checker), [bank.checker]);

  const items = bank.items;
  const counts = useMemo(() => ({
    adopted: items.filter(x => x.status === 'adopted').length,
    draft: items.filter(x => x.status === 'draft').length,
    resting: items.filter(x => x.status === 'resting').length,
  }), [items]);

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(x => {
      if (discipline !== 'all' && x.discipline !== discipline) return false;
      if (level !== 'all' && x.level !== level) return false;
      if (status === 'checked' ? !(x.status === 'draft' && x.checkedBy) : status !== 'all' && x.status !== status) return false;
      if (langFilter === 'missingJa' && x.ja) return false;
      if (langFilter === 'missingEn' && x.en) return false;
      if (words.length) {
        const hay = [x.article, x.edition, ...QUIZ_LANGS.flatMap(l => (x[l] ? [x[l]!.q, ...x[l]!.choices, x[l]!.why] : []))].join(' ').toLowerCase();
        if (!words.every(w => hay.includes(w))) return false;
      }
      return true;
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [items, discipline, level, status, langFilter, search]);

  // Forget selections of questions that are gone.
  useEffect(() => {
    setPicked(p => {
      const ids = new Set(items.map(x => x.id));
      const next = new Set([...p].filter(id => ids.has(id)));
      return next.size === p.size ? p : next;
    });
    if (open && open !== 'new' && open !== 'ai' && open !== 'api' && !items.some(x => x.id === open)) setOpen(null);
  }, [items, open]);

  // The answer to an import.
  useEffect(() => {
    const r = importRef && replies[importRef]?.result;
    if (!r) return;
    setImportRef(null);
    if (r.added + r.duplicates + r.invalid.length === 0) { setImportNote(q.importNone); return; }
    const lines = [fmt(q.importResult, { added: r.added, duplicates: r.duplicates, invalid: r.invalid.length })];
    for (const bad of r.invalid.slice(0, 10)) lines.push(fmt(q.invalidAt, { n: bad.index + 1, why: q.problems[bad.problem] }));
    if (r.invalid.length > 10) lines.push('…');
    setImportNote(lines.join('\n'));
  }, [importRef, replies, q]);

  function togglePick(id: string) {
    setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  const allShownPicked = shown.length > 0 && shown.every(x => picked.has(x.id));
  function pickAllShown() {
    setPicked(p => {
      const n = new Set(p);
      if (allShownPicked) for (const x of shown) n.delete(x.id); else for (const x of shown) n.add(x.id);
      return n;
    });
  }
  function deletePicked() {
    if (!picked.size || !confirm(fmt(q.confirmDelete, { n: picked.size }))) return;
    send({ type: 'quizDelete', ids: [...picked] });
    setPicked(new Set());
  }

  function download(list: QuizItem[]) {
    const body = JSON.stringify(exportFile(list, new Date().toISOString()), null, 2);
    const url = URL.createObjectURL(new Blob([body], { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    link.href = url;
    link.download = `rules-quiz-${stamp}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const fileRef = useRef<HTMLInputElement>(null);
  async function importFile(file: File) {
    setImportNote(null);
    let data: unknown;
    try { data = JSON.parse(await file.text()); } catch { setImportNote(q.importBad); return; }
    const ref = nextRef();
    setImportRef(ref);
    send({ type: 'quizImport', ref, data });
  }

  const statusLabel = (x: QuizItem) => (x.status === 'draft' ? (x.checkedBy ? q.checked : q.draft) : q[x.status]);
  const statusClass = (x: QuizItem) => (x.status === 'adopted' ? 'on' : x.status === 'draft' && x.checkedBy ? 'chk' : x.status === 'resting' ? 'rest' : '');

  return (
    <>
      <div className="col">
        <div className="card">
          <h2>{q.checker}</h2>
          <div className="row">
            <input className="field" style={{ height: 38, fontSize: 14, flex: 1, minWidth: 0 }} value={checker} maxLength={80}
              aria-label={q.checker} onChange={e => setChecker(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') send({ type: 'quizSetChecker', name: checker }); }} />
            <button className="btn" style={{ height: 38, fontSize: 13 }} disabled={checker.trim() === bank.checker}
              onClick={() => send({ type: 'quizSetChecker', name: checker })}>{q.checkerSave}</button>
          </div>
          <div className="status">{q.checkerHelp}</div>
          {!bank.checker && <div className="msg info">{q.checkerNeeded}</div>}
        </div>

        <div className="card">
          <h2>{q.filter}</h2>
          <Select label={q.discipline} value={discipline} onChange={setDiscipline}
            options={[['all', q.all], ...DISCIPLINES.map(d => [d, q[d]] as [Discipline, string])]} />
          <Select label={q.level} value={level} onChange={setLevel}
            options={[['all', q.all], ...LEVELS.map(l => [l, q[l]] as [Level, string])]} />
          <Select label={q.status} value={status} onChange={setStatus}
            options={[['all', q.all], ['draft', q.draft], ['checked', q.checked], ['adopted', q.adopted], ['resting', q.resting]]} />
          <Select label={q.language} value={langFilter} onChange={setLangFilter}
            options={[['all', q.all], ['missingJa', q.missingJa], ['missingEn', q.missingEn]]} />
          <label className="field-label">
            <span className="status">{q.search}</span>
            <input className="field" style={{ height: 38, fontSize: 14 }} value={search} placeholder={q.searchPlaceholder} onChange={e => setSearch(e.target.value)} />
          </label>
        </div>

        <div className="card">
          <h2>{q.file}</h2>
          <div className="status">{q.fileHelp}</div>
          <div className="row">
            <button className="btn" style={{ height: 36, fontSize: 13 }} disabled={!items.length} onClick={() => download(items)}>{fmt(q.exportAll, { n: items.length })}</button>
            {shown.length !== items.length && (
              <button className="btn" style={{ height: 36, fontSize: 13 }} disabled={!shown.length} onClick={() => download(shown)}>{fmt(q.exportShown, { n: shown.length })}</button>
            )}
            <button className="btn" style={{ height: 36, fontSize: 13 }} onClick={() => fileRef.current?.click()}>{q.importFile}</button>
            <input ref={fileRef} type="file" accept=".json,application/json" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importFile(f); }} />
          </div>
          {importRef && <div className="status">…</div>}
          {importNote && <div className="msg info pre-line">{importNote}</div>}
        </div>
      </div>

      <div className="col">
        {open === 'ai' && (
          <AiPaste t={t} lang={lang} bank={bank} send={send} replies={replies} onClose={() => setOpen(null)}
            onReview={() => { setDiscipline('all'); setLevel('all'); setStatus('draft'); setLangFilter('all'); setSearch(''); setOpen(null); }} />
        )}
        {open === 'api' && (
          <AiApi t={t} lang={lang} bank={bank} ai={ai} replies={aiReplies} send={send} onClose={() => setOpen(null)}
            onReview={() => { setDiscipline('all'); setLevel('all'); setStatus('draft'); setLangFilter('all'); setSearch(''); setOpen(null); }} />
        )}
        {open && open !== 'ai' && open !== 'api' && (
          <Editor key={open} t={t} lang={lang} bank={bank} item={open === 'new' ? null : items.find(x => x.id === open) ?? null}
            send={send} replies={replies} onClose={() => setOpen(null)} onCreated={id => setOpen(id)} />
        )}

        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{q.bank} <span className="muted">· {fmt(q.counts, counts)}</span></h2>
            <div className="row">
              <button className="btn" style={{ height: 36, fontSize: 13 }} onClick={() => setOpen('ai')}>{q.ai.open}</button>
              <button className="btn" style={{ height: 36, fontSize: 13 }} onClick={() => setOpen('api')}>{q.apiMake.open}</button>
              <button className="btn primary" style={{ height: 36, fontSize: 13 }} onClick={() => setOpen('new')}>{q.newQuestion}</button>
            </div>
          </div>
          {items.length === 0 ? <div className="status">{q.none}</div> : (
            <>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <label className="row status" style={{ gap: 6 }}>
                  <input type="checkbox" checked={allShownPicked} disabled={!shown.length} onChange={pickAllShown} />
                  {q.selectShown} · {fmt(q.shown, { n: shown.length })}
                </label>
                <button className="icon-btn danger" disabled={!picked.size} onClick={deletePicked}>{fmt(q.deleteSelected, { n: picked.size })}</button>
              </div>
              {shown.length === 0 && <div className="status">{q.noneShown}</div>}
              <ul className="quiz-list">
                {shown.map(x => {
                  const text = textFor(x, lang);
                  return (
                    <li key={x.id} className={'quiz-row' + (open === x.id ? ' open' : '')}>
                      <input type="checkbox" checked={picked.has(x.id)} onChange={() => togglePick(x.id)} aria-label={text.q} />
                      <button className="quiz-open" onClick={() => setOpen(x.id)}>
                        <span className="quiz-tags">
                          <span className={'pill ' + statusClass(x)}>{statusLabel(x)}</span>
                          <span className="muted">{q[x.discipline]} · {q[x.level]}{x.article && ` · ${x.article}`}</span>
                          {!x.ja && <span className="pill off">{q.missingJa}</span>}
                          {!x.en && <span className="pill off">{q.missingEn}</span>}
                        </span>
                        <span className="quiz-q">{text.q}</span>
                        {x.checkedBy && <span className="muted quiz-by">{fmt(q.checkedBy, { name: x.checkedBy, at: when(x.checkedAt, lang) })}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function Select<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (v: T) => void; options: [T, string][];
}) {
  return (
    <label className="settings-row">
      <span>{label}</span>
      <select className="sel sm quiz-filter" value={value} onChange={e => onChange(e.target.value as T)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

/** One question: its wording in both languages side by side, then its check and status. */
function Editor({ t, lang, bank, item, send, replies, onClose, onCreated }: {
  t: Dict; lang: Lang; bank: QuizBank; item: QuizItem | null; send: (m: ClientMessage) => void;
  replies: Props['replies']; onClose: () => void; onCreated: (id: string) => void;
}) {
  const q = t.quiz;
  const [form, setForm] = useState<Form>(() => formOf(item));
  const [problem, setProblem] = useState<QuizProblem | null>(null);
  const [saveRef, setSaveRef] = useState<string | null>(null);
  const saved = useMemo(() => formOf(item), [item]);
  const dirty = !item || !sameForm(form, saved);
  const typed = item ? dirty : !sameForm(form, formOf(null));   // something would be lost by closing

  // A save's answer: show the problem, or (for a new question) open what was made.
  useEffect(() => {
    const r = saveRef && replies[saveRef];
    if (!r) return;
    setSaveRef(null);
    if (r.problem) setProblem(r.problem);
    else if (r.id && !item) onCreated(r.id);
  }, [saveRef, replies, item, onCreated]);
  // After a save the server sends the question back as stored: take that as the form. Only then:
  // the bank is sent whole after every change anywhere, and that must not wipe what is being typed.
  const stamp = item?.updatedAt;
  useEffect(() => { if (item) setForm(formOf(item)); }, [stamp]);   // eslint-disable-line react-hooks/exhaustive-deps

  const draftNow = useMemo(() => cleanDraft(rawOf(form)), [form]);
  const losesCheck = !!item?.checkedBy && dirty && 'draft' in draftNow && contentChanged(item, draftNow.draft as QuizDraft);

  function save() {
    const c = cleanDraft(rawOf(form));
    if ('problem' in c) { setProblem(c.problem); return; }
    setProblem(null);
    const ref = nextRef();
    setSaveRef(ref);
    send({ type: 'quizSave', ref, id: item?.id ?? null, draft: rawOf(form) });
  }
  const setText = (l: QuizLang, patch: Partial<QuizText>) => setForm(f => ({ ...f, [l]: { ...f[l], ...patch } }));
  const setChoice = (l: QuizLang, i: number, v: string) =>
    setForm(f => { const choices = [...f[l].choices] as QuizText['choices']; choices[i] = v; return { ...f, [l]: { ...f[l], choices } }; });
  const status = (s: QuizStatus) => item && send({ type: 'quizStatus', id: item.id, status: s });

  return (
    <div className="card quiz-editor">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{item ? q.edit : q.create}{dirty && item && <span className="unsaved-tag"> · {q.unsaved}</span>}</h2>
        <button className="icon-btn" onClick={() => { if (!typed || confirm(q.confirmDiscard)) onClose(); }} aria-label={q.cancel}>×</button>
      </div>

      <div className="quiz-meta">
        <label className="field-label"><span className="status">{q.discipline}</span>
          <select className="sel" value={form.discipline} onChange={e => setForm(f => ({ ...f, discipline: e.target.value as Discipline }))}>
            {DISCIPLINES.map(d => <option key={d} value={d}>{q[d]}</option>)}
          </select>
        </label>
        <label className="field-label"><span className="status">{q.level}</span>
          <select className="sel" value={form.level} onChange={e => setForm(f => ({ ...f, level: e.target.value as Level }))}>
            {LEVELS.map(l => <option key={l} value={l}>{q[l]}</option>)}
          </select>
        </label>
        <label className="field-label"><span className="status">{q.article}</span>
          <input className="field quiz-input" value={form.article} maxLength={200} placeholder={q.articlePlaceholder} onChange={e => setForm(f => ({ ...f, article: e.target.value }))} />
        </label>
        <label className="field-label"><span className="status">{q.edition}</span>
          <input className="field quiz-input" value={form.edition} maxLength={200} placeholder={q.editionPlaceholder} onChange={e => setForm(f => ({ ...f, edition: e.target.value }))} />
        </label>
      </div>

      <div className="status">{q.oneLanguage}</div>
      <div className="quiz-langs">
        {QUIZ_LANGS.map(l => (
          <fieldset key={l} className="quiz-lang" lang={l}>
            <legend>{q[l]}</legend>
            <label className="field-label"><span className="status">{q.questionText}</span>
              <textarea className="field quiz-area" rows={3} value={form[l].q} onChange={e => setText(l, { q: e.target.value })} />
            </label>
            {LETTERS.map((letter, i) => (
              <div key={letter} className="quiz-choice">
                <label className="quiz-correct" title={q.correct}>
                  <input type="radio" name={`answer-${item?.id ?? 'new'}-${l}`} checked={form.answer === i} aria-label={`${q.correct} ${letter}`}
                    onChange={() => setForm(f => ({ ...f, answer: i as 0 | 1 | 2 }))} />
                  <b>{letter}</b>
                </label>
                <input className="field quiz-input" aria-label={fmt(q.choice, { c: letter })} value={form[l].choices[i]}
                  onChange={e => setChoice(l, i, e.target.value)} />
              </div>
            ))}
            <label className="field-label"><span className="status">{q.why}</span>
              <textarea className="field quiz-area" rows={2} value={form[l].why} onChange={e => setText(l, { why: e.target.value })} />
            </label>
          </fieldset>
        ))}
      </div>

      {problem && <div className="msg err">{q.problems[problem]}</div>}
      {losesCheck && <div className="msg info">{q.willUncheck}</div>}
      {item && dirty && <div className="status">{q.saveFirst}</div>}
      <div className="row">
        <button className="btn primary" disabled={!dirty || !!saveRef} onClick={save}>{item ? q.save : q.saveNew}</button>
      </div>

      {item && (
        <div className="quiz-status">
          <div className="row">
            <span className={'pill ' + (item.status === 'adopted' ? 'on' : item.checkedBy && item.status === 'draft' ? 'chk' : item.status === 'resting' ? 'rest' : '')}>
              {item.status === 'draft' ? (item.checkedBy ? q.checked : q.draft) : q[item.status]}
            </span>
            {item.checkedBy && <span className="status">{fmt(q.checkedBy, { name: item.checkedBy, at: when(item.checkedAt, lang) })}</span>}
          </div>
          {item.status === 'draft' && !item.checkedBy && (
            <>
              <div className="status">{q.checkHelp}</div>
              {!bank.checker && <div className="msg info">{q.checkerNeeded}</div>}
              <div className="row">
                <button className="btn" disabled={dirty || !bank.checker} onClick={() => send({ type: 'quizCheck', id: item.id })}>{q.checkBtn}</button>
              </div>
            </>
          )}
          {item.status === 'draft' && item.checkedBy && (
            <>
              <div className="status">{q.adoptHelp}</div>
              <div className="row">
                <button className="btn primary" disabled={dirty} onClick={() => status('adopted')}>{q.adopt}</button>
                <button className="btn" disabled={dirty} onClick={() => status('draft')}>{q.uncheck}</button>
              </div>
            </>
          )}
          {item.status === 'adopted' && (
            <div className="row">
              <button className="btn" disabled={dirty} onClick={() => status('resting')}>{q.rest}</button>
              <button className="btn" disabled={dirty} onClick={() => status('draft')}>{q.toDraft}</button>
            </div>
          )}
          {item.status === 'resting' && (
            <div className="row">
              <button className="btn" disabled={dirty} onClick={() => status('adopted')}>{q.unrest}</button>
              <button className="btn" disabled={dirty} onClick={() => status('draft')}>{q.toDraft}</button>
            </div>
          )}
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="status">{fmt(q.source, { how: q[item.source], at: when(item.createdAt, lang) })}</span>
            <button className="icon-btn danger" onClick={() => { if (confirm(q.confirmRemove)) send({ type: 'quizDelete', ids: [item.id] }); }}>{q.remove}</button>
          </div>
        </div>
      )}
    </div>
  );
}
