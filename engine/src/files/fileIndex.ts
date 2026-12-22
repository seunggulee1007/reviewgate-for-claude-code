import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
import type { FileItem } from "../protocol.js";
import { MINIFIED, VENDOR } from "./navigate.js";
import { humpMatch } from "./symbolIndex.js";

/** `list_files` never returns more than this many items (§23). */
export const LIST_FILES_MAX = 50;
/** Paths kept in the index (files + derived directories); a larger repository is cut (logged by the engine). */
export const FILE_INDEX_MAX_ENTRIES = 200_000;

/** §65.9: git-ignored files `list_files {includeIgnored}` adds, at most (a larger set is cut, breadth first). */
export const IGNORED_FILES_MAX = 20_000;
/** §65.9: of those, from inside `node_modules` folders (walked after every other ignored folder). */
export const IGNORED_NODE_MODULES_MAX = 2_000;
/**
 * §65.9: how long listing the ignored files may take in all — git's `ls-files` (its timeout) and the walk of the ignored
 * folders after it (what is left; then what was found is the list).
 */
export const IGNORED_LIST_BUDGET_MS = 5_000;
/** §65.9: how deep below an ignored folder the walk goes. */
export const IGNORED_DEPTH_MAX = 12;

type Entry = {
  path: string; lower: string; base: string; kind: "file" | "dir";
  /** The basename as written (camel humps, §65). */ name?: string;
  /** §65.9: git ignores it (only in `includeIgnored` searches). */ ignored?: true;
};

/**
 * The repository's file list for @-mentions (§23): `git ls-files --cached --others --exclude-standard` plus every
 * directory above those files, read once and cached until `invalidate()` (turn end, refresh, rewind, branch switch).
 */
export class FileIndex {
  private entries: Entry[] | null = null;
  private loading: Promise<Entry[]> | null = null;
  private ignored: Promise<Entry[]> | null = null;
  private generation = 0;
  truncated = false;

  /** `listIgnored` (§65.9): the git-ignored files, read on the first `includeIgnored` search and kept as `listFiles`' are. */
  constructor(private readonly listFiles: () => Promise<string[]>, private readonly listIgnored?: () => Promise<string[]>) {}

  invalidate(): void {
    this.generation += 1;
    this.entries = null;
    this.loading = null;
    this.ignored = null;
  }

  private loadIgnored(): Promise<Entry[]> {
    if (!this.listIgnored) return Promise.resolve([]);
    if (this.ignored) return this.ignored;
    const gen = this.generation;
    // A failed or timed-out listing is an empty one, kept as a listing is: the project's files are still answered, and a
    // slow git is not asked again on every keystroke.
    const run = this.listIgnored().then(
      (files) => files.map((f) => ({ ...fileEntry(f.replace(/\\/g, "/")), ignored: true as const })),
      (): Entry[] => [],
    );
    if (gen === this.generation) this.ignored = run;
    return run;
  }

  private async load(): Promise<Entry[]> {
    if (this.entries) return this.entries;
    if (this.loading) return this.loading;
    const gen = this.generation;
    const run = this.listFiles().then((files) => {
      const built = buildEntries(files);
      this.truncated = built.truncated;
      if (gen === this.generation) {
        this.entries = built.entries;
        this.loading = null;
      }
      return built.entries;
    });
    this.loading = run;
    run.catch(() => {
      if (this.loading === run) this.loading = null;
    });
    return run;
  }

  /**
   * The best `limit` (≤ 50) matches of `query`; files of the current review (`changed`) rank first; `filesOnly`: no
   * directories (§65); `includeIgnored`: git-ignored files too (§65.9, `ignored: true`).
   */
  async search(query: string, changed: ReadonlySet<string>, limit = LIST_FILES_MAX, filesOnly = false, includeIgnored = false): Promise<FileItem[]> {
    const [entries, ignored] = await Promise.all([this.load(), includeIgnored ? this.loadIgnored() : []]);
    return searchEntries(entries, query, changed, limit, filesOnly, ignored);
  }
}

function fileEntry(path: string, kind: "file" | "dir" = "file"): Entry {
  const slash = path.lastIndexOf("/");
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  return { path, lower: path.toLowerCase(), base: name.toLowerCase(), kind, name };
}

function buildEntries(files: string[]): { entries: Entry[]; truncated: boolean } {
  const seen = new Set<string>();
  const entries: Entry[] = [];
  let truncated = false;
  const add = (path: string, kind: "file" | "dir") => {
    const key = `${kind}:${path}`;
    if (seen.has(key)) return;
    if (entries.length >= FILE_INDEX_MAX_ENTRIES) {
      truncated = true;
      return;
    }
    seen.add(key);
    entries.push(fileEntry(path, kind));
  };
  for (const raw of files) {
    const f = raw.replace(/\\/g, "/");
    if (!f) continue;
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) add(parts.slice(0, i).join("/"), "dir");
    add(f, "file");
  }
  return { entries, truncated };
}

/**
 * Ranks every entry against `query`; exported for tests. `filesOnly` (Go to File, §65): no directories. `ignored` (§65.9):
 * git-ignored files searched with them, 30 below an equal project file.
 */
export function searchEntries(entries: readonly Entry[], query: string, changed: ReadonlySet<string>, limit = LIST_FILES_MAX, filesOnly = false, ignored: readonly Entry[] = []): FileItem[] {
  const cap = Math.max(1, Math.min(LIST_FILES_MAX, Number.isFinite(limit) ? Math.floor(limit) : LIST_FILES_MAX));
  const raw = query.trim().replace(/\\/g, "/").replace(/^@/, "").replace(/\s+/g, "");
  const q = raw.toLowerCase();
  const scored: { e: Entry; score: number }[] = [];
  for (const e of ignored.length > 0 ? [...entries, ...ignored] : entries) {
    if (filesOnly && e.kind === "dir") continue;
    const score = q ? fuzzyScore(q, e, raw) : 0;
    if (score === null) continue;
    const isChanged = e.kind === "file" && changed.has(e.path);
    // Changed files of the current review first; without a query only they and the top-level entries are useful.
    const total = score + (isChanged ? 100_000 : 0) - (e.kind === "dir" ? 25 : 0) - (e.ignored ? 30 : 0) - (q ? 0 : e.path.split("/").length * 10);
    scored.push({ e, score: total });
  }
  scored.sort((a, b) => b.score - a.score || a.e.path.length - b.e.path.length || (a.e.path < b.e.path ? -1 : a.e.path > b.e.path ? 1 : 0));
  return scored.slice(0, cap).map(({ e }) => ({
    path: e.path, kind: e.kind,
    ...(e.kind === "file" && changed.has(e.path) ? { changed: true as const } : {}),
    ...(e.ignored ? { ignored: true as const } : {}),
  }));
}

/**
 * §65.9: the git-ignored files below `root` from `git ls-files --others --ignored --exclude-standard --directory` (`listed`:
 * ignored files as they are — a symlink dropped —, ignored folders ending in `/`): each folder walked breadth first,
 * symlinks neither followed nor listed, nothing named `.git` (a folder, or a submodule's file); `node_modules` folders
 * walked last and for at most `IGNORED_NODE_MODULES_MAX` files; at most `IGNORED_FILES_MAX` files, `IGNORED_DEPTH_MAX`
 * levels and `budgetMs` (a huge folder read only as far as the caps need). Repo-relative, POSIX.
 */
export async function walkIgnored(root: string, listed: readonly string[], budgetMs = IGNORED_LIST_BUDGET_MS): Promise<string[]> {
  const deadline = Date.now() + Math.max(0, budgetMs);
  const late = () => Date.now() >= deadline;
  const files: string[] = [];
  const queue: { dir: string; depth: number }[] = [];
  const later: { dir: string; depth: number }[] = [];
  const isModules = (dir: string) => /(^|\/)node_modules(\/|$)/.test(dir);
  const isGit = (path: string) => /(^|\/)\.git(\/|$)/.test(path);
  const enqueue = (dir: string, depth: number) => {
    if (depth > IGNORED_DEPTH_MAX || isGit(dir)) return;
    (isModules(dir) ? later : queue).push({ dir, depth });
  };
  for (const raw of listed) {
    const p = raw.replace(/\\/g, "/");
    if (!p || isGit(p)) continue;
    if (p.endsWith("/")) enqueue(p.slice(0, -1), 0);
    else if (files.length < IGNORED_FILES_MAX && !late() && (await isPlainFile(join(root, p)))) files.push(p);
  }
  let modules = 0;
  for (const list of [queue, later]) {
    for (let i = 0; i < list.length; i++) {
      if (files.length >= IGNORED_FILES_MAX || late()) return files;
      const { dir, depth } = list[i]!;
      const inModules = list === later;
      if (inModules && modules >= IGNORED_NODE_MODULES_MAX) return files;
      const room = inModules ? Math.min(IGNORED_FILES_MAX - files.length, IGNORED_NODE_MODULES_MAX - modules) : IGNORED_FILES_MAX - files.length;
      const children = await readSome(join(root, dir), room, late);
      if (!children) continue;
      children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const c of children) {
        if (c.name === ".git") continue;
        const path = `${dir}/${c.name}`;
        if (c.isDirectory()) {
          if (depth + 1 > IGNORED_DEPTH_MAX) continue;
          if (!inModules && c.name === "node_modules") later.push({ dir: path, depth: depth + 1 });
          else list.push({ dir: path, depth: depth + 1 });
        } else if (c.isFile()) {
          if (files.length >= IGNORED_FILES_MAX || (inModules && modules >= IGNORED_NODE_MODULES_MAX)) break;
          files.push(path);
          if (inModules) modules++;
        }
      }
    }
  }
  return files;
}

/** A regular file, not a symlink (git lists an ignored symlink as a file; it may point out of the project). */
async function isPlainFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

/** A folder's entries (symlinks report as neither file nor folder), read only as far as `room` files need — a folder's
 * folders come with them, at most as many again — or until `late()`; null when it cannot be read. */
async function readSome(path: string, room: number, late: () => boolean): Promise<{ name: string; isDirectory(): boolean; isFile(): boolean }[] | null> {
  const out: { name: string; isDirectory(): boolean; isFile(): boolean }[] = [];
  let dir;
  try {
    dir = await opendir(path);
  } catch {
    return null;
  }
  try {
    for await (const d of dir) {
      out.push(d);
      if (out.length >= room * 2 || (out.length % 256 === 0 && late())) break;
    }
  } catch {
    // What was read so far is the folder (it went away or stopped being readable).
  }
  return out;
}

/**
 * Subsequence match of `q` (lower case) in the entry, null when the characters do not all appear in order.
 * A match inside the basename beats one spread over the directories; contiguous runs, a prefix of the basename
 * and matches right after `/ . _ -` score higher; long, deep paths slightly lower.
 */
export function fuzzyScore(q: string, e: Pick<Entry, "lower" | "base" | "name">, raw?: string): number | null {
  const inBase = subsequence(q, e.base);
  const inPath = inBase ?? subsequence(q, e.lower);
  if (inPath === null) return null;
  const hay = inBase !== null ? e.base : e.lower;
  let score = inBase !== null ? 1000 : 100;
  if (inBase !== null) {
    const stem = e.base.replace(/\.[^.]*$/, "");
    if (e.base === q || stem === q) score += 800;
    else if (e.base.startsWith(q)) score += 400;
    else if (e.base.includes(q)) score += 250;
  } else if (e.lower.includes(q)) score += 200;
  let prev = -2;
  for (const i of inPath) {
    if (i === prev + 1) score += 6;
    const before = i > 0 ? hay[i - 1] : "/";
    if (before === "/" || before === "." || before === "_" || before === "-") score += 3;
    prev = i;
  }
  // §65: camel humps of the basename's stem (`UsrSvc` → `UserService.java`) +300; vendored / minified files −50.
  if (raw && raw.length >= 2 && !raw.includes("/") && e.name && humpMatch(raw.replace(/\.[^.]*$/, ""), e.name.replace(/\.[^.]*$/, ""))) score += 300;
  if (VENDOR.test(e.lower) || MINIFIED.test(e.lower)) score -= 50;
  score -= e.lower.length * 0.2;
  return score;
}

/** Leftmost positions of `q`'s characters in order within `s`, or null. */
function subsequence(q: string, s: string): number[] | null {
  const pos: number[] = [];
  let j = 0;
  for (let i = 0; i < s.length && j < q.length; i++) {
    if (s[i] === q[j]) {
      pos.push(i);
      j++;
    }
  }
  return j === q.length ? pos : null;
}

/** `@path` the way the CLI expands mentions natively (§23): quoted when the path holds whitespace or a quote. */
export function mentionToken(path: string, kind: "file" | "dir" = "file"): string {
  const p = kind === "dir" && !path.endsWith("/") ? `${path}/` : path;
  return /[\s"]/.test(p) ? `@"${p.replace(/"/g, '\\"')}"` : `@${p}`;
}
