import type { GitCheckpoint } from "../git/checkpoint.js";
import type { DefinitionKind, FileUse } from "../protocol.js";
import { extractSymbols, maskLines, symbolLang, type FileSymbol } from "../files/symbols.js";
import { importLineFlags } from "../diff/hunkClass.js";

/**
 * §76 (docs/PROTOCOL.md): which review files use code another review file added or changed — `changedFiles[].uses`, so
 * the list can put the code a file calls before the file ("쓰이는 코드 먼저") and the diff can say where that code is.
 * A name counts when another file of the list declares it in a changed place: a function / method / constructor whose
 * body holds an added line, a type or top-level constant / variable whose declaration line was added. A use is that name
 * in an added line of this file, strings and comments left out. Heuristic, display only; best effort — never throws.
 */

/** More candidate source files than this (a bulk change, §39.1): no `uses` at all. */
export const USES_MAX_FILES = 150;
/** A file larger than this (bytes, at B) is neither read for declarations nor for uses. */
export const USES_MAX_BYTES = 256 * 1024;
/** At most this many files per `uses`, and names per file. */
export const USES_MAX_PATHS = 8;
export const USES_MAX_NAMES = 3;
/** A name declared in more files than this is too common to say which one is meant. */
const MAX_DECLARERS = 3;
const MIN_NAME = 3;
const SPEC_CHARS_MAX = 16_000;

const BODY_KINDS: ReadonlySet<DefinitionKind> = new Set(["function", "method", "constructor"]);
const LINE_KINDS: ReadonlySet<DefinitionKind> = new Set(["class", "interface", "enum", "record", "annotation", "object", "type", "module", "component", "constant", "variable"]);
/** Names so common across code that a match says nothing about which file is meant. */
const COMMON_NAMES: ReadonlySet<string> = new Set([
  "get", "set", "init", "main", "run", "build", "apply", "call", "equals", "hashCode", "toString", "valueOf", "values", "value",
  "render", "constructor", "handle", "execute", "process", "update", "create", "delete", "remove", "save", "find", "list",
  "load", "close", "open", "start", "stop", "from", "toJSON", "then", "default", "index", "props", "state", "data", "name",
  "type", "key", "test", "setup", "describe", "options", "config", "Props", "State", "Options", "Config", "Error", "Result",
]);

type UseInput = { path: string; status: string; added: number; isBinary: boolean; generated?: unknown };
export type UsesTarget = UseInput & { uses?: FileUse[] };

/** The 1-based new-side line numbers each file's `-U0` patch adds (status `A`: every line; read from the content then). */
export function addedLinesOf(patch: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  let cur: Set<number> | null = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      cur = null;
    } else if (line.startsWith("+++ ")) {
      const raw = line.slice(4).replace(/\t$/, "");
      const path = raw === "/dev/null" ? null : stripPrefix(unquoteGitPath(raw));
      cur = path === null ? null : new Set<number>();
      if (path !== null && cur) out.set(path, cur);
    } else if (cur && line.startsWith("@@")) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      for (let i = 0; i < count; i++) cur.add(start + i);
    }
  }
  return out;
}

const stripPrefix = (p: string): string | null => (p.startsWith("b/") ? p.slice(2) : null);

/** A path as git prints it in a patch header: as is, or C-quoted (`"a\tb"`, octal UTF-8 bytes). */
export function unquoteGitPath(s: string): string {
  if (!(s.startsWith('"') && s.endsWith('"') && s.length >= 2)) return s;
  const body = s.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== "\\") {
      for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
      continue;
    }
    const next = body[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * The names `symbols` declares in a changed place (`added`: the new-side lines that were added), in order, each with the
 * line of its first declaration in a changed place (§81.3 `lines`).
 */
export function changedDeclarations(symbols: readonly FileSymbol[], added: ReadonlySet<number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [i, s] of symbols.entries()) {
    if (s.name.length < MIN_NAME || COMMON_NAMES.has(s.name) || out.has(s.name)) continue;
    let hit = false;
    if (BODY_KINDS.has(s.kind)) {
      const end = s.endLine ?? bodyEnd(symbols, i);
      for (const l of added) if (l >= s.line && l <= end) hit = true;
    } else if (LINE_KINDS.has(s.kind)) {
      hit = (s.kind !== "constant" && s.kind !== "variable") || s.depth === 0 ? added.has(s.line) : false;
    }
    if (hit) out.set(s.name, s.line);
  }
  return out;
}

/**
 * Where the body of `symbols[i]` ends when the extractor did not say (a member's `endLine` is not always known): the line
 * before the next declaration at its depth or above, else its container's end, else the end of the file.
 */
function bodyEnd(symbols: readonly FileSymbol[], i: number): number {
  const s = symbols[i]!;
  for (let j = i + 1; j < symbols.length; j++) if (symbols[j]!.depth <= s.depth) return Math.max(s.line, symbols[j]!.line - 1);
  for (let j = i - 1; j >= 0; j--) if (symbols[j]!.depth < s.depth) return symbols[j]!.endLine ?? Number.MAX_SAFE_INTEGER;
  return Number.MAX_SAFE_INTEGER;
}

const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/g;

/**
 * The identifiers on the added lines of `text`, strings and comments left out, in order of first appearance, each with
 * the added line where it is first used (§81.3 `usedAt`): the first that is not an import line (§81.2's rules), else the
 * first.
 */
export function addedIdentifiers(path: string, text: string, added: ReadonlySet<number>): Map<string, number> {
  const seen = new Map<string, number>();
  const lang = symbolLang(path);
  if (!lang) return seen;
  const t = text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
  const lines = maskLines(t, lang);
  const imports = importLineFlags(path, t.split("\n"));
  const inCode = new Map<string, number>();
  for (const n of [...added].sort((a, b) => a - b)) {
    const line = lines[n - 1];
    if (!line) continue;
    for (const m of line.matchAll(IDENT)) {
      if (!seen.has(m[0])) seen.set(m[0], n);
      if (!imports[n - 1] && !inCode.has(m[0])) inCode.set(m[0], n);
    }
  }
  for (const [id, n] of inCode) seen.set(id, n); // (an existing key keeps its place)
  return seen;
}

/**
 * The `uses` of every file from its added lines and the other files' changed declarations (`files` in list order; the
 * result keeps it). `contents`: each file's text at B; `added`: its added new-side lines.
 */
export function computeUses(
  files: readonly { path: string }[],
  contents: ReadonlyMap<string, string>,
  added: ReadonlyMap<string, ReadonlySet<number>>,
): Map<string, FileUse[]> {
  const declarers = new Map<string, string[]>();
  /** §81.3: `path\0name` → the B line of that name's (first changed) declaration in `path`. */
  const declaredAt = new Map<string, number>();
  for (const f of files) {
    const text = contents.get(f.path);
    const lines = added.get(f.path);
    if (text === undefined || !lines || lines.size === 0) continue;
    for (const [name, line] of changedDeclarations(extractSymbols(f.path, text), lines)) {
      const list = declarers.get(name) ?? [];
      list.push(f.path);
      declarers.set(name, list);
      declaredAt.set(`${f.path}\0${name}`, line);
    }
  }
  const out = new Map<string, FileUse[]>();
  if (declarers.size === 0) return out;
  const rank = new Map(files.map((f, i) => [f.path, i]));
  for (const f of files) {
    const text = contents.get(f.path);
    const lines = added.get(f.path);
    if (text === undefined || !lines || lines.size === 0) continue;
    const byPath = new Map<string, Required<Omit<FileUse, "path">>>();
    for (const [id, usedAt] of addedIdentifiers(f.path, text, lines)) {
      const where = declarers.get(id);
      if (!where || where.length > MAX_DECLARERS) continue;
      for (const p of where) {
        if (p === f.path) continue;
        const use = byPath.get(p) ?? { names: [], lines: [], usedAt: [] };
        if (use.names.length < USES_MAX_NAMES) {
          use.names.push(id);
          use.lines.push(declaredAt.get(`${p}\0${id}`)!);
          use.usedAt.push(usedAt);
        }
        byPath.set(p, use);
      }
    }
    if (byPath.size === 0) continue;
    const uses = [...byPath].sort((a, b) => rank.get(a[0])! - rank.get(b[0])!).slice(0, USES_MAX_PATHS).map(([path, use]) => ({ path, ...use }));
    out.set(f.path, uses);
  }
  return out;
}

/** Contents of `paths` at `tree`, one `cat-file --batch`; a missing / oversized blob is left out. */
async function contentsAt(cp: GitCheckpoint, tree: string, paths: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const asked = paths.filter((p) => !p.includes("\n"));
  if (asked.length === 0) return out;
  const r = await cp.git(["cat-file", "--batch"], { stdin: Buffer.from(asked.map((p) => `${tree}:${p}\n`).join("")), allowFailure: true });
  if (r.status !== 0) return out;
  const buf = r.stdout;
  let at = 0;
  for (const p of asked) {
    const nl = buf.indexOf(10, at);
    if (nl < 0) break;
    const header = buf.subarray(at, nl).toString("utf8");
    at = nl + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!m) continue; // "<input> missing"
    const size = Number(m[2]);
    if (m[1] === "blob" && size <= USES_MAX_BYTES) {
      const body = buf.subarray(at, at + size);
      if (!body.includes(0)) out.set(p, body.toString("utf8"));
    }
    at += size + 1;
  }
  return out;
}

/** Sets (or clears) `uses` on `files` for the review A → B. Never throws: a failing git call leaves every file without it. */
export async function annotateUses(cp: GitCheckpoint, files: UsesTarget[], a: string, b: string): Promise<void> {
  for (const f of files) delete f.uses;
  const candidates = files.filter((f) => f.status !== "D" && !f.isBinary && !f.generated && f.added > 0 && symbolLang(f.path) !== null && symbolLang(f.path) !== "tld");
  if (candidates.length < 2 || candidates.length > USES_MAX_FILES) return;
  try {
    const contents = await contentsAt(cp, b, candidates.map((f) => f.path));
    const added = new Map<string, Set<number>>();
    const modified = candidates.filter((f) => f.status !== "A" && contents.has(f.path));
    for (const f of candidates) {
      const text = contents.get(f.path);
      if (f.status === "A" && text !== undefined) added.set(f.path, new Set(Array.from({ length: text.split("\n").length }, (_, i) => i + 1)));
    }
    if (modified.length > 0) {
      const specs = modified.map((f) => `:(literal)${f.path}`);
      // Far inside Windows' 32 767-character command line (§37.9); more: the whole diff.
      const narrow = specs.reduce((n, s) => n + s.length + 1, 0) <= SPEC_CHARS_MAX ? ["--", ...specs] : [];
      const r = await cp.git(["-c", "core.quotePath=false", "diff-tree", "-r", "-M", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", a, b, ...narrow], { allowFailure: true });
      if (r.status === 0) for (const [p, lines] of addedLinesOf(r.stdout.toString("utf8"))) if (contents.has(p)) added.set(p, lines);
    }
    const uses = computeUses(candidates, contents, added);
    for (const f of candidates) {
      const u = uses.get(f.path);
      if (u) f.uses = u;
    }
  } catch {
    // best effort (§76): the list stays without `uses`
  }
}
