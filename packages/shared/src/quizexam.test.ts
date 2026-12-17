import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanExamSettings, eligible, newPerm, phoneQuestion, practiceAvailable, questionStats, reviewItem, scoreOf, shuffled } from './quizexam.ts';
import { cleanDraft, newItem, type QuizItem } from './quiz.ts';

function item(id: string, extra: Record<string, unknown> = {}, status: QuizItem['status'] = 'adopted'): QuizItem {
  const c = cleanDraft({
    discipline: 'kyorugi', level: 'basic', answer: 'B', article: 'Art', ...extra,
    ja: { q: `問 ${id}`, choices: ['あ', 'い', 'う'], why: '理由' },
    en: { q: `Q ${id}`, choices: ['a', 'b', 'c'], why: 'why' },
  });
  assert.ok('draft' in c);
  return { ...newItem(c.draft, 'manual', id, 'now'), status, checkedBy: 'x' };
}
let seed = 1;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('settings are kept in range, and nonsense falls back to the defaults', () => {
  assert.deepEqual(cleanExamSettings({}), {
    disciplines: ['kyorugi'], levels: ['basic'], count: 20, shuffle: true, minutes: null, passPct: null, reveal: 'publish',
  });
  const s = cleanExamSettings({ disciplines: ['poomsae', 'x'], levels: [], count: 500, minutes: 0, passPct: 80, reveal: 'submit', shuffle: false });
  assert.deepEqual(s.disciplines, ['poomsae']);
  assert.deepEqual(s.levels, ['basic']);
  assert.equal(s.count, 50);
  assert.equal(s.minutes, null);
  assert.equal(s.passPct, 80);
  assert.equal(s.reveal, 'submit');
  assert.equal(s.shuffle, false);
  assert.equal(cleanExamSettings({ count: 3 }).count, 10);
});

test('only adopted questions of the chosen kinds are set', () => {
  const bank = [item('a'), item('b', {}, 'draft'), item('c', {}, 'resting'), item('d', { level: 'hard' }), item('e', { discipline: 'poomsae' })];
  assert.deepEqual(eligible(bank, ['kyorugi'], ['basic']).map(x => x.id), ['a']);
  assert.deepEqual(eligible(bank, ['kyorugi', 'poomsae'], ['basic', 'hard']).map(x => x.id), ['a', 'd', 'e']);
  assert.deepEqual(practiceAvailable(bank, { disciplines: ['kyorugi'], levels: ['basic', 'hard'] }), { 'kyorugi:basic': 1, 'kyorugi:hard': 1 });
});

test('a phone sees its own order of choices and never the answer', () => {
  const q = item('a');
  for (let i = 0; i < 20; i++) {
    const perm = newPerm(rand);
    const p = phoneQuestion(q, perm);
    assert.equal(JSON.stringify(p).includes('理由'), false);
    assert.equal(JSON.stringify(p).includes('answer'), false);
    // The place the right answer sits at holds the right text.
    const r = reviewItem(q, perm, 1);
    assert.equal(p.en!.choices[r.correct], 'b');
    assert.equal(r.chosen, r.correct);
  }
  assert.equal(reviewItem(q, [0, 1, 2], undefined).chosen, null);
});

test('scores, pass lines and the hardest questions', () => {
  const qs = [item('a'), item('b'), item('c'), item('d')];
  const s = scoreOf(qs, { a: 1, b: 1, c: 0 }, 70);
  assert.deepEqual(s, { correct: 2, total: 4, pct: 50, passed: false });
  assert.equal(scoreOf(qs, { a: 1, b: 1, c: 1 }, 75).passed, true);
  assert.equal(scoreOf(qs, {}, null).passed, null);
  const takers = [
    { answers: { a: 1, b: 0, c: 1 }, answered: 3, submitted: true },
    { answers: { a: 1, b: 0 }, answered: 2, submitted: false },
    { answers: {}, answered: 0, submitted: false },          // never started: not counted
  ] as never[];
  const stats = questionStats({ questions: qs, takers });
  assert.deepEqual(stats.map(x => [x.q.id, x.right, x.total]), [['b', 0, 2], ['d', 0, 2], ['c', 1, 2], ['a', 2, 2]]);
});

test('a shuffle keeps every element', () => {
  const xs = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual([...shuffled(xs, rand)].sort(), xs);
});
