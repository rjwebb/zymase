import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../lib/factory.mjs";
import { ExitError, STOPPED_EXIT } from "../lib/io.mjs";
import { PACKAGE_MANAGERS } from "../lib/package-manager.mjs";
import { parseDiagnostics, typeCheckRemovals } from "../lib/type-check.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "type-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const origin = path.join(dir, "origin.git");
const root = path.join(dir, "repo");
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

/** A repository cloned from a bare origin on main, with `lib/b.mjs` reading `lib/a.mjs`'s `part`. */
function setUp(scripts) {
  git(dir, "init", "--bare", "-b", "main", origin);
  git(dir, "clone", origin, root);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  git(root, "checkout", "-B", "main");
  writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify({ packageManager: "pnpm@9.0.0", scripts })}\n`,
  );
  mkdirSync(path.join(root, "lib"));
  writeFileSync(
    path.join(root, "lib", "a.mjs"),
    "export const part = 1;\nexport const whole = 2;\n",
  );
  writeFileSync(
    path.join(root, "lib", "b.mjs"),
    'import { whole } from "./a.mjs";\n\nimport { part } from "./a.mjs";\nexport const sum = part + whole;\n',
  );
  git(root, "add", ".");
  git(root, "commit", "-m", "first");
  git(root, "push", "origin", "main");
}
setUp({ typecheck: "tsc --noEmit" });

/** Stand-ins: a session that removes `part` from lib/a.mjs, an install that passes, and a typecheck that fails when lib/a.mjs lacks `part`. */
function deps(scratches, session) {
  return {
    session:
      session ??
      (async ({ cwd }) => {
        scratches.push(path.dirname(cwd));
        writeFileSync(path.join(cwd, "lib", "a.mjs"), "export const whole = 2;\n");
        return {
          total_cost_usd: 0.12,
          structured_output: { changes: [{ name: "part", kind: "removed", file: "lib/a.mjs" }] },
        };
      }),
    install: async () => ({ ok: true, tail: "" }),
    typecheck: async ({ worktree }) => {
      const a = readFileSync(path.join(worktree, "lib", "a.mjs"), "utf8");
      return a.includes("part")
        ? { ok: true, output: "" }
        : {
            ok: false,
            output:
              "lib/b.mjs(3,10): error TS2305: Module '\"./a.mjs\"' has no exported member 'part'.\n",
          };
    },
  };
}

const run = (scope, d, signal) =>
  typeCheckRemovals(
    {
      repoRoot: root,
      packet: {
        "Suggested fix": "Remove the `part` export from `lib/a.mjs`.",
        Scope: scope.map((s) => `- \`${s}\``).join("\n"),
      },
      config: DEFAULT_CONFIG,
      manager: PACKAGE_MANAGERS.pnpm,
      signal,
    },
    d,
  );

/** The repository is as it was: no worktree but its own, nothing changed, the scratch directories gone. */
function expectClean(scratches) {
  const listed = git(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "));
  expect(listed).toHaveLength(1);
  expect(git(root, "status", "--porcelain")).toBe("");
  expect(git(root, "stash", "list")).toBe("");
  expect(scratches.length).toBeGreaterThan(0);
  for (const s of scratches) expect(existsSync(s)).toBe(false);
}

describe("typeCheckRemovals", () => {
  it("reports a file outside Scope that a removal breaks", async () => {
    const scratches = [];
    const r = await run(["lib/a.mjs"], deps(scratches));
    expect(r.state).toBe("ran");
    expect(r.cost).toBe(0.12);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ file: "lib/b.mjs", line: 3, name: "part" });
    expectClean(scratches);
  });

  it("reports nothing when the broken file is in Scope", async () => {
    const scratches = [];
    const r = await run(["lib/a.mjs", "lib/b.mjs"], deps(scratches));
    expect(r.state).toBe("ran");
    expect(r.problems).toEqual([]);
    expectClean(scratches);
  });

  it("fails without throwing when the session fails, and cleans up", async () => {
    const scratches = [];
    const r = await run(
      ["lib/a.mjs"],
      deps(scratches, async ({ cwd }) => {
        scratches.push(path.dirname(cwd));
        throw new Error("claude exited 1");
      }),
    );
    expect(r.state).toBe("failed");
    expect(r.note).toMatch(/could not type-check the removals and renames: claude exited 1/);
    expectClean(scratches);
  });

  it("throws STOPPED_EXIT when stopped, and cleans up", async () => {
    const scratches = [];
    const stop = new AbortController();
    const stopped = run(
      ["lib/a.mjs"],
      deps(
        scratches,
        ({ cwd, signal }) =>
          new Promise((_, reject) => {
            scratches.push(path.dirname(cwd));
            signal.addEventListener("abort", () => reject(new ExitError(STOPPED_EXIT)));
            stop.abort();
          }),
      ),
      stop.signal,
    );
    await expect(stopped).rejects.toMatchObject({ code: STOPPED_EXIT });
    expectClean(scratches);
  });

  it("skips with no typecheck script, and runs no session", async () => {
    writeFileSync(
      path.join(root, "package.json"),
      `${JSON.stringify({ packageManager: "pnpm@9.0.0", scripts: {} })}\n`,
    );
    git(root, "commit", "-am", "no typecheck");
    git(root, "push", "origin", "main");
    let sessions = 0;
    const r = await run(["lib/a.mjs"], {
      ...deps([]),
      session: async () => {
        sessions++;
        return {};
      },
    });
    expect(r.state).toBe("skipped");
    expect(r.note).toMatch(/no typecheck script/);
    expect(sessions).toBe(0);
  });
});

describe("parseDiagnostics", () => {
  it("reads tsc's plain form and pnpm -r's prefixed form, from the worktree root", () => {
    const out = [
      "lib/b.mjs(3,10): error TS2305: no part.",
      "ui typecheck: src/x.ts(7,1): error TS2339: Property 'part' does not exist.",
      "Found 2 errors.",
    ].join("\n");
    expect(parseDiagnostics(out, "/w")).toEqual([
      { file: "lib/b.mjs", line: 3, message: "TS2305: no part." },
      { file: "ui/src/x.ts", line: 7, message: "TS2339: Property 'part' does not exist." },
    ]);
  });
});
