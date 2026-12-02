// @ts-check
/**
 * The app's screens as the address bar's hash, so a reload keeps the screen,
 * Back and Forward move between screens, and a job or a piece of work has a
 * link of its own. Pure, so it is tested without a DOM.
 *
 *   #/work                the Work list
 *   #/work/<key>          the Work list with one piece of work open
 *   #/new                 the New job form
 *   #/new/<command>?target=<target>
 *                         the New job form on one subcommand's tab, its target filled
 *   #/job/<id>            one job
 */

/**
 * @typedef {{ screen: "work", key?: string }
 *   | { screen: "new", command?: string, target?: string }
 *   | { screen: "job", id: string }} View
 */

const COMMANDS = new Set(["draft", "revise", "check", "post", "build"]);

/**
 * The view a hash names, or null for an empty or unknown hash.
 * @param {string} hash
 * @returns {View | null}
 */
export function parseRoute(hash) {
  const [pathPart, query = ""] = hash.replace(/^#/, "").split("?");
  const [, screen, rest] = /^\/([a-z]+)(?:\/(.*))?$/.exec(pathPart) ?? [];
  const arg = rest ? safeDecode(rest) : undefined;
  if (screen === "work") return arg ? { screen: "work", key: arg } : { screen: "work" };
  if (screen === "job" && arg) return { screen: "job", id: arg };
  if (screen === "new") {
    if (!arg || !COMMANDS.has(arg)) return { screen: "new" };
    const target = new URLSearchParams(query).get("target");
    return target ? { screen: "new", command: arg, target } : { screen: "new", command: arg };
  }
  return null;
}

/**
 * The hash for a view.
 * @param {View} view
 */
export function routeHash(view) {
  if (view.screen === "job") return `#/job/${encodeURIComponent(view.id)}`;
  if (view.screen === "new") {
    if (!view.command) return "#/new";
    const query = view.target ? `?${new URLSearchParams({ target: view.target })}` : "";
    return `#/new/${view.command}${query}`;
  }
  return view.key ? `#/work/${encodeURIComponent(view.key)}` : "#/work";
}

/** @param {string} text */
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
