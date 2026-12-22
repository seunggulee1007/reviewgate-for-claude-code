/**
 * §84 on Windows — the folder tree's state, pure: which folders are open, what each one listed (`list_dir`'s `dir` reply),
 * which are loading or failed, the rows on screen with the review's marks, what a key does, what a `treeVersion` change asks
 * again, and when the column steps aside for the review. The store (treeStore.ts) sends the requests; nothing here does.
 *
 * Paths are the engine's: repo-relative with `/`, `""` the root. A folder's child is `dir + "/" + name` (just `name` at the root).
 */
import type { ChangeStatus, DirEntry, DirEvent } from "@reviewgate/engine";

export type DirListing = { entries: DirEntry[]; truncated: boolean; total: number; treeVersion: number };
/** A folder asked for and not answered yet, or refused (`list_dir_failed`, a lost engine): the retry is that folder's only. */
export type FolderLoad = { kind: "loading" } | { kind: "failed"; message: string };

export type TreeState = {
  /** Every folder read, by path ("" the root). A collapsed folder keeps its listing until a refresh drops it. */
  dirs: Record<string, DirListing>;
  /** The open folders (the root is always open and never listed here), in the order they were opened. */
  expanded: string[];
  status: Record<string, FolderLoad>;
  /** The selected row's key (`rowKey`), null: none. */
  selected: string | null;
};

export const ROOT = "";

export function emptyTree(expanded: readonly string[] = []): TreeState {
  return { dirs: {}, expanded: cleanExpanded(expanded), status: {}, selected: null };
}

/** The remembered open folders, kept to plausible paths (a settings file edited by hand, an older format). */
export function cleanExpanded(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const p of list) {
    if (typeof p !== "string" || p === ROOT || p.length > 4096 || p.startsWith("/") || p.split("/").some((part) => part === "" || part === "." || part === "..")) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out.slice(0, 2000);
}

export const childPath = (dir: string, name: string): string => (dir === ROOT ? name : `${dir}/${name}`);

/** The folder holding `path` ("" for a top-level entry), null for the root itself. */
export function parentOf(path: string): string | null {
  if (path === ROOT) return null;
  const i = path.lastIndexOf("/");
  return i < 0 ? ROOT : path.slice(0, i);
}

export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The folders above `path`, outermost first, without the root: `a/b/c.ts` → `a`, `a/b`. */
export function ancestorsOf(path: string): string[] {
  const parts = path.split("/");
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

/** `path` is `folder` or below it. */
export const isUnder = (path: string, folder: string): boolean => folder === ROOT || path === folder || path.startsWith(`${folder}/`);

/** The folder is on screen as open: it and every folder above it are open. */
export function isShownOpen(s: Pick<TreeState, "expanded">, folder: string, open: ReadonlySet<string> = new Set(s.expanded)): boolean {
  if (folder === ROOT) return true;
  return open.has(folder) && ancestorsOf(folder).every((a) => open.has(a));
}

export function setExpanded(s: TreeState, folder: string, on: boolean): TreeState {
  if (folder === ROOT) return s;
  const has = s.expanded.includes(folder);
  if (on === has) return s;
  return { ...s, expanded: on ? [...s.expanded, folder] : s.expanded.filter((p) => p !== folder) };
}

/** Collapses `folder` and every folder below it (the root: the whole tree). */
export function collapseAll(s: TreeState, folder: string = ROOT): TreeState {
  const expanded = s.expanded.filter((p) => !isUnder(p, folder));
  return expanded.length === s.expanded.length ? s : { ...s, expanded };
}

/** Opens every folder above `path` and selects it (the file on screen, §84 "select and reveal"). */
export function reveal(s: TreeState, path: string): TreeState {
  let next = s;
  for (const a of ancestorsOf(path)) next = setExpanded(next, a, true);
  return next.selected === path ? next : { ...next, selected: path };
}

/** Open folders on screen that have no listing and are not asked for or failed: what to send `list_dir` for now. */
export function foldersToLoad(s: TreeState): string[] {
  const open = new Set(s.expanded);
  return [ROOT, ...s.expanded].filter((p) => isShownOpen(s, p, open) && !s.dirs[p] && !s.status[p]);
}

/**
 * §84.2 "the client's part": what a refresh asks again — the root and every open folder on screen, in one go. Open folders
 * hidden under a collapsed one lose their listing instead (they are asked for when they show again).
 */
export function startRefresh(s: TreeState): { state: TreeState; paths: string[] } {
  const open = new Set(s.expanded);
  const paths = [ROOT, ...s.expanded.filter((p) => isShownOpen(s, p, open))];
  const keep = new Set(paths);
  const dirs: Record<string, DirListing> = {};
  for (const [p, d] of Object.entries(s.dirs)) if (keep.has(p)) dirs[p] = d;
  // A failed folder is asked again too: its row goes back to "loading" only where nothing is shown yet.
  const status: Record<string, FolderLoad> = {};
  for (const p of paths) if (!dirs[p]) status[p] = { kind: "loading" };
  return { state: { ...s, dirs, status }, paths };
}

export function markLoading(s: TreeState, paths: readonly string[]): TreeState {
  const status = { ...s.status };
  for (const p of paths) if (!s.dirs[p]) status[p] = { kind: "loading" };
  return { ...s, status };
}

export function applyListing(s: TreeState, reply: Pick<DirEvent, "path" | "entries" | "truncated" | "total" | "treeVersion">, asked: string = reply.path): TreeState {
  const status = { ...s.status };
  delete status[asked];
  return { ...s, dirs: { ...s.dirs, [asked]: { entries: reply.entries, truncated: reply.truncated, total: reply.total, treeVersion: reply.treeVersion } }, status };
}

/** What a refusal of `list_dir` means for the tree. */
export type RefusalEffect = "drop" | "unsupported" | "no_project" | "failed";

export function refusalEffect(code: string): RefusalEffect {
  if (code === "not_a_folder") return "drop";
  if (code === "unknown_command") return "unsupported";
  if (code === "no_project") return "no_project";
  return "failed";
}

/**
 * `not_a_folder`: the folder is gone (deleted, another branch, now ignored). It leaves the tree with everything under it —
 * its listing, its open state, its row in its parent's listing; the selection on it moves to its parent.
 */
export function dropFolder(s: TreeState, folder: string): TreeState {
  if (folder === ROOT) return { ...s, dirs: {}, status: {} };
  const dirs: Record<string, DirListing> = {};
  for (const [p, d] of Object.entries(s.dirs)) if (!isUnder(p, folder)) dirs[p] = d;
  const parent = parentOf(folder) ?? ROOT;
  const above = dirs[parent];
  if (above) {
    const name = nameOf(folder);
    const entries = above.entries.filter((e) => !(e.kind === "dir" && e.name === name));
    if (entries.length !== above.entries.length) dirs[parent] = { ...above, entries, total: Math.max(entries.length, above.total - 1) };
  }
  const status: Record<string, FolderLoad> = {};
  for (const [p, st] of Object.entries(s.status)) if (!isUnder(p, folder)) status[p] = st;
  const selectedGone = s.selected !== null && isUnder(keyPath(s.selected), folder);
  return { dirs, status, expanded: s.expanded.filter((p) => !isUnder(p, folder)), selected: selectedGone ? (parent === ROOT ? null : parent) : s.selected };
}

export function markFailed(s: TreeState, folder: string, message: string): TreeState {
  return { ...s, status: { ...s.status, [folder]: { kind: "failed", message } } };
}

/**
 * The listing was read at another `treeVersion` than the state has now: ask again (once — the store keeps count). Another,
 * never only an older one: a restarted engine starts counting at its start time (§84.2).
 */
export const isStaleListing = (replyVersion: number, stateVersion: number | null | undefined): boolean =>
  typeof stateVersion === "number" && stateVersion !== replyVersion;

/**
 * §84.2 with the engine review's note: `treeVersion` may start again from a low number when the engine restarts, so any
 * difference from the last value seen asks again — not only a higher one. The first value seen asks nothing by itself.
 */
export function versionChanged(last: number | null, now: number | null | undefined): boolean {
  return typeof now === "number" && last !== null && now !== last;
}

// MARK: changed-file marks (§84.2 "Marking changed files", §84.4 "Marks")

export type ChangeMark = { status: ChangeStatus; savedInApp: boolean };
/**
 * A mark per file; per folder the number of marked files under it (a dot, and the number in its tooltip); per folder the
 * names of its deleted files (no longer listed: added under it), so drawing a folder never walks every changed file.
 */
export type ChangeMarks = { files: Map<string, ChangeMark>; folders: Map<string, number>; deletedIn: Map<string, string[]> };

type MarkedFile = { path: string; status: ChangeStatus; state?: string; savedInApp?: boolean; acceptedBase?: { status: ChangeStatus } | null };

/**
 * What of `changedFiles` the marks read, as one string: every engine `state` brings a new array, and the rows are rebuilt
 * only when this changes (a push about the chat or the budget leaves the tree's rows as they are).
 */
export function marksKey(changed: readonly MarkedFile[]): string {
  // a store change that kept the array (a UI flag, the chat) costs one comparison, not a string the size of the review
  if (changed === lastMarked.files) return lastMarked.key;
  let key = "";
  for (const f of changed) key += `${f.path}\u0000${f.status}${f.acceptedBase?.status ?? ""}${f.state === "rejected" ? "x" : ""}${f.savedInApp ? "s" : ""}\n`;
  lastMarked = { files: changed, key };
  return key;
}
let lastMarked: { files: readonly MarkedFile[] | null; key: string } = { files: null, key: "" };

/**
 * `changedFiles` → a mark per file and the folders holding any of them. The letter is the review list's (the change since an
 * accept where there is one, as `badgeStatus`); a rejected file has none — its change was taken back (§84.4).
 */
export function changeMarks(changed: readonly MarkedFile[]): ChangeMarks {
  const files = new Map<string, ChangeMark>();
  const folders = new Map<string, number>();
  const deletedIn = new Map<string, string[]>();
  for (const f of changed) {
    if (f.state === "rejected") continue;
    const status = f.acceptedBase?.status ?? f.status;
    files.set(f.path, { status, savedInApp: f.savedInApp === true });
    for (const a of ancestorsOf(f.path)) folders.set(a, (folders.get(a) ?? 0) + 1);
    if (status === "D") {
      const parent = parentOf(f.path) ?? ROOT;
      const names = deletedIn.get(parent);
      if (names) names.push(nameOf(f.path));
      else deletedIn.set(parent, [nameOf(f.path)]);
    }
  }
  return { files, folders, deletedIn };
}

// MARK: rows

/** Where a row sits among its folder's rows (`aria-posinset` / `aria-setsize`: the column draws only a window of rows). */
type InSet = { pos: number; size: number };

export type TreeRow = InSet &
  (
    | { kind: "dir"; key: string; path: string; name: string; depth: number; expanded: boolean; /** Marked files under it (0: no dot). */ dot: number; load: FolderLoad | null }
    | { kind: "file"; key: string; path: string; name: string; depth: number; mark: ChangeMark | null; deleted: boolean }
    /** A truncated folder's "N more — Go to File" row. */
    | { kind: "more"; key: string; path: string; depth: number; count: number }
    /** An open folder still loading, or its failure with a retry. */
    | { kind: "status"; key: string; path: string; depth: number; load: FolderLoad }
  );

const naturalOrder = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);

/** The key of a row: a file's or folder's path; `more:` / `status:` and the folder's path for the others. */
export const rowKeyOf = (kind: TreeRow["kind"], path: string): string => (kind === "more" ? `more:${path}` : kind === "status" ? `status:${path}` : path);

/** The path a row key names. */
export function keyPath(key: string): string {
  if (key.startsWith("more:")) return key.slice(5);
  if (key.startsWith("status:")) return key.slice(7);
  return key;
}

/** The entries a folder shows: what it listed, and the review's deleted files in it (no longer listed, §84.2), among its files by name. */
function shownEntries(listing: DirListing, folder: string, marks: ChangeMarks): { name: string; kind: "dir" | "file"; deleted: boolean }[] {
  const listed = listing.entries.map((e) => ({ name: e.name, kind: e.kind, deleted: false }));
  const names = new Set(listing.entries.map((e) => e.name));
  const gone: { name: string; kind: "file"; deleted: boolean }[] = [];
  for (const name of marks.deletedIn.get(folder) ?? []) if (!names.has(name)) gone.push({ name, kind: "file", deleted: true });
  if (gone.length === 0) return listed;
  const dirs = listed.filter((e) => e.kind === "dir");
  const files = [...listed.filter((e) => e.kind === "file"), ...gone].sort((a, b) => naturalOrder(a.name, b.name));
  return [...dirs, ...files];
}

/** The rows on screen, top to bottom: every open folder's children under it (depth 0 = the root's). */
export function visibleRows(s: Pick<TreeState, "dirs" | "expanded" | "status">, marks: ChangeMarks): TreeRow[] {
  const rows: TreeRow[] = [];
  const open = new Set(s.expanded);
  const walk = (folder: string, depth: number) => {
    const level: TreeRow[] = [];
    const add = (row: TreeRow) => {
      rows.push(row);
      level.push(row);
    };
    const at = { pos: 0, size: 0 }; // set once the folder's rows are all known
    const listing = s.dirs[folder];
    const load = s.status[folder] ?? null;
    if (folder !== ROOT && load && (!listing || load.kind === "failed")) add({ kind: "status", key: rowKeyOf("status", folder), path: folder, depth, load, ...at });
    if (listing) {
      for (const e of shownEntries(listing, folder, marks)) {
        const path = childPath(folder, e.name);
        if (e.kind === "dir") {
          const expanded = open.has(path);
          add({ kind: "dir", key: path, path, name: e.name, depth, expanded, dot: marks.folders.get(path) ?? 0, load: s.status[path] ?? null, ...at });
          if (expanded) walk(path, depth + 1);
        } else {
          add({ kind: "file", key: path, path, name: e.name, depth, mark: marks.files.get(path) ?? null, deleted: e.deleted, ...at });
        }
      }
      if (listing.truncated && listing.total > listing.entries.length) add({ kind: "more", key: rowKeyOf("more", folder), path: folder, depth, count: listing.total - listing.entries.length, ...at });
    }
    level.forEach((row, i) => {
      row.pos = i + 1;
      row.size = level.length;
    });
  };
  walk(ROOT, 0);
  return rows;
}

// MARK: drawing a window of rows (every row is ROW_HEIGHT px; only those in view, and a few around, are in the DOM)

export const ROW_HEIGHT = 22;
/** Rows drawn above and below the visible ones, so a key or a short scroll never shows a gap. */
export const OVERSCAN = 8;
/** The height assumed before the column is measured (and in a render without layout). */
export const DEFAULT_VIEWPORT = 600;

/** What part of the list is in view: the scroller's scrollTop and its height. */
export type TreeView = { top: number; height: number };

/**
 * The view as `el` is laid out now — its own scrollTop with its height (a height of 0, not laid out yet, keeps the last one).
 * The same object when nothing changed, so a resize that did not change it redraws nothing.
 */
export function measuredView(prev: TreeView, el: { scrollTop: number; clientHeight: number }): TreeView {
  const next = { top: el.scrollTop, height: el.clientHeight || prev.height };
  return next.top === prev.top && next.height === prev.height ? prev : next;
}

/** The rows `[start, end)` to draw for a list of `count` rows scrolled to `scrollTop` in a `viewport` px high view. */
export function rowWindow(count: number, scrollTop: number, viewport: number, rowHeight = ROW_HEIGHT, overscan = OVERSCAN): { start: number; end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const shown = Math.ceil(Math.max(viewport, rowHeight) / rowHeight) + 1;
  const start = Math.max(0, Math.min(count, first) - overscan);
  const end = Math.min(count, first + shown + overscan);
  return { start, end: Math.max(start, end) };
}

/** The scrollTop that brings row `index` into a view (null: it is in view already) — `lead` px above the first row. */
export function scrollToShow(index: number, scrollTop: number, viewport: number, lead = 0, rowHeight = ROW_HEIGHT): number | null {
  const top = lead + index * rowHeight;
  if (top < scrollTop) return top;
  if (top + rowHeight > scrollTop + viewport) return top + rowHeight - viewport;
  return null;
}

// MARK: keyboard (WAI-ARIA tree view: ↑ ↓ PageUp PageDown Home End move, → opens / goes in, ← closes / goes up, Enter acts)

export type TreeKeyAction =
  | { kind: "select"; key: string }
  | { kind: "expand"; path: string }
  | { kind: "collapse"; path: string }
  | { kind: "open"; path: string }
  | { kind: "toggle"; path: string }
  | { kind: "more" }
  | { kind: "retry"; path: string };

/** What `key` does with the row `index` selected (−1: none). null: the key is not the tree's. `page`: the rows PageUp / PageDown move by (a view's height ÷ ROW_HEIGHT). */
export function treeKeyAction(rows: readonly TreeRow[], index: number, key: string, page = 1): TreeKeyAction | null {
  if (rows.length === 0) return null;
  const at = (i: number): TreeKeyAction => ({ kind: "select", key: rows[i]!.key });
  if (index < 0 || index >= rows.length) return key === "ArrowUp" || key === "PageUp" || key === "End" ? at(rows.length - 1) : ["ArrowDown", "PageDown", "Home", "ArrowRight", "ArrowLeft", "Enter", " "].includes(key) ? at(0) : null;
  const row = rows[index]!;
  switch (key) {
    case "ArrowDown":
      return index + 1 < rows.length ? at(index + 1) : null;
    case "ArrowUp":
      return index > 0 ? at(index - 1) : null;
    case "PageDown":
      return index + 1 < rows.length ? at(Math.min(rows.length - 1, index + Math.max(1, page))) : null;
    case "PageUp":
      return index > 0 ? at(Math.max(0, index - Math.max(1, page))) : null;
    case "Home":
      return at(0);
    case "End":
      return at(rows.length - 1);
    case "ArrowRight":
      if (row.kind !== "dir") return null;
      if (!row.expanded) return { kind: "expand", path: row.path };
      return index + 1 < rows.length && rows[index + 1]!.depth > row.depth ? at(index + 1) : null;
    case "ArrowLeft": {
      if (row.kind === "dir" && row.expanded) return { kind: "collapse", path: row.path };
      for (let i = index - 1; i >= 0; i--) if (rows[i]!.kind === "dir" && rows[i]!.depth < row.depth) return at(i);
      return null;
    }
    case "Enter":
    case " ":
      if (row.kind === "dir") return { kind: "toggle", path: row.path };
      if (row.kind === "file") return key === "Enter" && !row.deleted ? { kind: "open", path: row.path } : null;
      if (row.kind === "more") return { kind: "more" };
      return row.load.kind === "failed" ? { kind: "retry", path: row.path } : null;
  }
  return null;
}

// MARK: paths for the clipboard

/** The absolute path of `rel` under `root`, in the platform's spelling (Windows: backslashes). */
export function absolutePathOf(root: string, rel: string, platform: string): string {
  const win = platform === "win32";
  const sep = win ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  const r = win ? rel.replace(/\//g, "\\") : rel;
  const b = win ? base.replace(/\//g, "\\") : base;
  return r ? `${b}${sep}${r}` : b || sep;
}

/** The repo-relative path in the platform's spelling (VS Code's "Copy Relative Path"). */
export const relativePathOf = (rel: string, platform: string): string => (platform === "win32" ? rel.replace(/\//g, "\\") : rel);

// MARK: the column beside the review (§84 "steps aside when space is short")

/** The default and the range of the column's width (px). */
export const TREE_DEFAULT_WIDTH = 220;
export const TREE_MIN_WIDTH = 160;
export const TREE_MAX_WIDTH = 420;
/** The chat column's floor (styles.css `.pane.chat` min-width) and the collapsed diff pane's edge tab. */
export const CHAT_FLOOR = 280;
export const EDGE_TAB = 26;

export const clampTreeWidth = (w: unknown): number =>
  typeof w === "number" && Number.isFinite(w) ? Math.round(Math.min(TREE_MAX_WIDTH, Math.max(TREE_MIN_WIDTH, w))) : TREE_DEFAULT_WIDTH;

/** styles.css `.pane.diff` min-width: clamp(240px, 30vw, 420px). */
export const diffFloorFor = (windowWidth: number): number => Math.min(420, Math.max(240, Math.round(windowWidth * 0.3)));

/**
 * Whether the column would leave the panes too little: beside it, the file list (`sidebar`, 0 when hidden) and the side panel
 * (`others`), the chat needs its floor, and the review pane its own while it is open (else only its edge tab).
 */
export function treeCrowds(p: { window: number; tree: number; sidebar: number; others?: number; reviewOpen: boolean }): boolean {
  const room = p.window - p.tree - p.sidebar - (p.others ?? 0);
  const need = CHAT_FLOOR + (p.reviewOpen ? diffFloorFor(p.window) : EDGE_TAB);
  return room < need;
}

/**
 * The column steps aside by itself while it crowds the panes and comes back when it no longer does — the way the file list
 * steps aside for a terminal chat's review (TerminalSplit.tsx). Shown again by the user meanwhile, it stays (`kept`) until
 * the crowding ends.
 */
export type AutoHide = { hidden: boolean; kept: boolean };

export function nextAutoHide(prev: AutoHide, crowded: boolean): AutoHide {
  if (!crowded) return prev.hidden || prev.kept ? { hidden: false, kept: false } : prev;
  if (prev.kept || prev.hidden) return prev;
  return { hidden: true, kept: false };
}

/** The user's toggle: on screen → hidden (the preference); hidden by the user or stepped aside → shown, and kept while crowded. */
export function toggleWith(visible: boolean, auto: AutoHide): { visible: boolean; auto: AutoHide } {
  if (visible && !auto.hidden) return { visible: false, auto };
  return { visible: true, auto: { hidden: false, kept: true } };
}
