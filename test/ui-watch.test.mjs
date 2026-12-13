// @ts-check
import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { stopChild } from "../lib/ui-watch.mjs";

/**
 * Starts a node child running `script`, and resolves with it once it has
 * written "ready" to stdout.
 * @param {string} script
 * @returns {Promise<import("node:child_process").ChildProcessWithoutNullStreams>}
 */
const startChild = (script) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.on("error", reject);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes("ready")) resolve(child);
    });
  });

/** Whether the process `pid` is still running. */
const running = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("stopChild", () => {
  it("stops a child that exits on SIGTERM, without SIGKILL", async () => {
    const child = await startChild(`
      process.stdout.write("ready\\n");
      setInterval(() => {}, 1000);
    `);
    const kill = vi.spyOn(child, "kill");
    const result = await stopChild(child, { graceMs: 5000 });
    expect(result).toEqual({ code: null, signal: "SIGTERM" });
    expect(kill.mock.calls.map((c) => c[0])).toEqual(["SIGTERM"]);
  }, 30000);

  it("sends SIGKILL to a child that ignores SIGTERM, after graceMs", async () => {
    const child = await startChild(`
      process.on("SIGTERM", () => {});
      process.stdout.write("ready\\n");
      setInterval(() => {}, 1000);
    `);
    const pid = /** @type {number} */ (child.pid);
    const result = await stopChild(child, { graceMs: 200 });
    expect(result).toEqual({ code: null, signal: "SIGKILL" });
    expect(running(pid)).toBe(false);
  }, 30000);

  it("resolves at once for a child that has already exited", async () => {
    const child = await startChild(`process.stdout.write("ready\\n");`);
    await new Promise((resolve) => child.on("exit", resolve));
    const kill = vi.spyOn(child, "kill");
    const result = await stopChild(child);
    expect(result).toEqual({ code: 0, signal: null });
    expect(kill).not.toHaveBeenCalled();
  }, 30000);
});
