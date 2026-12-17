/**
 * §83 — editing a project file in the app: the state of the one file being edited and what each answer of the engine makes
 * of it. Pure (no Monaco, no store): editStore.ts runs it, EditPane.tsx shows it.
 */
import type { EditBlock, ProjectFileEdit } from "@reviewgate/engine";
import { t } from "../i18n";
import { isTextField, MONACO_INPUT_SELECTOR, type FocusLike } from "../permissionKeys";

/** A path as it is compared: the disk may spell a Korean name decomposed where git composes it (§83.7). */
export const pathKey = (path: string): string => path.normalize("NFC");
export const samePath = (a: string, b: string): boolean => pathKey(a) === pathKey(b);

/** Where Edit was pressed — where Done goes back to: the review's diff, or the project file view. */
export type EditOrigin = "review" | "file";

/** What stands between the text and the file on disk. `disk`: it changed; `refused` once a save ran into it,
 *  `again`: once more since the user was told or looked. */
export type EditProblem =
  | { kind: "disk"; version: string; refused: boolean; again: boolean }
  | { kind: "gone" }
  /** A save went out and no answer came: it may be on disk or not (§83.2). */
  | { kind: "unknown" }
  | { kind: "blocked"; reason: EditBlock | null }
  | { kind: "failed"; message: string };

export type EditSession = {
  id: number;
  /** The name it was opened with; from the first save on git's, the one `changedFiles` uses (§83.2). */
  path: string;
  /** The project the file was opened in: a save never goes to another one. */
  root: string;
  origin: EditOrigin;
  /** Where the caret starts (1-based). */
  line: number;
  /** The bytes the text was opened from or last saved as — opaque (§83.6). */
  version: string;
  dirty: boolean;
  saving: boolean;
  /** Saves done: the header's tick shows at each one. */
  saved: number;
  problem: EditProblem | null;
};

/** Why a file cannot be edited here, in plain words. */
export function blockedText(reason: EditBlock | null): string {
  switch (reason) {
    case "binary":
      return t("A binary file can't be edited here");
    case "too_large":
      return t("The file is too large to edit here");
    case "not_utf8":
      return t("The file isn't UTF-8 text — saving it here would damage it");
    case "symlink":
      return t("This is a link to another file — open that file to edit it");
    case "read_only":
      return t("The file is read-only on disk");
    case "nested_repository":
      return t("The file belongs to another git repository inside this project");
    default:
      return t("This file can't be edited here");
  }
}

/**
 * Why "Edit" is off, null when it is on. `edit` is the `project_file` reply's: absent from an engine before §83, `null`
 * while it is not known yet (Edit then asks, and says what it finds).
 */
export function editOffReason(file: { deleted?: boolean; edit: ProjectFileEdit | undefined | null }): string | null {
  if (file.deleted) return t("The file was deleted — there is nothing to edit");
  if (file.edit === null) return null;
  if (file.edit === undefined) return t("This version of the engine can't save files yet");
  return "blocked" in file.edit ? blockedText(file.edit.blocked) : null;
}

const diskProblem = (was: EditProblem | null, version: string, refused: boolean): EditProblem =>
  was?.kind === "disk" ? { kind: "disk", version, refused: refused || was.refused, again: was.again || was.version !== version } : { kind: "disk", version, refused, again: false };

/** A reason the user can take away without the content changing: it is asked again before Edit is used. */
export const isReadOnly = (edit: ProjectFileEdit | undefined | null): boolean => !!edit && "blocked" in edit && edit.blocked === "read_only";

/** What a refused save means for the text (it stays in every case). `was`: what was told before it. */
export function problemOfSave(r: { code: string; version?: string; reason?: EditBlock }, message: string, was: EditProblem | null = null): EditProblem {
  if (r.code === "file_changed_on_disk" && r.version) return diskProblem(was, r.version, true);
  if (r.code === "file_not_found" || r.code === "not_a_file") return { kind: "gone" };
  if (r.code === "file_not_editable") return { kind: "blocked", reason: r.reason ?? null };
  return { kind: "failed", message };
}

/** What a look at the disk while editing finds: the same bytes clear an earlier notice, other ones are told — nothing is replaced. */
export function problemOfLook(s: Pick<EditSession, "version" | "problem">, found: { edit: ProjectFileEdit | undefined } | { gone: true }): EditProblem | null {
  if ("gone" in found) return { kind: "gone" };
  if (!found.edit) return s.problem;
  // Past what opens, it can still be saved (§83.2) — and names no version to compare.
  if ("blocked" in found.edit && found.edit.blocked === "too_large") return s.problem;
  if ("blocked" in found.edit) return { kind: "blocked", reason: found.edit.blocked };
  if (found.edit.version === s.version) return s.problem?.kind === "failed" ? s.problem : null;
  return s.problem?.kind === "disk" && s.problem.version === found.edit.version ? s.problem : diskProblem(s.problem, found.edit.version, false);
}

const plainEnds = (text: string) => text.replace(/\r\n?/g, "\n");

/** What the file says about a save without an answer (§83.2): its text was written, the version it went with is still there, or neither. */
export function savedAfterAll(went: { text: string; version: string }, found: { version: string; text?: string }): "saved" | "not_written" | "neither" {
  if (found.text !== undefined && plainEnds(found.text) === plainEnds(went.text)) return "saved";
  return found.version === went.version ? "not_written" : "neither";
}

/** `at` is inside what is one character to the user: an emoji's two halves, a CRLF. */
const splits = (text: string, at: number): boolean => /^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|\r\n)$/.test(text.slice(Math.max(0, at - 1), at + 1));

/** How much of the start and of the end two texts share, in whole characters: half an emoji is no text (`invalid_text`). */
export function sharedEnds(a: string, b: string): { head: number; tail: number } {
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head++;
  while (splits(a, head) || splits(b, head)) head--;
  let tail = 0;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  while (splits(a, a.length - tail) || splits(b, b.length - tail)) tail--;
  return { head, tail };
}

/** A row on screen: its place and its line in the file now (null: a removed line, a header). */
export type ShownRow = { top: number; bottom: number; line: number | null; changed: boolean };

/**
 * The line the caret starts at when Edit names none: the line the user is at while it is on screen, else the first changed
 * line on screen, else the first line on screen (`fallback` when nothing says).
 */
export function startLine(rows: readonly ShownRow[], view: { top: number; bottom: number }, here: number | null, fallback: number): number {
  const shown = rows.filter((r): r is ShownRow & { line: number } => r.line !== null && r.bottom > view.top + 1 && r.top < view.bottom - 1);
  if (here !== null && shown.some((r) => r.line === here)) return here;
  return (shown.find((r) => r.changed) ?? shown[0])?.line ?? fallback;
}

type Key = { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean };
/** The physical key decides: a Korean layout reads ㄴ / ㄷ, and while a syllable is composed the key has no letter at all. */
const ctrlLetter = (e: Key, code: string, letter: string) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === code || e.key.toLowerCase() === letter);

/** Ctrl+E (⌘E): edit the file on screen. `at` has the focus: a field text is typed into keeps the key (a read-only editor's input is none). */
export const isEditPress = (e: Key & { isComposing?: boolean }, at: FocusLike | null): boolean =>
  ctrlLetter(e, "KeyE", "e") && e.isComposing !== true && !(isTextField(at) && !at?.matches?.(MONACO_INPUT_SELECTOR));
/** Ctrl+S (⌘S) in the editor. */
export const isSaveKey = (e: Key): boolean => ctrlLetter(e, "KeyS", "s");
