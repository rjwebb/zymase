// @ts-check
/**
 * `zymase ui [--port <n>] [--allow-host <name>]... [--watch]`: a local web
 * server (Hono, served by @hono/node-server) for the React app in ui/, for
 * running several drafts,
 * revisions and builds at once from one place. It starts draft, revise,
 * check, post and build as jobs in this process (lib/ui-jobs.mjs), with the
 * same arguments, options, output and exit codes as at the terminal, streams
 * each job's output and its Claude Code session, and asks draft's and
 * revise's questions in a form (POST /api/jobs/:id/answers) instead of at a
 * terminal. The jobs run claude and gh with the operator's logins.
 *
 * Each route's method, path, body, response and error statuses are in the
 * comment above its handler in createApp(); listening, the port and the Host
 * check are in startUi() and createApp(); `--watch` is lib/ui-watch.mjs.
 *
 * The open issues and the factory/ PRs come from a copy kept in this
 * process's memory (lib/ui-github.mjs), not from gh on each request: it is
 * fetched at the first request that needs it, again when a post or build
 * job ends, and on POST /api/github/refresh; the issues POST
 * /api/bundles/archive closes leave it. Between fetches it is kept in sync
 * by `gh webhook forward` (startForwarder() in lib/ui-github.mjs), which
 * startUi() runs once listening, and which forwards the repository's issues
 * and pull_request webhook deliveries to POST /webhook/github, signed with a
 * secret made at each start, and started again when it exits. While it is
 * not running, GET /api/ideas and GET /api/prs carry `syncError`, which the
 * Bundles screens show as a notice saying why it is not syncing. Open pages
 * hear of the copy's changes on GET /api/github/events.
 *
 * Builds approved with POST /api/queue wait in the build queue
 * (lib/ui-queue.mjs), kept in the bundle records, until nothing blocks or
 * conflicts with them; the server starts them itself. createApp() runs the
 * queue once at start, after each approval, when a build job ends and when
 * the GitHub copy changes.
 *
 * It runs claude and gh with the operator's logins, so it listens on
 * 127.0.0.1 only (startUi()), and a request whose Host is not
 * 127.0.0.1:<port> or localhost:<port> gets 403, against DNS rebinding (the
 * first middleware in createApp()). The API has no other auth; POST
 * /webhook/github also needs a good signature. `--allow-host <name>` adds
 * exact hostnames to the Host check, for a same-machine HTTPS proxy such as
 * `tailscale serve` (tailnet only, not `tailscale funnel`); the server still
 * listens on 127.0.0.1 only. The app uses relative URLs only, so it works
 * under the proxy's https origin.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { archiveBundle, NoBundleError } from "./archive.mjs";
import {
  bundleForIssue,
  bundleLine,
  bundleOf,
  isBundleId,
  listBundles,
  queueBuild,
  unqueueBuild,
  withoutBundleLine,
} from "./bundle.mjs";
import {
  blockers,
  checkoutRoot,
  earlierRunLeftovers,
  loadConfig,
  MAX_ISSUE_IMAGES,
  pathIn,
  scopePaths,
} from "./factory.mjs";
import { MAX_IMAGE_BYTES } from "./issue-images.mjs";
import { queryLog, recordAction, recordMerges } from "./log.mjs";
import { detectPackageManager, PACKAGE_MANAGERS } from "./package-manager.mjs";
import {
  addLocalImage,
  draftKey,
  draftRefs,
  imagesDirFor,
  lint,
  listIdeas,
  listLocalImages,
  localImagesAllowed,
  readDraft,
  removeLocalImage,
  writeIdea,
} from "./packet.mjs";
import { ghFailure, ghIn, ghRepoName } from "./packet-command.mjs";
import { createGithubCache, FORWARDER_HINT, startForwarder } from "./ui-github.mjs";
import { createJobs, jobView, validateJob } from "./ui-jobs.mjs";
import { createQueue, queuedBuilds } from "./ui-queue.mjs";

/**
 * @typedef {{ commit: string, subject: string }} PendingUpdate
 *   a commit `zymase ui --watch` has built, which the server restarts into
 */

/**
 * This server's identity and its pending update, for GET /api/server/events.
 * @param {string} [id]
 */
export function createServerState(id = randomBytes(8).toString("hex")) {
  /** @type {PendingUpdate | null} */
  let update = null;
  /** @type {Set<() => void>} */
  const listeners = new Set();
  return {
    id,
    get update() {
      return update;
    },
    /** @param {PendingUpdate | null} next */
    setUpdate(next) {
      update = next;
      for (const listener of listeners) listener();
    },
    /** @param {() => void} listener */
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Calls `onIdle` once no job is running or waiting: at once if none is, else
 * when the last one ends. Checked within one turn of the event loop, so no job
 * starts between the check and the call. Returns a function that cancels it.
 * @param {ReturnType<typeof createJobs>} jobs
 * @param {() => void} onIdle
 * @param {number} [every] milliseconds between checks
 */
export function whenIdle(jobs, onIdle, every = 1000) {
  const idle = () => jobs.list().every((j) => j.state === "done");
  if (idle()) {
    onIdle();
    return () => {};
  }
  const timer = setInterval(() => {
    if (!idle()) return;
    clearInterval(timer);
    onIdle();
  }, every);
  return () => clearInterval(timer);
}

/**
 * The port `zymase ui` tries first (`--port <n>` gives another); startUi()
 * takes a free port when it is taken. `pnpm run dev:ui` (ui/vite.config.mjs)
 * proxies /api to a running `zymase ui` on this port, or on ZYMASE_UI_PORT.
 */
export const DEFAULT_PORT = 4747;

/**
 * The built app, in the package's own directory rather than the checkout's.
 * The app is React, built with Vite from ui/ into ui/dist/ (`pnpm run
 * build:ui`), which the published package carries (package.json's `prepack`
 * builds it, and its `files` list ui/dist/). In a checkout it must be built
 * once; until then every non-API path gets PLACEHOLDER. `pnpm run dev:ui`
 * serves the app with Vite instead, against a running `zymase ui`.
 */
export const DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "ui",
  "dist",
);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

/**
 * The page served when ui/dist/ has not been built: it says to run
 * `pnpm run build:ui` and lists most of the API (not GET /api/jobs/:id or
 * GET /api/runs/leftovers/:issue), which works without the app.
 */
const PLACEHOLDER = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>zymase ui</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto">
<h1>zymase ui</h1>
<p>The web app is not built. In the zymase package, run <code>pnpm run build:ui</code> and reload.</p>
<p>The API works without it:</p>
<ul>
<li><code>GET /api/jobs</code>, <code>POST /api/jobs</code>, <code>DELETE /api/jobs</code></li>
<li><code>POST /api/jobs/:id/stop</code></li>
<li><code>GET /api/jobs/:id/events</code> (server-sent events)</li>
<li><code>POST /api/jobs/:id/answers</code></li>
<li><code>GET /api/queue</code>, <code>POST /api/queue</code>, <code>DELETE /api/queue/:issue</code></li>
<li><code>GET /api/packets</code>, <code>GET</code> and <code>PUT /api/packets/:file</code></li>
<li><code>GET /api/runs</code></li>
<li><code>GET /api/bundles</code>, <code>POST /api/bundles/archive</code></li>
<li><code>GET /api/ideas</code>, <code>POST /api/ideas</code>, <code>PUT /api/ideas/:file</code></li>
<li><code>GET</code> and <code>POST /api/ideas/:file/images</code>, <code>GET</code> and <code>DELETE /api/ideas/:file/images/:name</code>, and the same under <code>/api/packets/:file/images</code></li>
<li><code>GET /api/prs</code></li>
<li><code>POST /api/github/refresh</code></li>
<li><code>GET /api/github/events</code> (server-sent events)</li>
<li><code>GET /api/server/events</code> (server-sent events)</li>
<li><code>POST /webhook/github</code> (signed GitHub webhook deliveries)</li>
</ul>
</body>
</html>
`;

/**
 * Whether `name` is a draft's file name in .factory/packets/: no path
 * separator, no `..`, and a `.md` ending.
 * @param {string} name
 */
export function isPacketName(name) {
  return /^[^/\\]+\.md$/.test(name) && !name.includes("..");
}

/** The content types of the image extensions listLocalImages lists. */
const IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * The largest image upload body taken: MAX_ISSUE_IMAGES images of
 * MAX_IMAGE_BYTES each, and 1 MB for the multipart framing.
 */
const MAX_UPLOAD_BYTES = MAX_ISSUE_IMAGES * MAX_IMAGE_BYTES + 1024 * 1024;

/**
 * Whether `name` is a plain file name an image could have: no path
 * separator and no `..`.
 * @param {string} name
 */
function isImageName(name) {
  return /^[^/\\]+$/.test(name) && !name.includes("..");
}

/**
 * The target and flag of a POST /api/bundles/archive body: `{ id, archived }`
 * with a bundle ID, or `{ issue, archived }` with an issue number, and
 * `archived` a boolean; else why not.
 * @param {unknown} body
 * @returns {{ target: { id: string } | { issue: number }, archived: boolean } | { error: string }}
 */
export function archiveTarget(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "the body is not an object" };
  const { id, issue, archived } = /** @type {Record<string, unknown>} */ (body);
  if (typeof archived !== "boolean") return { error: "archived is not true or false" };
  if (id !== undefined && issue !== undefined) return { error: "give id or issue, not both" };
  if (id !== undefined) {
    if (typeof id !== "string" || !isBundleId(id)) return { error: "id is not a bundle ID" };
    return { target: { id: id.toLowerCase() }, archived };
  }
  if (typeof issue !== "number" || !Number.isInteger(issue) || issue < 1)
    return { error: "give a bundle ID or an issue number" };
  return { target: { issue }, archived };
}

/** The most entries GET /api/log gives, and how many when `limit` is not given. */
const LOG_LIMIT = { max: 5000, default: 500 };

/**
 * One end of a GET /api/log time range as queryLog() compares it (an ISO
 * time in UTC, or a UTC date, which sorts before every time on that day), or
 * null when `text` is not an ISO date (`2026-12-14`, a UTC day) or time
 * (`2026-12-14T10:00:00Z`). The end is inclusive: an `until` date is moved to
 * the next day and an `until` time on by a millisecond, as queryLog()'s
 * `until` is exclusive.
 * @param {string} text
 * @param {"since" | "until"} end
 * @returns {string | null}
 */
function logTime(text, end) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const ms = Date.parse(`${text}T00:00:00.000Z`);
    if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return null;
    return end === "since" ? text : new Date(ms + 86_400_000).toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return null;
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return null;
  return new Date(end === "since" ? ms : ms + 1).toISOString();
}

/**
 * The queryLog() filter of a GET /api/log query, or why it is malformed. An
 * empty parameter is left out.
 * @param {Record<string, string>} query
 * @returns {{ filter: { bundle?: string, issue?: number, action?: string, since?: string, until?: string, limit: number } } | { error: string }}
 */
export function logFilter(query) {
  const { bundle, issue, action, since, until, limit } = query;
  /** @type {{ bundle?: string, issue?: number, action?: string, since?: string, until?: string, limit: number }} */
  const filter = { limit: LOG_LIMIT.default };
  if (bundle) filter.bundle = bundle;
  if (action) filter.action = action;
  if (issue) {
    if (!/^[1-9]\d*$/.test(issue)) return { error: "issue is not a number" };
    filter.issue = Number(issue);
  }
  for (const [end, text] of /** @type {const} */ ([
    ["since", since],
    ["until", until],
  ])) {
    if (!text) continue;
    const time = logTime(text, end);
    if (!time) return { error: `${end} is not an ISO date or time` };
    filter[end] = time;
  }
  if (limit) {
    if (!/^[1-9]\d*$/.test(limit)) return { error: "limit is not a positive whole number" };
    filter.limit = Math.min(Number(limit), LOG_LIMIT.max);
  }
  return { filter };
}

/**
 * Whether `header` is `sha256=` and the hex HMAC-SHA256 of `body` with
 * `secret`, as GitHub signs a webhook delivery.
 * @param {string} secret
 * @param {Buffer} body
 * @param {string | undefined} header
 */
export function signedBy(secret, body, header) {
  if (!header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice("sha256=".length), "utf8");
  const expected = Buffer.from(createHmac("sha256", secret).update(body).digest("hex"), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Applies a GitHub webhook delivery of `event` to the GitHub copy: an
 * `issues` delivery adds, replaces or removes an issue, a `pull_request`
 * delivery adds or replaces a PR, and any other event changes nothing. So an
 * issue opened, edited, relabelled, reopened, closed, deleted or transferred
 * on GitHub, or a factory/ PR opened, merged or closed, shows on open pages
 * (through GET /api/github/events) without a reload. An `issues` delivery
 * for a pull request, or one whose issue is not open, changes nothing, nor
 * does a PR from a branch outside factory/ (upsertPr()). A merged PR keeps
 * its `merged_at` as `mergedAt`, so the copy's listener in createApp() logs
 * the merge at that time (recordMerges() in lib/log.mjs); one delivered
 * without it is logged at the next fetch.
 * Returns true, or why the payload cannot be read.
 * @param {ReturnType<typeof createGithubCache>} github
 * @param {string} event
 * @param {any} payload
 * @returns {true | { error: string }}
 */
export function applyDelivery(github, event, payload) {
  if (event !== "issues" && event !== "pull_request") return true;
  if (!payload || typeof payload !== "object") return { error: "the payload is not an object" };
  const { action } = payload;
  if (event === "issues") {
    const issue = payload.issue;
    if (!issue || typeof issue.number !== "number") return { error: "the payload has no issue" };
    if (issue.pull_request) return true;
    if (["closed", "deleted", "transferred"].includes(action)) {
      github.removeIssue(issue.number);
      return true;
    }
    if (!["opened", "reopened", "edited", "labeled", "unlabeled"].includes(action)) return true;
    if (issue.state !== undefined && issue.state !== "open") return true;
    github.upsertIssue({
      number: issue.number,
      title: String(issue.title ?? ""),
      url: String(issue.html_url ?? ""),
      labels: (Array.isArray(issue.labels) ? issue.labels : []).map(
        (/** @type {{ name: string }} */ { name }) => ({ name }),
      ),
      ...deliveredTimes(issue),
    });
    return true;
  }
  const pr = payload.pull_request;
  if (!pr || typeof pr.number !== "number" || typeof pr.head?.ref !== "string")
    return { error: "the payload has no pull request" };
  github.upsertPr({
    number: pr.number,
    title: String(pr.title ?? ""),
    url: String(pr.html_url ?? ""),
    headRefName: pr.head.ref,
    ...(typeof pr.base?.ref === "string" ? { baseRefName: pr.base.ref } : {}),
    state: pr.merged === true ? "MERGED" : pr.state === "closed" ? "CLOSED" : "OPEN",
    ...deliveredTimes(pr),
    ...(typeof pr.merged_at === "string" ? { mergedAt: pr.merged_at } : {}),
  });
  return true;
}

/**
 * A delivered issue's or PR's `created_at` and `updated_at`, as the copy
 * keeps them (`createdAt`, `updatedAt`), each only when it is a string.
 * @param {any} item
 * @returns {{ createdAt?: string, updatedAt?: string }}
 */
function deliveredTimes(item) {
  return {
    ...(typeof item.created_at === "string" ? { createdAt: item.created_at } : {}),
    ...(typeof item.updated_at === "string" ? { updatedAt: item.updated_at } : {}),
  };
}

/**
 * The app. `server` is this server's identity and pending update, for
 * GET /api/server/events. `gh` runs gh for the ideas' issue list and the PR list; the default runs it in
 * `repoRoot` with the operator's login. `github` is the copy of those lists the routes
 * read (lib/ui-github.mjs), by default one over `gh`. `webhookSecret` is the
 * secret POST /webhook/github checks deliveries' signatures with; without
 * it, that route answers 404. `repo` is the repository's name GET
 * /api/server/events gives the page for its title: GitHub's owner/name, or by
 * default the checkout directory's name. `allowHosts` (`--allow-host`,
 * default none) are hostnames the Host check accepts besides
 * 127.0.0.1:<port> and localhost:<port>, with or without a port, for a
 * reverse proxy on this machine such as `tailscale serve`.
 * @param {{ repoRoot: string, jobs: ReturnType<typeof createJobs>, distDir?: string, port: number | (() => number), gh?: import("./packet-command.mjs").Gh, github?: ReturnType<typeof createGithubCache>, server?: ReturnType<typeof createServerState>, webhookSecret?: string, repo?: string, allowHosts?: string[] }} options
 */
export function createApp({
  repoRoot,
  repo = path.basename(repoRoot),
  jobs,
  distDir = DIST_DIR,
  port,
  gh = ghIn(repoRoot),
  github = createGithubCache(gh),
  server = createServerState(),
  webhookSecret,
  allowHosts = [],
}) {
  const packetsDir = path.join(repoRoot, ".factory", "packets");
  const runsDir = path.join(repoRoot, ".factory", "runs");
  const ideasDir = path.join(repoRoot, ".factory", "ideas");
  const app = new Hono();

  /**
   * The images directory of the idea or draft `file` an image route names,
   * and whether it takes uploads and deletes (else why not); or the error
   * and status to answer with.
   * @param {"ideas" | "packets"} kind
   * @param {string} file
   * @returns {{ dir: string, refused?: string } | { error: string, status: 400 | 404 }}
   */
  function imagesOf(kind, file) {
    const idea = kind === "ideas";
    if (!isPacketName(file))
      return { error: idea ? "not an idea's file name" : "not a draft's file name", status: 400 };
    const full = path.join(idea ? ideasDir : packetsDir, file);
    if (!existsSync(full)) return { error: idea ? "no such idea" : "no such draft", status: 404 };
    if (idea) return { dir: imagesDirFor(full) };
    const dir = imagesDirFor(full);
    if (localImagesAllowed(file)) return { dir };
    const issue = /^\d+/.exec(file)?.[0];
    return {
      dir,
      refused: `a draft of issue #${issue} takes its images from the issue; add them there`,
    };
  }

  /**
   * The images in `dir`, each with the URL that serves it.
   * @param {"ideas" | "packets"} kind
   * @param {string} file
   * @param {string} dir
   */
  const imageList = (kind, file, dir) => ({
    images: listLocalImages(dir).map((full) => {
      const name = path.basename(full);
      return {
        name,
        url: `/api/${kind}/${encodeURIComponent(file)}/images/${encodeURIComponent(name)}`,
      };
    }),
  });

  /**
   * GET, POST and DELETE on the images of an idea (`ideas`, in
   * .factory/ideas/<key>.images/) or a draft (`packets`, in
   * .factory/packets/<key>.images/, a sibling `<key>-<n>.md` having its own
   * `<key>-<n>.images/`). The four routes are the same for both, but for a
   * draft of an issue (`<n>.md`, `<n>-<m>.md`) POST, and DELETE of an image it
   * has, give 400 with `a draft of issue #<n> takes its images from the issue;
   * add them there` (`zymase draft <issue> --force` downloads them again from
   * the issue; a DELETE of an image it does not have gives 404), while GET
   * still lists and serves its images. The images are references for draft
   * and revise only: `zymase post` does not upload them to GitHub.
   * @param {"ideas" | "packets"} kind
   */
  function imageRoutes(kind) {
    const base = `/api/${kind}/:file/images`;
    // GET /api/{ideas,packets}/:file/images: { images: [{ name, url }] }, the
    // idea's or draft's images; 400 for a name with a path separator, `..` or
    // no `.md` ending, 404 when the idea or draft does not exist.
    app.get(base, (c) => {
      const file = c.req.param("file");
      const of = imagesOf(kind, file);
      if ("error" in of) return c.json({ error: of.error }, of.status);
      return c.json(imageList(kind, file, of.dir));
    });
    // POST /api/{ideas,packets}/:file/images: multipart, one or more `image`
    // fields: add each as `image-<n>.<ext>` (addLocalImage in lib/packet.mjs),
    // all or none, and give the list as GET does (201). 400 with why for a
    // file that is not a PNG, JPEG, GIF or WebP image, one over 10 MB, an 11th
    // image, or no `image` field (and for a refused draft of an issue, or a bad
    // name, as above; 404 for no such idea or draft); 413 for a body over
    // MAX_UPLOAD_BYTES, 10 images of 10 MB.
    app.post(
      base,
      bodyLimit({
        maxSize: MAX_UPLOAD_BYTES,
        onError: (c) =>
          c.json({ error: `the upload is larger than ${MAX_ISSUE_IMAGES} images of 10 MB` }, 413),
      }),
      async (c) => {
        const file = c.req.param("file");
        const of = imagesOf(kind, file);
        if ("error" in of) return c.json({ error: of.error }, of.status);
        if (of.refused) return c.json({ error: of.refused }, 400);
        const body = await c.req.parseBody({ all: true }).catch(() => null);
        const given = body?.image;
        const files = (Array.isArray(given) ? given : given === undefined ? [] : [given]).filter(
          (f) => typeof f !== "string",
        );
        if (!files.length) return c.json({ error: "no image was given" }, 400);
        // All of them or none: a refused file takes back the ones added before it.
        /** @type {string[]} */
        const added = [];
        try {
          for (const f of files)
            added.push(addLocalImage(of.dir, f.name, new Uint8Array(await f.arrayBuffer())));
        } catch (e) {
          for (const full of added) removeLocalImage(of.dir, path.basename(full));
          return c.json({ error: /** @type {Error} */ (e).message }, 400);
        }
        return c.json(imageList(kind, file, of.dir), 201);
      },
    );
    /**
     * The image `name` of the route's idea or draft, or the error and status to answer with.
     * @param {string} file
     * @param {string} name
     * @returns {{ dir: string, full: string, refused?: string } | { error: string, status: 400 | 404 }}
     */
    const imageOf = (file, name) => {
      const of = imagesOf(kind, file);
      if ("error" in of) return of;
      if (!isImageName(name)) return { error: "not an image's file name", status: 400 };
      const full = listLocalImages(of.dir).find((f) => path.basename(f) === name);
      if (!full) return { error: "no such image", status: 404 };
      return { ...of, full };
    };
    // GET /api/{ideas,packets}/:file/images/:name: the image's bytes, with its
    // content type and `x-content-type-options: nosniff`; 400 for a name with a
    // path separator or `..` (or a bad :file), 404 for no such image (or idea
    // or draft).
    app.get(`${base}/:name`, (c) => {
      const image = imageOf(c.req.param("file"), c.req.param("name"));
      if ("error" in image) return c.json({ error: image.error }, image.status);
      const type =
        IMAGE_TYPES[
          /** @type {keyof typeof IMAGE_TYPES} */ (path.extname(image.full).toLowerCase())
        ];
      return c.body(readFileSync(image.full), 200, {
        "content-type": type,
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      });
    });
    // DELETE /api/{ideas,packets}/:file/images/:name: remove the image and give
    // the list as GET does; 400 and 404 as for GET of the image, and 400 for a
    // draft of an issue whose image it is, or when the removal fails.
    app.delete(`${base}/:name`, (c) => {
      const file = c.req.param("file");
      const image = imageOf(file, c.req.param("name"));
      if ("error" in image) return c.json({ error: image.error }, image.status);
      if (image.refused) return c.json({ error: image.refused }, 400);
      try {
        removeLocalImage(image.dir, path.basename(image.full));
      } catch (e) {
        return c.json({ error: /** @type {Error} */ (e).message }, 400);
      }
      return c.json(imageList(kind, file, image.dir));
    });
  }

  /**
   * Starts fetching the GitHub copy again once `job` has ended, without
   * waiting for the fetch (the listeners hear when it lands), and after a
   * build runs the queue, as the build no longer holds back the builds
   * queued behind it.
   * @param {import("./ui-jobs.mjs").Job} job
   */
  async function refreshAfter(job) {
    while (job.state !== "done") await jobs.nextEvent(job);
    github.refresh().catch(() => {});
    if (job.command === "build") queue.run();
  }

  // The build queue (lib/ui-queue.mjs). A build it starts refreshes the
  // GitHub copy and runs the queue again when it ends, as POST /api/jobs's do.
  // Until the first fetch of the copy lands (the first read starts it without
  // waiting), the queue reads an error instead of the empty copy, so its
  // entries wait rather than being dropped as no longer open; the copy's
  // listeners run it again when the fetch lands.
  const fetching = "waiting for the first fetch of the GitHub issues and pull requests";
  const queueGithub = {
    ...github,
    issues: () =>
      github.landed() ? github.issues() : { ...github.issues(), issuesError: fetching },
    prs: () => (github.landed() ? github.prs() : { ...github.prs(), prsError: fetching }),
  };
  const queue = createQueue({ repoRoot, repo, jobs, github: queueGithub, onStart: refreshAfter });
  github.onChange(() => queue.run());
  // Each merged factory/ PR goes into the action log once, at the time GitHub
  // merged it (recordMerges()): at each fetch, every merged PR in the list not
  // logged yet, merges made while the server was down included; and a merge a
  // webhook delivery reports. It reads the copy as it is (copiedPrs()), so a
  // delivery before the first fetch runs no gh.
  github.onChange(() => recordMerges(repoRoot, github.copiedPrs()));

  // Every route, the app included: the API has no auth, and the server
  // listening on 127.0.0.1 only is what keeps other machines out. A request's
  // Host must be 127.0.0.1:<port> or localhost:<port>, or a name `--allow-host`
  // gave (`allowHosts`), compared exactly, case aside, with or without any
  // port; anything else gets 403, so a page on another site cannot reach it by
  // DNS rebinding. Each extra name is meant for a reverse proxy on this
  // machine, such as `tailscale serve`, which passes the original Host on;
  // DNS-rebinding protection still holds for every other name.
  const allowed = new Set(allowHosts.map((name) => name.toLowerCase()));
  app.use("*", async (c, next) => {
    const p = typeof port === "function" ? port() : port;
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    const local = host === `127.0.0.1:${p}` || host === `localhost:${p}`;
    if (!local && !allowed.has(host.replace(/:\d+$/, "").toLowerCase())) {
      return c.text("Forbidden", 403);
    }
    await next();
  });

  /** @param {import("./ui-jobs.mjs").Job} job */
  const view = (job) => jobView(job, repoRoot);
  // GET /api/jobs: the jobs, oldest first, as jobView() gives them, each with
  // `ref` (what the Bundles screen finds its bundle by: the bundle ID when its
  // draft or idea has one), `commandLine` (the same command at a terminal) and
  // `waitingSince` (in ms: when it began waiting for answers, or null when it
  // is not waiting).
  app.get("/api/jobs", (c) => c.json(jobs.list().map(view)));
  // DELETE /api/jobs: remove the jobs that have ended: { cleared }, how many.
  app.delete("/api/jobs", (c) => c.json({ cleared: jobs.clear() }));
  // POST /api/jobs: { command, target, comment?, opts? }: start a job and give
  // it as GET /api/jobs does (201); `command` is brainstorm, draft, revise,
  // check, post or build, and brainstorm's target is an idea file in
  // .factory/ideas/ or a description, not an issue number. 400 for input
  // `zymase` would reject (validateJob()), 409 while a job writing the same
  // files runs (a draft or revise of the same draft, a brainstorm of the same
  // idea or a draft of the idea file it overwrites, a build of the same
  // issue: clashKey() and ideaKey() in lib/ui-jobs.mjs). The GitHub
  // copy is fetched again when a post or build job ends, and when a draft or
  // revise job with `post: true` in its opts ends, as it posts its draft.
  app.post("/api/jobs", async (c) => {
    const input = await c.req.json().catch(() => null);
    const checked = validateJob(input, repoRoot);
    if ("error" in checked) return c.json({ error: checked.error }, 400);
    const started = jobs.start(checked.spec);
    if ("clash" in started)
      return c.json(
        {
          error: `job ${started.clash.id} (${started.clash.command} ${started.clash.target}) is still running and writes the same files`,
        },
        409,
      );
    // Post opens issues and build opens PRs, and so does a draft or revise with opts.post
    // (`--post`), so the GitHub copy is fetched again when one ends.
    const { command, opts } = started.job;
    if (
      command === "post" ||
      command === "build" ||
      ((command === "draft" || command === "revise") && opts?.post === true)
    )
      refreshAfter(started.job);
    return c.json(view(started.job), 201);
  });
  // GET /api/jobs/:id: one job, as GET /api/jobs gives it; 404 for an unknown ID.
  app.get("/api/jobs/:id", (c) => {
    const job = jobs.get(c.req.param("id"));
    return job ? c.json(view(job)) : c.json({ error: "no such job" }, 404);
  });
  // GET /api/jobs/:id/events: server-sent events: every event so far, then new
  // ones, ending after `exit`: each event (lib/ui-jobs.mjs) with `at`, when it
  // was recorded, and its index as the SSE id; 404 for an unknown ID.
  app.get("/api/jobs/:id/events", (c) => {
    const job = jobs.get(c.req.param("id"));
    if (!job) return c.json({ error: "no such job" }, 404);
    return streamSSE(c, async (stream) => {
      let aborted = false;
      /** @type {() => void} */
      let wake = () => {};
      stream.onAbort(() => {
        aborted = true;
        wake();
      });
      for (let i = 0; !aborted; ) {
        while (i < job.events.length) {
          const event = job.events[i];
          await stream.writeSSE({
            id: String(i),
            data: JSON.stringify({ ...event, at: job.times[i] }),
          });
          i++;
          if (event.type === "exit") return;
        }
        await new Promise((resolve) => {
          wake = () => resolve(undefined);
          jobs.nextEvent(job).then(wake);
        });
      }
    });
  });
  /**
   * Records an action on job `id` in the action log (lib/log.mjs), with the
   * job's ID, its issue when its target is one, and its command and target.
   * @param {string} action
   * @param {string} id
   */
  const recordJobAction = (action, id) => {
    const job = jobs.get(id);
    const target = job?.target ?? "";
    recordAction(repoRoot, {
      action,
      via: "ui",
      job: id,
      issue: /^#?\d+$/.test(target) ? Number(target.replace("#", "")) : null,
      details: { command: job?.command, target },
    });
  };
  // POST /api/jobs/:id/stop: stop a running or waiting job, which ends with
  // exit code 130: { ok: true }; 409 once it has ended, 404 for an unknown ID.
  // A stop records `job-stopped` in the action log (lib/log.mjs).
  app.post("/api/jobs/:id/stop", (c) => {
    const r = jobs.stop(c.req.param("id"));
    if (r.status === 200) recordJobAction("job-stopped", c.req.param("id"));
    return r.status === 200 ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
  });
  // POST /api/jobs/:id/answers: { answers: string[], end?: boolean } or
  // { confirm: boolean }, answering the questions brainstorm, draft or revise
  // asks. `end: true` ends the conversation with these answers, as Ctrl-D does
  // at a terminal: a brainstorm writes its final idea and asks no more. Gives
  // { ok: true }; 400 for an `end` that is not true or false; 409 when the
  // job is not waiting, 400 for a body that does not fit its question, 404 for
  // an unknown ID. An answer the job takes records `answered` in the action
  // log (lib/log.mjs); the answers themselves are not logged.
  app.post("/api/jobs/:id/answers", async (c) => {
    const body = await c.req.json().catch(() => null);
    const r = jobs.answer(c.req.param("id"), body);
    if (r.status === 200) recordJobAction("answered", c.req.param("id"));
    return r.status === 200 ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
  });

  // GET /api/queue: { queue: [{ issue, bundle, approved, opts, waiting }] }:
  // the builds approved and not started yet, from every bundle record's
  // `queue`, oldest approval first. `waiting` is why the queue holds it
  // (queueStep() in lib/ui-queue.mjs: `blocked by #n`, `no draft of #n
  // here`, `conflicts with PR #m`, ...), or null when it starts at the
  // queue's next run.
  app.get("/api/queue", (c) => c.json({ queue: queue.list() }));
  // POST /api/queue: { issue, opts? }: approve a build of the issue, with the
  // build options POST /api/jobs takes, and put it on the queue of the
  // bundle that holds the issue (bundleForIssue()); approving an issue that
  // is queued already replaces its opts. Gives the entry, { issue, bundle,
  // approved, opts } (201), after running the queue, which starts the build
  // at once (and takes it off the queue) when nothing blocks or conflicts
  // with it. 400 for a request validateJob() rejects as a build, 404 when no
  // bundle holds the issue. An approval records `build-approved` in the
  // action log (lib/log.mjs), with the issue, bundle and opts.
  app.post("/api/queue", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      return c.json({ error: "the request is not a JSON object" }, 400);
    const target = typeof body.issue === "number" ? String(body.issue) : body.issue;
    const checked = validateJob({ command: "build", target, opts: body.opts ?? {} }, repoRoot);
    if ("error" in checked) return c.json({ error: checked.error }, 400);
    const issue = Number(checked.spec.target);
    const bundle = bundleForIssue(repoRoot, issue);
    const entry =
      bundle &&
      queueBuild(repoRoot, bundle, {
        issue,
        approved: new Date().toISOString(),
        opts: checked.spec.opts,
      });
    if (!bundle || !entry) return c.json({ error: `no bundle holds issue #${issue}` }, 404);
    recordAction(repoRoot, {
      action: "build-approved",
      via: "ui",
      bundle,
      issue,
      details: { opts: checked.spec.opts },
    });
    queue.run();
    return c.json({ ...entry, bundle }, 201);
  });
  // DELETE /api/queue/:issue: take the issue's approved build off the queue
  // (204); 404 when it is not queued. Taking it off records
  // `build-unapproved` in the action log (lib/log.mjs).
  app.delete("/api/queue/:issue", (c) => {
    const n = Number(c.req.param("issue"));
    const queued = queuedBuilds(repoRoot).find((e) => e.issue === n);
    if (!queued) return c.json({ error: "the issue is not queued" }, 404);
    unqueueBuild(repoRoot, queued.bundle, n);
    recordAction(repoRoot, {
      action: "build-unapproved",
      via: "ui",
      bundle: queued.bundle,
      issue: n,
    });
    return c.body(null, 204);
  });

  // GET /api/packets: the drafts in .factory/packets/ (not their .body.md
  // files), in file name order, with their title, issue, `bundle` (the ID in
  // the marker, or null), lint result (`missing`,
  // `warnings`, with the Scope paths the station's escalation rules match for
  // the repository's package manager, pnpm's when it cannot be told), `images` (the count of their images), `modifiedAt` (the
  // file's modified time, in ms), `blockedBy` (the issue numbers their
  // Blocked by section names, `[]` for none), `blockedByDrafts` (the keys
  // of the drafts it names as `#draft-<key>`, `[]` for none) and `scope` (the paths in backticks under
  // Scope); `[]` when there is no .factory/packets/.
  app.get("/api/packets", (c) => {
    if (!existsSync(packetsDir)) return c.json([]);
    const config = loadConfig(repoRoot);
    const packageManager = detectPackageManager(repoRoot).manager ?? PACKAGE_MANAGERS.pnpm;
    const files = readdirSync(packetsDir)
      .filter((f) => f.endsWith(".md") && !f.endsWith(".body.md"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return c.json(
      files.map((file) => {
        const full = path.join(packetsDir, file);
        const draft = readDraft(readFileSync(full, "utf8"));
        const { missing, warnings } = lint(
          draft.packet,
          draft.missing,
          draft.repeated,
          config,
          pathIn(repoRoot),
          packageManager,
        );
        return {
          file,
          path: path.join(".factory", "packets", file),
          title: draft.title,
          issue: draft.issue,
          bundle: draft.bundle,
          missing,
          warnings,
          images: listLocalImages(imagesDirFor(full)).length,
          modifiedAt: statSync(full).mtimeMs,
          blockedBy: blockers(draft.packet["Blocked by"] ?? "", repo),
          blockedByDrafts: draftRefs(draft.packet["Blocked by"] ?? ""),
          scope: scopePaths(draft.packet.Scope ?? "", pathIn(repoRoot)),
        };
      }),
    );
  });
  // GET /api/packets/:file: read one draft: { file, text }. A name with a
  // path separator, `..` or no `.md` ending gets 400; no such draft, 404.
  app.get("/api/packets/:file", (c) => {
    const file = c.req.param("file");
    if (!isPacketName(file)) return c.json({ error: "not a draft's file name" }, 400);
    const full = path.join(packetsDir, file);
    if (!existsSync(full)) return c.json({ error: "no such draft" }, 404);
    return c.json({ file, text: readFileSync(full, "utf8") });
  });
  // PUT /api/packets/:file: { text }: write one existing draft, and give
  // { file, text }. 400 for a name as above or a `text` that is not a string;
  // 404 for no such draft. A write records `draft-edited` in the action log
  // (lib/log.mjs), with the draft's bundle and issue from its marker.
  app.put("/api/packets/:file", async (c) => {
    const file = c.req.param("file");
    if (!isPacketName(file)) return c.json({ error: "not a draft's file name" }, 400);
    const body = await c.req.json().catch(() => null);
    if (typeof body?.text !== "string") return c.json({ error: "text is not a string" }, 400);
    const full = path.join(packetsDir, file);
    if (!existsSync(full)) return c.json({ error: "no such draft" }, 404);
    writeFileSync(full, body.text);
    const draft = readDraft(body.text);
    recordAction(repoRoot, {
      action: "draft-edited",
      via: "ui",
      bundle: draft.bundle ?? null,
      issue: draft.issue ?? null,
      details: { file: path.join(".factory", "packets", file) },
    });
    return c.json({ file, text: body.text });
  });

  // GET /api/runs: the runs' .factory/runs/<dir>/result.json records, newest
  // first, each as { dir, finishedAt, issue, state, reasons, cost, branch,
  // commits, bundle }: `bundle` is its bundle ID (or null) and `finishedAt`
  // the record file's modified time (ms). A record that cannot be read is
  // left out; `[]` when there is no .factory/runs/.
  app.get("/api/runs", (c) => {
    if (!existsSync(runsDir)) return c.json([]);
    const runs = [];
    for (const dir of readdirSync(runsDir)) {
      const file = path.join(runsDir, dir, "result.json");
      if (!existsSync(file)) continue;
      try {
        const r = JSON.parse(readFileSync(file, "utf8"));
        runs.push({
          dir,
          finishedAt: statSync(file).mtimeMs,
          issue: r.issue
            ? { number: r.issue.number, title: r.issue.title, url: r.issue.url }
            : null,
          state: r.state,
          reasons: r.reasons ?? [],
          cost: r.cost ?? 0,
          branch: r.branch ?? null,
          commits: r.commits ?? [],
          bundle: r.bundle ?? null,
        });
      } catch {
        // a record being written, or not JSON; left out
      }
    }
    runs.sort((a, b) => b.finishedAt - a.finishedAt);
    return c.json(runs);
  });

  // GET /api/runs/leftovers/:issue: { worktrees, branches }: what an earlier
  // run of the issue left, which `zymase build` will not start over without
  // --force (earlierRunLeftovers() in lib/factory.mjs), found even when that
  // run wrote no result.json; 400 for an issue that is not a number.
  app.get("/api/runs/leftovers/:issue", async (c) => {
    const issue = c.req.param("issue");
    if (!/^[1-9]\d*$/.test(issue)) return c.json({ error: "issue is not a number" }, 400);
    return c.json(await earlierRunLeftovers(repoRoot, Number(issue)));
  });

  // GET /api/bundles: { bundles }: the bundle records in .factory/bundles/, a
  // file that cannot be read left out.
  app.get("/api/bundles", (c) => c.json({ bundles: listBundles(repoRoot) }));
  // POST /api/bundles/archive: { id, archived } or { issue, archived }
  // (`archived` true or false; archiveTarget()): archive (close its issues as
  // not planned) or unarchive the bundle as `zymase archive` and `zymase
  // unarchive` do (archiveBundle() in lib/archive.mjs), minting a record with
  // `idea: { issue }` for an issue with no bundle when archiving, and give
  // { bundle, closed, errors }; the closed issues leave the server's GitHub
  // copy. 404 when there is no such bundle, 400 for a malformed ID or any
  // other body. archiveBundle() records `archived` or `unarchived` in the
  // action log (lib/log.mjs) with `via: "ui"`.
  app.post("/api/bundles/archive", async (c) => {
    const target = archiveTarget(await c.req.json().catch(() => null));
    if ("error" in target) return c.json({ error: target.error }, 400);
    try {
      const result = await archiveBundle(repoRoot, target.target, {
        archived: target.archived,
        gh,
        via: "ui",
      });
      // The closed issues leave the GitHub copy, so the open pages hear of it.
      for (const n of result.closed) github.removeIssue(n);
      return c.json(result);
    } catch (e) {
      if (e instanceof NoBundleError) return c.json({ error: e.message }, 404);
      throw e;
    }
  });

  // GET /api/log: { entries }: the actions recorded in the checkout's action
  // log (queryLog() in lib/log.mjs, .factory/log/actions.db), newest first,
  // each with its id, time, action, via, bundle, issue, job, details (parsed)
  // and source. Optional query filters (logFilter()): `bundle` (a bundle ID),
  // `issue` (a number), `action` (an action name), `since` and `until` (ISO
  // dates, as UTC days, or ISO times; both inclusive), and `limit` (default
  // 500; more than 5000 gives 5000). An empty filter is left out; 400 for a
  // malformed one (an issue or limit that is not a positive whole number, a
  // date that is not an ISO date or time). { entries: [] } when there is no
  // log; it does not make one. The page reads it, so it is not itself logged.
  app.get("/api/log", (c) => {
    const parsed = logFilter(c.req.query());
    if ("error" in parsed) return c.json({ error: parsed.error }, 400);
    return c.json({ entries: queryLog(repoRoot, parsed.filter) });
  });

  // GET /api/ideas: { local, issues, issueTimes, issuesError?, syncError? }:
  // - local: the ideas in .factory/ideas/, each with its file, path, first
  //   line (title), text (without the bundle line), `bundle` (the ID from
  //   that line, or null), stage (`idea`, `draft`, or `posted` with its
  //   `issue`), `images` (the count of its images) and `modifiedAt` (its
  //   file's modified time, in ms);
  // - issues: the open issues with no draft, as `zymase idea` lists them, from
  //   the server's GitHub copy: `number`, `title`, `url`, `createdAt`,
  //   `updatedAt` (when GitHub says it was opened and last updated, ISO 8601;
  //   left out when unknown);
  // - issueTimes: `{ [number]: { createdAt, updatedAt } }` for every open
  //   issue in the copy, drafted or not (null when unknown);
  // - issuesError: when gh failed, why; the issues are then the last ones
  //   fetched (none, if none were), and the local ideas still come. The
  //   first read of the copy starts its fetch without waiting for it, so the
  //   issues are none until it lands (GET /api/github/events then says so);
  // - syncError: why the copy is not kept in sync with GitHub, as on GET
  //   /api/prs.
  app.get("/api/ideas", (c) => {
    const { issues, issuesError, syncError } = github.issues();
    const listed = listIdeas(repoRoot, issues);
    return c.json({
      local: listed.local.map((idea) => ({
        file: path.basename(idea.file),
        path: path.relative(repoRoot, idea.file),
        title: idea.title,
        text: withoutBundleLine(readFileSync(idea.file, "utf8")),
        bundle: idea.bundle,
        stage: idea.stage.stage,
        ...(idea.stage.stage === "posted" ? { issue: idea.stage.issue } : {}),
        images: listLocalImages(imagesDirFor(idea.file)).length,
        modifiedAt: statSync(idea.file).mtimeMs,
      })),
      issues: listed.issues.map(({ number, title, url, createdAt, updatedAt }) => ({
        number,
        title,
        url,
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
      })),
      issueTimes: Object.fromEntries(
        issues.map(({ number, createdAt, updatedAt }) => [
          number,
          { createdAt: createdAt ?? null, updatedAt: updatedAt ?? null },
        ]),
      ),
      ...(issuesError === undefined ? {} : { issuesError }),
      ...(syncError === undefined ? {} : { syncError }),
    });
  });
  // GET /api/prs: { prs, prsError?, syncError? }: the pull requests in any
  // state from factory/ branches (`number`, `title`, `url`, `state`,
  // `headRefName`, `createdAt`, `updatedAt`: when GitHub says it was opened
  // and last updated, ISO 8601, left out when unknown), from the server's copy
  // of the PRs (one `gh pr list --search head:factory/`, up to 200 factory/
  // PRs: factoryPrs() in lib/packet-command.mjs); when gh failed, `prsError`
  // says why and `prs` are the last ones fetched (none, if none were, as
  // while the fetch the first read starts has not landed: it is not waited
  // for, and GET /api/github/events says when it lands). `syncError` says why `gh webhook forward` is not running, so the copy is
  // not kept in sync.
  app.get("/api/prs", (c) => c.json(github.prs()));
  // POST /api/github/refresh ("Refresh from GitHub"): fetch the server's copy
  // of the issues and PRs again: { issuesError?, prsError? }, once the fetch
  // has run (a fetch already running is waited for and followed by one more:
  // refresh() in lib/ui-github.mjs). gh runs without blocking other requests.
  app.post("/api/github/refresh", async (c) => c.json(await github.refresh()));
  // GET /api/github/events: server-sent events: a `changed` event each time
  // the server's copy of the issues and PRs (or its errors) changes. The
  // Bundles board and a bundle's view listen on it while open and reload on
  // each one.
  app.get("/api/github/events", (c) =>
    streamSSE(c, async (stream) => {
      let aborted = false;
      /** @type {() => void} */
      let wake = () => {};
      let changed = false;
      const unsubscribe = github.onChange(() => {
        changed = true;
        wake();
      });
      stream.onAbort(() => {
        aborted = true;
        wake();
      });
      try {
        while (!aborted) {
          if (changed) {
            changed = false;
            await stream.writeSSE({ event: "changed", data: "{}" });
            continue;
          }
          await new Promise((resolve) => {
            wake = () => resolve(undefined);
          });
        }
      } finally {
        unsubscribe();
      }
    }),
  );
  // GET /api/server/events: server-sent events: a `server` event with
  // { id, repo, update } at once and each time `update` changes. `id` is new
  // each time the server starts, so a page that sees it change reloads;
  // `repo` is GitHub's owner/name, or the checkout directory's name when gh
  // could not find the repository, for the page title; `update` is null, or
  // { commit, subject } when `zymase ui --watch` has built a new commit and
  // the server restarts into it once no job is running or waiting (the top
  // bar names that commit meanwhile).
  app.get("/api/server/events", (c) =>
    streamSSE(c, async (stream) => {
      let aborted = false;
      /** @type {() => void} */
      let wake = () => {};
      let changed = true;
      const unsubscribe = server.onChange(() => {
        changed = true;
        wake();
      });
      stream.onAbort(() => {
        aborted = true;
        wake();
      });
      try {
        while (!aborted) {
          if (changed) {
            changed = false;
            await stream.writeSSE({
              event: "server",
              data: JSON.stringify({ id: server.id, repo, update: server.update }),
            });
            continue;
          }
          await new Promise((resolve) => {
            wake = () => resolve(undefined);
          });
        }
      } finally {
        unsubscribe();
      }
    }),
  );
  // POST /api/ideas: { text, force? }: write .factory/ideas/<key>.md as
  // `zymase idea` does, minting its bundle, and give { file, path, text,
  // bundle } (`text` without the bundle line), 201. 400 for empty text (or
  // text with no letters or digits to name the file by, or a `force` that is
  // not a boolean); 409 when the file exists and `force` is not given. A
  // written idea records `idea` in the action log (lib/log.mjs), with
  // `via: "ui"`, its bundle and its file.
  app.post("/api/ideas", async (c) => {
    const body = await c.req.json().catch(() => null);
    const text = body?.text;
    if (typeof text !== "string" || !text.trim())
      return c.json({ error: "The idea is empty." }, 400);
    if (!draftKey(text))
      return c.json({ error: "The idea has no letters or digits to name its file by." }, 400);
    if (body.force != null && typeof body.force !== "boolean")
      return c.json({ error: "force is not true or false" }, 400);
    const written = writeIdea(repoRoot, text, body.force === true);
    const shown = path.relative(repoRoot, written.file);
    if (!written.written)
      return c.json({ error: `${shown} exists; edit it, or write over it` }, 409);
    recordAction(repoRoot, {
      action: "idea",
      via: "ui",
      bundle: written.bundle,
      details: { file: shown },
    });
    return c.json(
      {
        file: path.basename(written.file),
        path: shown,
        text: withoutBundleLine(readFileSync(written.file, "utf8")),
        bundle: written.bundle,
      },
      201,
    );
  });
  // PUT /api/ideas/:file: { text }: write an existing idea's new text to
  // .factory/ideas/<file>, under the same file name even when its first line
  // changes, keeping the file's own bundle line (an idea with none stays
  // without one) and ignoring any bundle line in the body, and give { file,
  // path, text, bundle } (`text` without the bundle line); its images and
  // bundle record stay as they are. 400 for a name that is not an idea's file
  // name (a path separator, `..` or no `.md` ending), a `text` that is not a
  // string or is empty once any bundle line is removed; 404 for no such idea.
  // A write records `idea-edited` in the action log (lib/log.mjs), with the
  // idea's bundle and file.
  app.put("/api/ideas/:file", async (c) => {
    const file = c.req.param("file");
    if (!isPacketName(file)) return c.json({ error: "not an idea's file name" }, 400);
    const body = await c.req.json().catch(() => null);
    if (typeof body?.text !== "string") return c.json({ error: "text is not a string" }, 400);
    // A bundle line in the body is dropped: the idea keeps its own bundle.
    const text = withoutBundleLine(body.text).trim();
    if (!text) return c.json({ error: "The idea is empty." }, 400);
    const full = path.join(ideasDir, file);
    if (!existsSync(full)) return c.json({ error: "no such idea" }, 404);
    const bundle = bundleOf(readFileSync(full, "utf8"));
    writeFileSync(full, bundle ? `${text}\n\n${bundleLine(bundle)}\n` : `${text}\n`);
    recordAction(repoRoot, {
      action: "idea-edited",
      via: "ui",
      bundle,
      details: { file: path.relative(repoRoot, full) },
    });
    return c.json({ file, path: path.relative(repoRoot, full), text: `${text}\n`, bundle });
  });
  imageRoutes("ideas");
  imageRoutes("packets");

  // POST /webhook/github: a GitHub webhook delivery from `gh webhook forward`
  // (startForwarder() in lib/ui-github.mjs). 401 unless X-Hub-Signature-256 is
  // the body's HMAC-SHA256 with the secret the server made at start
  // (signedBy()); then `issues` (opened, reopened, edited, labeled,
  // unlabeled; closed, deleted, transferred) and `pull_request` deliveries
  // update the server's copy (applyDelivery()), a merged factory/ PR's being
  // recorded in the action log as `merged` at its `merged_at` (the copy's
  // listener in createApp(), recordMerges()), and any other event changes
  // nothing (204); 400 for a malformed body; 404 when createApp() was given no
  // webhookSecret.
  app.post("/webhook/github", async (c) => {
    if (webhookSecret === undefined) return c.json({ error: "no such route" }, 404);
    const body = Buffer.from(await c.req.arrayBuffer());
    if (!signedBy(webhookSecret, body, c.req.header("x-hub-signature-256")))
      return c.json({ error: "the signature is missing or wrong" }, 401);
    let payload;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return c.json({ error: "the body is not JSON" }, 400);
    }
    const applied = applyDelivery(github, c.req.header("x-github-event") ?? "", payload);
    if (applied !== true) return c.json({ error: applied.error }, 400);
    return c.body(null, 204);
  });

  // Builds approved before the server (re)started are picked up at once.
  queue.run();

  // Any other /api/ path: 404.
  app.all("/api/*", (c) => c.json({ error: "no such route" }, 404));

  // Anything else: the built app's file in ui/dist/, index.html for unknown
  // paths, or PLACEHOLDER while ui/dist/ is not built.
  app.get("*", (c) => {
    const index = path.join(distDir, "index.html");
    if (!existsSync(index)) return c.html(PLACEHOLDER);
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      // a malformed escape: serve index.html
    }
    const wanted = path.resolve(distDir, `.${pathname}`);
    const inside = wanted.startsWith(`${path.resolve(distDir)}${path.sep}`);
    const file = inside && existsSync(wanted) && statSync(wanted).isFile() ? wanted : index;
    const type =
      TYPES[/** @type {keyof typeof TYPES} */ (path.extname(file))] ?? "application/octet-stream";
    return c.body(readFileSync(file), 200, { "content-type": type });
  });

  return app;
}

/**
 * Makes SIGINT exit `proc` with code 130 and SIGTERM with code 143 (128 plus
 * the signal's number). A build job runs in the server's process, and its
 * sandbox's SandboxManager.initialize() (@anthropic-ai/sandbox-runtime)
 * registers SIGINT/SIGTERM handlers that start an async cleanup and never
 * exit; once a signal has a listener Node no longer exits on it, so without
 * these the server would keep running after Ctrl-C. Exiting runs the 'exit'
 * handlers: startUi()'s stops `gh webhook forward`, and the sandbox's does its
 * own cleanup. It uses `on`, not `once`, so a later sandbox registration
 * cannot leave a signal without an exiting handler.
 * @param {Pick<NodeJS.Process, "on" | "exit">} [proc]
 */
export function exitOnSignals(proc = process) {
  proc.on("SIGINT", () => proc.exit(130));
  proc.on("SIGTERM", () => proc.exit(143));
}

// Whether startUi() has installed exitOnSignals() in this process.
let signalsHandled = false;

/**
 * Starts `zymase ui` on 127.0.0.1 only: on `port` (DEFAULT_PORT, 4747, unless
 * `--port <n>` gives another), or on a free port when that one is taken.
 * Resolves with the URL to open, which bin/zymase.mjs prints. Its jobs run
 * in this process (createJobs(), kept in memory only), so stopping the
 * server (Ctrl-C) ends them, and the job list goes with it; drafts and runs
 * stay on disk as usual. SIGINT (Ctrl-C) and SIGTERM stop the server, with
 * exit code 130 or 143, even after a build has run (exitOnSignals()).
 *
 * Under `zymase ui --watch` (lib/ui-watch.mjs), which starts it with an IPC
 * channel, it sends { type: "listening", port, url } once listening, takes
 * { type: "update", commit, subject } when a new commit is built, shows it on
 * GET /api/server/events, and exits with code 0 once no job is running or
 * waiting, for the supervisor to start the new code.
 *
 * `allowHosts` (`--allow-host <name>`, default none) goes to createApp()'s
 * Host check, for a reverse proxy on this machine such as `tailscale serve`;
 * the server still listens on 127.0.0.1 only.
 * @param {{ port?: number, cwd?: string, allowHosts?: string[] }} [options]
 */
export async function startUi({ port = DEFAULT_PORT, cwd = process.cwd(), allowHosts = [] } = {}) {
  const repoRoot = checkoutRoot(cwd);
  if (!repoRoot) throw new Error(`${cwd} is not in a git checkout`);
  let listening = 0;
  const jobs = createJobs();
  const serverState = createServerState();
  const gh = ghIn(repoRoot);
  const github = createGithubCache(gh);
  const webhookSecret = randomBytes(32).toString("hex");
  // GitHub's owner/name, looked up once: for the page title and for the forwarder.
  /** @type {string | undefined} */
  let ghRepo;
  /** @type {unknown} */
  let ghRepoError;
  try {
    ghRepo = await ghRepoName(gh);
  } catch (e) {
    ghRepoError = e;
  }
  const app = createApp({
    repoRoot,
    repo: ghRepo ?? path.basename(repoRoot),
    jobs,
    port: () => listening,
    server: serverState,
    gh,
    github,
    webhookSecret,
    allowHosts,
  });
  const server = createAdaptorServer({ fetch: app.fetch });
  /** @param {number} p */
  const listen = (p) =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(p, "127.0.0.1", () => {
        server.off("error", reject);
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : p);
      });
    });
  // 127.0.0.1 only, so other machines cannot reach the API. Only a taken port
  // (EADDRINUSE) falls back to a free one (port 0); any other error throws.
  try {
    listening = /** @type {number} */ (await listen(port));
  } catch (e) {
    if (/** @type {any} */ (e)?.code !== "EADDRINUSE") throw e;
    listening = /** @type {number} */ (await listen(0));
  }
  const url = `http://127.0.0.1:${listening}/`;
  // GitHub's deliveries come through gh webhook forward, started once
  // listening; without it, the copy is fetched as before and the pages show
  // why it is not kept in sync. When gh cannot find the repository the
  // forwarder is never started (nor retried), and syncError says so.
  let stopForwarder = () => {};
  try {
    if (ghRepo === undefined) throw ghRepoError;
    stopForwarder = startForwarder({
      github,
      repo: ghRepo,
      // The forwarder runs on this machine, so it keeps the loopback URL even
      // when the app is opened through a proxy (`--allow-host`).
      url: `http://127.0.0.1:${listening}/webhook/github`,
      secret: webhookSecret,
    }).stop;
  } catch (e) {
    github.setSyncError(
      `not syncing with GitHub: could not find the repository: ${ghFailure(e)}; ${FORWARDER_HINT}`,
    );
  }
  server.once("close", () => stopForwarder());
  process.once("exit", () => stopForwarder());
  if (!signalsHandled) {
    signalsHandled = true;
    exitOnSignals();
  }
  if (process.send) {
    /** @type {() => void} */
    let cancel = () => {};
    process.on("message", (/** @type {any} */ message) => {
      if (message?.type !== "update") return;
      serverState.setUpdate({ commit: String(message.commit), subject: String(message.subject) });
      cancel();
      cancel = whenIdle(jobs, () => process.exit(0));
    });
    process.send({ type: "listening", port: listening, url });
  }
  return { url, port: listening, server };
}
