// @ts-check
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createJobs } from "../lib/ui-jobs.mjs";
import { createApp } from "../lib/ui-server.mjs";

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
  const app = createApp({ repoRoot, jobs, token, distDir, port });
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
