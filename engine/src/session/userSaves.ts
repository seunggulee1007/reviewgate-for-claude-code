// docs/PROTOCOL.md §83.3: the files the user saved in the app — the one writer besides an edit tool the engine knows for sure.
import { lstat, readFile } from "node:fs/promises";
import { basename, relative } from "node:path";
import { fileVersion, type FileState, type SavedFile } from "../files/edit.js";
import { ignoresCase, normalizeForCompare, realpathLenient } from "../platform/paths.js";
import { changeSource } from "./provenance.js";

/** The folders saves changed last that are remembered (§83.8): each holds the names it had, up to 10 000 (`files/edit.ts`). */
const FOLDERS_MAX = 64;

/** A file's last save (`name`: as the disk spelled it), and when what the user's saves replaced had been written by someone else. */
type UserSave = { name: string; version: string; mode: number; size: number; others: number[] };

/**
 * A command's, a skill's or an MCP call's files are told by when they changed (§31). A save changes the file's time too: this
 * knows which change times are the user's. Only in memory: what a running call did is not known after an engine restart either.
 */
export class UserSaves {
  private readonly files = new Map<string, UserSave>();
  /**
   * Folders a save changed, the one saved in last at the end (`FOLDERS_MAX`): their time right after the last step, the time they would have without any, and for each name the
   * folder held as a step began, the time right after the last such step (`fold`: names that differ in case only are one).
   */
  private readonly folders = new Map<string, { now: number; without: number; seen: Map<string, number>; fold: boolean }>();

  /** `abs` was saved; `was`: what the save replaced. */
  note(abs: string, saved: Pick<SavedFile, "version" | "mode" | "size">, was: FileState): void {
    const key = keyOf(abs);
    const last = this.files.get(key);
    const others = last?.others ?? [];
    const name = nameOf(abs);
    if (!last || last.name !== name || last.version !== was.version || last.mode !== was.mode) others.push(was.changedAt);
    this.files.set(key, { name, version: saved.version, mode: saved.mode, size: saved.size, others });
  }

  /**
   * A save changed the folder `dir` (a rename into it, a temporary file beside the target): `before` and `after` are its times,
   * `names` what the folder held right before them. A deleted file is dated by its folder (§31), and a save of another file is not
   * its deletion. What counts is the folder's last change by anyone else — the time it would have had the user saved nothing —
   * however many saves came in a row. But a name that was there as a step began and is gone while the folder still has the
   * step's time was deleted during it or after it in the same tick of the clock: then.
   */
  noteFolder(dir: string, before: number, after: number, names: readonly string[]): void {
    const key = keyOf(dir);
    const last = this.folders.get(key);
    const goesOn = last !== undefined && last.now === before;
    const fold = goesOn ? last.fold : ignoresCase(dir);
    // No names: the folder could not be listed (or is too big). What an earlier step saw no longer tells this step's deletes apart.
    const seen = goesOn && names.length > 0 ? last.seen : new Map<string, number>();
    for (const n of names) seen.set(nameKey(n, fold), after);
    this.folders.delete(key);
    this.folders.set(key, { now: after, without: goesOn ? last.without : before, seen, fold });
    if (this.folders.size > FOLDERS_MAX) this.folders.delete(this.folders.keys().next().value!);
  }

  /** When anyone but the user's saves changed `abs`, as far as known: its change time (`changeTimeOf`, `noteFolder`), or the times before its saves. */
  async changeTimes(abs: string, root: string): Promise<number[]> {
    const source = await changeSource(abs, root);
    const folder = source !== null && source.path !== abs ? this.folders.get(keyOf(source.path)) : undefined;
    // The name in the folder that is gone: the file's, or the one of a folder on the way to it.
    const gone = folder ? relative(source!.path, abs).split(/[\\/]/)[0]! : "";
    const now = folder && folder.now === source!.time ? (folder.seen.get(nameKey(gone, folder.fold)) ?? folder.without) : (source?.time ?? null);
    const last = this.files.get(keyOf(abs));
    if (!last) return now === null ? [] : [now];
    const others = [...last.others];
    if (now !== null && !(await holds(abs, last))) others.push(now);
    return others;
  }
}

/** One spelling per file: macOS may name it decomposed (a Korean name), git composed. */
function keyOf(abs: string): string {
  return normalizeForCompare(abs).normalize("NFC");
}

/**
 * One key for the spellings of one name in a folder, git's and the disk's: composed and decomposed on macOS, whose file systems
 * take them as one (Windows and Linux do not: there git's is the disk's); case, where the folder ignores it.
 */
function nameKey(name: string, fold: boolean): string {
  const n = process.platform === "darwin" ? name.normalize("NFC") : name;
  return fold ? n.toLowerCase() : n;
}

/**
 * The file's name as the disk spells it. `keyOf` takes `a.txt` for `A.txt` on Windows: a rename from one to the other is someone's
 * change. Not its folder's name: renaming that does not change the file.
 */
function nameOf(abs: string): string {
  return basename(realpathLenient(abs)).normalize("NFC");
}

/** The file is still as the user saved it. */
async function holds(abs: string, saved: UserSave): Promise<boolean> {
  try {
    const st = await lstat(abs);
    return st.isFile() && nameOf(abs) === saved.name && st.size === saved.size && (st.mode & 0o7777) === saved.mode && fileVersion(await readFile(abs)) === saved.version;
  } catch {
    return false;
  }
}
