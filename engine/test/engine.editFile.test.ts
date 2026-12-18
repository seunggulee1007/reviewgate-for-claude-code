import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECT_FILE_MAX_LINES } from "../src/files/browse.js";
import { fileVersion, keepLineEndings, SAVE_FILE_MAX_BYTES, saveProjectFile } from "../src/files/edit.js";
import type { EngineEvent, ProjectFileEdit } from "../src/protocol.js";
import { changeTimeMs } from "../src/session/provenance.js";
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

/** The refusal `request` ends with: its `code` and what comes with it. */
async function refused(h: Harness, request: Promise<unknown>): Promise<Extract<EngineEvent, { type: "result" }>> {
  await expect(request).rejects.toThrow();
  return h.ofType("result").filter((r) => !r.ok).at(-1)!;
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

describe("§83 save_file", () => {
  const bytes = (dir: string, rel: string) => readFileSync(join(dir, rel));
  /** Opens `path`, saves `text` over it and gives the reply. */
  const save = async (h: Harness, path: string, text: string) => h.engine.request({ type: "save_file", path, text, version: (await openForEdit(h, path)).version });

  it("writes the text and replies the version the next save goes with", async () => {
    const { h, dir } = await opened();
    const first = await save(h, "a.txt", "one\n2\n");
    expect(first).toMatchObject({ type: "file_saved", path: "a.txt", size: 6 });
    expect(bytes(dir, "a.txt").toString()).toBe("one\n2\n");
    expect(first.version).toBe((await openForEdit(h, "a.txt")).version);
    const second = await h.engine.request({ type: "save_file", path: "a.txt", text: "", version: first.version });
    expect(second.size).toBe(0);
    expect(bytes(dir, "a.txt")).toHaveLength(0);
    expect(readdirSync(dir).sort()).toEqual([".git", "a.txt"]); // no temporary file left
    expect(readdirSync(join(dir, ".git/reviewgate/tmp"))).toEqual([]);
  });

  it("keeps CRLF and the byte order mark of a text an editor gives back with \\n", async () => {
    const { h, dir } = await opened({ "win.txt": "\uFEFFone\r\ntwo\r\nthree\r\n" });
    await save(h, "win.txt", "one\n2\nnew\nthree\n");
    expect(bytes(dir, "win.txt").toString()).toBe("\uFEFFone\r\n2\r\nnew\r\nthree\r\n");
  });

  it("a path git has no name for is refused as any other: never there, in a nested repository, a folder, no text at all", async () => {
    const { h, dir } = await opened({ "src/b.txt": "b\n" });
    mkdirSync(join(dir, "vendor/acme"), { recursive: true });
    sh(join(dir, "vendor/acme"), "init", "-q");
    write(dir, "vendor/acme/y.txt", "y\n");
    for (const [path, want] of [
      ["never.txt", { code: "file_not_found" }],
      ["vendor/acme/y.txt", { code: "file_not_editable", reason: "nested_repository" }],
      ["src", { code: "not_a_file" }],
      [7 as unknown as string, { code: "invalid_path" }],
    ] as const) {
      expect(await refused(h, h.engine.request({ type: "save_file", path, text: "x\n", version: "0" })), String(path)).toMatchObject(want);
    }
    expect(h.ofType("error")).toEqual([]);
  });

  it("takes only the mark it left out: a second U+FEFF at the start is the file's text", async () => {
    const { h, dir } = await opened({ "two.txt": "\uFEFF\uFEFFone\n" });
    const { text } = await openForEdit(h, "two.txt");
    expect(text).toBe("\uFEFFone\n");
    await save(h, "two.txt", `${text}two\n`);
    expect(bytes(dir, "two.txt").toString()).toBe("\uFEFF\uFEFFone\ntwo\n");
  });

  it("the final newline is as the user left it", async () => {
    const { h, dir } = await opened({ "none.txt": "a\r\nb" });
    await save(h, "none.txt", "a\nc");
    expect(bytes(dir, "none.txt").toString()).toBe("a\r\nc");
    await save(h, "none.txt", "a\nc\n");
    expect(bytes(dir, "none.txt").toString()).toBe("a\r\nc\r\n");
    await save(h, "a.txt", "one\ntwo");
    expect(bytes(dir, "a.txt").toString()).toBe("one\ntwo");
  });

  it("mixed line endings: untouched lines keep theirs, a changed line the one it replaces, a new line the one before it", () => {
    expect(keepLineEndings("a\r\nb\nc\r\nd\n", "a\nB\nc\nd\n")).toBe("a\r\nB\nc\r\nd\n");
    expect(keepLineEndings("a\r\nb\nc\r\nd\n", "0\na\nb\nc\nnew\nd\n")).toBe("0\r\na\r\nb\nc\r\nnew\r\nd\n");
    expect(keepLineEndings("a\r\nb\nc\r\nd\n", "b\nd\n")).toBe("b\nd\n");
    expect(keepLineEndings("a\r\nb\nc\r\nd\n", "a\nb\nc\nd\n")).toBe("a\r\nb\nc\r\nd\n");
    expect(keepLineEndings("a\rb\r", "a\nc\n")).toBe("a\rc\r");
    expect(keepLineEndings("", "a\r\nb\n")).toBe("a\r\nb\n"); // nothing to keep
  });

  it("a lone \\r is never put right before an empty line that ends in \\n: the two would read as one line ending", () => {
    const lines = (s: string) => s.split(/\r\n|\n|\r/);
    expect(keepLineEndings("a\rb\nc\n", "a\n\nc\n")).toBe("a\r\rc\n");
    for (const [old, text] of [["a\rb\nc\n", "a\n\n\nc\n"], ["a\rb\n\n\nc\n", "a\n\n\n\nc\n"], ["a\rb\r\nc\n", "a\n\nc\n"], ["a\rb\n", "a\n\n"], ["\n\ra\r\nb\r", "\n\n\n\nb\n"]] as const) {
      expect(lines(keepLineEndings(old, text))).toEqual(lines(text));
    }
  });

  it("a mixed file of many changed lines is saved in time", () => {
    const old = Array.from({ length: 20_000 }, (_, i) => `old ${i}${i % 2 ? "\r\n" : "\n"}`).join("");
    const text = Array.from({ length: 20_000 }, (_, i) => `new ${i}\n`).join("");
    const started = Date.now();
    const out = keepLineEndings(old, text);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(out.startsWith("new 0\nnew 1\r\nnew 2\n")).toBe(true);
  });

  it.runIf(posix)("keeps the mode: executable, private", async () => {
    const { h, dir } = await opened({ "run.sh": "#!/bin/sh\necho a\n", "secret.env": "A=1\n" });
    chmodSync(join(dir, "run.sh"), 0o755);
    chmodSync(join(dir, "secret.env"), 0o600);
    await save(h, "run.sh", "#!/bin/sh\necho b\n");
    await save(h, "secret.env", "A=2\n");
    expect(statSync(join(dir, "run.sh")).mode & 0o777).toBe(0o755);
    expect(statSync(join(dir, "secret.env")).mode & 0o777).toBe(0o600);
  });

  it("refuses a stale version with the one on disk, writing nothing; `overwrite` with that version writes", async () => {
    const { h, dir } = await opened();
    const { version } = await openForEdit(h, "a.txt");
    write(dir, "a.txt", "someone else\n");
    const now = (await openForEdit(h, "a.txt")).version;
    expect(await refused(h, h.engine.request({ type: "save_file", path: "a.txt", text: "mine\n", version }))).toMatchObject({ code: "file_changed_on_disk", version: now });
    expect(bytes(dir, "a.txt").toString()).toBe("someone else\n");
    // Changed once more since the refusal: refused again.
    write(dir, "a.txt", "again\n");
    const last = (await openForEdit(h, "a.txt")).version;
    expect(await refused(h, h.engine.request({ type: "save_file", path: "a.txt", text: "mine\n", version, overwrite: now }))).toMatchObject({ code: "file_changed_on_disk", version: last });
    await h.engine.request({ type: "save_file", path: "a.txt", text: "mine\n", version, overwrite: last });
    expect(bytes(dir, "a.txt").toString()).toBe("mine\n");
  });

  it("never creates: a missing or deleted file, a folder", async () => {
    const { h, dir } = await opened({ "src/b.txt": "b\n" });
    const { version } = await openForEdit(h, "a.txt");
    rmSync(join(dir, "a.txt"));
    expect(await refused(h, h.engine.request({ type: "save_file", path: "a.txt", text: "x", version }))).toMatchObject({ code: "file_not_found" });
    expect(existsSync(join(dir, "a.txt"))).toBe(false);
    expect(await refused(h, h.engine.request({ type: "save_file", path: "src", text: "x", version }))).toMatchObject({ code: "not_a_file" });
  });

  it("refuses paths outside the project and under .git", async () => {
    const { h, dir } = await opened();
    const outside = tempDir("rg-edit-out");
    write(outside, "x.txt", "x\n");
    const version = (await openForEdit(h, "a.txt")).version;
    for (const path of ["../x.txt", join(outside, "x.txt"), ".git/config", "src/../../x.txt", ""]) {
      expect(await refused(h, h.engine.request({ type: "save_file", path, text: "no", version }))).toMatchObject({ code: "invalid_path" });
    }
    expect(bytes(dir, ".git/config").toString()).not.toBe("no");
  });

  it.runIf(posix)("never through a symlink — out of the project, inside it, or a folder that is one", async () => {
    const { h, dir } = await opened({ "src/b.txt": "b\n" });
    const outside = tempDir("rg-edit-out");
    write(outside, "x.txt", "one\ntwo\n"); // the bytes of a.txt: the version matches
    const { version } = await openForEdit(h, "a.txt");
    symlinkSync(join(outside, "x.txt"), join(dir, "out.txt"));
    symlinkSync(outside, join(dir, "outdir"));
    symlinkSync("a.txt", join(dir, "in.txt"));
    symlinkSync("src", join(dir, "srclink"));
    const save = (path: string) => h.engine.request({ type: "save_file", path, text: "no", version });
    expect(await refused(h, save("out.txt"))).toMatchObject({ code: "invalid_path" });
    expect(await refused(h, save("outdir/x.txt"))).toMatchObject({ code: "invalid_path" });
    expect(await refused(h, save("in.txt"))).toMatchObject({ code: "file_not_editable", reason: "symlink" });
    expect(await refused(h, save("srclink/b.txt"))).toMatchObject({ code: "file_not_editable", reason: "symlink" });
    expect(bytes(outside, "x.txt").toString()).toBe("one\ntwo\n");
    expect(bytes(dir, "a.txt").toString()).toBe("one\ntwo\n");
    // The file opened became a link out since.
    rmSync(join(dir, "a.txt"));
    symlinkSync(join(outside, "x.txt"), join(dir, "a.txt"));
    expect(await refused(h, save("a.txt"))).toMatchObject({ code: "invalid_path" });
    expect(bytes(outside, "x.txt").toString()).toBe("one\ntwo\n");
  });

  it.runIf(posix)("a FIFO is refused at once", async () => {
    const { h, dir } = await opened();
    execFileSync("mkfifo", [join(dir, "pipe")]);
    expect(await refused(h, h.engine.request({ type: "project_file", path: "pipe", text: true }))).toMatchObject({ code: "not_a_file" });
    expect(await refused(h, h.engine.request({ type: "save_file", path: "pipe", text: "x", version: "v" }))).toMatchObject({ code: "not_a_file" });
  });

  it("refuses what cannot be edited, and a text that is none", async () => {
    const { h, dir } = await opened({ "blob.bin": Buffer.from([1, 0]), "latin1.txt": Buffer.from([0xe9, 0x0a]) });
    mkdirSync(join(dir, "vendor/acme"), { recursive: true });
    sh(join(dir, "vendor/acme"), "init", "-q");
    write(dir, "vendor/acme/y.txt", "one\ntwo\n");
    const { version } = await openForEdit(h, "a.txt");
    const at = (path: string) => createHash("sha256").update(bytes(dir, path)).digest("hex");
    const save = (path: string, text: string, v = version) => h.engine.request({ type: "save_file", path, text, version: v });
    expect(await refused(h, save("vendor/acme/y.txt", "x"))).toMatchObject({ code: "file_not_editable", reason: "nested_repository" });
    expect(await refused(h, save("blob.bin", "x", at("blob.bin")))).toMatchObject({ code: "file_not_editable", reason: "binary" });
    expect(await refused(h, save("latin1.txt", "x", at("latin1.txt")))).toMatchObject({ code: "file_not_editable", reason: "not_utf8" });
    expect(await refused(h, save("a.txt", "x\0"))).toMatchObject({ code: "invalid_text" });
    expect(await refused(h, save("a.txt", "x\uD800"))).toMatchObject({ code: "invalid_text" });
    expect(await refused(h, save("a.txt", 5 as unknown as string))).toMatchObject({ code: "invalid_text" });
    expect(await refused(h, save("a.txt", "x".repeat(SAVE_FILE_MAX_BYTES + 1)))).toMatchObject({ code: "file_not_editable", reason: "too_large" });
    expect(bytes(dir, "a.txt").toString()).toBe("one\ntwo\n");
    if (asUser) {
      chmodSync(join(dir, "a.txt"), 0o444);
      expect(await refused(h, save("a.txt", "x"))).toMatchObject({ code: "file_not_editable", reason: "read_only" });
    }
  });

  it("the same text writes nothing", async () => {
    const { h, dir } = await opened({ "win.txt": "a\r\nb\r\n" });
    const before = statSync(join(dir, "win.txt"), { bigint: true });
    const { version } = await openForEdit(h, "win.txt");
    expect((await save(h, "win.txt", "a\nb\n")).version).toBe(version);
    expect(statSync(join(dir, "win.txt"), { bigint: true }).ctimeNs).toBe(before.ctimeNs);
  });
});

describe("§83.3 what a save replaced", () => {
  it("has the change time every other reader of the file has, to the last digit", async () => {
    const dir = tempDir("rg-edit");
    for (let i = 0; i < 40; i++) {
      const path = `f${i}.txt`;
      write(dir, path, `${i}\n`);
      const expected = changeTimeMs(lstatSync(join(dir, path)));
      const saved = await saveProjectFile(dir, null, { path, text: "mine\n", version: fileVersion(readFileSync(join(dir, path))) });
      expect(saved.was?.changedAt, path).toBe(expected);
    }
  });
});
