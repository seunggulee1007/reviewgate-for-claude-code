/**
 * §81.4 (docs/PROTOCOL.md): Review › Next Change / Previous Change — Ctrl+Alt+] / Ctrl+Alt+[ (the Mac's ⌥⌘] / ⌥⌘[). The
 * diff on screen goes to the next / previous change block of its file; past its last / first block, to the first / last
 * block of the next / previous file of the Changes list as it is shown (its ends stop, no wrap) — the review's own diff
 * only; a past round's, a PR's or the live diff stay in their file (changeNavCommand.ts).
 *
 * The blocks are the Mac's (Core `DiffChangeNavigation`): a run of added / removed rows with no other row between them (an
 * unchanged line, a hunk header, an expander) — a hunk's removed lines and the added lines after them are one block — and a
 * closed fold of a large diff or a generated file holds changes, so it is one; a folded mechanical hunk (§81.2: only
 * imports / only whitespace) is none — a reader skips it (once opened, its lines are changes as any). The cursor is the
 * block last gone to in that file (none: before the first row — the next block is the first, there is no previous one).
 *
 * Each diff view on screen registers a navigator while it shows a file (components/UnifiedDiff.tsx over its rows,
 * components/diff/MonacoDiffView.tsx over its line changes). Store-free: the DOM diff renders without the store in tests.
 */

export type ChangeDirection = "next" | "previous";

/** One row of a diff list in display order: the key the list scrolls to and whether it shows a change. */
export type ChangeRow = { key: string; isChange: boolean };

/** The index of the first row of each change block. */
export function blockStarts(rows: readonly ChangeRow[]): number[] {
  const out: number[] = [];
  rows.forEach((r, i) => {
    if (r.isChange && (i === 0 || !rows[i - 1]!.isChange)) out.push(i);
  });
  return out;
}

/** The key of the block to go to from `cursor` (the block last gone to); null when there is none that way. */
export function changeTarget(dir: ChangeDirection, cursor: string | null, rows: readonly ChangeRow[]): string | null {
  const starts = blockStarts(rows);
  const at = cursor === null ? -1 : rows.findIndex((r) => r.key === cursor);
  const index = dir === "next" ? starts.find((s) => s > at) : at < 0 ? undefined : [...starts].reverse().find((s) => s < at);
  return index === undefined ? null : rows[index]!.key;
}

/** The block a file is entered at: its first coming from the file before it (`next`), its last from the one after it. */
export function changeEntry(dir: ChangeDirection, rows: readonly ChangeRow[]): string | null {
  const starts = blockStarts(rows);
  const index = dir === "next" ? starts[0] : starts[starts.length - 1];
  return index === undefined ? null : rows[index]!.key;
}

/** The item after / before `current` in `ids` (no wrap); with `current` not in the list, its first / last. */
export function neighbourOf<T>(dir: ChangeDirection, current: T | null, ids: readonly T[]): T | null {
  const index = current === null ? -1 : ids.indexOf(current);
  if (index < 0) return (dir === "next" ? ids[0] : ids[ids.length - 1]) ?? null;
  return ids[dir === "next" ? index + 1 : index - 1] ?? null;
}

// MARK: the rows of a DOM diff (UnifiedDiff's `.unified-rows`)

/** What a row element offers (a DOM element; the tests pass plain objects). */
export type RowElement = {
  classList: { contains(name: string): boolean };
  getAttribute(name: string): string | null;
  querySelector(selector: string): RowElement | null;
};

/**
 * A child of the rows as a change row: a code line or a split row (a change when it shows an added / removed line), a fold
 * (one: it holds changes — but not a folded mechanical hunk, `.mechanical`), an expander (none). What sits under a row —
 * notes, cards, the peek band — is no row (null).
 */
export function changeRowOf(el: RowElement): ChangeRow | null {
  const has = (c: string) => el.classList.contains(c);
  if (has("line")) return { key: `line ${el.getAttribute("data-id") ?? ""}`, isChange: has("add") || has("del") };
  if (has("split-row")) {
    const first = el.querySelector(".line[data-id]");
    return { key: `split ${first?.getAttribute("data-id") ?? ""}`, isChange: el.querySelector(".line.add, .line.del") !== null };
  }
  if (has("diff-fold")) return { key: `fold ${el.getAttribute("data-testid") ?? ""}`, isChange: !has("mechanical") };
  if (has("diff-expander")) return { key: `gap ${el.getAttribute("data-testid") ?? ""}`, isChange: false };
  return null;
}

/** The rows of a DOM diff list with their elements, in display order. */
export function domChangeRows(rows: Element | null | undefined): { row: ChangeRow; el: HTMLElement }[] {
  const out: { row: ChangeRow; el: HTMLElement }[] = [];
  for (const child of rows ? Array.from(rows.children) : []) {
    const row = changeRowOf(child as unknown as RowElement);
    if (row) out.push({ row, el: child as HTMLElement });
  }
  return out;
}

/** Brings a block's row to the middle and marks it for a moment (as a definition's line, §62). */
export function showChangeRow(el: HTMLElement): void {
  el.scrollIntoView({ block: "center" });
  const marked = el.classList.contains("split-row") ? Array.from(el.querySelectorAll<HTMLElement>(".line.add, .line.del")) : [el];
  for (const m of marked) m.classList.add("rg-nav-target");
  window.setTimeout(() => {
    for (const m of marked) m.classList.remove("rg-nav-target");
  }, 1500);
}

/**
 * A DOM diff's navigator over the rows under `rowsOf()` (its `.unified-rows`): the block after / before the last gone to,
 * kept per file (a cursor of another file is none).
 */
export function domChangeNavigator(path: () => string | undefined, root: () => HTMLElement | null, rowsOf: () => Element | null | undefined): ChangeNavigator {
  let cursor: { path: string | undefined; key: string } | null = null;
  const go = (key: string | null, rows: { row: ChangeRow; el: HTMLElement }[]) => {
    const hit = key === null ? undefined : rows.find((r) => r.row.key === key);
    if (!hit) return false;
    cursor = { path: path(), key: hit.row.key };
    showChangeRow(hit.el);
    return true;
  };
  return {
    path,
    root,
    step(dir) {
      const rows = domChangeRows(rowsOf());
      const from = cursor && cursor.path === path() ? cursor.key : null;
      return go(changeTarget(dir, from, rows.map((r) => r.row)), rows);
    },
    enter(dir) {
      const rows = domChangeRows(rowsOf());
      return go(changeEntry(dir, rows.map((r) => r.row)), rows);
    },
  };
}

// MARK: the navigators on screen

export type ChangeNavigator = {
  /** The file the view shows now (undefined: none). */
  path(): string | undefined;
  /** The view's element: the one holding the focus steps. */
  root(): HTMLElement | null;
  /** Goes to the next / previous block from the last gone to; false past the file's last / first one (or with no rows). */
  step(dir: ChangeDirection): boolean;
  /** Enters the file at its first / last block; false while its rows are not there yet. */
  enter(dir: ChangeDirection): boolean;
};

const panes: ChangeNavigator[] = [];
/** How long a file entered past the ends of the one before it waits for its rows (a diff that never comes drops it). */
const LANDING_MS = 10_000;
/** That file and the way it was entered. */
let landing: { path: string; dir: ChangeDirection; at: number } | null = null;

/** The views on screen that can be stepped, the newest last. */
export function changeNavigators(): readonly ChangeNavigator[] {
  return panes;
}

/** A view shows a file: it can be stepped. Returns the unregister. */
export function registerChangeNavigator(n: ChangeNavigator): () => void {
  panes.push(n);
  changeRowsShown(n);
  return () => {
    const i = panes.indexOf(n);
    if (i >= 0) panes.splice(i, 1);
  };
}

/** `path` is about to be entered from the file before it (`next`) or after it: its first / last block once its rows show. */
export function landOnChange(path: string, dir: ChangeDirection, now = Date.now()): void {
  landing = { path, dir, at: now };
}

/** A view's rows changed (another file, its diff arrived): the landing waiting for its file goes to its block. */
export function changeRowsShown(n: ChangeNavigator, now = Date.now()): void {
  const l = landing;
  if (!l) return;
  if (now - l.at > LANDING_MS) {
    landing = null;
    return;
  }
  if (n.path() === l.path && n.enter(l.dir)) landing = null;
}
