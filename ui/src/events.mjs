// @ts-check
/**
 * Turns a job's events (lib/ui-jobs.mjs) into the items the job view shows,
 * with no React or DOM, so vitest tests it in node (test/ui-events.test.mjs):
 *
 *   { kind: "text", text }                        the session's prose
 *   { kind: "tool", id, name, line, input, result, isError }
 *                                                 one tool call, with its result once it has one
 *   { kind: "result", cost, subtype }             a session turn's end, and its cost
 *   { kind: "out" | "err", text }                 a line the command printed
 *   { kind: "questions", questions, pending, answers?, stopped? }
 *   { kind: "confirm", question, fallback, pending, answer?, stopped? }
 *   { kind: "exit", code }
 *
 * A question the job is still waiting on comes last, marked pending, after the
 * newest output, where a terminal's or a chat's prompt would be; an answered
 * one stays where it was asked.
 *
 * The job view's log scrolls like a terminal: isAtBottom() says whether its
 * pane is scrolled to (near) the end, so it follows new output, and
 * jumpLabel() is the text of the button that takes you back there, counting
 * the display items that arrived since you scrolled up and naming a waiting
 * question.
 */

/**
 * A tool call as the terminal prints it (runSession() in lib/session.mjs):
 * its name, then its command, file or pattern.
 * @param {{ name: string, input?: Record<string, any> }} block
 */
export function toolLine(block) {
  const detail = block.input?.command ?? block.input?.file_path ?? block.input?.pattern ?? "";
  return `${block.name} ${detail}`.trim().slice(0, 200);
}

/**
 * A tool result's content as text.
 * @param {any} content
 */
function resultText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text : `[${c?.type}]`))
      .join("\n");
  return content == null ? "" : JSON.stringify(content);
}

/**
 * The job view's items for `events`.
 * @param {any[]} events
 * @returns {any[]}
 */
export function displayItems(events) {
  /** @type {any[]} */
  const items = [];
  /** @type {Map<string, any>} tool items by their tool_use id */
  const tools = new Map();
  /** @type {any} the last question item not yet answered */
  let open = null;
  for (const e of events) {
    if (e.type === "out" || e.type === "err") items.push({ kind: e.type, text: e.text });
    else if (e.type === "exit") items.push({ kind: "exit", code: e.code });
    else if (e.type === "questions") {
      open = { kind: "questions", questions: e.questions, pending: true };
      items.push(open);
    } else if (e.type === "confirm") {
      open = { kind: "confirm", question: e.question, fallback: e.fallback, pending: true };
      items.push(open);
    } else if (e.type === "answered" && open) {
      open.pending = false;
      if (e.stopped) open.stopped = true;
      else if (open.kind === "questions") open.answers = e.answers;
      else open.answer = e.confirm;
      open = null;
    } else if (e.type === "session") {
      const ev = e.event ?? {};
      if (ev.type === "result") {
        items.push({ kind: "result", cost: Number(ev.total_cost_usd) || 0, subtype: ev.subtype });
        continue;
      }
      for (const block of ev.message?.content ?? []) {
        if (ev.type === "assistant" && block.type === "text" && block.text?.trim())
          items.push({ kind: "text", text: block.text });
        else if (block.type === "tool_use") {
          const item = {
            kind: "tool",
            id: block.id,
            name: block.name,
            line: toolLine(block),
            input: block.input ?? {},
            result: null,
            isError: false,
          };
          tools.set(block.id, item);
          items.push(item);
        } else if (block.type === "tool_result") {
          const item = tools.get(block.tool_use_id);
          if (item) {
            item.result = resultText(block.content);
            item.isError = Boolean(block.is_error);
          }
        }
      }
    }
  }
  if (open) return [...items.filter((i) => i !== open), open];
  return items;
}

/**
 * Whether a scroll pane is at its end, within `slack` pixels, or its content
 * is shorter than the pane.
 * @param {{ scrollTop: number, scrollHeight: number, clientHeight: number }} pane
 * @param {number} [slack]
 */
export function isAtBottom({ scrollTop, scrollHeight, clientHeight }, slack = 24) {
  return scrollHeight - clientHeight - scrollTop <= slack;
}

/**
 * The jump-to-latest button's text: `unseen` counts display items (a line,
 * prose block, tool call, cost, exit or question each count as one), and
 * `waiting` names a question the job is waiting on.
 * @param {number} unseen
 * @param {boolean} [waiting]
 */
export function jumpLabel(unseen, waiting = false) {
  const base = waiting ? "Jump to latest: a question is waiting" : "Jump to latest";
  if (unseen <= 0) return base;
  return `${base} (${unseen} new ${unseen === 1 ? "line" : "lines"})`;
}

const ORDER = { waiting: 0, running: 1, done: 2 };

/**
 * The sidebar's order: jobs waiting for an answer, then running ones, then
 * finished ones, newest first within each.
 * @template {{ state: string, startedAt: number }} J
 * @param {J[]} jobs
 * @returns {J[]}
 */
export function sortJobs(jobs) {
  return [...jobs].sort(
    (a, b) =>
      (ORDER[/** @type {keyof typeof ORDER} */ (a.state)] ?? 3) -
        (ORDER[/** @type {keyof typeof ORDER} */ (b.state)] ?? 3) || b.startedAt - a.startedAt,
  );
}
