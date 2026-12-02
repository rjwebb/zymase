// @ts-check
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { addToBundle, bundleLine, createBundle, isBundleId } from "../lib/bundle.mjs";
import { renderDraft } from "../lib/packet.mjs";
import { createGithubCache } from "../lib/ui-github.mjs";
import { createJobs, validateJob } from "../lib/ui-jobs.mjs";
import { createApp, createServerState, whenIdle } from "../lib/ui-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const token = "test-token";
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
  const app = createApp({ repoRoot, jobs, token, distDir, port, gh });
  /**
   * @param {string} url
   * @param {{ method?: string, body?: any, headers?: Record<string, string> }} [init]
   */
  const request = (url, init = {}) =>
    app.request(url, {
      method: init.method ?? "GET",
      headers: {
        host,
        "x-zymase-token": token,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { app, jobs, request };
}

/** The events in a server-sent-events body, in order. */
const sseEvents = (/** @type {string} */ body) =>
  body
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5)));

describe("the zymase ui server", () => {
  it("stops a job on POST /api/jobs/:id/stop, and clears ended jobs on DELETE /api/jobs", async () => {
    const { jobs, request } = setup(
      (_job, io) =>
        new Promise((resolve) =>
          io.signal?.addEventListener("abort", () => resolve(130), { once: true }),
        ),
    );
    const started = await request("/api/jobs", {
      method: "POST",
      body: { command: "build", target: "12" },
    });
    const job = await started.json();
    expect(job).toMatchObject({ ref: "12", commandLine: "pnpm exec zymase build 12" });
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

  it("refuses an API request without the token, and one with a foreign Host", async () => {
    const { request } = setup(async () => 0);
    const noToken = await request("/api/jobs", { headers: { "x-zymase-token": "" } });
    expect(noToken.status).toBe(401);
    const wrongToken = await request("/api/jobs", { headers: { "x-zymase-token": "nope" } });
    expect(wrongToken.status).toBe(401);
    const foreign = await request("/api/jobs", { headers: { host: "evil.example:4747" } });
    expect(foreign.status).toBe(403);
    const ok = await request("/api/jobs");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual([]);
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

    const stream = await request(`/api/jobs/${job.id}/events?token=${token}`, {
      headers: { "x-zymase-token": "" },
    });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(sseEvents(await stream.text()).map((e) => e.type)).toEqual([
      "out",
      "err",
      "session",
      "questions",
      "answered",
      "exit",
    ]);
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
    const root = await request("/", { headers: { "x-zymase-token": "" } });
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("fixture app");
    const deep = await request("/jobs/3", { headers: { "x-zymase-token": "" } });
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("fixture app");
  });

  it("serves a placeholder page when the app is not built", async () => {
    const { request } = setup(async () => 0);
    const root = await request("/", { headers: { "x-zymase-token": "" } });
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
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  /** A gh that fails as a logged-out one does. */
  const failingGh = () => {
    throw Object.assign(new Error("Command failed: gh"), { stderr: "gh: not logged in\n" });
  };

  /**
   * An app over a fresh checkout, whose gh calls go to `gh`.
   * @param {(...args: string[]) => string} gh
   */
  function ideasSetup(gh) {
    calls.length = 0;
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-ideas-"));
    const jobs = createJobs({ runner: async () => 0 });
    const app = createApp({ repoRoot: root, jobs, token, port, gh });
    /**
     * @param {string} url
     * @param {{ method?: string, body?: any, headers?: Record<string, string> }} [init]
     */
    const request = (url, init = {}) =>
      app.request(url, {
        method: init.method ?? "GET",
        headers: {
          host,
          "x-zymase-token": token,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    return { root, request };
  }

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
    const res = await request("/api/ideas");
    expect(res.status).toBe(200);
    const listed = await res.json();
    expect(listed.local).toHaveLength(1);
    expect(listed.local[0]).toMatchObject({ file: "add-a-dark-mode.md", stage: "idea" });
    expect(listed.issues).toEqual([]);
    expect(listed.issuesError).toContain("not logged in");
  });

  it("refuses both routes without the token", async () => {
    const { root, request } = ideasSetup(workingGh);
    const list = await request("/api/ideas", { headers: { "x-zymase-token": "" } });
    expect(list.status).toBe(401);
    const write = await request("/api/ideas", {
      method: "POST",
      body: { text: "Add a dark mode" },
      headers: { "x-zymase-token": "" },
    });
    expect(write.status).toBe(401);
    expect(existsSync(path.join(root, ".factory", "ideas"))).toBe(false);
    expect(calls).toEqual([]);
  });

  it("lists the factory/ PRs with their state, from one gh pr list", async () => {
    const { request } = ideasSetup(workingGh);
    const res = await request("/api/prs");
    expect(res.status).toBe(200);
    const listed = await res.json();
    expect(listed.prs).toEqual([PRS[0], PRS[2]]);
    expect(listed.prsError).toBeUndefined();
    const prList = calls.filter((c) => c[0] === "pr" && c[1] === "list");
    expect(prList).toHaveLength(1);
    expect(prList[0]).toEqual(expect.arrayContaining(["-R", "o/r", "--state", "all"]));
  });

  it("answers no PRs and prsError when gh fails", async () => {
    const { request } = ideasSetup(failingGh);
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

  it("answers the refresh with the errors when gh fails", async () => {
    const { request } = ideasSetup(failingGh);
    const res = await request("/api/github/refresh", { method: "POST" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.issuesError).toContain("could not list the GitHub issues");
    expect(body.prsError).toContain("could not list the GitHub pull requests");
    const refused = await request("/api/github/refresh", {
      method: "POST",
      headers: { "x-zymase-token": "" },
    });
    expect(refused.status).toBe(401);
  });

  it("streams a changed event when the GitHub copy changes", async () => {
    const { request } = ideasSetup(workingGh);
    const refused = await request("/api/github/events", { headers: { "x-zymase-token": "" } });
    expect(refused.status).toBe(401);

    const stream = await request(`/api/github/events?token=${token}`, {
      headers: { "x-zymase-token": "" },
    });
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
    const app = createApp({ repoRoot: root, jobs, token, port, gh: workingGh });
    const headers = { host, "x-zymase-token": token, "content-type": "application/json" };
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

  it("refuses the PRs route without the token", async () => {
    const { request } = ideasSetup(workingGh);
    const res = await request("/api/prs", { headers: { "x-zymase-token": "" } });
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });
});

describe("the zymase ui GitHub webhook route", () => {
  const secret = "s";
  /** @type {string[][]} */
  const calls = [];
  const gh = (/** @type {string[]} */ ...args) => {
    calls.push(args);
    if (args[0] === "repo" && args[1] === "view") return JSON.stringify({ nameWithOwner: "o/r" });
    if (args[0] === "issue" && args[1] === "list") return JSON.stringify(ISSUES);
    if (args[0] === "pr" && args[1] === "list") return JSON.stringify(PRS);
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };

  /**
   * An app over a fresh checkout, taking deliveries signed with `webhookSecret`.
   * @param {string} [webhookSecret]
   */
  function hookSetup(webhookSecret = secret) {
    calls.length = 0;
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-hook-"));
    const jobs = createJobs({ runner: async () => 0 });
    const app = createApp({ repoRoot: root, jobs, token, port, gh, webhookSecret });
    /** @param {string} url @param {Record<string, string>} [headers] */
    const request = (url, headers = {}) =>
      app.request(url, { headers: { host, "x-zymase-token": token, ...headers } });
    /**
     * Posts a delivery of `event` with `payload`, signed with `signWith` (or with the
     * signature `signature` given as is), with no token.
     * @param {string} event
     * @param {any} payload
     * @param {{ signWith?: string, signature?: string, raw?: string }} [opts]
     */
    const deliver = (event, payload, { signWith = secret, signature, raw } = {}) => {
      const body = raw ?? JSON.stringify(payload);
      const sig =
        signature ?? `sha256=${createHmac("sha256", signWith).update(body).digest("hex")}`;
      return app.request("/webhook/github", {
        method: "POST",
        headers: {
          host,
          "content-type": "application/json",
          "x-github-event": event,
          ...(sig ? { "x-hub-signature-256": sig } : {}),
        },
        body,
      });
    };
    return { request, deliver };
  }

  const issue4 = {
    number: 4,
    title: "A new idea",
    state: "open",
    html_url: "https://github.com/o/r/issues/4",
    labels: [{ name: "enhancement", color: "fff" }],
  };
  const issueNumbers = async (/** @type {Response} */ res) =>
    (await res.json()).issues.map((/** @type {any} */ i) => i.number);

  it("adds an issue opened on GitHub to GET /api/ideas", async () => {
    const { request, deliver } = hookSetup();
    await request("/api/ideas");
    const res = await deliver("issues", { action: "opened", issue: issue4 });
    expect(res.status).toBe(204);
    const ideas = await (await request("/api/ideas")).json();
    expect(ideas.issues).toContainEqual({
      number: 4,
      title: "A new idea",
      url: "https://github.com/o/r/issues/4",
    });
  });

  it("refuses a delivery with a missing or wrong signature, and changes nothing", async () => {
    const { request, deliver } = hookSetup();
    const before = await issueNumbers(await request("/api/ideas"));
    const unsigned = await deliver(
      "issues",
      { action: "opened", issue: issue4 },
      { signature: "" },
    );
    expect(unsigned.status).toBe(401);
    const wrong = await deliver("issues", { action: "opened", issue: issue4 }, { signWith: "t" });
    expect(wrong.status).toBe(401);
    const garbled = await deliver(
      "issues",
      { action: "opened", issue: issue4 },
      { signature: "sha256=abc" },
    );
    expect(garbled.status).toBe(401);
    expect(await issueNumbers(await request("/api/ideas"))).toEqual(before);
  });

  it("removes a closed issue, and hides one labelled factory", async () => {
    const { request, deliver } = hookSetup();
    expect(await issueNumbers(await request("/api/ideas"))).toEqual([1, 3]);
    await deliver("issues", { action: "opened", issue: issue4 });
    expect(await issueNumbers(await request("/api/ideas"))).toEqual([4, 1, 3]);
    await deliver("issues", { action: "closed", issue: { ...issue4, state: "closed" } });
    expect(await issueNumbers(await request("/api/ideas"))).toEqual([1, 3]);
    await deliver("issues", {
      action: "labeled",
      issue: {
        ...ISSUES[2],
        html_url: ISSUES[2].url,
        state: "open",
        labels: [{ name: "factory" }],
      },
    });
    expect(await issueNumbers(await request("/api/ideas"))).toEqual([1]);
    // a pull request's issue event is not an issue
    await deliver("issues", { action: "opened", issue: { ...issue4, pull_request: {} } });
    expect(await issueNumbers(await request("/api/ideas"))).toEqual([1]);
  });

  it("shows a merged PR as MERGED in GET /api/prs", async () => {
    const { request, deliver } = hookSetup();
    await request("/api/prs");
    const res = await deliver("pull_request", {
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
    expect(res.status).toBe(204);
    const { prs } = await (await request("/api/prs")).json();
    expect(prs.find((/** @type {any} */ p) => p.number === 11)).toMatchObject({
      state: "MERGED",
    });
    await deliver("pull_request", {
      action: "opened",
      pull_request: {
        number: 12,
        title: "New",
        html_url: "https://github.com/o/r/pull/12",
        state: "open",
        merged: false,
        head: { ref: "factory/4-new" },
      },
    });
    const after = await (await request("/api/prs")).json();
    expect(after.prs[0]).toEqual({
      number: 12,
      title: "New",
      url: "https://github.com/o/r/pull/12",
      state: "OPEN",
      headRefName: "factory/4-new",
    });
  });

  it("streams a changed event for a signed delivery, without running gh", async () => {
    const { request, deliver } = hookSetup();
    await request("/api/ideas");
    const ran = calls.length;
    const stream = await request(`/api/github/events?token=${token}`);
    const reader = /** @type {ReadableStream<Uint8Array>} */ (stream.body).getReader();
    await deliver("issues", { action: "opened", issue: issue4 });
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: changed")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(text).toContain("event: changed");
    await reader.cancel();
    expect(calls).toHaveLength(ran);
  });

  it("answers ping and other events with 204, and a malformed body with 400", async () => {
    const { deliver } = hookSetup();
    expect((await deliver("ping", { zen: "hi" })).status).toBe(204);
    expect((await deliver("push", { ref: "main" })).status).toBe(204);
    expect((await deliver("issues", null, { raw: "{not json" })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("gives the copy's syncError on GET /api/ideas and GET /api/prs", async () => {
    const github = createGithubCache(gh);
    const app = createApp({
      repoRoot: mkdtempSync(path.join(tmpdir(), "zymase-ui-hook-")),
      jobs: createJobs({ runner: async () => 0 }),
      token,
      port,
      gh,
      github,
    });
    const headers = { host, "x-zymase-token": token };
    expect(await (await app.request("/api/ideas", { headers })).json()).not.toHaveProperty(
      "syncError",
    );
    github.setSyncError("not syncing with GitHub: no extension");
    expect(await (await app.request("/api/ideas", { headers })).json()).toMatchObject({
      syncError: "not syncing with GitHub: no extension",
    });
    expect(await (await app.request("/api/prs", { headers })).json()).toMatchObject({
      syncError: "not syncing with GitHub: no extension",
    });
  });

  it("is 404 without a webhook secret", async () => {
    const { deliver } = hookSetup(undefined);
    const noSecret = createApp({
      repoRoot: mkdtempSync(path.join(tmpdir(), "zymase-ui-hook-")),
      jobs: createJobs({ runner: async () => 0 }),
      token,
      port,
      gh,
    });
    const res = await noSecret.request("/webhook/github", {
      method: "POST",
      headers: { host, "x-github-event": "ping", "x-hub-signature-256": "sha256=x" },
      body: "{}",
    });
    expect(res.status).toBe(404);
    expect((await deliver("ping", {})).status).toBe(204);
  });
});

describe("the server's identity and pending update", () => {
  it("streams the id and update at once and when the update changes", async () => {
    const jobs = createJobs({ runner: async () => 0 });
    const server = createServerState("abc");
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const app = createApp({ repoRoot, jobs, token, port, gh, server });
    const refused = await app.request("/api/server/events", { headers: { host } });
    expect(refused.status).toBe(401);
    const stream = await app.request(`/api/server/events?token=${token}`, { headers: { host } });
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
    expect(text).toContain('{"id":"abc","update":null}');
    server.setUpdate({ commit: "1234567", subject: "Fix it" });
    await readUntil("1234567");
    expect(text).toContain('{"id":"abc","update":{"commit":"1234567","subject":"Fix it"}}');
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
