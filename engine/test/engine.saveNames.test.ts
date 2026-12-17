import { existsSync, linkSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitCheckpoint } from "../src/git/checkpoint.js";
import type { EngineCommand, EngineEvent } from "../src/protocol.js";
import { REVIEW_FILE } from "../src/review/persist.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §83.4: a file the disk names in another way than git does (decomposed, another case) is one file, saved in the app too. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

/** Whether the temporary folder's file system takes `b` for a file named `a`. */
function sameName(a: string, b: string): boolean {
  const dir = makeTempDir("rg-probe");
  try {
    write(dir, a, "x");
    return existsSync(join(dir, b));
  } finally {
    removeDir(dir);
  }
}
const ignoresCase = sameName("a", "A");
const ignoresForm = sameName("가".normalize("NFD"), "가".normalize("NFC"));

const BODY = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n";
const mine = (s: string) => s.replace("11\n", "mine\n");
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");
const listed = (h: Harness) => h.engine.state.changedFiles.map((f) => [f.path, f.origin, f.savedInApp]);
async function refused(h: Harness, request: Promise<unknown>): Promise<Extract<EngineEvent, { type: "result" }>> {
  await expect(request).rejects.toThrow();
  return h.ofType("result").filter((r) => !r.ok).at(-1)!;
}

async function opened(dir: string): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return h;
}

/** A turn in which Claude's Edit writes `content` to `path`. */
async function edits(h: Harness, dir: string, path: string, content: (s: string) => string, id: string): Promise<void> {
  await h.engine.request({ type: "send", text: "go" });
  writeFileSync(join(dir, path), content(read(dir, path)));
  h.session().emitTurnEnd({ toolFiles: [{ path: join(dir, path), tools: ["Edit"], count: 1, toolUseIds: [id] }] });
  await h.waitFor((s) => s.gate.phase === "reviewing", "the collection");
}

/** The user's edit of `path` (as a client names it); the path the engine answers with. */
async function save(h: Harness, path: string, change: (s: string) => string): Promise<string> {
  const { edit } = await h.engine.request({ type: "project_file", path, text: true });
  if (!edit || !("version" in edit)) throw new Error(`${path} cannot be edited`);
  return (await h.engine.request({ type: "save_file", path, text: change(edit.text!), version: edit.version })).path;
}

const NAMES: [string, boolean, string, string][] = [
  ["a decomposed name", ignoresForm, "메모.txt".normalize("NFC"), "메모.txt".normalize("NFD")],
  ["another case", ignoresCase, "src/both.txt", "Src/Both.txt"],
  ["a decomposed name in the mods group (§32)", ignoresForm, ".claude/commands/메모.md".normalize("NFC"), ".claude/commands/메모.md".normalize("NFD")],
  ["another case in the mods group", ignoresCase, ".claude/commands/both.md", ".claude/Commands/Both.md"],
  ["CLAUDE.md in another case", ignoresCase, "CLAUDE.md", "Claude.md"],
  ["a claude.md", ignoresCase, "claude.md", "claude.md"],
];

describe.each(NAMES)("§83.4 %s on disk", (_what, here, inGit, onDisk) => {
  /** `inGit` is committed, then the disk gets `onDisk`; Claude changed line 2. */
  async function reviewed(editPath = inGit): Promise<{ h: Harness; dir: string }> {
    const dir = realpathSync(makeTempDir("rg-names"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]] as const) sh(dir, "config", k, v);
    write(dir, inGit, BODY);
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    for (const [i, part] of onDisk.split("/").entries()) {
      if (part === inGit.split("/")[i]) continue;
      const at = onDisk.split("/").slice(0, i);
      const was = inGit.split("/")[i]!;
      renameSync(join(dir, ...at, was), join(dir, ...at, "moving"));
      renameSync(join(dir, ...at, "moving"), join(dir, ...at, part));
    }
    expect(readdirSync(join(dir, onDisk, ".."))).toContain(onDisk.split("/").at(-1));
    expect(sh(dir, "ls-files", "-z").split("\0").filter(Boolean)).toEqual([inGit]);
    const h = await opened(dir);
    await edits(h, dir, editPath, (s) => s.replace("2\n", "claude\n"), "e1");
    expect(listed(h)).toEqual([[inGit, "tool", undefined]]);
    return { h, dir };
  }

  it.runIf(here)("§12 an edit of Claude's is Claude's, whichever name its tool was given — after a restart too", async () => {
    for (const name of [inGit, onDisk]) {
      const { h, dir } = await reviewed(name);
      await h.engine.request({ type: "send", text: "again" });
      const file = join(dir, name);
      h.session().emit({ type: "tool_use", id: "e2", name: "Edit", input: { file_path: file }, file });
      h.session().emit({ type: "tool_result", toolUseId: "e2", isError: false, preview: "updated" });
      await h.engine.dispose();
      const b = await opened(dir);
      expect(b.engine.state.changedFiles.map((f) => [f.path, f.toolUseIds])).toEqual([[inGit, ["e1", "e2"]]]);
      await b.engine.request({ type: "reject_all" });
      expect(read(dir, onDisk)).toBe(BODY);
    }
  });

  it.runIf(here)("is listed once, in git's spelling, and no reject drops the user's text unasked — whichever name the client sent", async () => {
    const { h, dir } = await reviewed();
    expect(await save(h, onDisk, mine)).toBe(inGit);
    expect(listed(h)).toEqual([[inGit, "tool", true]]);
    expect(h.engine.state.changedFiles[0]).toMatchObject({ added: 2, deleted: 2 });
    expect(await save(h, inGit, (s) => `${s}more\n`)).toBe(inGit);
    await h.engine.request({ type: "refresh", scope: ["review"] });
    expect(listed(h)).toEqual([[inGit, "tool", true]]);
    const text = read(dir, onDisk);
    const rejects: EngineCommand[] = [{ type: "reject", paths: [inGit] }, { type: "reject_all" }, { type: "reject_hunks", path: inGit, hunks: [0] }];
    for (const cmd of rejects) {
      expect(await refused(h, h.engine.request(cmd))).toMatchObject({ code: "file_changed_since_review", paths: [inGit] });
      expect(read(dir, onDisk)).toBe(text);
    }
    await h.engine.request({ type: "reject", paths: [inGit], force: true });
    expect(read(dir, onDisk)).toBe(BODY);
  });

  it.runIf(here)("a file rewind warns", async () => {
    const { h, dir } = await reviewed();
    await save(h, onDisk, mine);
    await edits(h, dir, inGit, (s) => s.replace("5\n", "later\n"), "e2");
    expect(await refused(h, h.engine.request({ type: "rewind", toTurn: 1, mode: "files" }))).toMatchObject({ code: "file_changed_since_review", paths: [inGit] });
    expect(read(dir, onDisk)).toContain("mine\n");
  });

  it.runIf(here)("holds after an engine restart", async () => {
    const { h, dir } = await reviewed();
    await save(h, onDisk, mine);
    const review = join(dir, ".git", REVIEW_FILE);
    const atCrash = readFileSync(review, "utf8");
    await h.engine.dispose();
    writeFileSync(review, atCrash);
    const b = await opened(dir);
    expect(listed(b)).toEqual([[inGit, "tool", true]]);
    expect(await refused(b, b.engine.request({ type: "reject_all" }))).toMatchObject({ code: "file_changed_since_review", paths: [inGit] });
    expect(read(dir, onDisk)).toContain("mine\n");
  });
});

describe("§83.4 GitCheckpoint.gitSpelling", () => {
  async function repo(files: string[]): Promise<{ dir: string; cp: GitCheckpoint }> {
    const dir = realpathSync(makeTempDir("rg-names"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    for (const f of files) write(dir, f, "x\n");
    if (files.length > 0) sh(dir, "add", "-A");
    return { dir, cp: new GitCheckpoint(dir) };
  }

  it("a new file gets the name `git add` would give it", async () => {
    const { dir, cp } = await repo(["src/a.txt"]);
    const tree = await cp.snapshot();
    write(dir, "src/new.txt", "x\n");
    expect(await cp.gitSpelling("src/new.txt", [tree])).toBe("src/new.txt");
    expect(await cp.gitSpelling("src/new.txt", [null])).toBe("src/new.txt");
    if (ignoresForm) {
      write(dir, "새 파일.txt".normalize("NFD"), "x\n");
      expect(await cp.gitSpelling("새 파일.txt".normalize("NFD"), [tree])).toBe("새 파일.txt".normalize("NFC"));
    }
    if (ignoresCase) {
      renameSync(join(dir, "src"), join(dir, "moving"));
      renameSync(join(dir, "moving"), join(dir, "Src"));
      expect(await cp.gitSpelling("Src/new.txt", [tree])).toBe("src/new.txt");
      expect(await cp.gitSpelling("Src/new.txt", [null])).toBe("src/new.txt");
    }
    expect(sh(dir, "ls-files")).toBe("src/a.txt\n"); // the user's index is as it was
  });

  it.runIf(ignoresForm)("a mods file git ignores and no tree has yet keeps the disk's name, as the next snapshot will have it", async () => {
    const { dir, cp } = await repo([".gitignore"]);
    write(dir, ".gitignore", ".claude/\n");
    const tree = await cp.snapshot();
    const name = ".claude/메모.md".normalize("NFD");
    write(dir, name, "x\n");
    expect(await cp.gitSpelling(name, [tree])).toBe(name);
    expect(sh(dir, "ls-tree", "-r", "-z", "--name-only", await cp.snapshot()).split("\0")).toContain(name);
  });

  // Not on a default macOS or Windows volume; Linux, or a case-sensitive volume as the temporary folder.
  it.runIf(!ignoresCase)("two files that differ only in case stay two, hard links too", async () => {
    const { dir, cp } = await repo(["both.txt", "Both.txt"]);
    const tree = await cp.snapshot();
    expect([await cp.gitSpelling("both.txt", [tree]), await cp.gitSpelling("Both.txt", [tree])]).toEqual(["both.txt", "Both.txt"]);
    linkSync(join(dir, "both.txt"), join(dir, "BOTH.txt"));
    expect(await cp.gitSpelling("BOTH.txt", [tree])).toBe("BOTH.txt");
    rmSync(join(dir, "BOTH.txt")); // Claude's edit below would write through the link
    const h = await opened(dir);
    sh(dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init");
    await edits(h, dir, "both.txt", () => BODY, "e1");
    expect(await save(h, "Both.txt", () => "mine\n")).toBe("Both.txt");
    expect(listed(h)).toEqual([["Both.txt", "external", true], ["both.txt", "tool", undefined]]);
  });
});
