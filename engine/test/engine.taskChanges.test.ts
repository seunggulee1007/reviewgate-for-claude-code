import { chmodSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit, type GitOptions } from "../src/git/exec.js";
import { applyAndDrop, leftOnMessage, leftOnOf, stashPaths } from "../src/git/leftChanges.js";
import { folderPart, freeFolder } from "../src/git/taskStartCheck.js";
import type { Platform } from "../src/platform/index.js";
import { fakePlatform, makeHarness, type Harness } from "./helpers/engine.js";
import { fileExists, makeTempDir, read, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §82: uncommitted changes at a task start — leave them on the branch, bring them, and coming back. */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

/**
 * A bare `origin` (main, develop) and its clone `acme` on main. develop changes `dev.txt` (main has it as "dev 0") and adds
 * `develop-only.txt`; `README.md` is the same on both.
 */
function fixture(): string {
  const base = realpathSync(makeTempDir("rg-changes"));
  dirs.push(base);
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  sh(base, "init", "-q", "--bare", "-b", "main", origin);
  sh(base, "clone", "-q", "--no-local", origin, seed);
  sh(seed, "config", "user.email", "t@example.com");
  sh(seed, "config", "user.name", "T");
  write(seed, "README.md", "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n");
  write(seed, "dev.txt", "dev 0\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-qm", "init");
  sh(seed, "push", "-q", "origin", "HEAD:main");
  sh(seed, "switch", "-q", "-c", "develop");
  write(seed, "dev.txt", "dev 1\n");
  write(seed, "develop-only.txt", "d\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-qm", "develop 1");
  sh(seed, "push", "-q", "origin", "develop");
  const dir = join(base, "acme");
  sh(base, "clone", "-q", "--no-local", origin, dir);
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  return dir;
}

async function open(dir: string): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  await h.engine.request({ type: "branches" });
  return h;
}

const result = (h: Harness, id: string) => h.ofType("result").find((r) => r.id === id) as (Record<string, unknown> & { ok: boolean }) | undefined;
const leftStashes = (dir: string) => sh(dir, "stash", "list", "--format=%gs").split("\n").filter((l) => l.includes("ReviewGate: left on"));
const status = (dir: string) => sh(dir, "status", "--porcelain", "--untracked-files=all").trimEnd().split("\n").filter(Boolean).sort();

describe("§82 state.branches.uncommitted", () => {
  it("counts the changes a leave would stash — not the ones the ignore patterns hide", async () => {
    const dir = fixture();
    const h = await open(dir);
    expect(h.engine.state.branches.uncommitted).toBe(0);
    write(dir, ".omc/state.json", "{}\n");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.uncommitted).toBe(0);
    expect(h.engine.state.branches.isWorktreeDirty).toBe(true);
    write(dir, "README.md", "edited\n");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.uncommitted).toBe(2);
    expect(h.engine.state.branches.switchBlocker).toEqual({ kind: "dirtyWorktree" });
  });
});

describe("§82 create_branch {changes: bring}", () => {
  it("carries the changes over when git can; says it in the reply", async () => {
    const dir = fixture();
    const h = await open(dir);
    write(dir, "README.md", "mine\n");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    // Without `changes` it is refused as before.
    await expect(h.engine.request({ type: "create_branch", name: "feature/T-1", from: "origin/develop" })).rejects.toThrow("switch_blocked:dirtyWorktree");
    const reply = await h.engine.request({ type: "create_branch", name: "feature/T-1", from: "origin/develop", changes: "bring" });
    expect(reply).toMatchObject({ ok: true, changes: "brought" });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/T-1");
    expect(sh(dir, "rev-parse", "HEAD").trim()).toBe(sh(dir, "rev-parse", "origin/develop").trim());
    expect(read(dir, "README.md")).toBe("mine\n");
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(read(dir, "develop-only.txt")).toBe("d\n");
    expect(leftStashes(dir)).toEqual([]);
    expect(h.engine.state.project?.branch).toBe("feature/T-1");
  });

  it("refuses changes_conflict with the files when git cannot — nothing changed", async () => {
    const dir = fixture();
    const h = await open(dir);
    write(dir, "dev.txt", "my dev\n");
    write(dir, "develop-only.txt", "mine too\n"); // untracked here, tracked on develop
    await h.engine.request({ type: "branches" });
    await h.engine.handle({ type: "create_branch", name: "feature/T-2", from: "origin/develop", changes: "bring", id: "b" });
    const r = result(h, "b");
    expect(r).toMatchObject({ ok: false, code: "changes_conflict" });
    expect(String(r?.error)).toMatch(/^changes_conflict:/);
    expect([...(r?.paths as string[])].sort()).toEqual(["dev.txt", "develop-only.txt"]);
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(sh(dir, "branch", "--list", "feature/T-2").trim()).toBe("");
    expect(read(dir, "dev.txt")).toBe("my dev\n");
    expect(read(dir, "develop-only.txt")).toBe("mine too\n");
  });

  it("never overwrites a gitignored file the new branch tracks — changes_conflict names it, it stays", async () => {
    const dir = fixture();
    write(dir, ".gitignore", "local.cfg\n");
    sh(dir, "add", ".gitignore");
    sh(dir, "commit", "-qm", "ignore the local config");
    sh(dir, "switch", "-q", "-c", "tracks-cfg");
    write(dir, "local.cfg", "shared\n");
    sh(dir, "add", "-f", "local.cfg");
    sh(dir, "commit", "-qm", "a shared config");
    sh(dir, "switch", "-q", "main");
    write(dir, "local.cfg", "mine\n"); // gitignored here: no stash keeps it
    const h = await open(dir);
    for (const changes of ["bring", "leave"] as const) {
      await h.engine.handle({ type: "create_branch", name: `feature/cfg-${changes}`, from: "tracks-cfg", changes, id: changes });
      expect(result(h, changes)).toMatchObject({ ok: false, code: "changes_conflict", paths: ["local.cfg"] });
      expect(read(dir, "local.cfg")).toBe("mine\n");
      expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    }
  });

  it("a turn in flight still refuses; from HEAD it is a plain new branch", async () => {
    const dir = fixture();
    const h = await open(dir);
    write(dir, "README.md", "mine\n");
    await h.engine.request({ type: "create_branch", name: "here", changes: "bring" });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("here");
    expect(read(dir, "README.md")).toBe("mine\n");
    await h.engine.handle({ type: "send", text: "go" });
    await h.engine.handle({ type: "create_branch", name: "later", from: "origin/develop", changes: "bring", id: "r" });
    expect(result(h, "r")).toMatchObject({ ok: false, error: "switch_blocked:running" });
    await h.engine.handle({ type: "create_branch", name: "later", from: "origin/develop", changes: "leave", id: "l" });
    expect(result(h, "l")).toMatchObject({ ok: false, error: "switch_blocked:running" });
    expect(leftStashes(dir)).toEqual([]);
  });
});

describe("§82 create_branch {changes: leave}", () => {
  it("stashes tracked (staged too) and untracked changes on the branch they were made on; the ignore patterns' files stay", async () => {
    const dir = fixture();
    const h = await open(dir);
    write(dir, "README.md", "staged\n");
    sh(dir, "add", "README.md");
    write(dir, "dev.txt", "mine\n");
    write(dir, "notes.md", "n\n");
    write(dir, "docs/plan.md", "p\n");
    write(dir, ".omc/state.json", "{}\n");
    await h.engine.request({ type: "branches" });
    const reply = await h.engine.request({ type: "create_branch", name: "feature/T-3", from: "origin/develop", fetch: true, changes: "leave" });
    expect(reply).toMatchObject({ ok: true, changes: "left" });
    const stash = (reply as { stash?: string }).stash!;
    expect(stash).toMatch(/^[0-9a-f]{40}$/);
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/T-3");
    expect(read(dir, "dev.txt")).toBe("dev 1\n"); // develop's, not the change left behind
    expect(fileExists(join(dir, "notes.md"))).toBe(false);
    expect(fileExists(join(dir, "docs/plan.md"))).toBe(false);
    expect(read(dir, ".omc/state.json")).toBe("{}\n"); // the tool's folder came along
    expect(status(dir)).toEqual(["?? .omc/state.json"]);
    expect(leftStashes(dir)).toEqual([expect.stringMatching(/^On main: ReviewGate: left on main \(rg-[0-9a-f]{8}\)$/)]);
    expect(h.engine.state.branches.leftChanges).toBeUndefined(); // not this branch's

    // Back on main: the state says what was left there.
    await h.engine.request({ type: "switch_branch", name: "main" });
    const left = h.engine.state.branches.leftChanges;
    expect(left).toHaveLength(1);
    expect(left![0]).toMatchObject({ stash, branch: "main" });
    expect(left![0]!.paths).toEqual(["README.md", "dev.txt", "docs/plan.md", "notes.md"]);
    expect(typeof left![0]!.at).toBe("string");

    // 되돌리기: exactly that stash, the staged part staged again.
    await h.engine.request({ type: "restore_left_changes", stash });
    expect(read(dir, "README.md")).toBe("staged\n");
    expect(read(dir, "dev.txt")).toBe("mine\n");
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(read(dir, "docs/plan.md")).toBe("p\n");
    expect(status(dir)).toEqual(["?? .omc/state.json", "?? docs/plan.md", "?? notes.md", "M  README.md", " M dev.txt"].sort());
    expect(leftStashes(dir)).toEqual([]);
    expect(h.engine.state.branches.leftChanges).toBeUndefined();
  });

  it("a clean tree stashes nothing; the reply says nothing about changes", async () => {
    const dir = fixture();
    const h = await open(dir);
    const reply = await h.engine.request({ type: "create_branch", name: "feature/T-4", from: "origin/develop", changes: "leave" });
    expect(reply).toEqual(expect.objectContaining({ ok: true }));
    expect((reply as { changes?: string }).changes).toBeUndefined();
    expect(leftStashes(dir)).toEqual([]);
  });

  it("a switch that fails after the stash puts the changes back before refusing", async () => {
    const dir = fixture();
    const h = await open(dir);
    sh(dir, "branch", "taken");
    write(dir, "README.md", "staged\n");
    sh(dir, "add", "README.md");
    write(dir, "dev.txt", "mine\n");
    write(dir, "notes.md", "n\n");
    const before = status(dir);
    await h.engine.request({ type: "branches" });
    await h.engine.handle({ type: "create_branch", name: "taken", from: "origin/develop", changes: "leave", id: "t" });
    expect(result(h, "t")).toMatchObject({ ok: false, code: "branch_failed" });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(status(dir)).toEqual(before);
    expect(read(dir, "dev.txt")).toBe("mine\n");
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(leftStashes(dir)).toEqual([]);

    // A tracked file the ignore patterns hide stays (it is not left) — git refuses the switch for it: put back, changes_conflict.
    sh(dir, "reset", "-q", "--hard");
    sh(dir, "clean", "-qfd");
    write(dir, ".omc/tracked.txt", "v1\n");
    sh(dir, "add", "-f", ".omc/tracked.txt");
    sh(dir, "commit", "-qm", "tool file");
    sh(dir, "switch", "-q", "-c", "tool-v2", "origin/develop");
    write(dir, ".omc/tracked.txt", "v2\n");
    sh(dir, "add", "-f", ".omc/tracked.txt");
    sh(dir, "commit", "-qm", "tool file v2");
    sh(dir, "switch", "-q", "main");
    write(dir, ".omc/tracked.txt", "mine\n");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    await h.engine.handle({ type: "create_branch", name: "feature/T-5", from: "tool-v2", changes: "leave", id: "c" });
    expect(result(h, "c")).toMatchObject({ ok: false, code: "changes_conflict", paths: [".omc/tracked.txt"] });
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(read(dir, ".omc/tracked.txt")).toBe("mine\n");
    expect(leftStashes(dir)).toEqual([]);
    expect(sh(dir, "branch", "--list", "feature/T-5").trim()).toBe("");
  });

  it("a staged change the ignore patterns hide is left with the rest — a stash records the whole index", async () => {
    const dir = fixture();
    write(dir, ".omc/tracked.txt", "v1\n");
    sh(dir, "add", "-f", ".omc/tracked.txt");
    sh(dir, "commit", "-qm", "tool file");
    const h = await open(dir);
    write(dir, ".omc/tracked.txt", "v2\n");
    sh(dir, "add", "-f", ".omc/tracked.txt");
    write(dir, "README.md", "mine\n");
    await h.engine.request({ type: "branches" });
    const reply = (await h.engine.request({ type: "create_branch", name: "feature/T-11", from: "origin/develop", changes: "leave" })) as { stash: string };
    expect(status(dir)).toEqual([]);
    await h.engine.request({ type: "switch_branch", name: "main" });
    expect([...(h.engine.state.branches.leftChanges?.[0]?.paths ?? [])].sort()).toEqual([".omc/tracked.txt", "README.md"]);
    await h.engine.request({ type: "restore_left_changes", stash: reply.stash });
    expect(status(dir)).toEqual([" M README.md", "M  .omc/tracked.txt"]);
    expect(leftStashes(dir)).toEqual([]);
  });
});

/** Kills a `!` command's process group (it runs detached), as the real platform's tree kill does. */
const shellPlatform: Platform = {
  ...fakePlatform,
  killTree: async (pid) => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* gone */
    }
  },
};

describe.runIf(process.platform !== "win32")("§82 the review after changes were set aside or put back", () => {
  /** What the next turn's review lists after `!true` made the gate carry its base (§67.2), then `act`. */
  async function nextReview(h: Harness, act: () => Promise<unknown>): Promise<string[]> {
    await h.engine.request({ type: "shell_run", command: "true" });
    await h.waitFor((st) => st.session.shell === null, "the command ended");
    await act();
    await h.engine.request({ type: "send", text: "go" });
    await h.waitFor((st) => st.gate.phase === "running", "the turn running");
    h.session().emitTurnEnd();
    const s = await h.waitFor((st) => st.gate.turnEndTree !== null && st.gate.phase !== "collecting" && st.gate.phase !== "running", "the collection");
    return s.changedFiles.map((f) => f.path);
  }

  it("the changes left behind (and put back) are never the next turn's — a carried base is taken again", async () => {
    const h = makeHarness({ platform: shellPlatform, env: { CLAUDE_CONFIG_DIR: "/nonexistent/reviewgate-test-claude-config", SHELL: "/bin/sh", PATH: process.env.PATH ?? "/usr/bin:/bin" } });
    harnesses.push(h);
    const dir = fixture();
    await h.hello();
    await h.open(dir);
    write(dir, "README.md", "my work in progress\n");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    let stash = "";
    const left = await nextReview(h, async () => {
      stash = ((await h.engine.request({ type: "create_branch", name: "feature/T-9", from: "origin/develop", changes: "leave" })) as { stash: string }).stash;
    });
    expect(left).toEqual([]);
    expect(read(dir, "README.md")).toBe("line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n");

    // Back on main, 되돌리기 after another `!` command: the changes put back are not the next turn's either.
    await h.engine.request({ type: "finish_review" });
    await h.engine.request({ type: "switch_branch", name: "main" });
    const back = await nextReview(h, () => h.engine.request({ type: "restore_left_changes", stash }));
    expect(back).toEqual([]);
    expect(read(dir, "README.md")).toBe("my work in progress\n");
    expect(read(dir, "notes.md")).toBe("n\n");
  });
});

describe("§82 restore_left_changes", () => {
  async function leftOnMain(): Promise<{ dir: string; h: Harness; stash: string }> {
    const dir = fixture();
    const h = await open(dir);
    write(dir, "README.md", "line 1 mine\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    const reply = await h.engine.request({ type: "create_branch", name: "feature/T-6", from: "origin/develop", changes: "leave" });
    await h.engine.request({ type: "switch_branch", name: "main" });
    return { dir, h, stash: (reply as { stash: string }).stash };
  }

  it("local changes in its files refuse restore_conflict:local — the stash and the files stay", async () => {
    const { dir, h, stash } = await leftOnMain();
    write(dir, "README.md", "new work\n");
    await h.engine.handle({ type: "restore_left_changes", stash, id: "r" });
    expect(result(h, "r")).toMatchObject({ ok: false, error: "restore_conflict:local", code: "restore_conflict", paths: ["README.md"] });
    expect(read(dir, "README.md")).toBe("new work\n");
    expect(fileExists(join(dir, "notes.md"))).toBe(false);
    expect(leftStashes(dir)).toHaveLength(1);
    // An untracked file of the stash already on disk is in the way too.
    sh(dir, "checkout", "--", "README.md");
    write(dir, "notes.md", "other\n");
    await h.engine.handle({ type: "restore_left_changes", stash, id: "u" });
    expect(result(h, "u")).toMatchObject({ ok: false, code: "restore_conflict", paths: ["notes.md"] });
    expect(read(dir, "notes.md")).toBe("other\n");
    expect(leftStashes(dir)).toHaveLength(1);
  });

  it("the branch changed the same lines since: restore_conflict:branch, nothing changed; other lines merge", async () => {
    const { dir, h, stash } = await leftOnMain();
    write(dir, "README.md", "line 1 theirs\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n");
    sh(dir, "commit", "-qam", "main moves on");
    await h.engine.request({ type: "branches" });
    await h.engine.handle({ type: "restore_left_changes", stash, id: "b" });
    expect(result(h, "b")).toMatchObject({ ok: false, error: "restore_conflict:branch", paths: ["README.md"] });
    expect(status(dir)).toEqual([]);
    expect(leftStashes(dir)).toHaveLength(1);
    expect(h.engine.state.branches.leftChanges).toHaveLength(1);

    // Undo that commit's line 1, change line 8 instead: the stash's line 1 merges with it.
    write(dir, "README.md", "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8 theirs\n");
    sh(dir, "commit", "-qam", "main changes another line");
    await h.engine.request({ type: "restore_left_changes", stash });
    expect(read(dir, "README.md")).toBe("line 1 mine\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8 theirs\n");
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(leftStashes(dir)).toEqual([]);
  });

  it("a file .gitattributes keeps from merging (-merge, binary, a driver) is a conflict even when its lines would merge", async () => {
    const { dir, h, stash } = await leftOnMain();
    write(dir, ".gitattributes", "README.md -merge\n");
    write(dir, "README.md", "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8 theirs\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "main changes another line, and README.md is not merged");
    await h.engine.request({ type: "branches" });
    await h.engine.handle({ type: "restore_left_changes", stash, id: "a" });
    expect(result(h, "a")).toMatchObject({ ok: false, error: "restore_conflict:branch", paths: ["README.md"] });
    expect(status(dir)).toEqual([]);
    expect(leftStashes(dir)).toHaveLength(1);
  });

  it("a stash that is not this branch's ReviewGate stash is stash_not_found", async () => {
    const { dir, h, stash } = await leftOnMain();
    await expect(h.engine.request({ type: "restore_left_changes", stash: "0".repeat(40) })).rejects.toThrow("stash_not_found");
    await expect(h.engine.request({ type: "restore_left_changes", stash: "not a sha" })).rejects.toThrow("stash_not_found");
    await h.engine.request({ type: "switch_branch", name: "feature/T-6" });
    await expect(h.engine.request({ type: "restore_left_changes", stash })).rejects.toThrow("stash_not_found");
    write(dir, "x.txt", "user's own\n");
    sh(dir, "stash", "push", "-q", "-u", "-m", "my own work");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.leftChanges).toBeUndefined(); // the user's own stash is not ReviewGate's
    sh(dir, "switch", "-q", "main");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.leftChanges?.map((l) => l.stash)).toEqual([stash]);
  });
});

describe("§82.2 (0.6.1) left changes whose branch is gone", () => {
  /** Changes left on feature/T-7, then the user is on main. */
  async function leftOnFeature(): Promise<{ dir: string; h: Harness; stash: string }> {
    const dir = fixture();
    const h = await open(dir);
    sh(dir, "switch", "-q", "-c", "feature/T-7");
    write(dir, "notes.md", "n\n");
    write(dir, "README.md", "line 1 mine\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n");
    await h.engine.request({ type: "branches" });
    const reply = await h.engine.request({ type: "switch_branch", name: "main", changes: "leave" });
    return { dir, h, stash: (reply as { stash: string }).stash };
  }

  it("renamed or deleted: still listed (orphaned, its old name, after this branch's own) — restored onto this branch", async () => {
    const { dir, h, stash } = await leftOnFeature();
    expect(h.engine.state.branches.leftChanges).toBeUndefined(); // feature/T-7 is there: its entries are its own
    sh(dir, "branch", "-m", "feature/T-7", "feature/T-7-renamed");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.leftChanges).toEqual([{ stash, branch: "feature/T-7", at: expect.any(String), paths: ["README.md", "notes.md"], fileCount: 2, orphaned: true }]);
    // This branch's own come first.
    write(dir, "dev.txt", "here\n");
    const own = (await h.engine.request({ type: "create_branch", name: "feature/T-8", changes: "leave" })) as { stash: string };
    await h.engine.request({ type: "switch_branch", name: "main" });
    expect(h.engine.state.branches.leftChanges?.map((l) => [l.branch, l.orphaned ?? false])).toEqual([["main", false], ["feature/T-7", true]]);
    expect(h.engine.state.branches.leftChanges?.[0]?.stash).toBe(own.stash);
    // 되돌리기 puts it back on the branch checked out now.
    await h.engine.request({ type: "restore_left_changes", stash });
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(read(dir, "README.md")).toContain("line 1 mine");
    expect(h.engine.state.branches.leftChanges?.map((l) => l.stash)).toEqual([own.stash]);
  });

  it("lists the newest 20 left on a name that is gone — after this branch's own, which are never cut", async () => {
    const dir = fixture();
    const h = await open(dir);
    for (let i = 1; i <= 23; i++) {
      write(dir, "notes.md", `n ${i}\n`);
      sh(dir, "stash", "push", "-q", "-u", "-m", leftOnMessage(i === 2 ? "main" : `gone/${i}`));
    }
    await h.engine.request({ type: "branches" });
    const left = h.engine.state.branches.leftChanges ?? [];
    expect(left.map((l) => l.branch)).toEqual(["main", ...Array.from({ length: 20 }, (_, k) => `gone/${23 - k}`)]);
    expect(left.every((l) => l.paths.length === 1 && l.fileCount === 1)).toBe(true);
  });

  it("left on a detached HEAD: named after its commit, listed elsewhere as detached (not a branch that is gone)", async () => {
    const dir = fixture();
    const h = await open(dir);
    sh(dir, "switch", "-q", "--detach", "HEAD");
    const short = sh(dir, "rev-parse", "--short", "HEAD").trim();
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    await h.engine.request({ type: "create_branch", name: "feature/T-9", changes: "leave" });
    expect(h.engine.state.branches.leftChanges).toEqual([
      { stash: expect.any(String), branch: short, at: expect.any(String), paths: ["notes.md"], fileCount: 1, orphaned: true, detached: true },
    ]);
    // A deleted branch whose name merely looks like hex (no such commit) is gone, not detached.
    write(dir, "README.md", "x\n");
    sh(dir, "stash", "push", "-q", "-m", leftOnMessage("cafe1234"));
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.leftChanges?.map((l) => [l.branch, l.detached ?? false])).toEqual([["cafe1234", false], [short, true]]);
  });

  it("fileCount counts every file of an entry; paths stops at 50", async () => {
    const dir = fixture();
    const h = await open(dir);
    for (let i = 0; i < 55; i++) write(dir, `many/f${String(i).padStart(2, "0")}.txt`, `${i}\n`);
    sh(dir, "stash", "push", "-q", "-u", "-m", leftOnMessage("gone/many"));
    await h.engine.request({ type: "branches" });
    const [entry] = h.engine.state.branches.leftChanges ?? [];
    expect(entry?.paths).toHaveLength(50);
    expect(entry?.fileCount).toBe(55);
  });

  it("a branch with a tag of the same name is still that branch: left on `release`, not `heads/release`, and its own", async () => {
    const dir = fixture();
    const h = await open(dir);
    sh(dir, "switch", "-q", "-c", "release");
    sh(dir, "tag", "release");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    await h.engine.request({ type: "switch_branch", name: "main", changes: "leave" });
    expect(leftStashes(dir)).toEqual([expect.stringMatching(/ReviewGate: left on release \(rg-[0-9a-f]+\)$/)]);
    expect(h.engine.state.branches.leftChanges).toBeUndefined(); // the branch is there: not orphaned
    await h.engine.request({ type: "switch_branch", name: "release" });
    expect(h.engine.state.branches.leftChanges?.map((l) => [l.branch, l.orphaned ?? false])).toEqual([["release", false]]);
  });

  it("drop_left_changes: 버리기 drops exactly that entry, nothing else changes; not a listed entry is stash_not_found", async () => {
    const { dir, h, stash } = await leftOnFeature();
    // While its branch is there it is not listed here: not this window's to drop.
    await expect(h.engine.request({ type: "drop_left_changes", stash })).rejects.toThrow("stash_not_found");
    sh(dir, "branch", "-D", "-q", "feature/T-7");
    write(dir, "x.txt", "user's own\n");
    sh(dir, "stash", "push", "-q", "-u", "-m", "my own work");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.leftChanges?.map((l) => l.stash)).toEqual([stash]);
    write(dir, "README.md", "work in progress\n");
    await h.engine.request({ type: "drop_left_changes", stash });
    expect(h.engine.state.branches.leftChanges).toBeUndefined();
    expect(sh(dir, "stash", "list", "--format=%gs").trim()).toBe("On main: my own work"); // the user's own stays
    expect(read(dir, "README.md")).toBe("work in progress\n");
    expect(fileExists(join(dir, "notes.md"))).toBe(false);
    await expect(h.engine.request({ type: "drop_left_changes", stash })).rejects.toThrow("stash_not_found");
    await expect(h.engine.request({ type: "drop_left_changes", stash: "not a sha" })).rejects.toThrow("stash_not_found");
  });
});

describe("§82 switch_branch {changes}", () => {
  it("leave: the changes stay on the branch they were made on, the switch goes; bring: they come along", async () => {
    const dir = fixture();
    const h = await open(dir);
    sh(dir, "branch", "feature/old", "origin/develop");
    write(dir, "README.md", "mine\n");
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    await expect(h.engine.request({ type: "switch_branch", name: "feature/old" })).rejects.toThrow("switch_blocked:dirtyWorktree");
    const reply = await h.engine.request({ type: "switch_branch", name: "feature/old", changes: "leave" });
    expect(reply).toMatchObject({ ok: true, changes: "left" });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/old");
    expect(read(dir, "README.md")).toBe("line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n");
    expect(fileExists(join(dir, "notes.md"))).toBe(false);
    await h.engine.request({ type: "switch_branch", name: "main" });
    expect(h.engine.state.branches.leftChanges?.map((l) => l.paths)).toEqual([["README.md", "notes.md"]]);

    write(dir, "notes.md", "carried\n");
    await h.engine.request({ type: "branches" });
    expect(await h.engine.request({ type: "switch_branch", name: "feature/old", changes: "bring" })).toMatchObject({ ok: true, changes: "brought" });
    expect(read(dir, "notes.md")).toBe("carried\n");
    // To the branch that is checked out: nothing to do, nothing left.
    expect(await h.engine.request({ type: "switch_branch", name: "feature/old", changes: "leave" })).toEqual(expect.objectContaining({ ok: true }));
    expect(read(dir, "notes.md")).toBe("carried\n");
    expect(leftStashes(dir)).toHaveLength(1);
  });
});

describe("§82 requireFetch", () => {
  it("a failed fetch is refused even with a local copy; without it the local copy is used as before; nothing is left", async () => {
    const dir = fixture();
    const h = await open(dir);
    sh(dir, "remote", "set-url", "origin", join(dirname(dir), "gone.git"));
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    await h.engine.handle({ type: "create_branch", name: "feature/T-7", from: "origin/develop", fetch: true, requireFetch: true, changes: "leave", id: "f" });
    expect(result(h, "f")).toMatchObject({ ok: false, code: "fetch_failed" });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(read(dir, "notes.md")).toBe("n\n");
    expect(leftStashes(dir)).toEqual([]);
    await h.engine.handle({ type: "workbench_create", branch: "feature/T-8", from: "origin/develop", fetch: true, requireFetch: true, setup: false, id: "w" });
    expect(result(h, "w")).toMatchObject({ ok: false, code: "fetch_failed" });
    // "가지고 있는 origin/develop로 시작": no fetch.
    expect(await h.engine.request({ type: "create_branch", name: "feature/T-7", from: "origin/develop", changes: "leave" })).toMatchObject({ ok: true, changes: "left" });
    expect(sh(dir, "rev-parse", "HEAD").trim()).toBe(sh(dir, "rev-parse", "origin/develop").trim());
    // Without requireFetch a failed fetch still goes on from the local copy (§75.3).
    await h.engine.request({ type: "create_branch", name: "feature/T-9", from: "origin/develop", fetch: true });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/T-9");
  });
});

describe("§82 workbench_create into a folder that is there", () => {
  it("takes an empty folder; refuses one with something in it", async () => {
    const dir = fixture();
    const h = await open(dir);
    const empty = join(dirname(dir), "acme-empty");
    mkdirSync(empty);
    await h.engine.request({ type: "workbench_create", branch: "feature/e-1", path: empty, setup: false });
    expect(sh(empty, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/e-1");
    const taken = join(dirname(dir), "acme-taken");
    write(taken, "keep.txt", "k\n");
    await expect(h.engine.request({ type: "workbench_create", branch: "feature/e-2", path: taken, setup: false })).rejects.toThrow(`path_exists:${taken}`);
    expect(read(taken, "keep.txt")).toBe("k\n");
  });

  it("a workbench whose folder was deleted holds neither its branch nor its folder — the check says so, the create clears it", async () => {
    const dir = fixture();
    const h = await open(dir);
    const gone = join(dirname(dir), "acme-gone");
    sh(dir, "worktree", "add", "-q", "-b", "feature/g-1", gone);
    removeDir(gone);
    const check = (await h.engine.request({ type: "task_start_check", path: dir, branch: "feature/g-1", folder: gone })) as Record<string, any>;
    expect(check.branch).toMatchObject({ exists: true, worktree: null });
    expect(check.folder).toMatchObject({ path: gone, state: "free" });
    await h.engine.request({ type: "workbench_create", branch: "feature/g-1", path: gone, setup: false });
    expect(sh(gone, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/g-1");
    // A new branch into the folder of a deleted one.
    removeDir(gone);
    await h.engine.request({ type: "workbench_create", branch: "feature/g-2", path: gone, setup: false });
    expect(sh(gone, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/g-2");
  });
});

describe("§82 the shared stash stack", () => {
  /** The stash list as `<commit> <subject>` lines, newest first. */
  const stashList = (dir: string) => sh(dir, "stash", "list", "--format=%H %gs").split("\n").filter(Boolean);
  const git = (dir: string, before?: (args: string[]) => void) => ({
    root: dir,
    git: async (args: string[], opts: GitOptions = {}) => {
      before?.(args);
      return runGit(dir, args, { ...opts, allowFailure: true });
    },
  });

  it("a ReviewGate stash carries a token of its own; the old message reads too", () => {
    const a = leftOnMessage("main");
    expect(a).toMatch(/^ReviewGate: left on main \(rg-[0-9a-f]{8}\)$/);
    expect(leftOnMessage("main")).not.toBe(a);
    expect(leftOnOf(`On main: ${a}`)).toBe("main");
    expect(leftOnOf("On (no branch): ReviewGate: left on 1a2b3c4")).toBe("1a2b3c4");
    expect(leftOnOf("On main: my own work")).toBeNull();
    expect(leftOnOf("WIP on main: 1a2b3c4 init")).toBeNull();
  });

  it("restores and drops exactly its own entry with another one pushed on top in between", async () => {
    const dir = fixture();
    const h = await open(dir);
    write(dir, "README.md", "mine\n");
    await h.engine.request({ type: "branches" });
    const { stash } = (await h.engine.request({ type: "create_branch", name: "feature/T-10", from: "origin/develop", changes: "leave" })) as { stash: string };
    await h.engine.request({ type: "switch_branch", name: "main" });
    write(dir, "own.txt", "user's own\n");
    sh(dir, "stash", "push", "-q", "-u", "-m", "my own work");
    const own = stashList(dir)[0]!;
    expect(stashList(dir)[1]).toContain(stash); // ours is stash@{1} now
    await h.engine.request({ type: "branches" });
    await h.engine.request({ type: "restore_left_changes", stash });
    expect(read(dir, "README.md")).toBe("mine\n");
    expect(stashList(dir)).toEqual([own]);
  });

  it("finds its new entry by commit and message when another one lands on top right after the push", async () => {
    const dir = fixture();
    write(dir, "README.md", "mine\n");
    write(dir, "other.txt", "another session\n");
    let raced = false;
    const cp = git(dir, (args) => {
      if (raced || args[0] !== "stash" || args[1] !== "list") return;
      if (!stashList(dir).some((l) => l.includes("ReviewGate: left on"))) return; // the list before the push
      raced = true;
      sh(dir, "stash", "push", "-q", "-u", "-m", "another session's work", "--", "other.txt");
    });
    const message = leftOnMessage("main");
    const made = await stashPaths(cp, ["README.md"], message);
    expect(raced).toBe(true);
    const list = stashList(dir);
    expect(list[0]).toContain("another session's work");
    expect(list[1]).toBe(`${made} On main: ${message}`);
  });

  it("a stash git stored but could not finish setting aside is finished here — never a stray entry with nothing changed", async () => {
    const dir = fixture();
    write(dir, "README.md", "staged\n");
    sh(dir, "add", "README.md");
    write(dir, "dev.txt", "mine\n");
    write(dir, "notes/a.md", "a\n");
    write(dir, ".omc/state.json", "{}\n"); // not asked for: it stays
    const paths = ["README.md", "dev.txt", "notes/a.md"];
    // As when the steps git runs after the store fail (their command line past Windows' limit, a locked index): stored,
    // then the files are as they were.
    const cp = {
      root: dir,
      git: async (args: string[], opts: GitOptions = {}) => {
        const out = await runGit(dir, args, { ...opts, allowFailure: true });
        if (!(args.includes("stash") && args.includes("push")) || out.status !== 0) return out;
        sh(dir, "stash", "apply", "-q", "--index", stashList(dir)[0]!.split(" ")[0]!);
        return { ...out, status: 1, stderr: "fatal: cannot exec 'add': Argument list too long\n", text: "" };
      },
    };
    const message = leftOnMessage("main");
    const made = await stashPaths(cp, paths, message);
    expect(made).toMatch(/^[0-9a-f]{40}$/);
    expect(stashList(dir)).toEqual([`${made} On main: ${message}`]);
    expect(status(dir)).toEqual(["?? .omc/state.json"]);
    expect(fileExists(join(dir, "notes"))).toBe(false);
    // Nothing lost: the stash puts every change back, the staged one staged.
    expect(await applyAndDrop(git(dir), made!)).toEqual({ ok: true });
    expect(status(dir)).toEqual(["?? .omc/state.json", "?? notes/a.md", "M  README.md", " M dev.txt"].sort());
    expect(read(dir, "notes/a.md")).toBe("a\n");
    expect(stashList(dir)).toEqual([]);
  });

  it("drops exactly its own entry when another one is pushed between the lookup and the drop; the other is stored back", async () => {
    const dir = fixture();
    write(dir, "a.txt", "user's older work\n");
    sh(dir, "stash", "push", "-q", "-u", "-m", "older work");
    write(dir, "README.md", "mine\n");
    const ours = (await stashPaths(git(dir), ["README.md"], leftOnMessage("main")))!;
    const older = stashList(dir)[1]!;
    let pushed: string | null = null;
    const cp = git(dir, (args) => {
      if (pushed !== null || args[0] !== "stash" || args[1] !== "drop") return;
      write(dir, "b.txt", "another session\n");
      sh(dir, "stash", "push", "-q", "-u", "-m", "another session's work", "--", "b.txt");
      pushed = stashList(dir)[0]!;
    });
    expect(await applyAndDrop(cp, ours)).toEqual({ ok: true });
    expect(read(dir, "README.md")).toBe("mine\n");
    expect(pushed).not.toBeNull();
    const after = stashList(dir);
    expect(after.some((l) => l.startsWith(ours))).toBe(false);
    expect([...after].sort()).toEqual([pushed!, older].sort()); // both kept, the other one with its own subject
  });

  it("an entry dropped by mistake that cannot be stored back is named, so it can be", async () => {
    const dir = fixture();
    write(dir, "README.md", "mine\n");
    const ours = (await stashPaths(git(dir), ["README.md"], leftOnMessage("main")))!;
    let other: string | null = null;
    const lock = join(dir, ".git", "refs", "stash.lock");
    const cp = git(dir, (args) => {
      if (other === null && args[0] === "stash" && args[1] === "drop") {
        write(dir, "b.txt", "another session\n");
        sh(dir, "stash", "push", "-q", "-u", "-m", "another session's work", "--", "b.txt");
        other = stashList(dir)[0]!.split(" ")[0]!;
      }
      if (args[0] === "stash" && args[1] === "store") write(dir, ".git/refs/stash.lock", ""); // another git holds the ref
    });
    expect(await applyAndDrop(cp, ours)).toEqual({ ok: true, lost: [other] });
    expect(read(dir, "README.md")).toBe("mine\n");
    removeDir(lock);
    sh(dir, "stash", "store", "-m", "another session's work", other!);
    expect(stashList(dir).some((l) => l.startsWith(other!))).toBe(true);
  });
});

describe("§82.3 task_start_check", () => {
  it("answers for any folder from an engine without a project: changes, branches, the branch and the folder", async () => {
    const dir = fixture();
    const base = dirname(dir);
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    write(dir, "README.md", "mine\n");
    write(dir, ".omc/state.json", "{}\n");
    sh(dir, "branch", "feature/acme/7", "origin/develop");
    const ask = async (extra: Record<string, unknown>) => (await h.engine.request({ type: "task_start_check", path: dir, ...extra })) as Record<string, any>;

    const plain = await ask({});
    expect(plain).toMatchObject({ type: "task_start_check", path: dir, git: true, current: "main", uncommitted: 1, remoteDefault: "origin/main" });
    expect(plain.branches).toEqual(expect.arrayContaining(["main", "feature/acme/7"]));
    expect(plain.branches[0]).toBe("main");
    expect(plain.remotes).toEqual(expect.arrayContaining(["origin/main", "origin/develop"]));
    expect(plain.remotes).not.toContain("origin/HEAD");
    expect(plain.branch).toBeUndefined();
    expect(plain.folder).toBeUndefined();

    // The branch: there (checked out in the main worktree), there without a worktree, new, not a name git takes.
    expect((await ask({ branch: "main" })).branch).toEqual({ name: "main", valid: true, exists: true, worktree: dir, remote: null });
    expect((await ask({ branch: "feature/acme/7" })).branch).toEqual({ name: "feature/acme/7", valid: true, exists: true, worktree: null, remote: null });
    expect((await ask({ branch: "feature/new" })).branch).toMatchObject({ exists: false, worktree: null, remote: null });
    expect((await ask({ branch: "my branch" })).branch).toMatchObject({ valid: false, exists: false, remote: null });
    // 0.6.1: only on the remote (no local develop) — said, so the sheet can start from it instead of parting from it.
    expect((await ask({ branch: "develop" })).branch).toEqual({ name: "develop", valid: true, exists: false, worktree: null, remote: "origin/develop" });

    // The folder: a rule that renders the base project's own folder — a worktree on another branch — gets <folder>-<id>.
    const own = await ask({ branch: "feature/acme/8", folder: dir, taskId: "ACME-8" });
    expect(own.folder).toEqual({ path: dir, state: "worktree", branch: "main", free: join(base, "acme-ACME-8") });
    write(join(base, "acme-ACME-8"), "x.txt", "x\n");
    expect((await ask({ branch: "feature/acme/8", folder: dir, taskId: "ACME-8" })).folder.free).toBe(join(base, "acme-ACME-8-2"));
    // Already ending with the id: -2; without an id: the branch's last part.
    expect((await ask({ folder: join(base, "acme-ACME-8"), taskId: "ACME-8" })).folder).toMatchObject({ state: "taken", free: join(base, "acme-ACME-8-2") });
    expect((await ask({ branch: "feature/acme/8", folder: dir })).folder.free).toBe(join(base, "acme-8"));
    mkdirSync(join(base, "empty"));
    expect((await ask({ folder: join(base, "empty") })).folder).toEqual({ path: join(base, "empty"), state: "empty", branch: null, free: null });
    expect((await ask({ folder: join(base, "wt", "new") })).folder).toMatchObject({ state: "free", free: null });
    write(base, "a-file", "f\n");
    expect((await ask({ folder: join(base, "a-file"), taskId: "7" })).folder).toMatchObject({ state: "file", free: join(base, "a-file-7") });
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const locked = join(base, "locked");
      mkdirSync(locked);
      chmodSync(locked, 0o555);
      try {
        expect((await ask({ folder: join(locked, "wt") })).folder).toMatchObject({ state: "unwritable", free: null });
      } finally {
        chmodSync(locked, 0o755);
      }
    }
    // No folder: the one workbench_create would choose for the branch (here: next to the repository).
    expect((await ask({ branch: "feature/acme/9", location: "sibling" })).folder).toEqual({ path: join(base, "acme-9"), state: "free", branch: null, free: null });

    // Not a repository: a task starts as it is.
    const loose = join(base, "loose");
    mkdirSync(loose);
    expect(await ask({ path: loose, branch: "x" })).toMatchObject({ git: false, current: null, uncommitted: 0, branches: [], remotes: [] });
    await expect(h.engine.request({ type: "task_start_check", path: "relative/path" })).rejects.toThrow("bad_task_start_check");
  });

  it("0.6.1: a branch only on the remote — another remote too, origin first; starting from it makes the local branch that tracks it", async () => {
    const dir = fixture();
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    const ask = async (branch: string) => ((await h.engine.request({ type: "task_start_check", path: dir, branch })) as Record<string, any>).branch;
    // A second remote with the same branch and one of its own: origin wins for develop, the other answers for its own.
    sh(dir, "remote", "add", "upstream", sh(dir, "remote", "get-url", "origin").trim());
    sh(dir, "fetch", "-q", "upstream");
    sh(dir, "update-ref", "refs/remotes/upstream/feature/acme-12", "refs/remotes/upstream/develop");
    expect((await ask("develop")).remote).toBe("origin/develop");
    expect((await ask("feature/acme-12")).remote).toBe("upstream/feature/acme-12");
    // The sheet's "start from it": a new branch of that name from the remote one — it tracks it.
    await h.open(dir);
    await h.engine.request({ type: "create_branch", name: "develop", from: "origin/develop", fetch: true, requireFetch: true });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "develop@{upstream}").trim()).toBe("origin/develop");
    expect(await ask("develop")).toMatchObject({ exists: true, remote: null });
    // A workbench from it tracks it too; one from another base does not (a new feature branch never pushes to develop).
    sh(dir, "update-ref", "refs/remotes/origin/feature/acme-13", "refs/remotes/origin/develop");
    await h.engine.request({ type: "workbench_create", branch: "feature/acme-13", from: "origin/feature/acme-13", setup: false, fetch: false });
    expect(sh(dir, "rev-parse", "--abbrev-ref", "feature/acme-13@{upstream}").trim()).toBe("origin/feature/acme-13");
    await h.engine.request({ type: "workbench_create", branch: "feature/acme-14", from: "origin/develop", setup: false, fetch: false });
    expect(() => sh(dir, "rev-parse", "--abbrev-ref", "feature/acme-14@{upstream}")).toThrow();
  });

  it("0.6.1: a branch only on another remote (a fork's upstream) is started from without tracking it — pushes go to origin", async () => {
    const dir = fixture();
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    sh(dir, "remote", "add", "upstream", sh(dir, "remote", "get-url", "origin").trim());
    sh(dir, "fetch", "-q", "upstream");
    for (const n of [12, 13, 14]) sh(dir, "update-ref", `refs/remotes/upstream/feature/acme-${n}`, "refs/remotes/upstream/develop");
    await h.open(dir);
    await h.engine.request({ type: "create_branch", name: "feature/acme-12", from: "upstream/feature/acme-12" });
    expect(sh(dir, "rev-parse", "HEAD").trim()).toBe(sh(dir, "rev-parse", "upstream/develop").trim());
    expect(() => sh(dir, "rev-parse", "--abbrev-ref", "feature/acme-12@{upstream}")).toThrow();
    // With the changes brought along (the §82 path) too.
    write(dir, "notes.md", "n\n");
    await h.engine.request({ type: "branches" });
    await h.engine.request({ type: "create_branch", name: "feature/acme-13", from: "upstream/feature/acme-13", changes: "bring" });
    expect(() => sh(dir, "rev-parse", "--abbrev-ref", "feature/acme-13@{upstream}")).toThrow();
    // A workbench of its own name from it: no upstream either.
    await h.engine.request({ type: "workbench_create", branch: "feature/acme-14", from: "upstream/feature/acme-14", setup: false, fetch: false });
    expect(() => sh(dir, "rev-parse", "--abbrev-ref", "feature/acme-14@{upstream}")).toThrow();
  });

  it("the free folder rule", () => {
    expect(folderPart("ACME 123")).toBe("ACME-123");
    expect(folderPart("../x")).toBe("x");
    expect(folderPart("한글")).toBe("");
    const base = realpathSync(makeTempDir("rg-free"));
    dirs.push(base);
    write(base, "acme/x.txt", "x\n");
    expect(freeFolder(join(base, "acme"), "7", "feature/acme/7", [])).toBe(join(base, "acme-7"));
    expect(freeFolder(join(base, "acme"), null, "feature/acme/7", [])).toBe(join(base, "acme-7"));
    expect(freeFolder(join(base, "acme"), "한글", "feature/acme/x", [])).toBe(join(base, "acme-x"));
    write(base, "acme-7/x.txt", "x\n");
    expect(freeFolder(join(base, "acme"), "7", null, [])).toBe(join(base, "acme-7-2"));
    mkdirSync(join(base, "acme-7-2"));
    expect(freeFolder(join(base, "acme"), "7", null, [])).toBe(join(base, "acme-7-2")); // an empty folder is free
    expect(freeFolder(join(base, "acme-7"), "7", null, [])).toBe(join(base, "acme-7-2"));
  });
});
