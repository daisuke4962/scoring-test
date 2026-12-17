// The rules quiz's question bank on disk: one JSON file in the data folder, written whole on every
// change (a few hundred questions is a few hundred kilobytes). Written to a temporary file first and
// then renamed over the old one, so a crash mid-write never leaves half a bank.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  checkItem, cleanDraft, editItem, importItems, newItem, setStatus,
  type QuizBank, type QuizImportResult, type QuizItem, type QuizProblem, type QuizStatus,
} from '@scoring-test/shared';

interface BankFile { version: 1; checker: string; accepted: boolean; items: QuizItem[] }

const newId = () => 'q' + Date.now().toString(36) + randomBytes(3).toString('hex');
const now = () => new Date().toISOString();

export class QuizStore {
  private file: string;
  private data: BankFile;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'bank.json');
    this.data = this.read();
  }

  private read(): BankFile {
    const empty: BankFile = { version: 1, checker: '', accepted: false, items: [] };
    if (!existsSync(this.file)) return empty;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<BankFile>;
      // Our own file, but it may have been edited by hand: keep only questions that still read.
      const items = (Array.isArray(raw.items) ? raw.items : []).flatMap((it): QuizItem[] => {
        const c = cleanDraft(it);
        if ('problem' in c || typeof it?.id !== 'string') return [];
        const status: QuizStatus = ['draft', 'adopted', 'resting'].includes(it.status) ? it.status : 'draft';
        const checkedBy = typeof it.checkedBy === 'string' && it.checkedBy ? it.checkedBy : null;
        return [{
          ...c.draft, id: it.id, source: ['manual', 'paste', 'api', 'import'].includes(it.source) ? it.source : 'manual',
          createdAt: String(it.createdAt || ''), updatedAt: String(it.updatedAt || ''),
          // An adopted question without a check cannot be: send it back to be checked.
          status: checkedBy ? status : 'draft', checkedBy, checkedAt: checkedBy ? String(it.checkedAt || '') : null,
        }];
      });
      return { version: 1, checker: typeof raw.checker === 'string' ? raw.checker : '', accepted: raw.accepted === true, items };
    } catch (err) {
      // Never write over a bank we could not read: keep it aside so nothing is lost.
      const aside = this.file + '.unreadable-' + Date.now();
      try { renameSync(this.file, aside); } catch { /* left where it is */ }
      console.error(`could not read the question bank (${(err as Error).message}); kept it as ${aside}`);
      return empty;
    }
  }

  private save() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }

  get bank(): QuizBank {
    return { checker: this.data.checker, accepted: this.data.accepted, items: this.data.items };
  }

  accept() { this.data.accepted = true; this.save(); }

  setChecker(name: string) { this.data.checker = String(name ?? '').trim().slice(0, 80); this.save(); }

  /** Make a question (id null) or change one. Gives the id, or why the question cannot be kept. */
  saveItem(id: string | null, raw: unknown): { id: string } | { problem: QuizProblem } {
    const c = cleanDraft(raw);
    if ('problem' in c) return c;
    if (id === null) {
      const item = newItem(c.draft, 'manual', newId(), now());
      this.data.items.push(item);
      this.save();
      return { id: item.id };
    }
    const i = this.data.items.findIndex(x => x.id === id);
    if (i < 0) return { problem: 'notObject' };
    this.data.items[i] = editItem(this.data.items[i], c.draft, now());
    this.save();
    return { id };
  }

  /** Mark a question as checked against the rules, by the instructor named in the settings. */
  check(id: string): boolean {
    return this.update(id, item => checkItem(item, this.data.checker, now()));
  }

  setStatus(id: string, status: QuizStatus): boolean {
    return this.update(id, item => setStatus(item, status, now()));
  }

  remove(ids: string[]): number {
    const drop = new Set(ids);
    const before = this.data.items.length;
    this.data.items = this.data.items.filter(x => !drop.has(x.id));
    const removed = before - this.data.items.length;
    if (removed) this.save();
    return removed;
  }

  /** Questions from a shared file, or from an AI's answer: an AI's must name their article. */
  import(raw: unknown, source: 'import' | 'paste' | 'api'): QuizImportResult {
    const { items, result } = importItems(raw, this.data.items, newId, now(), { source, requireArticle: source !== 'import' });
    if (items.length) { this.data.items.push(...items); this.save(); }
    return result;
  }

  private update(id: string, fn: (item: QuizItem) => QuizItem | null): boolean {
    const i = this.data.items.findIndex(x => x.id === id);
    if (i < 0) return false;
    const next = fn(this.data.items[i]);
    if (!next) return false;
    this.data.items[i] = next;
    this.save();
    return true;
  }
}
