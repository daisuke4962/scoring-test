// Making questions with any chat AI, by copy and paste: the request the instructor pastes into
// their AI along with the rules PDF, and the reading of whatever the AI answers.
import { textFor, type Discipline, type Level, type QuizItem } from './quiz.ts';

export interface PromptOptions {
  discipline: Discipline;
  counts: Record<Level, number>;
  edition: string;          // the name of the rules document the instructor attaches
  scope: string;            // optional: which chapter or articles to draw from
  lang: 'ja' | 'en';        // the language the request is written in (the questions are always both)
  /** The rules come as text after the request, not as an attached file (API with pasted text). */
  textBelow?: boolean;
}

/** At most this many existing questions are listed in a request, so it stays short. */
const MAX_EXISTING = 80;
/** More than this in one request and many AIs cut their answer off. */
export const PROMPT_SOFT_MAX = 30;

const EXAMPLE = `{
  "questions": [
    {
      "discipline": "kyorugi",
      "level": "basic",
      "article": "Article 0.0",
      "answer": "B",
      "ja": { "q": "…", "choices": ["…", "…", "…"], "why": "…" },
      "en": { "q": "…", "choices": ["…", "…", "…"], "why": "…" }
    }
  ]
}`;

/** The request to paste into an AI. The answer it asks for is what `extractQuestions` reads. */
export function buildPrompt(o: PromptOptions, bank: QuizItem[]): string {
  const total = o.counts.basic + o.counts.standard + o.counts.hard;
  const existing = bank
    .filter(x => x.discipline === o.discipline)
    .slice(-MAX_EXISTING)
    .map(x => '  - ' + textFor(x, o.lang).q.replace(/\s+/g, ' ').slice(0, 100));
  const example = EXAMPLE.replace('"kyorugi"', `"${o.discipline}"`);
  const edition = o.edition.trim();
  const scope = o.scope.trim();

  const below = !!o.textBelow;
  if (o.lang === 'ja') {
    const doc = below ? '下の「規則の文章」' : '添付した文書';
    const name = o.discipline === 'kyorugi' ? 'キョルギ（組手）' : 'プムセ（型）';
    return [
      `テコンドーの審判講習で使う、ルールの三択問題を作ってください。`,
      `${below ? 'このあとに貼った' : '添付した'}世界テコンドー（WT）の規則の文書${edition ? `「${edition}」` : ''}だけを根拠にして、${name}の問題を${total}問作ってください。`,
      `内訳：基本 ${o.counts.basic} 問、標準 ${o.counts.standard} 問、難しい ${o.counts.hard} 問。`,
      ...(scope ? [`問題にする範囲：${scope}`] : []),
      ``,
      `決まり：`,
      `- ${doc}に書かれていることだけを問う。文書にないこと、推測、古い版の規則は使わない。文書を読めないときは、問題を作らずにそう伝える。`,
      `- 規則の文章をそのまま写さず、自分の言葉に言い換えて問題にする。`,
      `- 各問に、根拠になる条文の番号（article）を必ず付ける。`,
      `- 選択肢はちょうど3つで、正解は1つだけ。ほかの2つは、ありそうだが${doc}から見て明らかに誤りのものにする。`,
      `- 正解の位置（A・B・C）が偏らないようにする。answer には正解の位置を "A" "B" "C" のどれかで書く。`,
      `- 日本語（ja）と英語（en）の両方を書く。意味を同じにし、選択肢の順番も同じにする。審判用語（Chung、Hong、Gam-jeom など）は英語ではそのまま、日本語ではカタカナで書く。`,
      `- 解説（why）は1〜3文で、なぜその答えになるかを書く。`,
      `- 難易度（level）の目安：basic＝審判と選手が必ず知っておくこと。standard＝試合でよく出会う場面の扱い。hard＝例外や細かい区別。`,
      ...(existing.length ? [`- 次の問題と同じ内容の問題は作らない：`, ...existing] : []),
      ``,
      `答えは、次の形の JSON だけを1つのコードブロックで出してください。前後の説明は要りません。`,
      ``,
      example,
    ].join('\n');
  }

  const doc = below ? 'the rules text below' : 'the attached document';
  const name = o.discipline === 'kyorugi' ? 'Kyorugi (sparring)' : 'Poomsae (forms)';
  return [
    `Please write three-choice questions on the rules, for a Taekwondo referee seminar.`,
    `Using only the ${below ? 'World Taekwondo (WT) rules text given below' : 'attached World Taekwondo (WT) rules document'}${edition ? ` "${edition}"` : ''}, write ${total} questions on ${name}.`,
    `Of these: ${o.counts.basic} basic, ${o.counts.standard} standard, ${o.counts.hard} hard.`,
    ...(scope ? [`Draw the questions from: ${scope}`] : []),
    ``,
    `Rules:`,
    `- Ask only about what ${doc} says. Nothing from outside it, no guesses, no older editions. If you cannot read the document, say so and write no questions.`,
    `- Do not copy the wording of the rules: put each question in your own words.`,
    `- Give every question the number of the article it rests on ("article").`,
    `- Exactly three choices, exactly one correct. Make the other two plausible but clearly wrong by ${doc}.`,
    `- Spread the correct answer across A, B and C. Write "answer" as "A", "B" or "C".`,
    `- Write every question in both Japanese ("ja") and English ("en"), with the same meaning and the choices in the same order. Keep official terms (Chung, Hong, Gam-jeom) as they are in English, and in katakana in Japanese.`,
    `- "why": one to three sentences on why the answer is right.`,
    `- Levels: basic = what every referee and athlete must know; standard = how common situations in a match are handled; hard = exceptions and fine distinctions.`,
    ...(existing.length ? [`- Do not repeat any of these questions:`, ...existing] : []),
    ``,
    `Answer with this JSON only, in a single code block, with no text before or after it.`,
    ``,
    example,
  ].join('\n');
}

export interface Extracted {
  questions: unknown[];     // question-like objects, as found
  truncated: boolean;       // the answer seems to stop part-way through
  found: boolean;           // any JSON at all was found
}

/**
 * Find the questions in an AI's answer, whatever surrounds them: prose, code fences, several code
 * blocks, or an answer that was cut off part-way (whole questions before the cut are kept).
 */
export function extractQuestions(text: string): Extracted {
  const out: unknown[] = [];
  let found = false;
  let truncated = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') { i++; continue; }
    const end = matchEnd(text, i);
    if (end < 0) {
      // An opening bracket that is still open when the text ends: the answer was cut off inside
      // it. Look inside for whole questions all the same.
      if (end === OPEN_AT_END) truncated = true;
      i++;
      continue;
    }
    const value = parseLenient(text.slice(i, end + 1));
    if (value === undefined) { i++; continue; }
    found = true;
    const qs = questionsIn(value);
    if (qs) { out.push(...qs); i = end + 1; continue; }
    // JSON, but not questions (a lone "ja" part of a cut-off question, say): look inside it.
    i++;
  }
  return { questions: out, truncated, found };
}

/** The questions a parsed value holds: a question, a list of them, or an object with a list. */
function questionsIn(v: unknown): unknown[] | null {
  if (Array.isArray(v)) return v.length && v.every(looksLikeQuestion) ? v : null;
  if (!v || typeof v !== 'object') return null;
  if (looksLikeQuestion(v)) return [v];
  for (const key of ['questions', 'items', 'quiz']) {
    const list = (v as Record<string, unknown>)[key];
    if (Array.isArray(list)) return list;
  }
  return null;
}

function looksLikeQuestion(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return 'answer' in r && ('ja' in r || 'en' in r);
}

const MISMATCH = -1;
const OPEN_AT_END = -2;
/**
 * The index of the bracket that closes the one at `start`; MISMATCH when a wrong one closes it,
 * OPEN_AT_END when the text ends first. Brackets inside strings do not count.
 */
function matchEnd(s: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return MISMATCH;
      if (!stack.length) return i;
    }
  }
  return OPEN_AT_END;
}

/** JSON.parse, forgiving the trailing commas some AIs write. */
function parseLenient(s: string): unknown {
  try { return JSON.parse(s); } catch { /* try again below */ }
  try { return JSON.parse(s.replace(/,(\s*[}\]])/g, '$1')); } catch { return undefined; }
}
