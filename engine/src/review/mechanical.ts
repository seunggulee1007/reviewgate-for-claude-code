// MARK: §81.2 — docs/PROTOCOL.md §81.2: which review files changed mechanically only (`changedFiles[].mechanical`): every
// hunk of the file's A → B diff is whitespace, or imports and whitespace. One `git diff-tree -p` of the list's text files;
// best effort — a failing git call, more than 300 files or a patch over 20 000 lines reads no file's hunks.
import type { ChangedFile, GitCheckpoint } from "../git/checkpoint.js";
import type { FileMechanical } from "../protocol.js";
import { fileMechanicalOf, hunkMechanical, type ClassLine } from "../diff/hunkClass.js";
import { unquoteGitPath } from "./fileUses.js";

/** More candidate files than this: no file is diffed for the flag. */
export const MECHANICAL_MAX_FILES = 300;
/** A patch (all candidates together) over this many lines: no file gets the flag from its hunks. */
export const MECHANICAL_MAX_LINES = 20_000;

type Candidate = Pick<ChangedFile, "path" | "oldPath" | "status" | "added" | "deleted" | "isBinary">;

/** The hunks of each file of a multi-file `diff-tree -p` patch, by its new path (a deleted file has none). */
export function hunksByPath(patch: string): Map<string, ClassLine[][]> {
  const out = new Map<string, ClassLine[][]>();
  let path: string | null = null;
  let hunk: ClassLine[] | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.split("\n")) {
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith("\\")) continue; // "\ No newline at end of file"
      const c = line[0];
      if (c === "+") {
        hunk.push({ kind: "add", text: line.slice(1) });
        newLeft--;
        continue;
      }
      if (c === "-") {
        hunk.push({ kind: "del", text: line.slice(1) });
        oldLeft--;
        continue;
      }
      if (c === " " || line === "") {
        hunk.push({ kind: "context", text: line.slice(1) });
        oldLeft--;
        newLeft--;
        continue;
      }
      // the counts lied: what follows is a header again
    }
    hunk = null;
    if (line.startsWith("diff --git ")) {
      path = null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const raw = unquoteGitPath(line.slice(4).replace(/\t$/, ""));
      path = raw.startsWith("b/") ? raw.slice(2) : null;
      if (path !== null && !out.has(path)) out.set(path, []);
      continue;
    }
    const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (m && path !== null) {
      oldLeft = m[1] === undefined ? 1 : Number(m[1]);
      newLeft = m[2] === undefined ? 1 : Number(m[2]);
      hunk = [];
      out.get(path)!.push(hunk);
    }
  }
  return out;
}

/**
 * §81.2 `import` / `whitespace` of each candidate whose every hunk is mechanical (the caller has already flagged the
 * generated files; a whitespace-only one is read like any other — `git -w` ignores what can be syntax). The pathspecs go
 * in calls of at most `maxSpecChars` characters (§37.9), a rename's two names in the same call. Null when the hunks were
 * not read: over the limits, or a git call failed. Never throws.
 */
export async function mechanicalPaths(cp: GitCheckpoint, a: string, b: string, files: readonly Candidate[], maxSpecChars = 16_000): Promise<Map<string, Exclude<FileMechanical, "generated">> | null> {
  const out = new Map<string, Exclude<FileMechanical, "generated">>();
  const candidates = files.filter((f) => f.status !== "D" && !f.isBinary && f.added + f.deleted > 0);
  if (candidates.length === 0) return out;
  if (candidates.length > MECHANICAL_MAX_FILES) return null;
  if (candidates.reduce((n, f) => n + f.added + f.deleted, 0) > MECHANICAL_MAX_LINES) return null;
  const calls: { specs: string[]; files: Candidate[] }[] = [];
  let cur: { specs: string[]; files: Candidate[] } = { specs: [], files: [] };
  let size = 0;
  for (const f of candidates) {
    const specs = [...new Set(f.oldPath && f.oldPath !== f.path ? [f.path, f.oldPath] : [f.path])].map((p) => `:(literal)${p}`);
    const len = specs.reduce((n, s) => n + s.length + 1, 0);
    if (cur.files.length > 0 && size + len > maxSpecChars) {
      calls.push(cur);
      cur = { specs: [], files: [] };
      size = 0;
    }
    cur.specs.push(...specs);
    cur.files.push(f);
    size += len;
  }
  calls.push(cur);
  const hunks = new Map<string, ClassLine[][]>();
  let lines = 0;
  try {
    for (const call of calls) {
      const r = await cp.git(["-c", "core.quotePath=false", "diff-tree", "-r", "-M", "-p", "--no-color", "--no-ext-diff", "--no-textconv", a, b, "--", ...call.specs], { allowFailure: true });
      if (r.status !== 0) return null;
      const text = r.stdout.toString("utf8");
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines++;
      if (lines > MECHANICAL_MAX_LINES) return null;
      for (const [p, hs] of hunksByPath(text)) hunks.set(p, hs);
    }
  } catch {
    return null;
  }
  for (const f of candidates) {
    const hs = hunks.get(f.path);
    const m = hs ? fileMechanicalOf(hs.map((h) => hunkMechanical(h, f.path))) : undefined;
    if (m) out.set(f.path, m);
  }
  return out;
}
