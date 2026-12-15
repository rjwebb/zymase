// @ts-check
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { STOPPED_EXIT } from "../lib/io.mjs";
import {
  clashKey,
  commandLine,
  createJobs,
  jobView,
  validateJob,
  workRef,
} from "../lib/ui-jobs.mjs";

const repoRoot = path.resolve("/somewhere", "checkout");

describe("validateJob", () => {
  it("resolves an idea file a draft names against repoRoot", () => {
    const checked = validateJob(
      { command: "draft", target: ".factory/ideas/add-a-dark-mode.md" },
      repoRoot,
    );
    expect(checked).toMatchObject({
      spec: {
        command: "draft",
        target: path.join(repoRoot, ".factory", "ideas", "add-a-dark-mode.md"),
      },
    });
  });

  it("passes a description or an issue number to draft as written", () => {
    expect(validateJob({ command: "draft", target: "add a dark mode" }, repoRoot)).toMatchObject({
      spec: { target: "add a dark mode" },
    });
    expect(validateJob({ command: "draft", target: "#12" }, repoRoot)).toMatchObject({
      spec: { target: "#12" },
    });
  });

  it("accepts post on a draft and on a revise", () => {
    expect(
      validateJob({ command: "draft", target: "add a dark mode", opts: { post: true } }, repoRoot),
    ).toMatchObject({ spec: { opts: { post: true } } });
    expect(
      validateJob(
        { command: "revise", target: "12", comment: "shorter", opts: { post: true } },
        repoRoot,
      ),
    ).toMatchObject({ spec: { opts: { post: true } } });
  });
});

describe("validateJob for revise", () => {
  it("resolves a draft file against repoRoot", () => {
    expect(
      validateJob(
        { command: "revise", target: ".factory/packets/some-idea.md", comment: "a comment" },
        repoRoot,
      ),
    ).toMatchObject({
      spec: {
        command: "revise",
        target: path.join(repoRoot, ".factory", "packets", "some-idea.md"),
        comment: "a comment",
      },
    });
  });

  it("passes a draft key or an issue number on as written", () => {
    for (const target of ["some-idea", "123", "#123"])
      expect(
        validateJob({ command: "revise", target, comment: "a comment" }, repoRoot),
      ).toMatchObject({ spec: { target } });
  });

  it("rejects a target that is not an issue number, draft file or key", () => {
    expect(
      validateJob({ command: "revise", target: "Not a key!", comment: "a comment" }, repoRoot),
    ).toEqual({ error: "Not an issue number, draft file or draft key." });
  });
});

describe("clashKey", () => {
  /** @param {string} target */
  const reviseKey = (target) => {
    const checked = validateJob({ command: "revise", target, comment: "a comment" }, repoRoot);
    if (!("spec" in checked)) throw new Error(checked.error);
    return clashKey(checked.spec);
  };

  it("keys a revise of a draft file or key as a draft of the same draft", () => {
    expect(reviseKey(".factory/packets/123.md")).toBe("draft:123");
    expect(reviseKey(".factory/packets/123.md")).toBe(
      clashKey({ command: "draft", target: "123", comment: "", opts: {} }),
    );
    expect(reviseKey(".factory/packets/some-idea.md")).toBe("draft:some-idea");
    expect(reviseKey("some-idea")).toBe("draft:some-idea");
    const idea = validateJob({ command: "draft", target: ".factory/ideas/some-idea.md" }, repoRoot);
    if (!("spec" in idea)) throw new Error(idea.error);
    expect(clashKey(idea.spec)).toBe("draft:some-idea");
  });

  it("keys a draft from an idea file as one from its text would be", () => {
    const checked = validateJob(
      { command: "draft", target: ".factory/ideas/add-a-dark-mode.md" },
      repoRoot,
    );
    if (!("spec" in checked)) throw new Error(checked.error);
    expect(clashKey(checked.spec)).toBe("draft:add-a-dark-mode");
    expect(clashKey({ command: "draft", target: "Add a dark mode", comment: "", opts: {} })).toBe(
      "draft:add-a-dark-mode",
    );
  });
});

/** @param {any} input */
const specOf = (input) => {
  const checked = validateJob(input, repoRoot);
  if ("error" in checked) throw new Error(checked.error);
  return checked.spec;
};

describe("workRef", () => {
  it("names the draft's key, the issue or the draft file", () => {
    expect(workRef(specOf({ command: "build", target: "12" }))).toBe("12");
    expect(workRef(specOf({ command: "draft", target: "#12" }))).toBe("12");
    expect(workRef(specOf({ command: "draft", target: ".factory/ideas/add-a-flag.md" }))).toBe(
      "add-a-flag",
    );
    expect(workRef(specOf({ command: "revise", target: "some-idea", comment: "shorter" }))).toBe(
      "some-idea",
    );
    expect(workRef(specOf({ command: "check", target: "#7" }))).toBe("7");
    expect(workRef(specOf({ command: "post", target: ".factory/packets/some-idea-2.md" }))).toBe(
      "some-idea-2.md",
    );
  });

  it("names the bundle ID when the job's draft or idea has one", () => {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-workref-"));
    const id = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
    mkdirSync(path.join(root, ".factory", "ideas"), { recursive: true });
    mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
    writeFileSync(
      path.join(root, ".factory", "ideas", "stamped.md"),
      `An idea\n\n<!-- zymase-bundle ${id} -->\n`,
    );
    writeFileSync(path.join(root, ".factory", "ideas", "plain.md"), "An idea\n");
    writeFileSync(
      path.join(root, ".factory", "packets", "stamped.md"),
      `<!-- factory-packet bundle=${id} -->\n# A packet\n`,
    );
    /** @param {any} input */
    const ref = (input) => {
      const checked = validateJob(input, root);
      if ("error" in checked) throw new Error(checked.error);
      return workRef(checked.spec, root);
    };
    expect(ref({ command: "draft", target: ".factory/ideas/stamped.md" })).toBe(id);
    expect(ref({ command: "post", target: ".factory/packets/stamped.md" })).toBe(id);
    expect(ref({ command: "revise", target: "stamped", comment: "shorter" })).toBe(id);
    expect(ref({ command: "draft", target: ".factory/ideas/plain.md" })).toBe("plain");
    expect(ref({ command: "build", target: "12" })).toBe("12");
  });
});

describe("commandLine", () => {
  it("writes the command as typed at a terminal, leaving out the defaults", () => {
    expect(commandLine(specOf({ command: "build", target: "12" }), repoRoot)).toBe(
      "pnpm exec zymase build 12",
    );
    expect(
      commandLine(
        specOf({
          command: "build",
          target: "12",
          opts: { post: true, force: true, budget: "8", repairs: 2 },
        }),
        repoRoot,
      ),
    ).toBe("pnpm exec zymase build 12 --budget 8 --repairs 2 --post --force");
    // build has no dry run.
    expect(
      validateJob({ command: "build", target: "12", opts: { dryRun: true } }, "/repo"),
    ).toHaveProperty("error");
  });

  it("refuses stackOn as an option build does not have", () => {
    expect(validateJob({ command: "build", target: "12", opts: { stackOn: 11 } }, "/repo")).toEqual(
      { error: 'build has no option "stackOn"' },
    );
    expect(
      validateJob({ command: "draft", target: "12", opts: { stackOn: 11 } }, "/repo"),
    ).toHaveProperty("error");
  });

  it("passes an effort level as --effort, and refuses any other", () => {
    for (const command of ["draft", "revise", "build"]) {
      const spec = specOf({ command, target: "12", comment: "x", opts: { effort: "high" } });
      expect(spec.opts.effort).toBe("high");
      expect(commandLine(spec, repoRoot)).toContain(" --effort high");
      expect(
        validateJob({ command, target: "12", comment: "x", opts: { effort: "huge" } }, repoRoot),
      ).toEqual({ error: "Not an effort level: low, medium, high, xhigh or max." });
      const none = specOf({ command, target: "12", comment: "x", opts: { effort: "" } });
      expect(none.opts).not.toHaveProperty("effort");
      expect(commandLine(none, repoRoot)).not.toContain("--effort");
    }
    expect(
      validateJob({ command: "check", target: "12", opts: { effort: "high" } }, repoRoot),
    ).toHaveProperty("error");
  });

  it("makes file targets relative and quotes what a shell would split", () => {
    expect(
      commandLine(specOf({ command: "post", target: ".factory/packets/12.md" }), repoRoot),
    ).toBe("pnpm exec zymase post .factory/packets/12.md");
    expect(
      commandLine(
        specOf({
          command: "revise",
          target: "some-idea",
          comment: "don't split it",
          opts: { ask: false, model: "opus" },
        }),
        repoRoot,
      ),
    ).toBe("pnpm exec zymase revise some-idea 'don'\\''t split it' --no-ask --model opus");
    expect(commandLine(specOf({ command: "draft", target: "add a dark mode" }), repoRoot)).toBe(
      "pnpm exec zymase draft 'add a dark mode'",
    );
    expect(
      commandLine(
        specOf({ command: "draft", target: "add a dark mode", opts: { post: true } }),
        repoRoot,
      ),
    ).toBe("pnpm exec zymase draft 'add a dark mode' --post");
  });

  it("passes post's parts as --parts, and refuses a list that is not of part numbers", () => {
    expect(
      commandLine(
        specOf({
          command: "post",
          target: ".factory/packets/12.md",
          opts: { yes: true, parts: "1,3" },
        }),
        repoRoot,
      ),
    ).toBe("pnpm exec zymase post .factory/packets/12.md --yes --parts 1,3");
    expect(
      validateJob(
        { command: "post", target: ".factory/packets/12.md", opts: { parts: "one" } },
        "/repo",
      ),
    ).toHaveProperty("error");
  });
});

describe("createJobs stop and clear", () => {
  it("stops a running job through its signal, and refuses to stop it again once it ends", async () => {
    const jobs = createJobs({
      runner: (_job, io) =>
        new Promise((resolve) =>
          io.signal?.addEventListener("abort", () => resolve(STOPPED_EXIT), { once: true }),
        ),
    });
    const started = jobs.start(specOf({ command: "build", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    await new Promise((r) => setImmediate(r));
    expect(jobs.stop(job.id)).toEqual({ status: 200 });
    expect(jobs.stop(job.id)).toEqual({ status: 200 });
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect(job.exitCode).toBe(130);
    expect(jobView(job, repoRoot)).toMatchObject({
      stopping: true,
      stopped: true,
      ref: "12",
      commandLine: "pnpm exec zymase build 12",
    });
    expect(jobView(job).endedAt).toBeGreaterThanOrEqual(job.startedAt);
    expect(jobs.stop(job.id)).toEqual({ status: 409, error: "the job has ended" });
    expect(jobs.stop("nope")).toEqual({ status: 404, error: "no such job" });
  });

  it("answers a waiting question with the stop", async () => {
    const jobs = createJobs({
      runner: async (_job, io) => {
        try {
          await io.ask(["First?"]);
          return 0;
        } catch (e) {
          return /** @type {any} */ (e).code;
        }
      },
    });
    const started = jobs.start(specOf({ command: "draft", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    await vi.waitFor(() => expect(job.state).toBe("waiting"));
    jobs.stop(job.id);
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect(job.exitCode).toBe(130);
    expect(job.events.map((e) => e.type)).toEqual(["questions", "err", "answered", "exit"]);
    expect(job.events[2]).toEqual({ type: "answered", stopped: true });
  });

  it("keeps each event's time in job.times, at the event's index", async () => {
    const before = Date.now();
    const jobs = createJobs({
      runner: async (_job, io) => {
        io.out("one");
        io.err("two");
        return 0;
      },
    });
    const started = jobs.start(specOf({ command: "check", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    expect(job.times).toEqual([]);
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect(job.events.map((e) => e.type)).toEqual(["out", "err", "exit"]);
    expect(job.times).toHaveLength(job.events.length);
    for (const [i, t] of job.times.entries()) {
      expect(t).toBeGreaterThanOrEqual(i ? job.times[i - 1] : before);
      expect(t).toBeLessThanOrEqual(Date.now());
    }
    expect(job.events[0]).toEqual({ type: "out", text: "one" });
  });

  it("says since when a job has waited for answers, until they come", async () => {
    const jobs = createJobs({
      runner: async (_job, io) => {
        await io.ask(["First?"]);
        return 0;
      },
    });
    const started = jobs.start(specOf({ command: "draft", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    expect(jobView(job).waitingSince).toBeNull();
    await vi.waitFor(() => expect(job.state).toBe("waiting"));
    const since = jobView(job).waitingSince;
    expect(typeof since).toBe("number");
    expect(since).toBeGreaterThanOrEqual(job.startedAt);
    expect(jobs.answer(job.id, { answers: ["Yes"] })).toEqual({ status: 200 });
    expect(jobView(job).waitingSince).toBeNull();
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect(jobView(job).waitingSince).toBeNull();
  });

  it("says since when a job has waited for a yes or no, until it comes", async () => {
    const jobs = createJobs({
      runner: async (_job, io) => ((await io.confirm("Go on?", true)) ? 0 : 1),
    });
    const started = jobs.start(specOf({ command: "draft", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    await vi.waitFor(() => expect(job.state).toBe("waiting"));
    const since = jobView(job).waitingSince;
    expect(typeof since).toBe("number");
    expect(since).toBeGreaterThanOrEqual(job.startedAt);
    expect(jobs.answer(job.id, { confirm: false })).toEqual({ status: 200 });
    expect(jobView(job).waitingSince).toBeNull();
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect(job.exitCode).toBe(1);
  });

  it("stops saying a job waits once it is stopped while waiting", async () => {
    const jobs = createJobs({
      runner: async (_job, io) => {
        try {
          await io.ask(["First?"]);
          return 0;
        } catch (e) {
          return /** @type {any} */ (e).code;
        }
      },
    });
    const started = jobs.start(specOf({ command: "draft", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    await vi.waitFor(() => expect(job.state).toBe("waiting"));
    expect(typeof jobView(job).waitingSince).toBe("number");
    jobs.stop(job.id);
    expect(jobView(job).waitingSince).toBeNull();
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect(jobView(job).waitingSince).toBeNull();
  });

  it("ends a job stopped before it began without running it", async () => {
    let ran = false;
    const jobs = createJobs({
      runner: async () => {
        ran = true;
        return 0;
      },
    });
    const started = jobs.start(specOf({ command: "build", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    jobs.stop(started.job.id);
    await vi.waitFor(() => expect(started.job.state).toBe("done"));
    expect(ran).toBe(false);
    expect(started.job.exitCode).toBe(130);
  });

  it("clears the jobs that have ended, and keeps the running ones", async () => {
    /** @type {() => void} */
    let release = () => {};
    const blocked = new Promise((resolve) => {
      release = () => resolve(0);
    });
    const jobs = createJobs({
      runner: (job) =>
        job.command === "build" ? /** @type {Promise<number>} */ (blocked) : Promise.resolve(0),
    });
    jobs.start(specOf({ command: "check", target: "12" }));
    jobs.start(specOf({ command: "build", target: "12" }));
    await vi.waitFor(() => expect(jobs.list()[0].state).toBe("done"));
    expect(jobs.clear()).toBe(1);
    expect(jobs.list().map((j) => j.command)).toEqual(["build"]);
    release();
    await vi.waitFor(() => expect(jobs.list()[0].state).toBe("done"));
    expect(jobs.clear()).toBe(1);
    expect(jobs.list()).toEqual([]);
  });
});

describe("brainstorm jobs", () => {
  it("takes an idea file or a description, and not an issue number", () => {
    expect(
      validateJob({ command: "brainstorm", target: ".factory/ideas/x.md" }, repoRoot),
    ).toMatchObject({
      spec: {
        command: "brainstorm",
        target: path.join(repoRoot, ".factory", "ideas", "x.md"),
        opts: { budget: "10", ask: true },
      },
    });
    expect(
      validateJob({ command: "brainstorm", target: "add a dark mode" }, repoRoot),
    ).toMatchObject({ spec: { target: "add a dark mode" } });
    for (const target of ["12", "#12"])
      expect(validateJob({ command: "brainstorm", target }, repoRoot)).toEqual({
        error: "brainstorm takes an idea file or a description, not an issue number.",
      });
    expect(validateJob({ command: "brainstorm", target: "docs/x.md" }, repoRoot)).toEqual({
      error: "Not an idea file in .factory/ideas/.",
    });
    expect(
      validateJob(
        { command: "brainstorm", target: ".factory/ideas/x.md", opts: { force: true } },
        repoRoot,
      ),
    ).toEqual({ error: 'brainstorm has no option "force"' });
    const spec = specOf({
      command: "brainstorm",
      target: ".factory/ideas/x.md",
      opts: { model: "opus", effort: "high", budget: "3", ask: false },
    });
    expect(commandLine(spec, repoRoot)).toBe(
      "pnpm exec zymase brainstorm .factory/ideas/x.md --budget 3 --no-ask --model opus --effort high",
    );
  });

  it("clashes with a draft of the same idea, and names the idea as its work", () => {
    const brainstorm = specOf({ command: "brainstorm", target: ".factory/ideas/some-idea.md" });
    const draft = specOf({ command: "draft", target: ".factory/ideas/some-idea.md" });
    expect(clashKey(brainstorm)).toBe("idea:some-idea");
    expect(clashKey(specOf({ command: "brainstorm", target: "Some idea" }))).toBe("idea:some-idea");
    expect(workRef(brainstorm)).toBe("some-idea");
    // Either way round, while the first runs.
    for (const [a, b] of [
      [brainstorm, draft],
      [draft, brainstorm],
    ]) {
      const jobs = createJobs({ runner: () => new Promise(() => {}) });
      const first = jobs.start(a);
      if (!("job" in first)) throw new Error("clash");
      expect(jobs.start(b)).toEqual({ clash: first.job });
    }
    // A draft of another idea, or of an issue, does not clash.
    const jobs = createJobs({ runner: () => new Promise(() => {}) });
    jobs.start(brainstorm);
    expect(
      jobs.start(specOf({ command: "draft", target: ".factory/ideas/other.md" })),
    ).toHaveProperty("job");
    expect(jobs.start(specOf({ command: "draft", target: "12" }))).toHaveProperty("job");
  });

  it("ends a waiting job's questions when the answers say end", async () => {
    /** @type {any} */
    let got;
    const jobs = createJobs({
      runner: async (_job, io) => {
        got = await io.ask(["First?", "Second?"]);
        return 0;
      },
    });
    const started = jobs.start(specOf({ command: "brainstorm", target: ".factory/ideas/x.md" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    await vi.waitFor(() => expect(job.state).toBe("waiting"));
    expect(jobs.answer(job.id, { answers: ["Yes"], end: "soon" })).toEqual({
      status: 400,
      error: "end is not true or false",
    });
    expect(jobs.answer(job.id, { answers: ["Yes"], end: true })).toEqual({ status: 200 });
    await vi.waitFor(() => expect(job.state).toBe("done"));
    expect([...got]).toEqual([
      { q: "First?", a: "Yes" },
      { q: "Second?", a: "" },
    ]);
    expect(got.ended).toBe(true);
    expect(job.events.find((e) => e.type === "answered")).toEqual({
      type: "answered",
      answers: got,
      ended: true,
    });
  });
});

describe("createJobs job cost", () => {
  /** @param {{ session_id: string, total_cost_usd: number }[]} results */
  async function costOf(results) {
    const jobs = createJobs({
      runner: async (_job, io) => {
        for (const r of results) io.onEvent?.({ type: "result", subtype: "success", ...r });
        return 0;
      },
    });
    const started = jobs.start(specOf({ command: "build", target: "12" }));
    if (!("job" in started)) throw new Error("clash");
    const { job } = started;
    await vi.waitFor(() => expect(job.state).toBe("done"));
    return job.cost;
  }

  it("counts a session's total once when one process prints it several times", async () => {
    const result = { session_id: "s1", total_cost_usd: 17.703973 };
    expect(await costOf([result, result, result])).toBeCloseTo(17.703973, 6);
  });

  it("counts a resumed session's latest total, not the sum of its totals", async () => {
    expect(
      await costOf([
        { session_id: "s1", total_cost_usd: 1.7969016 },
        { session_id: "s1", total_cost_usd: 1.9977742 },
      ]),
    ).toBeCloseTo(1.9977742, 6);
  });

  it("adds the totals of different sessions", async () => {
    expect(
      await costOf([
        { session_id: "s1", total_cost_usd: 1.5 },
        { session_id: "s2", total_cost_usd: 0.25 },
        { session_id: "s1", total_cost_usd: 1.75 },
      ]),
    ).toBeCloseTo(2, 6);
  });
});
