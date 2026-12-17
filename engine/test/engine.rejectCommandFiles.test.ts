import { existsSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolFileEntry } from "../src/session/events.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, read, removeDir, sh, write } from "./helpers/repo.js";

/**
 * "Revert only the other M" (docs/PROTOCOL.md §31.2): the clients send the pending files no command explains as
 * `reject {paths}`. The files of commands stay pending and as they are on disk — an edit, a rename, a deletion and a new
 * file — while the same four kinds among the others go back, also with the forced retry of §19.1.
 */

const KINDS = ["edit", "old", "gone"] as const;

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

/** `<who>-edit`, `<who>-old` (renamed to `<who>-new`), `<who>-gone` (deleted) and `<who>-added`, changed by `who`. */
function change(dir: string, who: string): void {
  write(dir, `${who}-edit.txt`, `${who} edited\n`);
  renameSync(join(dir, `${who}-old.txt`), join(dir, `${who}-new.txt`));
  rmSync(join(dir, `${who}-gone.txt`));
  write(dir, `${who}-added.txt`, `${who} added\n`);
}

const touched = (dir: string, who: string, tool: string): ToolFileEntry[] =>
  ["edit", "old", "new", "gone", "added"].map((k) => ({ path: join(dir, `${who}-${k}.txt`), tools: [tool], count: 1, toolUseIds: [`${who}-1`] }));

async function reviewing(): Promise<{ h: Harness; dir: string }> {
  const dir = realpathSync(makeTempDir("rg-rcmd"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  // Enough text of its own for git to pair each rename with its old path.
  for (const who of ["tool", "bash", "skill"]) for (const k of KINDS) write(dir, `${who}-${k}.txt`, `${who} ${k}\n`.repeat(20));
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  await h.engine.request({ type: "send", text: "work" });
  for (const who of ["tool", "bash", "skill"]) change(dir, who);
  h.session().emitTurnEnd({ toolFiles: [...touched(dir, "tool", "Edit"), ...touched(dir, "bash", "Bash"), ...touched(dir, "skill", "Skill")] });
  await h.waitFor((s) => s.gate.phase === "reviewing", "reviewing");
  return { h, dir };
}

const listed = (h: Harness) => h.engine.state.changedFiles.map((f) => [f.path, f.status, f.origin, f.state]).sort();
const ofCommands = ["bash", "skill"].flatMap((who) => [
  [`${who}-added.txt`, "A", who, "pending"],
  [`${who}-edit.txt`, "M", who, "pending"],
  [`${who}-gone.txt`, "D", who, "pending"],
  [`${who}-new.txt`, "R", who, "pending"],
]);
const others = (h: Harness) => h.engine.state.changedFiles.filter((f) => f.origin === "tool").map((f) => f.path);

function expectOthersBackAndCommandsKept(h: Harness, dir: string): void {
  expect(listed(h)).toEqual(ofCommands);
  for (const k of KINDS) expect(read(dir, `tool-${k}.txt`)).toBe(`tool ${k}\n`.repeat(20));
  expect([existsSync(join(dir, "tool-new.txt")), existsSync(join(dir, "tool-added.txt"))]).toEqual([false, false]);
  for (const who of ["bash", "skill"]) {
    expect(read(dir, `${who}-edit.txt`)).toBe(`${who} edited\n`);
    expect(read(dir, `${who}-new.txt`)).toBe(`${who} old\n`.repeat(20));
    expect(read(dir, `${who}-added.txt`)).toBe(`${who} added\n`);
    expect([existsSync(join(dir, `${who}-old.txt`)), existsSync(join(dir, `${who}-gone.txt`))]).toEqual([false, false]);
  }
}

describe("reject {paths} of the files no command explains (§31.2)", () => {
  it("reverts them and leaves the files of commands pending and unchanged on disk: edited, renamed, deleted, new", async () => {
    const { h, dir } = await reviewing();
    expect(listed(h)).toHaveLength(12);
    await h.engine.request({ type: "reject", paths: others(h) });
    expectOthersBackAndCommandsKept(h, dir);
  });

  it("the forced retry after file_changed_since_review leaves them too", async () => {
    const { h, dir } = await reviewing();
    const paths = others(h);
    write(dir, "tool-edit.txt", "edited in the IDE afterwards\n");
    const e = (await h.engine.request({ type: "reject", paths }).catch((x: unknown) => x)) as Error;
    expect(e.message).toBe("file_changed_since_review:tool-edit.txt");
    expect(listed(h)).toHaveLength(12);
    await h.engine.request({ type: "reject", paths, force: true });
    expectOthersBackAndCommandsKept(h, dir);
  });
});
