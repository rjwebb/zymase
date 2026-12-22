// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  build,
  codexTurn,
  commitSessionWork,
  gitFileKeeper,
  repairPrompt,
  SAFE_GIT,
  stationRules,
} from "../lib/build.mjs";
import { MIN_CODEX_VERSION } from "../lib/codex.mjs";
import { doctorChecks } from "../lib/doctor.mjs";
import {
  CLAIM_SCHEMA,
  CODEX_CLAIM_SCHEMA,
  DEFAULT_CONFIG,
  evidence,
  issueTemplate,
  SECTION_ORDER,
  SESSION_TIMEOUT_MS,
} from "../lib/factory.mjs";
import { TEMPLATE_PATH } from "../lib/init.mjs";
import { PACKAGE_MANAGERS } from "../lib/package-manager.mjs";

// The real codex never runs here, and the station's check sandbox is a
// stand-in: srt cannot start inside the sandbox the station runs this in.
vi.mock("../lib/sandbox.mjs", () => ({
  startSandbox: async () => {},
  /** Fails `test` while the session's file says it is broken. */
  checkCommand: async (/** @type {any} */ { name, cmd, args, cwd }) => ({
    name,
    command: `${cmd} ${args.join(" ")}`,
    ok: name !== "test" || !readFileSync(path.join(cwd, "a.txt"), "utf8").includes("broken"),
    tail: "the output",
    stdout: "",
  }),
}));

/** @type {string[]} */
const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const temporary = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "zymase-codex-build-")));
  made.push(dir);
  return dir;
};

/** Runs git in `cwd` with an identity of its own. @param {string} cwd @param {string[]} args */
const gitIn = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

/** Makes `root` a git repository with one commit of what it holds. @param {string} root */
function repository(root) {
  gitIn(root, "init", "-q", "-b", "main");
  gitIn(root, "config", "user.name", "T");
  gitIn(root, "config", "user.email", "t@example.com");
  gitIn(root, "config", "commit.gpgsign", "false");
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-q", "-m", "first");
}

/** Files a complete checkout has for zymase doctor. @param {string} root */
function stationFiles(root) {
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      packageManager: "pnpm@10.0.0",
      scripts: { lint: "biome check", typecheck: "tsc", test: "vitest run" },
    }),
  );
  mkdirSync(path.join(root, path.dirname(TEMPLATE_PATH)), { recursive: true });
  writeFileSync(path.join(root, TEMPLATE_PATH), issueTemplate());
}

/** Probes that pass, on a machine whose PATH holds only `tool`. @param {string} tool */
const machineWith = (tool) => {
  /** @type {string[]} */
  const looked = [];
  return {
    looked,
    gh: async (/** @type {string[]} */ args) =>
      args[0] === "repo" ? JSON.stringify({ nameWithOwner: "o/r" }) : "",
    which: (/** @type {string} */ name) => {
      looked.push(name);
      return name === tool ? `/bin/${name}` : null;
    },
    sandbox: async () => {},
  };
};

describe("doctorChecks with a runner", () => {
  const root = temporary();
  mkdirSync(path.join(root, ".git"));
  stationFiles(root);

  it("looks for codex in place of claude when the runner is codex", async () => {
    const probes = machineWith("codex");
    const checks = await doctorChecks(root, probes, "codex");
    expect(checks).toHaveLength(7);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks[5].name).toBe("codex");
    expect(probes.looked).toEqual(["codex"]);
  });

  it("says how to install codex and sign in when it is not on PATH", async () => {
    const checks = await doctorChecks(root, machineWith("claude"), "codex");
    const bad = checks.filter((c) => !c.ok);
    expect(bad).toEqual([checks[5]]);
    expect(bad[0].detail).toBe("codex is not on PATH");
    expect(bad[0].fix).toContain(MIN_CODEX_VERSION);
    expect(bad[0].fix).toContain("codex login");
  });

  it("looks for claude alone by default", async () => {
    const probes = machineWith("claude");
    const checks = await doctorChecks(root, probes);
    expect(checks[5]).toMatchObject({ name: "claude", ok: true });
    expect(probes.looked).toEqual(["claude"]);
  });
});

describe("commitSessionWork", () => {
  /** @type {string} */
  let root;
  /** @type {string[]} */
  let errs;
  beforeEach(() => {
    root = temporary();
    errs = [];
    writeFileSync(path.join(root, "changed.txt"), "one\n");
    writeFileSync(path.join(root, "deleted.txt"), "one\n");
    repository(root);
  });

  const work = () => {
    writeFileSync(path.join(root, "changed.txt"), "two\n");
    rmSync(path.join(root, "deleted.txt"));
    writeFileSync(path.join(root, "new.txt"), "new\n");
  };
  /** @param {any} claim */
  const commit = (claim) =>
    commitSessionWork({
      claim,
      number: 12,
      title: "The issue's title",
      git: async (...args) => gitIn(root, ...SAFE_GIT, ...args),
      err: (t) => errs.push(t),
    });
  const message = () => gitIn(root, "log", "-1", "--format=%B").trim();
  const commits = () => gitIn(root, "log", "--format=%h").trim().split("\n").length;
  const status = () => gitIn(root, "status", "--porcelain");

  it.each(["PR_READY", "ESCALATE"])(
    "commits new, changed and deleted files for %s",
    async (state) => {
      work();
      await commit({ state, commitMessage: "Fix it\n\nThe body." });
      expect(status()).toBe("");
      expect(
        gitIn(root, "show", "--name-status", "--format=", "HEAD").trim().split("\n").sort(),
      ).toEqual(["A\tnew.txt", "D\tdeleted.txt", "M\tchanged.txt"]);
      expect(message()).toBe("Fix it\n\nThe body.\n\nCloses #12");
      expect(errs).toEqual([]);
    },
  );

  it.each([{ state: "NO_OP" }, { state: "RETRYABLE_FAILURE" }, null])(
    "leaves the changes uncommitted for %j",
    async (claim) => {
      work();
      const before = status();
      await commit(claim);
      expect(commits()).toBe(1);
      expect(status()).toBe(before);
    },
  );

  it("commits nothing in a clean tree", async () => {
    await commit({ state: "PR_READY", commitMessage: "Fix it" });
    expect(commits()).toBe(1);
    expect(errs).toEqual([]);
  });

  it.each([undefined, "  \n"])(
    "uses the issue's title for the message %j",
    async (commitMessage) => {
      work();
      await commit({ state: "PR_READY", commitMessage });
      expect(message()).toBe("The issue's title\n\nCloses #12");
    },
  );

  it("adds no second Closes line, and does not take another issue's for it", async () => {
    work();
    await commit({ state: "PR_READY", commitMessage: "Fix it\n\nCloses #12\n" });
    expect(message()).toBe("Fix it\n\nCloses #12");
    writeFileSync(path.join(root, "new.txt"), "newer\n");
    await commit({ state: "PR_READY", commitMessage: "Fix it\n\nCloses #123" });
    expect(message()).toBe("Fix it\n\nCloses #123\n\nCloses #12");
  });

  it("runs no hook, and prints a commit that fails, leaving the tree dirty", async () => {
    const hook = path.join(root, ".git", "hooks", "pre-commit");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    work();
    await commit({ state: "PR_READY", commitMessage: "Fix it" });
    expect(commits()).toBe(2);

    writeFileSync(path.join(root, "new.txt"), "newer\n");
    writeFileSync(path.join(root, ".git", "index.lock"), "");
    await commit({ state: "PR_READY", commitMessage: "Again" });
    expect(errs.join("\n")).toMatch(/could not commit.*index\.lock/s);
    expect(commits()).toBe(2);
    expect(status()).not.toBe("");
  });

  it("does not commit a git repository the session made, which would lose its files", async () => {
    const nested = path.join(root, "nested");
    mkdirSync(nested);
    writeFileSync(path.join(nested, "a.txt"), "a\n");
    repository(nested);
    await commit({ state: "PR_READY", commitMessage: "Fix it" });
    expect(errs.join("\n")).toContain("nested/");
    expect(commits()).toBe(1);
    expect(status()).toContain("nested/");
  });
});

describe("gitFileKeeper", () => {
  it("puts a worktree's .git file back when a session changed or replaced it", () => {
    const root = temporary();
    const file = path.join(root, ".git");
    writeFileSync(file, "gitdir: /main/.git/worktrees/x\n");
    /** @type {string[]} */
    const errs = [];
    const keep = gitFileKeeper(root, (t) => errs.push(t));
    keep();
    expect(errs).toEqual([]);
    writeFileSync(file, "gitdir: ./evil\n");
    keep();
    expect(readFileSync(file, "utf8")).toBe("gitdir: /main/.git/worktrees/x\n");
    rmSync(file);
    mkdirSync(file);
    keep();
    expect(readFileSync(file, "utf8")).toBe("gitdir: /main/.git/worktrees/x\n");
    expect(errs).toHaveLength(2);
  });
});

describe("codexTurn", () => {
  const where = {
    rules: "The rules.",
    config: { ...DEFAULT_CONFIG, denyRead: [".dev.vars"] },
    home: "/h",
    repoRoot: "/r",
    worktree: "/r/.claude/worktrees/factory-1",
    model: "gpt-x",
    effort: "high",
    images: ["/i/1.png"],
  };

  it("writes only in the workspace, and denies the credentials and both checkouts' secrets", () => {
    const turn = codexTurn(where);
    expect(Object.keys(turn).sort()).toEqual(
      [
        "cwd",
        "denyRead",
        "effort",
        "images",
        "model",
        "resumeId",
        "rules",
        "sandbox",
        "schema",
        "timeoutMs",
      ].sort(),
    );
    expect(turn).toMatchObject({
      rules: "The rules.",
      schema: CODEX_CLAIM_SCHEMA,
      sandbox: "workspace-write",
      cwd: where.worktree,
      model: "gpt-x",
      effort: "high",
      images: ["/i/1.png"],
      timeoutMs: SESSION_TIMEOUT_MS,
    });
    expect(turn.denyRead).toEqual(
      expect.arrayContaining([
        "/h/.ssh",
        "/h/.config/gh",
        "/h/.codex",
        "/r/**/.env",
        "/r/.dev.vars",
        "/r/.factory/log",
        `${where.worktree}/**/.env`,
        `${where.worktree}/.dev.vars`,
      ]),
    );
  });

  it("denies the same reads on a resumed turn, which gets no images", () => {
    const turn = codexTurn({ ...where, resumeId: "t1" });
    expect(turn).toMatchObject({ resumeId: "t1", images: [], sandbox: "workspace-write" });
    expect(turn.denyRead).toEqual(codexTurn(where).denyRead);
  });
});

describe("the station's rules for each runner", () => {
  const given = {
    number: 12,
    branch: "factory/12-x",
    base: "origin/main",
    pm: PACKAGE_MANAGERS.pnpm,
    config: { ...DEFAULT_CONFIG, denyRead: [".dev.vars"], rulesText: "- A rule of the config's." },
  };
  const bullets = (/** @type {"claude" | "codex"} */ runner) =>
    stationRules({ ...given, runner }).split("\n- ");

  it("tells a Claude session to commit, open images with Read and use the npm registry", () => {
    const rules = stationRules({ ...given, runner: "claude" });
    expect(rules).toContain("no network except the npm registry.");
    expect(rules).toContain("Open each with the Read tool before you start work.");
    expect(rules).toContain("`pnpm --filter <workspace package> add <dep>`");
    expect(rules).toContain("Do not use `npx` or `pnpm dlx`.");
    expect(rules).toContain("- For PR_READY: commit your work on this branch");
    expect(rules).toContain("with one `git commit -m` per paragraph");
    expect(rules).toContain("- Delete or rename a tracked file with `git rm` or `git mv`.");
    expect(rules).not.toContain("commitMessage");
    expect(rules.endsWith("not impressions.\n- A rule of the config's.")).toBe(true);
  });

  it("changes only the bullets on the sandbox, images, dependencies and commits for Codex", () => {
    const claude = bullets("claude");
    const codex = bullets("codex");
    expect(claude.filter((b) => !codex.includes(b)).map((b) => b.slice(0, 24))).toEqual([
      "Every Bash command runs ",
      "The issue's images, from",
      "Add a dependency only wh",
      "For PR_READY: commit you",
      "Write the commit message",
      "Delete or rename a track",
    ]);
    expect(codex.filter((b) => claude.includes(b))).toEqual(
      claude.filter((b) => codex.includes(b)),
    );
  });

  it("never tells a Codex session to commit, install or use the Read tool", () => {
    const rules = stationRules({ ...given, runner: "codex" });
    expect(rules).toContain("Do not run `git add`, `git commit`, `git rm` or `git mv`");
    expect(rules.match(/git commit/g)).toHaveLength(1);
    expect(rules).not.toMatch(/commit your work|commit `pnpm-lock/);
    expect(rules).toContain('"commitMessage"');
    expect(rules).toContain("Closes #12");
    expect(rules).toContain("no network at all");
    expect(rules).toContain("cannot add a dependency");
    expect(rules).not.toContain("Read tool");
    for (const blocked of ["`.env`", "`.dev.vars`", "`.factory/log/`", "home directory"])
      expect(rules).toContain(blocked);
  });

  it("asks only a Claude session to commit its repair", () => {
    const failed = [{ name: "test", command: "pnpm run test", ok: false, tail: "boom" }];
    expect(repairPrompt("claude", failed)).toBe(
      "The station ran its checks on your branch and these failed. Fix the cause (never by loosening a test), commit, and give your final answer again.\n\n## pnpm run test\n\nboom",
    );
    const codex = repairPrompt("codex", failed);
    expect(codex).toContain("leave the fix uncommitted");
    expect(codex).toContain("## pnpm run test\n\nboom");
  });
});

describe("CODEX_CLAIM_SCHEMA", () => {
  it("is CLAIM_SCHEMA with a commitMessage, which CLAIM_SCHEMA does not have", () => {
    const { commitMessage, ...rest } = CODEX_CLAIM_SCHEMA.properties;
    expect(commitMessage.type).toBe("string");
    expect({ ...CODEX_CLAIM_SCHEMA, properties: rest }).toEqual(CLAIM_SCHEMA);
    expect(CLAIM_SCHEMA.properties).not.toHaveProperty("commitMessage");
  });
});

describe("evidence's last line", () => {
  const run = {
    issue: { number: 12, title: "T" },
    state: "NO_OP",
    reasons: ["none"],
    claim: null,
    checks: [],
    escalating: [],
    files: [],
    commits: [],
    base: "origin/main",
    cost: 0,
    forPr: false,
  };

  it("says a Codex session's cost is not reported, and gives a Claude session's", () => {
    const codex = evidence({ ...run, runner: "codex" });
    expect(codex).toContain("<sub>`zymase build 12`, codex session, cost not reported</sub>");
    expect(codex).not.toContain("$");
    for (const claude of [evidence(run), evidence({ ...run, runner: "claude" })])
      expect(claude).toContain("<sub>`zymase build 12`, session cost $0.00</sub>");
  });
});

describe("the --runner option", () => {
  const script = path.resolve(import.meta.dirname, "..", "bin", "zymase.mjs");
  const cli = (/** @type {string[]} */ ...args) =>
    spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: "" } });

  it.each([[["build", "1"]], [["doctor"]]])("refuses an unknown runner for %j", (args) => {
    const r = cli(...args, "--runner", "other");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("claude, codex");
  });

  it.each(["build", "doctor"])("is in %s's help", (sub) => {
    const r = cli(sub, "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--runner");
    expect(r.stdout).toContain("codex");
  });
});

describe("a build with --runner codex", () => {
  const cwd = process.cwd();
  const PATH = process.env.PATH;
  afterEach(() => {
    process.env.PATH = PATH;
    process.chdir(cwd);
  });

  it("commits the session's work, repairs it in the same session, and records the runner", async () => {
    const dir = temporary();
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.jsonl");
    mkdirSync(root);
    mkdirSync(bin);
    stationFiles(root);
    writeFileSync(path.join(root, ".gitignore"), ".factory/\n.claude/\n");
    repository(root);
    gitIn(dir, "clone", "-q", "--bare", root, "origin.git");
    gitIn(root, "remote", "add", "origin", path.join(dir, "origin.git"));

    const body = SECTION_ORDER.filter((s) => s !== "Blocked by")
      .map((s) => `## ${s}\n\n${s === "Scope" ? "- `a.txt`" : "Some text."}\n`)
      .join("\n");
    const issue = { number: 12, title: "Add a", body, state: "OPEN", labels: [], url: "u" };
    writeFileSync(path.join(dir, "issue.json"), JSON.stringify(issue));
    /** @param {string} name @param {string} text */
    const program = (name, text) => writeFileSync(path.join(bin, name), text, { mode: 0o755 });
    program(
      "gh",
      `#!/bin/sh\ncase "$1 $2" in\n"repo view") echo '{"nameWithOwner":"o/r"}' ;;\n"issue view") cat '${dir}/issue.json' ;;\n*) exit 1 ;;\nesac\n`,
    );
    program("pnpm", "#!/bin/sh\nexit 0\n");
    program("claude", `#!/bin/sh\ntouch '${dir}/claude-ran'\n`);
    // A first turn that leaves a.txt broken, and a repair that fixes it.
    program(
      "codex",
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") console.log("codex-cli ${MIN_CODEX_VERSION}");
else {
  const stdin = fs.readFileSync(0, "utf8");
  const repair = args.includes("resume");
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, stdin, cwd: process.cwd() }) + "\\n");
  fs.writeFileSync("a.txt", repair ? "fixed\\n" : "broken\\n");
  const claim = { state: "PR_READY", summary: "Done.", uncertainty: "None.", reason: null,
    commitMessage: repair ? "Repair a" : "Add a\\n\\nThe body." };
  for (const e of [
    { type: "thread.started", thread_id: "t1" },
    { type: "item.completed", item: { id: "m", type: "agent_message", text: JSON.stringify(claim) } },
    { type: "turn.completed", usage: {} },
  ]) console.log(JSON.stringify(e));
}
`,
    );
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    process.chdir(root);

    /** @type {string[]} */
    const errs = [];
    const io = {
      out: () => {},
      err: (/** @type {string} */ t) => errs.push(t),
      ask: async () => [],
      confirm: async () => false,
      interactive: false,
      onEvent: () => {},
    };
    // A budget a Claude build could not start a repair round with: Codex has none.
    const opts = { runner: "codex", model: "gpt-x", budget: "0.01", repairs: 1 };
    expect(await build(12, opts, io, machineWith("codex")), errs.join("\n")).toBe(0);

    const runs = path.join(root, ".factory", "runs");
    const runDir = path.join(runs, readdirSync(runs)[0]);
    const result = JSON.parse(readFileSync(path.join(runDir, "result.json"), "utf8"));
    expect(result).toMatchObject({
      state: "PR_READY",
      runner: "codex",
      cost: 0,
      files: ["a.txt"],
    });
    expect(gitIn(result.worktree, "log", "--format=%B", "origin/main..HEAD").trim()).toBe(
      "Repair a\n\nCloses #12\n\nAdd a\n\nThe body.\n\nCloses #12",
    );
    expect(readFileSync(path.join(runDir, "evidence.md"), "utf8")).toContain(
      "codex session, cost not reported",
    );
    expect(existsSync(path.join(runDir, "session.jsonl"))).toBe(true);
    expect(errs.filter((e) => e.includes("--budget is not applied"))).toHaveLength(1);
    expect(existsSync(path.join(dir, "claude-ran"))).toBe(false);

    const [first, second, ...more] = readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(more).toEqual([]);
    expect(first.cwd).toBe(result.worktree);
    expect(first.stdin).toContain("Do not run `git add`");
    expect(first.stdin).toContain("Work on GitHub issue #12: Add a");
    expect(second.args.slice(-3)).toEqual(["resume", "t1", "-"]);
    expect(second.stdin).toContain("leave the fix uncommitted");
    for (const { args } of [first, second]) {
      const profile = args.find((/** @type {string} */ a) => a.startsWith("permissions."));
      expect(profile).toContain('":workspace_roots"="write"');
      for (const p of [`${homedir()}/.ssh`, `${root}/.env`, `${result.worktree}/.env`])
        expect(profile).toContain(`${JSON.stringify(p)}="deny"`);
      expect(args.join(" ")).not.toMatch(/bypass|--add-dir|--sandbox|network/);
    }
  });
});
