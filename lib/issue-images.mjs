// @ts-check
/**
 * Downloads an issue's images for `zymase build` (lib/build.mjs) and
 * `zymase draft` (lib/packet-command.mjs), so their sessions can open them
 * with the Read tool. The images to fetch come from issueImages() in
 * lib/factory.mjs: GitHub-hosted only, from the body and the comments, at
 * most MAX_ISSUE_IMAGES (10). `revise` never downloads them again.
 *
 * Each image is fetched with the operator's GitHub token (`gh auth token`),
 * following redirects, and written into the given directory as
 * image-<n>.<ext>. A failed download, a response that is not a PNG, JPEG,
 * GIF or WebP image, or a file over MAX_IMAGE_BYTES is skipped with a
 * warning on stderr; the run goes on.
 */
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { imageFileName } from "./factory.mjs";

/** The largest image the stations download: 10 MB. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** How long one download may take. */
const TIMEOUT_MS = 60_000;

/**
 * The operator's GitHub token, or "" when gh has none. gh runs without
 * blocking the event loop.
 * @returns {Promise<string>}
 */
async function githubToken() {
  try {
    const { stdout } = await promisify(execFile)("gh", ["auth", "token"], { encoding: "utf8" });
    return stdout.trim();
  } catch {
    return "";
  }
}

/**
 * A response's body, or null once it grows past MAX_IMAGE_BYTES.
 * @param {Response} res
 * @returns {Promise<Buffer | null>}
 */
async function boundedBody(res) {
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (res.body)) {
    size += chunk.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Downloads `images` into `dir`, which is emptied first, and returns each
 * image with the file it was saved as, or with the reason it was skipped.
 * With no images, `dir` is removed and nothing is fetched.
 * @param {import("./factory.mjs").IssueImage[]} images
 * @param {string} dir
 * @returns {Promise<(import("./factory.mjs").IssueImage & { file?: string, skipped?: string })[]>}
 */
export async function downloadIssueImages(images, dir) {
  rmSync(dir, { recursive: true, force: true });
  if (!images.length) return [];
  mkdirSync(dir, { recursive: true });
  const token = await githubToken();
  if (!token)
    console.error("no GitHub token from `gh auth token`; fetching the images without one");
  const results = [];
  for (const [i, image] of images.entries()) {
    /** @param {string} why */
    const skip = (why) => {
      console.error(`could not fetch the image ${image.url} (${image.source}): ${why}`);
      results.push({ ...image, skipped: why });
    };
    try {
      const res = await fetch(image.url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        skip(`HTTP ${res.status}`);
        continue;
      }
      const contentType = res.headers.get("content-type") ?? "";
      const name = imageFileName(i + 1, contentType);
      if (!name) {
        await res.body?.cancel().catch(() => {});
        skip(`not a PNG, JPEG, GIF or WebP image (${contentType || "no content type"})`);
        continue;
      }
      if (Number(res.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
        await res.body?.cancel().catch(() => {});
        skip("larger than 10 MB");
        continue;
      }
      const body = await boundedBody(res);
      if (!body) {
        skip("larger than 10 MB");
        continue;
      }
      const file = path.join(dir, name);
      writeFileSync(file, body);
      results.push({ ...image, file });
    } catch (e) {
      skip(e instanceof Error ? e.message : String(e));
    }
  }
  return results;
}
