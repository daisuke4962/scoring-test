// Making questions through an AI company's API, with the instructor's own key. The calls are made
// by the server on the instructor's PC; the key never reaches a page or a phone.
import type { Discipline, QuizImportResult } from './quiz.ts';

export type Provider = 'anthropic' | 'openai' | 'google' | 'compatible';
export const PROVIDERS: Provider[] = ['anthropic', 'openai', 'google', 'compatible'];

/** What went wrong, so the page can say what to do about it. */
export type AiProblem =
  | 'noKey'         // no key saved for this company
  | 'badKey'        // the company does not accept the key
  | 'noCredit'      // the account has no credit, or a spending limit was reached
  | 'rateLimit'     // too many requests for now
  | 'busy'          // the company's service is overloaded or failing
  | 'timeout'       // no answer in time
  | 'network'       // the company could not be reached
  | 'refused'       // the AI declined
  | 'noPdf'         // this model cannot read a PDF
  | 'tooLarge'      // the PDF or text is too big for the request
  | 'badModel'      // the model is not available to this key
  | 'badUrl'        // the address of an OpenAI-compatible service is not usable
  | 'nothing'       // the answer held no questions
  | 'cancelled'
  | 'cannotSave'    // the key could not be kept safely on this PC
  | 'other';

export interface AiModel { id: string; label: string }

/** Per company, what the instructor page may know: never the key itself. */
export interface AiProviderState {
  hasKey: boolean;
  model: string | null;
  models: AiModel[] | null;     // as last fetched from the company
  baseUrl?: string;             // OpenAI-compatible only
}
export interface AiState {
  provider: Provider;
  providers: Record<Provider, AiProviderState>;
  /** How keys are kept: Windows' protection for this user, or only until the app is closed. */
  protection: 'windows' | 'memory';
}

export interface AiUsage { input: number; output: number }
export interface AiOutcome {
  result: QuizImportResult;
  usage: AiUsage | null;
  truncated: boolean;      // the answer stopped at the length limit; whole questions before it are kept
  model: string;
}

/** A PDF larger than this is refused before sending: every company has a request size limit. */
export const PDF_MAX_BYTES = 30 * 1024 * 1024;
/** Rules text pasted in place of a PDF. */
export const TEXT_MAX_CHARS = 400_000;

/** The JSON the APIs are told to answer with. The same shape the copy-paste request shows. */
export function answerSchema(discipline: Discipline) {
  const side = {
    type: 'object',
    properties: {
      q: { type: 'string' },
      choices: { type: 'array', items: { type: 'string' } },
      why: { type: 'string' },
    },
    required: ['q', 'choices', 'why'],
    additionalProperties: false,
  };
  return {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            discipline: { type: 'string', enum: [discipline] },
            level: { type: 'string', enum: ['basic', 'standard', 'hard'] },
            article: { type: 'string' },
            answer: { type: 'string', enum: ['A', 'B', 'C'] },
            ja: side,
            en: side,
          },
          required: ['discipline', 'level', 'article', 'answer', 'ja', 'en'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  };
}

/** What a request fixed need not be repeated by the AI: fill it in where the AI left it out. */
export function fillDefaults(questions: unknown[], discipline: Discipline, edition: string): unknown[] {
  return questions.map(x => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
    const o = { ...(x as Record<string, unknown>) };
    if (!o.discipline) o.discipline = discipline;
    if (!o.edition && edition.trim()) o.edition = edition.trim();
    return o;
  });
}

/** Never let a key, or anything shaped like one, into a message shown or logged. */
export function scrubSecrets(text: string, key?: string): string {
  let s = text;
  if (key && key.length >= 6) s = s.split(key).join('[key]');
  return s.replace(/\b(sk-[A-Za-z0-9_-]{6,}|sk-ant-[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,})/g, '[key]');
}
