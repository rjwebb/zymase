// @ts-check
/**
 * Each subcommand's options as the Bundles board's confirm dialog and a
 * bundle's view offer them, matching the
 * options and defaults lib/ui-jobs.mjs accepts (and `zymase <subcommand>
 * --help` lists). A field's `more` puts it under the form's "Options", so the
 * common case stays one click.
 */

/**
 * @typedef {"draft" | "revise" | "check" | "post" | "build"} Command
 * @typedef {{ value: string, label: string }} Choice
 * @typedef {{ name: string, label: string, kind: "bool" | "text" | "select", value: string | boolean, choices?: Choice[], more?: boolean }} Field
 *   choices: a select's options, in order.
 * @typedef {{ again?: boolean, run?: boolean }} Context
 *   again: draft over an existing draft (sends force); run: an earlier run of
 *   the packet's issue left a record, worktree or branch.
 */

/**
 * The runner field's choices: which CLI runs the session, as `--runner` and
 * the server take it.
 * @type {Choice[]}
 */
export const RUNNERS = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
];

/**
 * The model field's choices for Claude Code (shownFields puts CODEX_MODELS in
 * their place for Codex): the claude CLI's model aliases, and "" for the
 * CLI's default model (jobOpts sends no model for it). `--model` at the
 * terminal still takes a full model name, and the server accepts any.
 * @type {Choice[]}
 */
export const MODELS = [
  { value: "", label: "default model" },
  { value: "fable", label: "fable" },
  { value: "opus", label: "opus" },
  { value: "sonnet", label: "sonnet" },
  { value: "haiku", label: "haiku" },
];

/**
 * The model field's choices for Codex: only "", for Codex's default model
 * (jobOpts sends no model for it). `--model` at the terminal takes any Codex
 * model name; names can be added to this list later.
 * @type {Choice[]}
 */
export const CODEX_MODELS = [{ value: "", label: "default model" }];

/**
 * The effort field's choices, the same for both runners: the claude CLI's
 * effort levels, which `--effort` and the server take and no others, and ""
 * for the runner's default effort (jobOpts sends no effort for it).
 * @type {Choice[]}
 */
export const EFFORTS = [
  { value: "", label: "default effort" },
  { value: "low", label: "low" },
  { value: "medium", label: "medium" },
  { value: "high", label: "high" },
  { value: "xhigh", label: "xhigh" },
  { value: "max", label: "max" },
];

/** @type {Field} */
const runnerField = {
  name: "runner",
  label: "runner",
  kind: "select",
  value: "claude",
  choices: RUNNERS,
  more: true,
};

/** @type {Field} */
const effortField = {
  name: "effort",
  label: "effort",
  kind: "select",
  value: "",
  choices: EFFORTS,
  more: true,
};

/**
 * Each command's fields, with the CLI's defaults, but for draft's and
 * revise's post, which is on here (the CLI's is off): every draft and revise
 * the board starts posts its draft when it is done (`--post`), so a drafted
 * packet lands in Ready to Build and its issue shows the latest revision.
 * Draft's and revise's "ask the questions here" off sends `--no-ask`: the
 * questions are printed instead, as at the terminal. The runner starts on
 * Claude Code, but the revise form starts it on the draft's own (ReviseForm
 * in Work.jsx). The model choices and the budget here are Claude Code's:
 * shownFields gives the fields for the runner chosen.
 * @type {Record<Command, Field[]>}
 */
export const FIELDS = {
  draft: [
    { name: "ask", label: "ask the questions here", kind: "bool", value: true },
    {
      name: "post",
      label: "post: open an issue labelled factory from each packet drafted when it is done",
      kind: "bool",
      value: true,
    },
    { name: "force", label: "overwrite an existing draft", kind: "bool", value: false },
    runnerField,
    { name: "model", label: "model", kind: "select", value: "", choices: MODELS, more: true },
    effortField,
    { name: "budget", label: "budget (USD, per round)", kind: "text", value: "10", more: true },
  ],
  revise: [
    { name: "ask", label: "ask the questions here", kind: "bool", value: true },
    {
      name: "post",
      label: "post: update the draft's issue on GitHub (or open it) when it is done",
      kind: "bool",
      value: true,
    },
    runnerField,
    { name: "model", label: "model", kind: "select", value: "", choices: MODELS, more: true },
    effortField,
    { name: "budget", label: "budget (USD, per round)", kind: "text", value: "10", more: true },
  ],
  check: [],
  // Post asks nothing, so it has no fields here.
  post: [],
  build: [
    {
      name: "post",
      label: "post: push and open the PR (a draft unless PR_READY), or comment on the issue",
      kind: "bool",
      value: true,
    },
    {
      name: "force",
      label: "force: remove the earlier run's worktree and branch first",
      kind: "bool",
      value: false,
    },
    runnerField,
    { name: "model", label: "model", kind: "select", value: "", choices: MODELS, more: true },
    effortField,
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
 * sends it) and build's force only on a packet with a run (or a worktree or
 * branch one left). Post has none, so its `opts` (jobOpts) are `{}`.
 * @param {Command} command
 * @param {Context} [context]
 * @returns {Field[]}
 */
export function workFields(command, context = {}) {
  return FIELDS[command].filter((f) => {
    if (command === "draft" && f.name === "force") return false;
    if (command === "build" && f.name === "force") return Boolean(context.run);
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
 * `fields` as a form shows them for its values: for Codex, the model field
 * offers CODEX_MODELS and the budget field is left out, since Codex has no
 * spending cap; otherwise unchanged.
 * @param {Field[]} fields
 * @param {Record<string, string | boolean>} values
 * @returns {Field[]}
 */
export function shownFields(fields, values) {
  if (values.runner !== "codex") return fields;
  return fields
    .filter((f) => f.name !== "budget")
    .map((f) => (f.name === "model" ? { ...f, choices: CODEX_MODELS } : f));
}

/**
 * The form's values with `name` set to `value`. A change of runner resets the
 * model to the default, so a Claude alias is never sent to Codex.
 * @param {Record<string, string | boolean>} values
 * @param {string} name
 * @param {string | boolean} value
 * @returns {Record<string, string | boolean>}
 */
export function withValue(values, name, value) {
  const next = { ...values, [name]: value };
  if (name === "runner" && value !== values.runner) next.model = "";
  return next;
}

/**
 * The `opts` to send for the form's values: only the fields shown here (so no
 * budget for Codex), with an empty model or effort dropped (the runner's
 * default), a switch (bool) the values leave out not sent (the server's
 * default, as the CLI's: post off for draft and revise), a text or select
 * field left out sent with its starting value, and budget and repairs left as
 * strings for the server to check; Draft again adds force. The runner is sent
 * only when the values hold it, and for draft and build only when it is not
 * claude, their default; revise's default depends on the draft.
 * @param {Command} command
 * @param {Record<string, string | boolean>} values
 * @param {Context} [context]
 * @returns {Record<string, string | boolean>}
 */
export function jobOpts(command, values, context = {}) {
  /** @type {Record<string, string | boolean>} */
  const opts = {};
  for (const f of shownFields(workFields(command, context), values)) {
    if (f.name === "runner") {
      const { runner } = values;
      if (runner !== undefined && (command === "revise" || runner !== "claude"))
        opts.runner = runner;
      continue;
    }
    // A switch the values leave out is not sent, so the server's (the CLI's) default applies.
    if (f.kind === "bool" && values[f.name] === undefined) continue;
    const value = values[f.name] ?? f.value;
    if ((f.name === "model" || f.name === "effort") && String(value).trim() === "") continue;
    opts[f.name] = value;
  }
  if (command === "draft") opts.force = Boolean(context.again);
  return opts;
}
