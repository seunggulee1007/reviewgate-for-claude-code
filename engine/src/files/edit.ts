// docs/PROTOCOL.md §83: editing a project file in the app — what can be edited, and the version a save is checked against.
import { createHash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, opendirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync, type BigIntStats, type Dir } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { diffArrays } from "diff";
import { CommandRefused } from "../errors.js";
import { repoRelativeInside } from "../platform/paths.js";
import type { EditBlock, ProjectFileEdit } from "../protocol.js";
import { changeTimeMs } from "../session/provenance.js";
import { nestedRepoRoot } from "../session/reviewScope.js";
import { wellFormed } from "../util/safeRead.js";
import type { ProjectBytes, ProjectFile } from "./browse.js";

const BOM = "\uFEFF";
/** `save_file` writes — and replaces — at most this many bytes: above §47's limit, so a file that grew past it while it was edited can still be saved. */
export const SAVE_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** How often a save starts over because the file changed, or Windows held it, between its check and its write. */
const SAVE_ATTEMPTS = 6;
const SAVE_RETRY_MS = 50;
const SAVE_WAIT_MS = 20;
/** `<tempDir>/beside-<id>` holds the path of a temporary file outside `tempDir`, which ends in `.rg-<id>`. */
const BESIDE = "beside-";
/** A folder with more entries is not listed before a save's step (§83.3, §83.8): it would hold up the save. */
const FOLDER_NAMES_MAX = 10_000;
let folderNamesMax = FOLDER_NAMES_MAX;

/** For the tests: another `FOLDER_NAMES_MAX`; null for the real one. */
export function setSaveFolderNamesMax(max: number | null): void {
  folderNamesMax = max ?? FOLDER_NAMES_MAX;
}

/** The version token of a file's bytes. */
export function fileVersion(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The version of the file on disk; null when there is no regular file, "" for one too large to have been saved. */
export async function diskVersion(abs: string): Promise<string | null> {
  try {
    const st = await lstat(abs);
    if (!st.isFile()) return null;
    return st.size > SAVE_FILE_MAX_BYTES ? "" : fileVersion(await readFile(abs));
  } catch (e) {
    return /^(ENOENT|ENOTDIR)$/.test((e as NodeJS.ErrnoException).code ?? "") ? null : "";
  }
}

/** Whether a regular file is there, as far as can be told (`diskVersion` is not null). */
export async function isFileOnDisk(abs: string): Promise<boolean> {
  try {
    return (await lstat(abs)).isFile();
  } catch (e) {
    return !/^(ENOENT|ENOTDIR)$/.test((e as NodeJS.ErrnoException).code ?? "");
  }
}

/** How many lines of one file are known again (`savedLines`): the user's own edits, not a file they pasted in. */
export const SAVED_LINES_MAX = 2000;

/**
 * The lines of `text` as short hashes: enough to find a line again in another file, and no copy of it is kept. Without the space
 * around it, which a move often changes, and only a line with a letter or a digit in it: every file has a `}`.
 */
export function lineMarks(text: string): Set<string> {
  const lines = new Set(text.split(/\r\n|\n|\r/).map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l)));
  return new Set([...lines].map((l) => createHash("sha1").update(l).digest("base64url").slice(0, 10)));
}

/** `lineMarks` of the file on disk; null when it is too large or cannot be read. */
export async function diskLineMarks(abs: string): Promise<Set<string> | null> {
  try {
    const st = await lstat(abs);
    return st.isFile() && st.size <= SAVE_FILE_MAX_BYTES ? lineMarks(await readFile(abs, "utf8")) : null;
  } catch {
    return null;
  }
}

/** The lines that are the user's after a save: the ones it added, and of the `earlier` ones all but those it took out. */
export function savedLines(earlier: readonly string[], texts: SavedFile["texts"]): string[] {
  const was = lineMarks(texts.was);
  const now = lineMarks(texts.now);
  return [...new Set([...earlier.filter((l) => now.has(l) || !was.has(l)), ...[...now].filter((l) => !was.has(l))])].slice(0, SAVED_LINES_MAX);
}

/** `project_file.edit`: the version (and, with `withText`, the text) of the file just read, or why it is read-only here. */
export function projectFileEdit(root: string, rel: string, read: ProjectBytes, file: Pick<ProjectFile, "truncated">, withText: boolean): ProjectFileEdit {
  const place = blockedPlace(root, rel, read.path);
  if (place) return { blocked: place };
  if (file.truncated) return { blocked: read.bytes.includes(0) ? "binary" : "too_large" };
  const content = editableText(read.bytes);
  if (typeof content !== "string") return content;
  if (!writable(join(root, read.path))) return { blocked: "read_only" };
  return { version: fileVersion(read.bytes), ...(withText ? { text: content.startsWith(BOM) ? content.slice(1) : content } : {}) };
}

/** Where the file is: named through a symlink (a folder's too), or in a repository of its own — the review does not see it there. */
function blockedPlace(root: string, rel: string, path: string): EditBlock | null {
  if (throughSymlink(root, rel)) return "symlink";
  return nestedRepoRoot(join(root, path), root) !== null ? "nested_repository" : null;
}

/** True when a component of `rel` below `root`, the file itself included, is a symlink. */
function throughSymlink(root: string, rel: string): boolean {
  let at = root;
  for (const part of relative(root, resolve(root, rel.trim())).split(sep)) {
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return true;
    } catch {
      return false; // nothing there: the read says so
    }
  }
  return false;
}

/** The bytes as text (its byte order mark kept), or why they are none. */
function editableText(bytes: Buffer): string | { blocked: EditBlock } {
  if (bytes.includes(0)) return { blocked: "binary" };
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { blocked: "not_utf8" };
  }
}

/** The user may write the file and replace it in its folder (a save is a rename). */
function writable(abs: string): boolean {
  try {
    accessSync(abs, constants.W_OK);
    accessSync(dirname(abs), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** A state of a file: what its bytes are, its permission bits and when it last changed (`changeTimeMs`). */
export type FileState = { version: string; mode: number; changedAt: number };
/** `was`: the file as the save replaced it; null when the text was on disk already and nothing was written. `texts`: before and after. */
export type SavedFile = { path: string; version: string; mode: number; size: number; was: FileState | null; texts: { was: string; now: string } };

export type SaveHooks = {
  /** Asked before every try, with nothing awaited between the answer and the write: true to ask again a moment later; may refuse. */
  mustWait?: () => boolean;
  /**
   * A step of a save changed the file's folder, also of one that failed: its change times right before and after, and the names
   * the folder held before them but the save's own temporary file (`UserSaves.noteFolder`).
   */
  folderChanged?: (dir: string, before: number, after: number, names: string[]) => void;
};

/**
 * `save_file`: `text` becomes the content of the project file `path`, when the disk still holds `version` (or `overwrite`, the
 * version an earlier refusal named); else `file_changed_on_disk` and nothing is written. The file's own line endings
 * (`keepLineEndings`), byte order mark and mode stay. The new content is written beside git's data (`tempDir`: a snapshot
 * never sees it) and renamed over the file — checked again right before, with nothing in between that gives way to another task.
 */
export async function saveProjectFile(root: string, tempDir: string | null, req: { path: unknown; text: unknown; version: unknown; overwrite?: unknown }, on: SaveHooks = {}): Promise<SavedFile> {
  const text = req.text;
  if (typeof text !== "string" || text.includes("\0") || wellFormed(text) !== text) throw new CommandRefused("invalid_text", { code: "invalid_text" });
  for (let attempt = 1; ; attempt++) {
    while (on.mustWait?.()) await new Promise((r) => setTimeout(r, SAVE_WAIT_MS));
    const path = editablePath(root, req.path);
    const abs = join(root, path);
    const disk = readWhole(abs, path);
    const version = fileVersion(disk.bytes);
    const stale = new CommandRefused(`file_changed_on_disk:${path}`, { code: "file_changed_on_disk", version });
    if (version !== req.version && version !== req.overwrite) throw stale;
    const old = editableText(disk.bytes);
    if (typeof old !== "string") throw notEditable(old.blocked);
    if (!writable(abs)) throw notEditable("read_only");
    const mark = old.startsWith(BOM) ? BOM : "";
    const bytes = Buffer.from(mark + keepLineEndings(old.slice(mark.length), text), "utf8");
    if (bytes.length > SAVE_FILE_MAX_BYTES) throw notEditable("too_large");
    const mode = Number(disk.stat.mode) & 0o7777;
    const texts = { was: old, now: text };
    if (bytes.equals(disk.bytes)) return { path, version, mode, size: bytes.length, was: null, texts };
    const unchanged = () => repoRelativeInside(root, path) === path && sameFile(lstatSync(abs, { bigint: true }), disk.stat);
    // Measured step by step: what another process changes in the folder while the new file is written is not the save's. The
    // names are listed first: a file deleted after that, in the step's tick of the clock, leaves no time of its own (§83.3).
    const inFolder: InFolder = (step) => {
      const folder = dirname(abs);
      const names = on.folderChanged ? namesIn(folder).filter((n) => !n.startsWith(`${basename(abs)}.rg-`)) : [];
      const before = changeTimeSync(folder);
      try {
        return step();
      } finally {
        const after = changeTimeSync(folder);
        if (before !== null && after !== null && after !== before) on.folderChanged?.(folder, before, after, names);
      }
    };
    const failed = replaceFile(abs, bytes, mode, tempDir, unchanged, inFolder);
    if (failed === null) {
      return { path, version: fileVersion(bytes), mode, size: bytes.length, was: { version, mode, changedAt: changeTimeMs({ ctimeMs: statMs(disk.stat.ctimeNs), birthtimeMs: statMs(disk.stat.birthtimeNs) }) }, texts };
    }
    // Windows refuses to replace a file another process has open for a moment (a scanner, a reader).
    const held = process.platform === "win32" && /^(EPERM|EACCES|EBUSY)$/.test(failed);
    if (failed !== "changed" && !held) throw new CommandRefused(`write_failed:${failed}`, { code: "write_failed" });
    if (attempt >= SAVE_ATTEMPTS) throw failed === "changed" ? stale : new CommandRefused(`write_failed:${failed}`, { code: "write_failed" });
    await new Promise((r) => setTimeout(r, SAVE_RETRY_MS));
  }
}

/** Runs a step of a save that changes the target's folder. */
type InFolder = <T>(step: () => T) => T;

/** The names in `dir`; none when it cannot be listed or holds more than `folderNamesMax`: its deletes are then dated as before §83.3's listing. */
function namesIn(dir: string): string[] {
  let d: Dir | null = null;
  try {
    d = opendirSync(dir);
    const names: string[] = [];
    for (let e = d.readSync(); e !== null; e = d.readSync()) {
      if (names.length === folderNamesMax) return [];
      names.push(e.name);
    }
    return names;
  } catch {
    return [];
  } finally {
    try {
      d?.closeSync();
    } catch {
      // closed already
    }
  }
}

function changeTimeSync(path: string): number | null {
  try {
    return changeTimeMs(lstatSync(path));
  } catch {
    return null;
  }
}

/**
 * A time of a `BigIntStats` in ms exactly as a `Stats` without `bigint` has it (whole seconds × 1000 + the rest / 1e6), so a
 * time read either way compares equal. `Number(ns) / 1e6` is not: past 2^53 ns it rounds, and then the last digits differ.
 */
function statMs(ns: bigint): number {
  let s = ns / 1_000_000_000n;
  let rest = ns % 1_000_000_000n;
  if (rest < 0n) {
    s -= 1n;
    rest += 1_000_000_000n;
  }
  return Number(s) * 1000 + Number(rest) / 1e6;
}

function notEditable(reason: EditBlock): CommandRefused {
  return new CommandRefused(`file_not_editable:${reason}`, { code: "file_not_editable", reason });
}

/** The repo-relative path of a file that may be edited where it is, or the refusal. */
function editablePath(root: string, rel: unknown): string {
  const path = typeof rel === "string" ? repoRelativeInside(root, rel) : null;
  if (path === null) throw new CommandRefused(`invalid_path:${String(rel).slice(0, 200)}`, { code: "invalid_path" });
  const place = blockedPlace(root, rel as string, path);
  if (place) throw notEditable(place);
  return path;
}

/** A regular file's bytes and its stat from before they were read; never blocks on a FIFO or a device, never follows a symlink. */
function readWhole(abs: string, path: string): { bytes: Buffer; stat: BigIntStats } {
  let fd: number | null = null;
  try {
    const stat = lstatSync(abs, { bigint: true });
    if (!stat.isFile()) throw new CommandRefused(`not_a_file:${path}`, { code: "not_a_file" });
    fd = openSync(abs, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW));
    const st = fstatSync(fd);
    if (!st.isFile()) throw new CommandRefused(`not_a_file:${path}`, { code: "not_a_file" });
    if (st.size > SAVE_FILE_MAX_BYTES) throw notEditable("too_large");
    const buf = Buffer.alloc(st.size);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n <= 0) break;
      read += n;
    }
    return { bytes: buf.subarray(0, read), stat };
  } catch (e) {
    if (e instanceof CommandRefused) throw e;
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    if (code === "ENOENT" || code === "ENOTDIR") throw new CommandRefused(`file_not_found:${path}`, { code: "file_not_found" });
    throw new CommandRefused(`file_unreadable:${code}`, { code: "file_unreadable" });
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && a.ino === b.ino && a.size === b.size && a.mode === b.mode && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** Writes `bytes` to a new file and renames it over `abs` if it is still `unchanged`; null, or why not ("changed", an errno). */
function replaceFile(abs: string, bytes: Buffer, mode: number, tempDir: string | null, unchanged: () => boolean, inFolder: InFolder): string | null {
  const id = randomUUID();
  const beside = `${abs}.rg-${id}`;
  if (!tempDir) return renameOver(beside, abs, bytes, mode, unchanged, inFolder, inFolder);
  const note = join(tempDir, BESIDE + id);
  try {
    mkdirSync(tempDir, { recursive: true });
    const failed = renameOver(join(tempDir, `save-${id}`), abs, bytes, mode, unchanged, inFolder);
    if (failed !== "EXDEV") return failed;
    // Git's folder is on another volume than the worktree: a file beside the target, noted first for `clearSaveTemps`.
    writeFileSync(note, beside);
    return renameOver(beside, abs, bytes, mode, unchanged, inFolder, inFolder);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? String(e);
  } finally {
    discard(note);
  }
}

/** `inTempFolder`: the steps that change the folder of `temp`, when that is the target's. */
function renameOver(temp: string, abs: string, bytes: Buffer, mode: number, unchanged: () => boolean, inFolder: InFolder, inTempFolder: InFolder = (step) => step()): string | null {
  let fd: number | null = null;
  try {
    fd = inTempFolder(() => openSync(temp, "wx", 0o600));
    for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
    if (process.platform !== "win32") fchmodSync(fd, mode);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    // The check goes inside the step: what the step measures first (the folder's names, its time) is not between it and the rename.
    const renamed = inFolder(() => {
      if (!unchanged()) return false;
      renameSync(temp, abs);
      return true;
    });
    if (renamed) return null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    if (code !== "ENOENT") return code;
  } finally {
    if (fd !== null) closeSync(fd);
    inTempFolder(() => discard(temp));
  }
  return "changed"; // the file, or its folder, may be gone: the next look says so
}

/** Never throws: the save may be written already, and `clearSaveTemps` takes what stays. */
function discard(temp: string): void {
  try {
    rmSync(temp, { force: true });
  } catch {
    // another process holds it
  }
}

/** Removes what saves cut off by a crash left: the files in `tempDir`, and the ones beside their target that are noted there. */
export function clearSaveTemps(tempDir: string): void {
  if (!existsSync(tempDir)) return;
  for (const name of readdirSync(tempDir)) {
    if (!name.startsWith(BESIDE)) continue;
    const temp = readFileSync(join(tempDir, name), "utf8");
    if (temp.endsWith(`.rg-${name.slice(BESIDE.length)}`)) rmSync(temp, { force: true });
  }
  rmSync(tempDir, { recursive: true, force: true });
}

type Line = { text: string; ending: string };

/** The lines of `s`, each with its own ending (`\r\n`, `\n` or `\r`); "" on a last line without one. */
function linesOf(s: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  for (const m of s.matchAll(/\r\n|\n|\r/g)) {
    lines.push({ text: s.slice(at, m.index), ending: m[0] });
    at = m.index + m[0].length;
  }
  if (at < s.length) lines.push({ text: s.slice(at), ending: "" });
  return lines;
}

/**
 * `text` with the line endings of `old`, the file it replaces — whatever endings an editor gives back (many turn every one into
 * `\n`). A line that is still there keeps its own; a changed line takes the one it replaces; a new line the one before it. Only
 * whether the text ends with a line ending is the editor's.
 */
export function keepLineEndings(old: string, text: string): string {
  const was = linesOf(old);
  const now = linesOf(text);
  const count = new Map<string, number>();
  for (const l of was) if (l.ending) count.set(l.ending, (count.get(l.ending) ?? 0) + 1);
  if (count.size === 0) return text;
  const usual = [...count].sort((a, b) => b[1] - a[1])[0]![0];
  const endings = count.size === 1 ? [] : matchedEndings(was, now);
  let before = "";
  return now.map((l, i) => {
    if (!l.ending) return l.text;
    const ending = endings[i] || before || usual;
    // A `\r` right before an empty line's `\n` would read as one `\r\n`, and the empty line would be gone.
    before = before === "\r" && l.text === "" && ending === "\n" ? "\r" : ending;
    return l.text + before;
  }).join("");
}

/** For each line of `now`, the ending of the line of `was` it is or replaces ("" for a new one). */
function matchedEndings(was: readonly Line[], now: readonly Line[]): string[] {
  let head = 0;
  while (head < was.length && head < now.length && was[head]!.text === now[head]!.text) head++;
  let tail = 0;
  while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail]!.text === now[now.length - 1 - tail]!.text) tail++;
  const out = was.slice(0, head).map((l) => l.ending);
  const oldMiddle = was.slice(head, was.length - tail);
  const newMiddle = now.slice(head, now.length - tail);
  // Too far apart to match in time: line by line.
  const parts = diffArrays(oldMiddle.map((l) => l.text), newMiddle.map((l) => l.text), { timeout: 500 }) ?? [
    { removed: true, added: false, count: oldMiddle.length }, { removed: false, added: true, count: newMiddle.length },
  ];
  let at = 0;
  let replaced: string[] = [];
  let added = 0;
  const flush = () => {
    for (let i = 0; i < added; i++) out.push(replaced[i] ?? "");
    replaced = [];
    added = 0;
  };
  for (const part of parts) {
    const n = part.count ?? 0;
    if (part.added) {
      added += n;
      continue;
    }
    const endings = oldMiddle.slice(at, at + n).map((l) => l.ending);
    at += n;
    if (part.removed) replaced.push(...endings);
    else {
      flush();
      out.push(...endings);
    }
  }
  flush();
  out.push(...was.slice(was.length - tail).map((l) => l.ending));
  return out;
}
