/**
 * MARK: task-changes — docs/PROTOCOL.md §82.4 on Windows: the task sheet's plan, pure — the way it preselects and what blocks
 * one, a branch name git refuses, a free name, the bases it lists, what Start would run into (from `task_start_check` and
 * this window's state) with each fix, the step a refusal belongs to, the §82 refusals in the user's words, and the rule
 * editor's "every task gets the same folder" with its one-click fix.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "./i18n";
import {
  baseOptions,
  baseRef,
  branchNameProblem,
  changesOutcomeText,
  changesRefusalText,
  checkForFolder,
  folderNameFor,
  folderPathProblem,
  folderTemplateWarning,
  freeBranchName,
  fromRemoteHelp,
  hasPlaceholder,
  leftChangesHelp,
  leftFileCount,
  localCopyOf,
  makeFolderLabel,
  movedFolderText,
  otherRemoteOf,
  preselectWay,
  remoteBranchNames,
  sheetBase,
  sheetChoices,
  sheetFolder,
  sheetNames,
  shortName,
  startChecks,
  startFailure,
  wayBlocker,
  wayDescription,
  wayLabel,
  type SheetChoice,
  type StartCheck,
} from "./taskStartPlan";
import { taskStartSpec } from "./taskRules";
import { DEFAULT_TASK_START, type TaskRule } from "../shared/taskStartSettings";

const same = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();
const name = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const base: StartCheck = { path: "/work/acme", git: true, current: "main", uncommitted: 0, branches: ["main", "develop"], remotes: ["origin/main", "origin/develop"], remoteDefault: "origin/main" };
const choice = (over: Partial<SheetChoice> = {}): SheetChoice => ({ way: "branch", branch: "feature/ACME-7", from: "origin/develop", changes: "leave", opening: false, ...over });

describe("the task sheet's plan (§82.4)", () => {
  beforeAll(() => initI18n("en", "win32"));
  afterAll(() => initI18n("en", "darwin"));

  it("preselects the rule's way, else the project's last, else the settings'; only as it is without git", () => {
    const rule = { where: "workbench" } as never;
    expect(preselectWay({ rule, where: "branch" }, "branch")).toBe("workbench");
    expect(preselectWay({ rule: null, where: "branch" }, "current")).toBe("current");
    expect(preselectWay({ rule: null, where: "workbench" }, null)).toBe("workbench");
    expect(preselectWay({ rule, where: "workbench" }, null, false)).toBe("current");
    expect(wayLabel("branch")).toBe("New branch · this window");
    expect(wayLabel("workbench")).toBe("New folder · workbench");
    expect(wayLabel("current")).toBe("Current branch as it is");
    expect(wayDescription("branch", { from: "origin/develop", current: "main" })).toBe("Makes a branch from origin/develop; this window switches to it");
    expect(wayDescription("branch", { from: null, current: "main" })).toBe("Makes a branch from main; this window switches to it");
    expect(wayDescription("current", { from: null, current: null })).toBe("No new branch, no switch: starts on HEAD");
  });

  it("a way is off with its reason: no base, no git, another project's branch", () => {
    expect(wayBlocker("workbench", null, null, same, name)).toBe("Choose the base project");
    expect(wayBlocker("branch", "/work/acme", null, same, name, false)).toBe("Not a git repository");
    expect(wayBlocker("current", "/work/acme", null, same, name, false)).toBeNull();
    expect(wayBlocker("workbench", "/work/other", "/work/acme", same, name)).toBeNull();
    expect(wayBlocker("branch", "/work/acme/", "/work/acme", same, name)).toBeNull();
    expect(wayBlocker("branch", "/work/other", "/work/acme", same, name)).toContain("choose acme");
    expect(wayBlocker("current", "/work/other", "/work/acme", same, name)).toContain("choose acme");
  });

  it("says why git would refuse a branch name, and finds a free one", () => {
    expect(branchNameProblem("feature/ACME-7")).toBeNull();
    expect(branchNameProblem("  ")).toBe("Enter a branch name");
    expect(branchNameProblem("my branch")).toBe("A branch name can't contain spaces");
    expect(branchNameProblem("a..b")).toBe("Not allowed in a branch name: ..");
    expect(branchNameProblem("a:b")).toBe("Not allowed in a branch name: :");
    expect(branchNameProblem("-x")).toBe("A branch name can't start with -");
    expect(branchNameProblem("x/")).toBe("A branch name can't start or end with / or contain //");
    expect(branchNameProblem("x/.y")).toBe("No part of a branch name can start with .");
    expect(branchNameProblem("x.lock")).toBe("No part of a branch name can end with .lock");
    expect(branchNameProblem("a@{1}")).toBe("Not allowed in a branch name: @{");
    expect(branchNameProblem("HEAD")).toBe("Can't be a branch name: HEAD");
    expect(hasPlaceholder("feature/{project}/7")).toBe(true);
    expect(hasPlaceholder("feature/ACME/7")).toBe(false);
    expect(freeBranchName("feature/x", ["feature/x", "feature/x-2"])).toBe("feature/x-3");
  });

  it("lists the bases (the suggestion, the remote ones, the local ones) and what a pick means", () => {
    expect(baseOptions(["main", "develop"], ["origin/main", "origin/develop"], "origin/main", "origin/develop")).toEqual(["origin/develop", "origin/main", "main", "develop"]);
    expect(baseRef("origin/develop", ["origin/main"])).toEqual({ from: "origin/develop", fetch: true });
    expect(baseRef("develop", ["origin/main"])).toEqual({ from: "develop", fetch: false });
    expect(localCopyOf("origin/develop", ["develop"], ["origin/develop"])).toBe("origin/develop");
    expect(localCopyOf("origin/release", ["release"], [])).toBe("release");
    expect(localCopyOf("origin/release", [], [])).toBeNull();
  });

  it("nothing to say for a clean tree and a new name; a new branch with changes asks leave / bring (the remembered answer)", () => {
    expect(startChecks(choice(), { ...base, branch: { name: "feature/ACME-7", valid: true, exists: false, worktree: null } }, null, same)).toEqual({ notices: [], blocker: null, folder: null, existing: false, asksChanges: false });
    const dirty = startChecks(choice({ changes: "bring" }), { ...base, uncommitted: 3 }, null, same);
    expect(dirty.notices).toEqual([{ kind: "changes", count: 3, current: "main", choice: "bring" }]);
    expect(dirty).toMatchObject({ blocker: null, asksChanges: true });
    // The current branch as it is: nothing is checked.
    expect(startChecks(choice({ way: "current" }), { ...base, uncommitted: 3 }, null, same).notices).toEqual([]);
    // An emptied branch name is said under the field and Start waits — the run never makes the suggestion in its place.
    for (const way of ["branch", "workbench"] as const) {
      for (const empty of ["", "   "]) {
        const plan = startChecks(choice({ way, branch: empty }), base, null, same);
        expect(plan.notices).toEqual([{ kind: "branchName", why: "Enter a branch name" }]);
        expect(plan.blocker).toBe("Enter a branch name");
      }
    }
    expect(startChecks(choice({ way: "current", branch: "" }), base, null, same).blocker).toBeNull();
    // A workbench leaves this folder's changes alone.
    expect(startChecks(choice({ way: "workbench" }), { ...base, uncommitted: 3 }, null, same).notices).toEqual([]);
  });

  it("a pending review or Claude working in this window: said with its fixes (the changes choice too), Start off; a dirty tree alone is the changes choice", () => {
    const review = startChecks(choice(), { ...base, uncommitted: 2 }, { switchBlocker: { kind: "pendingReview", count: 4 }, createBlocker: null }, same);
    expect(review.notices).toEqual([{ kind: "changes", count: 2, current: "main", choice: "leave" }, { kind: "busy", review: 4 }]);
    expect(review.blocker).toBe("4 changes wait for review in this window");
    const running = startChecks(choice({ from: null }), base, { switchBlocker: null, createBlocker: { kind: "running" } }, same);
    expect(running.blocker).toBe("Claude is working in this window");
    const dirtyOnly = startChecks(choice(), { ...base, uncommitted: 1 }, { switchBlocker: { kind: "dirtyWorktree" }, createBlocker: null }, same);
    expect(dirtyOnly.notices.map((n) => n.kind)).toEqual(["changes"]);
    expect(dirtyOnly.blocker).toBeNull();
  });

  it("the guard is the engine's for this start: a branch from HEAD keeping the changes in place waits only for a turn (§61), setting them aside waits for the review too", () => {
    const win = { switchBlocker: { kind: "pendingReview" as const, count: 2 }, createBlocker: null };
    // From HEAD, a clean tree or the changes brought: create_branch's own guard (a turn only).
    expect(startChecks(choice({ from: null }), base, win, same).blocker).toBeNull();
    expect(startChecks(choice({ from: null, changes: "bring" }), { ...base, uncommitted: 2 }, win, same).blocker).toBeNull();
    // From HEAD with the changes set aside, from a base, or opening a branch that is there: the switch guard.
    expect(startChecks(choice({ from: null, changes: "leave" }), { ...base, uncommitted: 2 }, win, same).blocker).toBe("2 changes wait for review in this window");
    expect(startChecks(choice(), base, win, same).blocker).toBe("2 changes wait for review in this window");
  });

  it("a branch that exists: 그 브랜치 열기 or another name (Start waits for the choice); checked out here or in another folder", () => {
    const exists = { ...base, branch: { name: "feature/ACME-7", valid: true, exists: true, worktree: null }, branches: ["main", "feature/ACME-7"] };
    const before = startChecks(choice(), exists, null, same);
    expect(before.notices).toEqual([{ kind: "branchExists", name: "feature/ACME-7", free: "feature/ACME-7-2", opening: false }]);
    expect(before.blocker).toBe("That branch already exists");
    const opening = startChecks(choice({ opening: true }), { ...exists, uncommitted: 2 }, null, same);
    expect(opening).toMatchObject({ blocker: null, existing: true, asksChanges: true });
    expect(opening.notices.map((n) => n.kind)).toEqual(["changes", "branchExists"]);
    // Checked out here already (as the Mac): nothing to make — 지금 브랜치 그대로 or another name; Start waits.
    const here = startChecks(choice({ branch: "main" }), { ...base, uncommitted: 2, branch: { name: "main", valid: true, exists: true, worktree: "/work/acme" } }, null, same);
    expect(here.notices).toEqual([{ kind: "onBranch", name: "main", free: "main-2" }]);
    expect(here).toMatchObject({ blocker: "You're on this branch now", existing: false, asksChanges: false });
    const other = startChecks(choice(), { ...exists, branch: { name: "feature/ACME-7", valid: true, exists: true, worktree: "/work/acme-wt/feature-ACME-7" } }, null, same);
    expect(other.notices).toEqual([{ kind: "otherFolder", path: "/work/acme-wt/feature-ACME-7", free: "feature/ACME-7-2" }]);
    expect(other.blocker).toBe("Open in another folder");
  });

  it("0.6.1: a branch only on the remote — start from it or another name (Start waits); from it, said and nothing waits; both ways, as the Mac", () => {
    const remote = { ...base, branch: { name: "feature/ACME-7", valid: true, exists: false, worktree: null, remote: "origin/feature/ACME-7" } };
    for (const way of ["branch", "workbench"] as const) {
      const waits = startChecks(choice({ way }), remote, null, same);
      expect(waits.notices).toEqual([{ kind: "branchOnRemote", name: "feature/ACME-7", remote: "origin/feature/ACME-7", free: "feature/ACME-7-2", from: false }]);
      expect(waits.blocker).toBe("That branch is on the remote only");
      const from = startChecks(choice({ way, from: "origin/feature/ACME-7" }), remote, null, same);
      expect(from.notices).toEqual([{ kind: "branchOnRemote", name: "feature/ACME-7", remote: "origin/feature/ACME-7", free: "feature/ACME-7-2", from: true }]);
      expect(from.blocker).toBeNull();
    }
    // The changes are asked first; an older engine (no `remote`) says nothing.
    expect(startChecks(choice(), { ...remote, uncommitted: 2 }, null, same).notices.map((n) => n.kind)).toEqual(["changes", "branchOnRemote"]);
    expect(startChecks(choice(), { ...base, branch: { name: "feature/ACME-7", valid: true, exists: false, worktree: null } }, null, same).notices).toEqual([]);
  });

  it("0.6.1: starting from the task branch's copy on the remote fetches it first, even when the remote list does not show it", () => {
    const spec = { base: "main" };
    expect(sheetBase(spec, { base: "upstream/feature/ACME-7" }, ["origin/main"], "origin/main").picked).toEqual({ from: "upstream/feature/ACME-7", fetch: false });
    expect(sheetBase(spec, { base: "upstream/feature/ACME-7" }, ["origin/main"], "origin/main", "upstream/feature/ACME-7").picked).toEqual({ from: "upstream/feature/ACME-7", fetch: true });
    // "가지고 있는 …로 시작" still goes without.
    expect(sheetBase(spec, { base: "upstream/feature/ACME-7", noFetch: true }, ["origin/main"], "origin/main", "upstream/feature/ACME-7").picked?.fetch).toBe(false);
  });

  it("0.6.1: another name next to a branch only on the remote is no remote branch either", () => {
    const remote = { ...base, remotes: ["origin/main", "origin/feature/ACME-7-2", "upstream/feature/ACME-7-3"], branch: { name: "feature/ACME-7", valid: true, exists: false, worktree: null, remote: "origin/feature/ACME-7" } };
    expect(startChecks(choice(), remote, null, same).notices).toEqual([{ kind: "branchOnRemote", name: "feature/ACME-7", remote: "origin/feature/ACME-7", free: "feature/ACME-7-4", from: false }]);
    expect(remoteBranchNames(["origin/feature/x", "upstream/y", "nohost", "origin/"])).toEqual(["feature/x", "y"]);
  });

  it("0.6.1: a branch only on another remote (a fork's upstream) is named, and starting from it does not track it", () => {
    const up = { ...base, branch: { name: "feature/ACME-7", valid: true, exists: false, worktree: null, remote: "upstream/feature/ACME-7" } };
    const waits = startChecks(choice(), up, null, same);
    expect(waits.blocker).toBe("That branch is only on upstream, not on origin");
    expect(otherRemoteOf("upstream/feature/ACME-7")).toBe("upstream");
    expect(otherRemoteOf("origin/feature/ACME-7")).toBeNull();
    expect(otherRemoteOf("")).toBeNull();
    expect(fromRemoteHelp("upstream/x")).toBe("Makes the branch from upstream/x without tracking it — pushes go to origin. The latest is fetched first");
    expect(fromRemoteHelp("origin/x")).toBe("Makes the branch from origin/x so it tracks it — the latest is fetched first");
  });

  it("a workbench: this task's workbench (Open, Start off), a taken folder gives way to the free one, none free or no folder possible is off", () => {
    const wb = choice({ way: "workbench" });
    const own = startChecks(wb, { ...base, branch: { name: "feature/ACME-7", valid: true, exists: true, worktree: "/work/acme-wt/feature-ACME-7" } }, null, same);
    expect(own.notices).toEqual([{ kind: "taskWorkbench", path: "/work/acme-wt/feature-ACME-7", free: "feature/ACME-7-2" }]);
    expect(own.blocker).toBe("This task already has a workbench");
    const taken = startChecks(wb, { ...base, folder: { path: "/work/acme-feature", state: "taken", branch: null, free: "/work/acme-feature-ACME-7" } }, null, same);
    expect(taken).toMatchObject({ blocker: null, folder: "/work/acme-feature-ACME-7" });
    expect(taken.notices).toEqual([{ kind: "folderMoved", path: "/work/acme-feature-ACME-7", wanted: "/work/acme-feature" }]);
    expect(movedFolderText("/work/acme-feature-ACME-7")).toBe("The folder is taken — making acme-feature-ACME-7 instead");
    const full = startChecks(wb, { ...base, folder: { path: "/work/acme", state: "worktree", branch: "main", free: null } }, null, same);
    expect(full.blocker).toBe("Can't make the workbench there: /work/acme");
    expect(startChecks(wb, { ...base, folder: { path: "/ro/x", state: "unwritable", branch: null, free: null } }, null, same).blocker).toBe("Can't make the workbench there: /ro/x");
    expect(startChecks(wb, { ...base, folder: { path: "/work/acme-feature", state: "empty", branch: null, free: null } }, null, same)).toMatchObject({ notices: [], blocker: null, folder: null });
    // An existing branch without a worktree is fine for a workbench (checked out into it).
    expect(startChecks(wb, { ...base, branch: { name: "feature/ACME-7", valid: true, exists: true, worktree: null } }, null, same).blocker).toBeNull();
    // The branch checked out right here cannot be a workbench's too: 지금 브랜치 그대로 / another name, not "open" this folder.
    const mine = startChecks(wb, { ...base, branch: { name: "feature/ACME-7", valid: true, exists: true, worktree: "/work/acme/" } }, null, same);
    expect(mine.notices).toEqual([{ kind: "onBranch", name: "feature/ACME-7", free: "feature/ACME-7-2" }]);
    expect(mine.blocker).toBe("You're on this branch now");
    // Scene 3 of the report: a rule's folder that is the base project's own — the free folder next to it, never a refusal.
    const own3 = startChecks(wb, { ...base, branch: { name: "feature/ACME-7", valid: true, exists: false, worktree: null }, folder: { path: "/work/acme", state: "worktree", branch: "develop", free: "/work/acme-ACME-7" } }, null, same);
    expect(own3).toMatchObject({ blocker: null, folder: "/work/acme-ACME-7" });
    expect(own3.notices).toEqual([{ kind: "folderMoved", path: "/work/acme-ACME-7", wanted: "/work/acme" }]);
  });

  it("a folder the user typed needs a full path (not the location's preview); with one it is checked as any", () => {
    expect(folderPathProblem("/work/acme-wt/x")).toBeNull();
    expect(folderPathProblem("C:\\work\\acme-wt\\x")).toBeNull();
    expect(folderPathProblem("/work/acme-{id}")).toBeNull(); // filled in once the task is read
    expect(folderPathProblem("")).toBe("Enter the new folder's full path");
    expect(folderPathProblem("acme-wt/x")).toBe("Enter the new folder's full path");
    expect(folderPathProblem("~/.reviewgate/worktrees/acme-…/x")).toBe("Enter the new folder's full path");
    const wb = choice({ way: "workbench" });
    const typed = startChecks({ ...wb, folder: "x" }, base, null, same);
    expect(typed.notices).toEqual([{ kind: "folder", why: "Enter the new folder's full path" }]);
    expect(typed.blocker).toBe("Enter the new folder's full path");
    expect(startChecks({ ...wb, folder: "/work/x" }, base, null, same).blocker).toBeNull();
  });

  it("a name git refuses is said once and turns Start off; a check for another name says nothing about this one", () => {
    const bad = startChecks(choice({ branch: "my branch" }), base, null, same);
    expect(bad.notices).toEqual([{ kind: "branchName", why: "A branch name can't contain spaces" }]);
    expect(bad.blocker).toBe("A branch name can't contain spaces");
    expect(startChecks(choice(), { ...base, branch: { name: "feature/OLD", valid: true, exists: true, worktree: null } }, null, same).notices).toEqual([]);
    expect(startChecks(choice({ branch: "x" }), { ...base, branch: { name: "x", valid: false, exists: false, worktree: null } }, null, same).blocker).toBe("Git doesn't take x as a branch name");
    expect(startChecks(choice({ branch: "feature/{project}/7" }), base, null, same).blocker).toBeNull();
  });

  it("a refusal during the run marks its own step with its fix", () => {
    const o = { from: "origin/develop", local: ["develop"], remotes: ["origin/develop"] };
    expect(startFailure({ code: "fetch_failed", detail: "Could not resolve host", error: "fetch_failed:Could not resolve host" }, o)).toEqual({ step: "fetch", fix: { kind: "fetch", local: "origin/develop" }, message: "Couldn't get the latest code: Could not resolve host" });
    expect(startFailure({ code: "changes_conflict", detail: "a.txt, b.txt", paths: ["a.txt", "b.txt"], error: "" }, o)).toMatchObject({ step: "create", fix: { kind: "bring", paths: ["a.txt", "b.txt"], left: false } });
    // Leaving them met a file the ignore patterns keep: bringing would meet it too — a new folder only.
    expect(startFailure({ code: "changes_conflict", detail: "build/out.js", error: "" }, { ...o, changes: "leave" }).fix).toEqual({ kind: "bring", paths: ["build/out.js"], left: true });
    expect(startFailure({ code: "stash_failed", detail: "x", error: "" }, o).fix).toEqual({ kind: "stash" });
    expect(startFailure({ code: "switch_blocked", detail: "dirtyWorktree", error: "" }, o).fix).toEqual({ kind: "changes" });
    expect(startFailure({ code: "switch_blocked", detail: "pendingReview:3", error: "" }, o).fix).toEqual({ kind: "busy", review: true });
    expect(startFailure({ code: "path_exists", detail: "/work/x", paths: ["/work/x"], error: "" }, o).fix).toEqual({ kind: "folder", taken: "/work/x", free: null });
    expect(startFailure({ code: "invalid_branch_name", detail: "a b", error: "" }, o).fix).toEqual({ kind: "branchName" });
    expect(startFailure({ code: "branch_failed", detail: "", error: "fatal: a branch named 'feature/x' already exists" }, o)).toEqual({ step: "create", fix: { kind: "branchExists", name: "feature/x" }, message: "That branch already exists" });
    expect(startFailure({ code: "workbench_failed", detail: "", error: "boom" }, o)).toEqual({ step: "create", fix: { kind: "retry" }, message: null });
    expect(makeFolderLabel("/work/acme-feature-2")).toBe("Make acme-feature-2 Instead");
  });

  it("says §82's refusals and outcomes in the user's words", () => {
    expect(changesRefusalText("changes_conflict", "a.txt", ["a.txt"])).toBe("Your changes to a.txt can't come along — the new branch changes it too. Nothing changed.");
    expect(changesRefusalText("changes_conflict", "", ["a.txt", "b.txt", "c.txt"])).toContain("a.txt and 2 more");
    expect(changesRefusalText("stash_failed", "")).toBe("Couldn't set your changes aside — nothing changed");
    expect(changesRefusalText("stash_not_found", "")).toContain("no longer set aside");
    expect(changesRefusalText("restore_conflict", "local", ["a.txt"])).toBe("a.txt has changes here — commit it first. The changes stay set aside.");
    expect(changesRefusalText("restore_conflict", "branch", ["a.txt", "b.txt"])).toContain("a.txt and 1 more files changed on this branch");
    expect(changesRefusalText("restore_failed", "x")).toContain("they stay set aside: x");
    expect(changesRefusalText("branch_failed", "")).toBeNull();
    expect(changesOutcomeText({ changes: "left", stash: "abc" }, "main")).toBe("Your changes were left on main — switch back to it to restore them");
    expect(changesOutcomeText({ changes: "brought" }, "main")).toBe("Your changes came along to the new branch");
    expect(changesOutcomeText({ ok: true }, "main")).toBeNull();
    expect(leftChangesHelp({ at: "2026-01-01T00:00:00Z", paths: ["a.txt", "b.txt"] }, () => "3 hours ago")).toBe("Left 3 hours ago\na.txt\nb.txt");
    // 0.6.1: every file of the entry (fileCount past the 50 listed); unknown — no number, never 0 or a cut 50.
    const fifty = Array.from({ length: 50 }, (_, i) => `f${i}.txt`);
    expect(leftChangesHelp({ at: null, paths: fifty, fileCount: 120 }, () => "")).toMatch(/\n110 more$/);
    expect(leftFileCount({ paths: fifty, fileCount: 120 })).toBe(120);
    expect(leftFileCount({ paths: fifty })).toBeNull();
    expect(leftFileCount({ paths: [] })).toBeNull();
    expect(leftFileCount({ paths: ["a.txt", "b.txt"] })).toBe(2);
    expect(folderNameFor("feature/ACME 7")).toBe("ACME-7");
  });

  it("the sheet's values: the user's own are never overwritten by a later suggestion; the folder follows the branch until edited", () => {
    const rule: TaskRule = { id: "r1", name: "Acme", match: "ACME-{number}", read: "none", base: "develop", branch: "feature/ACME-{number}-{title}", folder: "{repoParent}/acme-{branch}", where: "workbench", autoSend: false };
    const spec = taskStartSpec([rule], DEFAULT_TASK_START, "ACME-7")!;
    // Before the read: the {title} part waits; the folder is the rule's, made from the branch shown.
    const before = sheetNames(spec, "/work/acme", {}, {});
    expect(before).toMatchObject({ suggested: "feature/ACME-7-{title}", branch: "feature/ACME-7-{title}", taskId: "ACME-7" });
    // The read fills the suggestion in — and a name the user typed stays theirs.
    expect(sheetNames(spec, "/work/acme", { title: "cart" }, {}).branch).toBe("feature/ACME-7-cart");
    const typed = sheetNames(spec, "/work/acme", { title: "cart" }, { branch: "fix/cart" });
    expect(typed).toMatchObject({ suggested: "feature/ACME-7-cart", branch: "fix/cart", rendered: "fix/cart" });
    expect(typed.ruleFolder).toBe("/work/acme-fix/cart"); // the folder follows the typed branch
    // A typed name that kept a {value}: filled in like the rule's.
    expect(sheetNames(spec, "/work/acme", { title: "cart" }, { branch: "fix/{title}" })).toMatchObject({ branch: "fix/{title}", rendered: "fix/cart" });
    // The folder: the user's, else the rule's, else the engine's default for the branch, else the location's preview.
    expect(sheetFolder(undefined, "/work/acme-fix", "/eng/x", "~/p")).toEqual({ folder: "/work/acme-fix", suggested: "/work/acme-fix" });
    expect(sheetFolder(undefined, "", "/eng/x", "~/p").folder).toBe("/eng/x");
    expect(sheetFolder(undefined, "", null, "~/p").folder).toBe("~/p");
    expect(sheetFolder("/mine", "/work/acme-fix", "/eng/x", "~/p")).toEqual({ folder: "/mine", suggested: "/work/acme-fix" });
    // The base: the rule's on the remote, fetched first; a pick of the user's; the copy here (no fetch); the current branch.
    const remotes = ["origin/main", "origin/develop"];
    expect(sheetBase(spec, {}, remotes, "origin/main")).toMatchObject({ from: "origin/develop", fetches: true, picked: null });
    expect(sheetBase(spec, { base: "main" }, remotes, "origin/main")).toMatchObject({ from: "main", fetches: false, suggested: { from: "origin/develop", fetch: true } });
    expect(sheetBase(spec, { base: "origin/main", noFetch: true }, remotes, "origin/main")).toMatchObject({ from: "origin/main", fetches: false });
    expect(sheetBase(spec, { base: "" }, remotes, "origin/main")).toMatchObject({ from: null, fetches: false, picked: { from: "", fetch: false } });
  });

  it("what Start sends: the answer shown, the free folder the check chose, an opened branch; nothing asked yet stays for the run", () => {
    const plan = { notices: [], blocker: null, folder: null, existing: false, asksChanges: true };
    const sent = sheetChoices({ way: "branch", picked: null, edits: { branch: " fix/x " }, plan, changes: "leave", changesPicked: null });
    expect(sent).toEqual({ way: "branch", base: null, branch: "fix/x", existing: false, folder: null, changes: "leave", requireFetch: true });
    // No answer from the engine yet: the run asks itself (null), unless the user answered already.
    expect(sheetChoices({ way: "branch", picked: null, edits: {}, plan: { ...plan, asksChanges: false }, changes: "leave", changesPicked: null }).changes).toBeNull();
    expect(sheetChoices({ way: "branch", picked: null, edits: {}, plan: { ...plan, asksChanges: false }, changes: "bring", changesPicked: "bring" }).changes).toBe("bring");
    expect(sheetChoices({ way: "branch", picked: null, edits: {}, plan: { ...plan, existing: true }, changes: "leave", changesPicked: null }).existing).toBe(true);
    // A workbench: the free folder over the user's; the user's over none; never for a branch here.
    expect(sheetChoices({ way: "workbench", picked: null, edits: { folder: "/work/x" }, plan: { ...plan, folder: "/work/x-7" }, changes: "leave", changesPicked: null }).folder).toBe("/work/x-7");
    expect(sheetChoices({ way: "workbench", picked: null, edits: { folder: "/work/x" }, plan, changes: "leave", changesPicked: null }).folder).toBe("/work/x");
    expect(sheetChoices({ way: "branch", picked: null, edits: { folder: "/work/x" }, plan, changes: "leave", changesPicked: null }).folder).toBeNull();
  });

  it("a rule folder that still waits for a value: the engine's answer about the location's default folder is not this start's", () => {
    const answered: StartCheck = { ...base, folder: { path: "/work/acme-123", state: "taken", branch: null, free: "/work/acme-123-2" } };
    const waiting = startChecks(choice({ way: "workbench" }), checkForFolder(answered, "{repoParent}/acme-{project}-{taskId}", undefined), null, same);
    expect(waiting.folder).toBeNull();
    expect(waiting.notices).toEqual([]);
    // Asked about, its answer stands; no folder given, the location's default is this start's.
    expect(checkForFolder(answered, "/work/acme-123", "/work/acme-123")).toBe(answered);
    expect(checkForFolder(answered, "", undefined)).toBe(answered);
    expect(startChecks(choice({ way: "workbench" }), checkForFolder(answered, "", undefined), null, same).folder).toBe("/work/acme-123-2");
  });

  it("a long branch name in a button keeps its start and end — the whole name is the tooltip's", () => {
    expect(shortName("feature/ACME-7")).toBe("feature/ACME-7");
    const long = "feature/ACME-1234-implement-guest-checkout-flow";
    expect(shortName(long)).toBe("feature/ACME-1…-checkout-flow");
    expect(Array.from(shortName(long))).toHaveLength(29);
    expect(shortName("x".repeat(30))).toBe("x".repeat(30));
  });

  it("the rule editor: a folder template without a per-task part is the same for every task — the fix appends {id}", () => {
    const rule = { match: "https://tasks.example.com/task/{projectId}/{taskId}", branch: "feature/{taskId}", folder: "{repoParent}/acme-wt", where: "workbench" as const };
    expect(folderTemplateWarning(rule)).toEqual({ suffix: "-{id}", fix: "{repoParent}/acme-wt-{id}" });
    expect(folderTemplateWarning({ ...rule, branch: "feature/{title}" })).toEqual({ suffix: "-{id}", fix: "{repoParent}/acme-wt-{id}" });
    expect(folderTemplateWarning({ ...rule, folder: "{repoParent}/acme-{taskId}" })).toBeNull();
    expect(folderTemplateWarning({ ...rule, folder: "{repoParent}/{branch}" })).toBeNull();
    expect(folderTemplateWarning({ ...rule, folder: "{repoParent}/x-{id}" })).toBeNull();
    expect(folderTemplateWarning({ ...rule, folder: "{repoParent}/x-{title}", branch: "feature/{id}" })).toBeNull();
    expect(folderTemplateWarning({ ...rule, folder: "" })).toBeNull(); // the location setting's folder is per task
    // A branch rule too: the sheet can start its task in a new folder, with this folder.
    const branchRule = { ...rule, where: "branch" as const };
    expect(folderTemplateWarning(branchRule)).toEqual({ suffix: "-{id}", fix: "{repoParent}/acme-wt-{id}" });
    // The project key first in the branch: the fix is the task's id, never that key — and the key alone stays flagged.
    const keyed = { match: "https://tasks.example.com/project/{projectCode}/task/{taskId}", branch: "feature/{projectCode}-{taskId}", folder: "{repoParent}/{repo}", where: "workbench" as const };
    expect(folderTemplateWarning(keyed)).toEqual({ suffix: "-{id}", fix: "{repoParent}/{repo}-{id}" });
    expect(folderTemplateWarning({ ...keyed, folder: "{repoParent}/{repo}-{projectCode}" })).not.toBeNull();
    expect(folderTemplateWarning({ ...keyed, folder: "{repoParent}/{repo}-{taskId}" })).toBeNull();
  });
});
