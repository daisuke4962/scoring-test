import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, extractQuestions } from './quizpaste.ts';
import { cleanDraft, importItems, newItem, type QuizDraft } from './quiz.ts';

const q = (n: number, extra: Record<string, unknown> = {}) => ({
  discipline: 'kyorugi', level: 'basic', article: `Article ${n}`, answer: 'A',
  ja: { q: `問題 ${n}`, choices: ['あ', 'い', 'う'], why: '' },
  en: { q: `Question ${n}`, choices: ['a', 'b', 'c'], why: '' },
  ...extra,
});

test('finds the questions in a code block with prose around it', () => {
  const text = `Here are your questions:\n\n\`\`\`json\n${JSON.stringify({ questions: [q(1), q(2)] }, null, 2)}\n\`\`\`\n\nI hope these help [1].`;
  const r = extractQuestions(text);
  assert.equal(r.questions.length, 2);
  assert.equal(r.truncated, false);
  assert.equal(r.found, true);
});

test('joins questions split over several code blocks, and a bare list', () => {
  const text = '```json\n' + JSON.stringify({ questions: [q(1)] }) + '\n```\nContinued:\n```\n' + JSON.stringify([q(2), q(3)]) + '\n```';
  assert.equal(extractQuestions(text).questions.length, 3);
});

test('keeps the whole questions of an answer that was cut off, and says so', () => {
  const full = JSON.stringify({ questions: [q(1), q(2), q(3)] }, null, 2);
  const cut = full.slice(0, full.indexOf('"Question 3"'));   // stops inside the third question
  const r = extractQuestions(cut);
  assert.equal(r.questions.length, 2);
  assert.equal(r.truncated, true);
});

test('forgives trailing commas, and braces inside strings', () => {
  const text = '{"questions": [' + JSON.stringify(q(1, { ja: { q: '括弧 { と [ を含む', choices: ['あ', 'い', 'う'] } })) + ',]}';
  const r = extractQuestions(text);
  assert.equal(r.questions.length, 1);
});

test('nothing found in plain prose', () => {
  const r = extractQuestions('I am sorry, I cannot read the attached file.');
  assert.deepEqual(r, { questions: [], truncated: false, found: false });
});

test('reads the words an AI may use, and takes letters off the choices', () => {
  const c = cleanDraft(q(1, { discipline: 'キョルギ', level: 'Medium', en: { q: 'x', choices: ['A. one', 'B) two', '(C) three'] } }));
  assert.ok('draft' in c);
  const d = c.draft as QuizDraft;
  assert.equal(d.discipline, 'kyorugi');
  assert.equal(d.level, 'standard');
  assert.deepEqual(d.en!.choices, ['one', 'two', 'three']);
  // A choice that only happens to start with a letter keeps it.
  const k = cleanDraft(q(1, { en: { q: 'x', choices: ['A judge', 'Two', 'Three'] } }));
  assert.ok('draft' in k && k.draft.en!.choices[0] === 'A judge');
});

test('questions pasted from an AI must name their article', () => {
  let n = 0;
  const { result, items } = importItems([q(1), q(2, { article: '' })], [], () => `p${n++}`, 'now', { source: 'paste', requireArticle: true });
  assert.equal(result.added, 1);
  assert.deepEqual(result.invalid, [{ index: 1, problem: 'article' }]);
  assert.equal(items[0].source, 'paste');
});

test('the request names the counts, both languages, and the questions already in the bank', () => {
  const c = cleanDraft(q(9));
  assert.ok('draft' in c);
  const bank = [newItem(c.draft, 'manual', 'x', 'now')];
  const ja = buildPrompt({ discipline: 'kyorugi', counts: { basic: 5, standard: 3, hard: 2 }, edition: 'WT Rules 2025', scope: '第5章', lang: 'ja' }, bank);
  assert.match(ja, /10問/);
  assert.match(ja, /基本 5 問、標準 3 問、難しい 2 問/);
  assert.match(ja, /「WT Rules 2025」/);
  assert.match(ja, /第5章/);
  assert.match(ja, /問題 9/);
  const en = buildPrompt({ discipline: 'poomsae', counts: { basic: 10, standard: 0, hard: 0 }, edition: '', scope: '', lang: 'en' }, bank);
  assert.match(en, /write 10 questions on Poomsae/);
  assert.doesNotMatch(en, /Question 9/);          // that one is Kyorugi
  assert.match(en, /"discipline": "poomsae"/);
});
