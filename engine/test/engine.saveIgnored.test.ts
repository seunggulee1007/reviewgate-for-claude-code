import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lineMarks } from "../src/files/edit.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { refused, save, turn } from "./helpers/saves.js";

/** docs/PROTOCOL.md §83.2: a save keeps no copy of a file git ignores — a `.env` holds secrets. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const objects = (dir: string) => sh(dir, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").split("\n").filter((o) => o && o !== EMPTY_BLOB);
/** Every object of the repository and every other file under `.git`, as one text. */
function everythingKept(dir: string): string {
  const files = readdirSync(join(dir, ".git"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes("objects"));
  return [...objects(dir).map((o) => sh(dir, "cat-file", "-p", o)),
    ...files.map((e) => readFileSync(join(e.parentPath, e.name), "latin1"))].join("\n");
}

async function opened(): Promise<{ h: Harness; dir: string }> {
  const dir = realpathSync(makeTempDir("rg-ignored"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]] as const) sh(dir, "config", k, v);
  write(dir, ".gitignore", ".env\n");
  write(dir, "a.txt", "one\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  write(dir, ".env", "KEY=before-the-save\n");
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}
const key = (value: string) => () => `KEY=${value}\n`;

describe("§83.2 a save of a file git ignores", () => {
  it("puts nothing of it into the repository: with no review, in a review, while a turn runs, and at that turn's end", async () => {
    const { h, dir } = await opened();
    const before = objects(dir);
    await save(h, ".env", key("no-review"));
    expect(objects(dir)).toEqual(before);

    const t = await turn(h, dir);
    t.edit("a.txt", "one\nclaude\n");
    const running = objects(dir);
    await save(h, ".env", key("while-running"));
    expect(objects(dir)).toEqual(running);
    await t.end();
    const reviewing = objects(dir);
    await save(h, ".env", key("in-a-review"));
    expect(objects(dir)).toEqual(reviewing);

    await h.engine.request({ type: "refresh", scope: ["review"] });
    await h.engine.request({ type: "reject", paths: ["a.txt"] });
    await h.engine.request({ type: "reject_undo", path: "a.txt" });
    await h.engine.dispose();
    const kept = everythingKept(dir);
    expect(kept).toContain("claude");
    expect(kept).not.toContain(createHash("sha256").update(readFileSync(join(dir, ".env"))).digest("hex")); // a short secret can be guessed from it
    for (const mark of lineMarks(readFileSync(join(dir, ".env"), "utf8"))) expect(kept).not.toContain(mark);
    for (const value of ["before-the-save", "no-review", "while-running", "in-a-review"]) expect(kept).not.toContain(value);
  });

  it("asks all the same when Claude moves it to where the review sees it", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    t.edit("a.txt", "one\nclaude\n");
    await t.end();
    await save(h, ".env", key("in-a-review"));
    const t2 = await turn(h, dir);
    await t2.bash("b1", () => renameSync(join(dir, ".env"), join(dir, "settings.txt")));
    await t2.end();
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["settings.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["settings.txt"] });
    expect(readFileSync(join(dir, "settings.txt"), "utf8")).toBe("KEY=in-a-review\n");
    await h.engine.request({ type: "reject", paths: ["a.txt"] }); // as it was when the user saved
  });
});
