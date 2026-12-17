import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerSchema, fillDefaults, scrubSecrets } from './quizapi.ts';
import { buildPrompt, extractQuestions } from './quizpaste.ts';
import { importItems } from './quiz.ts';

test('keys never get into a message', () => {
  const key = 'sk-ant-api03-abcdefghijklmnop';
  assert.equal(scrubSecrets(`401 invalid x-api-key ${key}`, key), '401 invalid x-api-key [key]');
  assert.equal(scrubSecrets('Incorrect API key provided: sk-proj-AbCdEf123456. Check it.'), 'Incorrect API key provided: [key]. Check it.');
  assert.equal(scrubSecrets('API key not valid AIzaSyA1234567890abcdef'), 'API key not valid [key]');
  assert.equal(scrubSecrets('nothing secret here'), 'nothing secret here');
});

test('what the request fixed is filled in, and nothing else is touched', () => {
  const out = fillDefaults([{ level: 'basic' }, { discipline: 'poomsae', edition: 'X' }, 'junk'], 'kyorugi', ' WT 2025 ');
  assert.deepEqual(out, [{ level: 'basic', discipline: 'kyorugi', edition: 'WT 2025' }, { discipline: 'poomsae', edition: 'X' }, 'junk']);
});

test('an answer in the schema\'s shape is read and imported as API drafts', () => {
  const schema = answerSchema('poomsae');
  assert.deepEqual(schema.properties.questions.items.properties.discipline.enum, ['poomsae']);
  const answer = JSON.stringify({ questions: [{
    discipline: 'poomsae', level: 'standard', article: 'Art. 3', answer: 'C',
    ja: { q: '問', choices: ['あ', 'い', 'う'], why: '理由' },
    en: { q: 'Q', choices: ['a', 'b', 'c'], why: 'why' },
  }] });
  const found = extractQuestions(answer);
  let n = 0;
  const { items, result } = importItems(found.questions, [], () => `id${n++}`, 'now', { source: 'api', requireArticle: true });
  assert.equal(result.added, 1);
  assert.equal(items[0].source, 'api');
  assert.equal(items[0].status, 'draft');
  assert.equal(items[0].answer, 2);
});

test('the request says where the rules are', () => {
  const o = { discipline: 'kyorugi' as const, counts: { basic: 2, standard: 0, hard: 0 }, edition: '', scope: '' };
  assert.match(buildPrompt({ ...o, lang: 'ja' }, []), /添付した世界テコンドー/);
  assert.match(buildPrompt({ ...o, lang: 'ja', textBelow: true }, []), /このあとに貼った世界テコンドー/);
  assert.match(buildPrompt({ ...o, lang: 'en', textBelow: true }, []), /rules text given below/);
  assert.match(buildPrompt({ ...o, lang: 'en' }, []), /attached World Taekwondo/);
});
