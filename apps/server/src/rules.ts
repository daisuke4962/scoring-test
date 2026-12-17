// The rules test on the server: one exam at a time, practice, and their records. The phones are
// never told which choice is right during an exam: each phone gets the choices in an order of its
// own, answers by place, and the server turns the place back into the choice.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  cleanExamSettings, eligible, newPerm, phoneQuestion, practiceAvailable, practiceQuestion,
  reviewItem, scoreOf, shuffled,
  type Discipline, type ExamInfo, type ExamSettings, type Level, type Perm, type PhoneExam, type PracticeOpen,
  type PracticeRecord, type QuizItem, type RulesMode, type ServerMessage,
} from '@scoring-test/shared';

export interface Phone { id: string; name: string; connected: boolean; send: (m: ServerMessage) => void }
export interface RulesHooks {
  phones(): Phone[];
  phone(id: string): Phone | undefined;
  toInstructors(m: ServerMessage): void;
  bank(): QuizItem[];
}

interface Taker {
  traineeId: string;
  name: string;
  order: string[];                   // question ids, in this phone's order
  perms: Record<string, Perm>;
  answers: Record<string, number>;   // the question's own choice numbers
  submittedAt: number | null;
}
interface Exam {
  id: string;
  startedAt: number;
  closedAt: number | null;
  settings: ExamSettings;
  questions: QuizItem[];
  takers: Map<string, Taker>;
  published: boolean;
  deadline: number | null;
  timer: NodeJS.Timeout | null;
}

const MAX_RECORDS_SHOWN = 2000;
const rid = (p: string) => p + Date.now().toString(36) + randomBytes(3).toString('hex');

export class Rules {
  private exam: Exam | null = null;
  private practice: PracticeOpen | null = null;
  private runs = new Map<string, { traineeId: string; discipline: Discipline; level: Level | 'mixed'; retry: boolean; items: QuizItem[] }>();
  private records: PracticeRecord[];
  private saveTimer: NodeJS.Timeout | null = null;
  private examCount = 0;

  constructor(private hooks: RulesHooks, private sessionDir: string, private stamp: string, private practiceFile: string) {
    this.records = this.readRecords();
  }

  get mode(): RulesMode { return this.exam ? 'exam' : this.practice ? 'practice' : 'none'; }

  // ---------- what pages are told ----------

  /** Everything a phone needs on joining or coming back. */
  greet(p: Phone) {
    p.send({ type: 'rulesMode', mode: this.mode });
    if (this.exam) { this.enrol(p); p.send({ type: 'examPhone', exam: this.phoneExam(p.id) }); }
    else if (this.practice) p.send({ type: 'practicePhone', practice: { ...this.practice, available: practiceAvailable(this.hooks.bank(), this.practice) } });
  }
  greetInstructor(send: (m: ServerMessage) => void) {
    send({ type: 'examInfo', exam: this.examInfo() });
    send({ type: 'practiceInfo', open: this.practice });
    send({ type: 'practiceRecords', list: this.records.slice(-MAX_RECORDS_SHOWN) });
  }
  private toAllPhones() { for (const p of this.hooks.phones()) if (p.connected) this.greet(p); }
  // The whole exam goes to the instructor's page after a change. Thirty phones answering at once
  // would mean thirty copies in a breath, so changes within a quarter second share one.
  private pushTimer: NodeJS.Timeout | null = null;
  private pushExam(now = false) {
    if (now) {
      if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = null; }
      this.hooks.toInstructors({ type: 'examInfo', exam: this.examInfo() });
      return;
    }
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => { this.pushTimer = null; this.hooks.toInstructors({ type: 'examInfo', exam: this.examInfo() }); }, 250);
  }
  /** The bank changed: practice counts may have too. */
  bankChanged() { if (this.practice && !this.exam) this.toAllPhones(); }
  /** A phone came, went or changed its name: the instructor's list follows. */
  phonesChanged() { if (this.exam) this.pushExam(); }

  // ---------- exam ----------

  start(raw: unknown): 'ok' | 'notEnough' {
    const settings = cleanExamSettings(raw);
    const pool = eligible(this.hooks.bank(), settings.disciplines, settings.levels);
    if (pool.length < settings.count) return 'notEnough';
    this.clearExam();
    this.practice = null;     // never both at once
    const questions = shuffled(pool).slice(0, settings.count);
    const deadline = settings.minutes ? Date.now() + settings.minutes * 60_000 : null;
    this.exam = {
      id: rid('e'), startedAt: Date.now(), closedAt: null, settings, questions, takers: new Map(),
      published: false, deadline, timer: deadline ? setTimeout(() => this.close(), deadline - Date.now()) : null,
    };
    this.examCount++;
    console.log(`rules exam started: ${questions.length} questions${settings.minutes ? `, ${settings.minutes} min` : ''}`);
    this.toAllPhones();
    this.pushExam(true);
    this.hooks.toInstructors({ type: 'practiceInfo', open: null });
    this.save();
    return 'ok';
  }

  /** Give a phone its own order of questions and choices, the first time it is seen in this exam. */
  private enrol(p: Phone) {
    const ex = this.exam;
    if (!ex) return;
    const known = ex.takers.get(p.id);
    if (known) { known.name = p.name; return; }
    // Late arrivals may still take part while the exam is open; after closing nobody new joins.
    if (ex.closedAt) return;
    const ids = ex.questions.map(q => q.id);
    ex.takers.set(p.id, {
      traineeId: p.id, name: p.name,
      order: ex.settings.shuffle ? shuffled(ids) : ids,
      perms: Object.fromEntries(ids.map(id => [id, newPerm()])),
      answers: {}, submittedAt: null,
    });
    this.pushExam();
  }

  answer(traineeId: string, examId: string, qid: string, place: number) {
    const ex = this.exam, t = ex?.takers.get(traineeId);
    if (!ex || !t || ex.id !== examId || ex.closedAt || t.submittedAt) return;
    const perm = t.perms[qid];
    if (!perm || !Number.isInteger(place) || place < 0 || place > 2) return;
    t.answers[qid] = perm[place];
    this.pushExam();
    this.save();
  }

  submit(traineeId: string, examId: string) {
    const ex = this.exam, t = ex?.takers.get(traineeId);
    if (!ex || !t || ex.id !== examId || t.submittedAt) return;
    t.submittedAt = Date.now();
    const p = this.hooks.phone(traineeId);
    if (p) p.send({ type: 'examPhone', exam: this.phoneExam(traineeId) });
    this.pushExam();
    this.save();
  }

  /** No more answers. Whoever had not submitted is taken as they stand. */
  close() {
    const ex = this.exam;
    if (!ex || ex.closedAt) return;
    if (ex.timer) clearTimeout(ex.timer);
    ex.timer = null;
    ex.closedAt = Date.now();
    for (const t of ex.takers.values()) if (!t.submittedAt) t.submittedAt = ex.closedAt;
    console.log(`rules exam closed: ${ex.takers.size} took part`);
    this.toAllPhones();
    this.pushExam(true);
    this.save();
  }

  publish() {
    const ex = this.exam;
    if (!ex || !ex.closedAt || ex.settings.reveal === 'never') return;
    ex.published = true;
    this.toAllPhones();
    this.pushExam(true);
    this.save();
  }

  /** Done with the exam. Its record stays on disk; the phones go back to the scoring test. */
  end() {
    if (!this.exam) return;
    this.flush();
    this.clearExam();
    this.toAllPhones();
    this.pushExam(true);
  }

  private clearExam() {
    if (this.exam?.timer) clearTimeout(this.exam.timer);
    if (this.exam) this.flush();
    this.exam = null;
  }

  private phoneExam(traineeId: string): PhoneExam {
    const ex = this.exam!;
    const t = ex.takers.get(traineeId);
    const byId = new Map(ex.questions.map(q => [q.id, q]));
    const order = t ? t.order : ex.questions.map(q => q.id);
    const perm = (id: string): Perm => t?.perms[id] ?? [0, 1, 2];
    const places: Record<string, number> = {};
    if (t) for (const [qid, choice] of Object.entries(t.answers)) places[qid] = perm(qid).indexOf(choice);
    const submitted = !!t?.submittedAt;
    const showAnswers = submitted && ex.settings.reveal !== 'never'
      && (ex.settings.reveal === 'submit' || ex.published);
    return {
      id: ex.id,
      state: ex.closedAt ? 'closed' : 'open',
      questions: order.map(id => phoneQuestion(byId.get(id)!, perm(id))),
      answers: places,
      submitted,
      remainingMs: ex.deadline && !ex.closedAt ? Math.max(0, ex.deadline - Date.now()) : null,
      reveal: ex.settings.reveal,
      published: ex.published,
      result: showAnswers && t ? {
        score: scoreOf(ex.questions, t.answers, ex.settings.passPct),
        review: order.map(id => reviewItem(byId.get(id)!, perm(id), t.answers[id])),
      } : null,
    };
  }

  private examInfo(): ExamInfo | null {
    const ex = this.exam;
    if (!ex) return null;
    return {
      id: ex.id, startedAt: ex.startedAt, closedAt: ex.closedAt, settings: ex.settings,
      state: ex.closedAt ? 'closed' : 'open', published: ex.published,
      remainingMs: ex.deadline && !ex.closedAt ? Math.max(0, ex.deadline - Date.now()) : null,
      questions: ex.questions,
      takers: [...ex.takers.values()].map(t => ({
        traineeId: t.traineeId, name: t.name,
        connected: !!this.hooks.phone(t.traineeId)?.connected,
        answered: Object.keys(t.answers).length,
        submitted: !!t.submittedAt, submittedAt: t.submittedAt,
        answers: t.answers,
        score: scoreOf(ex.questions, t.answers, ex.settings.passPct),
      })),
    };
  }

  /** The exam's record, written a moment after each change so a burst of answers is one write. */
  private save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 500);
  }
  private flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const info = this.examInfo();
    if (!info) return;
    try {
      writeFileSync(join(this.sessionDir, `${this.stamp}-rules-exam-${this.examCount}.json`), JSON.stringify(info, null, 2));
    } catch (err) {
      console.error('could not save the exam record:', err);
    }
  }

  // ---------- practice ----------

  openPractice(raw: unknown) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const s = cleanExamSettings({ disciplines: r.disciplines, levels: r.levels });
    if (this.exam) return;   // not while an exam is on
    this.practice = { disciplines: s.disciplines, levels: s.levels };
    this.toAllPhones();
    this.hooks.toInstructors({ type: 'practiceInfo', open: this.practice });
  }
  closePractice() {
    if (!this.practice) return;
    this.practice = null;
    this.toAllPhones();
    this.hooks.toInstructors({ type: 'practiceInfo', open: null });
  }

  /** Questions for one practice run, or for going over the ones a phone got wrong. */
  startRun(p: Phone, ref: string, discipline: unknown, level: unknown, count: unknown, only: unknown) {
    const open = this.practice;
    if (!open) return;
    const d = open.disciplines.find(x => x === discipline);
    const lv = level === 'mixed' ? 'mixed' : open.levels.find(x => x === level);
    if (!d || !lv) return;
    const pool = eligible(this.hooks.bank(), [d], lv === 'mixed' ? open.levels : [lv]);
    let items: QuizItem[];
    const retry = Array.isArray(only) && only.length > 0;
    if (retry) {
      const want = new Set((only as unknown[]).map(String));
      items = shuffled(pool.filter(x => want.has(x.id)));
    } else {
      const n = Math.round(Math.min(50, Math.max(1, Number(count) || 10)));
      items = shuffled(pool).slice(0, n);
    }
    if (!items.length) return;
    const runId = rid('p');
    this.runs.set(runId, { traineeId: p.id, discipline: d, level: lv, retry, items });
    p.send({ type: 'practiceSet', ref: String(ref), runId, questions: items.map(practiceQuestion) });
  }

  /** A finished run. Marked here, from the questions as they were sent, not from what the phone says. */
  finishRun(p: Phone, runId: string, answers: unknown) {
    const run = this.runs.get(runId);
    if (!run || run.traineeId !== p.id) return;
    this.runs.delete(runId);
    const a = (answers && typeof answers === 'object' ? answers : {}) as Record<string, unknown>;
    const missed = run.items.filter(x => a[x.id] !== x.answer);
    const record: PracticeRecord = {
      id: runId, at: Date.now(), traineeId: p.id, name: p.name,
      discipline: run.discipline, level: run.level, retry: run.retry,
      total: run.items.length, correct: run.items.length - missed.length,
      missed: missed.map(x => ({ id: x.id, article: x.article, ja: x.ja?.q ?? null, en: x.en?.q ?? null })),
    };
    this.records.push(record);
    try { appendFileSync(this.practiceFile, JSON.stringify(record) + '\n'); } catch (err) { console.error('could not save a practice record:', err); }
    this.hooks.toInstructors({ type: 'practiceRecord', record });
  }

  private readRecords(): PracticeRecord[] {
    if (!existsSync(this.practiceFile)) return [];
    try {
      return readFileSync(this.practiceFile, 'utf8').split('\n').flatMap(line => {
        if (!line.trim()) return [];
        try {
          const r = JSON.parse(line) as PracticeRecord;
          return r && typeof r.id === 'string' && typeof r.total === 'number' ? [r] : [];
        } catch { return []; }   // a line cut short by a crash costs that line only
      });
    } catch { return []; }
  }
}

