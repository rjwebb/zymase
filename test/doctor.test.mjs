// @ts-check
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { doctorChecks } from "../lib/doctor.mjs";
import { CONFIG_PATH, issueTemplate } from "../lib/factory.mjs";
import { TEMPLATE_PATH } from "../lib/init.mjs";

/** @type {string[]} */
const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Stand-in probes that pass: gh signed in, claude on PATH, a sandbox that starts. */
const passing = {
  gh: async (/** @type {string[]} */ args) =>
    args[0] === "repo" ? JSON.stringify({ nameWithOwner: "owner/repo" }) : "",
  which: (/** @type {string} */ name) => `/usr/local/bin/${name}`,
  sandbox: async (/** @type {string} */ _settings) => {},
};

/**
 * A complete repository in a temporary directory: lint, typecheck and test
 * scripts, pnpm as its packageManager, the issue template and no config.
 * @param {{ scripts?: Record<string, string>, template?: string, config?: string }} [over]
 */
function fixture(over = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "zymase-doctor-"));
  made.push(root);
  mkdirSync(path.join(root, ".git"));
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      packageManager: "pnpm@10.0.0",
      scripts: over.scripts ?? { lint: "biome check", typecheck: "tsc", test: "vitest run" },
    }),
  );
  mkdirSync(path.join(root, path.dirname(TEMPLATE_PATH)), { recursive: true });
  writeFileSync(path.join(root, TEMPLATE_PATH), over.template ?? issueTemplate());
  if (over.config !== undefined) {
    mkdirSync(path.join(root, path.dirname(CONFIG_PATH)), { recursive: true });
    writeFileSync(path.join(root, CONFIG_PATH), over.config);
  }
  return root;
}

/** @param {{ name: string, ok: boolean }[]} checks */
const failed = (checks) => checks.filter((c) => !c.ok);

describe("doctorChecks", () => {
  it("passes every check in a complete repository", async () => {
    const checks = await doctorChecks(fixture(), passing);
    expect(failed(checks)).toEqual([]);
    expect(checks).toHaveLength(7);
    for (const c of checks) expect(c).toMatchObject({ name: expect.any(String), ok: true });
  });

  it("fails only the scripts check, naming typecheck, when it is missing", async () => {
    const checks = await doctorChecks(
      fixture({ scripts: { lint: "biome check", test: "vitest run" } }),
      passing,
    );
    const bad = failed(checks);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toBe(checks[0]);
    expect(bad[0].detail).toContain("typecheck");
    expect(bad[0].detail).not.toContain("lint");
  });

  it("fails only the config check, naming an unknown field", async () => {
    const checks = await doctorChecks(fixture({ config: '{ "nonsense": true }\n' }), passing);
    const bad = failed(checks);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toBe(checks[2]);
    expect(bad[0].detail).toContain("nonsense");
  });

  it("fails only the template check, naming a section that was removed", async () => {
    const template = issueTemplate()
      .split("  - type: textarea")
      .filter((field) => !/label: Validation$/m.test(field))
      .join("  - type: textarea");
    const checks = await doctorChecks(fixture({ template }), passing);
    const bad = failed(checks);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toBe(checks[3]);
    expect(bad[0].detail).toContain("Validation");
    expect(bad[0].fix).toContain("zymase init --force");
  });

  it("fails only the template check, naming a section whose required flag differs", async () => {
    const [head, ...fields] = issueTemplate().split("  - type: textarea");
    const template = [
      head,
      ...fields.map((field) =>
        /label: Found by$/m.test(field)
          ? field.replace("    validations:\n      required: true\n", "")
          : field,
      ),
    ].join("  - type: textarea");
    expect(template).not.toBe(issueTemplate());
    const checks = await doctorChecks(fixture({ template }), passing);
    const bad = failed(checks);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toBe(checks[3]);
    expect(bad[0].detail).toContain("Found by");
  });
});
