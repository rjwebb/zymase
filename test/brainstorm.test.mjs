// @ts-check
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundleOf } from "../lib/bundle.mjs";
import { BRAINSTORM_SCHEMA, writeIdea } from "../lib/packet.mjs";
import { packetCommand } from "../lib/packet-command.mjs";

/** A session's result event, answering with `idea` and `questions`. */
const result = (/** @type {string} */ idea, /** @type {string[]} */ questions) =>
  `${JSON.stringify({
    type: "result",
    subtype: "success",
    session_id: "s1",
    total_cost_usd: 0.01,
    duration_ms: 1000,
    structured_output: { idea, questions },
  })}\n`;

describe("zymase brainstorm's rounds", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "zymase-brainstorm-"));
  const PATH = process.env.PATH;
  const cwd = process.cwd();
  /** @type {string} */
  let root;
  /** @type {string} */
  let work;

  /**
   * Puts a stand-in claude first on PATH. Its n-th call answers with
   * answer-<n>.jsonl when that file exists, and otherwise with the idea
   * "v<n>" and the one question "q<n>". It records each call's arguments,
   * one call per line, and each prompt (its last argument).
   */
  beforeEach(() => {
    // The real path, as process.cwd() gives it, so paths built from it match the command's.
    work = realpathSync(mkdtempSync(path.join(dir, "case-")));
    root = path.join(work, "repo");
    const bin = path.join(work, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    writeFileSync(
      path.join(bin, "claude"),
      [
        "#!/bin/sh",
        `d="${work}"`,
        'n=$(( $(cat "$d/n" 2>/dev/null || echo 0) + 1 )); echo $n > "$d/n"',
        `printf '%s' "$*" | tr '\\n' ' ' >> "$d/calls"; echo >> "$d/calls"`,
        'for a; do last="$a"; done',
        'printf "%s\\n=====\\n" "$last" >> "$d/prompts"',
        'if [ -f "$d/answer-$n.jsonl" ]; then cat "$d/answer-$n.jsonl"; else',
        `  printf '{"type":"result","subtype":"success","session_id":"s1","total_cost_usd":0.01,"structured_output":{"idea":"v%s","questions":["q%s"]}}\\n' $n $n`,
        "fi",
        "",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    process.chdir(root);
  });
  afterEach(() => {
    process.env.PATH = PATH;
    process.chdir(cwd);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const calls = () => readFileSync(path.join(work, "calls"), "utf8").trim().split("\n");
  const prompts = () =>
    readFileSync(path.join(work, "prompts"), "utf8").split("\n=====\n").slice(0, -1);

  /**
   * An I/O object at a terminal whose ask answers each round with `answer(round, questions)`.
   * @param {(round: number, questions: string[]) => { q: string, a: string }[]} answer
   */
  const terminal = (answer) => {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const err = [];
    /** @type {(string | undefined)[]} */
    const intros = [];
    let round = 0;
    return {
      out,
      err,
      intros,
      rounds: () => round,
      io: {
        out: (/** @type {string} */ t) => void out.push(t),
        err: (/** @type {string} */ t) => void err.push(t),
        ask: async (
          /** @type {string[]} */ questions,
          /** @type {{ intro?: string }} */ options = {},
        ) => {
          round++;
          intros.push(options.intro);
          return answer(round, questions);
        },
        confirm: async () => true,
        interactive: true,
        onEvent: () => {},
      },
    };
  };

  /** @param {string} target @param {any} io @param {{ ask?: boolean }} [opts] */
  const brainstorm = (target, io, opts = {}) =>
    packetCommand(
      { command: "brainstorm", target, comment: "", opts: { budget: "2", ask: true, ...opts } },
      io,
    );

  it("sends a final turn when input ends after an answer, and writes its idea", async () => {
    const { file, bundle } = /** @type {{ file: string, bundle: string }} */ (
      writeIdea(root, "dead links are confusing")
    );
    writeFileSync(path.join(work, "answer-1.jsonl"), result("## Problem\n\nfirst", ["Q1", "Q2"]));
    writeFileSync(path.join(work, "answer-2.jsonl"), result("## Problem\n\nfinal", []));
    const t = terminal((_round, questions) =>
      Object.assign(
        [{ q: questions[0], a: "every day" }, ...questions.slice(1).map((q) => ({ q, a: "" }))],
        {
          ended: true,
        },
      ),
    );
    const code = await brainstorm(file, t.io);
    expect(code, t.err.join("\n")).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(calls()[1]).toContain("--resume s1");
    expect(prompts()[0]).toContain("dead links are confusing");
    expect(prompts()[0]).not.toContain("zymase-bundle");
    expect(prompts()[1]).toContain("Q: Q1\nA: every day");
    expect(prompts()[1]).toMatch(/final/i);
    expect(readFileSync(file, "utf8")).toBe(
      `## Problem\n\nfinal\n\n<!-- zymase-bundle ${bundle} -->\n`,
    );
    expect(t.intros[0]).toBe(
      "questions for you (Enter skips one, Ctrl-D ends and writes the idea):",
    );
    expect(t.out.join("\n")).toContain("zymase draft .factory/ideas/dead-links-are-confusing.md");
  });

  it("counts the resumed session's cost once: its latest total, not the sum of its rounds", async () => {
    const { file } = /** @type {{ file: string }} */ (writeIdea(root, "flaky tests"));
    writeFileSync(path.join(work, "answer-1.jsonl"), result("## Problem\n\nfirst", ["Q1"]));
    writeFileSync(path.join(work, "answer-2.jsonl"), result("## Problem\n\nfinal", []));
    const t = terminal((_round, questions) => questions.map((q) => ({ q, a: "often" })));
    expect(await brainstorm(file, t.io), t.err.join("\n")).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(t.out).toContain("session cost (estimated at API prices): $0.01");
  });

  it("writes the last idea as it stands when input ends before any answer", async () => {
    const { file, bundle } = /** @type {{ file: string, bundle: string }} */ (
      writeIdea(root, "slow builds")
    );
    const t = terminal((_round, questions) =>
      Object.assign(
        questions.map((q) => ({ q, a: "" })),
        { ended: true },
      ),
    );
    expect(await brainstorm(file, t.io)).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe(`v1\n\n<!-- zymase-bundle ${bundle} -->\n`);
  });

  it("goes on past five rounds until the owner leaves every answer empty", async () => {
    const { file, bundle } = /** @type {{ file: string, bundle: string }} */ (
      writeIdea(root, "flaky tests")
    );
    const t = terminal((round, questions) =>
      questions.map((q) => ({ q, a: round < 7 ? `answer ${round}` : "" })),
    );
    expect(await brainstorm(file, t.io)).toBe(0);
    expect(t.rounds()).toBe(7);
    expect(calls()).toHaveLength(7);
    expect(prompts()[6]).toContain("Q: q6\nA: answer 6");
    expect(readFileSync(file, "utf8")).toBe(`v7\n\n<!-- zymase-bundle ${bundle} -->\n`);
  });

  it("stops when the session has no questions left", async () => {
    const { file } = /** @type {{ file: string }} */ (writeIdea(root, "no questions"));
    writeFileSync(path.join(work, "answer-1.jsonl"), result("done", []));
    const t = terminal(() => {
      throw new Error("asked");
    });
    expect(await brainstorm(file, t.io)).toBe(0);
    expect(t.rounds()).toBe(0);
    expect(readFileSync(file, "utf8")).toMatch(/^done\n\n<!-- zymase-bundle /);
  });

  it("runs one round and prints the questions with --no-ask", async () => {
    const { file } = /** @type {{ file: string }} */ (writeIdea(root, "print them"));
    const t = terminal(() => {
      throw new Error("asked");
    });
    expect(await brainstorm(file, t.io, { ask: false })).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(t.out.join("\n")).toContain("q1");
    expect(readFileSync(file, "utf8")).toMatch(/^v1\n/);
  });

  it("runs the session with hooks and project MCP servers turned off", async () => {
    const { file } = /** @type {{ file: string }} */ (writeIdea(root, "no hooks"));
    expect(await brainstorm(file, terminal(() => []).io, { ask: false })).toBe(0);
    expect(calls()[0]).toContain(
      '--settings {"disableAllHooks":true,"enableAllProjectMcpServers":false}',
    );
  });

  it("exits 1 naming the log, and leaves the file as it was, when the session gives no idea", async () => {
    const { file } = /** @type {{ file: string }} */ (writeIdea(root, "broken session"));
    const before = readFileSync(file, "utf8");
    writeFileSync(
      path.join(work, "answer-1.jsonl"),
      `${JSON.stringify({ type: "result", subtype: "error_max_turns", session_id: "s1" })}\n`,
    );
    const t = terminal(() => []);
    expect(await brainstorm(file, t.io)).toBe(1);
    expect(t.err.join("\n")).toContain(path.join(".factory", "ideas", "broken-session.jsonl"));
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("passes the session the idea's images directory when it holds images", async () => {
    const { file } = /** @type {{ file: string }} */ (writeIdea(root, "with a picture"));
    const images = path.join(root, ".factory", "ideas", "with-a-picture.images");
    mkdirSync(images);
    writeFileSync(path.join(images, "shot.png"), "png");
    writeFileSync(path.join(work, "answer-1.jsonl"), result("pictured", []));
    expect(await brainstorm(file, terminal(() => []).io)).toBe(0);
    expect(calls()[0]).toContain(`--add-dir ${images}`);
    expect(prompts()[0]).toContain(path.join(images, "shot.png"));
  });

  it("logs the session to .factory/ideas/<key>.jsonl, stamped with the idea's bundle", async () => {
    const { file, bundle } = /** @type {{ file: string, bundle: string }} */ (
      writeIdea(root, "log it")
    );
    writeFileSync(path.join(work, "answer-1.jsonl"), result("logged", []));
    expect(await brainstorm(file, terminal(() => []).io)).toBe(0);
    const log = path.join(root, ".factory", "ideas", "log-it.jsonl");
    expect(existsSync(log)).toBe(true);
    expect(JSON.parse(readFileSync(log, "utf8").split("\n")[0])).toEqual({
      type: "zymase_bundle",
      bundle,
    });
    expect(bundleOf(readFileSync(file, "utf8"))).toBe(bundle);
  });
});

describe("BRAINSTORM_SCHEMA", () => {
  it("requires the idea and the questions", () => {
    expect(BRAINSTORM_SCHEMA.required).toEqual(["idea", "questions"]);
    expect(BRAINSTORM_SCHEMA.properties.idea.type).toBe("string");
    expect(BRAINSTORM_SCHEMA.properties.questions.items).toEqual({ type: "string" });
  });
});
