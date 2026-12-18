import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineCommand } from "../src/protocol.js";
import { skillAllowedTools } from "../src/session/skillTools.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { refused, save, turn } from "./helpers/saves.js";

/**
 * docs/PROTOCOL.md §83.4 as Windows has it, on every OS: a file made with `CopyFile` keeps the change time of the one it was
 * copied from (only its creation time is new), and two names that differ in case compare as one path.
 */
const windows = vi.hoisted(() => ({ copies: new Map<string, number>(), born: new Map<string, number>(), ignoresCase: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const asCopied = (look: typeof fs.lstat) => async (path: string) => {
    const st = await look(path);
    const from = windows.copies.get(path);
    const born = windows.born.get(path);
    if (from === undefined && born === undefined) return st;
    const copied = from === undefined ? {} : { ctimeMs: from, mtimeMs: from, birthtimeMs: Math.max(st.birthtimeMs, st.ctimeMs) };
    return Object.assign(Object.create(Object.getPrototypeOf(st)) as typeof st, st, copied, born === undefined ? {} : { birthtimeMs: born });
  };
  return { ...fs, lstat: asCopied(fs.lstat as typeof fs.lstat), stat: asCopied(fs.stat as typeof fs.lstat) };
});
vi.mock("../src/platform/paths.js", async (original) => {
  const paths = await original<typeof import("../src/platform/paths.js")>();
  return { ...paths, normalizeForCompare: (p: string) => (windows.ignoresCase ? paths.normalizeForCompare(p).toLowerCase() : paths.normalizeForCompare(p)) };
});

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
  windows.copies.clear();
  windows.born.clear();
  windows.ignoresCase = false;
});

/** `CopyFile`: the copy has the times of `from`, all but its creation. */
function copy(from: string, to: string): void {
  const { ctimeMs } = lstatSync(from);
  copyFileSync(from, to);
  windows.copies.set(to, ctimeMs);
}
/** Claude made `path` in a turn, then the user saved it in the app. */
async function reviewed(path: string): Promise<{ h: Harness; dir: string }> {
  const dir = realpathSync(makeTempDir("rg-win"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]] as const) sh(dir, "config", k, v);
  write(dir, "kept.txt", "kept\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  const t = await turn(h, dir);
  t.edit(path, "one\n");
  await t.end();
  await save(h, path, (s) => `${s}mine\n`);
  return { h, dir };
}
async function runs(h: Harness, dir: string, what: () => void, id = "b1"): Promise<void> {
  const t = await turn(h, dir);
  await t.bash(id, what);
  await t.end();
}
const origins = (h: Harness) => h.engine.state.changedFiles.map((f) => [f.path, f.origin, f.savedInApp]);
async function asks(h: Harness, dir: string, path: string, commands: EngineCommand[]): Promise<void> {
  for (const cmd of commands) {
    expect((await refused(h, h.engine.request(cmd), cmd.type)).paths, cmd.type).toContain(path);
    expect(readFileSync(join(dir, path), "utf8"), cmd.type).toBe("one\nmine\n");
  }
}
const all = (path: string): EngineCommand[] => [{ type: "reject", paths: [path] }, { type: "reject_all" }, { type: "rewind", toTurn: 1, mode: "files" }];

describe("§31 a file a command copied has the old file's change time", () => {
  it("it is the command's, and it asks once it is the only one with the text", async () => {
    const { h, dir } = await reviewed("new.txt");
    await runs(h, dir, () => copy(join(dir, "new.txt"), join(dir, "copy.txt")));
    expect(origins(h)).toEqual([["copy.txt", "bash", undefined], ["new.txt", "tool", true]]);
    await runs(h, dir, () => rmSync(join(dir, "new.txt")), "b2");
    await asks(h, dir, "copy.txt", all("copy.txt"));
  });

  it("§33.5 a skill made from an older file in this turn pre-allows nothing", async () => {
    const dir = realpathSync(makeTempDir("rg-win"));
    dirs.push(dir);
    write(dir, "old.md", "---\nallowed-tools: Read\n---\n");
    await new Promise((r) => setTimeout(r, 50));
    const turnStart = Date.now();
    await new Promise((r) => setTimeout(r, 50));
    mkdirSync(join(dir, ".claude/skills/x"), { recursive: true });
    copy(join(dir, "old.md"), join(dir, ".claude/skills/x/SKILL.md"));
    const where = { projectDirs: [dir], configDir: null, plugins: [] };
    expect(await skillAllowedTools("x", where)).toEqual(["Read"]);
    expect(await skillAllowedTools("x", { ...where, unchangedSince: turnStart })).toEqual([]);
  });
});

describe("§31 a creation time later than now (set ahead, or another machine's clock)", () => {
  const ahead = () => Date.now() + 3_600_000;

  it("a file a command made and dated ahead is still the command's", async () => {
    const { h, dir } = await reviewed("new.txt");
    await runs(h, dir, () => {
      write(dir, "ahead.txt", "x\n");
      windows.born.set(join(dir, "ahead.txt"), ahead());
    });
    expect(origins(h)).toEqual([["ahead.txt", "bash", undefined], ["new.txt", "tool", true]]);
  });

  it("§33.5 a skill file dated ahead still pre-allows nothing", async () => {
    const dir = realpathSync(makeTempDir("rg-win"));
    dirs.push(dir);
    mkdirSync(join(dir, ".claude/skills/x"), { recursive: true });
    write(dir, ".claude/skills/x/SKILL.md", "---\nallowed-tools: Read\n---\n");
    await new Promise((r) => setTimeout(r, 50));
    const turnStart = Date.now();
    windows.born.set(join(dir, ".claude/skills/x/SKILL.md"), ahead());
    const where = { projectDirs: [dir], configDir: null, plugins: [] };
    expect(await skillAllowedTools("x", where)).toEqual(["Read"]);
    expect(await skillAllowedTools("x", { ...where, unchangedSince: turnStart })).toEqual([]);
  });
});

const CASELESS = existsSync(import.meta.filename.toUpperCase());
describe.skipIf(!CASELESS)("§83.4 only the case of the name changed", () => {
  it.each([["as macOS compares them", false], ["as Windows compares them", true]])("the file's, %s: the command's, and it asks", async (_, ignoresCase) => {
    windows.ignoresCase = ignoresCase;
    const { h, dir } = await reviewed("new.txt");
    await runs(h, dir, () => renameSync(join(dir, "new.txt"), join(dir, "New.txt")));
    expect(origins(h)).toEqual([["New.txt", "bash", true]]);
    await asks(h, dir, "New.txt", all("New.txt"));
  });

  it.each([["as macOS compares them", false], ["as Windows compares them", true]])("its folder's, %s: no call explains the file any more, and a reject of it asks", async (_, ignoresCase) => {
    windows.ignoresCase = ignoresCase;
    const { h, dir } = await reviewed("src/new.txt");
    await runs(h, dir, () => renameSync(join(dir, "src"), join(dir, "Src")));
    expect(origins(h)).toEqual([["Src/new.txt", "external", true]]);
    await asks(h, dir, "Src/new.txt", [{ type: "reject", paths: ["Src/new.txt"] }]);
    await h.engine.request({ type: "reject_all" });
    expect(readFileSync(join(dir, "Src/new.txt"), "utf8")).toBe("one\nmine\n");
  });
});
