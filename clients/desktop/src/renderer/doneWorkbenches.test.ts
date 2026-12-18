import { describe, expect, it } from "vitest";
import { autoRemovable, doneItemsOf, doneReasonText, doneTickable, doneTickedByDefault, doneWarnings, removeForce, type WorkbenchDone } from "./doneWorkbenches";

// MARK: task-rules — docs/PROTOCOL.md §75.5 on Windows: why a workbench is finished, what removing it would lose, which rows of
// "끝난 워크벤치 정리" are ticked and which ones the automatic clean-up may remove.

describe("finished workbenches (§75.5)", () => {
  const done = (over: Partial<WorkbenchDone> = {}): WorkbenchDone => ({ path: "/work/acme-wt/a", branch: "feature/a", reason: "merged", dirty: false, unpushed: 0, locked: false, ...over });
  const same = (a: string, b: string) => a === b;

  it("reads the reply leniently", () => {
    expect(doneItemsOf({ items: [{ path: "/p", branch: "b", reason: "pr_merged", pr: 12, dirty: 1, unpushed: 2.5, locked: false }, { path: "/q", reason: "later" }, null] })).toEqual([{ path: "/p", branch: "b", reason: "pr_merged", pr: 12, dirty: false, unpushed: 2, locked: false }]);
    expect(doneItemsOf({ items: [{ path: "/p", branch: "b", reason: "gone", head: "abc123" }, { path: "/q", branch: "c", reason: "gone", head: 7 }] }).map((i) => i.head)).toEqual(["abc123", undefined]);
    expect(doneItemsOf(null)).toEqual([]);
  });

  it("says why and what would be lost", () => {
    expect(doneReasonText({ reason: "pr_merged", pr: 123 })).toBe("PR #123 merged");
    expect(doneReasonText({ reason: "merged" })).toBe("Merged into the base branch");
    expect(doneReasonText({ reason: "gone" })).toBe("Remote branch deleted");
    expect(doneWarnings(done({ dirty: true, unpushed: 2, locked: true }))).toEqual(["Has uncommitted changes", "2 commits not pushed", "Open in another window"]);
  });

  it("ticks rows without warnings; a locked row cannot be ticked; the automatic clean-up takes only clean rows not open here", () => {
    expect(doneTickedByDefault(done())).toBe(true);
    expect(doneTickedByDefault(done({ unpushed: 1 }))).toBe(false);
    expect(doneTickable(done({ dirty: true }))).toBe(true);
    expect(doneTickable(done({ locked: true }))).toBe(false);
    expect(autoRemovable(done(), null, same)).toBe(true);
    expect(autoRemovable(done({ dirty: true }), null, same)).toBe(false);
    expect(autoRemovable(done({ locked: true }), null, same)).toBe(false);
    expect(autoRemovable(done(), "/work/acme-wt/a", same)).toBe(false);
    expect(removeForce(done({ unpushed: 3 }))).toBe(true);
    expect(removeForce(done())).toBe(false);
  });
});
