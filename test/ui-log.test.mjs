// @ts-check
import { describe, expect, it } from "vitest";
import { detailText, logUrl, timeLabel } from "../ui/src/log.mjs";
import { dateTime } from "../ui/src/time.mjs";

describe("logUrl", () => {
  it("asks for every entry with no filters", () => {
    expect(logUrl()).toBe("/api/log");
    expect(logUrl({ action: " ", bundle: "" })).toBe("/api/log");
  });

  it("adds the action and bundle filters, trimmed and escaped", () => {
    expect(logUrl({ action: "posted" })).toBe("/api/log?action=posted");
    expect(logUrl({ action: " idea ", bundle: "0f3a-9c1e" })).toBe(
      "/api/log?action=idea&bundle=0f3a-9c1e",
    );
    expect(logUrl({ bundle: "a&b" })).toBe("/api/log?bundle=a%26b");
  });
});

describe("timeLabel", () => {
  const time = "2026-12-04T10:00:00.000Z";

  it("shows the local date and time, with the ISO time as its tooltip", () => {
    expect(timeLabel({ time, details: null })).toEqual({
      text: dateTime(Date.parse(time)),
      title: time,
    });
  });

  it("marks an approximate time with a leading ~ and says why", () => {
    const label = timeLabel({ time, details: { approximate: true } });
    expect(label.text).toBe(`~${dateTime(Date.parse(time))}`);
    expect(label.title).toMatch(/approximate/i);
    expect(timeLabel({ time, details: { approximate: false } }).text).toBe(
      dateTime(Date.parse(time)),
    );
  });

  it("shows an unreadable time as given", () => {
    expect(timeLabel({ time: "soon", details: null }).text).toBe("soon");
  });
});

describe("detailText", () => {
  it("lists the details compactly, leaving out approximate", () => {
    expect(
      detailText({
        details: { file: ".factory/ideas/x.md", code: 0, approximate: true, parts: [1, 2] },
      }),
    ).toBe("file: .factory/ideas/x.md · code: 0 · parts: [1,2]");
  });

  it("is empty with no details", () => {
    expect(detailText({ details: null })).toBe("");
    expect(detailText({ details: { approximate: true } })).toBe("");
  });
});
