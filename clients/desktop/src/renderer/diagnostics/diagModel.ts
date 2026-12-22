/**
 * §85 on Windows — the pure part of the editor's diagnostics: which files are checked how, which answer is the one the editor
 * shows (tsserver's and ESLint's kept apart, §85.10), a diagnostic as a mark (its range, the word under an empty one), the
 * counts, F8's next one.
 * Imports no Monaco and no store, so the tests read it as it is.
 */
import type { Diagnostic, DiagnosticsEvent, DiagnosticsStatus, LintState } from "@reviewgate/engine";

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

/**
 * §85.9: ESLint lints this kind of file under the project's config, allowed or not yet — JavaScript always, TypeScript and
 * Vue when `state.lint` says the config takes them (`ts` / `vue`).
 */
export function lintTakes(lint: Pick<LintState, "ts" | "vue">, path: string): boolean {
  if (/\.(js|jsx|mjs|cjs)$/i.test(path)) return true;
  if (/\.(ts|tsx|mts|cts)$/i.test(path)) return lint.ts === true;
  return /\.vue$/i.test(path) && lint.vue === true;
}

/** §85.9: ESLint answers for this file — allowed, installed, and a kind of file the config takes. */
export function lintCovers(lint: LintState | undefined, path: string): boolean {
  return !!lint && lint.allowed && !lint.unavailable && lintTakes(lint, path);
}

/** What the editor shows about a source: `waiting` until the first answer, `off` when it is refused or turned off. */
export type LiveStatus = DiagnosticsStatus | "waiting" | "off";

/** One source's last answer for the file (§85.10: tsserver's and ESLint's are kept apart). */
export type SourceAnswer = {
  /** The version the marks are for (null: none answered yet). */
  answered: string | null;
  status: LiveStatus;
  diagnostics: Diagnostic[];
  truncated: boolean;
  /** `timeout` / `failed`: why, in the source's own words (the tooltip's second line). */
  error?: string;
};

/** No answer yet (or none to wait for: `off`). */
export function noAnswer(status: LiveStatus = "waiting"): SourceAnswer {
  return { answered: null, status, diagnostics: [], truncated: false };
}

/** The editor's file as the language server (its own fields) and ESLint (`eslint`) last answered it. */
export type Live = SourceAnswer & {
  path: string;
  /** The version the editor's text has now (the last one sent or about to be). */
  version: string;
  /** ESLint's answer (§85.9): never replaced by tsserver's, nor the reverse. */
  eslint: SourceAnswer;
};

/** §85.1: an answer is the editor's only for the path it sent and the version its text has now; any other is dropped. */
export function answerFits(live: Pick<Live, "path" | "version"> | null, ev: Pick<DiagnosticsEvent, "path" | "version">): boolean {
  return live !== null && ev.path === live.path && ev.version === live.version;
}

type Answer = Pick<DiagnosticsEvent, "status" | "diagnostics" | "truncated"> & Partial<Pick<DiagnosticsEvent, "source" | "error">>;

/**
 * §85.2 / §85.10: a fitting answer applied to its own source only. `ok` replaces that source's marks at once; `starting` /
 * `timeout` / `failed` keep its last ones (dimmed: `isDim`); `unavailable` shows none of them and says nothing. The other
 * source's marks stay as they are (dimmed while they are for an older version: `sourceDim`).
 */
export function applyAnswer(live: Live, ev: Answer): Live {
  if (ev.source === "eslint") return { ...live, eslint: answered(live.eslint, ev, live.version) };
  return { ...live, ...answered(live, ev, live.version) };
}

function answered(was: SourceAnswer, ev: Answer, version: string): SourceAnswer {
  if (ev.status === "ok") return { answered: version, status: "ok", diagnostics: ev.diagnostics, truncated: ev.truncated === true, error: undefined };
  if (ev.status === "unavailable") return { answered: version, status: "unavailable", diagnostics: [], truncated: false, error: undefined };
  return { answered: was.answered, status: ev.status, diagnostics: was.diagnostics, truncated: was.truncated, error: ev.error };
}

/** The last marks are kept but may no longer be right. */
export function isDim(status: LiveStatus): boolean {
  return status === "timeout" || status === "failed";
}

/**
 * A source's marks are dimmed while they may no longer be right: it did not answer, or the text changed since the answer
 * they are for (Monaco moves them with the edits meanwhile; that source's next answer puts them right).
 */
export function sourceDim(answer: Pick<SourceAnswer, "status" | "answered" | "diagnostics">, version: string): boolean {
  return isDim(answer.status) || (answer.diagnostics.length > 0 && answer.answered !== version);
}

/** The language server's marks are dimmed (`sourceDim` of its own answer). */
export function liveDim(live: Pick<Live, "status" | "version" | "answered" | "diagnostics">): boolean {
  return sourceDim(live, live.version);
}

const RANK = { error: 3, warning: 2, info: 1 } as const;
const merged = new WeakMap<Diagnostic[], { eslint: Diagnostic[]; all: Diagnostic[] }>();

/**
 * §85.10: both sources' problems as one list — errors first, then warnings, then hints, each in place order — for the count,
 * the list and F8. The same array while neither answer changes.
 */
export function allMarks(live: Pick<Live, "diagnostics" | "eslint">): Diagnostic[] {
  const ts = live.diagnostics;
  const eslint = live.eslint.diagnostics;
  if (eslint.length === 0) return ts;
  if (ts.length === 0) return eslint;
  const hit = merged.get(ts);
  if (hit?.eslint === eslint) return hit.all;
  const all = [...ts, ...eslint].sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.line - b.line || a.column - b.column);
  merged.set(ts, { eslint, all });
  return all;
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

/** §85.2: `ts(2322)`, `javac`, `kotlinc`, `eslint(no-var)` (a parse error: `eslint`). */
export function sourceLabel(d: { source: string; code?: string }): string {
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

/**
 * The gutter's mark per line: its worst severity, dimmed only when every mark on the line is (§85.10: two sources' marks may
 * share a line, one of them dimmed).
 */
export function gutterOf(marks: Iterable<{ line: number; severity: MarkSeverity; dim: boolean }>): Map<number, { worst: MarkSeverity; dim: boolean }> {
  const out = new Map<number, { worst: MarkSeverity; dim: boolean }>();
  for (const m of marks) {
    const was = out.get(m.line);
    out.set(m.line, { worst: !was || RANK[m.severity] > RANK[was.worst] ? m.severity : was.worst, dim: (was?.dim ?? true) && m.dim });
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
