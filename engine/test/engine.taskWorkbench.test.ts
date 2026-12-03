import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ResultEvent } from "../src/protocol.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §75.3: an existing task workbench, an existing branch, removing a workbench with its branch. */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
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
