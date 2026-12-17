import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** A file the disk names in another way than git does (decomposed, another case) is one file. */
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
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");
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

const NAMES: [string, boolean, string, string][] = [
  ["a decomposed name", ignoresForm, "메모.txt".normalize("NFC"), "메모.txt".normalize("NFD")],
  ["another case", ignoresCase, "src/both.txt", "Src/Both.txt"],
];

describe.each(NAMES)("%s on disk", (_what, here, inGit, onDisk) => {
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
      const at = onDisk.split("/").slice(0, i);
      const was = inGit.split("/")[i]!;
      renameSync(join(dir, ...at, was), join(dir, ...at, "moving"));
      renameSync(join(dir, ...at, "moving"), join(dir, ...at, part));
    }
    expect(readdirSync(join(dir, onDisk, ".."))).toContain(onDisk.split("/").at(-1));
    expect(sh(dir, "ls-files", "-z").split("\0").filter(Boolean)).toEqual([inGit]);
    const h = await opened(dir);
    await edits(h, dir, editPath, (s) => s.replace("2\n", "claude\n"), "e1");
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.origin])).toEqual([[inGit, "tool"]]);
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
});
