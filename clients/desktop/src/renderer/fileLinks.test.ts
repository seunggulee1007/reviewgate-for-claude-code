/**
 * §81.3: links keep your place — the lines a chip opens at (`FileUse.lines` / `usedAt`, trusted only as long as `names`)
 * and the diff row a link lands on (the line, else the first shown after it; a turn-summary row: the first change).
 */
import { describe, expect, it } from "vitest";
import type { DiffLine, FileDiff } from "@reviewgate/engine";
import { linkLines, revealRow } from "./fileLinks";

describe("the lines a chip opens at", () => {
  it("takes `lines` / `usedAt` as long as `names`, whole lines from 1", () => {
    expect(linkLines({ names: ["findPending", "findAll"], lines: [42, 60] }, "lines")).toEqual([42, 60]);
    expect(linkLines({ names: ["findPending"], usedAt: [17] }, "usedAt")).toEqual([17]);
  });

  it("ignores them from an older engine, of another length, or with a line that is not one", () => {
    expect(linkLines({ names: ["a"] }, "lines")).toBeNull();
    expect(linkLines({ names: ["a", "b"], lines: [3] }, "lines")).toBeNull();
    expect(linkLines({ names: ["a"], lines: [0] }, "lines")).toBeNull();
    expect(linkLines({ names: ["a"], lines: [2.5] }, "lines")).toBeNull();
    expect(linkLines({ names: ["a"], lines: ["3" as never] }, "lines")).toBeNull();
    expect(linkLines({ names: [], lines: [] }, "lines")).toBeNull();
    expect(linkLines({ names: ["a"], lines: [3] }, "usedAt")).toBeNull();
  });
});

describe("the row a link lands on", () => {
  // two hunks: new lines 10–13 (11 added, old 11 removed) and 40–42 (41 added)
  const row = (id: number, kind: DiffLine["kind"], oldNo: number | null, newNo: number | null): DiffLine => ({ id, kind, oldNo, newNo, text: `l${id}` });
  const diff: FileDiff = {
    oldPath: "src/Cart.java",
    newPath: "src/Cart.java",
    isBinary: false,
    hunks: [
      { id: 0, header: "@@ -10,3 +10,3 @@", lines: [row(0, "hunkHeader", null, null), row(1, "context", 10, 10), row(2, "del", 11, null), row(3, "add", null, 11), row(4, "context", 12, 12)] },
      { id: 1, header: "@@ -39,2 +40,3 @@", lines: [row(5, "hunkHeader", null, null), row(6, "context", 39, 40), row(7, "add", null, 41), row(8, "context", 40, 42)] },
    ],
  };

  it("the line exactly, as a definition lands — nothing when the diff does not show it", () => {
    expect(revealRow(diff, { line: 41 })?.id).toBe(7);
    expect(revealRow(diff, { line: 30 })).toBeUndefined();
  });

  it("near: the line, else the first shown line after it, else the last one before it", () => {
    expect(revealRow(diff, { line: 12, mode: "near" })?.id).toBe(4);
    expect(revealRow(diff, { line: 30, mode: "near" })?.id).toBe(6);
    expect(revealRow(diff, { line: 1, mode: "near" })?.id).toBe(1);
    expect(revealRow(diff, { line: 900, mode: "near" })?.id).toBe(8);
  });

  it("first: the first added or removed line; a file with no new side (deleted) lands on its first change too", () => {
    expect(revealRow(diff, { line: 1, mode: "first" })?.id).toBe(2);
    const deleted: FileDiff = { ...diff, hunks: [{ id: 0, header: "@@ -1,2 +0,0 @@", lines: [row(0, "hunkHeader", null, null), row(1, "del", 1, null), row(2, "del", 2, null)] }] };
    expect(revealRow(deleted, { line: 5, mode: "near" })?.id).toBe(1);
    expect(revealRow(deleted, { line: 5, mode: "first" })?.id).toBe(1);
    expect(revealRow({ ...diff, hunks: [] }, { line: 5, mode: "near" })).toBeUndefined();
  });

  it("first: past an import-only or whitespace-only part (§81.2 folds it) when another part changes; else that part", () => {
    const imports = { id: 0, header: "@@ -1,2 +1,2 @@", mechanical: "import" as const, lines: [row(10, "hunkHeader", null, null), row(11, "del", 1, null), row(12, "add", null, 1), row(13, "context", 2, 2)] };
    const code = { ...diff.hunks[1]!, id: 1 };
    expect(revealRow({ ...diff, hunks: [imports, code] }, { line: 1, mode: "first" })?.id).toBe(7);
    expect(revealRow({ ...diff, hunks: [imports] }, { line: 1, mode: "first" })?.id).toBe(11);
  });
});
