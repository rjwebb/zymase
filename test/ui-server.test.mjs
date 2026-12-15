// @ts-check
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  addToBundle,
  bundleLine,
  createBundle,
  isBundleId,
  queueBuild,
  queueOf,
  readBundle,
  setBundleDraft,
} from "../lib/bundle.mjs";
import { queryLog, recordAction } from "../lib/log.mjs";
import { renderDraft } from "../lib/packet.mjs";
import { createJobs, validateJob } from "../lib/ui-jobs.mjs";
import { createApp, createServerState, whenIdle } from "../lib/ui-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const port = 4747;
const host = `127.0.0.1:${port}`;

/**
 * An app over a job registry whose runner is `runner`, with no port bound.
 * @param {(job: any, io: any) => Promise<number>} runner
 * @param {string} [distDir]
 */
function setup(runner, distDir = path.join(here, "fixtures", "no-such-dist")) {
  const jobs = createJobs({ runner });
  // A build job's end refreshes the GitHub copy; these tests keep gh off the network.
  const gh = () => {
    throw new Error("no gh in these tests");
  };
  const app = createApp({ repoRoot, jobs, distDir, port, gh });
  /**
   * @param {string} url
   * @param {{ method?: string, body?: any, headers?: Record<string, string> }} [init]
   */
  const request = (url, init = {}) =>
    app.request(url, {
      method: init.method ?? "GET",
      headers: {
        host,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { app, jobs, request };
}

/** The hex HMAC-SHA256 of `body` with `key`, as GitHub signs a webhook delivery. */
const hmac = (/** @type {string} */ key, /** @type {string} */ body) =>
  createHmac("sha256", key).update(body).digest("hex");

/** The events in a server-sent-events body, in order. */
const sseEvents = (/** @type {string} */ body) =>
  body
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5)));

describe("GET /api/runs/leftovers/:issue", () => {
  it("gives the worktrees and branches an earlier run of the issue left, with no result.json", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-leftovers-"));
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "a");
    const worktree = path.join(root, ".claude", "worktrees", "factory-71-393b8db0");
    git("worktree", "add", "-q", "-b", "factory/71-393b8db0-job-view", worktree);
    git("branch", "factory/710-x");
    const jobs = createJobs({ runner: async () => 0 });
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot: root, jobs, port, gh });
    const get = (/** @type {string} */ url) => app.request(url, { headers: { host } });

    const res = await get("/api/runs/leftovers/71");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      worktrees: [worktree],
      branches: ["factory/71-393b8db0-job-view"],
    });
    expect(await (await get("/api/runs/leftovers/72")).json()).toEqual({
      worktrees: [],
      branches: [],
    });
    expect((await get("/api/runs/leftovers/x")).status).toBe(400);
  });

  it("names the factory/ branch checked out in a leftover worktree, never a branch of another name", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-leftovers-"));
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "a");
    const worktrees = path.join(root, ".claude", "worktrees");
    git("worktree", "add", "-q", "-b", "factory/old-name", path.join(worktrees, "factory-73"));
    git("worktree", "add", "-q", "-b", "fix/mine", path.join(worktrees, "factory-74-393b8db0"));
    const jobs = createJobs({ runner: async () => 0 });
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot: root, jobs, port, gh });
    const get = (/** @type {string} */ url) => app.request(url, { headers: { host } });

    expect(await (await get("/api/runs/leftovers/73")).json()).toEqual({
      worktrees: [path.join(worktrees, "factory-73")],
      branches: ["factory/old-name"],
    });
    expect(await (await get("/api/runs/leftovers/74")).json()).toEqual({
      worktrees: [path.join(worktrees, "factory-74-393b8db0")],
      branches: [],
    });
  });
});

describe("the zymase ui server", () => {
  it("stops a job on POST /api/jobs/:id/stop, and clears ended jobs on DELETE /api/jobs", async () => {
    const { jobs, request } = setup(
      (_job, io) =>
        new Promise((resolve) =>
          io.signal?.addEventListener("abort", () => resolve(130), { once: true }),
        ),
    );
    // An issue no bundle in this checkout's .factory/ holds, so its ref is its number.
    const started = await request("/api/jobs", {
      method: "POST",
      body: { command: "build", target: "999912" },
    });
    const job = await started.json();
    expect(job).toMatchObject({ ref: "999912", commandLine: "pnpm exec zymase build 999912" });
    const stopped = await request(`/api/jobs/${job.id}/stop`, { method: "POST" });
    expect(stopped.status).toBe(200);
    await vi.waitFor(() => expect(jobs.get(job.id)?.state).toBe("done"));
    const listed = await (await request("/api/jobs")).json();
    expect(listed[0]).toMatchObject({ stopped: true, exitCode: 130 });
    expect((await request(`/api/jobs/${job.id}/stop`, { method: "POST" })).status).toBe(409);
    expect((await request("/api/jobs/99/stop", { method: "POST" })).status).toBe(404);

    const cleared = await request("/api/jobs", { method: "DELETE" });
    expect(await cleared.json()).toEqual({ cleared: 1 });
    expect(await (await request("/api/jobs")).json()).toEqual([]);
  });

  it("serves an API request with no token, and refuses one with a foreign Host", async () => {
    const { app } = setup(async () => 0);
    const ok = await app.request("/api/jobs", { headers: { host } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual([]);
    const viaLocalhost = await app.request("/api/jobs", { headers: { host: `localhost:${port}` } });
    expect(viaLocalhost.status).toBe(200);
    const foreign = await app.request("/api/jobs", { headers: { host: "evil.example:4747" } });
    expect(foreign.status).toBe(403);
  });

  it("serves a Host that allowHosts names exactly, with or without a port, and refuses others", async () => {
    const jobs = createJobs({ runner: async () => 0 });
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot, jobs, port, gh, allowHosts: ["mac.tailnet.ts.net"] });
    const status = async (/** @type {string} */ h) =>
      (await app.request("/api/jobs", { headers: { host: h } })).status;
    expect(await status("mac.tailnet.ts.net")).toBe(200);
    expect(await status("mac.tailnet.ts.net:443")).toBe(200);
    expect(await status("MAC.Tailnet.ts.net")).toBe(200);
    expect(await status(`127.0.0.1:${port}`)).toBe(200);
    expect(await status("other.tailnet.ts.net")).toBe(403);
    expect(await status("evil.mac.tailnet.ts.net")).toBe(403);
    expect(await status("mac.tailnet.ts.net.evil.example")).toBe(403);
  });

  it("runs a job that asks questions, takes the answers and streams its events", async () => {
    /** @type {{ q: string, a: string }[][]} */
    const received = [];
    const session = { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } };
    const { jobs, request } = setup(async (_job, io) => {
      io.out("line one");
      io.err("line two");
      io.onEvent(session);
      received.push(await io.ask(["First?", "Second?"]));
      return 0;
    });
    const started = await request("/api/jobs", {
      method: "POST",
      body: { command: "draft", target: "12" },
    });
    expect(started.status).toBe(201);
    const job = await started.json();
    expect(job).toMatchObject({ command: "draft", target: "12" });

    await vi.waitFor(() => expect(jobs.get(job.id)?.state).toBe("waiting"));
    const listed = await (await request("/api/jobs")).json();
    expect(listed[0]).toMatchObject({ id: job.id, state: "waiting" });

    const answered = await request(`/api/jobs/${job.id}/answers`, {
      method: "POST",
      body: { answers: ["yes", ""] },
    });
    expect(answered.status).toBe(200);
    await vi.waitFor(() => expect(jobs.get(job.id)?.state).toBe("done"));
    expect(received).toEqual([
      [
        { q: "First?", a: "yes" },
        { q: "Second?", a: "" },
      ],
    ]);
    expect(jobs.get(job.id)?.exitCode).toBe(0);

    const again = await request(`/api/jobs/${job.id}/answers`, {
      method: "POST",
      body: { answers: ["late"] },
    });
    expect(again.status).toBe(409);

    const stream = await request(`/api/jobs/${job.id}/events`);
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const streamed = sseEvents(await stream.text());
    expect(streamed.map((e) => e.type)).toEqual([
      "out",
      "err",
      "session",
      "questions",
      "answered",
      "exit",
    ]);
    for (const e of streamed) expect(typeof e.at).toBe("number");
  });

  it("starts a brainstorm of an idea file, and ends its questions when the answers say end", async () => {
    /** @type {any[]} */
    const received = [];
    const { jobs, request } = setup(async (_job, io) => {
      received.push(await io.ask(["Who?", "When?"]));
      return 0;
    });
    const started = await request("/api/jobs", {
      method: "POST",
      body: { command: "brainstorm", target: ".factory/ideas/add-a-dark-mode.md" },
    });
    expect(started.status).toBe(201);
    const job = await started.json();
    expect(job).toMatchObject({
      command: "brainstorm",
      target: path.join(repoRoot, ".factory", "ideas", "add-a-dark-mode.md"),
      ref: "add-a-dark-mode",
      commandLine: "pnpm exec zymase brainstorm .factory/ideas/add-a-dark-mode.md",
    });
    // A draft of the idea it is about to overwrite waits for it.
    const draft = await request("/api/jobs", {
      method: "POST",
      body: { command: "draft", target: ".factory/ideas/add-a-dark-mode.md" },
    });
    expect(draft.status).toBe(409);
    await vi.waitFor(() => expect(jobs.get(job.id)?.state).toBe("waiting"));
    const answered = await request(`/api/jobs/${job.id}/answers`, {
      method: "POST",
      body: { answers: ["me"], end: true },
    });
    expect(answered.status).toBe(200);
    await vi.waitFor(() => expect(jobs.get(job.id)?.state).toBe("done"));
    expect([...received[0]]).toEqual([
      { q: "Who?", a: "me" },
      { q: "When?", a: "" },
    ]);
    expect(received[0].ended).toBe(true);
    const issue = await request("/api/jobs", {
      method: "POST",
      body: { command: "brainstorm", target: "12" },
    });
    expect(issue.status).toBe(400);
  });

  it("refuses a second build of an issue while the first runs", async () => {
    /** @type {() => void} */
    let release = () => {};
    const blocked = new Promise((resolve) => {
      release = () => resolve(0);
    });
    const { jobs, request } = setup(async () => /** @type {Promise<number>} */ (blocked));
    const first = await request("/api/jobs", {
      method: "POST",
      body: { command: "build", target: "7" },
    });
    expect(first.status).toBe(201);
    const second = await request("/api/jobs", {
      method: "POST",
      body: { command: "build", target: "7" },
    });
    expect(second.status).toBe(409);
    const other = await request("/api/jobs", {
      method: "POST",
      body: { command: "build", target: "8" },
    });
    expect(other.status).toBe(201);
    release();
    const { id } = await first.json();
    await vi.waitFor(() => expect(jobs.get(id)?.state).toBe("done"));
  });

  it("rejects a packet name outside the packets directory and a budget that is not a number", async () => {
    const { request } = setup(async () => 0);
    const outside = await request("/api/packets/..%2Fx.md", {
      method: "PUT",
      body: { text: "# x\n" },
    });
    expect(outside.status).toBe(400);
    const budget = await request("/api/jobs", {
      method: "POST",
      body: { command: "draft", target: "12", opts: { budget: "lots" } },
    });
    expect(budget.status).toBe(400);
  });

  it("serves the built app from distDir, with index.html for unknown paths", async () => {
    const { request } = setup(async () => 0, path.join(here, "fixtures", "ui-dist"));
    const root = await request("/");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("fixture app");
    const deep = await request("/jobs/3");
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("fixture app");
  });

  it("serves a placeholder page when the app is not built", async () => {
    const { request } = setup(async () => 0);
    const root = await request("/");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("pnpm run build:ui");
  });
});

/** The open issues the stubbed gh lists: #1 is drafted here, #2 is labelled factory, #3 is an idea. */
const ISSUES = [
  { number: 1, title: "Drafted here", labels: [], url: "https://github.com/o/r/issues/1" },
  {
    number: 2,
    title: "Posted from elsewhere",
    labels: [{ name: "factory" }],
    url: "https://github.com/o/r/issues/2",
  },
  {
    number: 3,
    title: "An idea",
    labels: [{ name: "bug" }],
    url: "https://github.com/o/r/issues/3",
  },
];

/** The PRs the stubbed gh lists: two from the station's branches, one from someone else's. */
const PRS = [
  {
    number: 11,
    title: "Fix it",
    url: "https://github.com/o/r/pull/11",
    state: "OPEN",
    headRefName: "factory/3-fix-it",
  },
  {
    number: 10,
    title: "A feature",
    url: "https://github.com/o/r/pull/10",
    state: "OPEN",
    headRefName: "someone/feature",
  },
  {
    number: 9,
    title: "Done",
    url: "https://github.com/o/r/pull/9",
    state: "MERGED",
    headRefName: "factory/1-done",
  },
];

describe("the zymase ui ideas routes", () => {
  /** The gh calls the stub saw. */
  /** @type {string[][]} */
  const calls = [];
  /** A gh that answers `repo view`, `issue list` and `pr list`. */
  const workingGh = (/** @type {string[]} */ ...args) => {
    calls.push(args);
    if (args[0] === "repo" && args[1] === "view") return JSON.stringify({ nameWithOwner: "o/r" });
    if (args[0] === "issue" && args[1] === "list") return JSON.stringify(ISSUES);
    if (args[0] === "pr" && args[1] === "list") return JSON.stringify(PRS);
    if (args[0] === "issue" && args[1] === "close") return "";
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  /** A gh that fails as a logged-out one does. */
  const failingGh = () => {
    throw Object.assign(new Error("Command failed: gh"), { stderr: "gh: not logged in\n" });
  };

  /**
   * An app over a fresh checkout, whose gh calls go to `gh`.
   * @param {(...args: string[]) => string} gh
   * @param {{ webhookSecret?: string }} [options]
   */
  function ideasSetup(gh, options = {}) {
    calls.length = 0;
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-ideas-"));
    const jobs = createJobs({ runner: async () => 0 });
    const app = createApp({ repoRoot: root, jobs, port, gh, ...options });
    /**
     * @param {string} url
     * @param {{ method?: string, body?: any, raw?: string, form?: FormData, headers?: Record<string, string> }} [init]
     */
    const request = (url, init = {}) =>
      app.request(url, {
        method: init.method ?? "GET",
        headers: {
          host,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        ...(init.raw === undefined ? {} : { body: init.raw }),
        ...(init.form === undefined ? {} : { body: init.form }),
      });
    return { root, request };
  }

  /**
   * Fetches the server's GitHub copy (POST /api/github/refresh) and waits for
   * it, for a test that reads the copy as fetched: a first read only starts
   * the fetch and gives the empty copy.
   * @param {(url: string, init?: { method?: string }) => Promise<Response>} request
   */
  const fetched = async (request) => {
    expect((await request("/api/github/refresh", { method: "POST" })).status).toBe(200);
  };

  it("gives the bundle records on GET /api/bundles, and each draft's bundle on GET /api/packets", async () => {
    const { root, request } = ideasSetup(workingGh);
    expect(await (await request("/api/bundles")).json()).toEqual({ bundles: [] });
    const made = createBundle(root, { idea: { file: ".factory/ideas/x.md" } });
    addToBundle(root, made.id, "packets", ".factory/packets/x.md");
    const bad = "11111111-2222-4333-8444-555555555555";
    writeFileSync(path.join(root, ".factory", "bundles", `${bad}.json`), "{ not json");
    const listed = await (await request("/api/bundles")).json();
    expect(listed.bundles).toHaveLength(1);
    expect(listed.bundles[0]).toMatchObject({
      id: made.id,
      idea: { file: ".factory/ideas/x.md" },
      packets: [".factory/packets/x.md"],
      draft: null,
    });
    setBundleDraft(root, made.id, { cost: 1.2, ms: 240_000 });
    expect((await (await request("/api/bundles")).json()).bundles[0].draft).toEqual({
      cost: 1.2,
      ms: 240_000,
    });

    mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
    writeFileSync(
      path.join(root, ".factory", "packets", "x.md"),
      `<!-- factory-packet bundle=${made.id} -->\n# X\n`,
    );
    writeFileSync(path.join(root, ".factory", "packets", "y.md"), "# Y\n");
    const packets = await (await request("/api/packets")).json();
    expect(packets.map((/** @type {any} */ p) => [p.file, p.bundle])).toEqual([
      ["x.md", made.id],
      ["y.md", null],
    ]);
  });

  it("gives each draft on GET /api/packets the issues its Blocked by section names", async () => {
    const { root, request } = ideasSetup(workingGh);
    mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
    writeFileSync(
      path.join(root, ".factory", "packets", "a.md"),
      renderDraft({ title: "A", sections: { "Blocked by": "#12" } }),
    );
    writeFileSync(
      path.join(root, ".factory", "packets", "b.md"),
      renderDraft({ title: "B", sections: {} }),
    );
    const packets = await (await request("/api/packets")).json();
    expect(packets.map((/** @type {any} */ p) => [p.file, p.blockedBy])).toEqual([
      ["a.md", [12]],
      ["b.md", []],
    ]);
  });

  it("gives each draft on GET /api/packets its Scope paths and the drafts its Blocked by names", async () => {
    const { root, request } = ideasSetup(workingGh);
    mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
    writeFileSync(
      path.join(root, ".factory", "packets", "a.md"),
      renderDraft({
        title: "A",
        sections: { Scope: "`lib/a.mjs`\n`test/a.test.mjs`", "Blocked by": "#draft-x, #12" },
      }),
    );
    writeFileSync(
      path.join(root, ".factory", "packets", "b.md"),
      renderDraft({ title: "B", sections: {} }),
    );
    const packets = await (await request("/api/packets")).json();
    expect(
      packets.map((/** @type {any} */ p) => [p.file, p.scope, p.blockedByDrafts, p.blockedBy]),
    ).toEqual([
      ["a.md", ["lib/a.mjs", "test/a.test.mjs"], ["x"], [12]],
      ["b.md", [], [], []],
    ]);
    for (const p of packets) {
      expect(p).not.toHaveProperty("part");
      expect(p).not.toHaveProperty("of");
      expect(p).not.toHaveProperty("blockedByParts");
    }
  });

  it("gives each draft and each local idea its file's modified time", async () => {
    const { root, request } = ideasSetup(workingGh);
    await request("/api/ideas", { method: "POST", body: { text: "Add a dark mode" } });
    mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
    const draft = path.join(root, ".factory", "packets", "add-a-dark-mode.md");
    writeFileSync(draft, renderDraft({ title: "Add a dark mode", sections: {} }));

    const packets = await (await request("/api/packets")).json();
    expect(packets).toHaveLength(1);
    expect(typeof packets[0].modifiedAt).toBe("number");
    expect(packets[0].modifiedAt).toBe(statSync(draft).mtimeMs);

    const ideas = await (await request("/api/ideas")).json();
    expect(ideas.local).toHaveLength(1);
    expect(typeof ideas.local[0].modifiedAt).toBe("number");
    expect(ideas.local[0].modifiedAt).toBe(
      statSync(path.join(root, ".factory", "ideas", "add-a-dark-mode.md")).mtimeMs,
    );
  });

  it("writes an idea, refusing a repeat without force, and empty text", async () => {
    const { root, request } = ideasSetup(workingGh);
    const made = await request("/api/ideas", { method: "POST", body: { text: "Add a dark mode" } });
    expect(made.status).toBe(201);
    const madeBody = await made.json();
    expect(madeBody).toMatchObject({
      file: "add-a-dark-mode.md",
      path: path.join(".factory", "ideas", "add-a-dark-mode.md"),
      text: "Add a dark mode\n",
    });
    const id = madeBody.bundle;
    expect(isBundleId(id)).toBe(true);
    const file = path.join(root, ".factory", "ideas", "add-a-dark-mode.md");
    expect(readFileSync(file, "utf8")).toBe(`Add a dark mode\n\n${bundleLine(id)}\n`);
    expect(existsSync(path.join(root, ".factory", "bundles", `${id}.json`))).toBe(true);

    const repeat = await request("/api/ideas", {
      method: "POST",
      body: { text: "add a DARK mode" },
    });
    expect(repeat.status).toBe(409);
    expect(readFileSync(file, "utf8")).toBe(`Add a dark mode\n\n${bundleLine(id)}\n`);
    const forced = await request("/api/ideas", {
      method: "POST",
      body: { text: "add a DARK mode", force: true },
    });
    expect(forced.status).toBe(201);
    expect((await forced.json()).bundle).toBe(id);
    expect(readFileSync(file, "utf8")).toBe(`add a DARK mode\n\n${bundleLine(id)}\n`);

    const empty = await request("/api/ideas", { method: "POST", body: { text: "  " } });
    expect(empty.status).toBe(400);
    const missing = await request("/api/ideas", { method: "POST", body: {} });
    expect(missing.status).toBe(400);
    expect(calls).toEqual([]);
  });

  describe("PUT /api/ideas/:file", () => {
    it("writes an idea's new text under the same file name, keeping its bundle line", async () => {
      const { root, request } = ideasSetup(workingGh);
      const made = await request("/api/ideas", {
        method: "POST",
        body: { text: "Add a dark mode" },
      });
      const { bundle: id } = await made.json();
      const file = path.join(root, ".factory", "ideas", "add-a-dark-mode.md");
      const put = await request("/api/ideas/add-a-dark-mode.md", {
        method: "PUT",
        body: { text: "Add a dark mode\n\nWith a toggle in the header." },
      });
      expect(put.status).toBe(200);
      expect(await put.json()).toEqual({
        file: "add-a-dark-mode.md",
        path: path.join(".factory", "ideas", "add-a-dark-mode.md"),
        text: "Add a dark mode\n\nWith a toggle in the header.\n",
        bundle: id,
      });
      expect(readFileSync(file, "utf8")).toBe(
        `Add a dark mode\n\nWith a toggle in the header.\n\n${bundleLine(id)}\n`,
      );
      expect(queryLog(root, { bundle: id }).map((e) => [e.action, e.via, e.details])).toEqual([
        ["idea-edited", "ui", { file: path.join(".factory", "ideas", "add-a-dark-mode.md") }],
        ["idea", "ui", { file: path.join(".factory", "ideas", "add-a-dark-mode.md") }],
      ]);
      const listed = await (await request("/api/ideas")).json();
      expect(listed.local).toHaveLength(1);
      expect(listed.local[0]).toMatchObject({
        file: "add-a-dark-mode.md",
        title: "Add a dark mode",
        text: "Add a dark mode\n\nWith a toggle in the header.\n",
        bundle: id,
      });
    });

    it("keeps the file name when the first line changes, and ignores a bundle line in the body", async () => {
      const { root, request } = ideasSetup(workingGh);
      const made = await request("/api/ideas", {
        method: "POST",
        body: { text: "Add a dark mode" },
      });
      const { bundle: id } = await made.json();
      const other = "11111111-2222-4333-8444-555555555555";
      const put = await request("/api/ideas/add-a-dark-mode.md", {
        method: "PUT",
        body: { text: `Support a light theme too\n\n${bundleLine(other)}\n` },
      });
      expect(put.status).toBe(200);
      expect(await put.json()).toMatchObject({
        file: "add-a-dark-mode.md",
        text: "Support a light theme too\n",
        bundle: id,
      });
      const dir = path.join(root, ".factory", "ideas");
      expect(readdirSync(dir).filter((f) => f.endsWith(".md"))).toEqual(["add-a-dark-mode.md"]);
      expect(readFileSync(path.join(dir, "add-a-dark-mode.md"), "utf8")).toBe(
        `Support a light theme too\n\n${bundleLine(id)}\n`,
      );
      const listed = await (await request("/api/ideas")).json();
      expect(listed.local[0]).toMatchObject({
        file: "add-a-dark-mode.md",
        title: "Support a light theme too",
        bundle: id,
      });
    });

    it("leaves an idea with no bundle line without one", async () => {
      const { root, request } = ideasSetup(workingGh);
      const dir = path.join(root, ".factory", "ideas");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "old-idea.md"), "Old idea\n");
      const put = await request("/api/ideas/old-idea.md", {
        method: "PUT",
        body: { text: "Old idea, revised\n" },
      });
      expect(put.status).toBe(200);
      expect(await put.json()).toMatchObject({ text: "Old idea, revised\n", bundle: null });
      expect(readFileSync(path.join(dir, "old-idea.md"), "utf8")).toBe("Old idea, revised\n");
    });

    it("refuses a bad file name, a bad or empty text, and an idea that does not exist", async () => {
      const { root, request } = ideasSetup(workingGh);
      await request("/api/ideas", { method: "POST", body: { text: "Add a dark mode" } });
      const file = path.join(root, ".factory", "ideas", "add-a-dark-mode.md");
      const before = readFileSync(file, "utf8");
      const outside = await request("/api/ideas/..%2Fx.md", {
        method: "PUT",
        body: { text: "x" },
      });
      expect(outside.status).toBe(400);
      expect(await outside.json()).toEqual({ error: "not an idea's file name" });
      const number = await request("/api/ideas/add-a-dark-mode.md", {
        method: "PUT",
        body: { text: 3 },
      });
      expect(number.status).toBe(400);
      const blank = await request("/api/ideas/add-a-dark-mode.md", {
        method: "PUT",
        body: { text: " \n\t " },
      });
      expect(blank.status).toBe(400);
      expect(await blank.json()).toEqual({ error: "The idea is empty." });
      const onlyLine = await request("/api/ideas/add-a-dark-mode.md", {
        method: "PUT",
        body: { text: `${bundleLine("11111111-2222-4333-8444-555555555555")}\n` },
      });
      expect(onlyLine.status).toBe(400);
      expect(readFileSync(file, "utf8")).toBe(before);
      const missing = await request("/api/ideas/no-such-idea.md", {
        method: "PUT",
        body: { text: "x" },
      });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: "no such idea" });
      expect(existsSync(path.join(root, ".factory", "ideas", "no-such-idea.md"))).toBe(false);
    });
  });

  it("lists the local ideas with their stage, and the issues with no draft", async () => {
    const { root, request } = ideasSetup(workingGh);
    const made = await request("/api/ideas", {
      method: "POST",
      body: { text: "Add a dark mode" },
    });
    const { bundle } = await made.json();
    const packets = path.join(root, ".factory", "packets");
    mkdirSync(packets, { recursive: true });
    writeFileSync(
      path.join(packets, "1.md"),
      renderDraft({ title: "Drafted here", sections: {}, issue: 1 }),
    );

    await fetched(request);
    const first = await request("/api/ideas");
    expect(first.status).toBe(200);
    const listed = await first.json();
    expect(listed.local).toEqual([
      {
        file: "add-a-dark-mode.md",
        path: path.join(".factory", "ideas", "add-a-dark-mode.md"),
        title: "Add a dark mode",
        text: "Add a dark mode\n",
        bundle,
        stage: "idea",
        images: 0,
        modifiedAt: expect.any(Number),
      },
    ]);
    expect(isBundleId(bundle)).toBe(true);
    expect(listed.local[0].text).not.toContain("zymase-bundle");
    // #1 has a draft here, and #2 is labelled factory with none.
    expect(listed.issues).toEqual([
      { number: 3, title: "An idea", url: "https://github.com/o/r/issues/3" },
    ]);
    expect(listed.issuesError).toBeUndefined();
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "list")).toHaveLength(1);

    const draft = path.join(packets, "add-a-dark-mode.md");
    writeFileSync(draft, renderDraft({ title: "Add a dark mode", sections: {} }));
    const drafted = await (await request("/api/ideas")).json();
    expect(drafted.local[0].stage).toBe("draft");
    expect(drafted.local[0].issue).toBeUndefined();

    writeFileSync(draft, renderDraft({ title: "Add a dark mode", sections: {}, issue: 9 }));
    const posted = await (await request("/api/ideas")).json();
    expect(posted.local[0]).toMatchObject({ stage: "posted", issue: 9 });
  });

  it("still lists the local ideas when gh fails", async () => {
    const { request } = ideasSetup(failingGh);
    await request("/api/ideas", { method: "POST", body: { text: "Add a dark mode" } });
    await fetched(request);
    const res = await request("/api/ideas");
    expect(res.status).toBe(200);
    const listed = await res.json();
    expect(listed.local).toHaveLength(1);
    expect(listed.local[0]).toMatchObject({ file: "add-a-dark-mode.md", stage: "idea" });
    expect(listed.issues).toEqual([]);
    expect(listed.issuesError).toContain("not logged in");
  });

  it("lists the factory/ PRs with their state, from one gh pr list", async () => {
    const { request } = ideasSetup(workingGh);
    await fetched(request);
    const res = await request("/api/prs");
    expect(res.status).toBe(200);
    const listed = await res.json();
    expect(listed.prs).toEqual([PRS[0], PRS[2]]);
    expect(listed.prsError).toBeUndefined();
    const prList = calls.filter((c) => c[0] === "pr" && c[1] === "list");
    expect(prList).toHaveLength(1);
    expect(prList[0]).toEqual(expect.arrayContaining(["-R", "o/r", "--state", "all"]));
  });

  it("gives the issues' and PRs' createdAt and updatedAt, and issueTimes for every open issue", async () => {
    const times = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" };
    const timedGh = (/** @type {string[]} */ ...args) => {
      calls.push(args);
      if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
      if (args[0] === "issue" && args[1] === "list")
        return JSON.stringify(ISSUES.map((i) => ({ ...i, ...times })));
      if (args[0] === "pr" && args[1] === "list")
        return JSON.stringify(PRS.map((p) => ({ ...p, ...times })));
      throw new Error(`unexpected gh ${args.join(" ")}`);
    };
    const { request } = ideasSetup(timedGh);
    await fetched(request);
    const ideas = await (await request("/api/ideas")).json();
    // #2 is labelled factory, so it is not an idea, but issueTimes still gives its times
    expect(ideas.issues).toEqual([
      { number: 1, title: "Drafted here", url: "https://github.com/o/r/issues/1", ...times },
      { number: 3, title: "An idea", url: "https://github.com/o/r/issues/3", ...times },
    ]);
    expect(ideas.issueTimes).toEqual({ 1: times, 2: times, 3: times });
    const { prs } = await (await request("/api/prs")).json();
    expect(prs).toEqual([PRS[0], PRS[2]].map((p) => ({ ...p, ...times })));
    const json = (/** @type {string} */ what) => {
      const call = calls.find((c) => c[0] === what && c[1] === "list") ?? [];
      return call[call.indexOf("--json") + 1];
    };
    expect(json("issue")).toBe("number,title,labels,url,createdAt,updatedAt");
    expect(json("pr")).toBe(
      "number,title,url,state,headRefName,baseRefName,createdAt,updatedAt,mergedAt",
    );
  });

  it("answers no PRs and prsError when gh fails", async () => {
    const { request } = ideasSetup(failingGh);
    await fetched(request);
    const res = await request("/api/prs");
    expect(res.status).toBe(200);
    const listed = await res.json();
    expect(listed.prs).toEqual([]);
    expect(listed.prsError).toContain("could not list the GitHub pull requests");
    expect(listed.prsError).toContain("not logged in");
  });

  it("serves the lists from one gh issue list and one gh pr list, until a refresh", async () => {
    const { request } = ideasSetup(workingGh);
    await request("/api/ideas");
    await request("/api/ideas");
    await request("/api/prs");
    const prs = await (await request("/api/prs")).json();
    expect(prs.prs).toEqual([PRS[0], PRS[2]]);
    const count = (/** @type {string} */ what) =>
      calls.filter((c) => c[0] === what && c[1] === "list").length;
    expect(count("issue")).toBe(1);
    expect(count("pr")).toBe(1);

    const refreshed = await request("/api/github/refresh", { method: "POST" });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toEqual({});
    expect(count("issue")).toBe(2);
    expect(count("pr")).toBe(2);
    expect(calls.filter((c) => c[0] === "repo")).toHaveLength(1);
  });

  it("logs a merged factory/ PR once, at GitHub's merge time, when the copy is fetched", async () => {
    const mergedAt = "2026-02-03T04:05:06Z";
    let listed = 0;
    const mergedGh = (/** @type {string[]} */ ...args) => {
      if (args[0] === "pr" && args[1] === "list") {
        calls.push(args);
        listed += 1;
        // the second fetch gives a changed list, so the copy's listeners run again
        return JSON.stringify([
          ...PRS.map((p) => ({ ...p, updatedAt: `2026-02-0${3 + listed}T00:00:00Z` })),
          { ...PRS[2], number: 8, headRefName: "factory/5-landed", mergedAt },
        ]);
      }
      return workingGh(...args);
    };
    const { root, request } = ideasSetup(mergedGh);
    // the first read starts the fetch; the merge is logged when it lands
    await request("/api/prs");
    await vi.waitFor(() => expect(queryLog(root, { action: "merged" })).toHaveLength(1));
    expect(listed).toBe(1);
    const entries = queryLog(root, { action: "merged" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      time: "2026-02-03T04:05:06.000Z",
      via: "github",
      issue: 5,
      source: "pr:8:merged",
      details: { number: 8, branch: "factory/5-landed" },
    });
    await request("/api/github/refresh", { method: "POST" });
    expect(listed).toBe(2);
    expect(queryLog(root, { action: "merged" })).toHaveLength(1);
  });

  it("answers the refresh with the errors when gh fails", async () => {
    const { request } = ideasSetup(failingGh);
    const res = await request("/api/github/refresh", { method: "POST" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.issuesError).toContain("could not list the GitHub issues");
    expect(body.prsError).toContain("could not list the GitHub pull requests");
  });

  it("streams a changed event when the GitHub copy changes", async () => {
    const { request } = ideasSetup(workingGh);
    const stream = await request("/api/github/events");
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = /** @type {ReadableStream<Uint8Array>} */ (stream.body).getReader();
    await request("/api/github/refresh", { method: "POST" });
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: changed")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(text).toContain("event: changed");
    await reader.cancel();
  });

  it("refreshes the GitHub copy when a post or build job ends", async () => {
    calls.length = 0;
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-ideas-"));
    const jobs = createJobs({ runner: async () => 0 });
    const app = createApp({ repoRoot: root, jobs, port, gh: workingGh });
    const headers = { host, "content-type": "application/json" };
    await app.request("/api/ideas", { headers });
    const started = await app.request("/api/jobs", {
      method: "POST",
      headers,
      body: JSON.stringify({ command: "build", target: "7" }),
    });
    const { id } = await started.json();
    await vi.waitFor(() => expect(jobs.get(id)?.state).toBe("done"));
    await vi.waitFor(() =>
      expect(calls.filter((c) => c[0] === "issue" && c[1] === "list")).toHaveLength(2),
    );
  });

  /** The `gh issue close` calls the stub saw. */
  const closes = () => calls.filter((c) => c[0] === "issue" && c[1] === "close");

  it("archives a bundle by ID, closing its issues as not planned", async () => {
    const { root, request } = ideasSetup(workingGh);
    const made = createBundle(root, { idea: { issue: 3 } });
    addToBundle(root, made.id, "issues", 2);
    // The copy is fetched first, so the closed issues can be seen to leave it.
    await fetched(request);
    const numbers = async () =>
      (await (await request("/api/ideas")).json()).issues.map(
        (/** @type {{ number: number }} */ i) => i.number,
      );
    expect(await numbers()).toEqual([1, 3]);

    const res = await request("/api/bundles/archive", {
      method: "POST",
      body: { id: made.id, archived: true },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bundle.id).toBe(made.id);
    expect(typeof body.bundle.archived).toBe("string");
    expect(body.closed).toEqual([3, 2]);
    expect(body.errors).toEqual([]);
    expect(closes()).toEqual([
      ["issue", "close", "3", "-R", "o/r", "--reason", "not planned"],
      ["issue", "close", "2", "-R", "o/r", "--reason", "not planned"],
    ]);

    const listed = await (await request("/api/bundles")).json();
    expect(listed.bundles[0]).toMatchObject({ id: made.id, archived: body.bundle.archived });
    expect(await numbers()).toEqual([1]);
    expect(calls.filter((c) => c[0] === "issue" && c[1] === "list")).toHaveLength(1);
  });

  it("archives an issue's bundle, minting one when there is none", async () => {
    const { root, request } = ideasSetup(workingGh);
    const minted = await request("/api/bundles/archive", {
      method: "POST",
      body: { issue: 3, archived: true },
    });
    expect(minted.status).toBe(200);
    const { bundle } = await minted.json();
    expect(isBundleId(bundle.id)).toBe(true);
    expect(bundle.idea).toEqual({ issue: 3 });
    expect(typeof bundle.archived).toBe("string");

    const made = createBundle(root, { idea: { file: ".factory/ideas/x.md" } });
    addToBundle(root, made.id, "issues", 2);
    const reused = await request("/api/bundles/archive", {
      method: "POST",
      body: { issue: 2, archived: true },
    });
    expect(reused.status).toBe(200);
    expect((await reused.json()).bundle.id).toBe(made.id);
    expect((await (await request("/api/bundles")).json()).bundles).toHaveLength(2);
    expect(closes().map((c) => c[2])).toEqual(["3", "2"]);
  });

  it("unarchives a bundle without calling gh", async () => {
    const { root, request } = ideasSetup(workingGh);
    const made = createBundle(root, { idea: { issue: 3 } });
    await request("/api/bundles/archive", {
      method: "POST",
      body: { id: made.id, archived: true },
    });
    calls.length = 0;
    const res = await request("/api/bundles/archive", {
      method: "POST",
      body: { id: made.id, archived: false },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      bundle: { id: made.id, archived: null },
      closed: [],
      errors: [],
    });
    expect(calls).toEqual([]);
    const listed = await (await request("/api/bundles")).json();
    expect(listed.bundles[0].archived).toBeNull();
  });

  it("still lists a local idea whose bundle is archived", async () => {
    const { request } = ideasSetup(workingGh);
    const made = await request("/api/ideas", { method: "POST", body: { text: "Add a dark mode" } });
    const { bundle } = await made.json();
    const res = await request("/api/bundles/archive", {
      method: "POST",
      body: { id: bundle, archived: true },
    });
    expect(res.status).toBe(200);
    expect(closes()).toEqual([]);
    const listed = await (await request("/api/ideas")).json();
    expect(listed.local).toHaveLength(1);
    expect(listed.local[0]).toMatchObject({ file: "add-a-dark-mode.md", bundle });
  });

  it("answers 404 for an unknown bundle and 400 for a bad body", async () => {
    const { root, request } = ideasSetup(workingGh);
    const post = (/** @type {any} */ body) =>
      request("/api/bundles/archive", { method: "POST", body });
    const unknown = await post({ id: "11111111-2222-4333-8444-555555555555", archived: true });
    expect(unknown.status).toBe(404);
    const noIssueBundle = await post({ issue: 5, archived: false });
    expect(noIssueBundle.status).toBe(404);
    for (const bad of [
      { id: "not-an-id", archived: true },
      { id: "11111111-2222-4333-8444-555555555555" },
      { id: "11111111-2222-4333-8444-555555555555", archived: "yes" },
      { issue: 0, archived: true },
      { issue: "3", archived: true },
      { issue: 1.5, archived: true },
      { archived: true },
      { id: "11111111-2222-4333-8444-555555555555", issue: 3, archived: true },
      null,
      [],
    ])
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(calls).toEqual([]);
    expect(existsSync(path.join(root, ".factory", "bundles"))).toBe(false);
  });

  describe("images", () => {
    /** The first bytes of a PNG, which is all addLocalImage reads the type from. */
    const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const png = (name = "shot.png") => new File([PNG], name, { type: "image/png" });
    /** A multipart body with each file as an `image` field. */
    const form = (/** @type {File[]} */ ...files) => {
      const f = new FormData();
      for (const file of files) f.append("image", file);
      return f;
    };
    /** An app over a fresh checkout with the idea "Add a dark mode" written. */
    async function withIdea() {
      const setup = ideasSetup(workingGh);
      const made = await setup.request("/api/ideas", {
        method: "POST",
        body: { text: "Add a dark mode" },
      });
      expect(made.status).toBe(201);
      return setup;
    }
    /**
     * Writes the draft `file` into .factory/packets/.
     * @param {string} root
     * @param {string} file
     * @param {any} draft
     */
    function writePacket(root, file, draft) {
      const dir = path.join(root, ".factory", "packets");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, file), renderDraft(draft));
    }

    it("uploads an image to an idea, lists it, serves it and deletes it", async () => {
      const { root, request } = await withIdea();
      const base = "/api/ideas/add-a-dark-mode.md/images";
      const url = `${base}/image-1.png`;
      const up = await request(base, { method: "POST", form: form(png()) });
      expect(up.status).toBe(201);
      expect(await up.json()).toEqual({ images: [{ name: "image-1.png", url }] });
      const file = path.join(root, ".factory", "ideas", "add-a-dark-mode.images", "image-1.png");
      expect(readFileSync(file)).toEqual(Buffer.from(PNG));

      expect(await (await request(base)).json()).toEqual({
        images: [{ name: "image-1.png", url }],
      });
      const ideas = await (await request("/api/ideas")).json();
      expect(ideas.local[0].images).toBe(1);

      const served = await request(url);
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe("image/png");
      expect(served.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await served.arrayBuffer())).toEqual(Buffer.from(PNG));

      const gone = await request(url, { method: "DELETE" });
      expect(gone.status).toBe(200);
      expect(await gone.json()).toEqual({ images: [] });
      expect(existsSync(file)).toBe(false);
      expect((await request(url)).status).toBe(404);
      expect((await request(url, { method: "DELETE" })).status).toBe(404);
    });

    it("refuses a file that is not an image, an 11th image, and a body with no image", async () => {
      const { root, request } = await withIdea();
      const base = "/api/ideas/add-a-dark-mode.md/images";
      const fake = new File(["not a png"], "fake.png", { type: "image/png" });
      const bad = await request(base, { method: "POST", form: form(fake) });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toBe("fake.png is not a PNG, JPEG, GIF or WebP image");
      expect(existsSync(path.join(root, ".factory", "ideas", "add-a-dark-mode.images"))).toBe(
        false,
      );

      // A request with a bad file among good ones adds none of them.
      const mixed = await request(base, { method: "POST", form: form(png(), fake) });
      expect(mixed.status).toBe(400);
      expect((await (await request(base)).json()).images).toEqual([]);

      const ten = await request(base, {
        method: "POST",
        form: form(...Array.from({ length: 10 }, (_, i) => png(`s${i}.png`))),
      });
      expect(ten.status).toBe(201);
      expect((await ten.json()).images).toHaveLength(10);
      const eleventh = await request(base, { method: "POST", form: form(png("more.png")) });
      expect(eleventh.status).toBe(400);
      expect((await eleventh.json()).error).toBe(
        "more.png is not added: there are already 10 images",
      );
      expect((await (await request(base)).json()).images).toHaveLength(10);

      const none = await request(base, { method: "POST", form: new FormData() });
      expect(none.status).toBe(400);
      const json = await request(base, { method: "POST", body: { image: "x" } });
      expect(json.status).toBe(400);
    });

    it("gives 404 for a missing idea or draft", async () => {
      const { request } = await withIdea();
      for (const base of ["/api/ideas/no-such-idea.md/images", "/api/packets/no-such.md/images"]) {
        expect((await request(base)).status).toBe(404);
        expect((await request(base, { method: "POST", form: form(png()) })).status).toBe(404);
        expect((await request(`${base}/image-1.png`)).status).toBe(404);
      }
    });

    it("refuses a file or image name that would leave its directory", async () => {
      const { root, request } = await withIdea();
      writeFileSync(path.join(root, "secret.png"), PNG);
      for (const url of [
        "/api/ideas/..%2F..%2Fsecret.md/images",
        "/api/ideas/..md/images",
        "/api/packets/..%2Fideas%2Fadd-a-dark-mode.md/images",
      ]) {
        const r = await request(url);
        expect(r.status, url).toBe(400);
        const posted = await request(url, { method: "POST", form: form(png()) });
        expect(posted.status, url).toBe(400);
      }
      for (const name of ["..%2F..%2F..%2Fsecret.png", "..png", "..%5C..%5Csecret.png"]) {
        const url = `/api/ideas/add-a-dark-mode.md/images/${name}`;
        expect((await request(url)).status, url).toBe(400);
        expect((await request(url, { method: "DELETE" })).status, url).toBe(400);
      }
      expect(existsSync(path.join(root, "secret.png"))).toBe(true);
    });

    it("gives 403 for a request from another Host, as for every /api route", async () => {
      const { request } = await withIdea();
      const base = "/api/ideas/add-a-dark-mode.md/images";
      const foreign = { host: "evil.example:4747" };
      expect((await request(base, { headers: foreign })).status).toBe(403);
      const up = await request(base, { method: "POST", form: form(png()), headers: foreign });
      expect(up.status).toBe(403);
      expect((await (await request(base)).json()).images).toEqual([]);
    });

    it("uploads to a draft with no issue, a sibling keeping its own images", async () => {
      const { root, request } = ideasSetup(workingGh);
      writePacket(root, "some-idea.md", { title: "Some idea", sections: {} });
      writePacket(root, "some-idea-2.md", { title: "More", sections: {} });
      const base = "/api/packets/some-idea.md/images";
      const up = await request(base, { method: "POST", form: form(png()) });
      expect(up.status).toBe(201);
      expect(await up.json()).toEqual({
        images: [{ name: "image-1.png", url: `${base}/image-1.png` }],
      });
      const file = path.join(root, ".factory", "packets", "some-idea.images", "image-1.png");
      expect(existsSync(file)).toBe(true);
      expect(await (await request("/api/packets/some-idea-2.md/images")).json()).toEqual({
        images: [],
      });
      const served = await request(`${base}/image-1.png`);
      expect(served.headers.get("content-type")).toBe("image/png");
      const packets = await (await request("/api/packets")).json();
      expect(Object.fromEntries(packets.map((/** @type {any} */ p) => [p.file, p.images]))).toEqual(
        { "some-idea.md": 1, "some-idea-2.md": 0 },
      );
      expect((await request(`${base}/image-1.png`, { method: "DELETE" })).status).toBe(200);
      expect(existsSync(file)).toBe(false);
    });

    it("lists and serves a draft of an issue's images, but takes no upload or delete", async () => {
      const { root, request } = ideasSetup(workingGh);
      writePacket(root, "12.md", { title: "From #12", sections: {}, issue: 12 });
      const dir = path.join(root, ".factory", "packets", "12.images");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "image-1.png"), PNG);
      const base = "/api/packets/12.md/images";
      const message = "a draft of issue #12 takes its images from the issue; add them there";

      const up = await request(base, { method: "POST", form: form(png()) });
      expect(up.status).toBe(400);
      expect((await up.json()).error).toBe(message);
      const del = await request(`${base}/image-1.png`, { method: "DELETE" });
      expect(del.status).toBe(400);
      expect((await del.json()).error).toBe(message);

      expect(await (await request(base)).json()).toEqual({
        images: [{ name: "image-1.png", url: `${base}/image-1.png` }],
      });
      expect((await request(`${base}/image-1.png`)).status).toBe(200);
      expect(existsSync(path.join(dir, "image-1.png"))).toBe(true);
      expect(existsSync(path.join(dir, "image-2.png"))).toBe(false);
    });
  });

  describe("POST /webhook/github", () => {
    const secret = "s";
    /**
     * Posts a delivery of `event` with `payload`, signed with `key` (unsigned when null).
     * @param {(url: string, init?: any) => Promise<Response>} request
     * @param {string} event
     * @param {any} payload
     * @param {string | null} [key]
     */
    const deliver = (request, event, payload, key = secret) => {
      const body = typeof payload === "string" ? payload : JSON.stringify(payload);
      const signature = key === null ? {} : { "x-hub-signature-256": `sha256=${hmac(key, body)}` };
      return request("/webhook/github", {
        method: "POST",
        raw: body,
        headers: { "x-github-event": event, "content-type": "application/json", ...signature },
      });
    };
    const issue = (/** @type {number} */ number, /** @type {string[]} */ labels = []) => ({
      number,
      title: `Issue ${number}`,
      html_url: `https://github.com/o/r/issues/${number}`,
      state: "open",
      labels: labels.map((name) => ({ id: 1, name, color: "fff" })),
    });

    it("adds an issue a signed issues opened delivery reports", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/ideas");
      const sent = await deliver(request, "issues", { action: "opened", issue: issue(4) });
      expect(sent.status).toBe(204);
      const listed = await (await request("/api/ideas")).json();
      expect(listed.issues).toContainEqual({
        number: 4,
        title: "Issue 4",
        url: "https://github.com/o/r/issues/4",
      });
    });

    it("removes a closed issue and hides one labelled factory, without running gh", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/ideas");
      const before = calls.length;
      await deliver(request, "issues", { action: "opened", issue: issue(4) });
      await deliver(request, "issues", {
        action: "closed",
        issue: { ...issue(4), state: "closed" },
      });
      await deliver(request, "issues", { action: "labeled", issue: issue(3, ["factory"]) });
      const ignored = await deliver(request, "issues", {
        action: "opened",
        issue: { ...issue(5), pull_request: { url: "x" } },
      });
      expect(ignored.status).toBe(204);
      const numbers = (await (await request("/api/ideas")).json()).issues.map(
        (/** @type {{ number: number }} */ i) => i.number,
      );
      expect(numbers).not.toContain(4);
      expect(numbers).not.toContain(3);
      expect(numbers).not.toContain(5);
      expect(calls.length).toBe(before);
    });

    it("shows a merged PR as MERGED", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/prs");
      const before = calls.length;
      const sent = await deliver(request, "pull_request", {
        action: "closed",
        pull_request: {
          number: 11,
          title: "Fix it",
          html_url: "https://github.com/o/r/pull/11",
          state: "closed",
          merged: true,
          head: { ref: "factory/3-fix-it" },
        },
      });
      expect(sent.status).toBe(204);
      const { prs } = await (await request("/api/prs")).json();
      expect(prs).toContainEqual({ ...PRS[0], state: "MERGED" });
      expect(calls.length).toBe(before);
    });

    it("logs a delivered merge at its merged_at, without running gh", async () => {
      const { root, request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/prs");
      const before = calls.length;
      const sent = await deliver(request, "pull_request", {
        action: "closed",
        pull_request: {
          number: 11,
          title: "Fix it",
          html_url: "https://github.com/o/r/pull/11",
          state: "closed",
          merged: true,
          merged_at: "2026-05-06T07:08:09Z",
          head: { ref: "factory/3-fix-it" },
          base: { ref: "main" },
        },
      });
      expect(sent.status).toBe(204);
      expect(queryLog(root, { action: "merged" })).toEqual([
        expect.objectContaining({
          time: "2026-05-06T07:08:09.000Z",
          via: "github",
          issue: 3,
          source: "pr:11:merged",
          details: {
            number: 11,
            title: "Fix it",
            url: "https://github.com/o/r/pull/11",
            branch: "factory/3-fix-it",
            base: "main",
          },
        }),
      ]);
      const { prs } = await (await request("/api/prs")).json();
      expect(prs).toContainEqual({
        ...PRS[0],
        state: "MERGED",
        baseRefName: "main",
        mergedAt: "2026-05-06T07:08:09Z",
      });
      expect(calls.length).toBe(before);
    });

    it("logs a merge delivered before the first fetch, without running gh", async () => {
      const { root, request } = ideasSetup(workingGh, { webhookSecret: secret });
      await deliver(request, "pull_request", {
        action: "closed",
        pull_request: {
          number: 11,
          title: "Fix it",
          html_url: "https://github.com/o/r/pull/11",
          state: "closed",
          merged: true,
          merged_at: "2026-05-06T07:08:09Z",
          head: { ref: "factory/3-fix-it" },
        },
      });
      expect(calls).toEqual([]);
      expect(queryLog(root, { action: "merged" })).toHaveLength(1);
    });

    it("keeps the branch a delivered PR was opened against", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/prs");
      const sent = await deliver(request, "pull_request", {
        action: "opened",
        pull_request: {
          number: 12,
          title: "On top",
          html_url: "https://github.com/o/r/pull/12",
          state: "open",
          head: { ref: "factory/4-on-top" },
          base: { ref: "factory/3-fix-it" },
        },
      });
      expect(sent.status).toBe(204);
      const { prs } = await (await request("/api/prs")).json();
      expect(prs).toContainEqual({
        number: 12,
        title: "On top",
        url: "https://github.com/o/r/pull/12",
        state: "OPEN",
        headRefName: "factory/4-on-top",
        baseRefName: "factory/3-fix-it",
      });
    });

    it("refuses a missing or wrong signature and changes nothing", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/ideas");
      const before = calls.length;
      const payload = { action: "opened", issue: issue(4) };
      expect((await deliver(request, "issues", payload, null)).status).toBe(401);
      expect((await deliver(request, "issues", payload, "wrong")).status).toBe(401);
      const listed = await (await request("/api/ideas")).json();
      expect(listed.issues.map((/** @type {{ number: number }} */ i) => i.number)).not.toContain(4);
      expect(calls.length).toBe(before);
    });

    it("answers a ping and other events with 204, and a malformed body with 400", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      expect((await deliver(request, "ping", { zen: "hi" })).status).toBe(204);
      expect((await deliver(request, "push", { ref: "x" })).status).toBe(204);
      expect((await deliver(request, "issues", "{ not json")).status).toBe(400);
      expect((await deliver(request, "issues", { action: "opened" })).status).toBe(400);
      expect(calls).toEqual([]);
    });

    it("sends a changed event for a signed delivery", async () => {
      const { request } = ideasSetup(workingGh, { webhookSecret: secret });
      await request("/api/ideas");
      const stream = await request("/api/github/events");
      const reader = /** @type {ReadableStream<Uint8Array>} */ (stream.body).getReader();
      await deliver(request, "issues", { action: "opened", issue: issue(4) });
      const decoder = new TextDecoder();
      let text = "";
      while (!text.includes("event: changed")) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      expect(text).toContain("event: changed");
      await reader.cancel();
    });

    it("answers 404 without a webhookSecret", async () => {
      const { request } = ideasSetup(workingGh);
      expect((await deliver(request, "issues", { action: "opened", issue: issue(4) })).status).toBe(
        404,
      );
    });
  });
});

describe("the server's identity and pending update", () => {
  it("streams the id and update at once and when the update changes", async () => {
    const jobs = createJobs({ runner: async () => 0 });
    const server = createServerState("abc");
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot, jobs, port, gh, server, repo: "rjwebb/zymase" });
    const stream = await app.request("/api/server/events", { headers: { host } });
    expect(stream.status).toBe(200);
    const reader = /** @type {ReadableStream<Uint8Array>} */ (stream.body).getReader();
    const decoder = new TextDecoder();
    let text = "";
    /** @param {string} wanted */
    const readUntil = async (wanted) => {
      while (!text.includes(wanted)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await readUntil('"update":null');
    expect(text).toContain("event: server");
    expect(text).toContain('{"id":"abc","repo":"rjwebb/zymase","update":null}');
    server.setUpdate({ commit: "1234567", subject: "Fix it" });
    await readUntil("1234567");
    expect(text).toContain(
      '{"id":"abc","repo":"rjwebb/zymase","update":{"commit":"1234567","subject":"Fix it"}}',
    );
    await reader.cancel();
  });

  it("names the checkout directory as the repository when not given one", async () => {
    const jobs = createJobs({ runner: async () => 0 });
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot, jobs, port, gh, server: createServerState("abc") });
    const stream = await app.request("/api/server/events", { headers: { host } });
    const reader = /** @type {ReadableStream<Uint8Array>} */ (stream.body).getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes('"update":null')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(text).toContain(
      JSON.stringify({ id: "abc", repo: path.basename(repoRoot), update: null }),
    );
    await reader.cancel();
  });

  it("calls whenIdle's callback at once with no job, else when the last one ends", async () => {
    /** @type {() => void} */
    let release = () => {};
    const jobs = createJobs({
      runner: () =>
        new Promise((resolve) => {
          release = () => resolve(0);
        }),
    });
    const idleAtOnce = vi.fn();
    whenIdle(jobs, idleAtOnce, 5);
    expect(idleAtOnce).toHaveBeenCalledTimes(1);

    const checked = validateJob({ command: "build", target: "12" }, repoRoot);
    if ("error" in checked) throw new Error(checked.error);
    const started = jobs.start(checked.spec);
    if (!("job" in started)) throw new Error("clash");
    const idleLater = vi.fn();
    whenIdle(jobs, idleLater, 5);
    await new Promise((r) => setTimeout(r, 30));
    expect(idleLater).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(idleLater).toHaveBeenCalledTimes(1));
  });
});

/**
 * A checkout with a bundle holding issues 12 and 13, and a draft of each
 * (Scopes `lib/a.mjs` and `lib/b.mjs`).
 */
function queueCheckout() {
  const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-queue-"));
  const bundle = createBundle(root);
  addToBundle(root, bundle.id, "issues", 12);
  addToBundle(root, bundle.id, "issues", 13);
  mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
  for (const [n, scope] of /** @type {const} */ ([
    [12, "`lib/a.mjs`"],
    [13, "`lib/b.mjs`"],
  ]))
    writeFileSync(
      path.join(root, ".factory", "packets", `${n}.md`),
      renderDraft({ title: `#${n}`, sections: { Scope: scope }, issue: n }),
    );
  return { root, bundle };
}

/**
 * A stub gh that lists `issues` open and the factory PRs `prs`.
 * @param {number[]} issues
 * @param {{ number: number, state: string, headRefName: string }[]} prs
 * @returns {import("../lib/packet-command.mjs").Gh}
 */
const stubGh =
  (issues, prs) =>
  (...args) => {
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
    if (args[0] === "issue")
      return JSON.stringify(issues.map((number) => ({ number, title: "", url: "", labels: [] })));
    if (args[0] === "pr") return JSON.stringify(prs.map((p) => ({ title: "", url: "", ...p })));
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };

describe("the build queue's routes", () => {
  /**
   * An app over queueCheckout() and a stub gh, whose build jobs wait until stopped.
   * @param {{ number: number, state: string, headRefName: string }[]} [prs]
   */
  function queueSetup(prs = []) {
    const { root, bundle } = queueCheckout();
    /** @type {any[]} */
    const started = [];
    const jobs = createJobs({
      runner: (job, io) => {
        started.push(job);
        return new Promise((resolve) =>
          io.signal?.addEventListener("abort", () => resolve(130), { once: true }),
        );
      },
    });
    const app = createApp({ repoRoot: root, jobs, port, gh: stubGh([12, 13], prs) });
    /**
     * @param {string} url
     * @param {{ method?: string, body?: any }} [init]
     */
    const request = (url, init = {}) =>
      app.request(url, {
        method: init.method ?? "GET",
        headers: {
          host,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    return { root, bundle, jobs, started, request };
  }

  it("starts the build of an approved issue that nothing conflicts with, and empties the queue", async () => {
    const { root, bundle, jobs, started, request } = queueSetup();
    const res = await request("/api/queue", {
      method: "POST",
      body: { issue: 12, opts: { budget: "3" } },
    });
    expect(res.status).toBe(201);
    const entry = await res.json();
    expect(entry).toEqual({
      issue: 12,
      bundle: bundle.id,
      approved: expect.any(String),
      opts: { budget: "3", repairs: 1 },
    });
    expect(
      queryLog(root, { action: "build-approved" }).map((e) => [e.via, e.bundle, e.issue]),
    ).toEqual([["ui", bundle.id, 12]]);
    await vi.waitFor(() => expect(started.length).toBe(1));
    expect(started[0]).toMatchObject({ command: "build", target: "12", opts: entry.opts });
    expect(await (await request("/api/queue")).json()).toEqual({ queue: [] });
    for (const job of jobs.list()) jobs.stop(job.id);
  });

  it("keeps an approved issue queued, with why, while an open PR would conflict with it", async () => {
    const { bundle, started, request } = queueSetup([
      { number: 30, state: "OPEN", headRefName: "factory/7-abc-x" },
    ]);
    expect((await request("/api/queue", { method: "POST", body: { issue: 12 } })).status).toBe(201);
    // the queue runs again once the GitHub copy is fetched
    await request("/api/github/refresh", { method: "POST" });
    expect(started).toEqual([]);
    expect(await (await request("/api/queue")).json()).toEqual({
      queue: [
        {
          issue: 12,
          bundle: bundle.id,
          approved: expect.any(String),
          opts: { budget: "5", repairs: 1 },
          waiting: "conflicts with PR #30",
        },
      ],
    });
    // Approving it again replaces its opts.
    await request("/api/queue", { method: "POST", body: { issue: 12, opts: { budget: "7" } } });
    const { queue } = await (await request("/api/queue")).json();
    expect(queue.map((/** @type {any} */ e) => [e.issue, e.opts.budget])).toEqual([[12, "7"]]);
  });

  it("refuses a stackOn, and lists an entry saved with one without it", async () => {
    const { root, bundle, started, request } = queueSetup([
      { number: 30, state: "OPEN", headRefName: "factory/7-abc-x" },
    ]);
    const res = await request("/api/queue", {
      method: "POST",
      body: { issue: 12, opts: { stackOn: 13 } },
    });
    expect(res.status).toBe(400);
    expect(await (await request("/api/queue")).json()).toEqual({ queue: [] });
    // An entry saved before stacking was removed.
    queueBuild(root, bundle.id, {
      issue: 12,
      approved: new Date().toISOString(),
      opts: { budget: "5", repairs: 1, stackOn: 13 },
    });
    await request("/api/github/refresh", { method: "POST" });
    expect(started).toEqual([]);
    expect(await (await request("/api/queue")).json()).toEqual({
      queue: [
        {
          issue: 12,
          bundle: bundle.id,
          approved: expect.any(String),
          opts: { budget: "5", repairs: 1 },
          waiting: "conflicts with PR #30",
        },
      ],
    });
  });

  it("refuses a request validateJob rejects, and an issue no bundle holds", async () => {
    const { request } = queueSetup();
    const post = async (/** @type {any} */ body) =>
      (await request("/api/queue", { method: "POST", body })).status;
    expect(await post({ issue: "x" })).toBe(400);
    expect(await post({})).toBe(400);
    expect(await post([])).toBe(400);
    expect(await post({ issue: 12, opts: { nope: 1 } })).toBe(400);
    expect(await post({ issue: 99 })).toBe(404);
  });

  it("takes an issue off the queue on DELETE, and answers 404 when it is not queued", async () => {
    const { request } = queueSetup([{ number: 30, state: "OPEN", headRefName: "factory/7-abc-x" }]);
    await request("/api/queue", { method: "POST", body: { issue: 12 } });
    expect((await request("/api/queue/12", { method: "DELETE" })).status).toBe(204);
    expect(await (await request("/api/queue")).json()).toEqual({ queue: [] });
    expect((await request("/api/queue/12", { method: "DELETE" })).status).toBe(404);
    expect((await request("/api/queue/x", { method: "DELETE" })).status).toBe(404);
  });

  it("starts a build approved before the server started", async () => {
    const { root, bundle } = queueCheckout();
    queueBuild(root, bundle.id, { issue: 12, approved: new Date().toISOString(), opts: {} });
    const jobs = createJobs({ runner: async () => 0 });
    createApp({ repoRoot: root, jobs, port, gh: stubGh([12, 13], []) });
    // it waits, rather than being dropped, until the first fetch of the GitHub copy lands
    await vi.waitFor(() =>
      expect(jobs.list().map((j) => [j.command, j.target])).toEqual([["build", "12"]]),
    );
    const record = /** @type {import("../lib/bundle.mjs").Bundle} */ (readBundle(root, bundle.id));
    expect(queueOf(record)).toEqual([]);
  });
});

describe("GET /api/log", () => {
  /** An app over a fresh checkout, whose action log holds `entries`. */
  function logSetup(/** @type {import("../lib/log.mjs").ActionEntry[]} */ entries = []) {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-log-"));
    for (const entry of entries) recordAction(root, entry);
    const jobs = createJobs({ runner: async () => 0 });
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot: root, jobs, port, gh });
    const get = (/** @type {string} */ url) => app.request(url, { headers: { host } });
    /** The actions of the entries `url` gives, in order. */
    const actions = async (/** @type {string} */ url) =>
      (await (await get(url)).json()).entries.map((/** @type {any} */ e) => e.action);
    return { root, get, actions };
  }

  /** @type {import("../lib/log.mjs").ActionEntry[]} */
  const SEEDED = [
    { action: "idea", time: "2026-12-01T10:00:00.000Z", via: "cli", bundle: "b1" },
    { action: "post", time: "2026-12-02T10:00:00.000Z", via: "ui", bundle: "b1", issue: 5 },
    { action: "build-finished", time: "2026-12-03T23:59:59.000Z", bundle: "b2", issue: 7 },
    {
      action: "archived",
      time: "2026-12-04T09:00:00.000Z",
      via: "import",
      bundle: "b2",
      details: { approximate: true },
    },
  ];

  it("gives { entries: [] } for a checkout with no log, and does not make one", async () => {
    const { root, get } = logSetup();
    const res = await get("/api/log");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entries: [] });
    expect(existsSync(path.join(root, ".factory", "log"))).toBe(false);
  });

  it("gives every entry newest first, with its fields and details", async () => {
    const { get, actions } = logSetup(SEEDED);
    expect(await actions("/api/log")).toEqual(["archived", "build-finished", "post", "idea"]);
    const [first] = (await (await get("/api/log")).json()).entries;
    expect(first).toMatchObject({
      action: "archived",
      time: "2026-12-04T09:00:00.000Z",
      via: "import",
      bundle: "b2",
      issue: null,
      details: { approximate: true },
    });
  });

  it("filters by bundle, issue and action", async () => {
    const { actions } = logSetup(SEEDED);
    expect(await actions("/api/log?bundle=b1")).toEqual(["post", "idea"]);
    expect(await actions("/api/log?issue=7")).toEqual(["build-finished"]);
    expect(await actions("/api/log?action=post")).toEqual(["post"]);
    expect(await actions("/api/log?bundle=b2&action=archived")).toEqual(["archived"]);
    expect(await actions("/api/log?bundle=nope")).toEqual([]);
    expect(await actions("/api/log?action=")).toEqual([
      "archived",
      "build-finished",
      "post",
      "idea",
    ]);
  });

  it("filters by since and until, both inclusive, as dates or times", async () => {
    const { actions } = logSetup(SEEDED);
    expect(await actions("/api/log?since=2026-12-02&until=2026-12-03")).toEqual([
      "build-finished",
      "post",
    ]);
    expect(await actions("/api/log?since=2026-12-04")).toEqual(["archived"]);
    expect(await actions("/api/log?until=2026-12-01")).toEqual(["idea"]);
    expect(
      await actions("/api/log?since=2026-12-02T10:00:00.000Z&until=2026-12-03T23:59:59.000Z"),
    ).toEqual(["build-finished", "post"]);
  });

  it("gives at most `limit` entries, the newest", async () => {
    const { actions } = logSetup(SEEDED);
    expect(await actions("/api/log?limit=2")).toEqual(["archived", "build-finished"]);
    expect(await actions("/api/log?limit=99999")).toHaveLength(4);
  });

  it("answers 400 for a malformed filter", async () => {
    const { get } = logSetup(SEEDED);
    for (const query of [
      "issue=x",
      "issue=1.5",
      "since=yesterday",
      "until=2026-13-45",
      "limit=0",
      "limit=-1",
      "limit=ten",
    ]) {
      const res = await get(`/api/log?${query}`);
      expect(res.status, query).toBe(400);
      expect((await res.json()).error, query).toEqual(expect.any(String));
    }
  });
});
