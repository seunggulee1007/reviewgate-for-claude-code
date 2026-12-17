// docs/PROTOCOL.md §83.3: the files the user saved in the app — the one writer besides an edit tool the engine knows for sure.
import { lstat, readFile } from "node:fs/promises";
import { fileVersion, type FileState, type SavedFile } from "../files/edit.js";
import { normalizeForCompare } from "../platform/paths.js";
import { changeSource } from "./provenance.js";

/** A file's last save, and when what the user's saves replaced had been written by someone else. */
type UserSave = { version: string; mode: number; size: number; others: number[] };

/**
 * A command's, a skill's or an MCP call's files are told by when they changed (§31). A save changes the file's time too: this
 * knows which change times are the user's. Only in memory: what a running call did is not known after an engine restart either.
 */
export class UserSaves {
  private readonly files = new Map<string, UserSave>();
  /** Folders a save changed: their time right after the last one, and the time they would have without any. */
  private readonly folders = new Map<string, { now: number; without: number }>();

  /** `abs` was saved; `was`: what the save replaced. */
  note(abs: string, saved: Pick<SavedFile, "version" | "mode" | "size">, was: FileState): void {
    const key = keyOf(abs);
    const last = this.files.get(key);
    const others = last?.others ?? [];
    if (!last || last.version !== was.version || last.mode !== was.mode) others.push(was.changedAt);
    this.files.set(key, { version: saved.version, mode: saved.mode, size: saved.size, others });
  }

  /**
   * A save changed the folder `dir` (a rename into it, a temporary file beside the target): `before` and `after` are its times.
   * A deleted file is dated by its folder (§31), and a save of another file is not its deletion. What counts is the folder's last
   * change by anyone else — the time it would have had the user saved nothing — however many saves came in a row.
   */
  noteFolder(dir: string, before: number, after: number): void {
    const key = keyOf(dir);
    const last = this.folders.get(key);
    this.folders.set(key, { now: after, without: last && last.now === before ? last.without : before });
  }

  /** When anyone but the user's saves changed `abs`, as far as known: its change time (`changeTimeOf`, `noteFolder`), or the times before its saves. */
  async changeTimes(abs: string, root: string): Promise<number[]> {
    const source = await changeSource(abs, root);
    const folder = source !== null && source.path !== abs ? this.folders.get(keyOf(source.path)) : undefined;
    const now = folder && folder.now === source!.time ? folder.without : (source?.time ?? null);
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

/** The file is still as the user saved it. */
async function holds(abs: string, saved: UserSave): Promise<boolean> {
  try {
    const st = await lstat(abs);
    return st.isFile() && st.size === saved.size && (st.mode & 0o7777) === saved.mode && fileVersion(await readFile(abs)) === saved.version;
  } catch {
    return false;
  }
}
