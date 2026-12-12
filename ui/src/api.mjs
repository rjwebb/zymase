// @ts-check
/**
 * The app's calls to the zymase ui API (lib/ui-server.mjs), which serves any
 * request from the page's own origin.
 */

/**
 * Calls the API and resolves with its JSON; rejects with the API's error. A
 * FormData body is sent as multipart, with the content type fetch gives it;
 * any other body as JSON.
 * @param {string} path
 * @param {{ method?: string, body?: any }} [init]
 */
export async function api(path, { method = "GET", body } = {}) {
  const form = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await fetch(path, {
    method,
    headers: body === undefined || form ? {} : { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

/**
 * An idea's or a draft's image list, `{ name, url }` each.
 * @typedef {{ name: string, url: string }[]} ImageList
 */

/**
 * Uploads `files` as the `image` fields of a multipart POST to `path` (an
 * idea's or a draft's images route); resolves with the images now there.
 * @param {string} path
 * @param {Iterable<File>} files
 * @returns {Promise<ImageList>}
 */
export async function upload(path, files) {
  const body = new FormData();
  for (const file of files) body.append("image", file);
  return (await api(path, { method: "POST", body })).images;
}

/**
 * The images route of a local idea's file or a draft's file.
 * @param {"ideas" | "packets"} kind
 * @param {string} file
 */
export const imagesPath = (kind, file) => `/api/${kind}/${encodeURIComponent(file)}/images`;

/**
 * The URL an `<img>` shows an image from: its URL from the list, with
 * `version` added so a re-added `image-1.png` is not shown from the cache.
 * The API needs no token, so the URL is all the request needs.
 * @param {string} url
 * @param {number} version
 */
export const imageUrl = (url, version) => `${url}?v=${version}`;

/**
 * The URL of a job's event stream.
 * @param {string} id
 */
export const eventsUrl = (id) => `/api/jobs/${encodeURIComponent(id)}/events`;

/** The URL of the stream that says when the server's copy of the GitHub lists changes. */
export const githubEventsUrl = () => "/api/github/events";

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

/**
 * The build queue: the builds approved and not started yet, each with why it
 * waits (GET /api/queue). The queue runs only while `zymase ui` runs.
 * @returns {Promise<import("./board.mjs").QueueEntry[]>}
 */
export const buildQueue = () => api("/api/queue").then((data) => data.queue ?? []);

/**
 * Approves a build of `issue` with the build options `opts` (as POST
 * /api/jobs takes them), putting it on the build queue: POST /api/queue. The
 * server starts it at once when nothing blocks or conflicts with it.
 * @param {number} issue
 * @param {Record<string, unknown>} opts
 */
export const approveBuild = (issue, opts) =>
  api("/api/queue", { method: "POST", body: { issue, opts } });

/**
 * Takes `issue`'s approved build off the build queue: DELETE /api/queue/:issue.
 * @param {number} issue
 */
export const unqueueBuild = (issue) => api(`/api/queue/${issue}`, { method: "DELETE" });

/** Asks the server to fetch the issues and PRs from GitHub again. */
export const refreshGithub = () => api("/api/github/refresh", { method: "POST" });

/**
 * Calls `onServer` with { id, repo, update } (GET /api/server/events in
 * lib/ui-server.mjs) when the page connects, each time the pending update
 * changes, and again after the server restarts, when EventSource reconnects
 * by itself; until the returned function is called. `repo` is GitHub's
 * owner/name, or the checkout directory's name.
 * @param {(server: { id: string, repo: string, update: { commit: string, subject: string } | null }) => void} onServer
 * @returns {() => void}
 */
export function watchServer(onServer) {
  const source = new EventSource("/api/server/events");
  source.addEventListener("server", (e) => onServer(JSON.parse(e.data)));
  return () => source.close();
}
