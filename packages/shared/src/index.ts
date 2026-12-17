// Shared between the instructor server and the web clients: the wire protocol and judging.
import type { JudgeResult, JudgeSettings, Mark, Question } from './judge.ts';
import type { Discipline, Level, QuizBank, QuizImportResult, QuizProblem, QuizStatus } from './quiz.ts';
import type { AiModel, AiOutcome, AiProblem, AiState, Provider } from './quizapi.ts';
import type { PromptOptions } from './quizpaste.ts';
import type { ExamInfo, ExamSettings, PhoneExam, PhonePractice, PracticeOpen, PracticeQuestion, PracticeRecord } from './quizexam.ts';

/** What the phones show: the scoring test (the clips), or the rules test's exam or practice. */
export type RulesMode = 'none' | 'exam' | 'practice';

export const PROTOCOL_VERSION = 7;

export * from './judge.ts';
export * from './youtube.ts';
export * from './quiz.ts';
export * from './quizpaste.ts';
export * from './quizexam.ts';
export * from './quizapi.ts';

export type Side = 'chung' | 'hong';
export type TapValue = 1 | 2 | 3 | 'gj' | 'undo';

export interface TraineeInfo {
  id: string;
  name: string;
  connected: boolean;
  ready: boolean;          // tapped "Ready" (unlocks media playback on iOS)
  loadedVideo: string | null;
  remote: boolean;         // joined through the online link rather than the room's network
}

export interface TapRecord {
  traineeId: string;
  name: string;
  questionId: string;
  videoId: string;
  side: Side;
  value: TapValue;
  videoTime: number;       // seconds into the clip, read from the phone's own player
  wallTime: number;        // phone's Date.now(), informational only
}

export interface VideoInfo {
  id: string;
  url: string;             // path on this server, e.g. /videos/abc.mp4
  name: string;
  size: number;
  youtubeId: string | null;   // its unlisted YouTube copy, which online mode plays instead
}

/**
 * The online link: a Cloudflare quick tunnel to this PC. Its address changes every time it opens.
 * `error` is a short code: 'missing' (no cloudflared), 'exited', 'timeout' or 'spawn'.
 */
export interface TunnelInfo {
  state: 'off' | 'starting' | 'up' | 'error';
  url: string | null;      // the join link through the tunnel, with the session code
  qr: string | null;       // data: URL of the QR code for `url`
  error: string | null;
}

/** One address phones could use to reach this server. */
export interface JoinAddress {
  url: string;             // full join URL including the session code
  label: string;           // network interface name, e.g. "Wi-Fi"
  address: string;         // the IPv4 address itself
  qr: string;              // data: URL of the QR code for `url`
  primary: boolean;        // the interface the OS would actually route through
}

/** What a phone is told about a question: where to play it. Never the answers. */
export interface QuestionCue { id: string; start: number; end: number }

/** One phone's result for one question, sent once that phone has finished it. */
export interface ResultMessage {
  type: 'result';
  questionId: string;
  traineeId: string;
  name: string;
  marks: Mark[];           // revealed only now, so the phone can show what it missed
  result: JudgeResult;
}

/** How one trainee did, as kept in the session record. The marks live on the attempt instead. */
export interface TraineeResult {
  traineeId: string;
  name: string;
  result: JudgeResult;
}

/**
 * One play of one question: what was asked, and how everyone did. Pressing Play again on the same
 * question starts another attempt, so nothing is written over. The question is copied in as it was
 * sent, so editing its marks afterwards never changes a record.
 */
export interface Attempt {
  id: string;
  question: Question;
  round: number;           // 1 for the first play of this question, 2 for the next, and so on
  group: number;           // which group of trainees was at the phones
  at: number;              // Date.now() when it was played
  results: TraineeResult[];
}

/** Messages a client sends to the server. */
export type ClientMessage =
  | { type: 'hello'; role: 'instructor'; version: number }
  | { type: 'hello'; role: 'trainee'; version: number; name: string; session: string; traineeId?: string }
  | { type: 'ready' }
  | { type: 'loaded'; videoId: string }
  | { type: 'loadError'; videoId: string; message: string }
  // `id` makes a press safe to send again after a reconnect: the server counts each id once and
  // acknowledges it, and the phone keeps resending until it has that acknowledgement.
  | { type: 'tap'; id: string; questionId: string; side: Side; value: TapValue; videoTime: number; wallTime: number }
  | { type: 'ended'; questionId: string }
  | { type: 'ping' }         // any role: keeps a quiet connection honest (see ws.ts)
  // trainee, rules test. `choice` is the place on the phone; the server knows which choice that is.
  | { type: 'examAnswer'; id: string; examId: string; qid: string; choice: number }
  | { type: 'examSubmit'; id: string; examId: string }
  // `only` repeats just those questions (the ones this phone got wrong).
  | { type: 'practiceStart'; ref: string; discipline: Discipline; level: Level | 'mixed'; count: number; only?: string[] }
  | { type: 'practiceDone'; id: string; runId: string; answers: Record<string, number> }
  // instructor only
  | { type: 'setOnline'; on: boolean }
  | { type: 'setYoutube'; videoId: string; link: string }   // '' removes the link
  | { type: 'getMarks'; videoId: string }
  | { type: 'saveMarks'; videoId: string; duration: number | null; marks: Mark[] }
  | { type: 'saveSettings'; settings: JudgeSettings }
  | { type: 'load'; question: Question }
  | { type: 'play'; questionId: string }
  | { type: 'stop' }
  | { type: 'nextGroup' }
  // instructor only: the rules quiz's question bank. `ref` pairs an answer with its request.
  | { type: 'quizAccept' }
  | { type: 'quizSetChecker'; name: string }
  | { type: 'quizSave'; ref: string; id: string | null; draft: unknown }   // id null makes a new question
  | { type: 'quizCheck'; id: string }
  | { type: 'quizStatus'; id: string; status: QuizStatus }
  | { type: 'quizDelete'; ids: string[] }
  // A shared file ('import'), or the questions found in an AI's answer ('paste').
  | { type: 'quizImport'; ref: string; data: unknown; source?: 'import' | 'paste' }
  | { type: 'examStart'; settings: ExamSettings }
  | { type: 'examClose' }      // no more answers: everyone's are final
  | { type: 'examPublish' }    // show the answers on the phones
  | { type: 'examEnd' }        // done with this exam: the phones go back to the scoring test
  | { type: 'practiceOpen'; open: PracticeOpen }
  | { type: 'practiceClose' }
  // making questions through an AI company's API (this PC only)
  | { type: 'aiChoose'; provider: Provider; model: string | null; baseUrl?: string }
  | { type: 'aiSetKey'; ref: string; provider: Provider; key: string }
  | { type: 'aiDeleteKey'; provider: Provider }
  | { type: 'aiListModels'; ref: string; provider: Provider }
  | { type: 'aiRun'; ref: string; provider: Provider; model: string; options: PromptOptions; source: { pdf?: { name: string; data: string }; text?: string } }
  | { type: 'aiCancel'; ref: string };

/** Problems the server reports. Clients turn the code into text in the viewer's language. */
export type ErrorCode = 'version' | 'session' | 'loadError' | 'badYoutube' | 'rulesActive' | 'notEnough';

/** Messages the server sends to clients. */
export type ServerMessage =
  | { type: 'welcome'; traineeId: string; session: string }
  | { type: 'error'; code: ErrorCode; name?: string }
  // `youtube` is there only for a phone that joined through the online link: the ID to play
  // instead of the file, or null when this clip has no YouTube copy and cannot be played there.
  | { type: 'load'; video: VideoInfo; question: QuestionCue; tolerance: number; youtube?: string | null }
  | { type: 'pong' }
  | { type: 'ack'; id: string }
  | { type: 'play'; questionId: string }
  | { type: 'stop' }
  | { type: 'released' }     // this group is done; the phone goes back to the join screen
  | { type: 'rulesMode'; mode: RulesMode }
  | { type: 'examPhone'; exam: PhoneExam }
  | { type: 'practicePhone'; practice: PhonePractice }
  | { type: 'practiceSet'; ref: string; runId: string; questions: PracticeQuestion[] }
  | ResultMessage
  // instructor only
  | { type: 'info'; session: string; appVersion: string; addresses: JoinAddress[]; videos: VideoInfo[]; settings: JudgeSettings; current: Question | null; group: number; online: boolean; tunnel: TunnelInfo }
  | { type: 'marks'; videoId: string; duration: number | null; marks: Mark[] }
  | { type: 'trainees'; list: TraineeInfo[] }
  | { type: 'tap'; tap: TapRecord }
  | { type: 'ended'; traineeId: string; questionId: string }
  | { type: 'attempts'; list: Attempt[] }     // the session so far, on connecting
  | { type: 'attempt'; attempt: Attempt }     // one play, just started or just updated
  | { type: 'quiz'; bank: QuizBank }          // the question bank, on connecting and after every change
  | { type: 'quizSaved'; ref: string; id: string }
  | { type: 'quizRefused'; ref: string; problem: QuizProblem }
  | { type: 'quizImported'; ref: string; result: QuizImportResult }
  | { type: 'examInfo'; exam: ExamInfo | null }
  | { type: 'practiceInfo'; open: PracticeOpen | null }
  | { type: 'practiceRecords'; list: PracticeRecord[] }
  | { type: 'practiceRecord'; record: PracticeRecord }
  | { type: 'aiState'; state: AiState }
  | { type: 'aiModels'; ref: string; provider: Provider; models: AiModel[] }
  | { type: 'aiProgress'; ref: string; chars: number; seconds: number }
  | { type: 'aiDone'; ref: string; outcome: AiOutcome }
  | { type: 'aiFailed'; ref: string; problem: AiProblem; detail?: string };
