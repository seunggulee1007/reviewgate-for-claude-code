import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildTree, FileTree, LIST_DIR_MAX, LIST_DIR_REUSE_MS, parseTreeListing, sortEntries } from "../src/files/tree.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §84: `list_dir` — the folder tree, one folder's children at a time — and `state.files.treeVersion`. */
function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-tree"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, ".gitignore", "build/\n*.log\n");
  write(dir, "src/main/java/Cart.java", "class Cart {}\n");
  write(dir, "src/main/java/CartService.java", "class CartService {}\n");
  write(dir, "src/test/CartTest.java", "class CartTest {}\n");
  write(dir, "README.md", "readme\n");
  write(dir, "file10.txt", "10\n");
  write(dir, "file2.txt", "2\n");
  write(dir, "Zeta.txt", "z\n");
  write(dir, "alpha.txt", "a\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  write(dir, "notes/todo.txt", "untracked\n");
  write(dir, "build/out.txt", "ignored\n");
  write(dir, "debug.log", "ignored\n");
  return dir;
}

const dirs: string[] = [];
const harnesses: Harness[] = [];
const track = (d: string): string => {
  dirs.push(d);
  return d;
};
async function opened(): Promise<{ h: Harness; dir: string }> {
  const dir = track(makeRepo());
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const names = (r: { entries: { name: string; kind: string }[] }) => r.entries.map((e) => `${e.kind === "dir" ? "d" : "f"}:${e.name}`);

describe("§84 list_dir", () => {
  it("the root: folders first, then natural case-insensitive order; untracked shown, ignored hidden", async () => {
    const { h } = await opened();
    const r = await h.engine.request({ type: "list_dir", path: "" });
    expect(r).toMatchObject({ type: "dir", path: "", truncated: false, total: 8 });
    expect(names(r)).toEqual(["d:notes", "d:src", "f:.gitignore", "f:alpha.txt", "f:file2.txt", "f:file10.txt", "f:README.md", "f:Zeta.txt"]);
    expect(r.entries.some((e) => e.name === "build" || e.name === "debug.log" || e.name === ".git")).toBe(false);
    expect(r.treeVersion).toBe(h.engine.state.files?.treeVersion);
    // "." and a trailing slash are the root too.
    expect(names(await h.engine.request({ type: "list_dir", path: "." }))).toEqual(names(r));
  });

  it("a nested folder lists only its immediate children; a folder with only untracked files is a folder", async () => {
    const { h } = await opened();
    expect(names(await h.engine.request({ type: "list_dir", path: "src" }))).toEqual(["d:main", "d:test"]);
    const java = await h.engine.request({ type: "list_dir", path: "src/main/java/" });
    expect(java).toMatchObject({ path: "src/main/java", truncated: false, total: 2 });
    expect(names(java)).toEqual(["f:Cart.java", "f:CartService.java"]);
    expect(names(await h.engine.request({ type: "list_dir", path: "src\\test" }))).toEqual(["f:CartTest.java"]);
    expect(names(await h.engine.request({ type: "list_dir", path: "notes" }))).toEqual(["f:todo.txt"]);
  });

  it("hides nested repositories, submodules and files deleted from the worktree", async () => {
    const { h, dir } = await opened();
    const nested = join(dir, "vendor/lib");
    mkdirSync(nested, { recursive: true });
    sh(nested, "init", "-q", "-b", "main");
    write(nested, "inner.txt", "inner\n");
    const sub = join(dir, "sub");
    mkdirSync(sub);
    sh(sub, "init", "-q", "-b", "main");
    write(sub, "s.txt", "s\n");
    sh(sub, "add", "-A");
    sh(sub, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-qm", "s");
    sh(dir, "-c", "advice.addEmbeddedRepo=false", "add", "sub");
    sh(dir, "rm", "-q", "--cached", "--", "file2.txt");
    removeDir(join(dir, "file2.txt"));
    write(dir, "vendor/keep.txt", "kept\n");
    await h.engine.request({ type: "refresh", scope: ["review"] });
    const root = await h.engine.request({ type: "list_dir", path: "" });
    expect(root.entries.map((e) => e.name)).not.toContain("sub");
    expect(root.entries.map((e) => e.name)).not.toContain("file2.txt");
    expect(names(await h.engine.request({ type: "list_dir", path: "vendor" }))).toEqual(["f:keep.txt"]);
    await expect(h.engine.request({ type: "list_dir", path: "vendor/lib" })).rejects.toThrow(/not_a_folder/);
    // A tracked file deleted on disk only (not staged) is gone from the tree as well.
    removeDir(join(dir, "alpha.txt"));
    await h.engine.request({ type: "refresh", scope: ["review"] });
    expect((await h.engine.request({ type: "list_dir", path: "" })).entries.map((e) => e.name)).not.toContain("alpha.txt");
  });

  it("refuses .., absolute paths, .git, a symlink out of the repository, a file and a missing folder", async () => {
    const { h, dir } = await opened();
    const outside = track(realpathSync(makeTempDir("rg-tree-out")));
    write(outside, "x/secret.txt", "secret\n");
    symlinkSync(join(outside, "x"), join(dir, "out"));
    for (const path of ["..", "../x", "src/../..", "src/../src", "/etc", join(dir, "src"), "C:/x", ".git", ".git/refs", "out", "a\nb"]) {
      await expect(h.engine.request({ type: "list_dir", path }), path).rejects.toThrow(/invalid_path/);
    }
    await expect(h.engine.request({ type: "list_dir", path: 3 } as never)).rejects.toThrow(/invalid_path/);
    await expect(h.engine.request({ type: "list_dir", path: "README.md" })).rejects.toThrow(/not_a_folder/);
    await expect(h.engine.request({ type: "list_dir", path: "nope" })).rejects.toThrow(/not_a_folder/);
    await expect(h.engine.request({ type: "list_dir", path: "build" })).rejects.toThrow(/not_a_folder/);
  });

  it("refuses no_project without a project", async () => {
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    await expect(h.engine.request({ type: "list_dir", path: "" })).rejects.toThrow(/no_project/);
    expect(h.engine.state.files).toBeUndefined();
  });
});

describe("§84 treeVersion", () => {
  it("goes up after a turn's collection, a reject and a refresh; the listing follows", async () => {
    const { h, dir } = await opened();
    const v0 = h.engine.state.files!.treeVersion;
    await h.engine.handle({ type: "send", text: "add a file" });
    write(dir, "lib/added.ts", "x\n");
    h.session().emitTurnEnd({ toolFiles: [{ path: join(dir, "lib/added.ts"), tools: ["Write"], count: 1, toolUseIds: ["w1"] }] });
    await h.waitFor((s) => s.hud.turnCount === 1 && s.gate.phase !== "running" && s.gate.phase !== "collecting", "turn collected");
    await h.waitFor((s) => (s.files?.treeVersion ?? 0) > v0, "treeVersion after the turn");
    const v1 = h.engine.state.files!.treeVersion;
    const root = await h.engine.request({ type: "list_dir", path: "" });
    expect(root.entries.map((e) => e.name)).toContain("lib");
    expect(root.treeVersion).toBe(v1);
    expect(names(await h.engine.request({ type: "list_dir", path: "lib" }))).toEqual(["f:added.ts"]);

    await h.engine.request({ type: "reject", paths: ["lib/added.ts"] });
    await h.waitFor((s) => s.files!.treeVersion > v1, "treeVersion after the reject");
    const v2 = h.engine.state.files!.treeVersion;
    expect((await h.engine.request({ type: "list_dir", path: "" })).entries.map((e) => e.name)).not.toContain("lib");
    await expect(h.engine.request({ type: "list_dir", path: "lib" })).rejects.toThrow(/not_a_folder/);

    await h.engine.request({ type: "refresh", scope: ["review"] });
    await h.waitFor((s) => s.files!.treeVersion > v2, "treeVersion after refresh");
  });

  it("a branch switch bumps it", async () => {
    const { h, dir } = await opened();
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "notes");
    sh(dir, "branch", "other");
    const v0 = h.engine.state.files!.treeVersion;
    await h.engine.request({ type: "switch_branch", name: "other" });
    await h.waitFor((s) => s.files!.treeVersion > v0, "treeVersion after the switch");
  });
});

describe("§84 FileTree", () => {
  it("parses ls-files -t --stage: drops deleted, submodules, nested repositories, sparse and .git entries", () => {
    const out = [
      "? notes/a.txt",
      "? vendor/lib/",
      "H 100644 587be6b4c3f93f93c489c0111bba5596147a26cb 0\tsrc/a.ts",
      "H 160000 ed400a9c72f2bbcbb62dfd0a1f2d990e24652334 0\tsub",
      "H 100644 975fbec8256d3e8a3797e7a3611380f27c49f4ac 0\tgone.txt",
      "R 100644 975fbec8256d3e8a3797e7a3611380f27c49f4ac 0\tgone.txt",
      "S 100644 975fbec8256d3e8a3797e7a3611380f27c49f4ac 0\tsparse/x.txt",
      "M 100644 975fbec8256d3e8a3797e7a3611380f27c49f4ac 1\tconflict.txt",
      "M 100644 975fbec8256d3e8a3797e7a3611380f27c49f4ac 2\tconflict.txt",
      "H 120000 975fbec8256d3e8a3797e7a3611380f27c49f4ac 0\tlink",
      "? x/.git/config",
      "",
    ].join("\0");
    expect(parseTreeListing(out).sort()).toEqual(["conflict.txt", "link", "notes/a.txt", "src/a.ts"]);
  });

  it("sorts folders first, then names naturally and case-insensitively", () => {
    const tree = buildTree(["b10.txt", "B2.txt", "a/x", "Z/y", "b1.txt", "_x.txt", "a.txt"]);
    expect(sortEntries(tree.get("")!).map((e) => e.name)).toEqual(["a", "Z", "_x.txt", "a.txt", "b1.txt", "B2.txt", "b10.txt"]);
  });

  it("cuts a folder at LIST_DIR_MAX entries, folders kept first", async () => {
    const files = [...Array.from({ length: LIST_DIR_MAX + 10 }, (_, i) => `big/f${i}.txt`), "big/zz/inner.txt"];
    const tree = new FileTree(async () => files, () => 7, () => {});
    const r = (await tree.list("big"))!;
    expect(r.entries).toHaveLength(LIST_DIR_MAX);
    expect(r).toMatchObject({ truncated: true, total: LIST_DIR_MAX + 11, treeVersion: 7 });
    expect(r.entries[0]).toEqual({ name: "zz", kind: "dir" });
    expect(r.entries[1]!.name).toBe("f0.txt");
    expect(r.entries[2]!.name).toBe("f1.txt");
    expect(await tree.list("nope")).toBeNull();
  });

  it("one read for a burst; after LIST_DIR_REUSE_MS a re-read that finds other files says so", async () => {
    let now = 1_000;
    let calls = 0;
    let files = ["a/x.txt"];
    let version = 1;
    let changes = 0;
    const tree = new FileTree(async () => {
      calls += 1;
      return files;
    }, () => version, () => {
      changes += 1;
      version += 1;
    }, () => now);
    await Promise.all([tree.list(""), tree.list("a"), tree.list("a")]);
    expect(calls).toBe(1);
    now += LIST_DIR_REUSE_MS + 1;
    expect((await tree.list("a"))!.treeVersion).toBe(1); // read again, the same files: no change
    expect([calls, changes]).toEqual([2, 0]);
    now += LIST_DIR_REUSE_MS + 1;
    files = ["a/x.txt", "a/y.txt"];
    const r = (await tree.list("a"))!;
    expect([calls, changes]).toEqual([3, 1]);
    expect(r.entries.map((e) => e.name)).toEqual(["x.txt", "y.txt"]);
    expect(r.treeVersion).toBe(2);
    // invalidate drops a read still running: its callers get what it read, the next request reads again.
    now += LIST_DIR_REUSE_MS + 1;
    files = ["b.txt"];
    const pending = tree.list("");
    tree.invalidate();
    files = ["c.txt"];
    expect((await pending)!.entries.map((e) => e.name)).toEqual(["b.txt"]);
    expect((await tree.list(""))!.entries.map((e) => e.name)).toEqual(["c.txt"]);
    expect(calls).toBe(5);
  });
});
