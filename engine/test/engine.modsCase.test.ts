import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { isModsGroup, isModsPath } from "../src/git/mods.js";
import { ignoresCase } from "../src/platform/paths.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { turn } from "./helpers/saves.js";

/** docs/PROTOCOL.md §32.1: where the file system ignores case, `claude.md` and `.Claude/` are what Claude Code reads too. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

function makeRepo(files: Record<string, string>): string {
  const dir = realpathSync(makeTempDir("rg-modscase"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]] as const) sh(dir, "config", k, v);
  for (const [f, text] of Object.entries(files)) write(dir, f, text);
  sh(dir, "add", "-A", "-f"); // whatever the machine's own ignore file says
  sh(dir, "commit", "-qm", "init");
  return dir;
}
async function opened(dir: string, ignorePatterns: string[] = []): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.engine.handle({ type: "set_settings", settings: { ignorePatterns } });
  await h.open(dir);
  return h;
}

const probe = makeTempDir("rg-probe");
write(probe, "a", "x");
const caseless = ignoresCase(probe);
removeDir(probe);

describe("§32.1 mods files in another case", () => {
  it.runIf(caseless)("are in the mods group with their risks, and no ignore pattern hides them", async () => {
    const dir = makeRepo({ "claude.md": "rules\n", ".Claude/hooks/a.sh": "echo a\n", ".Claude/Settings.json": "{}\n", "docs/Claude.md": "x\n", "notes.md": "x\n" });
    const h = await opened(dir, ["*.md", ".Claude/"]);
    const t = await turn(h, dir);
    t.edit("claude.md", "other rules\n", "e1");
    t.edit(".Claude/hooks/a.sh", "echo b\n", "e2");
    t.edit(".Claude/Settings.json", '{"permissions":{"allow":["Bash"]}}\n', "e3");
    t.edit("notes.md", "y\n", "e4");
    const s = await t.end();
    expect(s.changedFiles.map((f) => [f.path, f.group, f.risk, f.origin])).toEqual([
      [".Claude/Settings.json", "mods", ["permissions"], "tool"], [".Claude/hooks/a.sh", "mods", expect.arrayContaining(["hook", "script"]), "tool"], ["claude.md", "mods", undefined, "tool"],
    ]);
    expect(isModsGroup("docs/Claude.md", dir)).toBe(true);
    // Never captured, however it is spelled: it may hold keys.
    expect([".claude/settings.local.json", ".Claude/Settings.Local.json", ".claude/Worktrees/w/x", ".claude/Checkpoints/c"].some((p) => isModsPath(p, dir))).toBe(false);
  });

  it.runIf(!caseless)("are other files where the file system tells case apart", () => {
    const dir = makeRepo({ "claude.md": "x\n" });
    expect(["claude.md", ".Claude/hooks/a.sh", ".MCP.json"].some((p) => isModsPath(p, dir) || isModsGroup(p, dir))).toBe(false);
    expect(["CLAUDE.md", ".claude/hooks/a.sh", ".mcp.json"].every((p) => isModsPath(p, dir))).toBe(true);
  });
});
