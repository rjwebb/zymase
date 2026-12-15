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
 * @typedef {{ again?: boolean, run?: boolean, of?: number }} Context
 *   again: draft over an existing draft (sends force); run: an earlier run of
 *   the part's issue left a record, worktree or branch; of: how many parts the
 *   part's split has.
 */

/**
 * The model field's choices: the claude CLI's model aliases, and "" for the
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
 * The effort field's choices: the claude CLI's effort levels, which `--effort`
 * and the server take and no others, and "" for claude's default effort
 * (jobOpts sends no effort for it).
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
 * questions are printed instead, as at the terminal.
 * @type {Record<Command, Field[]>}
 */
export const FIELDS = {
  draft: [
    { name: "ask", label: "ask the questions here", kind: "bool", value: true },
    {
      name: "post",
      label:
        "post: open an issue labelled factory from the draft (every part of a split) when it is done",
      kind: "bool",
      value: true,
    },
    { name: "force", label: "overwrite an existing draft", kind: "bool", value: false },
    { name: "model", label: "model", kind: "select", value: "", choices: MODELS, more: true },
    effortField,
    { name: "budget", label: "budget (USD, per round)", kind: "text", value: "10", more: true },
  ],
  revise: [
    { name: "ask", label: "ask the questions here", kind: "bool", value: true },
    {
      name: "post",
      label: "post: update the draft's issues on GitHub (or open them) when it is done",
      kind: "bool",
      value: true,
    },
    { name: "model", label: "model", kind: "select", value: "", choices: MODELS, more: true },
    effortField,
    { name: "budget", label: "budget (USD, per round)", kind: "text", value: "10", more: true },
  ],
  check: [],
  post: [
    { name: "yes", label: "post every part of a split without asking", kind: "bool", value: false },
  ],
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
 * sends it), build's force only on a part with a run (or a worktree or branch
 * one left), and post's yes only on a part of a split (`of` > 1; a card's
 * post of one part of a split passes `of: 1`, as it posts that part alone).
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
 * an empty model or effort dropped (claude's default), a switch (bool) the
 * values leave out not sent (the server's default, as the CLI's: post off for
 * draft and revise), a text or select field left out sent with its starting
 * value, and budget and repairs left as strings for the server to check;
 * Draft again adds force.
 * @param {Command} command
 * @param {Record<string, string | boolean>} values
 * @param {Context} [context]
 * @returns {Record<string, string | boolean>}
 */
export function jobOpts(command, values, context = {}) {
  /** @type {Record<string, string | boolean>} */
  const opts = {};
  for (const f of workFields(command, context)) {
    // A switch the values leave out is not sent, so the server's (the CLI's) default applies.
    if (f.kind === "bool" && values[f.name] === undefined) continue;
    const value = values[f.name] ?? f.value;
    if ((f.name === "model" || f.name === "effort") && String(value).trim() === "") continue;
    opts[f.name] = value;
  }
  if (command === "draft") opts.force = Boolean(context.again);
  return opts;
}
