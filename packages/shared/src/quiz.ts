// The rules quiz: three-choice questions on the WT competition rules, kept in a question bank on the
// instructor's PC. Every question starts as a draft. Only a question the instructor has checked
// against the rules, by name, can be adopted, and only adopted questions are ever set.

export type Discipline = 'kyorugi' | 'poomsae';
export type Level = 'basic' | 'standard' | 'hard';
export type QuizStatus = 'draft' | 'adopted' | 'resting';
export type QuizSource = 'manual' | 'paste' | 'api' | 'import';
export type QuizLang = 'ja' | 'en';

export const DISCIPLINES: Discipline[] = ['kyorugi', 'poomsae'];
export const LEVELS: Level[] = ['basic', 'standard', 'hard'];
export const QUIZ_LANGS: QuizLang[] = ['ja', 'en'];

/** One language's wording of a question. The correct choice is the same index in every language. */
export interface QuizText {
  q: string;
  choices: [string, string, string];
  why: string;             // the explanation, may be empty
}

export interface QuizItem {
  id: string;
  discipline: Discipline;
  level: Level;
  ja: QuizText | null;
  en: QuizText | null;
  answer: 0 | 1 | 2;
  article: string;         // where in the rules, e.g. "Article 14.2"
  edition: string;         // which rules, e.g. "WT Competition Rules 2025"
  source: QuizSource;
  createdAt: string;       // ISO time
  updatedAt: string;
  status: QuizStatus;
  checkedBy: string | null;   // the instructor who checked it against the rules
  checkedAt: string | null;
}

/** What the instructor's page is told: the questions, and who checks them. */
export interface QuizBank {
  checker: string;         // the instructor's name, entered once and put on every check
  accepted: boolean;       // the instructor has read the notice that the questions are theirs to answer for
  items: QuizItem[];
}

/** What a page may send to make or change a question: everything the instructor writes. */
export type QuizDraft = Pick<QuizItem, 'discipline' | 'level' | 'ja' | 'en' | 'answer' | 'article' | 'edition'>;

/** Why a question cannot be kept. Pages turn the code into text in the viewer's language. */
export type QuizProblem =
  | 'notObject' | 'discipline' | 'level' | 'noLanguage' | 'question' | 'choices'
  | 'choicesSame' | 'answer' | 'article';

/** The file the bank is shared in. A bare array of questions is read too. */
export const QUIZ_FILE_FORMAT = 'scoring-test-quiz';
export interface QuizFile { format: typeof QUIZ_FILE_FORMAT; version: 1; exportedAt: string; items: QuizItem[] }

const MAX_TEXT = 2000;
const str = (v: unknown, max = MAX_TEXT) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isBlankText = (t: QuizText) => !t.q && t.choices.every(c => !c) && !t.why;

/**
 * The answer is "A", "B" or "C" (what the request to an AI asks for), or 0-2 (what our own file
 * holds). Other numbers are refused rather than guessed at: 1 could mean the first or the second.
 */
function cleanAnswer(v: unknown): 0 | 1 | 2 | null {
  if (typeof v === 'string') {
    const s = v.trim().toUpperCase();
    if (s === 'A' || s === 'B' || s === 'C') return (s.charCodeAt(0) - 65) as 0 | 1 | 2;
    return null;
  }
  if (v === 0 || v === 1 || v === 2) return v;
  return null;
}

function cleanText(raw: unknown): QuizText | null | 'bad' {
  if (raw == null) return null;
  if (typeof raw !== 'object') return 'bad';
  const r = raw as Record<string, unknown>;
  const list = Array.isArray(r.choices) ? r.choices : [];
  const choices = stripLetters([str(list[0]), str(list[1]), str(list[2])]);
  const text: QuizText = { q: str(r.q ?? r.question), choices, why: str(r.why ?? r.explanation) };
  if (isBlankText(text)) return null;
  // Three choices, no more and no less: a fourth would be quietly dropped otherwise.
  if (list.length > 3) return 'bad';
  return text;
}

/**
 * AI answers sometimes write the letters into the choices ("A. Chung", "(B) Hong"). Take them off,
 * but only when all three carry A, B and C in that order, so a choice that really starts with a
 * letter is left alone.
 */
function stripLetters(c: string[]): [string, string, string] {
  const re = (letter: string) => new RegExp(`^[(（]?${letter}[).．:：)）]\\s*`, 'i');
  const marked = c.every((s, i) => re('ABC'[i]).test(s));
  return (marked ? c.map((s, i) => s.replace(re('ABC'[i]), '').trim()) : c) as [string, string, string];
}

// The words an AI, or a person writing a file by hand, may use instead of ours.
const DISCIPLINE_WORDS: Record<string, Discipline> = {
  kyorugi: 'kyorugi', kyorugui: 'kyorugi', sparring: 'kyorugi', 'キョルギ': 'kyorugi', '組手': 'kyorugi',
  poomsae: 'poomsae', poomse: 'poomsae', forms: 'poomsae', 'プムセ': 'poomsae', '型': 'poomsae',
};
const LEVEL_WORDS: Record<string, Level> = {
  basic: 'basic', easy: 'basic', '基本': 'basic',
  standard: 'standard', medium: 'standard', normal: 'standard', intermediate: 'standard', '標準': 'standard',
  hard: 'hard', difficult: 'hard', advanced: 'hard', '難しい': 'hard',
};
const word = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

function textProblem(t: QuizText): QuizProblem | null {
  if (!t.q) return 'question';
  if (t.choices.some(c => !c)) return 'choices';
  if (new Set(t.choices.map(c => c.toLowerCase())).size < 3) return 'choicesSame';
  return null;
}

/**
 * Read what a page, a file or an AI sent as a question's content. Anything else it carries (status,
 * who checked it) is ignored: those are set only by the server, by the instructor's own presses.
 */
export function cleanDraft(raw: unknown): { draft: QuizDraft } | { problem: QuizProblem } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problem: 'notObject' };
  const r = raw as Record<string, unknown>;
  const discipline = DISCIPLINE_WORDS[word(r.discipline)];
  if (!discipline) return { problem: 'discipline' };
  const level = LEVEL_WORDS[word(r.level)];
  if (!level) return { problem: 'level' };
  const ja = cleanText(r.ja), en = cleanText(r.en);
  if (ja === 'bad' || en === 'bad') return { problem: 'choices' };
  if (!ja && !en) return { problem: 'noLanguage' };
  for (const t of [ja, en]) {
    const p = t && textProblem(t);
    if (p) return { problem: p };
  }
  const answer = cleanAnswer(r.answer);
  if (answer === null) return { problem: 'answer' };
  return { draft: { discipline, level, ja, en, answer, article: str(r.article, 200), edition: str(r.edition, 200) } };
}

/** True when the wording or the answer differs, which is what a check vouches for. */
export function contentChanged(a: QuizDraft, b: QuizDraft): boolean {
  const same = (x: QuizText | null, y: QuizText | null) =>
    x === y || (!!x && !!y && x.q === y.q && x.why === y.why && x.choices.every((c, i) => c === y.choices[i]));
  return a.answer !== b.answer || !same(a.ja, b.ja) || !same(a.en, b.en);
}

/** Make a new draft question. */
export function newItem(draft: QuizDraft, source: QuizSource, id: string, now: string): QuizItem {
  return { ...draft, id, source, createdAt: now, updatedAt: now, status: 'draft', checkedBy: null, checkedAt: null };
}

/**
 * Apply an edit. Changing the wording or the answer takes the check away and sends the question
 * back to draft: whoever checked it checked the old version. The labels (discipline, level, article,
 * edition) can change without that.
 */
export function editItem(item: QuizItem, draft: QuizDraft, now: string): QuizItem {
  const next: QuizItem = { ...item, ...draft, updatedAt: now };
  if (contentChanged(item, draft)) Object.assign(next, { status: 'draft', checkedBy: null, checkedAt: null });
  return next;
}

/** Record the instructor's check. Only a draft is checked; an adopted question already was. */
export function checkItem(item: QuizItem, by: string, now: string): QuizItem | null {
  const name = by.trim().slice(0, 80);
  if (!name || item.status !== 'draft') return null;
  return { ...item, checkedBy: name, checkedAt: now };
}

/**
 * Change a question's status. Adopting needs a check; anything may go back to draft, and a checked
 * draft "going back to draft" is how a check is taken back.
 */
export function setStatus(item: QuizItem, status: QuizStatus, now: string): QuizItem | null {
  if (item.status === status && !(status === 'draft' && item.checkedBy)) return null;
  if (status !== 'draft' && !item.checkedBy) return null;
  const next: QuizItem = { ...item, status, updatedAt: now };
  // Back to draft means "look at this again": the check goes too.
  if (status === 'draft') Object.assign(next, { checkedBy: null, checkedAt: null });
  return next;
}

/** True when two questions share their wording in some language. */
export function sameQuestion(a: QuizDraft, b: QuizDraft): boolean {
  if (a.discipline !== b.discipline) return false;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  return QUIZ_LANGS.some(l => {
    const x = a[l], y = b[l];
    return !!x && !!y && norm(x.q) === norm(y.q);
  });
}

/** The question in the viewer's language, or in the other one when it has only that. */
export function textFor(item: Pick<QuizItem, 'ja' | 'en'>, lang: string): QuizText {
  const want: QuizLang = lang === 'ja' ? 'ja' : 'en';
  return (item[want] ?? item[want === 'ja' ? 'en' : 'ja'])!;
}

export interface QuizImportResult {
  added: number;
  duplicates: number;
  invalid: { index: number; problem: QuizProblem }[];
}

/**
 * Read a shared file (or a bare list) into new drafts. Questions already in the bank, or twice in
 * the file, are counted and left out. Nobody's earlier check travels with a file: each instructor
 * checks for themselves.
 */
export function importItems(
  raw: unknown, bank: QuizItem[], makeId: () => string, now: string,
  opts: { source?: QuizSource; requireArticle?: boolean } = {},
): { items: QuizItem[]; result: QuizImportResult } {
  const source = opts.source ?? 'import';
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : raw && typeof raw === 'object' && Array.isArray((raw as { questions?: unknown }).questions)
        ? (raw as { questions: unknown[] }).questions
        : [];
  const items: QuizItem[] = [];
  const result: QuizImportResult = { added: 0, duplicates: 0, invalid: [] };
  list.forEach((entry, index) => {
    const c = cleanDraft(entry);
    if ('problem' in c) { result.invalid.push({ index, problem: c.problem }); return; }
    // An AI's question must say where in the rules it comes from, or it cannot be checked.
    if (opts.requireArticle && !c.draft.article) { result.invalid.push({ index, problem: 'article' }); return; }
    if ([...bank, ...items].some(b => sameQuestion(b, c.draft))) { result.duplicates++; return; }
    items.push(newItem(c.draft, source, makeId(), now));
    result.added++;
  });
  return { items, result };
}

export function exportFile(items: QuizItem[], now: string): QuizFile {
  return { format: QUIZ_FILE_FORMAT, version: 1, exportedAt: now, items };
}
