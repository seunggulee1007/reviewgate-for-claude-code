// MARK: file-tree — docs/PROTOCOL.md §84: the folder tree (an Explorer at the window's left), one folder's children at a time.
// The files are Go to File's (§65.4): what git lists, read once and kept until the listing may have changed.
import { createHash } from "node:crypto";
import { CommandRefused } from "../errors.js";
import { hasGitComponent, repoRelativeInside } from "../platform/paths.js";
import type { DirEntry } from "../protocol.js";

/** A `dir` reply holds at most this many entries (folders first, so the folders are the last to be cut); the rest: `truncated`. */
export const LIST_DIR_MAX = 5_000;
/**
 * A listing at most this old answers without asking git again (the requests for every open folder come in a burst); an older
 * one is read again, and when it differs — a file made or deleted outside the app — `onChange` says so (`treeVersion`).
 */
export const LIST_DIR_REUSE_MS = 5_000;
/** The tree's `git ls-files` gives up after this long (`list_dir_failed`): a slow disk or a stuck git never holds its lane for minutes. */
export const LIST_DIR_GIT_TIMEOUT_MS = 15_000;

export type DirListing = { path: string; entries: DirEntry[]; truncated: boolean; total: number; treeVersion: number };

/** Each folder's children by name ("" is the root). */
type Tree = Map<string, Map<string, DirEntry["kind"]>>;

/** `hash`: of the files read (a re-read compares it, not the list). */
type Loaded = { tree: Tree; hash: string; at: number; version: number; sorted: Map<string, DirEntry[]> };

/**
 * The folder tree's listing: `git ls-files` (see `parseTreeListing`) read once and kept until `invalidate()` (turn end, refresh,
 * rewind, reject, branch switch, pull — wherever `list_files`' index is dropped) or `LIST_DIR_REUSE_MS` later.
 */
export class FileTree {
  private loaded: Loaded | null = null;
  private loading: Promise<Loaded> | null = null;
  private generation = 0;

  /**
   * `listFiles`: the files, repo-relative; `version`: the engine's `treeVersion` now; `onChange`: a re-read after
   * `LIST_DIR_REUSE_MS` found other files (the engine bumps `treeVersion`, never dropping this listing).
   */
  constructor(
    private readonly listFiles: () => Promise<string[]>,
    private readonly version: () => number,
    private readonly onChange: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  invalidate(): void {
    this.generation += 1;
    this.loaded = null;
    this.loading = null;
  }

  private async load(): Promise<Loaded> {
    const had = this.loaded;
    if (had && this.now() - had.at <= LIST_DIR_REUSE_MS) return had;
    if (this.loading) return this.loading;
    const gen = this.generation;
    const version = this.version();
    const run = this.listFiles().then((files) => {
      const hash = listHash(files);
      if (gen !== this.generation) return { tree: buildTree(files), hash, at: this.now(), version, sorted: new Map() };
      const changed = had !== null && had.hash !== hash;
      if (changed) this.onChange();
      const fresh: Loaded = changed || !had
        ? { tree: buildTree(files), hash, at: this.now(), version: changed ? this.version() : version, sorted: new Map() }
        : { ...had, at: this.now() };
      this.loaded = fresh;
      this.loading = null;
      return fresh;
    });
    this.loading = run;
    run.catch(() => {
      if (this.loading === run) this.loading = null;
    });
    return run;
  }

  /** `dir`'s children, folders first, then by name (natural, case-insensitive); null when the listing has no such folder. */
  async list(dir: string): Promise<DirListing | null> {
    const at = await this.load();
    const kids = at.tree.get(dir);
    if (!kids && dir !== "") return null;
    let entries = at.sorted.get(dir);
    if (!entries) {
      entries = sortEntries(kids ?? new Map());
      at.sorted.set(dir, entries);
    }
    const truncated = entries.length > LIST_DIR_MAX;
    // Copies: the kept entries never leave with a reply.
    return { path: dir, entries: entries.slice(0, LIST_DIR_MAX).map((e) => ({ ...e })), truncated, total: entries.length, treeVersion: at.version };
  }
}

/**
 * `git ls-files --cached --others --exclude-standard --deleted -t --stage -z` → the files the tree shows: tracked and
 * untracked-but-not-ignored ones, without a file deleted from the worktree (`R`), a submodule (mode 160000), a nested
 * repository (an untracked `dir/`), a sparse checkout's file not on disk (`S`) or anything under `.git`.
 */
export function parseTreeListing(out: string): string[] {
  const kept = new Set<string>();
  const gone = new Set<string>();
  for (const rec of out.split("\0")) {
    if (rec.length < 3 || rec[1] !== " ") continue;
    const tag = rec[0];
    let path = rec.slice(2);
    if (tag !== "?") {
      // `<mode> <object> <stage>\t<path>`
      const tab = path.indexOf("\t");
      if (tab < 0) continue;
      const mode = path.slice(0, 6);
      path = path.slice(tab + 1);
      if (tag === "R") {
        gone.add(path);
        continue;
      }
      if (tag === "S" || mode === "160000") continue;
    } else if (path.endsWith("/")) continue;
    if (/(^|\/)\.git(\/|$)/i.test(path)) continue;
    kept.add(path);
  }
  for (const p of gone) kept.delete(p);
  return [...kept];
}

/**
 * Every folder's children; a folder is there when any listed file is below it. A folder `list_dir` could not be asked for
 * (`treeDirPath` would refuse its path: see `browsableFolder`) is left out with everything in it.
 */
export function buildTree(files: readonly string[]): Tree {
  const tree: Tree = new Map([["", new Map()]]);
  next: for (const f of files) {
    for (let start = 0, slash = f.indexOf("/"); slash >= 0; start = slash + 1, slash = f.indexOf("/", start)) {
      if (!browsableFolder(f.slice(start, slash), start === 0)) continue next;
    }
    let parent = "";
    let start = 0;
    for (;;) {
      const slash = f.indexOf("/", start);
      const name = slash < 0 ? f.slice(start) : f.slice(start, slash);
      if (!name) break;
      let kids = tree.get(parent);
      if (!kids) {
        kids = new Map();
        tree.set(parent, kids);
      }
      if (slash < 0) {
        if (!kids.has(name)) kids.set(name, "file");
        break;
      }
      kids.set(name, "dir");
      parent = f.slice(0, slash);
      start = slash + 1;
    }
  }
  return tree;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Folders first, then natural case-insensitive order (`file2` before `file10`); names equal so are in code-unit order. */
export function sortEntries(kids: ReadonlyMap<string, DirEntry["kind"]>): DirEntry[] {
  const entries = [...kids].map(([name, kind]) => ({ name, kind }));
  entries.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "dir" ? -1 : 1) || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return entries;
}

/**
 * `list_dir`'s `path`: repo-relative, `/` or `\` between names, a trailing `/` ignored; "" (or ".") is the root. Refused
 * `invalid_path` for an absolute path, a `.` / `..` / empty name inside it, or what `project_file` refuses (`.git`, a symlink
 * out of the repository, control characters).
 */
export function treeDirPath(root: string, rel: unknown): string {
  const refuse = () => new CommandRefused(`invalid_path:${String(rel).slice(0, 200)}`, { code: "invalid_path" });
  if (typeof rel !== "string") throw refuse();
  const path = rel.replace(/\\/g, "/").replace(/\/+$/, "");
  if (path === "" || path === ".") return "";
  if (path.split("/").some((c) => c === "" || c === "." || c === "..") || repoRelativeInside(root, path) === null) throw refuse();
  return path;
}

/**
 * Whether a folder named `name` can be listed: `treeDirPath` refuses a `\` (read as `/`), control characters, a name of
 * whitespace only, a drive-like first name (`C:x`) and a name the host takes for `.git` (`git~1` on Windows).
 */
function browsableFolder(name: string, first: boolean): boolean {
  return !/[\\\0-\x1f]/.test(name) && name.trim() !== "" && !(first && /^[A-Za-z]:/.test(name)) && !hasGitComponent(name);
}

function listHash(files: readonly string[]): string {
  const h = createHash("sha1");
  for (const f of files) h.update(f).update("\0");
  return h.digest("hex");
}
