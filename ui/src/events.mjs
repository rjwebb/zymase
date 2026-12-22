// @ts-check
/**
 * Turns a job's events (lib/ui-jobs.mjs) into the items the job view shows,
 * with no React or DOM, so vitest tests it in node (test/ui-events.test.mjs):
 *
 *   { kind: "text", text }                        the session's prose
 *   { kind: "tool", id, name, line, input, result, isError }
 *                                                 one tool call, with its result once it has one
 *   { kind: "result", cost, total, subtype }      a session turn's end: its own cost, the
 *                                                 difference from its session's previous
 *                                                 total, and the session's running total
 *   { kind: "out" | "err", text }                 a line the command printed
 *   { kind: "questions", questions, pending, answers?, stopped? }
 *   { kind: "confirm", question, fallback, pending, answer?, stopped? }
 *   { kind: "exit", code }
 *
 * A question the job is still waiting on comes last, marked pending, after the
 * newest output, where a terminal's or a chat's prompt would be; an answered
 * one stays where it was asked.
 *
 * Those items are the job view's Raw log: the session's text as prose, each
 * tool call as one line as the terminal prints it (`Bash pnpm test`), which
 * opens to its input and result, the command's own lines, each session
 * turn's cost and the exit code. Its default Steps view lists
 * steps() instead: each tool call in plain words (stepText()), thinking,
 * prose, printed lines, turn costs and the exit, each with its time since the
 * job started, from the `at` each streamed event carries.
 *
 * A `draft` event (the draft so far, while a draft or revise session writes
 * its answer) is in neither list: latestDraft() gives the newest one's
 * drafts, which the job view's Draft view shows.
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
 * A `result` event's turn cost and running total. Every result carries its
 * session's total so far, so a turn's cost is that total less the session's
 * previous total in `previous` (the whole total for its first result), which
 * this updates. A result repeating its session's total costs 0.
 * @param {Map<string, number>} previous each session's last total, by session ID
 * @param {any} ev
 */
function turnCost(previous, ev) {
  const total = Number(ev.total_cost_usd) || 0;
  const id = typeof ev.session_id === "string" ? ev.session_id : "";
  const cost = total - (previous.get(id) ?? 0);
  previous.set(id, total);
  return { cost, total };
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
  /** @type {Map<string, number>} each session's last total */
  const totals = new Map();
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
        items.push({ kind: "result", ...turnCost(totals, ev), subtype: ev.subtype });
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
 * `file` relative to `cwd` when it lies inside it ("" for `cwd` itself), else as given.
 * @param {string} file
 * @param {string} [cwd]
 */
function relativePath(file, cwd) {
  if (!cwd || typeof file !== "string") return file;
  const base = cwd.replace(/\/+$/, "");
  if (file === base) return "";
  return file.startsWith(`${base}/`) ? file.slice(base.length + 1) : file;
}

/**
 * A tool call or `thinking` block in plain words, with paths relative to the
 * session's directory `cwd`.
 * @param {{ type?: string, name?: string, input?: Record<string, any> }} block
 * @param {string} [cwd]
 */
export function stepText(block, cwd) {
  if (block.type === "thinking") return "Thinking";
  const input = block.input ?? {};
  const file = relativePath(input.file_path, cwd);
  switch (block.name) {
    case "Read":
      return `Read ${file}`;
    case "Edit":
    case "MultiEdit":
      return `Edited ${file}`;
    case "Write":
      return `Wrote ${file}`;
    case "Grep":
      return `Searched "${input.pattern}" in ${(input.path && relativePath(input.path, cwd)) || "the checkout"}`;
    case "Glob":
      return `Listed ${input.pattern}`;
    case "Bash":
      return `Ran ${String(input.command ?? "")
        .split("\n")[0]
        .trim()
        .slice(0, 200)}`;
    default:
      return toolLine({
        name: block.name ?? "",
        input: { ...input, ...(input.file_path ? { file_path: file } : {}) },
      });
  }
}

/**
 * The job view's Steps for `events` (each with its `at`, from GET
 * /api/jobs/:id/events): one step for each tool call, `thinking` block, prose
 * block, printed line, turn's cost and the exit, in order, each
 *
 *   { kind, text, at, offset, pending? }       offset = at - startedAt
 *
 * A tool step ({ kind: "tool", input, result, failed }) is pending until its
 * result arrives. Questions and confirms carry displayItems()'s fields, and a
 * pending one comes last. A `check` or `post` job runs no session, so its
 * steps are its printed lines and its exit.
 *
 * Tool steps read as `Read lib/packet.mjs`, `Edited …`, `Wrote …`,
 * `Searched "SECTION_ORDER" in lib`, `Listed <glob pattern>`, `Ran pnpm test`;
 * a turn's cost as `Session turn ended: $0.42`, the difference between its
 * session's total and that session's previous total (turnCost()), so a
 * repeated result with the same total reads `$0.00`; the exit as
 * `Exited with 0`.
 * @param {any[]} events
 * @param {{ startedAt: number }} job
 * @returns {any[]}
 */
export function steps(events, { startedAt }) {
  /** @type {any[]} */
  const out = [];
  /** @type {Map<string, any>} tool steps by their tool_use id */
  const tools = new Map();
  /** @type {any} the last question step not yet answered */
  let open = null;
  /** @type {string | undefined} */
  let cwd;
  /** @type {Map<string, number>} each session's last total */
  const totals = new Map();
  for (const e of events) {
    const at = typeof e.at === "number" ? e.at : null;
    const step = (/** @type {Record<string, any>} */ fields) => {
      const s = { ...fields, at, offset: at === null ? null : at - startedAt };
      out.push(s);
      return s;
    };
    if (e.type === "out" || e.type === "err") step({ kind: e.type, text: e.text });
    else if (e.type === "exit") step({ kind: "exit", text: `Exited with ${e.code}`, code: e.code });
    else if (e.type === "questions")
      open = step({
        kind: "questions",
        text:
          e.questions.length === 1 ? "Asked a question" : `Asked ${e.questions.length} questions`,
        questions: e.questions,
        pending: true,
      });
    else if (e.type === "confirm")
      open = step({
        kind: "confirm",
        text: e.question,
        question: e.question,
        fallback: e.fallback,
        pending: true,
      });
    else if (e.type === "answered" && open) {
      open.pending = false;
      if (e.stopped) open.stopped = true;
      else if (open.kind === "questions") open.answers = e.answers;
      else open.answer = e.confirm;
      open = null;
    } else if (e.type === "session") {
      const ev = e.event ?? {};
      if (ev.type === "system" && ev.subtype === "init" && ev.cwd) cwd = ev.cwd;
      else if (ev.type === "result") {
        const { cost, total } = turnCost(totals, ev);
        step({ kind: "result", text: `Session turn ended: $${cost.toFixed(2)}`, cost, total });
        continue;
      }
      for (const block of ev.message?.content ?? []) {
        if (ev.type === "assistant" && block.type === "text" && block.text?.trim())
          step({ kind: "text", text: block.text });
        else if (ev.type === "assistant" && block.type === "thinking")
          step({ kind: "thinking", text: stepText(block, cwd) });
        else if (block.type === "tool_use")
          tools.set(
            block.id,
            step({
              kind: "tool",
              text: stepText(block, cwd),
              input: block.input ?? {},
              result: null,
              failed: false,
              pending: true,
            }),
          );
        else if (block.type === "tool_result") {
          const s = tools.get(block.tool_use_id);
          if (s) {
            s.result = resultText(block.content);
            s.failed = Boolean(block.is_error);
            s.pending = false;
          }
        }
      }
    }
  }
  if (open) return [...out.filter((s) => s !== open), open];
  return out;
}

/**
 * The draft so far: the drafts of the last `draft` event, one for each packet
 * begun, or null when there is none yet.
 * @param {any[]} events
 * @returns {{ title: string, text: string }[] | null}
 */
export function latestDraft(events) {
  return events.findLast((e) => e?.type === "draft")?.drafts ?? null;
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
 * The Jobs dropdown's order: jobs waiting for an answer, then running ones,
 * then finished ones, newest first within each.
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
