// §84 on Windows: the folder tree's pure state — opening folders, what a treeVersion change asks again, folders that are gone,
// the review's marks rolled up to the folders, the keys, and when the column steps aside for the review.
import { describe, expect, it } from "vitest";
import type { DirEntry } from "@reviewgate/engine";
import {
  absolutePathOf,
  ancestorsOf,
  applyListing,
  changeMarks,
  cleanExpanded,
  collapseAll,
  dropFolder,
  emptyTree,
  foldersToLoad,
  isStaleListing,
  markFailed,
  marksKey,
  measuredView,
  nextAutoHide,
  refusalEffect,
  relativePathOf,
  reveal,
  rowWindow,
  scrollToShow,
  setExpanded,
  startRefresh,
  toggleWith,
  treeCrowds,
  treeKeyAction,
  versionChanged,
  visibleRows,
  type TreeState,
} from "./treeModel";

const dir = (name: string): DirEntry => ({ name, kind: "dir" });
const file = (name: string): DirEntry => ({ name, kind: "file" });
const listing = (path: string, entries: DirEntry[], extra: { truncated?: boolean; total?: number; treeVersion?: number } = {}) => ({
  path,
  entries,
  truncated: extra.truncated ?? false,
  total: extra.total ?? entries.length,
  treeVersion: extra.treeVersion ?? 1,
});
const NO_MARKS = changeMarks([]);

/** root: src/ docs/ README.md; src: main/ app.ts; src/main: Svc.java */
function loaded(expanded: string[] = ["src"]): TreeState {
  let s = emptyTree(expanded);
  s = applyListing(s, listing("", [dir("docs"), dir("src"), file("README.md")]));
  s = applyListing(s, listing("src", [dir("main"), file("app.ts")]));
  return s;
}

describe("opening folders", () => {
  it("loads the root first, then each open folder on screen that has no listing", () => {
    expect(foldersToLoad(emptyTree())).toEqual([""]);
    const s = applyListing(emptyTree(["src", "src/main", "docs/api"]), listing("", [dir("src"), dir("docs")]));
    // docs/api is open, but docs is not: it waits until docs opens
    expect(foldersToLoad(s)).toEqual(["src", "src/main"]);
    expect(foldersToLoad(setExpanded(s, "docs", true))).toEqual(["src", "src/main", "docs/api", "docs"]);
  });

  it("does not ask twice for a folder on its way or failed (the retry asks)", () => {
    let s = emptyTree(["src"]);
    s = applyListing(s, listing("", [dir("src")]));
    s = { ...s, status: { src: { kind: "loading" } } };
    expect(foldersToLoad(s)).toEqual([]);
    expect(foldersToLoad(markFailed(s, "src", "git failed"))).toEqual([]);
  });

  it("lists rows depth-first, folders before files as the engine sorts them", () => {
    const rows = visibleRows(loaded(), NO_MARKS);
    expect(rows.map((r) => `${r.depth}:${r.kind}:${r.key}`)).toEqual(["0:dir:docs", "0:dir:src", "1:dir:src/main", "1:file:src/app.ts", "0:file:README.md"]);
    expect(rows.find((r) => r.key === "src")).toMatchObject({ expanded: true });
  });

  it("shows a loading row under an open folder still being read, and a failed one with its message", () => {
    let s = loaded(["src", "src/main"]);
    s = { ...s, status: { "src/main": { kind: "loading" } } };
    expect(visibleRows(s, NO_MARKS).map((r) => r.key)).toContain("status:src/main");
    s = markFailed(s, "src/main", "list_dir timed out");
    const row = visibleRows(s, NO_MARKS).find((r) => r.key === "status:src/main");
    expect(row).toMatchObject({ kind: "status", depth: 2, load: { kind: "failed", message: "list_dir timed out" } });
  });

  it("ends a truncated folder with its 'N more' row", () => {
    const s = applyListing(emptyTree(), listing("", [file("a"), file("b")], { truncated: true, total: 5002 }));
    expect(visibleRows(s, NO_MARKS).at(-1)).toMatchObject({ kind: "more", count: 5000, depth: 0 });
  });

  it("collapses a folder and everything open below it; the root's collapse empties the open list", () => {
    const s = loaded(["src", "src/main", "src/main/java", "docs"]);
    expect(collapseAll(s, "src").expanded).toEqual(["docs"]);
    expect(collapseAll(s).expanded).toEqual([]);
  });

  it("reveals a file: every folder above it opens and it is selected", () => {
    const s = reveal(loaded([]), "src/main/java/Svc.java");
    expect(s.expanded).toEqual(["src", "src/main", "src/main/java"]);
    expect(s.selected).toBe("src/main/java/Svc.java");
    expect(ancestorsOf("README.md")).toEqual([]);
  });

  it("keeps only plausible remembered folders", () => {
    expect(cleanExpanded(["src", "", "/abs", "a/../b", "a//b", "src", 3, "docs/api"])).toEqual(["src", "docs/api"]);
    expect(cleanExpanded("src")).toEqual([]);
  });
});

describe("refresh on treeVersion (§84.2)", () => {
  it("asks for any different value — also a lower one after the engine restarted — but not for the first one seen", () => {
    expect(versionChanged(null, 4)).toBe(false);
    expect(versionChanged(4, 4)).toBe(false);
    expect(versionChanged(4, 5)).toBe(true);
    expect(versionChanged(9, 1)).toBe(true);
    expect(versionChanged(4, undefined)).toBe(false);
  });

  it("asks again for the root and every open folder on screen, keeping what is shown meanwhile", () => {
    let s = loaded(["src", "docs/api"]);
    s = applyListing(s, listing("docs/api", [file("x.md")]));
    const { state, paths } = startRefresh(s);
    expect(paths).toEqual(["", "src"]);
    // the listings stay on screen while they come again; the hidden open folder's listing is dropped (asked when shown)
    expect(Object.keys(state.dirs).sort()).toEqual(["", "src"]);
    expect(state.status).toEqual({});
    expect(state.expanded).toEqual(["src", "docs/api"]);
  });

  it("asks a failed folder again with the refresh", () => {
    const s = markFailed(applyListing(emptyTree(["src"]), listing("", [dir("src")])), "src", "boom");
    const { state, paths } = startRefresh(s);
    expect(paths).toEqual(["", "src"]);
    expect(state.status.src).toEqual({ kind: "loading" });
  });

  it("calls a listing read at another version than the state's stale — an older one, or one from before an engine restart", () => {
    expect(isStaleListing(3, 4)).toBe(true);
    expect(isStaleListing(4, 4)).toBe(false);
    expect(isStaleListing(1_765_000_000_123, 1_766_000_000_456)).toBe(true);
    expect(isStaleListing(1_766_000_000_460, 1_765_000_000_123)).toBe(true);
    expect(isStaleListing(5, null)).toBe(false);
  });
});

describe("dropping folders (not_a_folder)", () => {
  it("drops the folder, everything below it and its row in the parent; the selection moves up", () => {
    let s = loaded(["src", "src/main"]);
    s = applyListing(s, listing("src/main", [file("Svc.java")]));
    s = { ...s, selected: "src/main/Svc.java" };
    const d = dropFolder(s, "src/main");
    expect(Object.keys(d.dirs).sort()).toEqual(["", "src"]);
    expect(d.expanded).toEqual(["src"]);
    expect(d.dirs.src!.entries.map((e) => e.name)).toEqual(["app.ts"]);
    expect(d.selected).toBe("src");
    expect(visibleRows(d, NO_MARKS).map((r) => r.key)).toEqual(["docs", "src", "src/app.ts", "README.md"]);
  });

  it("maps refusals: gone → drop, old engine → unsupported, the rest a retry", () => {
    expect(refusalEffect("not_a_folder")).toBe("drop");
    expect(refusalEffect("unknown_command")).toBe("unsupported");
    expect(refusalEffect("no_project")).toBe("no_project");
    expect(refusalEffect("list_dir_failed")).toBe("failed");
    expect(refusalEffect("invalid_path")).toBe("failed");
  });
});

describe("changed-file marks", () => {
  const marks = changeMarks([
    { path: "src/main/Svc.java", status: "M" },
    { path: "src/new.ts", status: "A", savedInApp: false },
    { path: "src/old.ts", status: "D" },
    { path: "README.md", status: "M", savedInApp: true },
  ]);

  it("rolls a file's change up to a dot on every folder above it", () => {
    expect([...marks.folders].sort()).toEqual([["src", 3], ["src/main", 1]]);
    const rows = visibleRows(loaded(["src"]), marks);
    expect(rows.find((r) => r.key === "src")).toMatchObject({ dot: 3 });
    expect(rows.find((r) => r.key === "src/main")).toMatchObject({ dot: 1 });
    expect(rows.find((r) => r.key === "docs")).toMatchObject({ dot: 0 });
  });

  it("marks files M / A / D and keeps savedInApp; a deleted file shows among its folder's files by name", () => {
    const rows = visibleRows(loaded(["src"]), marks);
    expect(rows.map((r) => r.key)).toEqual(["docs", "src", "src/main", "src/app.ts", "src/old.ts", "README.md"]);
    expect(rows.find((r) => r.key === "src/old.ts")).toMatchObject({ kind: "file", deleted: true, mark: { status: "D" } });
    expect(rows.find((r) => r.key === "README.md")).toMatchObject({ mark: { status: "M", savedInApp: true } });
    expect(rows.find((r) => r.key === "src/app.ts")).toMatchObject({ mark: null });
  });

  it("shows the review list's letter — the change since an accept — and no mark for a rejected file (§84.4)", () => {
    const m = changeMarks([
      { path: "src/renamed.ts", status: "R" },
      { path: "src/again.ts", status: "A", state: "accepted", acceptedBase: { status: "M" } },
      { path: "src/undone.ts", status: "M", state: "rejected" },
    ]);
    expect(m.files.get("src/renamed.ts")?.status).toBe("R");
    expect(m.files.get("src/again.ts")?.status).toBe("M");
    expect(m.files.has("src/undone.ts")).toBe(false);
    expect(m.folders.get("src")).toBe(2);
  });
});

describe("keyboard", () => {
  const rows = visibleRows(loaded(["src"]), NO_MARKS); // docs, src, src/main, src/app.ts, README.md
  const idx = (key: string) => rows.findIndex((r) => r.key === key);

  it("PageUp / PageDown move by a page of rows, stop at the ends, and a page is at least one row", () => {
    expect(treeKeyAction(rows, 0, "PageDown", 2)).toEqual({ kind: "select", key: "src/main" });
    expect(treeKeyAction(rows, 3, "PageDown", 4)).toEqual({ kind: "select", key: "README.md" });
    expect(treeKeyAction(rows, 4, "PageDown", 2)).toBeNull();
    expect(treeKeyAction(rows, 4, "PageUp", 2)).toEqual({ kind: "select", key: "src/main" });
    expect(treeKeyAction(rows, 1, "PageUp", 4)).toEqual({ kind: "select", key: "docs" });
    expect(treeKeyAction(rows, 0, "PageUp", 2)).toBeNull();
    expect(treeKeyAction(rows, 1, "PageDown", 0)).toEqual({ kind: "select", key: "src/main" });
    expect(treeKeyAction(rows, -1, "PageDown", 2)).toEqual({ kind: "select", key: "docs" });
    expect(treeKeyAction(rows, -1, "PageUp", 2)).toEqual({ kind: "select", key: "README.md" });
  });

  it("↑ ↓ Home End move the selection; nothing selected starts at the top (↑ / End at the bottom)", () => {
    expect(treeKeyAction(rows, idx("src"), "ArrowDown")).toEqual({ kind: "select", key: "src/main" });
    expect(treeKeyAction(rows, idx("src"), "ArrowUp")).toEqual({ kind: "select", key: "docs" });
    expect(treeKeyAction(rows, idx("README.md"), "ArrowDown")).toBeNull();
    expect(treeKeyAction(rows, 2, "Home")).toEqual({ kind: "select", key: "docs" });
    expect(treeKeyAction(rows, 2, "End")).toEqual({ kind: "select", key: "README.md" });
    expect(treeKeyAction(rows, -1, "ArrowDown")).toEqual({ kind: "select", key: "docs" });
    expect(treeKeyAction(rows, -1, "ArrowUp")).toEqual({ kind: "select", key: "README.md" });
  });

  it("→ opens a closed folder, then goes to its first child; ← closes an open folder, else goes to the parent", () => {
    expect(treeKeyAction(rows, idx("docs"), "ArrowRight")).toEqual({ kind: "expand", path: "docs" });
    expect(treeKeyAction(rows, idx("src"), "ArrowRight")).toEqual({ kind: "select", key: "src/main" });
    expect(treeKeyAction(rows, idx("src/app.ts"), "ArrowRight")).toBeNull();
    expect(treeKeyAction(rows, idx("src"), "ArrowLeft")).toEqual({ kind: "collapse", path: "src" });
    expect(treeKeyAction(rows, idx("src/app.ts"), "ArrowLeft")).toEqual({ kind: "select", key: "src" });
    expect(treeKeyAction(rows, idx("README.md"), "ArrowLeft")).toBeNull();
  });

  it("Enter opens a file and toggles a folder; the 'more' row goes to Go to File, a failed row retries", () => {
    expect(treeKeyAction(rows, idx("src/app.ts"), "Enter")).toEqual({ kind: "open", path: "src/app.ts" });
    expect(treeKeyAction(rows, idx("docs"), "Enter")).toEqual({ kind: "toggle", path: "docs" });
    const more = visibleRows(applyListing(emptyTree(), listing("", [file("a")], { truncated: true, total: 9 })), NO_MARKS);
    expect(treeKeyAction(more, 1, "Enter")).toEqual({ kind: "more" });
    const failed = visibleRows(markFailed(loaded(["src", "docs"]), "docs", "x"), NO_MARKS);
    expect(treeKeyAction(failed, failed.findIndex((r) => r.key === "status:docs"), "Enter")).toEqual({ kind: "retry", path: "docs" });
  });

  it("does not open a deleted file", () => {
    const r = visibleRows(loaded(["src"]), changeMarks([{ path: "src/old.ts", status: "D" }]));
    expect(treeKeyAction(r, r.findIndex((x) => x.key === "src/old.ts"), "Enter")).toBeNull();
  });
});

describe("paths for the clipboard", () => {
  it("spells Windows paths with backslashes, others with slashes", () => {
    expect(absolutePathOf("C:\\Users\\dev\\acme", "src/main/Svc.java", "win32")).toBe("C:\\Users\\dev\\acme\\src\\main\\Svc.java");
    expect(absolutePathOf("C:/Users/dev/acme/", "src/a.ts", "win32")).toBe("C:\\Users\\dev\\acme\\src\\a.ts");
    expect(absolutePathOf("/work/acme", "src/a.ts", "darwin")).toBe("/work/acme/src/a.ts");
    expect(absolutePathOf("/work/acme", "", "darwin")).toBe("/work/acme");
    expect(relativePathOf("src/main/Svc.java", "win32")).toBe("src\\main\\Svc.java");
    expect(relativePathOf("src/main/Svc.java", "darwin")).toBe("src/main/Svc.java");
  });
});

describe("the column beside the review (1000 × 637)", () => {
  it("steps aside at 1000 px when the review opens beside a 300 px file list, and fits without it", () => {
    expect(treeCrowds({ window: 1000, tree: 220, sidebar: 300, reviewOpen: true })).toBe(true);
    expect(treeCrowds({ window: 1000, tree: 220, sidebar: 300, reviewOpen: false })).toBe(false);
    expect(treeCrowds({ window: 1600, tree: 220, sidebar: 300, reviewOpen: true })).toBe(false);
    // the file list hidden makes room
    expect(treeCrowds({ window: 1000, tree: 220, sidebar: 0, reviewOpen: true })).toBe(false);
    // a narrow window crowds even with the review closed: the chat keeps its 280 px
    expect(treeCrowds({ window: 760, tree: 220, sidebar: 300, reviewOpen: false })).toBe(true);
  });

  it("hides by itself while crowded and comes back after; shown again by the user it stays until the crowding ends", () => {
    let a = nextAutoHide({ hidden: false, kept: false }, true);
    expect(a).toEqual({ hidden: true, kept: false });
    expect(nextAutoHide(a, false)).toEqual({ hidden: false, kept: false });
    const t = toggleWith(true, a);
    expect(t).toEqual({ visible: true, auto: { hidden: false, kept: true } });
    a = nextAutoHide(t.auto, true);
    expect(a).toEqual({ hidden: false, kept: true });
    expect(nextAutoHide(a, false)).toEqual({ hidden: false, kept: false });
  });

  it("the toggle hides a shown column and shows a hidden one", () => {
    expect(toggleWith(true, { hidden: false, kept: false })).toEqual({ visible: false, auto: { hidden: false, kept: false } });
    expect(toggleWith(false, { hidden: false, kept: false })).toEqual({ visible: true, auto: { hidden: false, kept: true } });
  });
});

describe("a long list drawn as a window (§84: up to 5 000 rows per folder)", () => {
  it("reads a new scroller's own offset: a list that replaced a scrolled one (loading, another project) starts where it is", () => {
    const scrolled = { top: 22 * 3000, height: 400 };
    expect(measuredView(scrolled, { scrollTop: 0, clientHeight: 400 })).toEqual({ top: 0, height: 400 });
    expect(rowWindow(5000, measuredView(scrolled, { scrollTop: 0, clientHeight: 400 }).top, 400).start).toBe(0);
    expect(measuredView(scrolled, { scrollTop: 22 * 3000, clientHeight: 400 })).toBe(scrolled); // nothing changed: the same object
    expect(measuredView(scrolled, { scrollTop: 10, clientHeight: 0 })).toEqual({ top: 10, height: 400 }); // not laid out yet
  });

  it("does not rebuild the marks' key for the same changedFiles array", () => {
    const files = [{ path: "src/a.ts", status: "M" as const }];
    const key = marksKey(files);
    expect(marksKey(files)).toBe(key);
    expect(marksKey([...files, { path: "b.ts", status: "A" as const }])).not.toBe(key);
  });

  it("draws the rows in view and a few around, never past either end", () => {
    expect(rowWindow(5000, 0, 220)).toEqual({ start: 0, end: 19 });
    expect(rowWindow(5000, 22 * 1000, 220)).toEqual({ start: 992, end: 1019 });
    expect(rowWindow(5000, 22 * 5000, 220)).toEqual({ start: 4992, end: 5000 });
    expect(rowWindow(3, 0, 600)).toEqual({ start: 0, end: 3 });
    expect(rowWindow(0, 0, 600)).toEqual({ start: 0, end: 0 });
  });

  it("scrolls a selected row into view: up to its top, down to its bottom, not at all when it shows", () => {
    expect(scrollToShow(10, 0, 220, 4)).toBe(4 + 11 * 22 - 220);
    expect(scrollToShow(2, 200, 220, 4)).toBe(48);
    expect(scrollToShow(3, 0, 220, 4)).toBeNull();
  });

  it("says where each row sits among its folder's rows", () => {
    const rows = visibleRows(loaded(["src"]), changeMarks([]));
    const at = (key: string) => rows.find((r) => r.key === key)!;
    expect([at("docs").pos, at("docs").size]).toEqual([1, 3]);
    expect([at("README.md").pos, at("README.md").size]).toEqual([3, 3]);
    expect([at("src/app.ts").pos, at("src/app.ts").size]).toEqual([2, 2]);
  });

  it("keeps the marks' key the same for a state push that changed nothing they read", () => {
    const a = [{ path: "src/a.ts", status: "M" as const, state: "pending" }];
    expect(marksKey(a)).toBe(marksKey([{ ...a[0]! }]));
    expect(marksKey(a)).not.toBe(marksKey([{ ...a[0]!, state: "rejected" }]));
    expect(marksKey(a)).not.toBe(marksKey([{ ...a[0]!, savedInApp: true }]));
  });
});

describe("drawing a folder with many changed files", () => {
  it("finds a folder's deleted files without walking every changed file", () => {
    const m = changeMarks([{ path: "src/old.ts", status: "D" }, { path: "gone.md", status: "D" }, { path: "src/a.ts", status: "M" }]);
    expect(m.deletedIn.get("src")).toEqual(["old.ts"]);
    expect(m.deletedIn.get("")).toEqual(["gone.md"]);
  });
});
