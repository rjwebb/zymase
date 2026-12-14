// @ts-check
/**
 * The I/O a command (`packetCommand()` in lib/packet-command.mjs, `build()` in
 * lib/build.mjs) talks through, so that it can run at a terminal or inside
 * `zymase ui` (lib/ui-jobs.mjs) with the same code:
 *
 *   out(text)                   one line of output (console.log at a terminal)
 *   err(text)                   one line of progress or error (console.error)
 *   ask(questions, { intro })   asks each question; resolves with { q, a } per question,
 *                               an empty `a` keeping the draft's guess (for brainstorm,
 *                               skipping the question). `intro` is the line shown before
 *                               the questions (optional; draft's line by default). The
 *                               array carries `ended: true` when input ended (Ctrl-D at
 *                               the terminal), which brainstorm reads as the owner ending
 *                               the conversation
 *   confirm(question, fallback) a yes-or-no question; an empty answer takes `fallback`
 *   interactive                 whether ask and confirm can be answered at all
 *   onEvent(event)              each stream-json event a session writes, as it arrives
 *   close()                     releases what ask and confirm opened (optional)
 *   signal                      aborted to stop the command (optional): a running session
 *                               or check is killed and the command ends with STOPPED_EXIT
 *   job                         the ID of the `zymase ui` job running the command (optional):
 *                               set by the job registry, absent at the terminal. The
 *                               action log (lib/log.mjs) records an action with it as
 *                               `via: "ui"` and its `job`, and without it as `via: "cli"`
 *
 * A command returns its exit code rather than exiting the process; a helper
 * nested inside one throws an ExitError, which the command catches.
 */
import { createInterface } from "node:readline/promises";

/**
 * @typedef {{
 *   out: (text: string) => void,
 *   err: (text: string) => void,
 *   ask: (questions: string[], options?: { intro?: string }) => Promise<Answers>,
 *   confirm: (question: string, fallback: boolean) => Promise<boolean>,
 *   interactive: boolean,
 *   onEvent: (event: any) => void,
 *   close?: () => void,
 *   signal?: AbortSignal,
 *   job?: string,
 * }} Io
 */

/**
 * What `ask` resolves with: one `{ q, a }` per question, in order, with
 * `ended: true` when input ended before every question was answered.
 * @typedef {{ q: string, a: string }[] & { ended?: boolean }} Answers
 */

/** The intro line `ask` shows before draft's and revise's questions. */
export const DRAFT_ASK_INTRO =
  "questions for you (Enter keeps the draft's guess, Ctrl-D skips the rest):";

/** The exit code of a command stopped through its I/O's signal, as for Ctrl-C. */
export const STOPPED_EXIT = 130;

/** Ends a command with an exit code from inside a nested helper. */
export class ExitError extends Error {
  /** @param {number} code */
  constructor(code) {
    super(`exit ${code}`);
    this.name = "ExitError";
    this.code = code;
  }
}

/**
 * The exit code an ExitError carries; any other error is thrown again.
 * @param {unknown} e
 */
export function exitCodeOf(e) {
  if (e instanceof ExitError) return e.code;
  throw e;
}

/**
 * The terminal's I/O: stdout and stderr, and questions asked on stdin.
 * @returns {Io}
 */
export function terminalIo() {
  /** @type {import("node:readline/promises").Interface | null} */
  let rl = null;
  /** @type {AsyncIterator<string> | null} */
  let lines = null;
  /** The next line typed at the terminal, or null when input has ended (Ctrl-D). */
  async function nextLine() {
    if (!rl) {
      rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
      lines = rl[Symbol.asyncIterator]();
    }
    const line = await /** @type {AsyncIterator<string>} */ (lines).next();
    return line.done ? null : String(line.value).trim();
  }

  return {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    /**
     * Asks each question at the terminal after the intro line (draft's by
     * default); an empty answer keeps the draft's guess, and so does every
     * question left when input ends (Ctrl-D), which also sets `ended`.
     */
    async ask(questions, { intro = DRAFT_ASK_INTRO } = {}) {
      console.log(`\n${intro}`);
      /** @type {Answers} */
      const answers = [];
      let ended = false;
      for (const [i, q] of questions.entries()) {
        let a = "";
        if (!ended) {
          process.stdout.write(`\n${i + 1}/${questions.length} ${q}\n> `);
          const line = await nextLine();
          ended = line === null;
          a = line ?? "";
        }
        answers.push({ q, a });
      }
      if (ended) answers.ended = true;
      return answers;
    },
    /**
     * Asks a yes-or-no question at the terminal; an empty answer, or the end of
     * input, takes `fallback`.
     */
    async confirm(question, fallback) {
      process.stdout.write(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `);
      const line = await nextLine();
      if (!line) return fallback;
      return /^y(es)?$/i.test(line);
    },
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    onEvent: () => {},
    close() {
      rl?.close();
    },
  };
}
