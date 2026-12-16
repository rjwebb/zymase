// @ts-check
/**
 * The words and keys of the Bundles board's "+ New idea" form, a modal over
 * the board: kept here so they are tested without a DOM.
 */
import { workFields } from "./options.mjs";

/** The new idea's textarea label. */
export const NEW_IDEA_PROMPT = "What should change?";

/** The hint beneath it. */
export const NEW_IDEA_HINT =
  "Write it as you'd tell a colleague: what's wrong or missing, and why it matters.";

/** Draft's default budget (USD per round), as the Draft… form starts it. */
const draftBudget = () => workFields("draft").find((f) => f.name === "budget")?.value;

/**
 * The submit button's label and the line beside it, for whether a draft starts
 * as soon as the idea is added.
 * @param {boolean} draftNow
 * @param {boolean} [saved] true when retrying images for an already saved idea
 * @returns {{ button: string, note: string }}
 */
export function newIdeaCopy(draftNow, saved = false) {
  if (draftNow)
    return {
      button: saved ? "Retry upload and draft" : "Add and draft",
      note:
        "The card goes straight to Drafting. A draft is a Claude session that usually " +
        `takes a few minutes, and spends up to $${draftBudget()} a round. It posts each completed packet as a GitHub issue.`,
    };
  return {
    button: saved ? "Retry upload" : "Add idea",
    note: "The card waits in Ideas and nothing runs until you draft it.",
  };
}

/**
 * What a key pressed in the form does: Cmd-Enter or Ctrl-Enter adds the idea,
 * Escape cancels, and any other key (Enter alone too) does nothing here.
 * @param {{ key: string, metaKey?: boolean, ctrlKey?: boolean }} event
 * @returns {"add" | "cancel" | null}
 */
export function newIdeaKey(event) {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) return "add";
  if (event.key === "Escape") return "cancel";
  return null;
}
