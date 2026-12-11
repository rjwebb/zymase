// @ts-check
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../lib/factory.mjs";

/**
 * The tests use this station config fixture, and a copy of the factory issue
 * template (`test/fixtures/factory-issue-template.yml`), not any one
 * repository's.
 *
 * A target repository's `.factory/config.json`: a Workers monorepo whose
 * deploy config, migrations, app registry, station scripts and test harness
 * escalate, with one extra check, two skipped commands and operator steps.
 */
export const STATION_CONFIG = {
  escalate: [
    {
      kind: "deploy config",
      paths: ["**/wrangler.toml", "**/wrangler.json", "**/wrangler.jsonc"],
    },
    { kind: "migration", paths: ["**/migrations/"] },
    { kind: "app registry", paths: ["gateway/apps.json", "apps/*/app.json"] },
    { kind: "station or agent settings", paths: ["scripts/"] },
    { kind: "test harness", paths: ["test-support/", "e2e/setup/"] },
  ],
  denyRead: [".dev.vars", "**/.dev.vars", ".certs/", "e2e/.state/"],
  checks: [
    {
      name: "config",
      args: ["run", "check-config", "--allow-operator-steps"],
      readOnly: true,
    },
  ],
  skipCommands: [
    { command: "e2e", reason: "a browser test: CI's e2e job runs it" },
    { command: "register-client", reason: "an operator step, for after the PR" },
  ],
  operatorSteps: { cmd: "node", args: ["scripts/check-config.mjs", "--json"] },
  rules: ".factory/rules.md",
};

/** The rules file `STATION_CONFIG` names. */
export const STATION_RULES = `- Do not run operator steps such as \`pnpm register-client\`: they need the operator's sign-in and are done after the PR, before the merge.
- Chromium cannot launch here, so \`pnpm e2e\` cannot run; say in "uncertainty" which browser tests the change ought to be checked by.
`;

/**
 * A checkout holding only `STATION_CONFIG` and its rules file, in a new
 * temporary directory.
 * @returns {string} the checkout's root
 */
export function stationCheckout() {
  const root = mkdtempSync(path.join(tmpdir(), "zymase-station-"));
  mkdirSync(path.join(root, ".factory"));
  writeFileSync(path.join(root, ".factory", "config.json"), JSON.stringify(STATION_CONFIG));
  writeFileSync(path.join(root, STATION_CONFIG.rules), STATION_RULES);
  return root;
}

/** `STATION_CONFIG` as `loadConfig` reads it, rules text included. */
export function loadStationConfig() {
  return loadConfig(stationCheckout());
}
