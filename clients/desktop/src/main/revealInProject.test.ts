// §84 "탐색기에서 보기" from the folder tree: main shows only a path inside the window's project, resolved by itself.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { revealTarget } from "./revealInProject";

const sameFs = { realpath: (p: string) => p };

describe("Show in Explorer from the folder tree (§84)", () => {
  it("joins the project root and the repo-relative path; '' is the project folder; a name may start with two dots", () => {
    expect(revealTarget("C:\\Users\\dev\\acme", "src/main", sameFs)).toEqual({ path: "C:\\Users\\dev\\acme\\src\\main" });
    expect(revealTarget("/work/acme", "src/a.ts", sameFs)).toEqual({ path: "/work/acme/src/a.ts" });
    expect(revealTarget("/work/acme", "", sameFs)).toEqual({ path: "/work/acme" });
    expect(revealTarget("/work/acme", "..foo", sameFs)).toEqual({ path: "/work/acme/..foo" });
    expect(revealTarget("C:\\Users\\dev\\acme", "..foo", sameFs)).toEqual({ path: "C:\\Users\\dev\\acme\\..foo" });
  });

  it("refuses what is not a plain path inside the project, and anything without a project", () => {
    for (const bad of ["../x", "/etc/passwd", "C:\\Windows", "C:/Windows", "src\\..\\x", "a//b", "a\0b"]) expect(revealTarget("/work/acme", bad, sameFs), bad).toEqual({ refused: "outside_project" });
    expect(revealTarget("/work/acme", 3, sameFs)).toEqual({ refused: "bad_request" });
    expect(revealTarget(null, "src", sameFs)).toEqual({ refused: "no_project" });
  });

  const dir = mkdtempSync(join(tmpdir(), "rg-reveal-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("on disk: a file or folder inside the project's real path; a missing one or a symlink out is refused", () => {
    const root = join(dir, "proj");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "x\n");
    writeFileSync(join(dir, "outside.txt"), "x");
    symlinkSync(join(dir, "outside.txt"), join(root, "link.txt"));
    expect(revealTarget(root, "src/a.ts")).toEqual({ path: join(root, "src", "a.ts") });
    expect(revealTarget(root, "src")).toEqual({ path: join(root, "src") });
    expect(revealTarget(root, "missing.ts")).toEqual({ refused: "not_found" });
    expect(revealTarget(root, "link.txt")).toEqual({ refused: "outside_project" });
  });
});
