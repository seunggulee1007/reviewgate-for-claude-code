import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResultEvent } from "../src/protocol.js";
import { acquireLock } from "../src/review/lock.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeFakeExe } from "./helpers/fakeGh.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §75.3: an existing task workbench, an existing branch, removing a workbench with its branch. */

/** Runs after `git worktree remove` and before the branch is deleted (a commit made there by another process meanwhile). */
const during = vi.hoisted(() => ({ remove: null as (() => void) | null }));
vi.mock("../src/git/worktrees.js", async (original) => {
  const worktrees = await original<typeof import("../src/git/worktrees.js")>();
  return {
    ...worktrees,
    removeWorktree: async (...args: Parameters<typeof worktrees.removeWorktree>) => {
      await worktrees.removeWorktree(...args);
      during.remove?.();
    },
  };
});

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  during.remove = null;
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

type Fixture = { base: string; dir: string; origin: string; managed: string };

/** A bare `origin` (main) and a clone `acme` of it with a git identity. */
function fixture(): Fixture {
  const base = realpathSync(makeTempDir("rg-taskwb"));
  dirs.push(base);
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  sh(base, "init", "-q", "--bare", "-b", "main", origin);
  sh(origin, "config", "gc.auto", "0");
  sh(origin, "config", "receive.autogc", "false");
  sh(base, "clone", "-q", "--no-local", origin, seed);
  sh(seed, "config", "user.email", "t@example.com");
  sh(seed, "config", "user.name", "T");
  write(seed, "README.md", "readme\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-qm", "init");
  sh(seed, "push", "-q", "origin", "HEAD:main");
  const dir = join(base, "acme");
  sh(base, "clone", "-q", "--no-local", origin, dir);
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  return { base, dir, origin, managed: join(base, "managed") };
}

async function open(f: Fixture): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello({ worktreeRoot: f.managed });
  await h.open(f.dir);
  return h;
}

/** The `result` a command with `id` got. */
async function resultOf(h: Harness, cmd: Parameters<Harness["engine"]["handle"]>[0] & { id: string }): Promise<ResultEvent> {
  await h.engine.handle(cmd);
  const ev = h.events.find((e): e is ResultEvent => e.type === "result" && e.id === cmd.id);
  if (!ev) throw new Error(`no result for ${cmd.id}`);
  return ev;
}

describe("§75.3 workbench_create: already started", () => {
  it("a branch with a worktree is refused branch_in_use:<path> with the path in `paths`; a branch without one is checked out (existingBranch)", async () => {
    const f = fixture();
    const h = await open(f);
    const first = await resultOf(h, { type: "workbench_create", id: "c1", branch: "feature/acme/7", setup: false });
    expect(first).toEqual({ type: "result", id: "c1", ok: true });
    const wt = h.engine.state.workbenches.list.find((w) => w.branch === "feature/acme/7")!.path;
    const again = await resultOf(h, { type: "workbench_create", id: "c2", branch: "feature/acme/7", setup: false });
    expect(again).toMatchObject({ ok: false, error: `branch_in_use:${wt}`, code: "branch_in_use", paths: [wt] });

    // A branch that exists without a worktree: checked out as it is, no new branch.
    sh(f.dir, "branch", "feature/acme/8");
    const tip = sh(f.dir, "rev-parse", "feature/acme/8").trim();
    const reused = await resultOf(h, { type: "workbench_create", id: "c3", branch: "feature/acme/8", from: "origin/main", setup: false });
    expect(reused).toEqual({ type: "result", id: "c3", ok: true, existingBranch: true });
    const wt8 = h.engine.state.workbenches.list.find((w) => w.branch === "feature/acme/8")!.path;
    expect(existsSync(wt8)).toBe(true);
    expect(sh(wt8, "rev-parse", "HEAD").trim()).toBe(tip);
  });
});

/** A workbench of `branch` with one commit (`<file>`); returns its path. */
async function workbenchWithCommit(h: Harness, branch: string, file: string): Promise<string> {
  await h.engine.request({ type: "workbench_create", branch, setup: false });
  const wt = h.engine.state.workbenches.list.find((w) => w.branch === branch)!.path;
  sh(wt, "config", "user.email", "t@example.com");
  write(wt, file, `${file}\n`);
  sh(wt, "add", "-A");
  sh(wt, "commit", "-qm", `add ${file}`);
  return wt;
}

describe("§75.3 workbench_remove {deleteBranch}", () => {
  it("a merged branch goes with its worktree (-d); an unmerged one is kept (branchKept) unless force (-D)", async () => {
    const f = fixture();
    const h = await open(f);
    // Merged into this worktree's main: `git branch -d` deletes it; the reply is a plain result.
    const merged = await workbenchWithCommit(h, "feature/merged", "m.txt");
    sh(f.dir, "merge", "-q", "--ff-only", "feature/merged");
    expect(await resultOf(h, { type: "workbench_remove", id: "r1", path: merged, deleteBranch: true })).toEqual({ type: "result", id: "r1", ok: true });
    expect(existsSync(merged)).toBe(false);
    expect(sh(f.dir, "branch", "--list", "feature/merged").trim()).toBe("");

    // Not merged: the worktree goes, the branch stays and the reply says why.
    const open1 = await workbenchWithCommit(h, "feature/open", "o.txt");
    const kept = await resultOf(h, { type: "workbench_remove", id: "r2", path: open1, deleteBranch: true });
    expect(kept).toMatchObject({ type: "result", id: "r2", ok: true });
    expect((kept as { branchKept?: string }).branchKept).toMatch(/not fully merged/);
    expect(existsSync(open1)).toBe(false);
    expect(sh(f.dir, "branch", "--list", "feature/open").trim()).toContain("feature/open");
    expect(h.engine.state.workbenches.list.map((w) => w.branch)).toEqual(["main"]);

    // force: `git branch -D`.
    const open2 = await workbenchWithCommit(h, "feature/open2", "o2.txt");
    expect(await resultOf(h, { type: "workbench_remove", id: "r3", path: open2, deleteBranch: true, force: true })).toEqual({ type: "result", id: "r3", ok: true });
    expect(sh(f.dir, "branch", "--list", "feature/open2").trim()).toBe("");

    // Without deleteBranch the branch stays (as before).
    const plain = await workbenchWithCommit(h, "feature/plain", "p.txt");
    expect(await resultOf(h, { type: "workbench_remove", id: "r4", path: plain })).toEqual({ type: "result", id: "r4", ok: true });
    expect(sh(f.dir, "branch", "--list", "feature/plain").trim()).toContain("feature/plain");
  });
});

describe("§75.3 workbench_done_scan", () => {
  /** Workbenches for each case; `origin` is a local path (no gh is asked: its URL names no host / repository). */
  async function scenario(f: Fixture, h: Harness): Promise<Record<string, string>> {
    // Merged: pushed, then its commit went into origin/main.
    const merged = await workbenchWithCommit(h, "feature/merged", "m.txt");
    sh(merged, "push", "-q", "-u", "origin", "feature/merged");
    sh(merged, "push", "-q", "origin", "feature/merged:main");
    // Gone: pushed with an upstream, the remote branch deleted (not merged); an untracked file and its commit on no remote.
    const gone = await workbenchWithCommit(h, "feature/gone", "g.txt");
    sh(gone, "push", "-q", "-u", "origin", "feature/gone");
    sh(f.origin, "branch", "-D", "feature/gone");
    write(gone, "scratch.txt", "wip\n");
    // Never pushed, no own commit (its tip IS on origin/main): not done.
    await h.engine.request({ type: "workbench_create", branch: "feature/local", setup: false });
    // Tracks origin/main it was made from (not its own name), no own commit: never pushed, not done.
    const tracking = join(f.managed, "tracking");
    sh(f.dir, "worktree", "add", "-q", "--track", "-b", "feature/tracking", tracking, "origin/main");
    // Pushed, more work, upstream there: not done.
    const wip = await workbenchWithCommit(h, "feature/wip", "w.txt");
    sh(wip, "push", "-q", "-u", "origin", "feature/wip");
    // A live session holds the merged one.
    const gitDir = sh(merged, "rev-parse", "--absolute-git-dir").trim();
    await acquireLock(gitDir, { pid: process.pid, client: "test", host: "here", token: "other" });
    return { merged, gone, wip };
  }

  it("fetches with --prune, then lists merged and gone workbenches with their warnings; never-pushed and unfinished ones are not listed", async () => {
    const f = fixture();
    const h = await open(f);
    const p = await scenario(f, h);
    // Without the fetch: origin/main has not seen the merge here and origin/feature/gone is still there.
    sh(f.dir, "update-ref", "refs/remotes/origin/main", sh(f.dir, "rev-parse", "main").trim());
    sh(f.dir, "update-ref", "refs/remotes/origin/feature/gone", sh(f.dir, "rev-parse", "feature/gone").trim());
    expect((await h.engine.request({ type: "workbench_done_scan", fetch: false })).items).toEqual([]);

    const reply = await h.engine.request({ type: "workbench_done_scan" });
    expect(reply.type).toBe("workbench_done");
    // In `git worktree list` order.
    expect(reply.items).toEqual([
      { path: p.gone, branch: "feature/gone", reason: "gone", dirty: true, unpushed: 1, locked: false, head: sh(p.gone, "rev-parse", "HEAD").trim() },
      { path: p.merged, branch: "feature/merged", reason: "merged", dirty: false, unpushed: 0, locked: true, head: sh(p.merged, "rev-parse", "HEAD").trim() },
    ]);
    // The prune reached the remote-tracking refs.
    expect(sh(f.dir, "for-each-ref", "refs/remotes/origin/feature/gone").trim()).toBe("");
    // A fetch that fails goes on with what is local.
    sh(f.dir, "remote", "set-url", "origin", join(f.base, "no-such-origin.git"));
    expect((await h.engine.request({ type: "workbench_done_scan" })).items.map((i) => i.branch)).toEqual(["feature/gone", "feature/merged"]);
  });

  it("a merged PR (gh, on the remote's host and repository) wins over the other reasons; when gh fails the git reasons still count", async () => {
    const f = fixture();
    const bin = realpathSync(makeTempDir("rg-taskwb-bin"));
    dirs.push(bin);
    const calls = join(bin, "calls.jsonl");
    const js = `
if (args[0] === "--version") { fs.writeSync(1, "gh version 2.0.0 (fake)\\n"); process.exit(0); }
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
if (fs.existsSync(${JSON.stringify(join(bin, "fail"))})) { fs.writeSync(2, "HTTP 401: Bad credentials\\n"); process.exit(1); }
const head = args[args.indexOf("--head") + 1];
fs.writeSync(1, head === "feature/squashed" ? JSON.stringify([{ number: 12 }]) : "[]");
`;
    const fake = makeFakeExe(bin, "gh", js);
    try {
      const h = makeHarness();
      harnesses.push(h);
      await h.hello({ worktreeRoot: f.managed, ghPath: fake.path });
      await h.open(f.dir);
      // Squash-merged: its commit never reached origin/main as such, and its remote branch was deleted.
      const squashed = await workbenchWithCommit(h, "feature/squashed", "s.txt");
      sh(squashed, "push", "-q", "-u", "origin", "feature/squashed");
      sh(f.origin, "branch", "-D", "feature/squashed");
      const gone = await workbenchWithCommit(h, "feature/gone", "g.txt");
      sh(gone, "push", "-q", "-u", "origin", "feature/gone");
      sh(f.origin, "branch", "-D", "feature/gone");
      await h.engine.request({ type: "workbench_done_scan" });
      // The remote's URL now names a GitHub repository (no fetch from it any more).
      sh(f.dir, "remote", "set-url", "origin", "https://github.com/acme/widgets.git");
      const reply = await h.engine.request({ type: "workbench_done_scan", fetch: false });
      const tip = (dir: string) => sh(dir, "rev-parse", "HEAD").trim();
      expect(reply.items).toEqual([
        { path: gone, branch: "feature/gone", reason: "gone", dirty: false, unpushed: 1, locked: false, head: tip(gone) },
        { path: squashed, branch: "feature/squashed", reason: "pr_merged", pr: 12, dirty: false, unpushed: 1, locked: false, head: tip(squashed) },
      ]);
      const argv = readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
      expect(argv).toContainEqual(["pr", "list", "--repo", "github.com/acme/widgets", "--head", "feature/squashed", "--state", "merged", "--json", "number", "--limit", "1"]);
      expect(argv).toHaveLength(2);

      // gh fails (no login): the git reasons still count, no PR is listed.
      writeFileSync(join(bin, "fail"), "");
      const failed = await h.engine.request({ type: "workbench_done_scan", fetch: false });
      expect(failed.items.map((i) => [i.branch, i.reason])).toEqual([["feature/gone", "gone"], ["feature/squashed", "gone"]]);

      // A scan that finds the merged PR lets the remove delete the squash-merged branch (-D for that very tip only, the
      // `head` the client acted on); the gone one, unmerged to git, is kept.
      rmSync(join(bin, "fail"));
      await h.engine.request({ type: "workbench_done_scan", fetch: false });
      expect(await resultOf(h, { type: "workbench_remove", id: "s1", path: squashed, deleteBranch: true, head: tip(squashed) })).toEqual({ type: "result", id: "s1", ok: true });
      expect(sh(f.dir, "branch", "--list", "feature/squashed").trim()).toBe("");
      const keptGone = await resultOf(h, { type: "workbench_remove", id: "s2", path: gone, deleteBranch: true });
      expect((keptGone as { branchKept?: string }).branchKept).toMatch(/not fully merged/);
      expect(sh(f.dir, "branch", "--list", "feature/gone").trim()).toContain("feature/gone");
    } finally {
      fake.restore();
    }
  });
});

describe("§75.3 workbench_remove {head}", () => {
  it("a commit made after the row the client acted on is never removed: another HEAD is refused (even with force), and a later scan's tip does not stand in for it", async () => {
    const f = fixture();
    const bin = realpathSync(makeTempDir("rg-taskwb-bin"));
    dirs.push(bin);
    const fake = makeFakeExe(bin, "gh", `
if (args[0] === "--version") { fs.writeSync(1, "gh version 2.0.0 (fake)\\n"); process.exit(0); }
fs.writeSync(1, JSON.stringify([{ number: 12 }]));
`);
    try {
      const h = makeHarness();
      harnesses.push(h);
      await h.hello({ worktreeRoot: f.managed, ghPath: fake.path });
      await h.open(f.dir);
      const wt = await workbenchWithCommit(h, "feature/squashed", "s.txt");
      sh(wt, "push", "-q", "-u", "origin", "feature/squashed");
      sh(f.dir, "remote", "set-url", "origin", "https://github.com/acme/widgets.git");
      // The sheet opens on this scan: a merged PR, nothing to lose.
      const ticked = (await h.engine.request({ type: "workbench_done_scan", fetch: false })).items.find((i) => i.path === wt)!;
      expect(ticked).toMatchObject({ reason: "pr_merged", dirty: false, unpushed: 0 });
      // Another branch made there at the same commit: not the branch the user saw, so not removed either.
      sh(wt, "switch", "-q", "-c", "feature/other");
      const switched = await resultOf(h, { type: "workbench_remove", id: "h-branch", path: wt, deleteBranch: true, force: true, head: ticked.head, branch: ticked.branch });
      expect(switched).toMatchObject({ ok: false, code: "worktree_head_changed" });
      expect(existsSync(wt)).toBe(true);
      expect(sh(f.dir, "branch", "--list", "feature/other").trim()).toContain("feature/other");
      sh(wt, "switch", "-q", "feature/squashed");
      sh(f.dir, "branch", "-q", "-D", "feature/other");
      // While it is open: a new commit there, and the hourly scan (which renews the merged PR's tip in the engine).
      write(wt, "late.txt", "late\n");
      sh(wt, "add", "-A");
      sh(wt, "commit", "-qm", "late work");
      const late = sh(wt, "rev-parse", "HEAD").trim();
      await h.engine.request({ type: "workbench_done_scan", fetch: false });

      for (const force of [false, true]) {
        const r = await resultOf(h, { type: "workbench_remove", id: `h-${force}`, path: wt, deleteBranch: true, force, head: ticked.head });
        expect(r).toMatchObject({ ok: false, code: "worktree_head_changed" });
        expect(existsSync(join(wt, "late.txt"))).toBe(true);
        expect(sh(f.dir, "rev-parse", "refs/heads/feature/squashed").trim()).toBe(late);
      }
      // Without a head the engine does not vouch for the tip: git's own check, so the late commit stays on its branch.
      const plain = await resultOf(h, { type: "workbench_remove", id: "h-none", path: wt, deleteBranch: true });
      expect((plain as { branchKept?: string }).branchKept).toMatch(/not fully merged/);
      expect(sh(f.dir, "rev-parse", "refs/heads/feature/squashed").trim()).toBe(late);

      // The branch moves while the remove runs (a commit from elsewhere): -D would take it; only the tip acted on goes.
      sh(f.dir, "worktree", "add", "-q", wt, "feature/squashed");
      const acted = (await h.engine.request({ type: "workbench_done_scan", fetch: false })).items.find((i) => i.path === wt)!;
      expect(acted.head).toBe(late);
      let racing = "";
      during.remove = () => {
        racing = sh(f.dir, "commit-tree", "-p", late, "-m", "from elsewhere", `${late}^{tree}`).trim();
        sh(f.dir, "update-ref", "refs/heads/feature/squashed", racing);
      };
      const raced = await resultOf(h, { type: "workbench_remove", id: "h-race", path: wt, deleteBranch: true, force: true, head: acted.head, branch: acted.branch });
      expect(raced).toMatchObject({ ok: true });
      expect((raced as { branchKept?: string }).branchKept).toMatch(/feature\/squashed/);
      expect(sh(f.dir, "rev-parse", "refs/heads/feature/squashed").trim()).toBe(racing);
      during.remove = null;
      // Not moved: it goes, its config too.
      sh(f.dir, "update-ref", "refs/heads/feature/squashed", late);
      sh(f.dir, "worktree", "add", "-q", wt, "feature/squashed");
      const again = (await h.engine.request({ type: "workbench_done_scan", fetch: false })).items.find((i) => i.path === wt)!;
      expect(await resultOf(h, { type: "workbench_remove", id: "h-gone", path: wt, deleteBranch: true, force: true, head: again.head, branch: again.branch })).toEqual({ type: "result", id: "h-gone", ok: true });
      expect(sh(f.dir, "branch", "--list", "feature/squashed").trim()).toBe("");
      expect(sh(f.dir, "config", "--list")).not.toContain("branch.feature/squashed.");

      // Another worktree rebasing the branch (its HEAD detached, the branch named in rebase-merge/head-name): kept, as -D keeps it.
      const rebasing = await workbenchWithCommit(h, "feature/rebasing", "r.txt");
      const other = join(f.managed, "other");
      sh(f.dir, "worktree", "add", "-q", "--detach", other, "feature/rebasing");
      const gitDirOf = (dir: string) => sh(dir, "rev-parse", "--absolute-git-dir").trim();
      const rebaseDir = join(gitDirOf(other), "rebase-merge");
      mkdirSync(rebaseDir, { recursive: true });
      writeFileSync(join(rebaseDir, "head-name"), "refs/heads/feature/rebasing\n");
      const tipR = sh(rebasing, "rev-parse", "HEAD").trim();
      const keptR = await resultOf(h, { type: "workbench_remove", id: "h-rebase", path: rebasing, deleteBranch: true, force: true, head: tipR, branch: "feature/rebasing" });
      expect((keptR as { branchKept?: string }).branchKept).toMatch(/used by worktree at/);
      expect(sh(f.dir, "rev-parse", "refs/heads/feature/rebasing").trim()).toBe(tipR);
      // Bisecting it there instead (BISECT_START holds the plain name): kept too.
      rmSync(rebaseDir, { recursive: true, force: true });
      writeFileSync(join(gitDirOf(other), "BISECT_START"), "feature/rebasing\n");
      sh(f.dir, "worktree", "add", "-q", rebasing, "feature/rebasing");
      const keptB = await resultOf(h, { type: "workbench_remove", id: "h-bisect", path: rebasing, deleteBranch: true, force: true, head: tipR, branch: "feature/rebasing" });
      expect((keptB as { branchKept?: string }).branchKept).toMatch(/used by worktree at/);
      expect(sh(f.dir, "rev-parse", "refs/heads/feature/rebasing").trim()).toBe(tipR);
    } finally {
      fake.restore();
    }
  });
});
