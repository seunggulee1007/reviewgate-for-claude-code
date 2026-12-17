import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECT_FILE_MAX_LINES } from "../src/files/browse.js";
import type { ProjectFileEdit } from "../src/protocol.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §83: editing a project file in the app — `project_file`'s `edit` and `save_file`. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});
const tempDir = (prefix: string): string => {
  const d = realpathSync(makeTempDir(prefix));
  dirs.push(d);
  return d;
};

async function opened(files: Record<string, string | Buffer> = {}): Promise<{ h: Harness; dir: string }> {
  const dir = tempDir("rg-edit");
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, "a.txt", "one\ntwo\n");
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}

const editOf = async (h: Harness, path: string, text = false): Promise<ProjectFileEdit> => (await h.engine.request({ type: "project_file", path, ...(text ? { text } : {}) })).edit!;
/** The text and the version a client opens `path` with. */
async function openForEdit(h: Harness, path: string): Promise<{ text: string; version: string }> {
  const edit = await editOf(h, path, true);
  if (!("version" in edit)) throw new Error(`${path} is blocked: ${edit.blocked}`);
  return { text: edit.text!, version: edit.version };
}

const posix = process.platform !== "win32";
const asUser = posix && process.getuid?.() !== 0;

describe("§83 project_file says whether the file can be edited", () => {
  it("the exact text (CRLF, no final newline) when asked for, without the byte order mark; a version that follows the bytes", async () => {
    const { h, dir } = await opened({ "crlf.txt": "a\r\nb\nc", "bom.txt": "\uFEFFa\n", "empty.txt": "" });
    expect((await openForEdit(h, "crlf.txt")).text).toBe("a\r\nb\nc");
    expect((await openForEdit(h, "bom.txt")).text).toBe("a\n");
    expect((await openForEdit(h, "empty.txt")).text).toBe("");
    const before = await editOf(h, "a.txt");
    expect(before).toEqual({ version: expect.any(String) }); // no text unless asked for
    expect(await editOf(h, "a.txt")).toEqual(before);
    write(dir, "a.txt", "one\ntwo!\n");
    expect(await editOf(h, "a.txt")).not.toEqual(before);
  });

  it("names why a file is read-only: binary, too large, not UTF-8", async () => {
    const { h } = await opened({
      "blob.bin": Buffer.from([1, 2, 0, 3]),
      "late-nul.txt": Buffer.concat([Buffer.from("x".repeat(9000)), Buffer.from([0])]),
      "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
      "long.txt": "x\n".repeat(PROJECT_FILE_MAX_LINES + 1),
    });
    expect(await editOf(h, "blob.bin", true)).toEqual({ blocked: "binary" });
    expect(await editOf(h, "late-nul.txt")).toEqual({ blocked: "binary" });
    expect(await editOf(h, "latin1.txt")).toEqual({ blocked: "not_utf8" });
    expect(await editOf(h, "long.txt")).toEqual({ blocked: "too_large" });
  });

  it("a file in a nested repository or a submodule", async () => {
    const { h, dir } = await opened({ ".gitmodules": '[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib.git\n', "lib/x.txt": "x\n" });
    mkdirSync(join(dir, "vendor/acme"), { recursive: true });
    sh(join(dir, "vendor/acme"), "init", "-q");
    write(dir, "vendor/acme/y.txt", "y\n");
    expect(await editOf(h, "vendor/acme/y.txt")).toEqual({ blocked: "nested_repository" });
    expect(await editOf(h, "lib/x.txt")).toEqual({ blocked: "nested_repository" });
  });

  it.runIf(posix)("a symlink, also a folder that is one", async () => {
    const { h, dir } = await opened({ "src/b.txt": "b\n" });
    symlinkSync("a.txt", join(dir, "link.txt"));
    symlinkSync("src", join(dir, "srclink"));
    expect(await editOf(h, "link.txt")).toEqual({ blocked: "symlink" });
    expect(await editOf(h, "srclink/b.txt")).toEqual({ blocked: "symlink" });
    expect(await editOf(h, "src/b.txt")).toHaveProperty("version");
  });

  it.runIf(asUser)("a file, or a folder, the user may not write", async () => {
    const { h, dir } = await opened({ "ro/c.txt": "c\n" });
    chmodSync(join(dir, "a.txt"), 0o444);
    expect(await editOf(h, "a.txt")).toEqual({ blocked: "read_only" });
    chmodSync(join(dir, "ro"), 0o555);
    try {
      expect(await editOf(h, "ro/c.txt")).toEqual({ blocked: "read_only" });
    } finally {
      chmodSync(join(dir, "ro"), 0o755);
    }
  });
});
