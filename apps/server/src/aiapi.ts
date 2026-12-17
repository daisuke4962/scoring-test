// Making questions through an AI company's API with the instructor's own key.
//
// - The key is kept on this PC, encrypted for this Windows user (Electron's safeStorage in the
//   desktop app, Windows DPAPI through PowerShell otherwise). It is never sent to a page, never
//   logged, and never written to the question bank or its exported files.
// - Calls are plain HTTPS from this server, streamed so a long answer does not hit a timeout.
// - What the company answers is read with the same reader as a copy-and-paste answer.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  PROVIDERS, answerSchema, scrubSecrets,
  type AiModel, type AiProblem, type AiProviderState, type AiState, type AiUsage, type Provider,
} from '@scoring-test/shared';

export class AiError extends Error {
  constructor(public problem: AiProblem, public detail = '') { super(problem); }
}

// ---------------- keeping the key ----------------

type Method = 'electron' | 'dpapi';
interface SavedKey { method: Method; data: string }
interface SavedProvider { model?: string; baseUrl?: string; key?: SavedKey }
interface Saved { provider: Provider; providers: Partial<Record<Provider, SavedProvider>> }

interface Protector { encrypt(text: string): string; decrypt(data: string): string }
/** Set by the desktop shell when Electron's safeStorage can be used. */
const electronProtector = () => (globalThis as { __stProtect?: Protector }).__stProtect;

const PS_PROTECT = `Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))`;
const PS_UNPROTECT = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')))`;
function powershell(script: string, input: string): string | null {
  if (process.platform !== 'win32') return null;
  // The key goes in on stdin, never on a command line another program could read.
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { input, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  return r.status === 0 && r.stdout ? r.stdout.trim() : null;
}

function protect(key: string): SavedKey | null {
  const e = electronProtector();
  if (e) { try { return { method: 'electron', data: e.encrypt(key) }; } catch { /* fall through */ } }
  const data = powershell(PS_PROTECT, key);
  if (data) {
    // Only keep it if it can be read back: a half-working setup must not leave a dead key behind.
    if (powershell(PS_UNPROTECT, data) === key) return { method: 'dpapi', data };
  }
  return null;
}
function unprotect(k: SavedKey): string | null {
  if (k.method === 'electron') {
    const e = electronProtector();
    try { return e ? e.decrypt(k.data) : null; } catch { return null; }
  }
  return powershell(PS_UNPROTECT, k.data);
}

const ANTHROPIC_FALLBACK_MODELS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'];

interface ModelInfo { maxOutput?: number; structured?: boolean }

export class AiKeys {
  private saved: Saved;
  private plain = new Map<Provider, string>();       // decrypted for this run only
  private models = new Map<Provider, AiModel[]>();
  private info = new Map<string, ModelInfo>();       // `${provider}:${model}`
  private memoryOnly = false;

  constructor(private file: string) {
    this.saved = this.read();
  }

  private read(): Saved {
    const empty: Saved = { provider: 'anthropic', providers: {} };
    if (!existsSync(this.file)) return empty;
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as Saved;
      return { provider: PROVIDERS.includes(v.provider) ? v.provider : 'anthropic', providers: v.providers ?? {} };
    } catch { return empty; }
  }
  private write() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.saved, null, 2));
    renameSync(tmp, this.file);
  }

  state(): AiState {
    const providers = Object.fromEntries(PROVIDERS.map(p => {
      const s = this.saved.providers[p] ?? {};
      const st: AiProviderState = {
        hasKey: !!s.key || this.plain.has(p),
        model: s.model ?? null,
        models: this.models.get(p) ?? null,
      };
      if (p === 'compatible') st.baseUrl = s.baseUrl ?? '';
      return [p, st];
    })) as Record<Provider, AiProviderState>;
    return { provider: this.saved.provider, providers, protection: this.memoryOnly ? 'memory' : 'windows' };
  }

  /** Remember the company and model in use. Not secret. */
  choose(provider: Provider, model: string | null, baseUrl?: string) {
    this.saved.provider = provider;
    const s = (this.saved.providers[provider] ??= {});
    if (model !== null) s.model = model;
    if (provider === 'compatible' && baseUrl !== undefined) {
      const clean = cleanBaseUrl(baseUrl);
      if (clean !== s.baseUrl) this.models.delete(provider);
      s.baseUrl = clean;
    }
    this.write();
  }

  /** Keep a key. If it cannot be protected, it is used for this run only and not written down. */
  setKey(provider: Provider, key: string) {
    const k = key.trim();
    this.plain.set(provider, k);
    this.models.delete(provider);
    const s = (this.saved.providers[provider] ??= {});
    const protectedKey = protect(k);
    if (protectedKey) { s.key = protectedKey; this.memoryOnly = false; }
    else { delete s.key; this.memoryOnly = true; }
    this.write();
  }
  deleteKey(provider: Provider) {
    this.plain.delete(provider);
    this.models.delete(provider);
    const s = this.saved.providers[provider];
    if (s) delete s.key;
    this.write();
  }

  key(provider: Provider): string {
    const cached = this.plain.get(provider);
    if (cached) return cached;
    const k = this.saved.providers[provider]?.key;
    if (!k) throw new AiError('noKey');
    const plain = unprotect(k);
    // Saved by another Windows user, or by the desktop app while this runs from source.
    if (!plain) throw new AiError('noKey', 'unreadable');
    this.plain.set(provider, plain);
    return plain;
  }
  baseUrl(provider: Provider): string {
    return this.saved.providers[provider]?.baseUrl ?? '';
  }
  setModels(provider: Provider, list: (AiModel & ModelInfo)[]) {
    this.models.set(provider, list.map(({ id, label }) => ({ id, label })));
    for (const m of list) this.info.set(`${provider}:${m.id}`, { maxOutput: m.maxOutput, structured: m.structured });
  }
  modelInfo(provider: Provider, model: string): ModelInfo { return this.info.get(`${provider}:${model}`) ?? {}; }
}

function cleanBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}

// ---------------- the companies ----------------

const URLS = {
  anthropic: process.env.ST_AI_ANTHROPIC_URL || 'https://api.anthropic.com',
  openai: process.env.ST_AI_OPENAI_URL || 'https://api.openai.com/v1',
  google: process.env.ST_AI_GOOGLE_URL || 'https://generativelanguage.googleapis.com/v1beta',
};
const ANTHROPIC_VERSION = '2026-10-21';

function baseFor(keys: AiKeys, p: Provider): string {
  if (p === 'anthropic') return URLS.anthropic;
  if (p === 'openai') return URLS.openai;
  if (p === 'google') return URLS.google;
  const b = keys.baseUrl('compatible');
  if (!/^https?:\/\/[^\s/]+/i.test(b)) throw new AiError('badUrl');
  return b;
}

function headersFor(p: Provider, key: string, extra: Record<string, string> = {}): Record<string, string> {
  if (p === 'anthropic') return { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, ...extra };
  if (p === 'google') return { 'x-goog-api-key': key, ...extra };
  return { authorization: `Bearer ${key}`, ...extra };
}

const isTimeout = (reason: unknown) => reason === 'timeout' || (reason as { name?: string } | undefined)?.name === 'TimeoutError';

async function call(url: string, init: RequestInit, key: string, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    if (signal.aborted) throw new AiError(isTimeout(signal.reason) ? 'timeout' : 'cancelled');
    throw new AiError('network', scrubSecrets(String((err as Error).cause ?? (err as Error).message), key));
  }
  if (!res.ok) throw await httpError(res, key);
  return res;
}

/** Turn a company's error answer into something the instructor can act on. */
async function httpError(res: Response, key: string): Promise<AiError> {
  let text = '';
  try { text = await res.text(); } catch { /* nothing to read */ }
  let message = text;
  let code = '';
  try {
    const j = JSON.parse(text);
    const e = Array.isArray(j) ? j[0]?.error : j.error ?? j;
    message = String(e?.message ?? text);
    code = String(e?.code ?? e?.type ?? e?.status ?? '');
    const reason = e?.details?.find?.((d: { reason?: string }) => d.reason)?.reason;
    if (reason) code += ' ' + reason;
  } catch { /* not JSON */ }
  const detail = scrubSecrets(`${res.status} ${message}`.slice(0, 300), key);
  const all = `${code} ${message}`.toLowerCase();
  const s = res.status;
  if (s === 401 || /api_key_invalid|invalid.api.key|incorrect api key|authentication/.test(all)) return new AiError('badKey', detail);
  if (s === 402 || /credit balance|insufficient_quota|billing|exceeded your current quota|spend/.test(all)) return new AiError('noCredit', detail);
  if (s === 403) return new AiError('badKey', detail);
  if (s === 413 || /too large|request_too_large|exceeds the maximum|too many pages|maximum.*pages/.test(all)) return new AiError('tooLarge', detail);
  if (s === 429 || /resource_exhausted|rate.?limit/.test(all)) return new AiError('rateLimit', detail);
  if (s === 404 || /model_not_found|does not exist|not found for api version|no such model/.test(all)) return new AiError('badModel', detail);
  if (s === 400 && /pdf|document|file|inline_data|mime|media type|unsupported content/.test(all)) return new AiError('noPdf', detail);
  if (s === 408 || s === 504) return new AiError('timeout', detail);
  if (s >= 500) return new AiError('busy', detail);
  return new AiError('other', detail);
}

/** Which models this key may use. Also how the key is checked when it is saved. */
export async function listModels(keys: AiKeys, p: Provider): Promise<AiModel[]> {
  const key = keys.key(p);
  const base = baseFor(keys, p);
  const signal = AbortSignal.timeout(30_000);
  if (p === 'anthropic') {
    const out: (AiModel & ModelInfo)[] = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const res = await call(`${base}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        { headers: headersFor(p, key) }, key, signal);
      const j = await res.json() as { data?: { id: string; display_name?: string; max_tokens?: number; capabilities?: { structured_outputs?: { supported?: boolean } } }[]; has_more?: boolean; last_id?: string };
      for (const m of j.data ?? []) {
        out.push({ id: m.id, label: m.display_name || m.id, maxOutput: m.max_tokens, structured: m.capabilities?.structured_outputs?.supported });
      }
      if (!j.has_more || !j.last_id) break;
      after = j.last_id;
    }
    keys.setModels(p, out);
    return out;
  }
  if (p === 'google') {
    const res = await call(`${base}/models?pageSize=1000`, { headers: headersFor(p, key) }, key, signal);
    const j = await res.json() as { models?: { name: string; displayName?: string; supportedGenerationMethods?: string[]; outputTokenLimit?: number }[] };
    const out = (j.models ?? [])
      .filter(m => m.supportedGenerationMethods?.includes('generateContent') && /gemini/i.test(m.name)
        && !/embedding|aqa|image|tts|live|audio|vision-|learnlm/i.test(m.name))
      .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name, maxOutput: m.outputTokenLimit }));
    keys.setModels(p, out);
    return out;
  }
  const res = await call(`${base}/models`, { headers: headersFor(p, key) }, key, signal);
  const j = await res.json() as { data?: { id: string; created?: number }[] };
  let list = (j.data ?? []).slice().sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  if (p === 'openai') {
    list = list.filter(m => /^(gpt-|o\d|chatgpt)/.test(m.id)
      && !/audio|realtime|transcribe|tts|image|search|embedding|moderation|instruct|codex|computer/.test(m.id));
  }
  const out = list.map(m => ({ id: m.id, label: m.id }));
  keys.setModels(p, out);
  return out;
}

// ---------------- making the questions ----------------

export interface Source { pdf?: { name: string; data: string }; text?: string }
export interface Generated { text: string; usage: AiUsage | null; truncated: boolean }

/** Server-sent events, as a series of parsed `data:` payloads. */
async function* events(res: Response, idleMs: number, abort: (why: string) => void): AsyncGenerator<{ event: string; data: string }> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let idle: NodeJS.Timeout | null = null;
  const arm = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => abort('timeout'), idleMs); };
  try {
    arm();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      arm();
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let cut: number;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        let event = 'message';
        const data: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length) yield { event, data: data.join('\n') };
      }
    }
  } finally {
    if (idle) clearTimeout(idle);
  }
}

export async function generate(
  keys: AiKeys, p: Provider, model: string, prompt: string, source: Source, discipline: 'kyorugi' | 'poomsae',
  signal: AbortSignal, onText: (chars: number) => void,
): Promise<Generated> {
  const key = keys.key(p);
  const base = baseFor(keys, p);
  // One controller for cancel, the overall limit, and a stream that goes quiet.
  const ctl = new AbortController();
  const stop = (why: string) => { if (!ctl.signal.aborted) ctl.abort(why); };
  if (signal.aborted) stop('cancel'); else signal.addEventListener('abort', () => stop('cancel'));
  const overall = setTimeout(() => stop('timeout'), 20 * 60_000);
  const IDLE = 5 * 60_000;   // a model that thinks over a long PDF can be quiet for minutes
  let text = '';
  let usage: AiUsage | null = null;
  let truncated = false;
  const add = (s: string) => { if (s) { text += s; onText(text.length); } };
  const promptWithText = source.text ? `${prompt}\n\n----- 規則の文章 / Rules text -----\n${source.text}` : prompt;
  const info = keys.modelInfo(p, model);

  try {
    if (p === 'anthropic') {
      const content: unknown[] = [];
      if (source.pdf) content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: source.pdf.data } });
      content.push({ type: 'text', text: promptWithText });
      const body: Record<string, unknown> = {
        model, stream: true, max_tokens: Math.min(info.maxOutput ?? 32000, 64000),
        messages: [{ role: 'user', content }],
      };
      // Holds the answer to the JSON shape, on models that can.
      if (info.structured !== false) body.output_config = { format: { type: 'json_schema', schema: answerSchema(discipline) } };
      const extra: Record<string, string> = { 'content-type': 'application/json' };
      // On the newest models a declined request is retried on another model inside the same call.
      if (ANTHROPIC_FALLBACK_MODELS.includes(model)) { body.fallbacks = 'default'; extra['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
      let res: Response;
      try {
        res = await call(`${base}/v1/messages`, { method: 'POST', headers: headersFor(p, key, extra), body: JSON.stringify(body) }, key, ctl.signal);
      } catch (err) {
        // An older model without structured outputs: ask again without them.
        if (err instanceof AiError && err.problem === 'other' && body.output_config && /output_config|json_schema|structured/i.test(err.detail)) {
          delete body.output_config;
          res = await call(`${base}/v1/messages`, { method: 'POST', headers: headersFor(p, key, extra), body: JSON.stringify(body) }, key, ctl.signal);
        } else throw err;
      }
      let input = 0, output = 0, stopReason = '';
      for await (const ev of events(res, IDLE, stop)) {
        const j = JSON.parse(ev.data);
        if (j.type === 'message_start') {
          const u = j.message?.usage ?? {};
          input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          output = u.output_tokens ?? 0;
        } else if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') add(j.delta.text);
        else if (j.type === 'message_delta') {
          if (j.delta?.stop_reason) stopReason = j.delta.stop_reason;
          if (j.usage?.output_tokens != null) output = j.usage.output_tokens;
          if (j.usage?.input_tokens) input = j.usage.input_tokens + (j.usage.cache_read_input_tokens ?? 0) + (j.usage.cache_creation_input_tokens ?? 0);
        } else if (j.type === 'error') {
          const t = String(j.error?.type ?? '');
          throw new AiError(t === 'overloaded_error' ? 'busy' : 'other', scrubSecrets(String(j.error?.message ?? ''), key));
        }
      }
      usage = { input, output };
      if (stopReason === 'refusal') throw new AiError('refused');
      truncated = stopReason === 'max_tokens';
    } else if (p === 'google') {
      const parts: unknown[] = [];
      if (source.pdf) parts.push({ inline_data: { mime_type: 'application/pdf', data: source.pdf.data } });
      parts.push({ text: promptWithText });
      const generationConfig: Record<string, unknown> = { responseMimeType: 'application/json' };
      if (info.maxOutput) generationConfig.maxOutputTokens = info.maxOutput;
      const res = await call(`${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST', headers: headersFor(p, key, { 'content-type': 'application/json' }),
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
      }, key, ctl.signal);
      let finish = '';
      for await (const ev of events(res, IDLE, stop)) {
        const j = JSON.parse(ev.data);
        if (j.error) throw new AiError('other', scrubSecrets(String(j.error.message ?? ''), key));
        if (j.promptFeedback?.blockReason) throw new AiError('refused', String(j.promptFeedback.blockReason));
        const c = j.candidates?.[0];
        for (const part of c?.content?.parts ?? []) if (!part.thought && typeof part.text === 'string') add(part.text);
        if (c?.finishReason) finish = c.finishReason;
        const u = j.usageMetadata;
        if (u) usage = { input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
      }
      if (/SAFETY|RECITATION|PROHIBITED|BLOCKLIST|SPII/.test(finish) && !text.trim()) throw new AiError('refused', finish);
      truncated = finish === 'MAX_TOKENS';
    } else {
      // OpenAI, and services that answer the same way.
      const content: unknown[] = [];
      if (source.pdf) content.push({ type: 'file', file: { filename: source.pdf.name || 'rules.pdf', file_data: `data:application/pdf;base64,${source.pdf.data}` } });
      content.push({ type: 'text', text: promptWithText });
      const body: Record<string, unknown> = { model, stream: true, messages: [{ role: 'user', content }] };
      if (p === 'openai') {
        body.stream_options = { include_usage: true };
        body.max_completion_tokens = 32000;
        body.response_format = { type: 'json_schema', json_schema: { name: 'questions', strict: true, schema: answerSchema(discipline) } };
      }
      const res = await call(`${base}/chat/completions`, {
        method: 'POST', headers: headersFor(p, key, { 'content-type': 'application/json' }), body: JSON.stringify(body),
      }, key, ctl.signal);
      let finish = '', refusal = '';
      for await (const ev of events(res, IDLE, stop)) {
        if (ev.data.trim() === '[DONE]') break;
        const j = JSON.parse(ev.data);
        if (j.error) throw new AiError('other', scrubSecrets(String(j.error.message ?? ''), key));
        const c = j.choices?.[0];
        if (c?.delta?.content) add(c.delta.content);
        if (c?.delta?.refusal) refusal += c.delta.refusal;
        if (c?.finish_reason) finish = c.finish_reason;
        if (j.usage) usage = { input: j.usage.prompt_tokens ?? 0, output: j.usage.completion_tokens ?? 0 };
      }
      if (refusal || (finish === 'content_filter' && !text.trim())) throw new AiError('refused', scrubSecrets(refusal.slice(0, 200), key));
      truncated = finish === 'length';
    }
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (ctl.signal.aborted) throw new AiError(isTimeout(ctl.signal.reason) ? 'timeout' : 'cancelled');
    throw new AiError('other', scrubSecrets(String((err as Error).message ?? err), key));
  } finally {
    clearTimeout(overall);
  }
  return { text, usage, truncated };
}
