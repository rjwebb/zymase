// @ts-check
/**
 * The app's screens as the address bar's hash, so a reload keeps the screen,
 * Back and Forward move between screens, and a job or a bundle has a link of
 * its own. Pure, so it is tested without a DOM.
 *
 *   #/bundles             the Bundles list
 *   #/merged              the Merged list: every bundle whose parts are all merged
 *   #/archived            the Archived list: every archived bundle
 *   #/bundle/<id>         one bundle's view, by its bundle ID (or, for a
 *                         bundle with none, its key)
 *   #/job/<id>            one job
 *
 * A bundle was once opened on the list, so the older #/bundles/<id>,
 * #/bundles/<key> and #/bundles/<issue> links still open its view. The list
 * was called Work, so the old #/work opens the list and #/work/<key> the
 * bundle's view. Nothing writes those old addresses.
 *
 * A bundle's address carries its bundle ID, or its key when it has none. With
 * no address (or an unknown one) the app opens a job that is waiting for you,
 * if there is one, else Bundles (App.jsx).
 */

/**
 * @typedef {{ screen: "bundles" }
 *   | { screen: "merged" }
 *   | { screen: "archived" }
 *   | { screen: "bundle", key: string }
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
    return arg ? { screen: "bundle", key: arg } : { screen: "bundles" };
  if (screen === "merged" && !arg) return { screen: "merged" };
  if (screen === "archived" && !arg) return { screen: "archived" };
  if (screen === "bundle" && arg) return { screen: "bundle", key: arg };
  if (screen === "job" && arg) return { screen: "job", id: arg };
  return null;
}

/**
 * The hash for a view.
 * @param {View} view
 */
export function routeHash(view) {
  if (view.screen === "job") return `#/job/${encodeURIComponent(view.id)}`;
  if (view.screen === "merged") return "#/merged";
  if (view.screen === "archived") return "#/archived";
  if (view.screen === "bundle") return `#/bundle/${encodeURIComponent(view.key)}`;
  return "#/bundles";
}

/** @param {string} text */
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
