// @ts-check
/**
 * The package managers the factory station (scripts/factory.mjs) and the
 * packet helper (scripts/packet.mjs) can work with, and which one a
 * repository uses. Every command, file and directory the station names for
 * a package manager comes from its entry in `PACKAGE_MANAGERS`. Unit-tested
 * in scripts/package-manager.test.mjs.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * @typedef {{ platform: string, home: string, env: Record<string, string | undefined> }} Where
 * @typedef {(cmd: string, args: string[]) => Promise<string>} Run runs a command and resolves with its stdout
 * @typedef {{
 *   name: string,
 *   bin: string,
 *   install: string[],
 *   lockfile: string,
 *   configFiles: string[],
 *   dependencyField: string,
 *   run: string,
 *   exec: string,
 *   workspaceFlags: string[],
 *   add: string,
 *   addRoot: string,
 *   remove: string,
 *   deniedRunners: string[],
 *   defaultCacheDir: (where: Where) => string,
 *   dirs: (run: Run, where: Where) => Promise<{ storeDir: string, cacheDir: string }>,
 * }} PackageManager
 *   `bin` the binary every command starts with; `install` the words after it
 *   that install from the lockfile alone; `lockfile` and `configFiles` (its
 *   workspace and configuration files) the files whose change escalates a
 *   run; `dependencyField` the package.json field besides the dependency
 *   fields that says how dependencies install; `run` and `exec` the words
 *   that run a package script and a tool; `workspaceFlags` the flags that
 *   select a workspace package, each followed by the package, before the
 *   command (the first is the one the session's tools name); `add` and
 *   `remove` the words that add and remove a dependency, and `addRoot` those
 *   that add one to the workspace root; `deniedRunners` the
 *   one-off package runners the session may never use; `dirs` where it keeps
 *   its package store and its metadata cache, which the session's sandbox
 *   may write to; `defaultCacheDir` its own default cache for the platform.
 */

/**
 * pnpm's metadata cache directory when `pnpm config get cache-dir` names
 * none: pnpm's own default for the platform.
 * @param {Where} where
 */
function pnpmDefaultCacheDir({ platform, home, env }) {
  if (platform === "darwin") return `${home}/Library/Caches/pnpm`;
  if (platform === "win32") return `${env.LOCALAPPDATA ?? `${home}/AppData/Local`}/pnpm-cache`;
  return `${env.XDG_CACHE_HOME ?? `${home}/.cache`}/pnpm`;
}

/**
 * Where pnpm keeps its package store and its metadata cache. The store is
 * the directory above the versioned one `pnpm store path` prints. The two
 * pnpm calls go through `run`, one after the other, and are awaited.
 * @param {Run} run
 * @param {Where} where
 */
async function pnpmDirs(run, where) {
  const storeDir = path.dirname((await run("pnpm", ["store", "path"])).trim());
  const configured = (await run("pnpm", ["config", "get", "cache-dir"])).trim();
  const cacheDir =
    configured && configured !== "undefined" ? configured : pnpmDefaultCacheDir(where);
  return { storeDir, cacheDir };
}

/** @type {Record<string, PackageManager>} */
export const PACKAGE_MANAGERS = {
  pnpm: {
    name: "pnpm",
    bin: "pnpm",
    install: ["install", "--frozen-lockfile", "--prefer-offline"],
    lockfile: "pnpm-lock.yaml",
    configFiles: ["pnpm-workspace.yaml", ".npmrc"],
    dependencyField: "pnpm",
    run: "run",
    exec: "exec",
    workspaceFlags: ["--filter", "-F"],
    add: "add",
    addRoot: "add -w",
    remove: "remove",
    deniedRunners: ["pnpm dlx", "npx"],
    defaultCacheDir: pnpmDefaultCacheDir,
    dirs: pnpmDirs,
  },
};

/** The lockfiles detection looks for, each with the manager that writes it. */
const LOCKFILES = {
  "pnpm-lock.yaml": "pnpm",
  "package-lock.json": "npm",
  "yarn.lock": "yarn",
};

/**
 * The package manager a repository uses, from the text of its root
 * `package.json` (null when there is none) and the lockfiles at its root.
 * The manager is the one the `packageManager` field (its name before `@`)
 * and the lockfile agree on: the field alone, a single lockfile alone, or
 * the field with that manager's lockfile. An error names what was found when
 * they disagree, when there is more than one lockfile, when there is neither,
 * or when the manager has no entry in `PACKAGE_MANAGERS`.
 * @param {string | null} packageJson
 * @param {string[]} lockfiles the files present at the root; others are ignored
 * @returns {{ manager: PackageManager, error?: undefined } | { manager?: undefined, error: string }}
 */
export function detectPackageManagerFrom(packageJson, lockfiles) {
  let field = "";
  if (packageJson !== null) {
    try {
      const value = JSON.parse(packageJson)?.packageManager;
      if (typeof value === "string") field = value.trim();
    } catch {
      return {
        error: "package.json is not valid JSON, so its packageManager field cannot be read",
      };
    }
  }
  const fromField = field ? field.split("@")[0] : "";
  const found = lockfiles.filter((f) => Object.hasOwn(LOCKFILES, f));
  if (found.length > 1) return { error: `more than one lockfile: ${found.join(", ")}` };
  const [lockfile] = found;
  const fromLockfile = lockfile ? LOCKFILES[/** @type {keyof typeof LOCKFILES} */ (lockfile)] : "";
  if (!fromField && !fromLockfile) return { error: "no packageManager field and no lockfile" };
  if (fromField && fromLockfile && fromField !== fromLockfile)
    return {
      error: `packageManager ${field} but ${lockfile}: they name different package managers`,
    };
  const name = fromField || fromLockfile;
  const manager = Object.hasOwn(PACKAGE_MANAGERS, name) ? PACKAGE_MANAGERS[name] : undefined;
  if (!manager) {
    const source = fromField ? `from packageManager ${field}` : lockfile;
    return { error: `the station has no entry for ${name} (${source})` };
  }
  return { manager };
}

/**
 * The package manager of the repository at `root`, from its root
 * `package.json` and lockfiles (`detectPackageManagerFrom`).
 * @param {string} root
 */
export function detectPackageManager(root) {
  const file = path.join(root, "package.json");
  const packageJson = existsSync(file) ? readFileSync(file, "utf8") : null;
  return detectPackageManagerFrom(
    packageJson,
    Object.keys(LOCKFILES).filter((f) => existsSync(path.join(root, f))),
  );
}
