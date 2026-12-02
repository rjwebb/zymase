// @ts-check
/**
 * `zymase ui`: a local web server (Hono, served by @hono/node-server) for the
 * React app in ui/, which starts draft, revise, check, post and build jobs
 * in this process (lib/ui-jobs.mjs), streams their events, and takes answers
 * to their questions.
 *
 * The open issues and the factory/ PRs come from a copy kept in this
 * process's memory (lib/ui-github.mjs), not from gh on each request: it is
 * fetched at the first request that needs it, again when a post or build
 * job ends, and on POST /api/github/refresh, and open pages hear of its
 * changes on GET /api/github/events. startUi() keeps it in sync from
 * GitHub's webhook events through `gh webhook forward` (the cli/gh-webhook
 * extension), which delivers them to POST /webhook/github signed with a
 * secret made at each start; when the forwarder cannot run (no extension,
 * no admin rights on the repository, another forwarder running for it),
 * GET /api/ideas and GET /api/prs carry syncError saying why, and the copy
 * is fetched as above, with no timer.
 *
 *   GET  /api/jobs                 the jobs, oldest first, each with `ref` (what the Work
 *                                  screen finds its piece of work by) and `commandLine`
 *                                  (the same command at a terminal)
 *   POST /api/jobs                 { command, target, comment?, opts? }: start a job
 *                                  (400 for input zymase would reject, 409 for a clash)
 *   DELETE /api/jobs               remove the jobs that have ended: { cleared }
 *   POST /api/jobs/:id/stop        stop a running or waiting job (409 once it has ended);
 *                                  it ends with exit code 130
 *   GET  /api/jobs/:id/events      server-sent events: every event so far, then new ones,
 *                                  ending after `exit`
 *   POST /api/jobs/:id/answers     { answers: string[] } or { confirm: boolean }
 *                                  (409 when the job is not waiting)
 *   GET  /api/packets              the drafts in .factory/packets/, with their lint results
 *   GET  /api/packets/:file        one draft's text
 *   PUT  /api/packets/:file        { text }: write one draft
 *   GET  /api/runs                 the runs in .factory/runs/, newest first
 *   GET  /api/ideas                { local: [{ file, path, title, text, stage, issue? }],
 *                                  issues: [{ number, title, url }], issuesError? }: the
 *                                  local ideas in .factory/ideas/ with their stage (idea,
 *                                  draft or posted as issue), and the open issues with no
 *                                  draft, as `zymase idea` lists them, from the GitHub
 *                                  copy; when gh failed, issuesError says why, the
 *                                  issues are the last ones fetched, and the local
 *                                  ideas still come
 *   POST /api/ideas                { text, force? }: write .factory/ideas/<key>.md as
 *                                  `zymase idea` does (400 for empty text, 409 when the
 *                                  file exists and force is not given)
 *   GET  /api/prs                  { prs: [{ number, title, url, state, headRefName }],
 *                                  prsError? }: the PRs in any state from factory/
 *                                  branches, from the GitHub copy; when gh failed,
 *                                  prsError says why and prs are the last ones fetched
 *                                  (none, if none were)
 *   POST /api/github/refresh       fetch the GitHub copy again: { issuesError?, prsError? }
 *   GET  /api/github/events        server-sent events: a `changed` event each time the
 *                                  GitHub copy changes
 *   GET  /api/server/events        server-sent events: a `server` event with { id, update }
 *                                  at once and each time `update` changes. `id` is new each
 *                                  time the server starts, so a page that sees it change
 *                                  reloads; `update` is null, or { commit, subject } when
 *                                  `zymase ui --watch` has built a new commit and the
 *                                  server restarts once no job is running or waiting
 *   POST /webhook/github        a GitHub webhook delivery from the forwarder, outside the
 *                                  token: 401 unless X-Hub-Signature-256 is the body's
 *                                  HMAC-SHA256 with the webhook secret (checked before
 *                                  the body is parsed), 404 with no secret; `issues` and
 *                                  `pull_request` events change the GitHub copy, others
 *                                  and `ping` get 204 and change nothing, a malformed
 *                                  body gets 400
 *   anything else               the built app (ui/dist/), index.html for unknown paths
 *
 * It runs claude and gh with the operator's logins, so it listens on
 * 127.0.0.1 only, every /api request must carry the token printed at start
 * (the x-zymase-token header, or ?token= on the events stream) or gets 401,
 * the webhook route takes only deliveries signed with the webhook secret,
 * and a request whose Host is not 127.0.0.1:<port> or localhost:<port> gets
 * 403, against DNS rebinding.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { checkoutRoot, loadConfig } from "./factory.mjs";
import { draftKey, lint, listIdeas, readDraft, writeIdea } from "./packet.mjs";
import { ghFailure, ghIn, ghRepoName } from "./packet-command.mjs";
import { createGithubCache, startForwarder } from "./ui-github.mjs";
import { createJobs, jobView, validateJob } from "./ui-jobs.mjs";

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

/** The port `zymase ui` tries first. */
export const DEFAULT_PORT = 4747;

/** The built app, in the package's own directory rather than the checkout's. */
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

/** The page served when ui/dist/ has not been built. */
const PLACEHOLDER = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>zymase ui</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto">
<h1>zymase ui</h1>
<p>The web app is not built. In the zymase package, run <code>pnpm run build:ui</code> and reload.</p>
<p>The API works without it; send the token in the <code>x-zymase-token</code> header:</p>
<ul>
<li><code>GET /api/jobs</code>, <code>POST /api/jobs</code>, <code>DELETE /api/jobs</code></li>
<li><code>POST /api/jobs/:id/stop</code></li>
<li><code>GET /api/jobs/:id/events?token=…</code> (server-sent events)</li>
<li><code>POST /api/jobs/:id/answers</code></li>
<li><code>GET /api/packets</code>, <code>GET</code> and <code>PUT /api/packets/:file</code></li>
<li><code>GET /api/runs</code></li>
<li><code>GET /api/ideas</code>, <code>POST /api/ideas</code></li>
<li><code>GET /api/prs</code></li>
<li><code>POST /api/github/refresh</code></li>
<li><code>GET /api/github/events?token=…</code> (server-sent events)</li>
<li><code>GET /api/server/events?token=…</code> (server-sent events)</li>
</ul>
</body>
</html>
`;

/**
 * Whether `given` is the token, compared in constant time.
 * @param {string | undefined} given
 * @param {string} token
 */
function tokenMatches(given, token) {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Whether `given` (an X-Hub-Signature-256 header) is `sha256=` and the
 * HMAC-SHA256 of `body` with `secret`, compared in constant time.
 * @param {string | undefined} given
 * @param {Buffer} body
 * @param {string} secret
 */
export function signatureMatches(given, body, secret) {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Changes the GitHub copy as a webhook delivery of `event` says: an issue
 * opened, edited, relabelled or reopened is upserted, and one closed, deleted
 * or transferred removed; a pull request is upserted with the state gh pr
 * list would give it. Other events and actions change nothing. Returns false
 * when the payload lacks what its event needs.
 * @param {ReturnType<typeof createGithubCache>} github
 * @param {string} event the X-GitHub-Event header
 * @param {any} payload
 */
export function applyDelivery(github, event, payload) {
  if (event === "issues") {
    const issue = payload?.issue;
    if (typeof issue?.number !== "number" || typeof payload.action !== "string") return false;
    if (issue.pull_request) return true;
    if (["closed", "deleted", "transferred"].includes(payload.action)) {
      github.removeIssue(issue.number);
    } else if (["opened", "reopened", "edited", "labeled", "unlabeled"].includes(payload.action)) {
      if (issue.state !== undefined && issue.state !== "open") return true;
      if (typeof issue.title !== "string" || typeof issue.html_url !== "string") return false;
      github.upsertIssue({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        labels: (Array.isArray(issue.labels) ? issue.labels : []).map(
          (/** @type {{ name: string }} */ { name }) => ({ name }),
        ),
      });
    }
    return true;
  }
  if (event === "pull_request") {
    const pr = payload?.pull_request;
    if (
      typeof pr?.number !== "number" ||
      typeof pr.title !== "string" ||
      typeof pr.html_url !== "string" ||
      typeof pr.head?.ref !== "string"
    )
      return false;
    github.upsertPr({
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      headRefName: pr.head.ref,
      state: pr.merged === true ? "MERGED" : pr.state === "closed" ? "CLOSED" : "OPEN",
    });
    return true;
  }
  return true;
}

/**
 * Whether `name` is a draft's file name in .factory/packets/: no path
 * separator, no `..`, and a `.md` ending.
 * @param {string} name
 */
export function isPacketName(name) {
  return /^[^/\\]+\.md$/.test(name) && !name.includes("..");
}

/**
 * The app. `server` is this server's identity and pending update, for
 * GET /api/server/events. `gh` runs gh for the ideas' issue list and the PR list; the default runs it in
 * `repoRoot` with the operator's login. `github` is the copy of those lists the routes
 * read (lib/ui-github.mjs), by default one over `gh`. `webhookSecret` is the secret
 * GitHub's deliveries to POST /webhook/github are signed with; without it that route
 * answers 404.
 * @param {{ repoRoot: string, jobs: ReturnType<typeof createJobs>, token: string, distDir?: string, port: number | (() => number), gh?: import("./packet-command.mjs").Gh, github?: ReturnType<typeof createGithubCache>, server?: ReturnType<typeof createServerState>, webhookSecret?: string }} options
 */
export function createApp({
  repoRoot,
  jobs,
  token,
  distDir = DIST_DIR,
  port,
  gh = ghIn(repoRoot),
  github = createGithubCache(gh),
  server = createServerState(),
  webhookSecret,
}) {
  const packetsDir = path.join(repoRoot, ".factory", "packets");
  const runsDir = path.join(repoRoot, ".factory", "runs");
  const app = new Hono();

  /**
   * Fetches the GitHub copy again once `job` has ended.
   * @param {import("./ui-jobs.mjs").Job} job
   */
  async function refreshAfter(job) {
    while (job.state !== "done") await jobs.nextEvent(job);
    github.refresh();
  }

  app.use("*", async (c, next) => {
    const p = typeof port === "function" ? port() : port;
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    if (host !== `127.0.0.1:${p}` && host !== `localhost:${p}`) return c.text("Forbidden", 403);
    await next();
  });
  app.use("/api/*", async (c, next) => {
    const given = c.req.header("x-zymase-token") || c.req.query("token");
    if (!tokenMatches(given, token)) return c.json({ error: "a missing or wrong token" }, 401);
    await next();
  });

  // GitHub's deliveries, through `gh webhook forward`, which cannot send the
  // token; each must be signed with the webhook secret instead.
  app.post("/webhook/github", async (c) => {
    if (!webhookSecret) return c.json({ error: "no such route" }, 404);
    const body = Buffer.from(await c.req.arrayBuffer());
    if (!signatureMatches(c.req.header("x-hub-signature-256"), body, webhookSecret))
      return c.json({ error: "a missing or wrong signature" }, 401);
    let payload;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return c.json({ error: "the body is not JSON" }, 400);
    }
    const applied = applyDelivery(github, c.req.header("x-github-event") ?? "", payload);
    return applied ? c.body(null, 204) : c.json({ error: "a malformed delivery" }, 400);
  });

  /** @param {import("./ui-jobs.mjs").Job} job */
  const view = (job) => jobView(job, repoRoot);
  app.get("/api/jobs", (c) => c.json(jobs.list().map(view)));
  app.delete("/api/jobs", (c) => c.json({ cleared: jobs.clear() }));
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
    // Post opens issues and build opens PRs, so the GitHub copy is fetched again when one ends.
    if (started.job.command === "post" || started.job.command === "build")
      refreshAfter(started.job);
    return c.json(view(started.job), 201);
  });
  app.get("/api/jobs/:id", (c) => {
    const job = jobs.get(c.req.param("id"));
    return job ? c.json(view(job)) : c.json({ error: "no such job" }, 404);
  });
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
          await stream.writeSSE({ id: String(i), data: JSON.stringify(event) });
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
  app.post("/api/jobs/:id/stop", (c) => {
    const r = jobs.stop(c.req.param("id"));
    return r.status === 200 ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
  });
  app.post("/api/jobs/:id/answers", async (c) => {
    const body = await c.req.json().catch(() => null);
    const r = jobs.answer(c.req.param("id"), body);
    return r.status === 200 ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
  });

  app.get("/api/packets", (c) => {
    if (!existsSync(packetsDir)) return c.json([]);
    const config = loadConfig(repoRoot);
    const files = readdirSync(packetsDir)
      .filter((f) => f.endsWith(".md") && !f.endsWith(".body.md"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return c.json(
      files.map((file) => {
        const draft = readDraft(readFileSync(path.join(packetsDir, file), "utf8"));
        const { missing, warnings } = lint(draft.packet, draft.missing, draft.repeated, config);
        return {
          file,
          path: path.join(".factory", "packets", file),
          title: draft.title,
          issue: draft.issue,
          part: draft.part,
          of: draft.of,
          missing,
          warnings,
        };
      }),
    );
  });
  app.get("/api/packets/:file", (c) => {
    const file = c.req.param("file");
    if (!isPacketName(file)) return c.json({ error: "not a draft's file name" }, 400);
    const full = path.join(packetsDir, file);
    if (!existsSync(full)) return c.json({ error: "no such draft" }, 404);
    return c.json({ file, text: readFileSync(full, "utf8") });
  });
  app.put("/api/packets/:file", async (c) => {
    const file = c.req.param("file");
    if (!isPacketName(file)) return c.json({ error: "not a draft's file name" }, 400);
    const body = await c.req.json().catch(() => null);
    if (typeof body?.text !== "string") return c.json({ error: "text is not a string" }, 400);
    const full = path.join(packetsDir, file);
    if (!existsSync(full)) return c.json({ error: "no such draft" }, 404);
    writeFileSync(full, body.text);
    return c.json({ file, text: body.text });
  });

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
        });
      } catch {
        // a record being written, or not JSON; left out
      }
    }
    runs.sort((a, b) => b.finishedAt - a.finishedAt);
    return c.json(runs);
  });

  app.get("/api/ideas", (c) => {
    const { issues, issuesError, syncError } = github.issues();
    const listed = listIdeas(repoRoot, issues);
    return c.json({
      local: listed.local.map((idea) => ({
        file: path.basename(idea.file),
        path: path.relative(repoRoot, idea.file),
        title: idea.title,
        text: readFileSync(idea.file, "utf8"),
        stage: idea.stage.stage,
        ...(idea.stage.stage === "posted" ? { issue: idea.stage.issue } : {}),
      })),
      issues: listed.issues.map(({ number, title, url }) => ({ number, title, url })),
      ...(issuesError === undefined ? {} : { issuesError }),
      ...(syncError === undefined ? {} : { syncError }),
    });
  });
  app.get("/api/prs", (c) => c.json(github.prs()));
  app.post("/api/github/refresh", (c) => c.json(github.refresh()));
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
              data: JSON.stringify({ id: server.id, update: server.update }),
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
  app.post("/api/ideas", async (c) => {
    const body = await c.req.json().catch(() => null);
    const text = body?.text;
    if (typeof text !== "string" || !text.trim())
      return c.json({ error: "The idea is empty." }, 400);
    if (!draftKey(text))
      return c.json({ error: "The idea has no letters or digits to name its file by." }, 400);
    if (body.force != null && typeof body.force !== "boolean")
      return c.json({ error: "force is not true or false" }, 400);
    const { file, written } = writeIdea(repoRoot, text, body.force === true);
    const shown = path.relative(repoRoot, file);
    if (!written) return c.json({ error: `${shown} exists; edit it, or write over it` }, 409);
    return c.json(
      { file: path.basename(file), path: shown, text: readFileSync(file, "utf8") },
      201,
    );
  });

  app.all("/api/*", (c) => c.json({ error: "no such route" }, 404));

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
 * Keeps `github` in sync with the repository through `gh webhook forward`
 * to POST /webhook/github on `port`, stopping it when `server` closes or
 * the process exits. When the repository cannot be named, or the forwarder
 * fails, `github`'s syncError says why, and the copy is still fetched at the
 * first request, after post and build jobs and on a refresh.
 * @param {{ gh: import("./packet-command.mjs").Gh, github: ReturnType<typeof createGithubCache>, server: import("node:events").EventEmitter, repoRoot: string, port: number, secret: string }} options
 */
function syncFromWebhooks({ gh, github, server, repoRoot, port, secret }) {
  let repo;
  try {
    repo = ghRepoName(gh);
  } catch (e) {
    github.setSyncError(`not syncing with GitHub: could not name the repository: ${ghFailure(e)}`);
    return;
  }
  const forwarder = startForwarder({
    github,
    repo,
    url: `http://127.0.0.1:${port}/webhook/github`,
    secret,
    cwd: repoRoot,
  });
  server.once("close", forwarder.stop);
  process.once("exit", forwarder.stop);
}

/**
 * Starts `zymase ui` on 127.0.0.1: on `port`, or on a free port when that one
 * is taken. Resolves with the URL to open, which carries the token. `token`
 * is the one to use (`zymase ui --watch` keeps one across restarts); a random
 * one by default.
 *
 * Under `zymase ui --watch` (lib/ui-watch.mjs), which starts it with an IPC
 * channel, it sends { type: "listening", port, url } once listening, takes
 * { type: "update", commit, subject } when a new commit is built, shows it on
 * GET /api/server/events, and exits with code 0 once no job is running or
 * waiting, for the supervisor to start the new code.
 * @param {{ port?: number, cwd?: string, token?: string }} [options]
 */
export async function startUi({
  port = DEFAULT_PORT,
  cwd = process.cwd(),
  token = randomBytes(24).toString("base64url"),
} = {}) {
  const repoRoot = checkoutRoot(cwd);
  if (!repoRoot) throw new Error(`${cwd} is not in a git checkout`);
  let listening = 0;
  const jobs = createJobs();
  const serverState = createServerState();
  const gh = ghIn(repoRoot);
  const github = createGithubCache(gh);
  const webhookSecret = randomBytes(24).toString("hex");
  const app = createApp({
    repoRoot,
    jobs,
    token,
    port: () => listening,
    server: serverState,
    gh,
    github,
    webhookSecret,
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
  try {
    listening = /** @type {number} */ (await listen(port));
  } catch (e) {
    if (/** @type {any} */ (e)?.code !== "EADDRINUSE") throw e;
    listening = /** @type {number} */ (await listen(0));
  }
  const url = `http://127.0.0.1:${listening}/?token=${token}`;
  syncFromWebhooks({ gh, github, server, repoRoot, port: listening, secret: webhookSecret });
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
  return { url, port: listening, token, server };
}
