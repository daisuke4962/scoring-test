import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkItem, cleanDraft, editItem, importItems, newItem, setStatus, textFor, type QuizDraft } from './quiz.ts';

const NOW = '2026-12-17T10:00:00.000Z';
const LATER = '2026-12-17T11:00:00.000Z';
const base = {
  discipline: 'kyorugi', level: 'basic', answer: 'B', article: 'Art. 1', edition: 'Sample',
  ja: { q: '見本の問題', choices: ['あ', 'い', 'う'], why: '見本' },
  en: { q: 'Sample question', choices: ['a', 'b', 'c'], why: 'sample' },
};
const draftOf = (raw: unknown): QuizDraft => {
  const c = cleanDraft(raw);
  assert.ok('draft' in c, JSON.stringify(c));
  return c.draft;
};

test('reads a question, with its answer as a letter or as 0-2', () => {
  assert.equal(draftOf(base).answer, 1);
  assert.equal(draftOf({ ...base, answer: 0 }).answer, 0);   // numbers are our own file's 0-2
  assert.equal(draftOf({ ...base, answer: 2 }).answer, 2);
  assert.deepEqual(cleanDraft({ ...base, answer: 3 }), { problem: 'answer' });
  assert.equal(draftOf({ ...base, answer: 'c' }).answer, 2);
  assert.deepEqual(cleanDraft({ ...base, answer: 'D' }), { problem: 'answer' });
});

test('one language is enough, but a language that is there must be whole', () => {
  assert.equal(draftOf({ ...base, en: undefined }).en, null);
  assert.deepEqual(cleanDraft({ ...base, ja: null, en: null }), { problem: 'noLanguage' });
  assert.deepEqual(cleanDraft({ ...base, en: { q: 'x', choices: ['a', 'b'] } }), { problem: 'choices' });
  assert.deepEqual(cleanDraft({ ...base, en: { q: 'x', choices: ['a', 'b', 'c', 'd'] } }), { problem: 'choices' });
  assert.deepEqual(cleanDraft({ ...base, en: { q: '', choices: ['a', 'b', 'c'] } }), { problem: 'question' });
  assert.deepEqual(cleanDraft({ ...base, en: { q: 'x', choices: ['a', 'A', 'c'] } }), { problem: 'choicesSame' });
  assert.deepEqual(cleanDraft({ ...base, level: 'expert' }), { problem: 'level' });
  assert.deepEqual(cleanDraft({ ...base, discipline: 'kata' }), { problem: 'discipline' });
  assert.deepEqual(cleanDraft('text'), { problem: 'notObject' });
});

test('a status or a check in the input is ignored: only the instructor sets those', () => {
  const d = draftOf({ ...base, status: 'adopted', checkedBy: 'Someone' }) as unknown as Record<string, unknown>;
  assert.equal(d.status, undefined);
  assert.equal(d.checkedBy, undefined);
});

test('adopting needs a check, and a check needs a name', () => {
  const item = newItem(draftOf(base), 'manual', 'q1', NOW);
  assert.equal(item.status, 'draft');
  assert.equal(setStatus(item, 'adopted', NOW), null);
  assert.equal(checkItem(item, '  ', NOW), null);
  const checked = checkItem(item, 'Dai', NOW)!;
  assert.equal(checked.checkedBy, 'Dai');
  assert.equal(checked.status, 'draft');
  assert.equal(setStatus(checked, 'draft', NOW)!.checkedBy, null);   // a check can be taken back
  const adopted = setStatus(checked, 'adopted', LATER)!;
  assert.equal(adopted.status, 'adopted');
  assert.equal(checkItem(adopted, 'Dai', LATER), null);   // already adopted
  const resting = setStatus(adopted, 'resting', LATER)!;
  assert.equal(resting.status, 'resting');
  assert.equal(resting.checkedBy, 'Dai');                 // resting keeps the check
  const back = setStatus(resting, 'draft', LATER)!;
  assert.equal(back.checkedBy, null);
});

test('changing the wording or the answer takes the check away; labels do not', () => {
  const item = setStatus(checkItem(newItem(draftOf(base), 'manual', 'q1', NOW), 'Dai', NOW)!, 'adopted', NOW)!;
  const relabel = editItem(item, { ...draftOf(base), level: 'hard', article: 'Art. 2' }, LATER);
  assert.equal(relabel.status, 'adopted');
  assert.equal(relabel.checkedBy, 'Dai');
  assert.equal(relabel.level, 'hard');
  const reworded = editItem(item, draftOf({ ...base, en: { ...base.en, why: 'changed' } }), LATER);
  assert.equal(reworded.status, 'draft');
  assert.equal(reworded.checkedBy, null);
  const reanswered = editItem(item, draftOf({ ...base, answer: 'A' }), LATER);
  assert.equal(reanswered.status, 'draft');
});

test('import leaves out questions already in the bank or twice in the file, and checks nothing', () => {
  let n = 0;
  const bank = [newItem(draftOf(base), 'manual', 'q0', NOW)];
  const other = { ...base, ja: null, en: { q: 'Another question', choices: ['x', 'y', 'z'], why: '' } };
  const file = { format: 'scoring-test-quiz', items: [
    { ...base, status: 'adopted', checkedBy: 'X' },                       // same as q0
    { ...other, status: 'adopted', checkedBy: 'X', checkedAt: NOW },
    { ...other, en: { ...other.en, q: '  another   QUESTION ' } },          // same as the one before
    { ...base, answer: 7 },
  ] };
  const { items, result } = importItems(file, bank, () => `n${n++}`, NOW);
  assert.equal(result.added, 1);
  assert.equal(result.duplicates, 2);
  assert.deepEqual(result.invalid, [{ index: 3, problem: 'answer' }]);
  assert.equal(items[0].status, 'draft');
  assert.equal(items[0].checkedBy, null);
  assert.equal(items[0].source, 'import');
});

test('a question shows in the viewer\'s language, or in the other one', () => {
  const both = draftOf(base);
  assert.equal(textFor(both, 'ja').q, '見本の問題');
  assert.equal(textFor(both, 'en').q, 'Sample question');
  assert.equal(textFor(draftOf({ ...base, ja: null }), 'ja').q, 'Sample question');
});
