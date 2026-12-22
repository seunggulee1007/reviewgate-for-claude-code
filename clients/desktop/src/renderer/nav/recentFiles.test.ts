// §65.9 on Windows — Recent Files: per project, newest first, no duplicates, at most 20, a broken store reads as empty.
import { describe, expect, it } from "vitest";
import { forgetRecentFile, loadRecentFiles, rememberRecentFile, RECENT_FILES_MAX, withRecentFile } from "./recentFiles";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("recent files (§65.9)", () => {
  it("keeps the newest first per project, each path once, at most 20", () => {
    const s = memory();
    rememberRecentFile("p1", "a.ts", s);
    rememberRecentFile("p1", "b.ts", s);
    rememberRecentFile("p1", "a.ts", s);
    rememberRecentFile("p2", "c.ts", s);
    expect(loadRecentFiles("p1", s)).toEqual(["a.ts", "b.ts"]);
    expect(loadRecentFiles("p2", s)).toEqual(["c.ts"]);
    let list: string[] = [];
    for (let i = 0; i < 30; i++) list = withRecentFile(list, `f${i}`);
    expect(list).toHaveLength(RECENT_FILES_MAX);
    expect(list[0]).toBe("f29");
  });

  it("no project or a broken value: nothing", () => {
    const s = memory();
    s.setItem("rg.recentFiles.p", "{not json");
    expect(loadRecentFiles("p", s)).toEqual([]);
    s.setItem("rg.recentFiles.p", JSON.stringify(["ok", 3, ""]));
    expect(loadRecentFiles("p", s)).toEqual(["ok"]);
    expect(loadRecentFiles(null, s)).toEqual([]);
    rememberRecentFile(null, "x", s);
    expect(s.m.size).toBe(1);
  });

  it("a file gone when it opened is taken out, the rest kept in order", () => {
    const s = memory();
    for (const f of ["a.ts", "b.ts", "c.ts"]) rememberRecentFile("p", f, s);
    forgetRecentFile("p", "b.ts", s);
    forgetRecentFile("p", "never.ts", s);
    expect(loadRecentFiles("p", s)).toEqual(["c.ts", "a.ts"]);
  });
});
