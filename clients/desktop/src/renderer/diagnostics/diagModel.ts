/**
 * §85 on Windows — the pure part of the editor's diagnostics: which files are checked how, which answer is the one the editor
 * shows, a diagnostic as a mark (its range, the word under an empty one), the counts, F8's next one.
 * Imports no Monaco and no store, so the tests read it as it is.
 */
import type { Diagnostic, DiagnosticsEvent, DiagnosticsStatus } from "@reviewgate/engine";

/** §85.1: what the language server checks as the user types. */
export function isLivePath(path: string): boolean {
  return /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue)$/i.test(path);
}

/** §85.5: a file whose header has the compile check (and whose save in the editor runs it again). */
export function isBuildPath(path: string): boolean {
  return /\.(java|kt|kts)$/i.test(path);
}

/** §85.5: a save that runs the check again — `.kts` build scripts are checked from the button only. */
export function isBuildSavePath(path: string): boolean {
  return /\.(java|kt)$/i.test(path);
}

/** What the editor shows about the language server: `waiting` until the first answer, `off` when it is refused or turned off. */
export type LiveStatus = DiagnosticsStatus | "waiting" | "off";

/** The editor's file as the language server last answered it. */
export type Live = {
  path: string;
  /** The version the editor's text has now (the last one sent or about to be). */
  version: string;
  /** The version the marks are for (null: none answered yet). */
  answered: string | null;
  status: LiveStatus;
  diagnostics: Diagnostic[];
  truncated: boolean;
};

/** §85.1: an answer is the editor's only for the path it sent and the version its text has now; any other is dropped. */
export function answerFits(live: Pick<Live, "path" | "version"> | null, ev: Pick<DiagnosticsEvent, "path" | "version">): boolean {
  return live !== null && ev.path === live.path && ev.version === live.version;
}

/**
 * §85.2: a fitting answer applied. `ok` replaces the marks at once; `starting` / `timeout` / `failed` keep the last ones
 * (dimmed: `isDim`); `unavailable` shows none and says nothing.
 */
export function applyAnswer(live: Live, ev: Pick<DiagnosticsEvent, "status" | "diagnostics" | "truncated">): Live {
  if (ev.status === "ok") return { ...live, status: "ok", diagnostics: ev.diagnostics, truncated: ev.truncated === true, answered: live.version };
  if (ev.status === "unavailable") return { ...live, status: "unavailable", diagnostics: [], truncated: false, answered: live.version };
  return { ...live, status: ev.status };
}

/** The last marks are kept but may no longer be right. */
export function isDim(status: LiveStatus): boolean {
  return status === "timeout" || status === "failed";
}

/**
 * The marks are dimmed while they may no longer be right: the server did not answer, or the text changed since the answer
 * they are for (Monaco moves them with the edits meanwhile; the next answer puts them right).
 */
export function liveDim(live: Pick<Live, "status" | "version" | "answered" | "diagnostics">): boolean {
  return isDim(live.status) || (live.diagnostics.length > 0 && live.answered !== live.version);
}

export type MarkSeverity = Diagnostic["severity"];

/** A diagnostic as Monaco marks it (1-based lines, 1-based UTF-16 columns, the end exclusive — as the wire). */
export type Mark = {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  severity: MarkSeverity;
  message: string;
  source: string;
  code?: string;
};

const WORD = /[\p{L}\p{N}_$]/u;
const isWord = (ch: string | undefined) => ch !== undefined && WORD.test(ch);

/**
 * §85.2: the range an empty diagnostic (javac's: only the start is known) underlines — the word at `column`; on a `.` the
 * member after it (javac's caret for `code.amount()` is the dot); else the word just before it when the column is right after
 * one, else that one character; the whole line when the column is 1 (one column on an empty line). Returns [start, end) as 1-based UTF-16 columns.
 */
export function wordRange(lineText: string, column: number): [number, number] {
  const len = lineText.length;
  if (len === 0) return [1, 2]; // an empty line: one column, so the mark is not an empty range Monaco may draw as nothing
  if (column <= 1) return [1, len + 1];
  let at = Math.min(column, len + 1) - 1; // 0-based
  if (lineText[at] === "." && isWord(lineText[at + 1])) at += 1;
  else if (!isWord(lineText[at]) && isWord(lineText[at - 1])) at -= 1;
  if (!isWord(lineText[at])) return at >= len ? [Math.max(1, len), len + 1] : [at + 1, at + 2];
  let start = at;
  let end = at + 1;
  while (start > 0 && isWord(lineText[start - 1])) start--;
  while (end < len && isWord(lineText[end])) end++;
  return [start + 1, end + 1];
}

/** A diagnostic → a mark on a text of `lineCount` lines (`lineText(n)` reads line n): lines kept inside the text, an empty range widened. */
export function toMark(d: Diagnostic, lineCount: number, lineText: (line: number) => string): Mark {
  const line = clamp(d.line, 1, Math.max(1, lineCount));
  let endLine = clamp(d.endLine, line, Math.max(1, lineCount));
  let start = Math.max(1, d.column);
  let end = endLine === line ? Math.max(start, d.endColumn) : Math.max(1, d.endColumn);
  if (endLine === line && end === start) {
    [start, end] = wordRange(lineText(line), start);
    endLine = line;
  }
  return {
    startLineNumber: line,
    startColumn: start,
    endLineNumber: endLine,
    endColumn: end,
    severity: d.severity,
    message: d.message,
    source: d.source,
    ...(d.code ? { code: d.code } : {}),
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(Number.isFinite(n) ? Math.trunc(n) : lo, lo), hi);
}

/** §85.2: `ts(2322)`, `javac`, `kotlinc`. */
export function sourceLabel(d: Pick<Diagnostic, "source" | "code">): string {
  return d.code ? `${d.source}(${d.code})` : d.source;
}

/** §85.2: the header's counts — hints (`info`) are not counted. */
export function countOf(list: readonly Diagnostic[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const d of list) {
    if (d.severity === "error") errors++;
    else if (d.severity === "warning") warnings++;
  }
  return { errors, warnings };
}

/** The worst severity on each line (the gutter's mark). */
export function worstByLine(list: readonly Diagnostic[]): Map<number, MarkSeverity> {
  const rank = { error: 3, warning: 2, info: 1 } as const;
  const out = new Map<number, MarkSeverity>();
  for (const d of list) {
    const was = out.get(d.line);
    if (!was || rank[d.severity] > rank[was]) out.set(d.line, d.severity);
  }
  return out;
}

/** F8 / Shift+F8: the next (previous) problem after (before) the caret, round the end; hints are skipped while there are others. */
export function nextProblem(list: readonly Diagnostic[], at: { line: number; column: number }, back = false): Diagnostic | null {
  const counted = list.filter((d) => d.severity !== "info");
  const pool = (counted.length > 0 ? counted : [...list]).sort((a, b) => a.line - b.line || a.column - b.column);
  if (pool.length === 0) return null;
  const after = (d: Diagnostic) => d.line > at.line || (d.line === at.line && d.column > at.column);
  const before = (d: Diagnostic) => d.line < at.line || (d.line === at.line && d.column < at.column);
  if (back) return [...pool].reverse().find(before) ?? pool[pool.length - 1]!;
  return pool.find(after) ?? pool[0]!;
}
