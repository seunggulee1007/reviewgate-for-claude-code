/**
 * MARK: wave2 desktop-diff — the data side of the diff's line tools (audit comp-19): "diff에서 찾기" hits over the diff's
 * code lines (folded ones included — the view unfolds the current hit), and the `path:line` "경로:줄 복사" puts on the
 * clipboard. Pure and unit-tested (diffTools.test.ts).
 */
import type { DiffLine, FileDiff } from "@reviewgate/engine";
import { PLAIN_FIND, findPattern, type FindOptions, type FindRange } from "./findPattern";

/** Hits beyond this many are not listed (the count says "N+"; painting stays cheap on a 20 000-line diff). */
export const MAX_FIND_MATCHES = 2000;

export type DiffMatch = { lineId: number; start: number; end: number };

/** The lines find looks in: add / del / context, in diff order (hunk header rows are not code). */
const codeLines = (diff: FileDiff): DiffLine[] => diff.hunks.flatMap((h) => h.lines.filter((l) => l.kind !== "hunkHeader"));

export const findTexts = (diff: FileDiff): string[] => codeLines(diff).map((l) => l.text);

/**
 * Hits of `query` (case-insensitive unless `options` says otherwise) in `codeLines`. `found`: the hits of each of
 * `findTexts`, searched elsewhere (a regular expression runs in a worker, findRegex.ts).
 */
export function findInDiff(diff: FileDiff, query: string, options: FindOptions = PLAIN_FIND, found?: FindRange[][]): DiffMatch[] {
  if (query.trim().length === 0) return [];
  const pattern = found ? null : findPattern(query, options);
  const out: DiffMatch[] = [];
  const lines = codeLines(diff);
  for (let i = 0; i < lines.length; i++) {
    for (const { start, end } of pattern ? pattern.ranges(lines[i]!.text) : (found![i] ?? [])) {
      out.push({ lineId: lines[i]!.id, start, end });
      if (out.length >= MAX_FIND_MATCHES) return out;
    }
  }
  return out;
}

/**
 * The new file's line to open the editor at for a diff line: its own new number, for a deleted line the next new line
 * of its hunk (where it was), else the one before; null for a header row.
 */
export function newLineNear(diff: FileDiff, line: DiffLine): number | null {
  if (line.kind === "hunkHeader") return null;
  if (line.newNo !== null) return line.newNo;
  for (const h of diff.hunks) {
    const at = h.lines.indexOf(line);
    if (at < 0) continue;
    for (let i = at + 1; i < h.lines.length; i++) if (h.lines[i]!.newNo !== null) return h.lines[i]!.newNo;
    for (let i = at - 1; i >= 0; i--) if (h.lines[i]!.newNo !== null) return h.lines[i]!.newNo;
    return null;
  }
  return null;
}

/** `path:line` of a diff line — a deleted line by its old path and number (the line is only in the old file). */
export function pathLineOf(line: DiffLine, path: string, oldPath: string | null): string | null {
  if (line.kind === "hunkHeader") return null;
  if (line.kind === "del") return line.oldNo === null ? null : `${oldPath ?? path}:${line.oldNo}`;
  return line.newNo === null ? null : `${path}:${line.newNo}`;
}
