// @ts-check
/**
 * The I/O a command (`packetCommand()` in lib/packet-command.mjs, `build()` in
 * lib/build.mjs) talks through, so that it can run at a terminal or inside
 * `zymase ui` (lib/ui-jobs.mjs) with the same code:
 *
 *   out(text)                   one line of output (console.log at a terminal)
 *   err(text)                   one line of progress or error (console.error)
 *   ask(questions)              asks each question under DRAFT_ASK_INTRO; resolves with
 *                               { q, a } per question, an empty `a` keeping the draft's
 *                               guess. Ctrl-D at the terminal skips the rest, leaving
 *                               their answers empty
 *   confirm(question, fallback) a yes-or-no question; an empty answer takes `fallback`
 *   interactive                 whether ask and confirm can be answered at all
 *   onEvent(event)              each stream-json event a session writes, as it arrives
 *   onDraft(drafts)             the draft so far while a draft or revise session writes its
 *                               answer, a { title, text } (Markdown) per packet begun
 *                               (optional; absent at the terminal)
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
 *   ask: (questions: string[]) => Promise<Answers>,
 *   confirm: (question: string, fallback: boolean) => Promise<boolean>,
 *   interactive: boolean,
 *   onEvent: (event: any) => void,
 *   onDraft?: (drafts: { title: string, text: string }[]) => void,
 *   close?: () => void,
 *   signal?: AbortSignal,
 *   job?: string,
 * }} Io
 */

/**
 * What `ask` resolves with: one `{ q, a }` per question, in order.
 * @typedef {{ q: string, a: string }[]} Answers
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
     * Asks each question at the terminal after DRAFT_ASK_INTRO; an empty
     * answer keeps the draft's guess, and so does every question left when
     * input stops (Ctrl-D).
     */
    async ask(questions) {
      console.log(`\n${DRAFT_ASK_INTRO}`);
      /** @type {Answers} */
      const answers = [];
      let done = false;
      for (const [i, q] of questions.entries()) {
        let a = "";
        if (!done) {
          process.stdout.write(`\n${i + 1}/${questions.length} ${q}\n> `);
          const line = await nextLine();
          done = line === null;
          a = line ?? "";
        }
        answers.push({ q, a });
      }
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
