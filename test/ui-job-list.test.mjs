// @ts-check
import { describe, expect, it } from "vitest";
import {
  duration,
  failed,
  jobChanges,
  jobStatus,
  notice,
  startedLabel,
  totalCost,
  withJob,
} from "../ui/src/jobs.mjs";

/** @param {Partial<import("../ui/src/jobs.mjs").Job>} j */
const job = (j) => ({
  id: "1",
  command: "build",
  target: "12",
  state: /** @type {const} */ ("done"),
  exitCode: 0,
  startedAt: 0,
  endedAt: null,
  terminal: null,
  cost: 0,
  ...j,
});

describe("duration", () => {
  it("rounds to seconds, minutes, or hours and minutes", () => {
    expect(duration(12_400)).toBe("12s");
    expect(duration(4 * 60_000 + 10_000)).toBe("4m");
    expect(duration(65 * 60_000)).toBe("1h 5m");
    expect(duration(2 * 3_600_000)).toBe("2h");
    expect(duration(-5)).toBe("0s");
  });
});

describe("startedLabel", () => {
  it("gives the date as well as the time a job started", () => {
    const t = Date.parse("2026-01-01T12:00:00Z");
    expect(startedLabel({ startedAt: t })).toBe(`started ${new Date(t).toLocaleString()}`);
    expect(startedLabel({ startedAt: t })).toContain("2026");
  });
});

describe("jobStatus", () => {
  it("says how long a job has run, or how long it took and when it ended", () => {
    expect(jobStatus(job({ state: "running", startedAt: 0 }), 90_000)).toBe("running 1m");
    expect(jobStatus(job({ state: "running", stopping: true }), 5_000)).toBe("stopping 5s");
    expect(jobStatus(job({ state: "waiting" }), 5_000)).toBe("waiting for you");
    expect(jobStatus(job({ exitCode: 1, endedAt: 120_000 }), 180_000)).toBe(
      "exit 1 · took 2m · 1m ago",
    );
    expect(jobStatus(job({ exitCode: 130, stopped: true, endedAt: 1_000 }), 2_000)).toBe(
      "stopped · took 1s · 1s ago",
    );
  });
});

describe("failed", () => {
  it("marks a non-zero exit and a build that escalated or failed, but not a stop", () => {
    expect(failed(job({ exitCode: 1 }))).toBe(true);
    expect(failed(job({ terminal: "ESCALATE" }))).toBe(true);
    expect(failed(job({ terminal: "RETRYABLE_FAILURE" }))).toBe(true);
    expect(failed(job({ terminal: "PR_READY" }))).toBe(false);
    expect(failed(job({ exitCode: 130, stopped: true }))).toBe(false);
    expect(failed(job({ state: "running", exitCode: null }))).toBe(false);
  });
});

describe("totalCost", () => {
  it("adds every job's cost", () => {
    expect(totalCost([job({ cost: 1.5 }), job({ cost: 0.25 }), job({})])).toBe(1.75);
  });
});

describe("jobChanges and notice", () => {
  it("finds jobs that began waiting or ended since the last poll", () => {
    const before = [job({ id: "1", state: "running" }), job({ id: "2", state: "running" })];
    const after = [
      job({ id: "1", state: "waiting" }),
      job({ id: "2", state: "done", terminal: "PR_READY" }),
      job({ id: "3", state: "waiting" }),
      job({ id: "4", state: "done" }),
    ];
    expect(jobChanges(before, after).map((c) => [c.job.id, c.change])).toEqual([
      ["1", "waiting"],
      ["2", "done"],
      ["3", "waiting"],
    ]);
    expect(jobChanges(after, after)).toEqual([]);
  });

  it("words a notification by what happened", () => {
    expect(notice({ job: job({ state: "waiting" }), change: "waiting" }, "draft 12")).toEqual({
      title: "zymase: a question for you",
      body: "draft 12",
    });
    expect(notice({ job: job({ terminal: "PR_READY" }), change: "done" }, "build 12").title).toBe(
      "zymase: PR_READY",
    );
    expect(notice({ job: job({ exitCode: 2 }), change: "done" }, "check x").title).toBe(
      "zymase: failed (exit 2)",
    );
    expect(notice({ job: job({ stopped: true }), change: "done" }, "x").title).toBe(
      "zymase: stopped",
    );
  });
});

describe("withJob", () => {
  it("appends a job that is not in the list", () => {
    const list = withJob([job({ id: "1", state: "done" })], job({ id: "2", state: "running" }));
    expect(list.map((j) => [j.id, j.state])).toEqual([
      ["1", "done"],
      ["2", "running"],
    ]);
  });

  it("replaces the job with the same id, with its newer state, keeping the order", () => {
    expect(
      withJob([job({ id: "2", state: "running" })], job({ id: "2", state: "waiting" })),
    ).toEqual([job({ id: "2", state: "waiting" })]);
    const list = withJob(
      [job({ id: "2", state: "running" }), job({ id: "3", state: "done" })],
      job({ id: "2", state: "waiting" }),
    );
    expect(list.map((j) => [j.id, j.state])).toEqual([
      ["2", "waiting"],
      ["3", "done"],
    ]);
  });

  it("leaves the list it is given unchanged", () => {
    const before = [job({ id: "1", state: "running" })];
    const after = withJob(before, job({ id: "1", state: "done" }));
    expect(after).not.toBe(before);
    expect(before).toEqual([job({ id: "1", state: "running" })]);
  });
});
