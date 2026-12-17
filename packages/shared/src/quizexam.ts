// Setting the rules quiz: exams the instructor runs for everyone at once, and practice trainees run
// for themselves. Only adopted questions are ever set. In an exam the phones are never told which
// choice is right until the instructor's settings allow it.
import { DISCIPLINES, LEVELS, type Discipline, type Level, type QuizItem, type QuizText } from './quiz.ts';

/** When trainees see the answers of an exam: as soon as they submit, when the instructor publishes, or never. */
export type Reveal = 'submit' | 'publish' | 'never';
export const REVEALS: Reveal[] = ['submit', 'publish', 'never'];

export interface ExamSettings {
  disciplines: Discipline[];   // one or both
  levels: Level[];             // one or more
  count: number;               // 10-50
  shuffle: boolean;            // a different question order for each trainee
  minutes: number | null;      // a time limit for the whole exam, or none
  passPct: number | null;      // the pass line in percent, or none
  reveal: Reveal;
}
export const DEFAULT_EXAM: ExamSettings = {
  disciplines: ['kyorugi'], levels: ['basic'], count: 20, shuffle: true, minutes: null, passPct: null, reveal: 'publish',
};
export const COUNT_MIN = 10;
export const COUNT_MAX = 50;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function cleanExamSettings(raw: unknown): ExamSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = <T extends string>(list: T[], v: unknown, fallback: T[]) => {
    const got = Array.isArray(v) ? list.filter(x => v.includes(x)) : [];
    return got.length ? got : fallback;
  };
  const minutes = num(r.minutes), pass = num(r.passPct);
  return {
    disciplines: pick(DISCIPLINES, r.disciplines, DEFAULT_EXAM.disciplines),
    levels: pick(LEVELS, r.levels, DEFAULT_EXAM.levels),
    count: Math.round(clamp(num(r.count) ?? DEFAULT_EXAM.count, COUNT_MIN, COUNT_MAX)),
    shuffle: r.shuffle !== false,
    minutes: minutes && minutes > 0 ? Math.round(clamp(minutes, 1, 180)) : null,
    passPct: pass && pass > 0 ? Math.round(clamp(pass, 1, 100)) : null,
    reveal: REVEALS.includes(r.reveal as Reveal) ? r.reveal as Reveal : DEFAULT_EXAM.reveal,
  };
}

/** The adopted questions an exam or a practice run may draw from. */
export function eligible(bank: QuizItem[], disciplines: Discipline[], levels: Level[]): QuizItem[] {
  return bank.filter(x => x.status === 'adopted' && disciplines.includes(x.discipline) && levels.includes(x.level));
}

export type Rand = () => number;
export function shuffled<T>(xs: readonly T[], rand: Rand = Math.random): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** A question as a phone shows it: the choices in that phone's own order, and nothing else. */
export interface PhoneText { q: string; choices: [string, string, string] }
export interface PhoneQuestion { id: string; ja: PhoneText | null; en: PhoneText | null }

/** `perm[shown] = original`: which of the question's own choices sits at each place on the phone. */
export type Perm = [number, number, number];
export const newPerm = (rand: Rand = Math.random) => shuffled([0, 1, 2], rand) as Perm;

export function phoneQuestion(item: QuizItem, perm: Perm): PhoneQuestion {
  const side = (t: QuizText | null): PhoneText | null =>
    t && { q: t.q, choices: perm.map(i => t.choices[i]) as PhoneText['choices'] };
  return { id: item.id, ja: side(item.ja), en: side(item.en) };
}

/** One question looked back at, in the phone's own order of choices. */
export interface ReviewItem {
  id: string;
  chosen: number | null;     // the place on the phone the trainee chose
  correct: number;           // the place of the right answer
  ja: { why: string } | null;
  en: { why: string } | null;
  article: string;
}
export function reviewItem(item: QuizItem, perm: Perm, chosenOriginal: number | undefined): ReviewItem {
  return {
    id: item.id,
    chosen: chosenOriginal === undefined ? null : perm.indexOf(chosenOriginal),
    correct: perm.indexOf(item.answer),
    ja: item.ja && { why: item.ja.why },
    en: item.en && { why: item.en.why },
    article: item.article,
  };
}

/** How one trainee did. `answers` hold the question's own choice numbers, not the phone's places. */
export interface Score { correct: number; total: number; pct: number; passed: boolean | null }
export function scoreOf(questions: QuizItem[], answers: Record<string, number>, passPct: number | null): Score {
  const correct = questions.filter(q => answers[q.id] === q.answer).length;
  const total = questions.length;
  const pct = total ? Math.round((correct / total) * 1000) / 10 : 0;
  return { correct, total, pct, passed: passPct == null ? null : pct >= passPct };
}

// ---- what travels between the server and the pages ----

/** An exam as a phone sees it. */
export interface PhoneExam {
  id: string;
  state: 'open' | 'closed';
  questions: PhoneQuestion[];            // in this phone's order
  answers: Record<string, number>;       // the places this phone has chosen, as the server holds them
  submitted: boolean;
  remainingMs: number | null;            // time left when this was sent
  reveal: Reveal;
  published: boolean;
  result: { score: Score; review: ReviewItem[] } | null;   // only once the settings allow it
}

/** One trainee in an exam, as the instructor sees it. */
export interface ExamTakerInfo {
  traineeId: string;
  name: string;
  connected: boolean;
  answered: number;
  submitted: boolean;
  submittedAt: number | null;
  answers: Record<string, number>;       // the question's own choice numbers
  score: Score;
}
export interface ExamInfo {
  id: string;
  startedAt: number;
  closedAt: number | null;
  settings: ExamSettings;
  state: 'open' | 'closed';
  published: boolean;
  remainingMs: number | null;
  questions: QuizItem[];                 // as they were when the exam started
  takers: ExamTakerInfo[];
}

/** For each question, how many got it right, hardest first. */
export function questionStats(exam: Pick<ExamInfo, 'questions' | 'takers'>) {
  const counted = exam.takers.filter(t => t.answered > 0 || t.submitted);
  return exam.questions
    .map((q, index) => ({
      q, index,
      right: counted.filter(t => t.answers[q.id] === q.answer).length,
      answered: counted.filter(t => t.answers[q.id] !== undefined).length,
      total: counted.length,
    }))
    .sort((a, b) => a.right / (a.total || 1) - b.right / (b.total || 1) || a.index - b.index);
}

/** What the instructor has opened for practice. */
export interface PracticeOpen { disciplines: Discipline[]; levels: Level[] }

/** What a phone needs to offer practice: the ranges, and how many questions each holds. */
export interface PhonePractice extends PracticeOpen { available: Record<string, number> }
export const availKey = (d: Discipline, l: Level) => `${d}:${l}`;
export function practiceAvailable(bank: QuizItem[], open: PracticeOpen): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of open.disciplines) for (const l of open.levels) out[availKey(d, l)] = eligible(bank, [d], [l]).length;
  return out;
}

/** A practice question: the whole of it, since the phone marks its own answers. */
export type PracticeQuestion = Pick<QuizItem, 'id' | 'discipline' | 'level' | 'ja' | 'en' | 'answer' | 'article'>;
export const practiceQuestion = (x: QuizItem): PracticeQuestion =>
  ({ id: x.id, discipline: x.discipline, level: x.level, ja: x.ja, en: x.en, answer: x.answer, article: x.article });

/** One practice run, kept on the instructor's PC. */
export interface PracticeRecord {
  id: string;
  at: number;
  traineeId: string;
  name: string;
  discipline: Discipline;
  level: Level | 'mixed';
  retry: boolean;            // "only the ones I got wrong" again
  total: number;
  correct: number;
  missed: { id: string; article: string; ja: string | null; en: string | null }[];
}
