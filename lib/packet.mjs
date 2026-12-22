// @ts-check
/**
 * The parts of `zymase idea`, `draft`, `revise`, `check` and `post`
 * (lib/packet-command.mjs) that decide things: the draft file's format, the
 * lint that runs on a packet before it is posted, the shape of the drafting
 * session's answer, which bundle a draft belongs to, and which session a
 * draft's log resumes. Unit-tested in test/packet.test.mjs.
 *
 * A draft file is Markdown: a marker comment naming its bundle's ID (local
 * only, never posted) and the issue it belongs to (absent for a new issue);
 * the title as a `#` heading; then one `##` section per packet field in the
 * template's order. Everything after the title is the issue body as posted.
 *
 * Each drafted packet is a draft and bundle of its own. When a session
 * answers with several, the first is `<key>.md` and each other one a sibling,
 * `<key>-<n>.md`. A draft names a sibling that is not posted yet as
 * `#draft-<key>`, its file name in `.factory/packets/` without `.md`
 * (`draftRefs`); `post` fills each placeholder in with that draft's issue
 * number once it has one (`resolveDrafts`), and `check` and `post` refuse a
 * placeholder naming no draft (`draftRefProblems`). A `#draft-<key>` or
 * `#part-<n>` in an inline code span or a fenced code block is text, not a
 * reference: it is never counted, checked or filled in
 * (`replaceOutsideCode`, `matchAllOutsideCode`).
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
 * The drafting session's settings (claude --settings), as JSON, for draft
 * and revise: hooks and project MCP servers turned off, as in
 * builds (`QUIET_SESSION_SETTINGS`), with no sandbox settings.
 */
export function packetSessionSettings() {
  return JSON.stringify(QUIET_SESSION_SETTINGS);
}

const MARKER = /^<!--\s*factory-packet((?:\s+[a-z]+=[0-9a-zA-Z-]+)*)\s*-->\s*$/;

/**
 * The marker line for a draft,
 * `<!-- factory-packet bundle=<uuid> issue=<n> -->`:
 * `bundle=` first when it has a bundle ID (in lowercase hex, 8-4-4-4-12),
 * and `issue=` when it belongs to an issue. A marker without `bundle=`, from
 * a draft made before drafts carried one, reads as having no ID (`readDraft`).
 * @param {{ bundle?: string | null, issue?: number | null }} where
 */
function marker({ bundle, issue }) {
  const attrs = [
    bundle && isBundleId(bundle) ? `bundle=${bundle.toLowerCase()}` : "",
    issue ? `issue=${issue}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return `<!-- factory-packet${attrs ? ` ${attrs}` : ""} -->`;
}

/**
 * The draft file for a packet, stamped with its bundle ID when given. The
 * marker is not part of the posted body.
 * @param {{ title: string, sections: Record<string, string>, bundle?: string | null, issue?: number | null }} draft
 */
export function renderDraft({ title, sections, bundle, issue }) {
  const lines = [marker({ bundle, issue }), `# ${title.trim()}`, ""];
  for (const name of SECTION_ORDER) {
    const text = (sections[name] ?? "").trim();
    if (!text && name === "Blocked by") continue;
    lines.push(`## ${name}`, "", text, "");
  }
  return `${lines.join("\n").trim()}\n`;
}

/**
 * The longest part of a JSON prefix that can be completed, completed: an open
 * string value is closed (without an escape cut in the middle), a dangling
 * key, colon, comma or half-written number or literal is dropped, and the open
 * arrays and objects are closed. "" when there is no such part.
 * @param {string} json
 */
function closedJson(json) {
  /** The open containers, innermost last: what closes each, and whether it is at a key. @type {{ close: string, key: boolean }[]} */
  const open = [];
  const closed = (/** @type {number} */ end) =>
    json.slice(0, end) +
    open
      .map((c) => c.close)
      .reverse()
      .join("");
  let best = "";
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    const inner = open.at(-1);
    if (c === '"') {
      const isKey = Boolean(inner?.key);
      let j = i + 1;
      while (j < json.length && json[j] !== '"') {
        const length = json[j] !== "\\" ? 1 : json[j + 1] === "u" ? 6 : 2;
        if (j + length > json.length) break;
        j += length;
      }
      if (json[j] !== '"') return isKey ? best : `${json.slice(0, j)}"${closed(0)}`;
      i = j;
      if (!isKey) best = closed(i + 1);
    } else if (c === "{" || c === "[") {
      open.push({ close: c === "{" ? "}" : "]", key: c === "{" });
      best = closed(i + 1);
    } else if (c === "}" || c === "]") {
      open.pop();
      best = closed(i + 1);
    } else if (c === ":" && inner) {
      inner.key = false;
    } else if (c === ",") {
      // A number or literal is only known to be whole here.
      best = closed(i);
      if (inner) inner.key = inner.close === "}";
    }
  }
  return best;
}

/**
 * The drafting session's answer (DRAFT_SCHEMA) so far, from the start of its
 * JSON, as far as it has been written: each packet begun, with only the title
 * and sections seen so far, the last of them perhaps cut short. Null when the
 * packets have not begun, or the text is not JSON.
 * @param {string} json
 * @returns {{ packets: { title?: string, sections?: Record<string, string> }[] } | null}
 */
export function partialAnswer(json) {
  /** @type {any} */
  let answer;
  try {
    answer = JSON.parse(closedJson(json));
  } catch {
    return null;
  }
  if (!Array.isArray(answer?.packets)) return null;
  return {
    packets: answer.packets.map((/** @type {any} */ packet) => ({
      ...(typeof packet?.title === "string" ? { title: packet.title } : {}),
      ...(packet?.sections && typeof packet.sections === "object"
        ? {
            sections: Object.fromEntries(
              Object.entries(packet.sections).filter(([, text]) => typeof text === "string"),
            ),
          }
        : {}),
    })),
  };
}

/**
 * A draft in progress as Markdown: its title, once there is one, then each
 * section with text so far, in the template's order. Unlike `renderDraft` it
 * has no marker line, and leaves out the sections not started yet. "" when
 * there is nothing to show.
 * @param {{ title?: string, sections?: Record<string, string> }} packet
 */
export function partialDraftText({ title = "", sections = {} }) {
  const blocks = title.trim() ? [`# ${title.trim()}`] : [];
  for (const name of SECTION_ORDER) {
    const text = (sections[name] ?? "").trim();
    if (text) blocks.push(`## ${name}`, text);
  }
  return blocks.length ? `${blocks.join("\n\n")}\n` : "";
}

/**
 * A draft file read back: its bundle ID (null when its marker has none), the
 * issue it belongs to (if any), its title, the body to post, and the packet
 * in that body. Other attributes in the marker (the `part=`/`of=` of a split
 * from before each packet was its own bundle) are ignored.
 * @param {string} text
 */
export function readDraft(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  /** @type {string | null} */
  let bundle = null;
  /** @type {number | null} */
  let issue = null;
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
    } else if (/^#\s+/.test(line) && !title) {
      title = line.replace(/^#\s+/, "").trim();
    } else if (line.trim()) {
      break;
    }
  }
  const body = `${lines.slice(i).join("\n").trim()}\n`;
  return { bundle, issue, title, body, ...readPacket(body) };
}

/**
 * The draft file with its marker naming `issue`, keeping its bundle ID and
 * the rest of its text. A file without a marker gets one. `bundle`
 * is the ID to stamp a draft that has none with.
 * @param {string} text
 * @param {number | null} issue
 * @param {string | null} [bundle]
 */
export function withIssue(text, issue, bundle = null) {
  const read = readDraft(text);
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((line) => MARKER.test(line));
  const line = marker({ bundle: read.bundle ?? bundle, issue });
  if (at >= 0) lines[at] = line;
  else lines.unshift(line);
  return lines.join("\n");
}

/**
 * The draft file stamped with bundle `bundle`, unless its marker names one
 * already, keeping its issue and the rest of its text.
 * @param {string} text
 * @param {string} bundle
 */
export function withBundle(text, bundle) {
  return withIssue(text, readDraft(text).issue, bundle);
}

/**
 * The bundle ID a draft is stamped with, from the first source that has one:
 * the draft as it is on disk (`revise` and `draft --force` keep its ID), the
 * idea file it is drafted from (its bundle line), the bundle that grew from
 * or holds its issue (so an issue posted from another bundle stays in it),
 * and otherwise a new bundle, whose record's idea is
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

/** A draft's key in a `#draft-<key>` placeholder. */
const DRAFT_REF = /#draft-([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9-])/g;

/**
 * A text cut into pieces that are code and pieces that are not, in order, so
 * that joining the pieces gives the text back. Code is a fenced block, from a
 * line opening with up to 3 spaces and then 3 or more backticks or tildes to
 * a line closing it (the same character, at least as many, nothing after) or
 * to the end of the text, by the same rules as `withoutFences` and
 * `scanSections` in lib/factory.mjs; and, outside fences, an inline code span,
 * a run of N backticks up to the next run of exactly N, as in CommonMark. A
 * run of backticks with no closing run is plain text.
 * @param {string} text
 * @returns {{ code: boolean, text: string }[]}
 */
function codePieces(text) {
  /** @type {{ code: boolean, text: string }[]} */
  const pieces = [];
  const prose = (/** @type {string} */ s) => {
    const runs = [...s.matchAll(/`+/g)];
    let last = 0;
    for (let i = 0; i < runs.length; i++) {
      const open = runs[i];
      const j = runs.findIndex((r, k) => k > i && r[0].length === open[0].length);
      if (j < 0) continue;
      const end = (runs[j].index ?? 0) + runs[j][0].length;
      pieces.push({ code: false, text: s.slice(last, open.index) });
      pieces.push({ code: true, text: s.slice(open.index, end) });
      last = end;
      i = j;
    }
    pieces.push({ code: false, text: s.slice(last) });
  };
  let plain = "";
  /** @type {string | null} */
  let fence = null;
  for (const line of text.split(/(?<=\n)/)) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      pieces[pieces.length - 1].text += line;
      if (
        opener &&
        opener[1][0] === fence[0] &&
        opener[1].length >= fence.length &&
        !line.trim().slice(opener[1].length).trim()
      )
        fence = null;
    } else if (opener) {
      prose(plain);
      plain = "";
      pieces.push({ code: true, text: line });
      fence = opener[1];
    } else plain += line;
  }
  prose(plain);
  return pieces;
}

/**
 * The text with `pattern` (a global regex) replaced by `replace`, as
 * `String.prototype.replace` does, but only outside inline code spans and
 * fenced code blocks: what is in code is text, left as written.
 * @param {string} text
 * @param {RegExp} pattern
 * @param {(match: string, ...groups: string[]) => string} replace
 */
export function replaceOutsideCode(text, pattern, replace) {
  return codePieces(text)
    .map((p) => (p.code ? p.text : p.text.replace(pattern, replace)))
    .join("");
}

/**
 * The matches of `pattern` (a global regex) in the text outside inline code
 * spans and fenced code blocks, in order.
 * @param {string} text
 * @param {RegExp} pattern
 */
export function matchAllOutsideCode(text, pattern) {
  return codePieces(text).flatMap((p) => (p.code ? [] : [...p.text.matchAll(pattern)]));
}

/**
 * The drafts a text names as `#draft-<key>`, by key (the draft's file name in
 * `.factory/packets/` without `.md`), in order, each once. A placeholder in
 * an inline code span or a fenced code block is text, not a reference, and is
 * not listed.
 * @param {string} text
 * @returns {string[]}
 */
export function draftRefs(text) {
  return [...new Set(matchAllOutsideCode(text, DRAFT_REF).map((m) => m[1]))];
}

/**
 * The text with each `#draft-<key>` replaced by `#<issue>` where `numbers`
 * has the key; other placeholders are left as they are, and so is every one
 * in an inline code span or a fenced code block.
 * @param {string} text
 * @param {Map<string, number>} numbers
 */
export function resolveDrafts(text, numbers) {
  return replaceOutsideCode(text, DRAFT_REF, (ref, key) => {
    const issue = numbers.get(key);
    return issue ? `#${issue}` : ref;
  });
}

/**
 * What is wrong with a draft's references to other drafts: each
 * `#draft-<key>` whose `.factory/packets/<key>.md` does not exist (`exists`
 * says whether a key's draft does), and each `#part-<n>` left in the body,
 * which names no draft. Placeholders in inline code spans and fenced code
 * blocks are text, not references, and are never checked.
 * @param {{ file: string, body: string }} draft
 * @param {(key: string) => boolean} exists
 * @returns {string[]}
 */
export function draftRefProblems({ file, body }, exists) {
  /** @type {string[]} */
  const problems = [];
  for (const key of draftRefs(body))
    if (!exists(key))
      problems.push(
        `${file} names #draft-${key}, but there is no draft .factory/packets/${key}.md`,
      );
  for (const n of new Set(matchAllOutsideCode(body, /#part-(\d+)\b/g).map((m) => m[1])))
    problems.push(`${file} names #part-${n}, which is not a draft`);
  return problems;
}

/**
 * The footer `post` ends every issue body with, so a reader can tell the
 * issue was drafted by a Claude Code session through zymase (`withFooter`
 * names Codex instead for a draft Codex last worked on): a horizontal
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
 * returned as it is, so posting a draft again never adds a second one. The
 * footer names the `runner` of the draft's last session (`lastRunner`).
 * @param {string} body
 * @param {"claude" | "codex"} [runner]
 */
export function withFooter(body, runner = "claude") {
  const lines = body.trimEnd().split("\n");
  const tail = lines.slice(-2);
  if (tail.length === 2 && tail[0].trim() === "<!-- zymase-footer -->") return body;
  const footer =
    runner === "codex"
      ? ZYMASE_FOOTER.replace("by a Claude Code session.", "by a Codex session.")
      : ZYMASE_FOOTER;
  return `${body.trimEnd()}\n\n${footer}\n`;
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
 * The last `result` event with a `session_id` in a drafting session's
 * stream-json log, or null when there is none. Partial and non-JSON lines, and
 * the bundle stamp, are skipped.
 * @param {string} log
 * @returns {any}
 */
function lastResult(log) {
  let last = null;
  for (const line of log.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event?.type === "result" && typeof event.session_id === "string" && event.session_id)
        last = event;
    } catch {
      // a partial or non-JSON line
    }
  }
  return last;
}

/**
 * The last drafting session, from its log: the `session_id` of the last
 * `result` event that has one (`lastResult`), or null when there is none.
 * @param {string} log
 * @returns {string | null}
 */
export function lastSessionId(log) {
  return lastResult(log)?.session_id ?? null;
}

/**
 * The runner of the session `lastSessionId` names: `codex` when its `result`
 * event has `runner: "codex"` (lib/codex.mjs), `claude` when it has no
 * `runner`, or null when the log holds no session.
 * @param {string} log
 * @returns {"claude" | "codex" | null}
 */
export function lastRunner(log) {
  const last = lastResult(log);
  if (!last) return null;
  return last.runner === "codex" ? "codex" : "claude";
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
  required: ["packets", "questions"],
  properties: {
    packets: {
      type: "array",
      minItems: 1,
      items: PACKET_SCHEMA,
      description:
        "The packets, blockers first. Each packet merges on its own and leaves main green. More than one only when the idea is really several ideas; each becomes its own draft and bundle.",
    },
    questions: {
      type: "array",
      items: { type: "string" },
      description:
        'Decisions only the owner can make, which you guessed at in the draft. Empty when none. Each question is one decision on one line, phrased so it can be answered briefly: either as a question to answer yes or no, or with the choices labelled inline as (a) …, (b) … (or 1. …, 2. …). Say which answer or option the draft assumes, e.g. ending with "(the draft assumes (a))" or "(the draft assumes yes)".',
    },
  },
};
