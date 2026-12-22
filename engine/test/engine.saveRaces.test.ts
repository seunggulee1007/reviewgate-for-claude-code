import { chmodSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent } from "../src/protocol.js";
import { fileVersion, saveProjectFile, setSaveFolderNamesMax } from "../src/files/edit.js";
import type { ReviewGate } from "../src/review/gate.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { turn } from "./helpers/saves.js";

/** docs/PROTOCOL.md §83.2: what may happen between a save's check and its write — the rename of the new file over the old one. */
const fs = vi.hoisted(() => ({
  write: null as (() => void) | null,
  rename: null as ((from: string, to: string, real: () => void) => void) | null,
  /** When set: the folder listings ("list"), the looks at a.txt ("check") and the renames over it ("rename"), in order. */
  trace: null as string[] | null,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const renameSync = (from: string, to: string) => {
    if (to.endsWith("a.txt")) fs.trace?.push("rename");
    return fs.rename ? fs.rename(from, to, () => real.renameSync(from, to)) : real.renameSync(from, to);
  };
  const writeSync = (...args: Parameters<typeof real.writeSync>) => {
    fs.write?.();
    return real.writeSync(...args);
  };
  const lstatSync = ((path: string, ...rest: unknown[]) => {
    if (String(path).endsWith("a.txt")) fs.trace?.push("check");
    return (real.lstatSync as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof real.lstatSync;
  const readdirSync = ((...args: unknown[]) => {
    fs.trace?.push("list");
    return (real.readdirSync as (...a: unknown[]) => unknown)(...args);
  }) as typeof real.readdirSync;
  const opendirSync = ((...args: unknown[]) => {
    fs.trace?.push("list");
    return (real.opendirSync as (...a: unknown[]) => unknown)(...args);
  }) as typeof real.opendirSync;
  const mocked = { renameSync, writeSync, lstatSync, readdirSync, opendirSync };
  return { ...real, ...mocked, default: { ...real, ...mocked } };
});
const errno = (code: string) => Object.assign(new Error(code), { code });

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  fs.rename = null;
  fs.write = null;
  fs.trace = null;
  setSaveFolderNamesMax(null);
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

async function opened(dir = makeRepo()): Promise<{ h: Harness; dir: string }> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}
function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-races"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]] as const) sh(dir, "config", k, v);
  write(dir, "src/a.txt", "one\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

const gateOf = (h: Harness) => (h.engine as unknown as { gate: ReviewGate }).gate;
const read = (dir: string) => readFileSync(join(dir, "src/a.txt"), "utf8");
async function save(h: Harness, text: string) {
  const { edit } = await h.engine.request({ type: "project_file", path: "src/a.txt", text: true });
  if (!edit || !("version" in edit)) throw new Error("cannot be edited");
  return { version: edit.version, saved: h.engine.request({ type: "save_file", path: "src/a.txt", text, version: edit.version }) };
}
async function refused(h: Harness, request: Promise<unknown>): Promise<Extract<EngineEvent, { type: "result" }>> {
  await expect(request).rejects.toThrow();
  return h.ofType("result").filter((r) => !r.ok).at(-1)!;
}
/** Runs `then` in place of the next rename of a save. */
const nextRename = (then: (from: string, to: string, real: () => void) => void) => {
  fs.rename = (from, to, real) => {
    if (!to.endsWith("a.txt")) return real();
    fs.rename = null;
    then(from, to, real);
  };
};

describe("§83.2 a save that starts over", () => {
  it.each(["collecting", "reverting"] as const)("waits for the end of the turn that began meanwhile (%s), and sees what it did to the file", async (busy) => {
    const { h, dir } = await opened();
    nextRename(() => {
      gateOf(h)[busy] = true;
      throw errno("ENOENT");
    });
    const { saved } = await save(h, "mine\n");
    const answer = refused(h, saved);
    await sleep(300);
    expect(read(dir)).toBe("one\n");
    writeFileSync(join(dir, "src/a.txt"), "reverted\n");
    gateOf(h)[busy] = false;
    expect(await answer).toMatchObject({ code: "file_changed_on_disk" });
    expect(read(dir)).toBe("reverted\n");
  });

  it("goes through when nothing stands in its way", async () => {
    const { h, dir } = await opened();
    nextRename(() => {
      throw errno("ENOENT");
    });
    expect(await (await save(h, "mine\n")).saved).toMatchObject({ type: "file_saved", path: "src/a.txt" });
    expect(read(dir)).toBe("mine\n");
  });
});

describe("§83.2 a save while the engine stops", () => {
  it("one that still waits is refused with nothing written: nothing would remember it", async () => {
    const { h, dir } = await opened();
    gateOf(h).collecting = true;
    const { saved } = await save(h, "mine\n");
    const answer = expect(saved).rejects.toThrow(/engine disposed/);
    await sleep(100);
    await h.engine.dispose();
    await answer;
    await sleep(100);
    expect(read(dir)).toBe("one\n");
  });

  it("one that was just written is remembered by the next engine", async () => {
    const { h, dir } = await opened();
    await h.engine.request({ type: "send", text: "go" });
    write(dir, "src/a.txt", "one\nclaude\n");
    h.session().emitTurnEnd({ toolFiles: [{ path: join(dir, "src/a.txt"), tools: ["Edit"], count: 1, toolUseIds: ["e1"] }] });
    await h.waitFor((s) => s.gate.phase === "reviewing", "the collection");
    let stopped: Promise<void> | undefined;
    nextRename((_from, _to, real) => {
      real();
      stopped = h.engine.dispose();
    });
    await (await save(h, "one\nclaude\nmine\n")).saved.catch(() => undefined);
    await stopped;
    expect(read(dir)).toBe("one\nclaude\nmine\n");
    expect(readdirSync(join(dir, ".git/reviewgate/tmp"))).toEqual([]);
    const { h: next } = await opened(dir);
    expect(next.engine.state.changedFiles.map((f) => [f.path, f.origin, f.savedInApp])).toEqual([["src/a.txt", "tool", true]]);
    expect(await refused(next, next.engine.request({ type: "reject_all" }))).toMatchObject({ code: "file_changed_since_review" });
  });
});

describe("§83.2 git's folder on another volume than the worktree", () => {
  /** The rename out of git's folder fails as it does between volumes; `then` runs in place of the next one, from beside the target. */
  const otherVolume = (then: (from: string, to: string, real: () => void) => void = (_from, _to, real) => real()) =>
    nextRename(() => {
      nextRename(then);
      throw errno("EXDEV");
    });
  const left = (dir: string) => [readdirSync(join(dir, "src")), readdirSync(join(dir, ".git/reviewgate/tmp"))];

  it("the new file is written beside the target; the mode stays and nothing is left over", async () => {
    const { h, dir } = await opened();
    if (process.platform !== "win32") chmodSync(join(dir, "src/a.txt"), 0o755);
    let from = "";
    otherVolume((temp, _to, real) => {
      from = temp;
      real();
    });
    await (await save(h, "mine\n")).saved;
    expect(from.startsWith(join(dir, "src", "a.txt.rg-"))).toBe(true);
    expect(read(dir)).toBe("mine\n");
    if (process.platform !== "win32") expect(statSync(join(dir, "src/a.txt")).mode & 0o777).toBe(0o755);
    expect(left(dir)).toEqual([["a.txt"], []]);
  });

  it("a folder that was deleted meanwhile is not made again", async () => {
    const { h, dir } = await opened();
    nextRename(() => {
      rmSync(join(dir, "src"), { recursive: true });
      throw errno("EXDEV");
    });
    expect(await refused(h, (await save(h, "mine\n")).saved)).toMatchObject({ code: "file_not_found" });
    expect(existsSync(join(dir, "src"))).toBe(false);
    expect(readdirSync(join(dir, ".git/reviewgate/tmp"))).toEqual([]);
  });

  it("what a crash left of a save is gone once the project is open again, and nothing else is", async () => {
    const { h, dir } = await opened();
    const tmp = join(dir, ".git/reviewgate/tmp");
    const atCrash = new Map<string, Buffer>();
    otherVolume((temp, _to, real) => {
      for (const f of [temp, ...readdirSync(tmp).map((n) => join(tmp, n))]) atCrash.set(f, readFileSync(f));
      real();
    });
    await (await save(h, "mine\n")).saved;
    await h.engine.dispose();
    for (const [f, content] of atCrash) writeFileSync(f, content);
    const own = "a.txt.rg-00000000-0000-4000-8000-000000000000";
    write(dir, `src/${own}`, "the user's\n");
    writeFileSync(join(tmp, "save-1"), "half of a te");
    writeFileSync(join(tmp, "beside-11111111-1111-4111-8111-111111111111"), join(dir, "src", own)); // not that save's name
    expect(readdirSync(join(dir, "src"))).toHaveLength(3);
    const { h: next } = await opened(dir);
    expect(readdirSync(join(dir, "src"))).toEqual(["a.txt", own]);
    expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([]);
    expect(read(dir)).toBe("mine\n");
    await (await save(next, "again\n")).saved;
    expect(read(dir)).toBe("again\n");
  });
});

describe("§83.3 a file deleted by a command while a save writes its new file", () => {
  it.each(["in git's folder", "beside the target"])("%s: it is the command's", async (where) => {
    const { h, dir } = await opened();
    write(dir, "src/b.txt", "b\n");
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      if (where === "beside the target") {
        nextRename(() => {
          fs.write = deletes;
          throw errno("EXDEV");
        });
      } else fs.write = deletes;
      // A command is another process: its delete comes a tick of the file system's clock after the save's step before it
      // (Windows and Linux date files by a clock that ticks every few ms; in one tick no time tells the two apart).
      function deletes(): void {
        fs.write = null;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        rmSync(join(dir, "src/b.txt"));
      }
      await (await save(h, "mine\n")).saved;
    });
    const s = await t.end();
    expect(s.changedFiles.map((f) => [f.path, f.status, f.origin])).toEqual([["src/a.txt", "M", "external"], ["src/b.txt", "D", "bash"]]);
  });

  it.each(["in git's folder", "beside the target"])("%s, in the save's own clock tick: it is the command's — Reject all brings it back", async (where) => {
    const { h, dir } = await opened();
    write(dir, "src/b.txt", "b\n");
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      // Inside the rename's step: the folder ends with the step's time, as for a delete after it in the same tick.
      const deletes = () =>
        nextRename((_from, _to, real) => {
          real();
          rmSync(join(dir, "src/b.txt"));
        });
      if (where === "beside the target") {
        nextRename(() => {
          deletes();
          throw errno("EXDEV");
        });
      } else deletes();
      await (await save(h, "mine\n")).saved;
    });
    const s = await t.end();
    expect(s.changedFiles.map((f) => [f.path, f.status, f.origin])).toEqual([["src/a.txt", "M", "external"], ["src/b.txt", "D", "bash"]]);
    await h.engine.request({ type: "reject_all" });
    expect(readFileSync(join(dir, "src/b.txt"), "utf8")).toBe("b\n");
    expect(read(dir)).toBe("mine\n");
  });
});

describe("§83.2 the last check before the rename", () => {
  it.each(["in git's folder", "beside the target"])("%s: the folder is listed before it, nothing of the engine's comes between it and the rename", async (where) => {
    const { h, dir } = await opened();
    if (where === "beside the target") {
      nextRename(() => {
        throw errno("EXDEV");
      });
    }
    fs.trace = [];
    await (await save(h, "mine\n")).saved;
    const trace = fs.trace;
    const rename = trace.lastIndexOf("rename");
    expect(trace.slice(rename - 1, rename + 1)).toEqual(["check", "rename"]);
    expect(trace.slice(0, rename).lastIndexOf("list")).toBeGreaterThan(-1);
    expect(read(dir)).toBe("mine\n");
  });
});

describe("§83.3 a folder the save does not list: a delete in the save's own clock tick passes for the user's, as before", () => {
  async function deletedInTheRename(prepare: (dir: string) => () => void) {
    const { h, dir } = await opened();
    write(dir, "src/b.txt", "b\n");
    const undo = prepare(dir);
    try {
      const t = await turn(h, dir);
      await t.bash("b1", async () => {
        nextRename((_from, _to, real) => {
          real();
          rmSync(join(dir, "src/b.txt"));
        });
        await (await save(h, "mine\n")).saved;
      });
      const s = await t.end();
      expect(s.changedFiles.map((f) => [f.path, f.status, f.origin])).toEqual([["src/a.txt", "M", "external"], ["src/b.txt", "D", "external"]]);
    } finally {
      undo();
    }
    await h.engine.request({ type: "reject", paths: ["src/b.txt"] });
    expect(readFileSync(join(dir, "src/b.txt"), "utf8")).toBe("b\n");
  }

  it("one with more entries than the limit", async () => {
    await deletedInTheRename(() => {
      setSaveFolderNamesMax(1);
      return () => setSaveFolderNamesMax(null);
    });
  });

  // Git cannot list it either, so no review sees a delete there: the save's step only notes no names for it.
  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)("one that cannot be listed", async () => {
    const dir = makeRepo();
    const steps = async () => {
      const names: string[][] = [];
      await sleep(20); // a tick of the file system's clock after the last change of the folder
      const version = fileVersion(readFileSync(join(dir, "src/a.txt")));
      await saveProjectFile(dir, null, { path: "src/a.txt", text: `${version}\n`, version }, { folderChanged: (_dir, _before, _after, n) => names.push(n) });
      return names;
    };
    expect((await steps()).some((n) => n.includes("a.txt"))).toBe(true);
    chmodSync(join(dir, "src"), 0o300);
    try {
      const names = await steps();
      expect(names.length).toBeGreaterThan(0);
      expect(names.flat()).toEqual([]);
    } finally {
      chmodSync(join(dir, "src"), 0o755);
    }
  });
});

describe("§83.2 write_failed", () => {
  it("the disk refuses the new file: the old one is as it was, nothing is left over", async () => {
    const { h, dir } = await opened();
    nextRename(() => {
      throw errno("ENOSPC");
    });
    expect(await refused(h, (await save(h, "mine\n")).saved)).toMatchObject({ code: "write_failed", error: "write_failed:ENOSPC" });
    expect(read(dir)).toBe("one\n");
    expect(readdirSync(join(dir, ".git/reviewgate/tmp"))).toEqual([]);
    await (await save(h, "mine\n")).saved;
    expect(read(dir)).toBe("mine\n");
  });

  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)("git's folder cannot be written", async () => {
    const { h, dir } = await opened();
    await (await save(h, "mine\n")).saved;
    const tmp = join(dir, ".git/reviewgate/tmp");
    chmodSync(tmp, 0o500);
    try {
      expect(await refused(h, (await save(h, "more\n")).saved)).toMatchObject({ code: "write_failed", error: "write_failed:EACCES" });
    } finally {
      chmodSync(tmp, 0o755);
    }
    expect(read(dir)).toBe("mine\n");
  });
});
