import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineCommand } from "../src/protocol.js";
import { REVIEW_FILE } from "../src/review/persist.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { refused, save, turn } from "./helpers/saves.js";

/** docs/PROTOCOL.md §83.4: the text the user saved is asked about wherever Claude moves the file. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const BODY = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join("");
const MINE = `${BODY}mine\n`;
const mine = (s: string) => `${s}mine\n`;
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");
const move = (dir: string, from: string, to: string) => renameSync(join(dir, from), join(dir, to));
const marked = (h: Harness) => h.engine.state.changedFiles.filter((f) => f.savedInApp).map((f) => f.path);

async function opened(dir: string): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return h;
}
/** Claude made `files` in a turn (new in the review: git pairs no rename), then the user saved `path` in the app. */
async function reviewed(path = "new.txt", files = [path, "other.txt"]): Promise<{ h: Harness; dir: string }> {
  const dir = realpathSync(makeTempDir("rg-moves"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]] as const) sh(dir, "config", k, v);
  write(dir, "kept.txt", "kept\n");
  write(dir, "old.txt", BODY);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const h = await opened(dir);
  const t = await turn(h, dir);
  for (const [i, f] of files.entries()) t.edit(f, f === path ? `${BODY}claude\n` : `${f}\n`, `e${i}`);
  await t.end();
  await save(h, path, () => MINE);
  return { h, dir };
}
/** A turn in which a command of Claude's does `what`. */
async function runs(h: Harness, dir: string, what: () => void | Promise<void>, id = "b1"): Promise<void> {
  const t = await turn(h, dir);
  await t.bash(id, what);
  await t.end();
}
/** Nothing that reverts `path` goes through unasked, and nothing is reverted by asking. */
async function asks(h: Harness, dir: string, path: string): Promise<void> {
  const text = read(dir, path);
  for (const cmd of [{ type: "reject", paths: [path] }, { type: "reject_all" }, { type: "rewind", toTurn: 1, mode: "files" }] as EngineCommand[]) {
    const r = await refused(h, h.engine.request(cmd), cmd.type);
    expect(r, cmd.type).toMatchObject({ code: "file_changed_since_review" });
    expect(r.paths, cmd.type).toContain(path);
    expect(read(dir, path)).toBe(text);
  }
}
/** Rejects `path` without `force`; whether it is still there. */
const passes = async (h: Harness, dir: string, path: string) => {
  await h.engine.request({ type: "reject", paths: [path] });
  expect(h.engine.state.changedFiles.map((f) => f.path)).not.toContain(path);
  return existsSync(join(dir, path));
};
/** The next engine finds what was on disk at this moment. */
async function crashed(h: Harness, dir: string): Promise<Harness> {
  const review = join(dir, ".git", REVIEW_FILE);
  const atCrash = readFileSync(review, "utf8");
  await h.engine.dispose();
  writeFileSync(review, atCrash);
  return opened(dir);
}

describe("§83.4 a file the user saved, moved by Claude", () => {
  it.each([["new.txt", "moved.txt"], ["메모.txt".normalize("NFD"), "새 메모.txt".normalize("NFD")]])("mv %s %s: the new name asks, also after a refresh and an engine restart; other files do not", async (from, to) => {
    const { h, dir } = await reviewed(from);
    const listed = (x: Harness) => x.engine.state.changedFiles.map((f) => f.path).find((p) => p.normalize("NFD") === to.normalize("NFD"))!;
    await runs(h, dir, () => move(dir, from, to));
    expect(marked(h)).toEqual([listed(h)]);
    await asks(h, dir, listed(h));
    await h.engine.request({ type: "refresh", scope: ["review"] });
    await asks(h, dir, listed(h));
    const b = await crashed(h, dir);
    expect(marked(b)).toEqual([listed(b)]);
    await asks(b, dir, listed(b));
    expect(await passes(b, dir, "other.txt")).toBe(false);
    await b.engine.request({ type: "reject", paths: [listed(b)], force: true });
    expect(existsSync(join(dir, to))).toBe(false);
  });

  it("the engine stopped in the middle of the turn that moved it", async () => {
    const { h, dir } = await reviewed();
    const t = await turn(h, dir);
    await t.bash("b1", () => move(dir, "new.txt", "moved.txt"));
    const b = await crashed(h, dir);
    expect(marked(b)).toEqual(["moved.txt"]);
    expect(await refused(b, b.engine.request({ type: "reject", paths: ["moved.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["moved.txt"] });
  });

  it("saved and moved in one turn, then moved again in the next", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, async () => {
      await save(h, "new.txt", (s) => `${s}more\n`);
      move(dir, "new.txt", "moved.txt");
    });
    expect(marked(h)).toEqual(["moved.txt"]);
    await runs(h, dir, () => move(dir, "moved.txt", "again.txt"), "b2");
    expect(marked(h)).toEqual(["again.txt"]);
    await asks(h, dir, "again.txt");
  });

  it("a new file with the same content plus a deletion, by the edit tool; and over a file that is there (reject_hunks)", async () => {
    const { h, dir } = await reviewed();
    const t = await turn(h, dir);
    t.edit("written.txt", MINE, "w1");
    t.edit("old.txt", MINE, "w2");
    await t.bash("b1", () => rmSync(join(dir, "new.txt")));
    await t.end();
    expect(marked(h)).toEqual(["old.txt", "written.txt"]);
    await asks(h, dir, "written.txt");
    expect(await refused(h, h.engine.request({ type: "reject_hunks", path: "old.txt", hunks: [0] }))).toMatchObject({ code: "file_changed_since_review", paths: ["old.txt"] });
    expect(read(dir, "old.txt")).toBe(MINE);
  });

  it("moved and edited in one go: every file that changed since the save asks, as any may hold the text — without naming it the user's", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, () => {
      move(dir, "new.txt", "moved.txt");
      appendFileSync(join(dir, "moved.txt"), "claude\n");
      appendFileSync(join(dir, "kept.txt"), "claude\n");
    });
    expect(h.engine.state.changedFiles.map((f) => f.path)).toEqual(["kept.txt", "moved.txt", "other.txt"]);
    expect(marked(h)).toEqual([]);
    await asks(h, dir, "moved.txt");
    await asks(h, dir, "kept.txt");
    expect(await passes(h, dir, "other.txt")).toBe(false); // as it was when the user saved
    await runs(h, dir, () => write(dir, "later.txt", "claude\n"), "b2");
    expect(await passes(h, dir, "later.txt")).toBe(false); // made after the file was gone
    const b = await crashed(h, dir);
    await asks(b, dir, "moved.txt");
    await b.engine.request({ type: "reject_all", force: true });
    expect([existsSync(join(dir, "moved.txt")), read(dir, "kept.txt")]).toEqual([false, "kept\n"]);
  });

  it("copied: the copy asks once it is the only one that holds the text", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, () => copyFileSync(join(dir, "new.txt"), join(dir, "copy.txt")));
    expect(marked(h)).toEqual(["new.txt"]);
    await runs(h, dir, () => rmSync(join(dir, "new.txt")), "b2");
    expect(marked(h)).toEqual(["copy.txt"]);
    await asks(h, dir, "copy.txt");
  });

  it("a copy whose reject waits for the turn's end, when the turn deletes the original", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, () => copyFileSync(join(dir, "new.txt"), join(dir, "copy.txt")));
    const t = await turn(h, dir);
    await h.engine.request({ type: "reject", paths: ["copy.txt"] });
    await t.bash("b2", () => rmSync(join(dir, "new.txt")));
    await t.end();
    expect(existsSync(join(dir, "copy.txt"))).toBe(true);
    expect(h.engine.state.changedFiles.find((f) => f.path === "copy.txt")).toMatchObject({ state: "pending", savedInApp: true });
  });

  it("another file put in its old place", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, () => {
      move(dir, "new.txt", "moved.txt");
      write(dir, "new.txt", "see moved.txt\n");
    });
    expect(marked(h)).toEqual(["moved.txt", "new.txt"]);
    await asks(h, dir, "moved.txt");
  });

  it("its folder renamed as a whole: that file asks, the others in the folder do not", async () => {
    const { h, dir } = await reviewed("a/b/new.txt", ["a/b/new.txt", "a/b/x.txt", "a/y.txt"]);
    await runs(h, dir, () => move(dir, "a", "z"));
    expect(marked(h)).toEqual(["z/b/new.txt"]);
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["z/b/new.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["z/b/new.txt"] });
    expect(await passes(h, dir, "z/b/x.txt")).toBe(false);
    expect(read(dir, "z/b/new.txt")).toBe(MINE);
  });

  it("edited, and its folder renamed after that: no call explains the file any more, and it asks", async () => {
    const { h, dir } = await reviewed("a/new.txt", ["a/new.txt"]);
    const t = await turn(h, dir);
    t.edit("a/new.txt", `${MINE}later\n`, "e9");
    await new Promise((r) => setTimeout(r, 200));
    await t.bash("b1", () => move(dir, "a", "z"));
    await t.end();
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["z/new.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["z/new.txt"] });
    expect(read(dir, "z/new.txt")).toBe(`${MINE}later\n`);
  });

  it("only the case of its name changed", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, () => move(dir, "new.txt", "New.txt"));
    expect(marked(h)).toEqual(["New.txt"]);
    await asks(h, dir, "New.txt");
  });

  it("a committed file that git sees renamed, then rewritten under another name (listed as deleted and added)", async () => {
    const { h, dir } = await reviewed("old.txt", ["old.txt"]);
    await runs(h, dir, () => move(dir, "old.txt", "renamed.txt"));
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.status, f.savedInApp])).toEqual([["renamed.txt", "R", true]]);
    await runs(h, dir, () => {
      rmSync(join(dir, "renamed.txt"));
      write(dir, "moved.txt", "mine\n" + "claude\n".repeat(40));
    }, "b2");
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.status])).toEqual([["moved.txt", "A"], ["old.txt", "D"]]);
    await asks(h, dir, "moved.txt");
  });

  it("out of the project in one turn and back under another name in a later one", async () => {
    const { h, dir } = await reviewed();
    const away = realpathSync(makeTempDir("rg-away"));
    dirs.push(away);
    await runs(h, dir, () => renameSync(join(dir, "new.txt"), join(away, "x")));
    mkdirSync(join(dir, "in"));
    await runs(h, dir, () => renameSync(join(away, "x"), join(dir, "in/back.txt")), "b2");
    expect(marked(h)).toEqual(["in/back.txt"]);
    await asks(h, dir, "in/back.txt");
  });

  it("§83.8 stashed in one turn and popped in the next: the file is no call's, and Reject all leaves it", async () => {
    const { h, dir } = await reviewed("old.txt", ["old.txt"]);
    await runs(h, dir, () => void sh(dir, "stash", "-q"));
    expect(h.engine.state.changedFiles).toEqual([]);
    await runs(h, dir, () => void sh(dir, "stash", "pop", "-q"), "b2");
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.origin])).toEqual([["old.txt", "external"]]);
    await h.engine.request({ type: "reject_all" });
    expect(read(dir, "old.txt")).toBe(MINE);
  });

  it("moved and edited, then the new file moved and edited too: it still asks, and a file from before that does not start to", async () => {
    const { h, dir } = await reviewed();
    const again = (from: string, to: string) => () => {
      move(dir, from, to);
      appendFileSync(join(dir, to), "claude\n");
    };
    await runs(h, dir, again("new.txt", "moved.txt"));
    await runs(h, dir, again("moved.txt", "again.txt"), "b2");
    await asks(h, dir, "again.txt");
    await runs(h, dir, again("again.txt", "last.txt"), "b3");
    const b = await crashed(h, dir);
    await asks(b, dir, "last.txt");
    expect(await passes(b, dir, "other.txt")).toBe(false);
  });

  it("split up over a file that asked already: its copy made before the file went asks as well", async () => {
    const { h, dir } = await reviewed();
    await runs(h, dir, () => {
      move(dir, "new.txt", "moved.txt");
      appendFileSync(join(dir, "moved.txt"), "claude\n");
    });
    await runs(h, dir, () => write(dir, "copy.txt", `${read(dir, "moved.txt")}copy\n`), "b2");
    await runs(h, dir, () => write(dir, "later.txt", "claude\n"), "b3");
    await runs(h, dir, () => rmSync(join(dir, "moved.txt")), "b4");
    await asks(h, dir, "copy.txt");
  });

  it("gone while Claude changed 1,000 files, which are gone in the next turn: the collection asks git no more often for them", async () => {
    const { h, dir } = await reviewed();
    const cp = (h.engine as unknown as { gate: { checkpoint: { git: (...a: unknown[]) => unknown } } }).gate.checkpoint;
    const git = cp.git.bind(cp);
    let calls = 0;
    cp.git = (...a) => (calls++, git(...a));
    mkdirSync(join(dir, "d"));
    await runs(h, dir, () => {
      rmSync(join(dir, "new.txt"));
      for (let i = 0; i < 1000; i++) writeFileSync(join(dir, `d/f${i}.txt`), `${i}\n`);
    });
    calls = 0;
    await runs(h, dir, () => {
      rmSync(join(dir, "d"), { recursive: true });
      write(dir, "last.txt", "claude\n");
    }, "b2");
    expect(calls).toBeLessThan(100);
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["last.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["last.txt"] });
  }, 120_000);
});

describe("§83.4 lines the user saved, moved by Claude out of a file that stays", () => {
  const OWN = "const rate = 7;\n";
  /** `new.txt` with two lines of the user's, then a turn in which a command of Claude's does `what`. */
  async function cut(what: (dir: string) => void): Promise<{ h: Harness; dir: string }> {
    const { h, dir } = await reviewed();
    await save(h, "new.txt", (s) => `${s}${OWN}`);
    await runs(h, dir, () => what(dir));
    return { h, dir };
  }

  it("into a new file and into one that is there: those ask, also after an engine restart; another new file does not", async () => {
    const { h, dir } = await cut((dir) => {
      write(dir, "part.txt", `// part\r\n  ${OWN.trim()}\r\n`);
      appendFileSync(join(dir, "kept.txt"), "mine\n");
      write(dir, "new.txt", `${BODY}see part.txt\n`);
      write(dir, "later.txt", `${BODY}claude\n`);
    });
    expect(marked(h)).toEqual(["new.txt"]);
    await asks(h, dir, "part.txt");
    await asks(h, dir, "kept.txt");
    await asks(h, dir, "new.txt");
    expect(readFileSync(join(dir, ".git", REVIEW_FILE), "utf8")).not.toContain(OWN.trim());
    const b = await crashed(h, dir);
    await asks(b, dir, "part.txt");
    expect(await passes(b, dir, "later.txt")).toBe(false);
    expect(await passes(b, dir, "other.txt")).toBe(false);
  });

  it("cut in the turn in which the user saved them, with the engine stopped before its end", async () => {
    const { h, dir } = await reviewed();
    const t = await turn(h, dir);
    await save(h, "new.txt", (s) => `${s}${OWN}`);
    await t.bash("b1", () => {
      write(dir, "part.txt", OWN);
      write(dir, "new.txt", MINE);
    });
    const b = await crashed(h, dir);
    expect(await refused(b, b.engine.request({ type: "reject", paths: ["part.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["part.txt"] });
  });

  it("out of a file that git sees renamed", async () => {
    const { h, dir } = await reviewed("old.txt", ["old.txt"]);
    await runs(h, dir, () => {
      move(dir, "old.txt", "renamed.txt");
      write(dir, "renamed.txt", `${BODY}claude\n`);
      write(dir, "part.txt", "mine\n");
    });
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.status])).toEqual([["part.txt", "A"], ["renamed.txt", "R"]]);
    await asks(h, dir, "part.txt");
  });

  it("in two turns, out of the file they went to first", async () => {
    const { h, dir } = await cut((dir) => {
      write(dir, "part.txt", `${BODY}${OWN}`);
      write(dir, "new.txt", MINE);
    });
    await runs(h, dir, () => {
      write(dir, "part.txt", BODY);
      write(dir, "again.txt", OWN);
    }, "b2");
    await asks(h, dir, "again.txt");
  });

  it("in a turn in which the user saves the file once more after that", async () => {
    const { h, dir } = await reviewed();
    const t = await turn(h, dir);
    await t.bash("b1", () => {
      write(dir, "part.txt", "mine\n");
      write(dir, "new.txt", BODY);
    });
    await save(h, "new.txt", (s) => `${s}${OWN}`);
    await t.end();
    await asks(h, dir, "part.txt");
  });

  it("no needless question: the line is just gone, only lines that every file has went elsewhere, or the file had it before the save", async () => {
    const { h, dir } = await reviewed("new.txt", ["new.txt", "had.txt"]); // which holds its name
    await save(h, "new.txt", (s) => `${s}had.txt\n}\n\n`);
    await runs(h, dir, () => {
      appendFileSync(join(dir, "had.txt"), "claude\n");
      write(dir, "braces.txt", "{\n}\n\n");
      write(dir, "new.txt", `${BODY}claude\n`);
    });
    for (const f of ["had.txt", "braces.txt"]) expect(await passes(h, dir, f), f).toBe(false);
    await asks(h, dir, "new.txt");
  });

  it("accepted where they went: what Claude adds there later goes back to the accepted text without a question", async () => {
    const { h, dir } = await cut((dir) => {
      write(dir, "part.txt", OWN);
      write(dir, "new.txt", MINE);
    });
    await h.engine.request({ type: "accept", paths: ["part.txt"] });
    await runs(h, dir, () => appendFileSync(join(dir, "part.txt"), "claude\n"), "b2");
    await h.engine.request({ type: "reject", paths: ["part.txt"] });
    expect(read(dir, "part.txt")).toBe(OWN);
  });
});
