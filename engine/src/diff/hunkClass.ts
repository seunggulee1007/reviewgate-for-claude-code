// MARK: §81.2 — docs/PROTOCOL.md §81.2: mechanical hunks. Exact rules, no guessing: a hunk whose every change is whitespace
// that cannot change what the code means (re-indented, re-spaced, blank lines — never inside a string, a line split or
// joined, or a file where whitespace is syntax), or whose every changed line is blank or an import line of the file's
// language (a multi-line statement only when the hunk shows both its ends). Pure: the hunk's lines and the file's path only.
import type { FileMechanical, HunkMechanical } from "../protocol.js";
import type { DiffLineKind, FileDiff } from "./parse.js";

/** What the classes read of a hunk line. */
export type ClassLine = { kind: DiffLineKind; text: string };

/** Files where whitespace is syntax: indentation (Python, YAML, Pug …) or tabs (make) — `git diff -w` hides real changes there. */
const WHITESPACE_SYNTAX = /(^|\/)(Makefile|GNUmakefile|makefile)$|\.(py|pyi|pyw|ya?ml|mk|make|pug|jade|haml|slim|sass|styl|coffee|nim|fs|fsx|hs|elm|rst|tsv)$/i;

/** §41.2 / §81.2: whitespace is syntax in `path` — a re-indented line, a tab or a blank line can change what it means. */
export function whitespaceIsSyntax(path: string): boolean {
  return WHITESPACE_SYNTAX.test(path);
}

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

/**
 * Lines that load a module for its side effect only — it runs code, it binds no name: never an import line, even inside
 * a multi-line statement (JS's `import "./polyfill"`, Go's `_ "net/http/pprof"`).
 */
const SIDE_EFFECT: Readonly<Partial<Record<Family, RegExp>>> = {
  js: rx(String.raw`import\s*${STR}\s*;?`),
  go: rx(String.raw`(?:import\s+)?_\s+"[^"]*"`),
};

/** PHP's `use` off the line's start is a trait's use in a class body (`    use SoftDeletes;`): no import. */
const PHP_USE = /^use\b/;

/** A comma-separated list of `item`s, a trailing comma allowed (each item after a comma: no ambiguous split). */
const list = (item: string): string => String.raw`${item}(?:\s*,\s*${item})*\s*,?`;

/**
 * Multi-line statements (§81.2): the line that opens one, the line that closes it, and what may come between — the
 * statement's names only (comments and blank lines aside). Any other line ends the look: the statement does not show
 * whole (a local `export { a };` and code after it are no import), and no line is looked at by two statements, so the
 * whole-file reading (§81.3) stays linear.
 */
const MULTI: Readonly<Partial<Record<Family, readonly { open: RegExp; close: RegExp; inner: RegExp }[]>>> = {
  js: [
    {
      open: rx(String.raw`(?:import|export)\s+(?:type\s+)?(?:${ID}\s*,\s*)?\{[^}]*`),
      close: rx(String.raw`[^{]*\}\s*from\s*${STR}\s*;?`),
      inner: rx(list(String.raw`(?:type\s+)?${ID}(?:\s+as\s+${ID})?`)),
    },
    {
      open: rx(String.raw`(?:const|let|var)\s+\{[^}]*`),
      close: rx(String.raw`[^{]*\}\s*=\s*require\(\s*${STR}\s*\)\s*;?`),
      inner: rx(list(String.raw`${ID}(?:\s*:\s*${ID})?`)),
    },
  ],
  go: [{ open: /^import\s*\($/, close: /^\)$/, inner: rx(String.raw`(?:[\w.]+\s+)?"[^"]*"`) }],
  python: [{ open: rx(String.raw`from\s+\.*(?:${PY_ID}(?:\.${PY_ID})*)?\s+import\s*\([^)]*`), close: /^[^(]*\)$/, inner: rx(list(String.raw`${PY_ID}(?:\s+as\s+${PY_ID})?`)) }],
  rust: [{ open: rx(String.raw`(?:pub(?:\([\w\s:]*\))?\s+)?use\s+[^;]*\{[^};]*`), close: /^[^{;]*\}+\s*;$/, inner: /^(?!(?:pub|use)\b)[\w:*{},\s]+$/ }],
};

/** A comment line inside a multi-line statement, and a line comment after its names (`a, // why`). */
const COMMENT: Readonly<Partial<Record<Family, { line: RegExp; trailing: RegExp }>>> = {
  js: { line: /^(?:\/\/|\/\*|\*)/, trailing: /\s*\/\/.*$/ },
  go: { line: /^(?:\/\/|\/\*|\*)/, trailing: /\s*\/\/.*$/ },
  rust: { line: /^(?:\/\/|\/\*|\*)/, trailing: /\s*\/\/.*$/ },
  python: { line: /^#/, trailing: /\s*#.*$/ },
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
 * Which lines of one side's run of the hunk (its context lines and its changed lines of that side, in order, as written)
 * are import lines: each line on its own, then every line of a multi-line statement whose opening and closing lines both
 * show; never a line for a side effect only (`SIDE_EFFECT`) nor PHP's `use` off the line's start (`PHP_USE`).
 */
function importLines(raw: readonly string[], fam: Family): boolean[] {
  const seq = raw.map((l) => l.trim());
  const flags = seq.map((t) => singleImport(t, fam));
  const multi = MULTI[fam] ?? [];
  const comment = COMMENT[fam];
  const part = (t: string, inner: RegExp): boolean => t === "" || comment?.line.test(t) === true || inner.test(comment ? t.replace(comment.trailing, "") : t);
  for (let i = 0; i < seq.length; i++) {
    const kind = multi.find((m) => m.open.test(seq[i]!));
    if (!kind) continue;
    let j = i + 1;
    while (j < seq.length && !kind.close.test(seq[j]!) && part(seq[j]!, kind.inner)) j++;
    // The statement's end does not show (the hunk ends, or another line comes first): its lines stay what they are alone.
    if (j >= seq.length || !kind.close.test(seq[j]!)) continue;
    for (let k = i; k <= j; k++) flags[k] = true;
    i = j;
  }
  const effect = SIDE_EFFECT[fam];
  for (let k = 0; k < seq.length; k++) {
    if (!flags[k]) continue;
    if (effect?.test(seq[k]!) || (fam === "php" && PHP_USE.test(seq[k]!) && raw[k] !== raw[k]!.trimStart())) flags[k] = false;
  }
  return flags;
}

/** §81.3: which lines of a whole file are import lines by the §81.2 rules (none in a file of no family). */
export function importLineFlags(path: string, lines: readonly string[]): boolean[] {
  const fam = familyOf(path);
  return fam ? importLines(lines, fam) : lines.map(() => false);
}

/** A string that may run on over the next lines: a backtick (JS's template, Go's raw string) or a triple quote. */
type OpenString = "`" | '"""' | "'''";

/** Characters that join into another token once the space between them goes (`- -` → `--`, `/ /` → `//`, `< <` → `<<`). */
const OPERATOR = new Set("+-*/%=<>!&|^~?:.#@");
const WORD = /[\p{L}\p{N}_$]/u;
const SPACE = /[ \t\r\f\v]/;

/**
 * §81.2: one line as the whitespace rule compares it — its spaces and tabs dropped, except one space between two word
 * characters (`return x` is not `returnx`) or two operator characters (`a - -b` is not `a--b`), and every character inside
 * a quoted string (`"…"`, `'…'`, `` `…` ``, `"""…"""`; a backslash escapes the next character; an unclosed `"` / `'` runs
 * to the line's end). `open`: the line starts inside a string an earlier line opened (a backtick or a triple quote) — and
 * at its end.
 */
function compactLine(text: string, open: OpenString | null): { text: string; open: OpenString | null } {
  // The pieces go to an array joined once, and the last character kept aside: reading the end of a string built by `+=`
  // flattens it on every space run, which made a long one-line file (minified, a one-line JSON) quadratic.
  const out: string[] = [];
  let last = "";
  const put = (piece: string): void => {
    if (piece === "") return;
    out.push(piece);
    last = piece[piece.length - 1]!;
  };
  let multi = open;
  let single: '"' | "'" | null = null;
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    const quote = multi ?? single;
    if (quote !== null) {
      if (c === "\\") {
        put(text.slice(i, i + 2));
        i += 2;
      } else if (text.startsWith(quote, i)) {
        put(quote);
        i += quote.length;
        multi = null;
        single = null;
      } else {
        put(c);
        i += 1;
      }
      continue;
    }
    if (SPACE.test(c)) {
      let j = i + 1;
      while (j < text.length && SPACE.test(text[j]!)) j++;
      const before = last;
      const after = text[j] ?? "";
      if (before && after && ((WORD.test(before) && WORD.test(after)) || (OPERATOR.has(before) && OPERATOR.has(after)))) put(" ");
      i = j;
      continue;
    }
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      multi = text.slice(i, i + 3) as OpenString;
      put(multi);
      i += 3;
    } else {
      if (c === "`") multi = "`";
      else if (c === '"' || c === "'") single = c;
      put(c);
      i += 1;
    }
  }
  return { text: out.join(""), open: multi };
}

/**
 * §81.2 `whitespace`: not in a file where whitespace is syntax; leaving out blank lines, the hunk's removed and added lines
 * are equally many (a line split or joined can end a statement: JS's and Go's automatic semicolons) and equal pair by
 * pair as `compactLine` reads them; a changed line inside a string the hunk shows opening (a backtick, a triple quote) is
 * the string's text, so the hunk is none.
 */
function whitespaceHunk(lines: readonly ClassLine[], path: string): boolean {
  if (whitespaceIsSyntax(path)) return false;
  const sides: string[][] = [];
  for (const side of ["del", "add"] as const) {
    const out: string[] = [];
    let open: OpenString | null = null;
    for (const l of lines) {
      if (l.kind !== side && l.kind !== "context") continue;
      const inString = open !== null;
      const c = compactLine(l.text, open);
      open = c.open;
      if (l.kind !== side) continue;
      if (inString) return false;
      if (c.text !== "") out.push(c.text);
    }
    sides.push(out);
  }
  const [removed, added] = sides as [string[], string[]];
  return removed.length === added.length && removed.every((t, i) => t === added[i]);
}

/**
 * §81.2 the class of one hunk of `path`'s diff: `whitespace` — it changes lines, and only in whitespace that cannot change
 * what they mean (`whitespaceHunk`; checked first); `import` — every added and removed line, trimmed, is empty or an
 * import line of the file's language, and at least one is an import line; else none.
 */
export function hunkMechanical(lines: readonly ClassLine[], path: string): HunkMechanical | undefined {
  const added = lines.filter((l) => l.kind === "add");
  const removed = lines.filter((l) => l.kind === "del");
  if (added.length + removed.length === 0) return undefined;
  if (whitespaceHunk(lines, path)) return "whitespace";
  const fam = familyOf(path);
  if (!fam) return undefined;
  let imports = 0;
  for (const side of ["del", "add"] as const) {
    const seq = lines.filter((l) => l.kind === side || l.kind === "context");
    const trimmed = seq.map((l) => l.text.trim());
    const flags = importLines(seq.map((l) => l.text), fam);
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
