// @ts-check
/**
 * The app's screens as the address bar's hash, so a reload keeps the screen,
 * Back and Forward move between screens, and a job or a bundle has a link of
 * its own. Pure, so it is tested without a DOM.
 *
 *   #/bundles             the Bundles list
 *   #/bundles/<id>        the Bundles list with one bundle open, by its bundle ID
 *                         (or, for a bundle with none, its key)
 *   #/job/<id>            one job
 *
 * Older #/bundles/<key> and #/bundles/<issue> links still find a bundle with
 * an ID. The screen was called Work, so the old #/work and #/work/<key> links
 * still open the same views.
 */

/**
 * @typedef {{ screen: "bundles", key?: string }
 *   | { screen: "job", id: string }} View
 */

/**
 * The view a hash names, or null for an empty or unknown hash.
 * @param {string} hash
 * @returns {View | null}
 */
export function parseRoute(hash) {
  const [pathPart] = hash.replace(/^#/, "").split("?");
  const [, screen, rest] = /^\/([a-z]+)(?:\/(.*))?$/.exec(pathPart) ?? [];
  const arg = rest ? safeDecode(rest) : undefined;
  if (screen === "bundles" || screen === "work")
    return arg ? { screen: "bundles", key: arg } : { screen: "bundles" };
  if (screen === "job" && arg) return { screen: "job", id: arg };
  return null;
}

/**
 * The hash for a view.
 * @param {View} view
 */
export function routeHash(view) {
  if (view.screen === "job") return `#/job/${encodeURIComponent(view.id)}`;
  return view.key ? `#/bundles/${encodeURIComponent(view.key)}` : "#/bundles";
}

/** @param {string} text */
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
