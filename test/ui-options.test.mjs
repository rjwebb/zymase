// @ts-check
import { describe, expect, it } from "vitest";
import { validateJob } from "../lib/ui-jobs.mjs";
import { FIELDS, initialValues, jobOpts, workFields } from "../ui/src/options.mjs";

/**
 * The options lib/ui-jobs.mjs accepts per command (its OPTIONS is not
 * exported), but for post's `yes`, which the server still takes and the UI no
 * longer offers, as post asks nothing.
 */
const ACCEPTED = {
  draft: ["runner", "model", "effort", "budget", "force", "ask", "post"],
  revise: ["runner", "model", "effort", "budget", "ask", "post"],
  check: [],
  post: [],
  build: ["post", "force", "runner", "model", "effort", "budget", "repairs"],
};

const names = (fields) => fields.map((f) => f.name);

describe("FIELDS", () => {
  it("offers every option lib/ui-jobs.mjs accepts, and no other", () => {
    for (const [command, accepted] of Object.entries(ACCEPTED))
      expect(names(FIELDS[command]).sort()).toEqual([...accepted].sort());
  });

  it("sends opts the server accepts, for every command and context", () => {
    const targets = {
      draft: "12",
      revise: "12",
      check: "12",
      post: ".factory/packets/12.md",
      build: "12",
    };
    for (const command of Object.keys(ACCEPTED))
      for (const context of [{}, { again: true, run: true }]) {
        const opts = jobOpts(command, initialValues(workFields(command, context)), context);
        const result = validateJob(
          { command, target: targets[command], comment: "x", opts },
          "/repo",
        );
        expect(result).toHaveProperty("spec");
      }
  });
});

describe("the model field", () => {
  const modelField = (command) => FIELDS[command].find((f) => f.name === "model");

  it("is a select of the claude CLI's aliases for draft, revise and build", () => {
    for (const command of ["draft", "revise", "build"]) {
      const field = modelField(command);
      expect(field?.kind).toBe("select");
      expect(field?.value).toBe("");
      expect(field?.choices?.map((c) => c.value)).toEqual(["", "fable", "opus", "sonnet", "haiku"]);
    }
  });

  it("sends a model the server accepts for every choice", () => {
    for (const command of ["draft", "revise", "build"])
      for (const choice of modelField(command)?.choices ?? []) {
        const values = { ...initialValues(workFields(command)), model: choice.value };
        const opts = jobOpts(command, values);
        const result = validateJob({ command, target: "12", comment: "x", opts }, "/repo");
        expect(result).toHaveProperty("spec");
      }
  });

  it("sends the picked alias as model", () => {
    const opts = jobOpts("build", { post: true, model: "opus", budget: "5", repairs: "1" });
    expect(opts.model).toBe("opus");
  });
});

describe("the effort field", () => {
  it("is a select of the claude CLI's effort levels for draft, revise and build", () => {
    for (const command of ["draft", "revise", "build"]) {
      const field = FIELDS[command].find((f) => f.name === "effort");
      expect(field?.kind).toBe("select");
      expect(field?.value).toBe("");
      expect(field?.choices?.map((c) => c.value)).toEqual([
        "",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ]);
      for (const choice of field?.choices ?? []) {
        const values = { ...initialValues(workFields(command)), effort: choice.value };
        const result = validateJob(
          { command, target: "12", comment: "x", opts: jobOpts(command, values) },
          "/repo",
        );
        expect(result).toHaveProperty("spec");
      }
    }
  });
});

describe("workFields", () => {
  it("shows build's force only on a part with a run", () => {
    expect(names(workFields("build", {}))).not.toContain("force");
    expect(names(workFields("build", { run: true }))).toContain("force");
    expect(names(workFields("build", {}))).toEqual(
      expect.arrayContaining(["post", "model", "effort", "budget", "repairs"]),
    );
  });

  it("shows no fields for post, which asks nothing", () => {
    expect(workFields("post")).toEqual([]);
  });

  it("never shows draft's force; Draft again sends it", () => {
    expect(names(workFields("draft", {}))).not.toContain("force");
    expect(names(workFields("draft", { again: true }))).not.toContain("force");
    const values = initialValues(workFields("draft"));
    expect(jobOpts("draft", values, { again: true }).force).toBe(true);
    expect(jobOpts("draft", values, {}).force).toBe(false);
  });

  it("starts with the server's defaults", () => {
    expect(initialValues(workFields("draft"))).toEqual({
      ask: true,
      post: true,
      runner: "claude",
      model: "",
      effort: "",
      budget: "10",
    });
    expect(initialValues(workFields("revise"))).toEqual({
      ask: true,
      post: true,
      runner: "claude",
      model: "",
      effort: "",
      budget: "10",
    });
    expect(jobOpts("draft", initialValues(workFields("draft")), {}).post).toBe(true);
    expect(jobOpts("revise", initialValues(workFields("revise")), {}).post).toBe(true);
    expect(initialValues(workFields("build", { run: true }))).toEqual({
      post: true,
      force: false,
      runner: "claude",
      model: "",
      effort: "",
      budget: "5",
      repairs: "1",
    });
  });
});

describe("jobOpts", () => {
  it("drops an empty model and keeps a set one", () => {
    expect(jobOpts("revise", { ask: true, model: "", budget: "2" })).toEqual({
      ask: true,
      budget: "2",
    });
    expect(jobOpts("revise", { ask: true, model: "  ", budget: "2" })).not.toHaveProperty("model");
    expect(jobOpts("revise", { ask: false, model: "opus", budget: "3" })).toEqual({
      ask: false,
      model: "opus",
      budget: "3",
    });
  });

  it("drops an empty effort and keeps a set one", () => {
    expect(
      jobOpts("build", { post: true, effort: "", budget: "5", repairs: "1" }),
    ).not.toHaveProperty("effort");
    expect(jobOpts("draft", { ask: true, effort: "high", budget: "2" }).effort).toBe("high");
  });

  it("leaves budget and repairs as strings, and sends only the fields shown", () => {
    const opts = jobOpts("build", { post: false, budget: "7", repairs: "2", force: true }, {});
    expect(opts.budget).toBe("7");
    expect(opts.repairs).toBe("2");
    expect(opts).not.toHaveProperty("force");
    expect(jobOpts("post", {})).toEqual({});
    expect(jobOpts("post", { yes: true })).toEqual({});
  });
});
