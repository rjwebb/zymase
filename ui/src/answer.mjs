// @ts-check
/**
 * The Bundles board's answer drawer (AnswerDrawer.jsx): a waiting job's
 * questions, answered over the board. Pure helpers, tested without a DOM
 * (test/ui-answer.test.mjs), and the two POSTs the drawer and the job view
 * share.
 *
 * Draft and revise write their questions as plain strings: lettered or
 * numbered choices, `(a) …, (b) …` or `1. …, 2. …`, or a yes/no question,
 * each ending "(the draft assumes …)". questionOptions() reads those choices
 * as option buttons, and withOption() is what a button puts in the question's
 * text box, which stays free text. Brainstorm asks open questions instead,
 * and ends only when the owner ends it (questionsWording()).
 */
import { api } from "./api.mjs";
import { bundleTitle } from "./board.mjs";

/**
 * A job's pending question, as GET /api/jobs gives it.
 * @typedef {{ kind: "questions", questions: string[] }
 *   | { kind: "confirm", question: string, fallback: boolean }} Pending
 */

/** @typedef {{ label: string, text: string }} Option */

/** The trailing "(the draft assumes …)", which may hold one level of parentheses. */
const ASSUMES = /\s*\(the draft assumes\s+((?:[^()]|\([^()]*\))*)\)[\s.?!]*$/i;

/** A lettered choice's marker: `(a) `. */
const LETTERED = /\(([a-z])\)\s*/g;

/** A numbered choice's marker: `(1) ` or `1. `. */
const NUMBERED = /(?:\((\d{1,2})\)|(?<![\w.])(\d{1,2})\.)\s+/g;

/**
 * An option's text: the words between its marker and the next, without the
 * separators and the "or" before the next choice.
 * @param {string} s
 */
const optionText = (s) =>
  s
    .replace(/[\s,;.?]+$/, "")
    .replace(/\s+(?:or|and)$/i, "")
    .replace(/[\s,;.?]+$/, "")
    .trim();

/**
 * The choices `text` labels in order from `first`, at least two of them.
 * @param {string} text
 * @param {RegExp} re
 * @param {(i: number) => string} labelAt the i-th label in order
 * @returns {Option[]}
 */
function labelled(text, re, labelAt) {
  /** @type {RegExpMatchArray[]} */
  const picked = [];
  for (const m of text.matchAll(re)) {
    if ((m[1] ?? m[2]) === labelAt(picked.length)) picked.push(m);
  }
  if (picked.length < 2) return [];
  return picked.map((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < picked.length ? (picked[i + 1].index ?? text.length) : text.length;
    return { label: labelAt(i), text: optionText(text.slice(start, end)) };
  });
}

/**
 * The choices a question offers: `(a) …, (b) …` as a, b, …; `1. …, 2. …` or
 * `(1) …, (2) …` as 1, 2, …; else yes and no when it ends "(the draft
 * assumes yes)" or "(… no)"; else none. The trailing "(the draft assumes
 * (a))" is not a choice.
 * @param {string} question
 * @returns {Option[]}
 */
export function questionOptions(question) {
  const assumes = question.match(ASSUMES);
  const body = assumes ? question.slice(0, assumes.index) : question;
  const letters = labelled(body, LETTERED, (i) => String.fromCharCode(97 + i));
  if (letters.length) return letters;
  const numbers = labelled(body, NUMBERED, (i) => String(i + 1));
  if (numbers.length) return numbers;
  if (assumes && /^(?:yes|no)\b/i.test(assumes[1].trim()))
    return [
      { label: "yes", text: "yes" },
      { label: "no", text: "no" },
    ];
  return [];
}

/** An option label at the start of an answer: `a`, `(a)`, `1`, `yes` or `no`. */
const LEAD =
  /^\s*(?:\((?:[a-z]|\d{1,2})\)|(?:[a-z]|\d{1,2})(?=$|[,;:.)]|\s*[-–—])|(?:[Yy]es|[Nn]o)\b)/;

/**
 * A text box's value once an option button is clicked: the label at the
 * start, in place of an option label already there, with any comment after it
 * kept. `"a, but keep the flag"` with `b` gives `"b, but keep the flag"`.
 * @param {string} answer
 * @param {string} label
 */
export function withOption(answer, label) {
  // A lone letter counts as a label only in lower case, so "I think…" is a comment.
  const m = answer.match(LEAD);
  if (m) return `${label}${answer.slice(m[0].length)}`;
  const rest = answer.trim();
  return rest ? `${label}, ${rest}` : label;
}

/**
 * The answer button's text, beside a card and in its side panel: "Answer 3
 * questions", "Answer 1 question" (a yes-or-no confirm counts as one), or
 * "Answer" when the job's questions are not known.
 * @param {{ pending?: Pending | null }} job
 */
export function answerLabel(job) {
  const p = job.pending;
  if (!p) return "Answer";
  const n = p.kind === "questions" ? p.questions.length : 1;
  return `Answer ${n} ${n === 1 ? "question" : "questions"}`;
}

/**
 * The drawer's title: the job's command, capitalised, and its part ("Check
 * part 3") when the card has a part and its bundle has two or more parts (a
 * check, post or build of one part), else its bundle's title (as for every
 * draft and revise, whose card has no part of a split, or is a stand-in for
 * the bundle); the job's target when it has no card.
 * @param {{ command: string, target?: string }} job
 * @param {{ bundle: import("./work.mjs").Bundle, part: import("./work.mjs").Part | null } | null} card
 */
export function drawerTitle(job, card) {
  const command = job.command.charAt(0).toUpperCase() + job.command.slice(1);
  if (!card) return `${command} ${job.target ?? ""}`.trim();
  if (card.part && card.bundle.parts.length > 1) return `${command} part ${card.part.part}`;
  return `${command} ${bundleTitle(card.bundle)}`;
}

/**
 * The waiting job that has waited longest, which the Bundles header's "n
 * waiting on you" opens in the drawer: the smallest `waitingSince` (a
 * job with none comes last), ties broken by the earliest start. Null when no
 * job waits.
 * @template {{ state: string, startedAt: number, waitingSince?: number | null }} J
 * @param {J[]} jobs
 * @returns {J | null}
 */
export function firstWaiting(jobs) {
  const since = (/** @type {J} */ j) => j.waitingSince ?? Number.POSITIVE_INFINITY;
  const waiting = jobs
    .filter((j) => j.state === "waiting")
    .sort((a, b) => since(a) - since(b) || a.startedAt - b.startedAt);
  return waiting[0] ?? null;
}

/**
 * Why the session split the draft into several packets: the reason `zymase
 * draft` printed ("the session splits #12 into 2 packets: <reason>") before
 * asking "keep the n packets?", from the job's display items (displayItems()
 * in events.mjs). The last one printed, or "" when none was or it gave no
 * reason.
 * @param {{ kind: string, text?: string }[]} items
 */
export function splitReason(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== "out") continue;
    const match = /the session splits .+? into \d+ packets(?:: ([\s\S]*))?/.exec(item.text ?? "");
    if (match) return (match[1] ?? "").trim();
  }
  return "";
}

/**
 * The last `n` prose and tool items of a job's display items (displayItems()
 * in events.mjs): what Claude has done so far.
 * @template {{ kind: string }} I
 * @param {I[]} items
 * @param {number} [n]
 * @returns {I[]}
 */
export const recentSteps = (items, n = 10) =>
  items.filter((i) => i.kind === "text" || i.kind === "tool").slice(-n);

/**
 * How the drawer asks a waiting job's questions, by its command. Brainstorm's
 * are open questions: no option buttons, an empty answer skips one, and since
 * it asks round after round with no limit, an "End and write the idea" button
 * (`end`) sends the answers typed so far with `end: true`, after which it
 * writes the final idea. Draft's and revise's keep the draft's guess when
 * left empty, offer their choices as buttons, and have no end button.
 * @param {string} command
 * @returns {{ note: string, options: boolean, end: string | null }}
 */
export function questionsWording(command) {
  if (command === "brainstorm")
    return {
      note: "An empty answer skips the question. Brainstorm keeps asking until you end it.",
      options: false,
      end: "End and write the idea",
    };
  return { note: "An empty answer keeps the draft's guess.", options: true, end: null };
}

/**
 * Answers a waiting job: `{ answers }` for its questions, with `end: true` to
 * end the conversation with them (brainstorm then writes its final idea), or
 * `{ confirm }` for a yes-or-no one (POST /api/jobs/:id/answers).
 * @param {string} id
 * @param {{ answers: string[], end?: boolean } | { confirm: boolean }} body
 */
export const postAnswers = (id, body) =>
  api(`/api/jobs/${encodeURIComponent(id)}/answers`, { method: "POST", body });

/**
 * Stops a job (POST /api/jobs/:id/stop).
 * @param {string} id
 */
export const stopJob = (id) => api(`/api/jobs/${encodeURIComponent(id)}/stop`, { method: "POST" });
