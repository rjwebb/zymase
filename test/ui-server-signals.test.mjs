// @ts-check
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { exitOnSignals } from "../lib/ui-server.mjs";

const uiServerUrl = pathToFileURL(
  fileURLToPath(new URL("../lib/ui-server.mjs", import.meta.url)),
).href;

describe("exitOnSignals", () => {
  it("exits with 130 on SIGINT and 143 on SIGTERM", () => {
    const proc = Object.assign(new EventEmitter(), { exit: vi.fn() });
    exitOnSignals(/** @type {any} */ (proc));
    proc.emit("SIGINT");
    expect(proc.exit).toHaveBeenLastCalledWith(130);
    proc.emit("SIGTERM");
    expect(proc.exit).toHaveBeenLastCalledWith(143);
  });

  /**
   * Starts a node process that has srt-style signal listeners (which do not
   * exit), then exitOnSignals; sends it `signal` once ready and resolves with
   * its exit code.
   * @param {NodeJS.Signals} signal
   * @returns {Promise<number | null>}
   */
  const exitCodeAfter = (signal) =>
    new Promise((resolve, reject) => {
      const script = `
        process.once("SIGTERM", () => {});
        process.once("SIGINT", () => {});
        const { exitOnSignals } = await import(${JSON.stringify(uiServerUrl)});
        exitOnSignals();
        process.stdout.write("ready\\n");
        setInterval(() => {}, 1000);
      `;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      /** @type {NodeJS.Timeout | undefined} */
      let timer;
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (timer || !out.includes("ready")) return;
        child.kill(signal);
        timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`the child did not exit within 5s of ${signal}`));
        }, 5000);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

  it("makes a process with non-exiting SIGTERM listeners exit with 143", async () => {
    expect(await exitCodeAfter("SIGTERM")).toBe(143);
  }, 30000);

  it("makes a process with non-exiting SIGINT listeners exit with 130", async () => {
    expect(await exitCodeAfter("SIGINT")).toBe(130);
  }, 30000);
});
