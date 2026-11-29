import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYoutubeId } from './youtube.ts';

const ID = 'dQw4w9WgXcQ';

test('reads the ID from every usual kind of link', () => {
  for (const link of [
    ID,
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=42s`,
    `https://m.youtube.com/watch?feature=share&v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abcdef`,
    `youtu.be/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}?rel=0`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `  https://youtu.be/${ID}  `,
  ]) assert.equal(parseYoutubeId(link), ID, link);
});

test('gives nothing for anything else', () => {
  for (const s of [
    '',
    'hello',
    `${ID}x`,
    `https://example.com/watch?v=${ID}`,
    `https://vimeo.com/123456789`,
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/@somechannel',
    'https://www.youtube.com/playlist?list=PL1234567890',
  ]) assert.equal(parseYoutubeId(s), '', s);
});
