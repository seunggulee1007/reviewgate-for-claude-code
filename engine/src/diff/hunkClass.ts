// MARK: §81.2 — docs/PROTOCOL.md §81.2: mechanical hunks. Exact rules, no guessing: a hunk whose every change is whitespace
// (re-indented, re-wrapped, blank lines), or whose every changed line is blank or an import line of the file's language
// (a multi-line statement only when the hunk shows both its ends). Pure: the hunk's lines and the file's path only.
import type { FileMechanical, HunkMechanical } from "../protocol.js";
import type { DiffLineKind, FileDiff } from "./parse.js";

/** What the classes read of a hunk line. */
export type ClassLine = { kind: DiffLineKind; text: string };

type Family = "jvm" | "python" | "js" | "go" | "swift" | "csharp" | "c" | "rust" | "ruby" | "php" | "css" | "sass";

const FAMILY_BY_EXT: Readonly<Record<string, Family>> = {
  java: "jvm", kt: "jvm", kts: "jvm", scala: "jvm", groovy: "jvm", gradle: "jvm",
  py: "python", pyi: "python",
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", vue: "js",
  go: "go",
  swift: "swift",
  cs: "csharp",
  c: "c", h: "c", cpp: "c", cc: "c", cxx: "c", hpp: "c", m: "c", mm: "c",
  rs: "rust",
  rb: "ruby",
  php: "php",
  css: "css", scss: "css", less: "css", sass: "sass",
};

/** The import family of `path` by its extension (the §81.2 table), null when it has none. */
function familyOf(path: string): Family | null {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? (FAMILY_BY_EXT[base.slice(dot + 1).toLowerCase()] ?? null) : null;
}

const ID = String.raw`[A-Za-z_$][\w$]*`;
const PY_ID = String.raw`[A-Za-z_]\w*`;
const STR = String.raw`(['"])[^'"]*\1`;
const rx = (src: string): RegExp => new RegExp(`^(?:${src})$`);

/** Whole trimmed lines that are an import of their own, per family (§81.2's table). */
const SINGLE: Readonly<Record<Family, readonly RegExp[]>> = {
  jvm: [rx(String.raw`import\s+(?:static\s+)?${ID}(?:\.${ID})*(?:\.\*)?(?:\s+as\s+${ID})?\s*;?`)],
  python: [rx(String.raw`import\s+${PY_ID}(?:\.${PY_ID})*(?:\s+as\s+${PY_ID})?(?:\s*,\s*${PY_ID}(?:\.${PY_ID})*(?:\s+as\s+${PY_ID})?)*`)],
  js: [
    rx(String.raw`import\s+[^'"]+?\s+from\s*${STR}\s*;?`),
    rx(String.raw`import\s*${STR}\s*;?`),
    rx(String.raw`export\s+\*(?:\s+as\s+${ID})?\s+from\s*${STR}\s*;?`),
    rx(String.raw`export\s+(?:type\s+)?\{[^}]*\}\s*from\s*${STR}\s*;?`),
    rx(String.raw`(?:const|let|var)\s+(?:${ID}|\{[^}]*\})\s*=\s*require\(\s*${STR}\s*\)\s*;?`),
  ],
  go: [rx(String.raw`import\s+(?:[\w.]+\s+)?"[^"]*"`)],
  swift: [rx(String.raw`(?:@testable\s+)?import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?${PY_ID}(?:\.${PY_ID})*`)],
  csharp: [rx(String.raw`using\s+(?:static\s+)?(?:${PY_ID}\s*=\s*)?${PY_ID}(?:\.${PY_ID})*\s*;`)],
  c: [rx(String.raw`#\s*(?:include|import)\s*(?:<[^>]+>|"[^"]+")`), rx(String.raw`@import\s+${PY_ID}(?:\.${PY_ID})*\s*;`)],
  rust: [rx(String.raw`(?:pub(?:\([\w\s:]*\))?\s+)?use\s+(?:::)?${PY_ID}(?:::(?:${PY_ID}|\*|\{[^;]*\}))*(?:\s+as\s+${PY_ID})?\s*;`)],
  ruby: [rx(String.raw`(?:require|require_relative)\s*(?:\(\s*${STR}\s*\)|${STR.replace("\\1", "\\2")})`)],
  php: [
    rx(String.raw`use\s+(?:function\s+|const\s+)?\\?${PY_ID}(?:\\${PY_ID})*(?:\s+as\s+${PY_ID})?\s*;`),
    rx(String.raw`(?:require|include)(?:_once)?\s*(?:\(\s*${STR}\s*\)|${STR.replace("\\1", "\\2")})\s*;`),
  ],
  css: [rx(String.raw`@(?:import|use|forward)\s+[^;]+;`)],
  sass: [rx(String.raw`@(?:import|use|forward)\s+[^;]+;?`)],
};

/** Python's `from a import …`: one line unless it opens parentheses it does not close or ends with a `\`. */
const PY_FROM = rx(String.raw`from\s+\.*(?:${PY_ID}(?:\.${PY_ID})*)?\s+import\s+(.+)`);

/** Multi-line statements: the line that opens one and the line that closes it (§81.2). */
const MULTI: Readonly<Partial<Record<Family, readonly { open: RegExp; close: RegExp }[]>>> = {
  js: [
    { open: rx(String.raw`(?:import|export)\s+(?:type\s+)?(?:${ID}\s*,\s*)?\{[^}]*`), close: rx(String.raw`[^{]*\}\s*from\s*${STR}\s*;?`) },
    { open: rx(String.raw`(?:const|let|var)\s+\{[^}]*`), close: rx(String.raw`[^{]*\}\s*=\s*require\(\s*${STR}\s*\)\s*;?`) },
  ],
  go: [{ open: /^import\s*\($/, close: /^\)$/ }],
  python: [{ open: rx(String.raw`from\s+\.*(?:${PY_ID}(?:\.${PY_ID})*)?\s+import\s*\([^)]*`), close: /^[^(]*\)$/ }],
  rust: [{ open: rx(String.raw`(?:pub(?:\([\w\s:]*\))?\s+)?use\s+[^;]*\{[^};]*`), close: /^[^{;]*\}+\s*;$/ }],
};

const count = (s: string, ch: string): number => {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
};

/** One trimmed line that is an import by itself in `fam`. */
function singleImport(t: string, fam: Family): boolean {
  if (SINGLE[fam].some((r) => r.test(t))) return true;
  if (fam !== "python") return false;
  const m = PY_FROM.exec(t);
  return !!m && !m[1]!.trimEnd().endsWith("\\") && count(m[1]!, "(") === count(m[1]!, ")");
}

/**
 * Which lines of one side's run of the hunk (its context lines and its changed lines of that side, in order) are import
 * lines: each line on its own, then every line of a multi-line statement whose opening and closing lines both show.
 */
function importLines(seq: readonly string[], fam: Family): boolean[] {
  const flags = seq.map((t) => singleImport(t, fam));
  const multi = MULTI[fam] ?? [];
  for (let i = 0; i < seq.length; i++) {
    const kind = multi.find((m) => m.open.test(seq[i]!));
    if (!kind) continue;
    let j = i + 1;
    while (j < seq.length && !kind.close.test(seq[j]!)) j++;
    if (j >= seq.length) continue; // the statement's end does not show: its lines stay what they are alone
    for (let k = i; k <= j; k++) flags[k] = true;
    i = j;
  }
  return flags;
}

/** §81.3: which lines of a whole file are import lines by the §81.2 rules (none in a file of no family). */
export function importLineFlags(path: string, lines: readonly string[]): boolean[] {
  const fam = familyOf(path);
  return fam ? importLines(lines.map((l) => l.trim()), fam) : lines.map(() => false);
}

const squash = (lines: readonly ClassLine[]): string => lines.map((l) => l.text).join("").replace(/\s+/g, "");

/**
 * §81.2 the class of one hunk of `path`'s diff: `whitespace` — it changes lines and its removed lines equal its added ones
 * with all whitespace removed (checked first); `import` — every added and removed line, trimmed, is empty or an import
 * line of the file's language, and at least one is an import line; else none.
 */
export function hunkMechanical(lines: readonly ClassLine[], path: string): HunkMechanical | undefined {
  const added = lines.filter((l) => l.kind === "add");
  const removed = lines.filter((l) => l.kind === "del");
  if (added.length + removed.length === 0) return undefined;
  if (squash(removed) === squash(added)) return "whitespace";
  const fam = familyOf(path);
  if (!fam) return undefined;
  let imports = 0;
  for (const side of ["del", "add"] as const) {
    const seq = lines.filter((l) => l.kind === side || l.kind === "context");
    const trimmed = seq.map((l) => l.text.trim());
    const flags = importLines(trimmed, fam);
    for (let i = 0; i < seq.length; i++) {
      if (seq[i]!.kind !== side || trimmed[i] === "") continue;
      if (!flags[i]) return undefined;
      imports++;
    }
  }
  return imports > 0 ? "import" : undefined;
}

/** §81.2: the class every hunk of a file shares — `whitespace` when all are, `import` when all are import or whitespace. */
export function fileMechanicalOf(hunks: readonly (HunkMechanical | undefined)[]): Exclude<FileMechanical, "generated"> | undefined {
  if (hunks.length === 0 || hunks.some((h) => h === undefined)) return undefined;
  return hunks.every((h) => h === "whitespace") ? "whitespace" : "import";
}

/** §81.2 on a review diff, in place: each hunk's `mechanical` (absent when it is neither). */
export function markMechanical(diff: FileDiff, path: string): void {
  if (diff.isBinary) return;
  for (const h of diff.hunks) {
    const m = hunkMechanical(h.lines, path);
    if (m) h.mechanical = m;
    else delete h.mechanical;
  }
}
