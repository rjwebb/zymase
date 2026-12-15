// @ts-check
/**
 * The parts of `zymase idea`, `draft`, `revise`, `check` and `post`
 * (lib/packet-command.mjs) that decide things: the draft file's format, the
 * lint that runs on a packet before it is posted, the shape of the drafting
 * session's answer, which bundle a draft belongs to, and which session a
 * draft's log resumes. Unit-tested in test/packet.test.mjs.
 *
 * A draft file is Markdown: a marker comment naming its bundle's ID (local
 * only, never posted), the issue it belongs to
 * (absent for a new issue) and, for an issue split into several packets,
 * which part of how many it is; the title as a `#` heading; then one `##`
 * section per packet field in the template's order. Everything after the
 * title is the issue body as posted.
 *
 * The parts of a split share a key: part 1 is `<key>.md` and part n is
 * `<key>-<n>.md`. A part names another part as `#part-<n>`, which `post`
 * replaces with that part's issue number; under Blocked by it names only
 * earlier parts.
 *
 * An idea is work not yet drafted: a GitHub issue, or a local idea file
 * `.factory/ideas/<key>.md` whose draft is `.factory/packets/<key>.md`
 * (`draftKey`, `writeIdea`, `ideaStage`, `listIdeas`), which both `zymase idea`
 * and `zymase ui` use.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  bundleForIssue,
  bundleLine,
  bundleOf,
  createBundle,
  isBundleId,
  newBundleId,
  readBundle,
  withoutBundleLine,
} from "./bundle.mjs";
import {
  broadScopePaths,
  DEFAULT_CONFIG,
  escalatingScopePaths,
  IMAGE_EXTENSIONS,
  imageFileName,
  MAX_ISSUE_IMAGES,
  machineryScopePaths,
  QUIET_SESSION_SETTINGS,
  readDenials,
  readPacket,
  readRules,
  SECTION_ORDER,
  scopePaths,
} from "./factory.mjs";
import { MAX_IMAGE_BYTES } from "./issue-images.mjs";
import { PACKAGE_MANAGERS } from "./package-manager.mjs";

/*
 * Local images: a local idea's images live in `.factory/ideas/<key>.images/`,
 * beside `<key>.md`, and a draft's in `.factory/packets/<key>.images/`. They
 * are references for the draft and revise sessions only: `post` never uploads
 * them to GitHub, so the build session does not see them. Only PNG, JPEG, GIF
 * and WebP files, at most MAX_IMAGE_BYTES each and MAX_ISSUE_IMAGES per idea
 * or draft, each named `image-<n>.<ext>` when added here.
 */

/** The file extensions a local image may have: those of IMAGE_EXTENSIONS, and `jpeg`. */
const LOCAL_IMAGE_EXTENSIONS = new Set([...IMAGE_EXTENSIONS.values(), "jpeg"]);
/** A local image's name as `addLocalImage` writes it. */
const LOCAL_IMAGE_NAME = new RegExp(
  `^image-(\\d+)\\.(${[...IMAGE_EXTENSIONS.values()].join("|")})$`,
);

/**
 * The images directory of an idea or draft file: `<file without .md>.images`.
 * @param {string} mdFile
 */
export function imagesDirFor(mdFile) {
  return `${mdFile.replace(/\.md$/, "")}.images`;
}

/**
 * The image files in `dir` (full paths), sorted by name with numbers in
 * order, those with a PNG, JPEG, GIF or WebP extension only; [] when `dir`
 * is missing.
 * @param {string} dir
 * @returns {string[]}
 */
export function listLocalImages(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (e) => e.isFile() && LOCAL_IMAGE_EXTENSIONS.has(path.extname(e.name).slice(1).toLowerCase()),
    )
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => path.join(dir, name));
}

/**
 * The content type of an image from its first bytes (magic numbers), or
 * null when it is not a PNG, JPEG, GIF or WebP image.
 * @param {Uint8Array} bytes
 * @returns {string | null}
 */
function imageType(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = (offset, text) => b.subarray(offset, offset + text.length).toString("latin1") === text;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  return null;
}

/**
 * Adds an image to `dir` (made when missing) as `image-<n>.<ext>`, n one past
 * the highest number there, the type read from its bytes. Returns the file.
 * Throws an Error saying why when the bytes are not a PNG, JPEG, GIF or WebP
 * image, are larger than 10 MB, or `dir` already holds 10 images.
 * @param {string} dir
 * @param {string} name the file's name as given, for the error messages
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function addLocalImage(dir, name, bytes) {
  const type = imageType(bytes);
  if (!type) throw new Error(`${name} is not a PNG, JPEG, GIF or WebP image`);
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`${name} is larger than 10 MB`);
  const present = listLocalImages(dir);
  if (present.length >= MAX_ISSUE_IMAGES)
    throw new Error(`${name} is not added: there are already ${MAX_ISSUE_IMAGES} images`);
  const highest = Math.max(
    0,
    ...present.map((file) => Number(LOCAL_IMAGE_NAME.exec(path.basename(file))?.[1] ?? 0)),
  );
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, /** @type {string} */ (imageFileName(highest + 1, type)));
  writeFileSync(file, bytes);
  return file;
}

/**
 * Deletes the image `name` from `dir`. Throws when `name` is not a plain
 * `image-<n>.<ext>` file name (so no path can leave `dir`), or no such image
 * is there.
 * @param {string} dir
 * @param {string} name
 */
export function removeLocalImage(dir, name) {
  if (!LOCAL_IMAGE_NAME.test(name)) throw new Error(`${name} is not an image file name`);
  const file = path.join(dir, name);
  if (!existsSync(file)) throw new Error(`no image ${name} in ${dir}`);
  unlinkSync(file);
}

/**
 * Whether local images may be added to a draft: not for a draft of a GitHub
 * issue (`<n>.md` or `<n>-<m>.md`), whose images directory `zymase draft
 * <issue> --force` empties and downloads again from the issue.
 * @param {string} draftFile
 */
export function localImagesAllowed(draftFile) {
  return !/^\d+(-\d+)?\.md$/.test(path.basename(draftFile));
}

/**
 * Empties `to` and copies the images in `from` into it under the same names:
 * at most MAX_ISSUE_IMAGES, the first ones, each at most MAX_IMAGE_BYTES (a
 * larger one is skipped). Removes `to` when there are none. Returns the
 * copied files and the names skipped.
 * @param {string} from
 * @param {string} to
 * @returns {{ files: string[], skipped: string[] }}
 */
export function copyLocalImages(from, to) {
  rmSync(to, { recursive: true, force: true });
  const files = [];
  const skipped = [];
  for (const source of listLocalImages(from).slice(0, MAX_ISSUE_IMAGES)) {
    if (statSync(source).size > MAX_IMAGE_BYTES) {
      skipped.push(path.basename(source));
      continue;
    }
    mkdirSync(to, { recursive: true });
    const file = path.join(to, path.basename(source));
    copyFileSync(source, file);
    files.push(file);
  }
  return { files, skipped };
}

/**
 * The drafting session's tool lists (claude --allowedTools and
 * --disallowedTools): its Read, Glob and Grep rules reach the checkout and,
 * when given, the draft's images directory (an absolute path), never the local
 * secrets (`readDenials`: any .env, .env.local or .env.production file, the
 * operator's credentials, and the station config's `denyRead`; the `*.example`
 * files stay readable); it may read history with git log, show and grep and
 * run tests with `pnpm --filter <package> test`, `pnpm --filter <package> exec
 * vitest`, `pnpm exec vitest` and `pnpm run test`; and it changes nothing: no
 * edit, commit, push, gh or web.
 * @param {string} [imagesDir]
 * @param {import("./factory.mjs").StationConfig} [config]
 */
export function packetSessionTools(imagesDir, config = DEFAULT_CONFIG) {
  return {
    allowed: [
      ...readRules(imagesDir ? [imagesDir] : []),
      "Bash(git log:*)",
      "Bash(git show:*)",
      "Bash(git grep:*)",
      "Bash(pnpm --filter * test:*)",
      "Bash(pnpm --filter * exec vitest:*)",
      "Bash(pnpm exec vitest:*)",
      "Bash(pnpm run test:*)",
    ],
    denied: [
      ...readDenials(config),
      "Edit",
      "Write",
      "NotebookEdit",
      "Bash(git commit:*)",
      "Bash(git push:*)",
      "Bash(gh:*)",
      "WebFetch",
      "WebSearch",
    ],
  };
}

/**
 * The drafting session's settings (claude --settings), as JSON, for draft,
 * brainstorm and revise: hooks and project MCP servers turned off, as in
 * builds (`QUIET_SESSION_SETTINGS`), with no sandbox settings.
 */
export function packetSessionSettings() {
  return JSON.stringify(QUIET_SESSION_SETTINGS);
}

const MARKER = /^<!--\s*factory-packet((?:\s+[a-z]+=[0-9a-zA-Z-]+)*)\s*-->\s*$/;

/**
 * The marker line for a draft,
 * `<!-- factory-packet bundle=<uuid> issue=<n> part=<n> of=<total> -->`:
 * `bundle=` first when it has a bundle ID (in lowercase hex, 8-4-4-4-12),
 * `issue=` when it belongs to an issue, and `part=`/`of=` when it is one part
 * of a split. A marker without `bundle=`, from a draft made before drafts
 * carried one, reads as having no ID (`readDraft`).
 * @param {{ bundle?: string | null, issue?: number | null, part?: number, of?: number }} where
 */
function marker({ bundle, issue, part = 1, of = 1 }) {
  const attrs = [
    bundle && isBundleId(bundle) ? `bundle=${bundle.toLowerCase()}` : "",
    issue ? `issue=${issue}` : "",
    of > 1 ? `part=${part} of=${of}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return `<!-- factory-packet${attrs ? ` ${attrs}` : ""} -->`;
}

/**
 * The draft file for a packet, or for part `part` of `of` of a split, stamped
 * with its bundle ID when given. The marker is not part of the posted body.
 * @param {{ title: string, sections: Record<string, string>, bundle?: string | null, issue?: number | null, part?: number, of?: number }} draft
 */
export function renderDraft({ title, sections, bundle, issue, part, of }) {
  const lines = [marker({ bundle, issue, part, of }), `# ${title.trim()}`, ""];
  for (const name of SECTION_ORDER) {
    const text = (sections[name] ?? "").trim();
    if (!text && name === "Blocked by") continue;
    lines.push(`## ${name}`, "", text, "");
  }
  return `${lines.join("\n").trim()}\n`;
}

/**
 * A draft file read back: its bundle ID (null when its marker has none), the
 * issue it belongs to (if any), which part of a split it is (1 of 1 when it
 * is not split), its title, the body to post, and the packet in that body.
 * @param {string} text
 */
export function readDraft(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  /** @type {string | null} */
  let bundle = null;
  /** @type {number | null} */
  let issue = null;
  let part = 1;
  let of = 1;
  let title = "";
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const found = MARKER.exec(line);
    if (found) {
      /** @type {Record<string, number>} */
      const attrs = Object.fromEntries(
        [...found[1].matchAll(/\s([a-z]+)=(\d+)(?=\s|$)/g)].map((m) => [m[1], Number(m[2])]),
      );
      const id = /\sbundle=([0-9a-zA-Z-]+)/.exec(found[1])?.[1];
      bundle = isBundleId(id) ? id.toLowerCase() : null;
      issue = attrs.issue || null;
      of = attrs.of > 1 ? attrs.of : 1;
      part = of > 1 && attrs.part >= 1 && attrs.part <= of ? attrs.part : 1;
    } else if (/^#\s+/.test(line) && !title) {
      title = line.replace(/^#\s+/, "").trim();
    } else if (line.trim()) {
      break;
    }
  }
  const body = `${lines.slice(i).join("\n").trim()}\n`;
  return { bundle, issue, part, of, title, body, ...readPacket(body) };
}

/**
 * The draft file with its marker naming `issue`, keeping its bundle ID, its
 * part and the rest of its text. A file without a marker gets one. `bundle`
 * is the ID to stamp a draft that has none with.
 * @param {string} text
 * @param {number | null} issue
 * @param {string | null} [bundle]
 */
export function withIssue(text, issue, bundle = null) {
  const read = readDraft(text);
  const { part, of } = read;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((line) => MARKER.test(line));
  const line = marker({ bundle: read.bundle ?? bundle, issue, part, of });
  if (at >= 0) lines[at] = line;
  else lines.unshift(line);
  return lines.join("\n");
}

/**
 * The draft file stamped with bundle `bundle`, unless its marker names one
 * already, keeping its issue, its part and the rest of its text.
 * @param {string} text
 * @param {string} bundle
 */
export function withBundle(text, bundle) {
  return withIssue(text, readDraft(text).issue, bundle);
}

/**
 * The bundle ID a draft is stamped with, from the first source that has one:
 * the draft's first part as it is on disk (`revise` and `draft --force` keep
 * its ID), the idea file it is drafted from (its bundle line), the bundle that
 * grew from or holds its issue (so an issue posted as a part of another
 * bundle stays in it), and otherwise a new bundle, whose record's idea is
 * `{ issue }`, `{ description }` for a `draft` from a description, or null
 * (an idea file with no bundle line, or a revise or post of a draft with no
 * issue). `draft`, `revise` and `post` all call it, so a draft made before
 * bundle IDs gets one the next time it is written.
 * @param {string} repoRoot
 * @param {{ first: string, ideaFile?: string | null, issue?: number | null, description?: string | null }} from
 * @returns {string}
 */
export function draftBundle(repoRoot, { first, ideaFile, issue, description }) {
  const id =
    (existsSync(first) ? readDraft(readFileSync(first, "utf8")).bundle : null) ??
    (ideaFile && existsSync(ideaFile) ? bundleOf(readFileSync(ideaFile, "utf8")) : null) ??
    (issue ? bundleForIssue(repoRoot, issue) : null);
  if (id) return id;
  const idea = issue ? { issue } : description ? { description } : null;
  return createBundle(repoRoot, { idea }).id;
}

/**
 * The file of part `part` of the split whose part 1 is `first`.
 * @param {string} first
 * @param {number} part
 */
export function partPath(first, part) {
  return part === 1 ? first : first.replace(/\.md$/, `-${part}.md`);
}

/**
 * Part 1's file, from the file of part `part`.
 * @param {string} file
 * @param {number} part
 */
export function firstPartPath(file, part) {
  return part === 1 ? file : file.replace(new RegExp(`-${part}\\.md$`), ".md");
}

/**
 * The parts of the split a text names as `#part-<n>`, in order.
 * @param {string} text
 * @returns {number[]}
 */
export function partRefs(text) {
  return [...new Set([...text.matchAll(/#part-(\d+)\b/g)].map((m) => Number(m[1])))].sort(
    (a, b) => a - b,
  );
}

/**
 * The part numbers a `post --parts` list names, such as "1,3", in order and
 * each once, or null when the text is not a comma-separated list of whole
 * numbers. Whether each is a part of the split is for the caller to check.
 * @param {string} text
 * @returns {number[] | null}
 */
export function partList(text) {
  const words = text.split(",").map((w) => w.trim());
  if (!words.every((w) => /^\d+$/.test(w))) return null;
  return [...new Set(words.map(Number))].sort((a, b) => a - b);
}

/**
 * What is wrong with the `#part-<n>` references in one part of a split: any
 * part outside the split, anywhere in the body, and under Blocked by any part
 * that is not an earlier one, since blockers come first. A later part named
 * elsewhere in the body is fine: `post` fills it in once every part is posted.
 * @param {{ file: string, part: number, of: number, body: string, packet: Record<string, string> }} draft
 * @returns {string[]}
 */
export function partRefProblems({ file, part, of, body, packet }) {
  /** @type {string[]} */
  const problems = [];
  for (const n of partRefs(body))
    if (n < 1 || n > of) problems.push(`${file} names #part-${n}, but its split has ${of} parts`);
  for (const n of partRefs(packet["Blocked by"] ?? ""))
    if (n >= 1 && n <= of && n >= part)
      problems.push(
        `${file} is blocked by #part-${n}, which is not an earlier part of its split (blockers come first)`,
      );
  return problems;
}

/**
 * The text with each `#part-<n>` replaced by part n's issue number, where
 * `numbers` has one; other references are left as they are.
 * @param {string} text
 * @param {Map<number, number>} numbers
 */
export function resolveParts(text, numbers) {
  return text.replace(/#part-(\d+)\b/g, (ref, n) => {
    const issue = numbers.get(Number(n));
    return issue ? `#${issue}` : ref;
  });
}

/**
 * The footer `post` ends every issue body with, so a reader can tell the
 * issue was drafted by a Claude Code session through zymase: a horizontal
 * rule, a marker comment and one line. It adds no `##` heading, so the
 * packet reads back with the footer as the end of Found by.
 */
export const ZYMASE_FOOTER = [
  "---",
  "<!-- zymase-footer -->",
  "<sub>Drafted with [zymase](https://github.com/rjwebb/zymase), by a Claude Code session.</sub>",
].join("\n");

/**
 * The issue body with the zymase footer at its end. A body that already
 * ends with the footer (found by its `<!-- zymase-footer -->` marker) is
 * returned as it is, so posting a draft again never adds a second one.
 * @param {string} body
 */
export function withFooter(body) {
  const lines = body.trimEnd().split("\n");
  const tail = lines.slice(-2);
  if (tail.length === 2 && tail[0].trim() === "<!-- zymase-footer -->") return body;
  return `${body.trimEnd()}\n\n${ZYMASE_FOOTER}\n`;
}

/**
 * What a packet lacks before `zymase build` can work it: `missing` names
 * empty required sections (the station escalates on those), `warnings`
 * name sections that are there but too vague for a session to act on
 * alone, repeated sections and a Scope the station escalates on or that
 * cannot end in PR_READY: one warning for the machinery directories
 * (`machineryScopePaths`), and one for each kind of escalation rule that
 * another Scope path matches (`escalatingScopePaths`), naming the kind, and
 * for a `package.json`, whose scripts, bin, dependencies, `eslintConfig` or
 * `jest` escalate when they change.
 * @param {Record<string, string>} packet
 * @param {string[]} missing
 * @param {string[]} [repeated] the sections that appear more than once, as readPacket gives them
 * @param {import("./factory.mjs").StationConfig} [config] the station config, whose `escalate` adds machinery directories and escalation rules
 * @param {(path: string) => boolean} [exists] whether a bare Scope name is in the repository, as `scopePaths` takes it
 * @param {import("./package-manager.mjs").PackageManager} [packageManager] the repository's package manager, whose lockfile and configuration files escalate; pnpm's entry by default
 */
export function lint(
  packet,
  missing,
  repeated = [],
  config = DEFAULT_CONFIG,
  exists = () => false,
  packageManager = PACKAGE_MANAGERS.pnpm,
) {
  const warnings = [];
  for (const name of repeated)
    warnings.push(
      `${name} appears more than once: keep one copy (the station escalates without a session, since a reader and the station could act on different copies)`,
    );
  const scope = scopePaths(packet.Scope ?? "", exists);
  const broad = broadScopePaths(scope);
  if (broad.length)
    warnings.push(
      `Scope names ${broad.map((p) => `\`${p}\``).join(", ")}, which matches a file in every directory: the station escalates without a session`,
    );
  const machinery = machineryScopePaths(scope, config);
  if (machinery.length)
    warnings.push(
      `Scope names ${machinery.map((p) => `\`${p}\``).join(", ")}: a change there always escalates, so the run cannot end in PR_READY`,
    );
  for (const { kind, paths } of escalatingScopePaths(scope, config, packageManager)) {
    const named = paths.map((p) => `\`${p}\``).join(", ");
    warnings.push(
      kind === "package.json"
        ? `Scope names ${named}: a change to its scripts, bin, dependencies, \`eslintConfig\` or \`jest\` always escalates, so such a run cannot end in PR_READY`
        : `Scope names ${named} (${kind}): a change there always escalates, so the run cannot end in PR_READY`,
    );
  }
  const hasCommand = (text) => /`[^`]+`/.test(text);
  const hasPath = (text) =>
    /[\w-]+\/[\w./-]+|[\w-]+\.(ts|tsx|mjs|js|md|toml|json|css|html)\b/.test(text);
  if (packet.Why && !hasPath(packet.Why))
    warnings.push(
      "Why names no file: point at the code (file and route or function) and the spec section",
    );
  if (packet.Reproduction && !hasCommand(packet.Reproduction))
    warnings.push(
      "Reproduction names no command in backticks: a session needs something it can run and see fail",
    );
  if (packet.Validation && !hasCommand(packet.Validation))
    warnings.push("Validation names no command in backticks: say which checks prove it done");
  if (packet.Scope && !scope.length)
    warnings.push(
      "Scope names no path in backticks: the station escalates without a session, since it checks the changed files against those paths",
    );
  if (packet["Non-goals"] && /^(none|n\/a|-)\.?$/i.test(packet["Non-goals"].trim()))
    warnings.push("Non-goals says none: name at least what nearby behaviour must not change");
  if (packet["No-op rules"] && !/\b(if|when|unless)\b/i.test(packet["No-op rules"]))
    warnings.push(
      "No-op rules states no condition: say when to stop without a change (if …, when …)",
    );
  return { missing, warnings };
}

/**
 * The key a draft from a description (or an idea from its text) is filed
 * under: the text lowercased, each run of other characters than a-z and 0-9
 * made a `-`, trimmed of `-`, and cut to its first six words.
 * @param {string} text
 */
export function draftKey(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 6)
    .join("-");
}

/**
 * Writes `text`, trimmed, as the idea `.factory/ideas/<draftKey(text)>.md`,
 * unless that file exists and `force` is not given. The idea starts a bundle:
 * its last line is `bundleLine(id)` and its record `.factory/bundles/<id>.json`
 * names the idea file. Writing over an idea that has a bundle ID keeps it.
 * Resolves with the file, whether it was written and, when it was, the bundle ID.
 * @param {string} repoRoot
 * @param {string} text
 * @param {boolean} [force]
 * @returns {{ file: string, written: false } | { file: string, written: true, bundle: string }}
 */
export function writeIdea(repoRoot, text, force = false) {
  const dir = path.join(repoRoot, ".factory", "ideas");
  const file = path.join(dir, `${draftKey(text)}.md`);
  const exists = existsSync(file);
  if (exists && !force) return { file, written: false };
  const bundle = (exists && bundleOf(readFileSync(file, "utf8"))) || newBundleId();
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${text.trim()}\n\n${bundleLine(bundle)}\n`);
  if (!readBundle(repoRoot, bundle))
    createBundle(repoRoot, { id: bundle, idea: { file: path.relative(repoRoot, file) } });
  return { file, written: true, bundle };
}

/**
 * @typedef {{ stage: "idea" } | { stage: "draft" } | { stage: "posted", issue: number }} IdeaStage
 */

/**
 * How far the idea filed under `key` has gone, from its draft
 * `.factory/packets/<key>.md`: an idea while there is no draft, a draft while
 * the draft's marker names no issue, and posted as that issue once it does.
 * @param {string} repoRoot
 * @param {string} key
 * @returns {IdeaStage}
 */
export function ideaStage(repoRoot, key) {
  const file = path.join(repoRoot, ".factory", "packets", `${key}.md`);
  if (!existsSync(file)) return { stage: "idea" };
  const { issue } = readDraft(readFileSync(file, "utf8"));
  return issue ? { stage: "posted", issue } : { stage: "draft" };
}

/**
 * @typedef {{ number: number, title: string, url: string, labels?: { name: string }[],
 *   createdAt?: string, updatedAt?: string }} ListedIssue
 */

/**
 * The ideas: the local ones in `.factory/ideas/*.md` by name, each with its
 * first line (its title), its bundle ID (from its bundle line, or null) and its
 * stage, and of the given GitHub issues those that are still ideas. An issue
 * is still an idea when there is no `.factory/packets/<n>.md` and it is not
 * labelled `factory`, since `post` labels every issue it writes, from any
 * checkout.
 * @param {string} repoRoot
 * @param {ListedIssue[]} issues
 * @returns {{ local: { key: string, file: string, title: string, bundle: string | null, stage: IdeaStage }[], issues: ListedIssue[] }}
 */
export function listIdeas(repoRoot, issues) {
  const dir = path.join(repoRoot, ".factory", "ideas");
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".md"))
        .sort()
    : [];
  const local = names.map((name) => {
    const file = path.join(dir, name);
    const key = name.replace(/\.md$/, "");
    const text = readFileSync(file, "utf8");
    const title =
      withoutBundleLine(text)
        .split("\n")
        .find((line) => line.trim())
        ?.trim() ?? "";
    return { key, file, title, bundle: bundleOf(text), stage: ideaStage(repoRoot, key) };
  });
  const packets = path.join(repoRoot, ".factory", "packets");
  return {
    local,
    issues: issues.filter(
      (issue) =>
        !existsSync(path.join(packets, `${issue.number}.md`)) &&
        !(issue.labels ?? []).some((label) => label.name === "factory"),
    ),
  };
}

/**
 * The line a drafting session log starts with, stamping it with its bundle:
 * `{"type":"zymase_bundle","bundle":"<id>"}`. It is written once, before the
 * first session; a session resumed from the log finds it and skips it, and
 * `zymase backfill` stamps an older log the same way.
 * @param {string} id
 */
export function sessionLogStamp(id) {
  return JSON.stringify({ type: "zymase_bundle", bundle: id });
}

/**
 * Whether a session log's line is the bundle stamp `sessionLogStamp` writes.
 * @param {string} line
 */
export function isLogStamp(line) {
  try {
    return JSON.parse(line)?.type === "zymase_bundle";
  } catch {
    return false;
  }
}

/**
 * The drafting session to resume, from its stream-json log: the
 * `session_id` of the last `result` event, or null when there is none.
 * Partial and non-JSON lines, and the bundle stamp, are skipped.
 * @param {string} log
 * @returns {string | null}
 */
export function lastSessionId(log) {
  let id = null;
  for (const line of log.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event?.type === "result" && typeof event.session_id === "string" && event.session_id)
        id = event.session_id;
    } catch {
      // a partial or non-JSON line
    }
  }
  return id;
}

/**
 * A session's cost so far, from a stream-json log: the latest
 * `total_cost_usd` of the `result` events for session `id` (the total carries
 * on across `--resume`), or 0 when there is none. Partial and non-JSON lines,
 * and the bundle stamp, are skipped, as `lastSessionId` skips them.
 * @param {string} log
 * @param {string} id
 * @returns {number}
 */
export function sessionTotal(log, id) {
  let total = 0;
  for (const line of log.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (
        event?.type === "result" &&
        event.session_id === id &&
        typeof event.total_cost_usd === "number"
      )
        total = event.total_cost_usd;
    } catch {
      // a partial or non-JSON line
    }
  }
  return total;
}

/** The JSON Schema of one packet in the drafting session's answer. */
const PACKET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "sections", "reproduced"],
  properties: {
    title: { type: "string", description: "A short issue title describing the behaviour." },
    sections: {
      type: "object",
      additionalProperties: false,
      required: SECTION_ORDER.filter((s) => s !== "Blocked by"),
      properties: Object.fromEntries(SECTION_ORDER.map((name) => [name, { type: "string" }])),
    },
    reproduced: {
      type: "string",
      enum: ["fails", "passes", "not run"],
      description: "What this packet's Reproduction did when you ran it on this checkout.",
    },
    reproduction_output: {
      type: "string",
      description: "The last lines of the Reproduction's output, if you ran it.",
    },
  },
};

/** The JSON Schema of the drafting session's answer (claude --json-schema). */
export const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["packets", "split_reason", "questions"],
  properties: {
    packets: {
      type: "array",
      minItems: 1,
      items: PACKET_SCHEMA,
      description:
        "One packet per change that can be merged on its own, in an order where blockers come first; one packet when the issue is one change.",
    },
    split_reason: {
      type: "string",
      description:
        "When there is more than one packet, why the issue splits, in one or two sentences for the owner. Empty when there is one packet.",
    },
    questions: {
      type: "array",
      items: { type: "string" },
      description:
        'Decisions only the owner can make, which you guessed at in the draft. Empty when none. Each question is one decision on one line, phrased so it can be answered briefly: either as a question to answer yes or no, or with the choices labelled inline as (a) …, (b) … (or 1. …, 2. …). Say which answer or option the draft assumes, e.g. ending with "(the draft assumes (a))" or "(the draft assumes yes)".',
    },
  },
};

/** The headings of a brainstormed idea, in order (BRAINSTORM_SCHEMA's `idea`). */
export const BRAINSTORM_HEADINGS = [
  "Problem",
  "When it happens",
  "How often",
  "How painful",
  "Who is affected",
  "How it is handled today",
  "Proposed solution",
  "Open questions",
];

/**
 * The JSON Schema of a brainstorming session's answer (claude --json-schema):
 * the improved idea as Markdown under BRAINSTORM_HEADINGS, and this round's
 * open questions for the owner, empty when there is nothing left to ask.
 */
export const BRAINSTORM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["idea", "questions"],
  properties: {
    idea: {
      type: "string",
      description: `The improved idea as Markdown, under these headings (## each), in this order: ${BRAINSTORM_HEADINGS.join(", ")}. Write only what the owner said or the code shows; name each gap under Open questions instead of inventing an answer.`,
    },
    questions: {
      type: "array",
      maxItems: 5,
      items: { type: "string" },
      description:
        "Up to five open questions for the owner this round, aimed at the biggest gaps in your understanding of the problem. Not yes/no questions with a guess. Empty when you have nothing left to ask.",
    },
  },
};
