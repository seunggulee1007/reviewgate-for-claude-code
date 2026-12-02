import type { OtherChange } from "../protocol.js";

/** Longest subject line `suggestCommitMessage` produces. */
export const COMMIT_SUBJECT_MAX = 72;

const FALLBACK_SUBJECT = "Apply accepted changes";

/**
 * Sweep 2 a.6: a message that steers the session but asks for nothing — "Continue." (what Accept all & Continue sends), "go
 * on", "계속해 줘" — is no instruction for a commit message.
 */
export function isControlText(text: string): boolean {
  return /^(?:continue|go on|keep going|계속(?:하기|해|해\s*줘|해\s*주세요|하세요|해요)?)\s*[.!。]?$/i.test(text.trim());
}

/** A file of the review as the fallback subject names it. */
export type SubjectFile = { path: string; oldPath: string | null; status: string };

/**
 * Default commit message (docs/M12-COMMIT.md, sweep 2 a.6). The subject is a short line naming what the commit takes — the
 * files (`files`, the accepted paths; none yet: the review's files, which the sheet accepts as it commits), as sweep 4.3
 * named them: "Update cart.ts", "Add notes.md", "Update pricing.ts, cart.ts and README.md", "Update pricing.ts, cart.ts
 * and 3 more files" (≤ 72 chars) — never the user's prompt verbatim; only a review with no file says "Apply accepted
 * changes". The body says what was asked — the first line of every instruction of the review's turns (`instructions`:
 * the round's prompts, or the last user text; `[Review gate] …` lines dropped, each ≤ 72 chars) under "Requested:" — then
 * the file list under "Files:".
 */
export function suggestCommitMessage(instructions: string | readonly string[] | null, files: string[], reviewFiles: readonly SubjectFile[] = []): string {
  const pool: SubjectFile[] = files.length > 0
    ? files.map((p) => reviewFiles.find((f) => f.path === p) ?? { path: p, oldPath: null, status: "M" })
    : [...reviewFiles];
  const subject = pool.length > 0 ? filesSubject(pool) : FALLBACK_SUBJECT;
  const asked = [...new Set((typeof instructions === "string" ? [instructions] : instructions ?? []).map(subjectFrom).filter((l): l is string => l !== null))];
  const blocks = [subject];
  if (asked.length > 0) blocks.push(`Requested:\n${asked.map((l) => `- ${l}`).join("\n")}`);
  if (files.length > 0) blocks.push(`Files:\n${files.map((f) => `- ${f}`).join("\n")}`);
  return blocks.join("\n\n");
}

/** "Update a.ts", "Add a.md and b.md", "Update a.ts, b.ts and 2 more files", "Update 9 files" — always ≤ 72 chars. */
function filesSubject(files: readonly SubjectFile[]): string {
  if (files.length === 1) return suggestOthersMessage([{ ...files[0]!, untracked: false }]);
  const verb = files.every((f) => f.status === "A") ? "Add" : files.every((f) => f.status === "D") ? "Delete" : "Update";
  const names = [...new Set(files.map((f) => f.path.slice(f.path.lastIndexOf("/") + 1)))];
  const fits = (s: string) => s.length <= COMMIT_SUBJECT_MAX;
  const all = `${verb} ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  if (names.length === files.length && fits(all)) return all;
  for (let k = Math.min(names.length - 1, 4); k >= 1; k--) {
    const more = files.length - k;
    const s = `${verb} ${names.slice(0, k).join(", ")} and ${more} more ${more === 1 ? "file" : "files"}`;
    if (fits(s)) return s;
  }
  return `${verb} ${files.length} files`;
}

/**
 * §68.5: the suggested message of a commit of only changes outside the review (the commit sheet with no review file) —
 * the user's own edits, which Claude's last instruction does not describe. A neutral subject from the files the sheet
 * lists first (the tracked ones; the untracked ones when there are no others): one file is named by what happened to it
 * ("Update README.md", "Add notes.md", "Delete old.ts", "Rename a.ts to b.ts"), more are counted ("Update 3 files").
 */
export function suggestOthersMessage(files: readonly (Pick<OtherChange, "path" | "oldPath" | "untracked"> & { status: string })[]): string {
  const tracked = files.filter((f) => !f.untracked);
  const pool = tracked.length > 0 ? tracked : files;
  if (pool.length !== 1) return pool.length === 0 ? "Update files" : `Update ${pool.length} files`;
  const f = pool[0]!;
  const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const subject = f.status === "R" && f.oldPath ? `Rename ${name(f.oldPath)} to ${name(f.path)}`
    : f.untracked || f.status === "A" ? `Add ${name(f.path)}`
    : f.status === "D" ? `Delete ${name(f.path)}`
    : `Update ${name(f.path)}`;
  return subject.length <= COMMIT_SUBJECT_MAX ? subject : subject.slice(0, COMMIT_SUBJECT_MAX - 1).trimEnd() + "…";
}

function subjectFrom(text: string | null): string | null {
  const line = (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith("[Review gate]") && !isControlText(l));
  if (!line) return null;
  if (line.length <= COMMIT_SUBJECT_MAX) return line;
  return line.slice(0, COMMIT_SUBJECT_MAX - 1).trimEnd() + "…";
}
