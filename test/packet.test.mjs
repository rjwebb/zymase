// @ts-check
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bundleLine, createBundle, readBundle } from "../lib/bundle.mjs";
import {
  issueTemplate,
  READ_DENIALS,
  REQUIRED_SECTIONS,
  readDenials,
  readPacket,
  SECTION_ORDER,
} from "../lib/factory.mjs";
import {
  addLocalImage,
  copyLocalImages,
  DRAFT_SCHEMA,
  draftBundle,
  draftKey,
  draftRefProblems,
  draftRefs,
  ideaStage,
  imagesDirFor,
  lastRunner,
  lastSessionId,
  lint,
  listIdeas,
  listLocalImages,
  localImagesAllowed,
  packetSessionSettings,
  packetSessionTools,
  partialAnswer,
  partialDraftText,
  readDraft,
  removeLocalImage,
  renderDraft,
  resolveDrafts,
  sessionLogStamp,
  sessionTotal,
  withBundle,
  withFooter,
  withIssue,
  ZYMASE_FOOTER,
} from "../lib/packet.mjs";
import { ghIn } from "../lib/packet-command.mjs";
import { loadStationConfig } from "./station-config.mjs";

/** A target repository's station config (test/station-config.mjs), read from .factory/config.json. */
const station = loadStationConfig();

const good = {
  "What happens": "Opening a used magic link shows **INVALID_TOKEN**.",
  Why: "`accounts/src/app.ts` passes Better Auth's code through; `accounts/API.md` › GET /sign-in.",
  "Suggested fix": "Map the code to a sentence, and update the spec and its e2e test.",
  Scope: "`accounts/src/app.ts`, `accounts/API.md`",
  "Non-goals": "The magic-link flow itself.",
  Reproduction:
    '`pnpm --filter accounts exec vitest run -t "dead link"` fails: the page shows INVALID_TOKEN.',
  Validation: "`pnpm e2e accounts-pages` in CI.",
  "No-op rules": "Stop if the page already shows a sentence on main.",
  "Found by": "A user report, commit 2f905ae.",
};

describe("partialAnswer", () => {
  it("is null until the packets begin", () => {
    for (const json of ["", "{", '{"pack', '{"packets"', '{"packets":', '{"questions":["a"]', "no"])
      expect(partialAnswer(json), json).toBeNull();
    expect(partialAnswer('{"packets":[')).toEqual({ packets: [] });
  });

  it("closes a string cut in the middle, dropping a cut escape", () => {
    const one = (/** @type {string} */ rest) => partialAnswer(`{"packets":[{"title":"${rest}`);
    expect(one("Dead ma")).toEqual({ packets: [{ title: "Dead ma" }] });
    expect(one("A \\")).toEqual({ packets: [{ title: "A " }] });
    expect(one("A \\u00e")).toEqual({ packets: [{ title: "A " }] });
    expect(one('A \\"b\\" {[')).toEqual({ packets: [{ title: 'A "b" {[' }] });
  });

  it("drops a dangling key, colon, comma or half-written literal", () => {
    const want = { packets: [{ title: "One" }] };
    for (const rest of ["", ",", ',"sec', ',"sections"', ',"sections":', ',"x":tru', ',"x":1'])
      expect(partialAnswer(`{"packets":[{"title":"One"${rest}`), rest).toEqual(want);
  });

  it("reads the sections so far, and each packet begun", () => {
    const start = '{"packets":[{"title":"One","sections":{"What happens":"It\\nbreaks"';
    const packet = { title: "One", sections: { "What happens": "It\nbreaks" } };
    expect(partialAnswer(start)).toEqual({ packets: [packet] });
    expect(partialAnswer(`${start},"Wh`)).toEqual({ packets: [packet] });
    expect(partialAnswer(`${start},"Why":"Bec`)).toEqual({
      packets: [{ ...packet, sections: { ...packet.sections, Why: "Bec" } }],
    });
    expect(partialAnswer(`${start}},"reproduced":"fails"},{"title":"Tw`)).toEqual({
      packets: [packet, { title: "Tw" }],
    });
  });

  it("parses every prefix of an answer once its packets begin, ending with the whole", () => {
    const title = 'A "q" \\ \u0001 é\n';
    const answer = {
      packets: [{ title, sections: good, reproduced: "fails", n: [1, true, null] }],
      questions: ["Why?"],
    };
    const json = JSON.stringify(answer, null, 1);
    for (let end = json.indexOf("[") + 1; end <= json.length; end++)
      expect(partialAnswer(json.slice(0, end)), json.slice(0, end)).not.toBeNull();
    expect(partialAnswer(json)).toEqual({ packets: [{ title, sections: good }] });
  });
});

describe("partialDraftText", () => {
  it("is the title and the sections so far, in order, with no marker", () => {
    expect(
      partialDraftText({ title: "One", sections: { Why: "Because", "What happens": "It breaks" } }),
    ).toBe("# One\n\n## What happens\n\nIt breaks\n\n## Why\n\nBecause\n");
  });

  it("leaves out what has not started", () => {
    expect(partialDraftText({})).toBe("");
    expect(partialDraftText({ title: "One" })).toBe("# One\n");
    expect(partialDraftText({ sections: { Why: "Because", Scope: "" } })).toBe(
      "## Why\n\nBecause\n",
    );
  });
});

describe("draft file", () => {
  it("round-trips, with the issue marker and title kept out of the body", () => {
    const text = renderDraft({
      title: "Dead magic links show a raw code",
      sections: good,
      issue: 12,
    });
    expect(
      text.startsWith(
        "<!-- factory-packet issue=12 -->\n# Dead magic links show a raw code\n\n## What happens\n",
      ),
    ).toBe(true);
    const draft = readDraft(text);
    expect(draft.issue).toBe(12);
    expect(draft.title).toBe("Dead magic links show a raw code");
    expect(draft.body.startsWith("## What happens")).toBe(true);
    expect(draft.missing).toEqual([]);
    expect(draft.packet).toEqual({ ...good, "Blocked by": "" });
  });

  it("puts sections in the template's order and leaves out an empty Blocked by", () => {
    const text = renderDraft({ title: "t", sections: { ...good, "Blocked by": "#170" } });
    const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual(SECTION_ORDER);
    expect(renderDraft({ title: "t", sections: good })).not.toContain("## Blocked by");
  });

  it("reads a draft for a new issue, and one edited by hand without a marker", () => {
    expect(readDraft(renderDraft({ title: "New", sections: good })).issue).toBeNull();
    const handWritten = readDraft("# Hand title\n\n## What happens\n\nIt breaks.\n");
    expect(handWritten.title).toBe("Hand title");
    expect(handWritten.issue).toBeNull();
    expect(handWritten.missing).toEqual(REQUIRED_SECTIONS.slice(1));
  });
});

describe("a draft's bundle ID", () => {
  const id = "0b9f3c2e-5a1d-4e8f-9c7b-2d4a6e8f0a1b";

  it("round-trips, first in the marker", () => {
    const text = renderDraft({ title: "t", sections: good, bundle: id, issue: 4 });
    expect(text.split("\n")[0]).toBe(`<!-- factory-packet bundle=${id} issue=4 -->`);
    expect(readDraft(text)).toMatchObject({ bundle: id, issue: 4, title: "t" });
    expect(readDraft(renderDraft({ title: "t", sections: good, bundle: id })).bundle).toBe(id);
  });

  it("is kept by withIssue, and given by it when passed", () => {
    const text = renderDraft({ title: "t", sections: good, bundle: id });
    const posted = withIssue(text, 302);
    expect(posted.split("\n")[0]).toBe(`<!-- factory-packet bundle=${id} issue=302 -->`);
    expect(readDraft(posted)).toMatchObject({ bundle: id, issue: 302 });
    const old = renderDraft({ title: "t", sections: good });
    expect(readDraft(withIssue(old, 7, id))).toMatchObject({ bundle: id, issue: 7 });
  });

  it("reads as null from a marker without one, or one that is not a UUID", () => {
    expect(readDraft(renderDraft({ title: "t", sections: good, issue: 5 })).bundle).toBeNull();
    expect(readDraft("<!-- factory-packet issue=5 -->\n# T\n").bundle).toBeNull();
    expect(readDraft("# Hand title\n\n## What happens\n\nx\n").bundle).toBeNull();
    expect(readDraft("<!-- factory-packet bundle=nope issue=5 -->\n# T\n").bundle).toBeNull();
  });

  it("is chosen from the draft, then the idea, then the issue's bundle, else minted", () => {
    const root = mkdtempSync(path.join(tmpdir(), "packet-bundle-"));
    try {
      const first = path.join(root, "draft.md");
      const ideaFile = path.join(root, "idea.md");
      writeFileSync(ideaFile, `An idea\n\n${bundleLine(id)}\n`);
      expect(draftBundle(root, { first, ideaFile, issue: 3 })).toBe(id);
      const own = "11111111-2222-4333-8444-555555555555";
      writeFileSync(first, renderDraft({ title: "t", sections: good, bundle: own }));
      expect(draftBundle(root, { first, ideaFile, issue: 3 })).toBe(own);
      const fromIssue = createBundle(root, { idea: { issue: 3 } }).id;
      const none = path.join(root, "none.md");
      expect(draftBundle(root, { first: none, ideaFile: none, issue: 3 })).toBe(fromIssue);
      const minted = draftBundle(root, { first: none, issue: 4 });
      expect(minted).not.toBe(fromIssue);
      expect(readBundle(root, minted)?.idea).toEqual({ issue: 4 });
      const described = draftBundle(root, { first: none, description: "a thing" });
      expect(readBundle(root, described)?.idea).toEqual({ description: "a thing" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is written into a draft without one by withBundle, and kept in one that has one", () => {
    const old = renderDraft({ title: "t", sections: good, issue: 8 });
    expect(withBundle(old, id).split("\n")[0]).toBe(`<!-- factory-packet bundle=${id} issue=8 -->`);
    const other = "11111111-2222-4333-8444-555555555555";
    expect(readDraft(withBundle(withBundle(old, id), other)).bundle).toBe(id);
  });

  it("leaves the posted body without the ID", () => {
    const text = renderDraft({ title: "t", sections: good, bundle: id });
    expect(readDraft(text).body).not.toContain(id);
    expect(withFooter(readDraft(text).body)).not.toContain("bundle");
  });
});

describe("the posted issue's footer", () => {
  const body = readDraft(renderDraft({ title: "t", sections: good })).body;

  it("is appended after the body, with the exact wording", () => {
    const posted = withFooter(body);
    expect(posted.startsWith(body.trimEnd())).toBe(true);
    expect(posted.endsWith(`${ZYMASE_FOOTER}\n`)).toBe(true);
    expect(posted.trimEnd().split("\n").slice(-3)).toEqual([
      "---",
      "<!-- zymase-footer -->",
      "<sub>Drafted with [zymase](https://github.com/rjwebb/zymase), by a Claude Code session.</sub>",
    ]);
    expect(posted).toContain(
      "Drafted with [zymase](https://github.com/rjwebb/zymase), by a Claude Code session.",
    );
  });

  it("is added once, however many times it is applied", () => {
    expect(withFooter(withFooter(body))).toBe(withFooter(body));
  });

  it("leaves the packet readable, adding no section", () => {
    const before = readPacket(body);
    const after = readPacket(withFooter(body));
    expect(after.missing).toEqual(before.missing);
    expect(after.repeated).toEqual(before.repeated);
    expect(Object.keys(after.packet)).toEqual(Object.keys(before.packet));
    expect(after.packet["Found by"].startsWith(good["Found by"])).toBe(true);
  });
});

describe("drafts that name each other", () => {
  it("reads a marker from an old split, with part= and of=, as one draft", () => {
    const draft = readDraft(
      "<!-- factory-packet issue=293 part=2 of=3 -->\n# T\n\n## What happens\n\nx\n",
    );
    expect(draft).toMatchObject({ issue: 293, title: "T" });
    expect(draft).not.toHaveProperty("part");
    expect(draft).not.toHaveProperty("of");
    expect(renderDraft({ title: "t", sections: good })).toMatch(/^<!-- factory-packet -->\n/);
  });

  it("lists the drafts a text names as #draft-<key>, in order, each once", () => {
    const text =
      "## Blocked by\n\n- #draft-slow-pages\n- #99\n- #draft-two, and #draft-slow-pages again.\n";
    expect(draftRefs(text)).toEqual(["slow-pages", "two"]);
    expect(draftRefs("#part-1, #Draft-x and #draft-Upper\n")).toEqual([]);
  });

  it("replaces #draft-<key> with the draft's issue and leaves other references alone", () => {
    const text =
      "## Blocked by\n\n- #draft-slow-pages\n- #99\n- #draft-two, and #draft-slow-pages\n";
    expect(resolveDrafts(text, new Map([["slow-pages", 301]]))).toBe(
      "## Blocked by\n\n- #301\n- #99\n- #draft-two, and #301\n",
    );
    expect(resolveDrafts(text, new Map())).toBe(text);
  });

  it("names each #draft-<key> with no draft, and each #part-<n> left in the body", () => {
    const body = "## Blocked by\n\n- #draft-here\n- #draft-gone\n- #part-2, #part-2\n";
    expect(draftRefProblems({ file: "p.md", body }, (key) => key === "here")).toEqual([
      "p.md names #draft-gone, but there is no draft .factory/packets/gone.md",
      "p.md names #part-2, which is not a draft",
    ]);
    expect(draftRefProblems({ file: "p.md", body: "#draft-here and #99\n" }, () => true)).toEqual(
      [],
    );
  });

  describe("placeholders in inline code and fenced blocks are text, not references", () => {
    const text = [
      "Plain #draft-p1, then `#draft-a` in a span, and ``x ` #draft-b`` in a double one.",
      "",
      "```js",
      "#draft-c and #part-3",
      "```",
      "",
      "~~~~",
      "#draft-d",
      "```",
      "#part-4",
      "~~~~",
      "",
      "An unclosed ` then #draft-p2 and #part-5.",
      "",
    ].join("\n");

    it("lists only the drafts named outside code", () => {
      expect(draftRefs(text)).toEqual(["p1", "p2"]);
      expect(draftRefs("`#draft-a`\n\n```\n#draft-b\n```\n")).toEqual([]);
    });

    it("fills in only the placeholders outside code", () => {
      const numbers = new Map(["p1", "p2", "a", "b", "c", "d"].map((k, i) => [k, 301 + i]));
      expect(resolveDrafts(text, numbers)).toBe(
        text.replace("#draft-p1", "#301").replace("#draft-p2", "#302"),
      );
    });

    it("reports only the placeholders outside code", () => {
      expect(draftRefProblems({ file: "p.md", body: text }, () => false)).toEqual([
        "p.md names #draft-p1, but there is no draft .factory/packets/p1.md",
        "p.md names #draft-p2, but there is no draft .factory/packets/p2.md",
        "p.md names #part-5, which is not a draft",
      ]);
      expect(draftRefProblems({ file: "p.md", body: "See `#part-2`.\n" }, () => false)).toEqual([]);
    });
  });

  it("writes a posted issue into a draft's marker, or adds one", () => {
    const text = renderDraft({ title: "New", sections: good });
    const posted = withIssue(text, 7);
    expect(posted.split("\n")[0]).toBe("<!-- factory-packet issue=7 -->");
    expect(readDraft(posted)).toMatchObject({ issue: 7, title: "New" });
    expect(posted.split("\n").slice(1)).toEqual(text.split("\n").slice(1));
    expect(readDraft(withIssue("# Hand title\n\n## What happens\n\nx\n", 9)).issue).toBe(9);
  });
});

describe("lint", () => {
  it("passes a complete, specific packet", () => {
    expect(lint(good, [])).toEqual({ missing: [], warnings: [] });
  });

  it("warns about sections a session can't act on alone", () => {
    const vague = {
      ...good,
      Why: "Somewhere in the sign-in route.",
      Reproduction: "Open an old link.",
      Validation: "It works.",
      Scope: "The sign-in page.",
      "Non-goals": "None",
      "No-op rules": "Use judgement.",
    };
    const { warnings } = lint(vague, []);
    expect(warnings).toHaveLength(6);
    expect(warnings.map((w) => w.split(" ")[0])).toEqual([
      "Why",
      "Reproduction",
      "Validation",
      "Scope",
      "Non-goals",
      "No-op",
    ]);
  });

  it("passes the missing sections through", () => {
    expect(lint({ ...good, Scope: "" }, ["Scope"]).missing).toEqual(["Scope"]);
  });

  it("warns about a repeated section", () => {
    const { warnings } = lint(good, [], ["Scope"]);
    expect(warnings).toEqual([expect.stringMatching(/^Scope appears more than once/)]);
  });

  it("warns about a Scope the station escalates on, or that cannot end in PR_READY", () => {
    expect(lint({ ...good, Scope: "- `**/*.ts`" }, []).warnings).toEqual([
      expect.stringMatching(/`\*\*\/\*\.ts`, which matches a file in every directory/),
    ]);
    expect(
      lint({ ...good, Scope: "- `scripts/`\n- `.github/**`" }, [], [], station).warnings,
    ).toEqual([
      expect.stringMatching(/`scripts\/`, `\.github\/\*\*`: a change there always escalates/),
    ]);
    expect(lint({ ...good, Scope: "- `scripts/`\n- `.github/**`" }, []).warnings).toEqual([
      expect.stringMatching(/`\.github\/\*\*`: a change there always escalates/),
    ]);
    expect(
      lint({ ...good, Scope: "- `scripts/lib/factory.mjs`" }, [], [], station).warnings,
    ).toEqual([
      expect.stringMatching(
        /`scripts\/lib\/factory\.mjs` \(station or agent settings\): a change there always escalates/,
      ),
    ]);
  });

  it("warns once per kind about a Scope path any escalation rule matches, naming the kind", () => {
    const exists = (/** @type {string} */ p) => p === ".gitignore";
    const scope =
      "- `lib/a.mjs`\n- `.gitignore`\n- `CLAUDE.md`\n- `tsconfig.json`\n- `package.json`";
    const { warnings } = lint({ ...good, Scope: scope }, [], [], undefined, exists);
    expect(warnings).toEqual([
      expect.stringMatching(
        /`CLAUDE\.md` \(station or agent settings\): a change there always escalates/,
      ),
      expect.stringMatching(
        /`\.gitignore`, `tsconfig\.json` \(lint, type or test configuration\): a change there always escalates/,
      ),
      expect.stringMatching(
        /`package\.json`.*scripts, bin, dependencies, `eslintConfig` or `jest`/,
      ),
    ]);
  });
});

describe("draft schema", () => {
  it("answers with a list of packets and the shared questions", () => {
    expect(DRAFT_SCHEMA.required).toEqual(["packets", "questions"]);
    expect(DRAFT_SCHEMA.properties.packets.type).toBe("array");
    expect(DRAFT_SCHEMA.properties.packets.minItems).toBe(1);
    expect(DRAFT_SCHEMA.properties).not.toHaveProperty("split_reason");
    expect(DRAFT_SCHEMA.properties.questions.type).toBe("array");
    expect(DRAFT_SCHEMA.properties.packets.items.required).toEqual([
      "title",
      "sections",
      "reproduced",
    ]);
  });

  it("requires every required section of each packet and allows Blocked by", () => {
    const { required, properties } = DRAFT_SCHEMA.properties.packets.items.properties.sections;
    expect(required).toEqual(REQUIRED_SECTIONS.filter((s) => s !== "Found by").concat("Found by"));
    expect(Object.keys(properties)).toEqual(SECTION_ORDER);
  });

  it("asks for questions answerable with yes/no or a labelled option, naming the assumed one", () => {
    const { description } = DRAFT_SCHEMA.properties.questions;
    expect(description).toMatch(/yes or no/i);
    expect(description).toMatch(/\(a\)/);
    expect(description).toMatch(/assumes/i);
  });
});

describe("ideas", () => {
  it("keys a draft as the inline slug rule did", () => {
    expect(draftKey("dead magic links show INVALID_TOKEN")).toBe(
      "dead-magic-links-show-invalid-token",
    );
    expect(draftKey("  Add a dark mode!  ")).toBe("add-a-dark-mode");
    expect(draftKey("one two three four five six seven eight")).toBe("one-two-three-four-five-six");
    expect(draftKey("--Fix: the `zymase check` exit code (#12)")).toBe(
      "fix-the-zymase-check-exit-code",
    );
  });

  describe("in a checkout", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-ideas-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const packets = path.join(dir, ".factory", "packets");
    const ideas = path.join(dir, ".factory", "ideas");
    mkdirSync(packets, { recursive: true });
    mkdirSync(ideas, { recursive: true });
    writeFileSync(path.join(ideas, "new-thing.md"), "a new thing\nmore words\n");
    writeFileSync(path.join(ideas, "drafted-thing.md"), "a drafted thing\n");
    writeFileSync(path.join(ideas, "posted-thing.md"), "a posted thing\n");
    writeFileSync(
      path.join(packets, "drafted-thing.md"),
      renderDraft({ title: "Drafted", sections: good }),
    );
    writeFileSync(
      path.join(packets, "posted-thing.md"),
      renderDraft({ title: "Posted", sections: good, issue: 42 }),
    );
    writeFileSync(
      path.join(packets, "7.md"),
      renderDraft({ title: "Seven", sections: good, issue: 7 }),
    );

    it("gives an idea's stage from its draft", () => {
      expect(ideaStage(dir, "new-thing")).toEqual({ stage: "idea" });
      expect(ideaStage(dir, "drafted-thing")).toEqual({ stage: "draft" });
      expect(ideaStage(dir, "posted-thing")).toEqual({ stage: "posted", issue: 42 });
    });

    it("lists the local ideas, then the issues with no draft", () => {
      /** @param {number} number @param {string[]} [labels] */
      const issue = (number, labels = []) => ({
        number,
        title: `issue ${number}`,
        url: `https://github.com/o/r/issues/${number}`,
        labels: labels.map((name) => ({ name })),
      });
      const listed = listIdeas(dir, [issue(7), issue(8, ["factory"]), issue(9, ["bug"])]);
      expect(listed.local.map(({ key, title, stage }) => ({ key, title, stage }))).toEqual([
        { key: "drafted-thing", title: "a drafted thing", stage: { stage: "draft" } },
        { key: "new-thing", title: "a new thing", stage: { stage: "idea" } },
        { key: "posted-thing", title: "a posted thing", stage: { stage: "posted", issue: 42 } },
      ]);
      expect(listed.local[0].file).toBe(path.join(ideas, "drafted-thing.md"));
      expect(listed.issues.map((i) => i.number)).toEqual([9]);
    });

    it("lists no local idea when there is no ideas directory", () => {
      const empty = mkdtempSync(path.join(tmpdir(), "packet-no-ideas-"));
      try {
        expect(listIdeas(empty, [])).toEqual({ local: [], issues: [] });
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    });
  });
});

describe("session id from a draft's log", () => {
  it("takes the last result event's session_id, skipping lines that aren't JSON", () => {
    const log = [
      JSON.stringify({ type: "system", subtype: "init", session_id: "a" }),
      JSON.stringify({ type: "result", subtype: "success", session_id: "a" }),
      JSON.stringify({ type: "assistant", message: { content: [] }, session_id: "b" }),
      JSON.stringify({ type: "result", subtype: "success", session_id: "b" }),
      '{"type":"assistant","mess',
      "",
    ].join("\n");
    expect(lastSessionId(log)).toBe("b");
  });

  it("skips the bundle stamp on the log's first line", () => {
    const id = "0b9f3c2e-5a1d-4e8f-9c7b-2d4a6e8f0a1b";
    const stamp = sessionLogStamp(id);
    expect(JSON.parse(stamp)).toEqual({ type: "zymase_bundle", bundle: id });
    const log = [
      stamp,
      JSON.stringify({ type: "result", subtype: "success", session_id: "a" }),
      "",
    ].join("\n");
    expect(lastSessionId(log)).toBe("a");
    expect(lastSessionId(`${stamp}\n`)).toBeNull();
  });

  it("is null when the log has no result event", () => {
    const log = `${JSON.stringify({ type: "system", subtype: "init", session_id: "a" })}\nnot json\n`;
    expect(lastSessionId(log)).toBeNull();
    expect(lastSessionId("")).toBeNull();
  });
});

describe("the runner of a draft's last session", () => {
  const claude = JSON.stringify({ type: "result", subtype: "success", session_id: "a" });
  const codex = JSON.stringify({ type: "result", runner: "codex", session_id: "t1" });

  it("is the last result event's runner, and claude when it names none", () => {
    expect(lastRunner(`${claude}\n${codex}\n`)).toBe("codex");
    expect(lastRunner(`${codex}\n${claude}\n{"type":"res`)).toBe("claude");
  });

  it("skips a result event with no session ID", () => {
    const noId = JSON.stringify({ type: "result", runner: "codex" });
    expect(lastRunner(`${claude}\n${noId}`)).toBe("claude");
  });

  it("is null when the log has no session", () => {
    expect(lastRunner("")).toBeNull();
    expect(lastRunner(sessionLogStamp("0b9f3c2e-5a1d-4e8f-9c7b-2d4a6e8f0a1b"))).toBeNull();
  });
});

describe("a session's total from a draft's log", () => {
  it("takes the latest total_cost_usd of the session's result events", () => {
    const log = [
      sessionLogStamp("0b9f3c2e-5a1d-4e8f-9c7b-2d4a6e8f0a1b"),
      JSON.stringify({ type: "result", session_id: "a", total_cost_usd: 1.25 }),
      JSON.stringify({ type: "result", session_id: "b", total_cost_usd: 9 }),
      JSON.stringify({ type: "result", session_id: "a", total_cost_usd: 1.75 }),
      JSON.stringify({ type: "result", session_id: "a" }),
      '{"type":"result","session_id":"a","total_c',
      "",
    ].join("\n");
    expect(sessionTotal(log, "a")).toBe(1.75);
    expect(sessionTotal(log, "b")).toBe(9);
  });

  it("is 0 for an unknown session or an empty log", () => {
    const log = `${JSON.stringify({ type: "result", session_id: "a", total_cost_usd: 1 })}\n`;
    expect(sessionTotal(log, "z")).toBe(0);
    expect(sessionTotal("", "a")).toBe(0);
  });
});

describe("packetSessionSettings", () => {
  it("turns off hooks and project MCP servers, with no sandbox settings", () => {
    expect(JSON.parse(packetSessionSettings())).toEqual({
      disableAllHooks: true,
      enableAllProjectMcpServers: false,
    });
  });
});

describe("packet session tools", () => {
  it("let the session read the checkout and the images directory, but no secrets", () => {
    for (const imagesDir of [undefined, "/repo/.factory/packets/301.images"]) {
      const { allowed, denied } = packetSessionTools(imagesDir, station);
      expect(allowed.filter((t) => ["Read", "Glob", "Grep"].includes(t))).toEqual([]);
      expect(allowed.filter((t) => /^(Read|Glob|Grep)\b/.test(t))).toEqual([
        "Read(./**)",
        "Glob(./**)",
        "Grep(./**)",
        ...(imagesDir
          ? [
              "Read(//repo/.factory/packets/301.images/**)",
              "Glob(//repo/.factory/packets/301.images/**)",
              "Grep(//repo/.factory/packets/301.images/**)",
            ]
          : []),
      ]);
      expect(denied.filter((t) => /^Read\b/.test(t))).toEqual(readDenials(station));
      expect(packetSessionTools(imagesDir).denied.filter((t) => /^Read\b/.test(t))).toEqual(
        READ_DENIALS,
      );
      expect(denied).toEqual(
        expect.arrayContaining(["Read(**/.dev.vars)", "Read(./.certs/**)", "Read(~/.ssh/**)"]),
      );
      expect(allowed).toEqual(
        expect.arrayContaining(["Bash(git log:*)", "Bash(git grep:*)", "Bash(pnpm run test:*)"]),
      );
      expect(allowed).toEqual(
        expect.arrayContaining([
          "Bash(pnpm --filter * test:*)",
          "Bash(pnpm --filter * exec vitest:*)",
        ]),
      );
      expect(allowed).not.toContain("Bash(pnpm --filter:*)");
      expect(
        allowed.filter((t) => t.startsWith("Bash(pnpm exec") && t !== "Bash(pnpm exec vitest:*)"),
      ).toEqual([]);
      expect(denied).toEqual(
        expect.arrayContaining(["Edit", "Write", "Bash(git push:*)", "WebFetch", "WebSearch"]),
      );
    }
  });
});

describe("packet's arguments", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  const watched = [
    path.join(repoRoot, ".factory", "packets"),
    path.join(repoRoot, ".claude", "worktrees"),
  ];
  const listing = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  /**
   * Runs the CLI with an empty PATH, so a version that goes on to call gh or
   * claude fails fast, and checks it left no new file under the watched directories.
   */
  const cli = (...args) => {
    const before = watched.map(listing);
    const r = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { PATH: "" },
      timeout: 10_000,
    });
    expect(watched.map(listing)).toEqual(before);
    return r;
  };

  it.each([["--help"], ["-h"]])("prints the overview and the subcommands for %s", (flag) => {
    const r = cli(flag);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/task packet/);
    for (const sub of ["draft", "revise", "check", "post"])
      expect(r.stdout).toMatch(new RegExp(`^ +${sub}\\b.*\\S {2,}\\S`, "m"));
    expect(r.stdout).toContain("zymase <subcommand> --help");
  });

  it.each([
    ["draft", ["draft", "--help"]],
    ["draft", ["draft", "-h"]],
    ["draft", ["draft", "some text", "--help"]],
    ["draft", ["draft", "--force", "--help"]],
    ["revise", ["revise", "--help"]],
    ["revise", ["revise", "123", "--help"]],
    ["check", ["check", "--help"]],
    ["post", ["post", "--help"]],
    ["post", ["post", "a.md", "--yes", "--help"]],
  ])("prints %s's help for %j", (sub, args) => {
    const r = cli(...args);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Usage: zymase ${sub}`);
    if (sub === "draft")
      for (const o of ["--budget", "--force", "--no-ask"]) expect(r.stdout).toContain(o);
    if (sub === "draft" || sub === "post") expect(r.stdout).toContain("#draft-<key>");
    if (sub === "post") expect(r.stdout).toContain("--yes");
  });

  it.each([
    ["init", ["--force", ".gitignore", "Exit status"]],
    ["doctor", ["✓ <name>", "✗ <name>", "looked up, not run"]],
    ["idea", ["--force", "zymase-bundle", "packageManager"]],
    [
      "draft",
      [
        "--no-ask",
        "--runner",
        "--budget",
        "--effort",
        "--post",
        "#draft-<key>",
        "packageManager",
        "origin/main",
      ],
    ],
    ["revise", ["--no-ask", "--runner", "--budget", "--post", "images", "packageManager"]],
    ["check", ["Exit status", "ISSUE_TEMPLATE"]],
    ["post", ["--yes", "Drafted with zymase", "Exit status"]],
    ["build", ["--runner", "--model", "--effort", "--force-with-lease", "lib/build.mjs"]],
    ["archive", ["closed #<n> (not planned)", "Exit status"]],
    ["unarchive", ["unarchived bundle <id>"]],
    ["backfill", ["--dry-run", "nothing written"]],
    ["ui", ["--port", "--watch", "--allow-host", "tailscale serve"]],
  ])("documents %s's options and behaviour in its help", (sub, words) => {
    const r = cli(sub, "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Usage: zymase ${sub}`);
    for (const w of words) expect(r.stdout).toContain(w);
  });

  it("mentions several packets, each its own draft and bundle, in the overview", () => {
    const r = cli("--help");
    expect(r.stdout).toContain("each its own draft and bundle");
    expect(r.stdout).toContain("#draft-<key>");
  });

  it.each([
    [[]],
    [["frobnicate"]],
    [["draft"]],
    [["draft", "--force"]],
    [["draft", "123", "--budgte", "5"]],
    [["draft", "123", "--budget", "abc"]],
    [["draft", "123", "extra"]],
    [["revise", "Not a key!", "comment"]],
    [["revise", "123"]],
    [["check"]],
    [["check", "a.md", "b.md"]],
    [["post"]],
    [["post", "a.md", "--parts", "1"]],
  ])("rejects %j with exit 2 and a message on stderr", (args) => {
    const r = cli(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--help");
    expect(r.stdout).toBe("");
  });

  describe("in a repository with only yarn.lock", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-yarn-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it.each([
      [["check", "a.md"]],
      [["post", "a.md", "--yes"]],
      [["draft", "123"]],
      [["revise", "123", "a comment"]],
    ])("exits 1 for %j, naming yarn, before anything else", (args) => {
      mkdirSync(path.join(dir, ".git"), { recursive: true });
      writeFileSync(path.join(dir, "yarn.lock"), "");
      writeFileSync(path.join(dir, "a.md"), renderDraft({ title: "One", sections: good }));
      const r = spawnSync(process.execPath, [script, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: "" },
        timeout: 10_000,
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("yarn (yarn.lock)");
      expect(r.stdout).toBe("");
      expect(readdirSync(dir).sort()).toEqual([".git", "a.md", "yarn.lock"]);
    });
  });

  describe("revise of a draft with no issue number", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-revise-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const packets = path.join(dir, ".factory", "packets");
    mkdirSync(path.join(dir, ".git"), { recursive: true });
    mkdirSync(packets, { recursive: true });
    writeFileSync(path.join(dir, "pnpm-lock.yaml"), "");
    writeFileSync(path.join(packets, "x.md"), renderDraft({ title: "X", sections: good }));
    /** Runs the CLI in the temporary repository. */
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: "" },
        timeout: 10_000,
      });

    it.each([[".factory/packets/x.md"], ["x"]])(
      "takes %s past its arguments, to the missing session log",
      (target) => {
        const r = run("revise", target, "a comment");
        expect(r.stderr).toContain("no drafting session to resume");
        expect(r.stderr).toContain("zymase draft --force");
        expect(r.status).toBe(1);
      },
    );

    it.each([[".factory/packets/nothing.md"], ["nothing"]])(
      "exits 1 naming the missing draft for %s",
      (target) => {
        const r = run("revise", target, "a comment");
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(path.join(".factory", "packets", "nothing.md"));
      },
    );

    it("exits 1 for a .md file outside .factory/packets/, or a .body.md", () => {
      writeFileSync(path.join(dir, "x.md"), renderDraft({ title: "X", sections: good }));
      writeFileSync(path.join(packets, "x.body.md"), "body");
      for (const target of ["x.md", ".factory/packets/x.body.md"]) {
        const r = run("revise", target, "a comment");
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(target);
      }
    });
  });

  describe("post", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-post-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    const packets = path.join(root, ".factory", "packets");
    const calls = path.join(dir, "calls");
    const counter = path.join(dir, "counter");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(packets, { recursive: true });
    mkdirSync(bin);
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    // A stand-in gh: it records each call, opens issues numbered from 101, and edits any.
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$@" >> "${calls}"`,
        `if [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; exit 0; fi`,
        `if [ "$1" = label ]; then exit 0; fi`,
        `if [ "$1 $2" = "issue edit" ]; then exit 0; fi`,
        `if [ "$1 $2" = "issue create" ]; then`,
        `  if [ -f "${dir}/garble" ]; then echo "created"; exit 0; fi`,
        `  n=$(cat "${counter}" 2>/dev/null || echo 100); n=$((n+1)); echo $n > "${counter}"`,
        `  echo "https://github.com/o/r/issues/$n"; exit 0`,
        "fi",
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const run = (...args) => {
      rmSync(calls, { force: true });
      return spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
        timeout: 20_000,
      });
    };
    const ghCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
    const issueOf = (file) => readDraft(readFileSync(file, "utf8")).issue;
    /** Writes two unposted drafts, `<key>.md` and `<key>-2.md`, the second blocked by the first. */
    const siblings = (key) => {
      const file = path.join(packets, `${key}.md`);
      const second = path.join(packets, `${key}-2.md`);
      writeFileSync(file, renderDraft({ title: "One", sections: good }));
      writeFileSync(
        second,
        renderDraft({ title: "Two", sections: { ...good, "Blocked by": `#draft-${key}` } }),
      );
      return { file, second };
    };

    it("posts a draft blocked by one not posted yet, keeping the placeholder, and fills it in later", () => {
      const { file, second } = siblings("chosen");
      const r = run("post", second);
      expect(r.status, r.stderr).toBe(0);
      expect(ghCalls().filter((c) => c.startsWith("issue create"))).toHaveLength(1);
      expect(r.stdout).toContain(
        `! ${second} is blocked by chosen, which is not posted yet; #draft-chosen stays in its issue until it is`,
      );
      expect(issueOf(file)).toBe(null);
      const two = issueOf(second);
      expect(two).toBeGreaterThan(100);
      expect(readFileSync(path.join(packets, "chosen-2.body.md"), "utf8")).toContain(
        "#draft-chosen",
      );

      // Posting chosen.md later fills in chosen-2's #draft-chosen by editing chosen-2's issue.
      const later = run("post", file);
      expect(later.status, later.stderr).toBe(0);
      const one = issueOf(file);
      expect(one).toBeGreaterThan(100);
      expect(one).not.toBe(two);
      const made = ghCalls();
      expect(made.filter((c) => c.startsWith("issue create"))).toHaveLength(1);
      expect(made.filter((c) => c.startsWith(`issue edit ${two} `))).toHaveLength(1);
      expect(later.stdout).toContain(
        `filled in #draft-chosen in https://github.com/o/r/issues/${two}`,
      );
      const body = readFileSync(path.join(packets, "chosen-2.body.md"), "utf8");
      expect(body).toContain(`#${one}`);
      expect(body).not.toContain("#draft-chosen");
      expect(issueOf(second)).toBe(two);
    });

    it("check and post refuse a #draft-<key> naming no draft, and a #part-<n> left in the body", () => {
      const file = path.join(".factory", "packets", "dangling.md");
      writeFileSync(
        path.join(root, file),
        renderDraft({ title: "Dangling", sections: { ...good, "Blocked by": "#draft-nothing" } }),
      );
      const checked = run("check", file);
      expect(checked.status).toBe(1);
      expect(checked.stdout).toContain(
        `✗ ${file} names #draft-nothing, but there is no draft .factory/packets/nothing.md`,
      );
      const posted = run("post", file);
      expect(posted.status).toBe(1);
      expect(posted.stderr).toContain(`${file} names #draft-nothing`);
      expect(ghCalls()).toEqual([]);

      writeFileSync(
        path.join(root, file),
        renderDraft({ title: "Dangling", sections: { ...good, "Blocked by": "#part-1" } }),
      );
      const old = run("check", file);
      expect(old.status).toBe(1);
      expect(old.stdout).toContain(`✗ ${file} names #part-1, which is not a draft`);
      expect(issueOf(path.join(root, file))).toBe(null);
    });

    it("check and post leave a #draft-<key> or #part-<n> inside code alone", () => {
      const file = path.join(".factory", "packets", "quoted.md");
      const why = "A test names `#draft-missing` in code.\n\n```\n#part-1\n```";
      writeFileSync(
        path.join(root, file),
        renderDraft({ title: "Quoted", sections: { ...good, Why: why } }),
      );
      const checked = run("check", file, "--no-type-check");
      expect(checked.status, checked.stdout + checked.stderr).toBe(0);
      expect(checked.stdout).not.toContain("#draft-missing");
      expect(checked.stdout).not.toContain("#part-1");
      const posted = run("post", file);
      expect(posted.status, posted.stderr).toBe(0);
      expect(ghCalls().filter((c) => c.startsWith("issue create"))).toHaveLength(1);
      expect(issueOf(path.join(root, file))).toBeGreaterThan(100);
      const body = readFileSync(path.join(packets, "quoted.body.md"), "utf8");
      expect(body).toContain("`#draft-missing`");
      expect(body).toContain("```\n#part-1\n```");
    });

    it("exits 1 when it cannot read a new issue's number, leaving the draft with no issue", () => {
      const file = path.join(packets, "garbled.md");
      const text = renderDraft({ title: "Garbled", sections: good });
      writeFileSync(file, text);
      writeFileSync(path.join(dir, "garble"), "");
      try {
        const r = run("post", file, "--yes");
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("could not read the new issue's number");
        expect(issueOf(file)).toBe(null);
      } finally {
        rmSync(path.join(dir, "garble"));
      }
    });
  });

  describe("a draft's time and cost in its bundle's record", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-cost-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(bin);
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    // A stand-in claude: it answers with one result event, `answer.jsonl`.
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\ncat "${path.join(dir, "answer.jsonl")}"\n`,
      {
        mode: 0o755,
      },
    );
    /** Makes the stand-in claude's session cost `cost` and take `ms`. */
    const answer = (cost, ms) =>
      writeFileSync(
        path.join(dir, "answer.jsonl"),
        `${JSON.stringify({
          type: "result",
          subtype: "success",
          session_id: "s1",
          total_cost_usd: cost,
          duration_ms: ms,
          structured_output: {
            packets: [
              { title: "One", sections: good, reproduced: "fails" },
              { title: "Two", sections: good, reproduced: "fails" },
            ],
            questions: [],
          },
        })}\n`,
      );
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
        timeout: 20_000,
      });
    const draftOf = () => {
      const text = readFileSync(path.join(root, ".factory", "packets", "slow-pages.md"), "utf8");
      const id = readDraft(text).bundle;
      expect(id).toBeTruthy();
      return readBundle(root, String(id))?.draft;
    };

    it("records a draft's session, adds what a revise adds to it, and starts again on draft --force", () => {
      answer(1.25, 120_000);
      const drafted = run("draft", "slow pages", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(draftOf()).toEqual({ cost: 1.25, ms: 120_000 });

      // The resumed session's total carries on from the draft's 1.25.
      answer(1.75, 60_000);
      const revised = run("revise", "slow-pages", "shorter", "--no-ask");
      expect(revised.status, revised.stderr).toBe(0);
      expect(draftOf()).toEqual({ cost: 1.75, ms: 180_000 });

      answer(0.25, 30_000);
      const again = run("draft", "slow pages", "--force", "--no-ask");
      expect(again.status, again.stderr).toBe(0);
      expect(draftOf()).toEqual({ cost: 0.25, ms: 30_000 });
    });
  });

  describe("draft and revise with --post", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-draft-post-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    const packets = path.join(root, ".factory", "packets");
    const calls = path.join(dir, "calls");
    const counter = path.join(dir, "counter");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(bin);
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    // A stand-in claude: it answers with one result event, `answer.jsonl`.
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\ncat "${path.join(dir, "answer.jsonl")}"\n`,
      {
        mode: 0o755,
      },
    );
    // A stand-in gh: it records each call, opens issues numbered from 101, and edits any.
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$@" >> "${calls}"`,
        `if [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; exit 0; fi`,
        `if [ "$1" = label ]; then exit 0; fi`,
        `if [ "$1 $2" = "issue edit" ]; then exit 0; fi`,
        `if [ "$1 $2" = "issue create" ]; then`,
        `  n=$(cat "${counter}" 2>/dev/null || echo 100); n=$((n+1)); echo $n > "${counter}"`,
        `  echo "https://github.com/o/r/issues/$n"; exit 0`,
        "fi",
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    /**
     * Makes the stand-in claude answer with `packets`: by default two, the first's sections
     * `first` and the second blocked by the first as #part-1.
     * @param {Record<string, string>} [first]
     * @param {{ title: string, sections: Record<string, string> }[]} [packets]
     */
    const answer = (
      first = {},
      packets = [
        { title: "One", sections: { ...good, ...first } },
        { title: "Two", sections: { ...good, "Blocked by": "#part-1" } },
      ],
    ) =>
      writeFileSync(
        path.join(dir, "answer.jsonl"),
        `${JSON.stringify({
          type: "result",
          subtype: "success",
          session_id: "s1",
          total_cost_usd: 0.5,
          duration_ms: 1000,
          structured_output: {
            packets: packets.map((p) => ({ ...p, reproduced: "fails" })),
            questions: [],
          },
        })}\n`,
      );
    const run = (...args) => {
      rmSync(calls, { force: true });
      return spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
        timeout: 20_000,
      });
    };
    const ghCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
    const issueOf = (file) => readDraft(readFileSync(file, "utf8")).issue;

    it("drafts two packets as <key>.md and <key>-2.md, each its own bundle, the second naming the first as #draft-<key>", () => {
      answer();
      const drafted = run("draft", "two things", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(drafted.stdout).toContain("the session drafted 2 packets, each its own bundle");
      expect(drafted.stdout).toContain("two-things-2.md\n  Two");
      expect(ghCalls()).toEqual([]);
      const firstText = readFileSync(path.join(packets, "two-things.md"), "utf8");
      const secondText = readFileSync(path.join(packets, "two-things-2.md"), "utf8");
      for (const text of [firstText, secondText]) {
        expect(text.split("\n")[0]).not.toContain("part=");
        expect(text.split("\n")[0]).not.toContain("of=");
      }
      const first = readDraft(firstText);
      const second = readDraft(secondText);
      expect(first.bundle).toBeTruthy();
      expect(second.bundle).toBeTruthy();
      expect(second.bundle).not.toBe(first.bundle);
      expect(readBundle(root, String(second.bundle))).toBeTruthy();
      expect(second.packet["Blocked by"]).toBe("#draft-two-things");
      expect(secondText).not.toContain("#part-");
    });

    it("rewrites a #part-<n> outside code and leaves one inside code as written", () => {
      answer({}, [
        { title: "One", sections: good },
        {
          title: "Two",
          sections: {
            ...good,
            "What happens": "It waits for `#part-1` to land.",
            "Blocked by": "#part-1",
          },
        },
      ]);
      const drafted = run("draft", "code parts", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      const second = readDraft(readFileSync(path.join(packets, "code-parts-2.md"), "utf8"));
      expect(second.packet["Blocked by"]).toBe("#draft-code-parts");
      expect(second.packet["What happens"]).toBe("It waits for `#part-1` to land.");
    });

    it("posts each draft as its own issue, the second naming the first's, then a revise of the first updates only its issue", () => {
      answer();
      const drafted = run("draft", "slow pages", "--no-ask", "--post");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(ghCalls().filter((c) => c.startsWith("issue create"))).toHaveLength(2);
      const first = path.join(packets, "slow-pages.md");
      const second = path.join(packets, "slow-pages-2.md");
      const one = issueOf(first);
      const two = issueOf(second);
      expect(one).toBeGreaterThan(100);
      expect(two).toBeGreaterThan(100);
      expect(one).not.toBe(two);
      const body = readFileSync(path.join(packets, "slow-pages-2.body.md"), "utf8");
      expect(body).toContain(`#${one}`);
      expect(body).not.toContain("#draft-");
      expect(body).not.toContain("#part-");

      answer({}, [{ title: "One", sections: good }]);
      const revised = run("revise", "slow-pages", "shorter", "--no-ask", "--post");
      expect(revised.status, revised.stderr).toBe(0);
      const made = ghCalls();
      expect(made.filter((c) => c.startsWith("issue create"))).toEqual([]);
      expect(made.filter((c) => c.startsWith(`issue edit ${one} `)).length).toBeGreaterThan(0);
      expect(made.filter((c) => c.startsWith(`issue edit ${two} `))).toEqual([]);
      expect(issueOf(first)).toBe(one);
      expect(issueOf(second)).toBe(two);
    });

    it("posts the other drafts and exits 1 when one has an empty required section, keeping it", () => {
      answer({}, [
        { title: "One", sections: { ...good, Scope: "" } },
        { title: "Two", sections: good },
      ]);
      const r = run("draft", "empty scope", "--no-ask", "--post");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('"Scope" empty');
      expect(ghCalls().filter((c) => c.startsWith("issue create"))).toHaveLength(1);
      const first = path.join(packets, "empty-scope.md");
      expect(existsSync(first)).toBe(true);
      expect(issueOf(first)).toBe(null);
      expect(issueOf(path.join(packets, "empty-scope-2.md"))).toBeGreaterThan(100);
    });
  });

  describe("a draft's --effort", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-effort-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    const argv = path.join(dir, "argv.txt");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(bin);
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    // A stand-in claude: it writes its arguments to argv.txt, one a line, and
    // answers with one result event.
    writeFileSync(
      path.join(dir, "answer.jsonl"),
      `${JSON.stringify({
        type: "result",
        subtype: "success",
        session_id: "s1",
        total_cost_usd: 0.1,
        duration_ms: 1000,
        structured_output: {
          packets: [{ title: "One", sections: good, reproduced: "fails" }],
          questions: [],
        },
      })}\n`,
    );
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argv}"\ncat "${path.join(dir, "answer.jsonl")}"\n`,
      { mode: 0o755 },
    );
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
        timeout: 20_000,
      });
    /** The value after `flag` in the stand-in claude's last arguments, or undefined. */
    const passed = (flag) => {
      const args = readFileSync(argv, "utf8").split("\n");
      const i = args.indexOf(flag);
      return i < 0 ? undefined : args[i + 1];
    };

    it("passes --effort through to claude, and none when it is not given", () => {
      const drafted = run("draft", "slow pages", "--effort", "high", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(passed("--effort")).toBe("high");

      const revised = run("revise", "slow-pages", "shorter", "--effort", "low", "--no-ask");
      expect(revised.status, revised.stderr).toBe(0);
      expect(passed("--effort")).toBe("low");

      const plain = run("draft", "slow pages", "--force", "--no-ask");
      expect(plain.status, plain.stderr).toBe(0);
      expect(passed("--effort")).toBeUndefined();
    });

    it("streams the answer of draft and revise sessions", () => {
      const drafted = run("draft", "stream it", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(readFileSync(argv, "utf8").split("\n")).toContain("--include-partial-messages");

      const revised = run("revise", "stream-it", "shorter", "--no-ask");
      expect(revised.status, revised.stderr).toBe(0);
      expect(readFileSync(argv, "utf8").split("\n")).toContain("--include-partial-messages");
    });

    it("runs draft and revise sessions with hooks and project MCP servers turned off", () => {
      const drafted = run("draft", "quiet hooks", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(JSON.parse(String(passed("--settings")))).toMatchObject({
        disableAllHooks: true,
        enableAllProjectMcpServers: false,
      });

      const revised = run("revise", "quiet-hooks", "shorter", "--no-ask");
      expect(revised.status, revised.stderr).toBe(0);
      expect(JSON.parse(String(passed("--settings")))).toMatchObject({
        disableAllHooks: true,
        enableAllProjectMcpServers: false,
      });
    });

    it("tells the session to act on what its searches find, with $10 a round by default", () => {
      const drafted = run("draft", "slow pages", "--force", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      const all = readFileSync(argv, "utf8");
      expect(all).toContain("go back over every file and test your searches turned up");
      expect(all).toContain("shared table");
      expect(all).toContain("is not loosening it");
      expect(all).toContain("git grep -P");
      expect(all).toContain("Never use `\\b`, `\\w` or `\\s` with `git grep -E` or `grep -E`");
      expect(all).toContain("reaches every caller");
      expect(all).toContain("Follow up a hit from a broad search by reading the file at that line");
      expect(passed("--max-budget-usd")).toBe("10");

      const given = run("draft", "slow pages", "--force", "--no-ask", "--budget", "3");
      expect(given.status, given.stderr).toBe(0);
      expect(passed("--max-budget-usd")).toBe("3");
    });
  });

  describe("draft and revise fetch origin main first", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-fetch-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const origin = path.join(dir, "origin.git");
    const root = path.join(dir, "repo");
    const other = path.join(dir, "other");
    const bin = path.join(dir, "bin");
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir };
    const git = (cwd, ...args) => {
      const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout;
    };
    const identify = (cwd) => {
      git(cwd, "config", "user.name", "Test");
      git(cwd, "config", "user.email", "test@example.com");
    };
    mkdirSync(bin);
    git(dir, "init", "--bare", "-b", "main", origin);
    git(dir, "clone", origin, root);
    identify(root);
    git(root, "checkout", "-B", "main");
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    git(root, "add", ".");
    git(root, "commit", "-m", "first");
    git(root, "push", "origin", "main");
    git(dir, "clone", origin, other);
    identify(other);
    for (const n of ["second", "third"]) {
      writeFileSync(path.join(other, `${n}.txt`), `${n}\n`);
      git(other, "add", ".");
      git(other, "commit", "-m", n);
    }
    git(other, "push", "origin", "main");
    // A stand-in claude: it answers with one result event and a one-packet draft.
    writeFileSync(
      path.join(dir, "answer.jsonl"),
      `${JSON.stringify({
        type: "result",
        subtype: "success",
        session_id: "s1",
        total_cost_usd: 0.1,
        duration_ms: 1000,
        structured_output: {
          packets: [{ title: "One", sections: good, reproduced: "fails" }],
          questions: [],
        },
      })}\n`,
    );
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\ncat "${path.join(dir, "answer.jsonl")}"\n`,
      {
        mode: 0o755,
      },
    );
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env,
        timeout: 30_000,
      });
    const draftFile = path.join(root, ".factory", "packets", "a-description.md");

    it("warns that the checkout is behind origin/main, for draft and revise", () => {
      const drafted = run("draft", "a description", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(drafted.stderr).toContain("2 commits behind origin/main");
      expect(drafted.stderr).toContain("git pull");
      expect(existsSync(draftFile)).toBe(true);

      const revised = run("revise", "a-description", "a comment", "--no-ask");
      expect(revised.status, revised.stderr).toBe(0);
      expect(revised.stderr).toContain("2 commits behind origin/main");
    });

    it("says nothing about origin once the checkout is up to date", () => {
      git(root, "pull", "--ff-only", "origin", "main");
      const drafted = run("draft", "a description", "--force", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(drafted.stderr).not.toContain("behind");
      expect(drafted.stderr).not.toContain("could not fetch");
    });

    it("warns and goes on when origin main cannot be fetched", () => {
      git(root, "remote", "set-url", "origin", path.join(dir, "missing.git"));
      rmSync(draftFile);
      const drafted = run("draft", "a description", "--no-ask");
      expect(drafted.status, drafted.stderr).toBe(0);
      expect(drafted.stderr).toContain("could not fetch origin main");
      expect(existsSync(draftFile)).toBe(true);
    });
  });
});

describe("local images", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
  const GIF = Buffer.from("GIF89a\x01\x00", "latin1");
  const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
  const root = mkdtempSync(path.join(tmpdir(), "packet-images-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  let n = 0;
  const freshDir = () => path.join(root, `dir-${++n}`);

  it("puts an idea's or a draft's images next to its file", () => {
    expect(imagesDirFor("/r/.factory/ideas/add-a-dark-mode.md")).toBe(
      "/r/.factory/ideas/add-a-dark-mode.images",
    );
    expect(imagesDirFor("/r/.factory/packets/12.md")).toBe("/r/.factory/packets/12.images");
  });

  it("lists the image files in a directory, sorted, and nothing for a missing one", () => {
    const dir = freshDir();
    expect(listLocalImages(dir)).toEqual([]);
    mkdirSync(dir);
    for (const name of ["image-10.png", "image-2.jpg", "image-1.gif", "b.webp", "a.jpeg"])
      writeFileSync(path.join(dir, name), PNG);
    writeFileSync(path.join(dir, ".zymase-bundle"), "x\n");
    writeFileSync(path.join(dir, "notes.txt"), "x");
    mkdirSync(path.join(dir, "sub.png"));
    expect(listLocalImages(dir)).toEqual(
      ["a.jpeg", "b.webp", "image-1.gif", "image-2.jpg", "image-10.png"].map((f) =>
        path.join(dir, f),
      ),
    );
  });

  it("adds PNG, JPEG, GIF and WebP images as image-<n>.<ext>, by their bytes", () => {
    const dir = freshDir();
    expect(addLocalImage(dir, "shot.png", PNG)).toBe(path.join(dir, "image-1.png"));
    expect(addLocalImage(dir, "photo.jpeg", JPEG)).toBe(path.join(dir, "image-2.jpg"));
    expect(addLocalImage(dir, "anim.gif", GIF)).toBe(path.join(dir, "image-3.gif"));
    expect(addLocalImage(dir, "pic", WEBP)).toBe(path.join(dir, "image-4.webp"));
    // named by its bytes, not its extension
    expect(addLocalImage(dir, "really-a-png.jpg", PNG)).toBe(path.join(dir, "image-5.png"));
    expect(readdirSync(dir).sort()).toEqual([
      "image-1.png",
      "image-2.jpg",
      "image-3.gif",
      "image-4.webp",
      "image-5.png",
    ]);
  });

  it("does not reuse a removed image's number", () => {
    const dir = freshDir();
    addLocalImage(dir, "a.png", PNG);
    addLocalImage(dir, "b.png", PNG);
    removeLocalImage(dir, "image-1.png");
    expect(addLocalImage(dir, "c.png", PNG)).toBe(path.join(dir, "image-3.png"));
  });

  it("refuses a file that is not an image of an allowed type, even named .png", () => {
    const dir = freshDir();
    expect(() => addLocalImage(dir, "notes.png", Buffer.from("just some text"))).toThrow(
      /not a PNG, JPEG, GIF or WebP image/,
    );
    expect(listLocalImages(dir)).toEqual([]);
  });

  it("refuses an image over 10 MB", () => {
    const dir = freshDir();
    const big = Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]);
    expect(() => addLocalImage(dir, "big.png", big)).toThrow(/larger than 10 MB/);
    expect(listLocalImages(dir)).toEqual([]);
  });

  it("refuses an 11th image", () => {
    const dir = freshDir();
    for (let i = 0; i < 10; i++) addLocalImage(dir, `${i}.png`, PNG);
    expect(() => addLocalImage(dir, "eleventh.png", PNG)).toThrow(/already 10 images/);
    expect(listLocalImages(dir)).toHaveLength(10);
  });

  it("removes one image, and refuses a name that is not image-<n>.<ext>", () => {
    const dir = freshDir();
    addLocalImage(dir, "a.png", PNG);
    writeFileSync(path.join(root, "x.png"), PNG);
    expect(() => removeLocalImage(dir, "../x.png")).toThrow(/not an image file name/);
    expect(existsSync(path.join(root, "x.png"))).toBe(true);
    expect(() => removeLocalImage(dir, "image-1.png/../../x.png")).toThrow(
      /not an image file name/,
    );
    expect(() => removeLocalImage(dir, "image-9.png")).toThrow(/no image image-9.png/);
    removeLocalImage(dir, "image-1.png");
    expect(listLocalImages(dir)).toEqual([]);
  });

  it("copies an idea's images beside its draft, emptying the draft's directory first", () => {
    const from = freshDir();
    const to = freshDir();
    addLocalImage(from, "a.png", PNG);
    addLocalImage(from, "b.jpg", JPEG);
    mkdirSync(to);
    writeFileSync(path.join(to, "image-7.png"), PNG);
    expect(copyLocalImages(from, to)).toEqual({
      files: [path.join(to, "image-1.png"), path.join(to, "image-2.jpg")],
      skipped: [],
    });
    expect(readdirSync(to).sort()).toEqual(["image-1.png", "image-2.jpg"]);
    // no idea images: the stale directory goes
    expect(copyLocalImages(freshDir(), to)).toEqual({ files: [], skipped: [] });
    expect(existsSync(to)).toBe(false);
  });

  it("allows local images except on a draft of a GitHub issue", () => {
    expect(localImagesAllowed("/r/.factory/packets/12.md")).toBe(false);
    expect(localImagesAllowed("/r/.factory/packets/12-2.md")).toBe(false);
    expect(localImagesAllowed("12.md")).toBe(false);
    expect(localImagesAllowed("/r/.factory/packets/add-a-dark-mode.md")).toBe(true);
    expect(localImagesAllowed("/r/.factory/ideas/add-a-dark-mode.md")).toBe(true);
  });
});

describe("check against the repository's issue template", () => {
  const script = path.join(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    "bin",
    "zymase.mjs",
  );
  /** @type {string[]} */
  const dirs = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  /**
   * Runs `zymase check a.md` on a complete draft in a temp pnpm checkout whose
   * issue template is `template`, or which has none when it is null.
   * @param {string | null} template
   */
  const checkWith = (template) => {
    const dir = mkdtempSync(path.join(tmpdir(), "packet-template-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, ".git"), { recursive: true });
    writeFileSync(path.join(dir, "package.json"), '{ "packageManager": "pnpm@9.0.0" }\n');
    if (template !== null) {
      mkdirSync(path.join(dir, ".github", "ISSUE_TEMPLATE"), { recursive: true });
      writeFileSync(path.join(dir, ".github", "ISSUE_TEMPLATE", "factory.yml"), template);
    }
    writeFileSync(path.join(dir, "a.md"), renderDraft({ title: "One", sections: good }));
    return spawnSync(process.execPath, [script, "check", "a.md"], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: "" },
      timeout: 10_000,
    });
  };
  const fields = () => issueTemplate().split("  - type: textarea");
  const warningsIn = (/** @type {string} */ stdout) =>
    stdout.split("\n").filter((line) => line.includes("issue template"));

  it("warns, naming Validation, when the template lacks it, and exits 0", () => {
    const template = fields()
      .filter((field) => !/label: Validation$/m.test(field))
      .join("  - type: textarea");
    const r = checkWith(template);
    expect(r.status).toBe(0);
    const warnings = warningsIn(r.stdout);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^! /);
    expect(warnings[0]).toContain("Validation");
    expect(warnings[0]).toContain("zymase init --force");
  });

  it("warns, naming Found by, when the template has it not required", () => {
    const template = fields()
      .map((field) =>
        /label: Found by$/m.test(field)
          ? field.replace("    validations:\n      required: true\n", "")
          : field,
      )
      .join("  - type: textarea");
    expect(template).not.toBe(issueTemplate());
    const r = checkWith(template);
    expect(r.status).toBe(0);
    const warnings = warningsIn(r.stdout);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Found by");
    expect(warnings[0]).toContain("zymase init --force");
  });

  it("says the type check could not run when git cannot, and still passes a complete packet", () => {
    const r = checkWith(issueTemplate());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("✓ the packet is complete");
    const notes = r.stdout.split("\n").filter((line) => line.startsWith("! could not type-check"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("the rest of check stands");
  });

  it("warns that zymase init writes the template when there is none, and exits 0", () => {
    const r = checkWith(null);
    expect(r.status).toBe(0);
    const warnings = warningsIn(r.stdout);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^! /);
    expect(warnings[0]).toContain("no factory issue template");
    expect(warnings[0]).toContain("zymase init");
  });

  it("gives no template warning when the template is issueTemplate()", () => {
    const r = checkWith(issueTemplate());
    expect(r.status).toBe(0);
    expect(warningsIn(r.stdout)).toEqual([]);
    expect(r.stdout).toContain("✓ the packet is complete");
  });
});

describe("gh calls", () => {
  it("ghIn runs gh without blocking the event loop", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-gh-"));
    writeFileSync(path.join(dir, "gh"), "#!/bin/sh\nsleep 1\necho ok\n", { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${before}`;
    try {
      let fired = false;
      setTimeout(() => {
        fired = true;
      }, 10);
      const pending = ghIn(dir)("repo", "view");
      expect(pending).toBeInstanceOf(Promise);
      const firedBeforeResolve = await pending.then((out) => {
        expect(out).toBe("ok\n");
        return fired;
      });
      expect(firedBeforeResolve).toBe(true);
    } finally {
      process.env.PATH = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
