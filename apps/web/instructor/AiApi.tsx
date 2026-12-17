import { useEffect, useState } from 'react';
import {
  PDF_MAX_BYTES, PROVIDERS, TEXT_MAX_CHARS,
  type AiModel, type AiOutcome, type AiProblem, type AiState, type ClientMessage, type Provider, type QuizBank,
} from '@scoring-test/shared';
import { fmt, type Dict, type Lang } from '../src/i18n';
import { ImportResult, PromptFields, usePromptSettings } from './AiPaste';

/** What the server said about one of this page's requests. */
export interface AiReply {
  models?: AiModel[];
  progress?: { chars: number; seconds: number };
  outcome?: AiOutcome;
  problem?: AiProblem;
  detail?: string;
}

/** The model to start with when none has been chosen: the strongest general one we know of. */
const PREFERRED: Partial<Record<Provider, RegExp>> = { anthropic: /^claude-opus-5-5$/, openai: /^gpt-/, google: /pro/ };
function defaultModel(p: Provider, list: AiModel[]): string | null {
  const re = PREFERRED[p];
  return (re && list.find(m => re.test(m.id))?.id) ?? list[0]?.id ?? null;
}

type SourceMode = 'pdf' | 'text';
let refSeq = 0;
const newRef = () => `api${Date.now().toString(36)}${(refSeq++).toString(36)}`;
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/** Making questions through an AI company's API with the instructor's own key. */
export function AiApi({ t, lang, bank, ai, replies, send, onClose, onReview }: {
  t: Dict; lang: Lang; bank: QuizBank; ai: AiState | null; replies: Record<string, AiReply>;
  send: (m: ClientMessage) => void; onClose: () => void; onReview: () => void;
}) {
  const q = t.quiz, a = q.apiMake;
  const [s, setS] = usePromptSettings();
  const total = s.counts.basic + s.counts.standard + s.counts.hard;
  const provider: Provider = ai?.provider ?? 'anthropic';
  const ps = ai?.providers[provider];
  const [keyInput, setKeyInput] = useState('');
  const [keyRef, setKeyRef] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState(ai?.providers.compatible.baseUrl ?? '');
  useEffect(() => { setBaseUrl(ai?.providers.compatible.baseUrl ?? ''); }, [ai?.providers.compatible.baseUrl]);
  const [mode, setMode] = useState<SourceMode>(() => (localStorage.getItem('st.apiSource') === 'text' ? 'text' : 'pdf'));
  useEffect(() => { try { localStorage.setItem('st.apiSource', mode); } catch { /* not remembered */ } }, [mode]);
  const [pdf, setPdf] = useState<{ name: string; size: number; data: string } | null>(null);
  const [pdfBig, setPdfBig] = useState(false);
  const [text, setText] = useState('');
  const [runRef, setRunRef] = useState<string | null>(null);

  const keyReply = keyRef ? replies[keyRef] : undefined;
  const run = runRef ? replies[runRef] : undefined;
  const running = !!runRef && !run?.outcome && !run?.problem;
  // The clock while waiting: a long PDF can take minutes before the first word comes back.
  const [startedAt, setStartedAt] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const elapsed = Math.round((Date.now() - startedAt) / 1000);
  const models = ps?.models ?? null;
  const model = ps?.model && models?.some(m => m.id === ps.model) ? ps.model : ps?.model ?? null;

  // Once the list arrives, settle on a model if none is chosen yet.
  useEffect(() => {
    if (!ps || !models?.length) return;
    if (!ps.model || !models.some(m => m.id === ps.model)) {
      const m = defaultModel(provider, models);
      if (m) send({ type: 'aiChoose', provider, model: m });
    }
  }, [provider, ps, models, send]);
  // A saved key whose models are not known yet (after a restart): fetch them.
  useEffect(() => {
    if (ps?.hasKey && ps.models === null && !keyRef) {
      const r = newRef();
      setKeyRef(r);
      send({ type: 'aiListModels', ref: r, provider });
    }
  }, [ps?.hasKey, ps?.models, provider, keyRef, send]);

  function chooseProvider(p: Provider) {
    setKeyRef(null); setKeyInput('');
    send({ type: 'aiChoose', provider: p, model: null });
  }
  function saveKey() {
    if (!keyInput.trim()) return;
    if (provider === 'compatible') send({ type: 'aiChoose', provider, model: null, baseUrl });
    const r = newRef();
    setKeyRef(r);
    send({ type: 'aiSetKey', ref: r, provider, key: keyInput.trim() });
    setKeyInput('');   // the page does not keep the key once it is handed over
  }
  function deleteKey() {
    if (!confirm(fmt(a.confirmDelete, { name: a.providers[provider] }))) return;
    setKeyRef(null);
    send({ type: 'aiDeleteKey', provider });
  }
  function refresh() {
    const r = newRef();
    setKeyRef(r);
    send({ type: 'aiListModels', ref: r, provider });
  }
  function pickPdf(f: File | undefined) {
    setPdf(null); setPdfBig(false);
    if (!f) return;
    if (f.size > PDF_MAX_BYTES) { setPdfBig(true); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      setPdf({ name: f.name, size: f.size, data: url.slice(url.indexOf(',') + 1) });
    };
    reader.readAsDataURL(f);
  }
  function start() {
    if (!model) return;
    const r = newRef();
    setRunRef(r);
    setStartedAt(Date.now());
    send({
      type: 'aiRun', ref: r, provider, model,
      options: { ...s, lang: lang === 'ja' ? 'ja' : 'en' },
      source: mode === 'pdf' && pdf ? { pdf: { name: pdf.name, data: pdf.data } } : { text: text.slice(0, TEXT_MAX_CHARS) },
    });
  }

  const hasSource = mode === 'pdf' ? !!pdf : text.trim().length > 0;
  const canRun = !!ps?.hasKey && !!model && total > 0 && hasSource && !running;
  const problemMsg = (r?: AiReply) => r?.problem && (
    <div className="msg err pre-line">
      {a.problems[r.problem]}
      {r.detail && r.problem !== 'nothing' ? '\n' + fmt(a.detail, { d: r.detail }) : ''}
    </div>
  );

  return (
    <div className="card quiz-editor">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{a.title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label={q.cancel}>×</button>
      </div>
      <div className="status">{a.intro}</div>
      <div className="msg info">{a.cost}</div>
      <div className="status">{a.data}</div>

      <h3 className="quiz-step">{a.step1}</h3>
      <label className="field-label"><span className="status">{a.provider}</span>
        <select className="sel" value={provider} disabled={running} onChange={e => chooseProvider(e.target.value as Provider)}>
          {PROVIDERS.map(p => <option key={p} value={p}>{a.providers[p]}</option>)}
        </select>
      </label>
      {provider === 'compatible' && (
        <label className="field-label"><span className="status">{a.baseUrl}</span>
          <input className="field quiz-input mono" value={baseUrl} placeholder={a.baseUrlPlaceholder} spellCheck={false}
            onChange={e => setBaseUrl(e.target.value)}
            onBlur={() => send({ type: 'aiChoose', provider, model: null, baseUrl })} />
          <span className="status">{a.baseUrlHelp}</span>
        </label>
      )}
      {ps?.hasKey ? (
        <div className="row">
          <span className="pill on">{a.keySaved}</span>
          <button className="btn" style={{ height: 32, fontSize: 13 }} disabled={running} onClick={deleteKey}>{a.deleteKey}</button>
        </div>
      ) : (
        <>
          <label className="field-label"><span className="status">{a.keyLabel}</span>
            <input className="field quiz-input mono" type="password" autoComplete="off" spellCheck={false}
              value={keyInput} placeholder={a.keyPlaceholder} onChange={e => setKeyInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && saveKey()} />
          </label>
          <div className="row">
            <button className="btn primary" disabled={!keyInput.trim() || (provider === 'compatible' && !baseUrl.trim())} onClick={saveKey}>{a.saveKey}</button>
          </div>
          <div className="status">{a.whereKey}：{a.keyPages[provider]}</div>
        </>
      )}
      {keyRef && !keyReply && <div className="status">{a.checking}</div>}
      {keyReply?.models && <div className="status">{fmt(a.checked, { n: keyReply.models.length })}</div>}
      {problemMsg(keyReply)}
      {ai?.protection === 'memory' && ps?.hasKey && <div className="msg err">{a.memoryOnly}</div>}

      <h3 className="quiz-step">{a.step2}</h3>
      {models?.length ? (
        <div className="row">
          <select className="sel" style={{ flex: 1 }} aria-label={a.model} value={model ?? ''} disabled={running}
            onChange={e => send({ type: 'aiChoose', provider, model: e.target.value })}>
            {models.map(m => <option key={m.id} value={m.id}>{m.label === m.id ? m.id : `${m.label} (${m.id})`}</option>)}
          </select>
          <button className="btn" style={{ height: 36, fontSize: 13 }} disabled={running} onClick={refresh}>{a.refresh}</button>
        </div>
      ) : <div className="status">{a.noModels}</div>}

      <h3 className="quiz-step">{a.step3}</h3>
      <PromptFields t={t} s={s} setS={setS} />

      <h3 className="quiz-step">{a.step4}</h3>
      <div className="seg" role="group">
        <button aria-pressed={mode === 'pdf'} onClick={() => setMode('pdf')}>{a.sourcePdf}</button>
        <button aria-pressed={mode === 'text'} onClick={() => setMode('text')}>{a.sourceText}</button>
      </div>
      {mode === 'pdf' ? (
        <div className="row">
          <label className="btn" style={{ height: 36, fontSize: 13 }}>
            {a.choosePdf}
            <input type="file" accept="application/pdf,.pdf" style={{ display: 'none' }} onChange={e => { pickPdf(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {pdf && <span className="status">{fmt(a.pdfChosen, { name: pdf.name, size: mb(pdf.size) })}</span>}
        </div>
      ) : (
        <>
          <textarea className="field quiz-area" rows={6} value={text} placeholder={a.textPlaceholder} maxLength={TEXT_MAX_CHARS}
            onChange={e => setText(e.target.value)} />
          <div className="status">{fmt(a.textCount, { n: text.length.toLocaleString() })}</div>
        </>
      )}
      {pdfBig && <div className="msg err">{fmt(a.pdfTooBig, { max: Math.round(PDF_MAX_BYTES / 1024 / 1024) })}</div>}
      <div className="status">{a.sourceHelp}</div>

      <div className="row">
        <button className="btn primary" disabled={!canRun} onClick={start}>{a.run}</button>
        {running && <button className="btn" onClick={() => runRef && send({ type: 'aiCancel', ref: runRef })}>{a.cancel}</button>}
      </div>
      {running && (
        <div className="status">
          {run?.progress?.chars
            ? fmt(a.running, { s: elapsed, n: run.progress.chars.toLocaleString() })
            : fmt(a.waiting, { s: elapsed })}
        </div>
      )}
      {problemMsg(run)}
      {run?.outcome && (
        <>
          <ImportResult t={t} r={run.outcome.result} truncated={run.outcome.truncated} onReview={onReview} />
          {run.outcome.usage && (
            <div className="status">{fmt(a.usage, { input: run.outcome.usage.input.toLocaleString(), output: run.outcome.usage.output.toLocaleString(), model: run.outcome.model })}</div>
          )}
        </>
      )}
    </div>
  );
}
