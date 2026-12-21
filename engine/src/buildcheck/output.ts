// MARK: build-check — docs/PROTOCOL.md §85.4: a Gradle / Maven build's output read into diagnostics — javac's
// `path:line: error: msg` (+ the caret line's column), Maven's `[ERROR] path:[line,col] msg`, kotlinc's `e: path:line:col msg`.
import { isAbsolute, join, resolve } from "node:path";
import { toRepoRelative } from "../platform/paths.js";
import type { BuildCheckFile, Diagnostic, DiagnosticSeverity } from "../protocol.js";

/** One problem as the build printed it: the path as written (absolute, or relative to the build's folder). */
export type BuildProblem = { file: string; line: number; column: number; severity: DiagnosticSeverity; message: string; source: "javac" | "kotlinc" };

/** §85.4: at most this many diagnostics per file, and in all. */
export const BUILD_DIAGNOSTICS_PER_FILE = 100;
export const BUILD_DIAGNOSTICS_MAX = 500;
const MESSAGE_MAX = 2_000;

// javac's own words, also as a JDK in Korean, Japanese or Chinese prints them.
const JAVAC_ERROR = new Set(["error", "오류", "에러", "エラー", "错误", "錯誤"]);
const JAVAC_WARNING = new Set(["warning", "경고", "警告"]);
const JAVAC = /^(.+?\.java):(\d+): ([^\s:]+): ?(.*)$/;
const MAVEN = /^\[(ERROR|WARNING|WARN|INFO)\] ?(.*)$/;
const MAVEN_POSITION = /^(.+?\.(?:java|kt|kts|groovy|scala)):\[(\d+),(\d+)\] (.*)$/;
const KOTLIN = /^([ew]): (.+?\.kts?):(\d+):(\d+):? (.*)$/;
const KOTLIN_OLD = /^([ew]): (.+?\.kts?): \((\d+), (\d+)\):? (.*)$/;
const KOTLIN_MAVEN = /^(.+?\.kts?):(\d+):(\d+):? (.*)$/;
const KOTLIN_MAVEN_OLD = /^(.+?\.kts?): \((\d+), (\d+)\):? (.*)$/;
const CARET = /^[ \t]*\^[ \t]*$/;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const clip = (s: string): string => (s.length > MESSAGE_MAX ? `${s.slice(0, MESSAGE_MAX - 1)}…` : s);

/**
 * `file:///C:/x` → `C:/x`, `file:///work/x` → `/work/x`; anything else as it is. A URI with a host (`file://server/share/X.kt`,
 * a network share) is null: never inside the project, never read as a path relative to it. `localhost` is this machine.
 */
function fromFileUri(p: string): string | null {
  if (!p.startsWith("file:")) return p;
  const host = /^file:\/\/([^/]*)/.exec(p)?.[1];
  if (host !== undefined && host !== "" && host.toLowerCase() !== "localhost") return null;
  let rest = p.replace(/^file:(\/\/(localhost)?)?/i, "");
  if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1);
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

/** The build's output, ANSI colours and `\r` removed, as lines. */
function linesOf(output: string): string[] {
  return output.replace(ANSI, "").split(/\r?\n|\r/);
}

/**
 * §85.4: every problem the output names, in order, duplicates dropped (Maven prints each error twice: in its
 * "COMPILATION ERROR" block and in the failure's summary). Pure.
 */
export function parseBuildOutput(output: string): BuildProblem[] {
  const lines = linesOf(output);
  const out: BuildProblem[] = [];
  const seen = new Set<string>();
  const add = (p: Omit<BuildProblem, "file"> & { file: string | null }) => {
    if (p.file === null) return; // a network share's file
    const key = `${p.file}\0${p.line}\0${p.column}\0${p.severity}\0${p.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...p, file: p.file, message: clip(p.message) });
  };
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i]!;
    let level: DiagnosticSeverity | null = null;
    const maven = MAVEN.exec(text);
    if (maven) {
      level = maven[1] === "ERROR" ? "error" : maven[1] === "INFO" ? "info" : "warning";
      text = maven[2]!;
    }
    // The lines after a problem that belong to it: javac's source line + caret, then indented `symbol:` / `location:` lines.
    const more = (start: number): { column: number | null; extra: string[]; next: number } => {
      let j = start;
      let column: number | null = null;
      const strip = (l: string) => {
        const m = MAVEN.exec(l);
        return m ? m[2]! : l;
      };
      if (j + 1 < lines.length && CARET.test(strip(lines[j + 1]!)) && !isProblemLine(strip(lines[j]!))) {
        column = strip(lines[j + 1]!).indexOf("^") + 1;
        j += 2;
      }
      const extra: string[] = [];
      while (j < lines.length) {
        const l = strip(lines[j]!);
        if (!/^[ \t]+\S/.test(l) || CARET.test(l) || isProblemLine(l.trim())) break;
        extra.push(l.trim());
        j += 1;
      }
      return { column, extra, next: j };
    };
    const javac = JAVAC.exec(text);
    if (javac && (JAVAC_ERROR.has(javac[3]!) || JAVAC_WARNING.has(javac[3]!))) {
      const { column, extra, next } = more(i + 1);
      add({
        file: javac[1]!, line: Number(javac[2]), column: column ?? 1, severity: JAVAC_ERROR.has(javac[3]!) ? "error" : "warning",
        message: [javac[4]!, ...extra].join("\n").trim(), source: "javac",
      });
      i = next - 1;
      continue;
    }
    const kotlin = KOTLIN.exec(text) ?? KOTLIN_OLD.exec(text);
    if (kotlin) {
      add({ file: fromFileUri(kotlin[2]!), line: Number(kotlin[3]), column: Number(kotlin[4]), severity: kotlin[1] === "e" ? "error" : "warning", message: kotlin[5]!.trim(), source: "kotlinc" });
      continue;
    }
    if (!level) continue;
    const pos = MAVEN_POSITION.exec(text);
    if (pos) {
      const { extra, next } = more(i + 1);
      const message = [pos[4]!.replace(/^(?:error|warning): /, ""), ...extra].join("\n").trim();
      add({ file: fromFileUri(pos[1]!), line: Number(pos[2]), column: Number(pos[3]), severity: level, message, source: /\.kts?$/.test(pos[1]!) ? "kotlinc" : "javac" });
      i = next - 1;
      continue;
    }
    const km = KOTLIN_MAVEN_OLD.exec(text) ?? KOTLIN_MAVEN.exec(text);
    if (km) add({ file: fromFileUri(km[1]!), line: Number(km[2]), column: Number(km[3]), severity: level, message: km[4]!.trim(), source: "kotlinc" });
  }
  return out;
}

/** A line that starts a problem of its own (so it never continues the one before). */
function isProblemLine(l: string): boolean {
  return JAVAC.test(l) || KOTLIN.test(l) || KOTLIN_OLD.test(l) || MAVEN.test(l) || MAVEN_POSITION.test(l);
}

const RANK: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2 };

/**
 * §85.4: the problems by repo-relative file (inside `root` only — a generated source outside it is dropped), errors first
 * then line order, ≤ 100 per file and 500 in all (`truncated`); files by path. `pathOf` resolves a written path (tests).
 */
export function groupByFile(problems: readonly BuildProblem[], root: string, pathOf: (file: string) => string | null = (f) => toRepoRelative(isAbsolute(f) ? f : resolve(join(root, f)), root)): { files: BuildCheckFile[]; errors: number; warnings: number; truncated: boolean } {
  const byFile = new Map<string, Diagnostic[]>();
  for (const p of problems) {
    const rel = pathOf(p.file);
    if (rel === null || rel === "") continue;
    let list = byFile.get(rel);
    if (!list) byFile.set(rel, (list = []));
    list.push({ line: p.line, column: p.column, endLine: p.line, endColumn: p.column, severity: p.severity, message: p.message, source: p.source });
  }
  let errors = 0;
  let warnings = 0;
  let kept = 0;
  let truncated = false;
  const files: BuildCheckFile[] = [];
  for (const path of [...byFile.keys()].sort()) {
    const all = byFile.get(path)!.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.line - b.line || a.column - b.column);
    for (const d of all) {
      if (d.severity === "error") errors += 1;
      else if (d.severity === "warning") warnings += 1;
    }
    const room = Math.min(BUILD_DIAGNOSTICS_PER_FILE, BUILD_DIAGNOSTICS_MAX - kept);
    if (all.length > room) truncated = true;
    if (room <= 0) continue;
    const diagnostics = all.slice(0, room);
    kept += diagnostics.length;
    files.push({ path, diagnostics });
  }
  return { files, errors, warnings, truncated };
}

/** §85.4: the output's last `lines` non-empty lines (≤ `chars`), for a failure no problem explains. */
export function outputTail(output: string, lines = 30, chars = 4_000): string {
  const kept = linesOf(output).filter((l) => l.trim() !== "").slice(-lines).join("\n");
  return kept.length > chars ? kept.slice(kept.length - chars) : kept;
}
