// @ts-check
/**
 * The app's calls to the zymase ui API (lib/ui-server.mjs). The token comes
 * from `?token=` once, is kept in sessionStorage, goes on every request, and
 * is removed from the address bar.
 */
const KEY = "zymase-token";

/** Reads the token from the address bar into sessionStorage, and returns it. */
function takeToken() {
  const url = new URL(window.location.href);
  const given = url.searchParams.get("token");
  if (given) {
    window.sessionStorage.setItem(KEY, given);
    url.searchParams.delete("token");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }
  return window.sessionStorage.getItem(KEY) ?? "";
}

const token = takeToken();

/** Whether the page has a token at all. */
export const hasToken = () => Boolean(token);

/**
 * Calls the API and resolves with its JSON; rejects with the API's error.
 * @param {string} path
 * @param {{ method?: string, body?: any }} [init]
 */
export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      "x-zymase-token": token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

/**
 * The URL of a job's event stream, which carries the token as EventSource
 * sends no headers.
 * @param {string} id
 */
export const eventsUrl = (id) =>
  `/api/jobs/${encodeURIComponent(id)}/events?token=${encodeURIComponent(token)}`;

/** The URL of the stream that says when the server's copy of the GitHub lists changes. */
export const githubEventsUrl = () => `/api/github/events?token=${encodeURIComponent(token)}`;

/**
 * Calls `onChanged` each time the server's copy of the issues and PRs
 * changes, until the returned function is called.
 * @param {() => void} onChanged
 * @returns {() => void}
 */
export function watchGithub(onChanged) {
  const source = new EventSource(githubEventsUrl());
  source.addEventListener("changed", () => onChanged());
  return () => source.close();
}

/**
 * The bundle records in .factory/bundles/, from GET /api/bundles.
 * @returns {Promise<import("./work.mjs").BundleRecord[]>}
 */
export const bundleRecords = () => api("/api/bundles").then((data) => data.bundles ?? []);

/**
 * Archives (marks not planned) or unarchives a bundle, by its ID or, for an
 * issue bundle with no ID, its issue: POST /api/bundles/archive. Archiving
 * closes the bundle's issues as not planned; `errors` lists those it could not.
 * @param {{ id: string } | { issue: number }} target
 * @param {boolean} archived
 * @returns {Promise<{ bundle: import("./work.mjs").BundleRecord, closed: number[], errors: { issue: number, error: string }[] }>}
 */
export const archiveBundle = (target, archived) =>
  api("/api/bundles/archive", { method: "POST", body: { ...target, archived } });

/** Asks the server to fetch the issues and PRs from GitHub again. */
export const refreshGithub = () => api("/api/github/refresh", { method: "POST" });

/**
 * Calls `onServer` with { id, update } (GET /api/server/events in
 * lib/ui-server.mjs) when the page connects, each time the pending update
 * changes, and again after the server restarts, when EventSource reconnects
 * by itself; until the returned function is called.
 * @param {(server: { id: string, update: { commit: string, subject: string } | null }) => void} onServer
 * @returns {() => void}
 */
export function watchServer(onServer) {
  const source = new EventSource(`/api/server/events?token=${encodeURIComponent(token)}`);
  source.addEventListener("server", (e) => onServer(JSON.parse(e.data)));
  return () => source.close();
}
