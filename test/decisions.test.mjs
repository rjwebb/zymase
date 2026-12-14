// @ts-check
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Design decisions are one file each under decisions/, named
// YYYY-MM-DD-HHMM-<slug>.md from the UTC date and time they were written, so
// packets that record a decision each name their own file and do not overlap
// in the build queue. These tests keep that convention in place.

const ROOT = path.join(import.meta.dirname, "..");
const DIR = path.join(ROOT, "decisions");
const NAME = /^\d{4}-\d{2}-\d{2}-\d{4}-[a-z0-9]+(-[a-z0-9]+)*\.md$/;

/** @returns {string[]} */
function decisionFiles() {
  return readdirSync(DIR)
    .filter((name) => name !== "README.md")
    .sort();
}

describe("decisions/", () => {
  it("replaces DECISIONS.md", () => {
    expect(existsSync(path.join(ROOT, "DECISIONS.md"))).toBe(false);
    expect(existsSync(DIR)).toBe(true);
  });

  it("holds at least 18 decisions besides README.md", () => {
    expect(decisionFiles().length).toBeGreaterThanOrEqual(18);
  });

  it("names each decision YYYY-MM-DD-HHMM-<slug>.md", () => {
    for (const name of decisionFiles()) {
      expect(name).toMatch(NAME);
    }
  });

  it("names each decision with a real date and time", () => {
    for (const name of decisionFiles()) {
      const [y, m, d, hm] = name.split("-");
      const year = Number(y);
      const month = Number(m);
      const day = Number(d);
      const hour = Number(hm.slice(0, 2));
      const minute = Number(hm.slice(2, 4));
      const date = new Date(Date.UTC(year, month - 1, day));
      expect(
        date.getUTCFullYear() === year &&
          date.getUTCMonth() === month - 1 &&
          date.getUTCDate() === day,
        `${name} has a valid calendar date`,
      ).toBe(true);
      expect(hour, `${name} hour`).toBeLessThanOrEqual(23);
      expect(minute, `${name} minute`).toBeLessThanOrEqual(59);
    }
  });

  it("starts each decision with an H1", () => {
    for (const name of decisionFiles()) {
      const first = readFileSync(path.join(DIR, name), "utf8").split("\n")[0];
      expect(first.startsWith("# "), `${name} starts with "# "`).toBe(true);
    }
  });
});
