// @ts-check
/**
 * Each subcommand's options as the Work screen offers them, matching the
 * options and defaults lib/ui-jobs.mjs accepts (and `zymase <subcommand>
 * --help` lists). A field's `more` puts it under the form's "Options", so the
 * common case stays one click.
 */

/**
 * @typedef {"draft" | "revise" | "check" | "post" | "build"} Command
 * @typedef {{ name: string, label: string, kind: "bool" | "text", value: string | boolean, more?: boolean }} Field
 * @typedef {{ again?: boolean, run?: boolean, of?: number }} Context
 *   again: draft over an existing draft (sends force); run: an earlier run of
 *   the part's issue left a record, worktree or branch; of: how many parts the
 *   part's split has.
 */

/** @type {Record<Command, Field[]>} */
export const FIELDS = {
  draft: [
    { name: "ask", label: "ask the questions here", kind: "bool", value: true },
    { name: "force", label: "overwrite an existing draft", kind: "bool", value: false },
    { name: "model", label: "model", kind: "text", value: "", more: true },
    { name: "budget", label: "budget (USD, per round)", kind: "text", value: "2", more: true },
  ],
  revise: [
    { name: "ask", label: "ask the questions here", kind: "bool", value: true },
    { name: "model", label: "model", kind: "text", value: "", more: true },
    { name: "budget", label: "budget (USD, per round)", kind: "text", value: "2", more: true },
  ],
  check: [],
  post: [
    { name: "yes", label: "post every part of a split without asking", kind: "bool", value: false },
  ],
  build: [
    {
      name: "post",
      label: "post: push and open the draft PR, or comment on the issue",
      kind: "bool",
      value: true,
    },
    {
      name: "dryRun",
      label: "dry run: check the packet and print the prompt; run nothing",
      kind: "bool",
      value: false,
    },
    {
      name: "force",
      label: "force: remove the earlier run's worktree and branch first",
      kind: "bool",
      value: false,
    },
    { name: "model", label: "model", kind: "text", value: "", more: true },
    { name: "budget", label: "budget (USD, across the run)", kind: "text", value: "5", more: true },
    {
      name: "repairs",
      label: "repair rounds after failed checks",
      kind: "text",
      value: "1",
      more: true,
    },
  ],
};

/**
 * The fields Work shows for `command` here: draft's force never (Draft again
 * sends it), build's force only on a part with a run, and post's yes only on a
 * part of a split.
 * @param {Command} command
 * @param {Context} [context]
 * @returns {Field[]}
 */
export function workFields(command, context = {}) {
  return FIELDS[command].filter((f) => {
    if (command === "draft" && f.name === "force") return false;
    if (command === "build" && f.name === "force") return Boolean(context.run);
    if (command === "post" && f.name === "yes") return (context.of ?? 1) > 1;
    return true;
  });
}

/**
 * The fields' starting values, by name.
 * @param {Field[]} fields
 * @returns {Record<string, string | boolean>}
 */
export const initialValues = (fields) => Object.fromEntries(fields.map((f) => [f.name, f.value]));

/**
 * The `opts` to send for the form's values: only the fields shown here, with
 * an empty model dropped (the server's default) and budget and repairs left
 * as strings for the server to check; Draft again adds force.
 * @param {Command} command
 * @param {Record<string, string | boolean>} values
 * @param {Context} [context]
 * @returns {Record<string, string | boolean>}
 */
export function jobOpts(command, values, context = {}) {
  /** @type {Record<string, string | boolean>} */
  const opts = {};
  for (const f of workFields(command, context)) {
    const value = values[f.name] ?? f.value;
    if (f.name === "model" && String(value).trim() === "") continue;
    opts[f.name] = value;
  }
  if (command === "draft") opts.force = Boolean(context.again);
  return opts;
}
