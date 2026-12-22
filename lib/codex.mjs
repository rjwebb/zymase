// @ts-check
/**
 * One headless Codex turn (`codex exec`) for `zymase draft` and `revise`
 * (lib/packet-command.mjs) and `zymase build` (lib/build.mjs) given
 * `--runner codex`. It stands beside
 * runSession() in lib/session.mjs, which runs `claude`: `runCodexSession`
 * translates Codex's JSONL events into the shape of Claude Code's stream-json
 * and resolves with a Claude-shaped `result` event, so its callers and the
 * web app's job view read one event format.
 *
 * Codex's plain sandbox modes let a session's commands read any file the
 * operator can, so zymase runs Codex only under a permission profile
 * (`permissionProfile`) that blocks reads of the operator's credentials and
 * the checkout's local secrets. Profiles are a beta feature that an older
 * Codex may silently ignore, so each turn first checks `codex --version`
 * against `MIN_CODEX_VERSION`. Codex itself still reads ~/.codex, where its
 * login is: the profile binds only the commands it runs.
 */
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExitError } from "./io.mjs";
import { printToolCalls, runChild } from "./session.mjs";

/** The oldest Codex zymase runs: the version its permission profile was confirmed with. */
export const MIN_CODEX_VERSION = "0.179.0";

/** The longest `codex --version` may take, in milliseconds. */
const VERSION_TIMEOUT_MS = 60_000;

/** A string as a TOML basic string: JSON's escapes are all valid TOML. @param {string} s */
const toml = (s) => JSON.stringify(s);

const GLOB_CHARS = /[*?[\]{}]/;

/**
 * The profile's entries that deny one path of `denyRead`. A plain path covers
 * everything under it. A glob names only what it matches, so it is given a
 * second time with everything under each match (a `**\/secrets` directory),
 * and one whose only wildcard is a `**` directory also by the plain path it
 * matches with no directory between (`/repo/.env` for `/repo/**\/.env`).
 * @param {string} p
 */
function deniedPaths(p) {
  if (!GLOB_CHARS.test(p)) return [p];
  const top = p.replaceAll("/**/", "/");
  return [
    p,
    ...(p.endsWith("/**") ? [] : [`${p}/**`]),
    ...(top !== p && !GLOB_CHARS.test(top) ? [top] : []),
  ];
}

/**
 * The `-c` arguments that define the permission profile `zymase` and make it
 * the session's: commands may read everything but `denyRead`, and write
 * nothing (`read-only`) or in the working directory and the temporary
 * directory (`workspace-write`). Neither opens the network. The table goes as
 * one inline TOML value, since Codex splits a `-c` key at its dots and a path
 * holds some. Throws when `denyRead` is empty or names a path that is not
 * absolute, so no session runs with the operator's credentials readable.
 * @param {{ sandbox: "read-only" | "workspace-write", denyRead: string[] }} profile
 * @returns {string[]}
 */
export function permissionProfile({ sandbox, denyRead }) {
  if (!Array.isArray(denyRead) || !denyRead.length)
    throw new Error("a Codex session needs denyRead, the paths its commands may not read");
  const relative = denyRead.find((p) => !path.isAbsolute(p));
  if (relative !== undefined) throw new Error(`denyRead holds ${relative}, not an absolute path`);
  if (sandbox !== "read-only" && sandbox !== "workspace-write")
    throw new Error(`${sandbox} is not a sandbox a Codex session may run in`);
  /** Path to access, in a Map because TOML refuses a repeated key. @type {Map<string, string>} */
  const access = new Map([[":root", "read"]]);
  if (sandbox === "workspace-write") {
    access.set(":workspace_roots", "write");
    access.set(realpathSync(tmpdir()), "write");
  }
  for (const p of denyRead.flatMap(deniedPaths)) access.set(p, "deny");
  const table = [...access].map(([p, a]) => `${toml(p)}=${toml(a)}`).join(",");
  return [
    "-c",
    `default_permissions=${toml("zymase")}`,
    "-c",
    `permissions.zymase.filesystem={${table}}`,
  ];
}

/**
 * A copy of a JSON Schema as OpenAI's structured outputs need it: every
 * object, at any depth, lists all its properties in `required` and has
 * `additionalProperties: false`, and each property that was optional also
 * allows null, which `withoutNulls` takes out of the answer again.
 * @param {any} schema
 * @returns {any}
 */
export function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!schema || typeof schema !== "object") return schema;
  const { properties, ...rest } = schema;
  /** @type {Record<string, any>} */
  const out = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, strictSchema(v)]));
  if (!properties) return out;
  const required = new Set(schema.required ?? []);
  out.properties = Object.fromEntries(
    Object.entries(properties).map(([name, property]) => {
      const strict = strictSchema(property);
      return [name, required.has(name) ? strict : { anyOf: [strict, { type: "null" }] }];
    }),
  );
  out.required = Object.keys(properties);
  out.additionalProperties = false;
  return out;
}

/**
 * `value` without the properties that are null, at any depth.
 * @param {any} value
 * @returns {any}
 */
function withoutNulls(value) {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v)]),
  );
}

/**
 * Whether what `codex --version` printed names MIN_CODEX_VERSION or later. A
 * pre-release of that version is older than it.
 * @param {string} printed
 */
function recentEnough(printed) {
  const m = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(-\S+)?/.exec(printed);
  if (!m) return false;
  const min = MIN_CODEX_VERSION.split(".").map(Number);
  for (const [i, least] of min.entries()) {
    const part = Number(m[i + 1]);
    if (part !== least) return part > least;
  }
  return !m[4];
}

/**
 * A function that translates one Codex event at a time into Claude Code's
 * stream-json events: none for an event or item type it does not know. What
 * Codex reports as an error is printed through `err`; a plain `error` is only
 * printed, since Codex may retry.
 * @param {{ cwd: string, model?: string, resumeId?: string, err: (text: string) => void }} turn
 * @returns {(event: any) => any[]}
 */
function translator({ cwd, model, resumeId, err }) {
  const startedAt = Date.now();
  let sessionId = resumeId;
  let lastText = "";
  /** The commands whose start was seen, by item ID. @type {Set<string>} */
  const running = new Set();

  const said = (/** @type {any} */ block) => ({
    type: "assistant",
    session_id: sessionId,
    message: { role: "assistant", content: [block] },
  });
  const call = (
    /** @type {string} */ id,
    /** @type {string} */ name,
    /** @type {Record<string, string>} */ input,
  ) => said({ type: "tool_use", id, name, input });
  const done = (
    /** @type {string} */ id,
    /** @type {string} */ content,
    /** @type {boolean} */ isError,
  ) => ({
    type: "user",
    session_id: sessionId,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
    },
  });
  const ended = (/** @type {Record<string, any>} */ fields) => ({
    type: "result",
    runner: "codex",
    session_id: sessionId,
    duration_ms: Date.now() - startedAt,
    ...fields,
  });

  /** @param {any} item */
  function completed(item) {
    switch (item?.type) {
      case "agent_message":
        lastText = item.text ?? "";
        return [said({ type: "text", text: lastText })];
      case "reasoning":
        return [said({ type: "thinking", thinking: item.text ?? "" })];
      case "command_execution":
        return [
          ...(running.delete(item.id) ? [] : [call(item.id, "Bash", { command: item.command })]),
          done(item.id, item.aggregated_output ?? "", item.exit_code !== 0),
        ];
      case "file_change":
        return (item.changes ?? []).flatMap(
          (/** @type {any} */ change, /** @type {number} */ i) => [
            call(`${item.id}-${i}`, "Edit", { file_path: change.path }),
            done(`${item.id}-${i}`, change.kind ?? "", item.status === "failed"),
          ],
        );
      default:
        return [];
    }
  }

  return (event) => {
    switch (event.type) {
      case "thread.started":
        sessionId = event.thread_id;
        return [
          {
            type: "system",
            subtype: "init",
            session_id: sessionId,
            cwd,
            ...(model ? { model } : {}),
          },
        ];
      case "item.started":
        if (event.item?.type !== "command_execution") return [];
        running.add(event.item.id);
        return [call(event.item.id, "Bash", { command: event.item.command })];
      case "item.completed":
        return completed(event.item);
      case "turn.completed": {
        /** @type {{ structured_output?: any }} */
        const structured = {};
        try {
          structured.structured_output = withoutNulls(JSON.parse(lastText));
        } catch {
          // an answer that is not JSON
        }
        // No total_cost_usd: Codex reports tokens and no price.
        return [ended({ subtype: "success", result: lastText, ...structured, usage: event.usage })];
      }
      case "turn.failed":
        err(event.error?.message ?? "the codex turn failed");
        return [ended({ subtype: "error", is_error: true })];
      case "error":
        err(event.message ?? "codex reported an error");
        return [];
      default:
        return [];
    }
  };
}

/**
 * Runs one Codex turn in `cwd` and resolves with its translated `result`
 * event, or null when the turn never ended. Each line Codex writes goes to
 * `log`, followed by the events it translates to, which also go to `onEvent`;
 * each tool call and the child's stderr are printed through `err`.
 *
 * A new session gets `rules`, a blank line and `prompt` on stdin; a turn that
 * resumes `resumeId` gets `prompt` alone, since the session holds the rules.
 * Both run under `permissionProfile({ sandbox, denyRead })`, which also
 * denies what a path of `denyRead` that is a symbolic link leads to. `schema`
 * is the answer's JSON Schema, written (as `strictSchema` makes it) to a
 * temporary file that is removed when the turn ends, however it ends.
 *
 * Timeouts, `signal` and a `codex` that cannot be started work as in
 * runSession(). A `codex` older than MIN_CODEX_VERSION, or whose version
 * cannot be read, rejects with ExitError(1) and starts no session.
 * @param {{
 *   rules: string,
 *   schema: any,
 *   sandbox: "read-only" | "workspace-write",
 *   denyRead: string[],
 *   model?: string,
 *   effort?: string,
 *   images?: string[],
 *   prompt: string,
 *   cwd: string,
 *   log: string,
 *   resumeId?: string,
 *   timeoutMs?: number,
 *   onEvent?: (event: any) => void,
 *   err?: (text: string) => void,
 *   signal?: AbortSignal,
 * }} turn
 * @returns {Promise<any>}
 */
export async function runCodexSession({
  rules,
  schema,
  sandbox,
  denyRead,
  model,
  effort,
  images = [],
  prompt,
  cwd,
  log,
  resumeId,
  timeoutMs,
  onEvent = () => {},
  err = (text) => console.error(text),
  signal,
}) {
  const profile = permissionProfile({ sandbox, denyRead: (denyRead ?? []).flatMap(withTarget) });

  /** @type {string[]} */
  const version = [];
  await runChild({
    command: "codex",
    args: ["--version"],
    cwd,
    timeoutMs: VERSION_TIMEOUT_MS,
    err,
    signal,
    onLine: (line) => {
      if (line.trim()) version.push(line.trim());
    },
  });
  const printed = version.join(" ");
  if (!recentEnough(printed)) {
    err(
      `codex --version printed ${printed || "nothing"}; zymase needs codex-cli ${MIN_CODEX_VERSION} or later, whose permission profiles keep a session from reading your credentials`,
    );
    throw new ExitError(1);
  }

  const scratch = mkdtempSync(path.join(tmpdir(), "zymase-codex-schema-"));
  try {
    const schemaFile = path.join(scratch, "schema.json");
    writeFileSync(schemaFile, JSON.stringify(strictSchema(schema)));
    const args = [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      // --image takes several values, so it sits before another option.
      ...(images.length ? ["--image", ...images] : []),
      ...profile,
      "-c",
      `approval_policy=${toml("never")}`,
      "-c",
      `web_search=${toml("disabled")}`,
      "--output-schema",
      schemaFile,
      ...(model ? ["--model", model] : []),
      ...(effort ? ["-c", `model_reasoning_effort=${toml(effort)}`] : []),
      ...(resumeId ? ["resume", resumeId] : []),
      "-",
    ];
    const translate = translator({ cwd, model, resumeId, err });
    /** @type {any} */
    let result = null;
    await runChild({
      command: "codex",
      args,
      input: resumeId ? prompt : `${rules}\n\n${prompt}`,
      cwd,
      timeoutMs,
      err,
      signal,
      onLine: (line) => {
        if (!line.trim()) return;
        appendFileSync(log, `${line}\n`);
        try {
          for (const event of translate(JSON.parse(line))) {
            appendFileSync(log, `${JSON.stringify(event)}\n`);
            if (event.type === "result") result = event;
            onEvent(event);
            printToolCalls(event, err);
          }
        } catch {
          // a partial or non-JSON line, or an event of an unexpected shape; it is in the log
        }
      },
    });
    return result;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A path and, when it is a symbolic link or lies under one (dotfiles kept in
 * a repository, say), the path it leads to, since a sandbox may check either.
 * @param {string} p
 */
function withTarget(p) {
  try {
    const target = realpathSync(p);
    return target === p ? [p] : [p, target];
  } catch {
    return [p]; // a glob, or nothing there
  }
}
