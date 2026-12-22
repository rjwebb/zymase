// @ts-check
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { addToBundle, createBundle } from "../lib/bundle.mjs";
import { renderDraft } from "../lib/packet.mjs";
import { commandLine, createJobs, validateJob } from "../lib/ui-jobs.mjs";
import { createApp } from "../lib/ui-server.mjs";
import {
  CODEX_MODELS,
  FIELDS,
  initialValues,
  jobOpts,
  MODELS,
  RUNNERS,
  shownFields,
  withValue,
  workFields,
} from "../ui/src/options.mjs";
import { bundles } from "../ui/src/work.mjs";

const COMMANDS = /** @type {const} */ (["draft", "revise", "build"]);
const port = 4747;
const host = `127.0.0.1:${port}`;

/** validateJob() of `command` on issue 12 with `opts`. */
const validated = (/** @type {string} */ command, /** @type {any} */ opts) =>
  validateJob({ command, target: "12", comment: "x", opts }, "/repo");

/** The spec validateJob() gives, failing the test on an error. */
function specOf(/** @type {string} */ command, /** @type {any} */ opts) {
  const result = validated(command, opts);
  if ("error" in result) throw new Error(result.error);
  return result.spec;
}

/** A field of `fields` by name. */
const field = (/** @type {import("../ui/src/options.mjs").Field[]} */ fields, name) =>
  fields.find((f) => f.name === name);

describe("validateJob's runner", () => {
  it("takes claude and codex for draft, revise and build", () => {
    for (const command of COMMANDS)
      for (const runner of ["claude", "codex"])
        expect(specOf(command, { runner }).opts.runner).toBe(runner);
  });

  it("treats an empty one as not given, and gives none by default", () => {
    for (const command of COMMANDS) {
      expect(specOf(command, { runner: "" }).opts).not.toHaveProperty("runner");
      expect(specOf(command, {}).opts).not.toHaveProperty("runner");
    }
  });

  it("refuses any other", () => {
    for (const command of COMMANDS)
      for (const runner of ["gemini", "Codex", 1, true, ["codex"]])
        expect(validated(command, { runner })).toEqual({
          error: "Not a runner: claude or codex.",
        });
  });

  it("is not an option of check or post", () => {
    for (const command of ["check", "post"])
      expect(validated(command, { runner: "codex" })).toEqual({
        error: `${command} has no option "runner"`,
      });
  });
});

describe("commandLine", () => {
  it("shows --runner codex", () => {
    expect(commandLine(specOf("build", { runner: "codex" }))).toBe(
      "pnpm exec zymase build 12 --runner codex",
    );
    expect(commandLine(specOf("draft", { runner: "codex" }))).toContain(" --runner codex");
    expect(commandLine(specOf("revise", { runner: "codex" }))).toContain(" --runner codex");
  });
});

describe("the runner field", () => {
  it("comes under Options, before the model, starting on Claude Code", () => {
    expect(RUNNERS).toEqual([
      { value: "claude", label: "Claude Code" },
      { value: "codex", label: "Codex" },
    ]);
    for (const command of COMMANDS) {
      const names = FIELDS[command].map((f) => f.name);
      expect(names).toContain("runner");
      expect(names.indexOf("runner")).toBe(names.indexOf("model") - 1);
      expect(field(FIELDS[command], "runner")).toMatchObject({
        kind: "select",
        value: "claude",
        choices: RUNNERS,
        more: true,
      });
    }
  });
});

describe("shownFields", () => {
  it("leaves the fields as they are for claude, or with no runner", () => {
    for (const command of COMMANDS) {
      const fields = workFields(command);
      expect(shownFields(fields, { runner: "claude" })).toEqual(fields);
      expect(shownFields(fields, {})).toEqual(fields);
      expect(field(fields, "model")?.choices).toEqual(MODELS);
    }
  });

  it("offers only the default model, and no budget, for codex", () => {
    expect(CODEX_MODELS).toEqual([{ value: "", label: "default model" }]);
    for (const command of COMMANDS) {
      const fields = workFields(command);
      const shown = shownFields(fields, { runner: "codex" });
      expect(field(shown, "model")?.choices).toEqual(CODEX_MODELS);
      expect(shown.map((f) => f.name)).toEqual(
        fields.map((f) => f.name).filter((n) => n !== "budget"),
      );
      expect(field(shown, "effort")).toEqual(field(fields, "effort"));
      // The command's own fields are not changed.
      expect(field(FIELDS[command], "model")?.choices).toEqual(MODELS);
    }
  });
});

describe("withValue", () => {
  it("sets one value, leaving the others and the values given", () => {
    const values = { runner: "claude", model: "opus", budget: "5" };
    expect(withValue(values, "budget", "7")).toEqual({ ...values, budget: "7" });
    expect(values.budget).toBe("5");
  });

  it("resets the model when the runner changes, and only then", () => {
    const values = { runner: "claude", model: "opus", budget: "5" };
    expect(withValue(values, "runner", "codex")).toEqual({
      runner: "codex",
      model: "",
      budget: "5",
    });
    expect(withValue(values, "runner", "claude")).toEqual(values);
  });
});

describe("jobOpts", () => {
  it("sends codex, with no model or budget, once it is chosen over a Claude model", () => {
    for (const command of COMMANDS) {
      const start = { ...initialValues(workFields(command)), model: "opus" };
      const opts = jobOpts(command, withValue(start, "runner", "codex"));
      expect(opts.runner).toBe("codex");
      expect(opts).not.toHaveProperty("model");
      expect(opts).not.toHaveProperty("budget");
      expect(validated(command, opts)).toHaveProperty("spec");
    }
  });

  it("leaves claude out for draft and build, and sends it for revise", () => {
    for (const command of /** @type {const} */ (["draft", "build"])) {
      const opts = jobOpts(command, initialValues(workFields(command)));
      expect(opts).not.toHaveProperty("runner");
      expect(opts).toHaveProperty("budget");
    }
    const opts = jobOpts("revise", initialValues(workFields("revise")));
    expect(opts).toMatchObject({ runner: "claude", budget: "10" });
  });

  it("leaves the runner out when the values do not hold it", () => {
    for (const command of COMMANDS)
      expect(jobOpts(command, { budget: "2" })).not.toHaveProperty("runner");
  });
});

/** A fresh checkout's root, with an empty .factory/packets/. */
function checkout() {
  const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-runner-"));
  mkdirSync(path.join(root, ".factory", "packets"), { recursive: true });
  return root;
}

describe("a draft's runner", () => {
  it("is its log's last session's on GET /api/packets, null with none, and bundles() carries it", async () => {
    const root = checkout();
    const dir = path.join(root, ".factory", "packets");
    const claude = JSON.stringify({ type: "result", session_id: "a", total_cost_usd: 1 });
    const codex = JSON.stringify({ type: "result", session_id: "b", runner: "codex" });
    /** Each draft's log, or null for none. */
    const logs = {
      "claude-last": `${codex}\n${claude}\n`,
      "codex-last": `${claude}\n${codex}\n`,
      "no-log": null,
      "no-session": '{"type":"system"}\n',
    };
    for (const [key, log] of Object.entries(logs)) {
      writeFileSync(path.join(dir, `${key}.md`), renderDraft({ title: key, sections: {} }));
      if (log !== null) writeFileSync(path.join(dir, `${key}.jsonl`), log);
    }
    const gh = () => {
      throw new Error("no gh in these tests");
    };
    const jobs = createJobs({ runner: async () => 0 });
    const app = createApp({ repoRoot: root, jobs, port, gh });
    const packets = await (await app.request("/api/packets", { headers: { host } })).json();
    const expected = [
      ["claude-last.md", "claude"],
      ["codex-last.md", "codex"],
      ["no-log.md", null],
      ["no-session.md", null],
    ];
    expect(packets.map((/** @type {any} */ p) => [p.file, p.runner])).toEqual(expected);

    const items = bundles({ ideas: { local: [], issues: [] }, packets, runs: [] });
    expect(items.map((b) => [b.parts[0].file, b.parts[0].runner])).toEqual(expected);
  });

  it("is null on a packet with no draft here", () => {
    const run = {
      dir: "12-x",
      finishedAt: 1,
      issue: { number: 12, title: "T", url: "https://github.com/o/r/issues/12" },
      state: "PR_READY",
      reasons: [],
      cost: 0,
      branch: null,
    };
    const [bundle] = bundles({ ideas: { local: [], issues: [] }, packets: [], runs: [run] });
    expect(bundle.parts[0].runner).toBeNull();
  });
});

describe("a queued build", () => {
  it("keeps the runner it was approved with when it starts", async () => {
    const root = checkout();
    const bundle = createBundle(root);
    addToBundle(root, bundle.id, "issues", 12);
    writeFileSync(
      path.join(root, ".factory", "packets", "12.md"),
      renderDraft({ title: "T", sections: { Scope: "`lib/a.mjs`" }, issue: 12 }),
    );
    // An open factory PR with no draft here holds the build back until it is merged.
    let state = "OPEN";
    const gh = (/** @type {string[]} */ ...args) => {
      if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
      if (args[0] === "issue")
        return JSON.stringify([{ number: 12, title: "", url: "", labels: [] }]);
      if (args[0] === "pr")
        return JSON.stringify([
          { number: 30, title: "", url: "", state, headRefName: "factory/7-abc-x" },
        ]);
      throw new Error(`unexpected gh ${args.join(" ")}`);
    };
    /** @type {any[]} */
    const started = [];
    const jobs = createJobs({
      runner: async (job) => {
        started.push(job);
        return 0;
      },
    });
    const app = createApp({ repoRoot: root, jobs, port, gh });
    const send = (/** @type {string} */ url, /** @type {any} */ body = {}) =>
      app.request(url, {
        method: "POST",
        headers: { host, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    await send("/api/github/refresh");
    const res = await send("/api/queue", { issue: 12, opts: { runner: "codex" } });
    expect(res.status).toBe(201);
    const { queue } = await (await app.request("/api/queue", { headers: { host } })).json();
    expect(queue).toMatchObject([{ opts: { runner: "codex" }, waiting: "conflicts with PR #30" }]);
    expect(started).toEqual([]);

    state = "MERGED";
    await send("/api/github/refresh");
    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({ command: "build", target: "12", opts: { runner: "codex" } });
  });
});
