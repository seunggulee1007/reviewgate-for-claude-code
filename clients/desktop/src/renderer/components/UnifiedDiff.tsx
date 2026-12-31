/**
 * Unified hunk list from a `FileDiff` (the fallback for binary / too-large files and the PR diff pane).
 * Every commentable line gets a hover "+" gutter; `extra(line)` renders bubbles / composers under it.
 * MARK: wave2 desktop-diff (docs/PROTOCOL.md §34.7; audit comp-07, comp-18, comp-19, polish-09): the changed words of a
 * paired line (`segments`; a whitespace-only pair dimmed), "줄바꿈" (on by default) or one horizontal scroll for every row,
 * generated files and large diffs folded (diffFold.ts — the DOM of a 20 000-line diff is bounded), "20줄 더 보기" around
 * the hunks (`context`, diffContext.ts), a right-click menu (줄 복사 / 경로:줄 복사, LineMenu.tsx) and "diff에서 찾기"
 * (⌘F while the diff has the focus; folded hits unfold). Code rows are memoized: a state snapshot re-renders the pane,
 * not every row.
 */
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { copyDiffCode, diffSelectionCode } from "../diffSelection"; // §80
import { createPortal } from "react-dom";
import type { DiffHunk, DiffLine, FileDiff, HunkMechanical } from "@reviewgate/engine";
import { t } from "../i18n";
// MARK: wave2 desktop-diff
import { CONTEXT_STEP, contextMatches, contextRow, diffGaps, gapView, revealGap, type ContextState, type Gap } from "../diffContext";
import { NO_FOLDS, expandFold, openGenerated, planFolds, revealLine, type FoldState } from "../diffFold";
import { useDiffPrefs } from "../diffPrefs";
import { segmentParts } from "../diffSegments";
import { MAX_FIND_MATCHES, findInDiff, findTexts } from "../diffTools";
import { findPattern, useFindOptions } from "../findPattern";
import { useRegexSearch } from "../findRegex";
import { stepIndex } from "../transcriptFind";
import { DiffFindBar, DiffToolsRow, FIND_IN_DIFF_EVENT } from "./diff/DiffTools";
import { anchorSide, effectiveLayout, splitMinWidth, splitRows, type DiffLayout } from "../diffSplit"; // §34.11
import { LineMenu, type LineMenuAt, type LineMenuItem } from "./diff/LineMenu";
import "./diff/diffLines.css";
import { isEnter } from "../ime";
import { fileMetaLines } from "../fileMeta"; // MARK: wave4b w4b-files
import { diffLinePrefix } from "../a11yText"; // MARK: wave4d w4d-speed
import "./a11y.css";
import { windowKey } from "../keymap"; // MARK: wave4d w4d-windows
import { isTerminalTarget } from "../terminal/terminalKeys"; // §57.17
import { domTargetAt } from "../nav/domTarget"; // §62
import { navLineMenuItems } from "../nav/navMenu";
import { searchedWord } from "../nav/navModel";
import { newLineNear } from "../diffTools";
import { setBandSlot, useDomBandRow } from "../nav/bandSlot"; // §65.8
import { hunkHeaderParts, hunkLabelParts, readHunkLabel } from "../hunkLabel"; // §81.1
import { revealRow } from "../fileLinks"; // §81.3
import type { RevealMode } from "../nav/navStore";
import { changeRowsShown, domChangeNavigator, registerChangeNavigator } from "../changeNav"; // §81.4

export type LineKey = { side: "old" | "new"; line: number };

export function lineKey(line: DiffLine): LineKey | null {
  if (line.kind === "hunkHeader") return null;
  if (line.kind === "del") return line.oldNo !== null ? { side: "old", line: line.oldNo } : null;
  return line.newNo !== null ? { side: "new", line: line.newNo } : null;
}

export function keyId(k: LineKey): string {
  return `${k.side}:${k.line}`;
}

// MARK: wave2 desktop-diff
/** The file's new side for "20줄 더 보기" (the review pane loads `full_file` on the first click). */
export type DiffContextSource = {
  /** `full_file_content.lines`; null until loaded. */
  lines: readonly string[] | null;
  loading: boolean;
  /** Why no context can be shown (a refusal, a binary / too large file); null when it can. */
  unavailable: string | null;
  load(): void;
};

const NO_CONTEXT: ContextState = {};
type FindState = { open: boolean; query: string; current: number; focusSeq: number };
const FIND_CLOSED: FindState = { open: false, query: "", current: 0, focusSeq: 0 };
/** Hits painted at once (the current one always is). */
const MAX_PAINTED = 600;

/** State that starts over whenever `dep` (the shown diff) changes — folds and revealed context belong to one diff. */
function useStateFor<T>(dep: unknown, initial: T): [T, (f: (cur: T) => T) => void] {
  const [box, setBox] = useState<{ dep: unknown; value: T }>(() => ({ dep, value: initial }));
  const value = box.dep === dep ? box.value : initial;
  const update = useCallback((f: (cur: T) => T) => setBox((b) => ({ dep, value: f(b.dep === dep ? b.value : initial) })), [dep, initial]);
  return [value, update];
}

export function UnifiedDiff(props: {
  diff: FileDiff;
  onAdd?: (line: DiffLine, key: LineKey) => void;
  extra?: (line: DiffLine, key: LineKey | null) => ReactNode;
  highlighted?: Set<string>;
  /** Controls rendered at the right end of each hunk's header row (§17 hunk-level reject). */
  hunkActions?: (hunk: DiffHunk) => ReactNode;
  /** Hunk ids drawn as selected (accent bar on their lines). */
  selectedHunks?: ReadonlySet<number>;
  /** §21: the hover "?" in the gutter — ask a side question about this line. */
  onAsk?: (line: DiffLine, key: LineKey, hunk: DiffHunk) => void;
  /** §21: always-shown controls on each hunk header, left of `hunkActions` ("왜?" + the "side question N" badge). */
  hunkAside?: (hunk: DiffHunk) => ReactNode;
  /** Lines (`keyId`) a side thread is anchored on (accent bar). */
  anchoredLines?: ReadonlySet<string>;
  // MARK: wave2 desktop-diff
  /** Repo-relative path the diff is of (경로:줄 복사). */
  path?: string;
  /** §34.7 `changedFiles[].generated`: the diff starts as one fold. */
  generated?: string;
  /** The engine cut the diff at 20 000 lines: nothing is offered below its last hunk. */
  truncated?: boolean;
  /** "20줄 더 보기" around the hunks (the review pane). */
  context?: DiffContextSource;
  /** The left part of the tools row above the lines (the review pane's hunk-reject bar). */
  toolbar?: ReactNode;
  /** The line menu's "에디터에서 열기" at a line (the review pane: the file is on disk). */
  onOpenLine?: (line: DiffLine) => void;
  /** Which lines take a note through the "+" gutter (default both; "new": not the old side of a §34.1 range). */
  noteSides?: "both" | "new";
  // MARK: wave3 desktop-flow
  /** §36.13: lines (`keyId`) an AI pre-review finding is on — a mark at the row's end; never folded away. */
  markedLines?: ReadonlySet<string>;
  /** The mark's tooltip / accessible name. */
  markTitle?: string;
  /** §36.14: the pane's own entries of a line's right-click menu (the PR diff's "Ask in a side thread"). */
  lineMenuItems?: (line: DiffLine, selection: string) => LineMenuItem[];
  /** MARK: wave4c w4c-review — false: a line shown by "20줄 더 보기" takes no "+" / "?" (the PR diff: GitHub comments need a diff line). */
  revealedActions?: boolean;
  /** §34.11: this layout whatever the choice and the width (unset: the remembered choice, split only where it fits). */
  forceLayout?: DiffLayout;
  /**
   * §62: bring this new-side line into view and mark it (the review's diff after a Go to Definition); §81.3 `mode` — a
   * link's line or the first shown one after it (`near`), or the file's first change (`first`): fileLinks.ts `revealRow`.
   */
  reveal?: { line: number; symbol?: string; seq: number; mode?: RevealMode } | null;
  /** §62: whether the line was in the diff (false: it is not — the caller shows the file instead). */
  onRevealed?: (seq: number, found: boolean) => void;
  // MARK: guide — §79.7 / §80
  /** §79.7: rows right above shown code lines (the guide's block rows) by line id, given the shown lines in order (each hunk from its header). */
  above?: (shown: readonly DiffLine[]) => ReadonlyMap<number, ReactNode>;
  /** §80: rows right under a line (`key` null: a hunk header) — the pane's full width in split (the ask composer, the answer cards). */
  below?: (line: DiffLine, key: LineKey | null) => ReactNode;
  /** §80.2: rows above the first hunk that scroll with the lines (the file's answer cards). */
  top?: ReactNode;
  /** §79.7: lines (`keyId`) with a ▲ in the gutter, its text as the tooltip (the guide's risks). */
  lineMarks?: ReadonlyMap<string, string>;
}) {
  const { diff } = props;
  const wrap = useDiffPrefs((s) => s.wrap);
  // §34.11: split where two columns read — the pane's width is measured (0 until then: unified first, never a split flash).
  const chosenLayout = useDiffPrefs((s) => s.layout);
  const [paneWidth, setPaneWidth] = useState(0);
  const [folds, setFolds] = useStateFor<FoldState>(diff, NO_FOLDS);
  const [revealed, setRevealed] = useStateFor<ContextState>(diff, NO_CONTEXT);
  const [menu, setMenu] = useState<LineMenuAt | null>(null);
  const [find, setFind] = useState<FindState>(FIND_CLOSED);
  const paneRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setPaneWidth(entry?.contentRect.width ?? 0));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [diff.isBinary, diff.hunks.length === 0]); // the pane exists only for a diff with lines
  const bandRow = useDomBandRow(props.path); // §65.8: the peek band hangs under this row
  const splitFits = props.forceLayout ? props.forceLayout === "split" : paneWidth >= splitMinWidth();
  const layout = props.forceLayout ?? effectiveLayout(chosenLayout, paneWidth);
  // Sweep 3.2: split chosen but too narrow — offer to hide the sidebar when that alone makes room (measured on screen).
  const sidebarPx = !splitFits && chosenLayout === "split" && typeof document !== "undefined" ? (document.querySelector<HTMLElement>(".app > .sidebar")?.getBoundingClientRect().width ?? 0) : 0;
  const hideSidebarFits = sidebarPx > 0 && paneWidth > 0 && paneWidth + sidebarPx >= splitMinWidth();

  // Memoized rows get stable callbacks; they read the latest props through this ref.
  const latest = useRef(props);
  latest.current = props;
  const onAdd = useCallback((line: DiffLine, key: LineKey) => latest.current.onAdd?.(line, key), []);
  const onAsk = useCallback((line: DiffLine, key: LineKey) => {
    const p = latest.current;
    const hunk = hunkNear(p.diff, line);
    if (hunk) p.onAsk?.(line, key, hunk);
  }, []);

  // ---- find (⌘F inside the diff)
  const findOptions = useFindOptions((s) => s.diff);
  const findError = useMemo(() => (find.open ? findPattern(find.query, findOptions).error : null), [find.open, find.query, findOptions]);
  // ".*" is searched in a worker (findRegex.ts); the other searches run here.
  const regexFind = find.open && findOptions.regex && findError === null && find.query.trim() !== "";
  const regex = useRegexSearch(regexFind ? diff : null, findTexts, find.query, findOptions);
  const matches = useMemo(() => {
    if (!find.open) return [];
    if (!findOptions.regex) return findInDiff(diff, find.query, findOptions);
    return regex.result?.source === diff ? findInDiff(diff, find.query, findOptions, regex.result.ranges) : [];
  }, [find.open, find.query, findOptions, diff, regex.result]);
  const current = matches.length === 0 ? -1 : Math.min(Math.max(find.current, 0), matches.length - 1);
  const currentMatch = current >= 0 ? matches[current]! : null;
  const openFind = useCallback(() => setFind((f) => ({ ...f, open: true, focusSeq: f.focusSeq + 1 })), []);
  const closeFind = useCallback(() => {
    setFind((f) => ({ ...f, open: false }));
    scrollRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // MARK: wave4d w4d-windows (polish-08): ⌥⌘F / Ctrl+Alt+F — the Mac's "Find in Diff…" — finds in the diff in front
      // (the first one shown) wherever the focus is.
      if (windowKey(e) === "findInDiff") {
        const pane = paneRef.current;
        if (!pane || document.querySelector('[role="dialog"]') || document.querySelector(".unified-pane") !== pane) return;
        e.preventDefault();
        openFind();
        return;
      }
      // The physical key too: with the Korean 2-set layout active the F key can arrive as "ㄹ".
      if (isTerminalTarget(e.target)) return; // §57.17: Ctrl+F in a terminal is the program's
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || (e.key.toLowerCase() !== "f" && e.code !== "KeyF")) return;
      const pane = paneRef.current;
      const active = document.activeElement;
      if (!pane || !active || !pane.contains(active)) return;
      e.preventDefault();
      openFind();
    };
    // The diff header's "⋯ › diff에서 찾기": the diff under the header's pane.
    const onAsk = (e: Event) => {
      const root = (e as CustomEvent<Element | null>).detail;
      if (root && paneRef.current && root.contains(paneRef.current)) openFind();
    };
    // Capture: runs before the chat's own ⌘F (which yields to a handled key).
    document.addEventListener("keydown", onKey, true);
    window.addEventListener(FIND_IN_DIFF_EVENT, onAsk);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener(FIND_IN_DIFF_EVENT, onAsk);
    };
  }, [openFind]);
  // The current hit is never folded away.
  const matchLine = currentMatch?.lineId;
  useEffect(() => {
    if (matchLine === undefined) return;
    setFolds((f) => revealLine(f, diff, matchLine));
  }, [matchLine, diff, setFolds]);

  // ---- §62: a Go to Definition that lands here — the line unfolded, brought to the middle and marked for a moment
  const revealAsk = props.reveal ?? null;
  const pendingReveal = useRef<{ id: number; seq: number; symbol?: string } | null>(null);
  useEffect(() => {
    if (!revealAsk) return;
    const hit = revealRow(diff, revealAsk);
    if (!hit) {
      latest.current.onRevealed?.(revealAsk.seq, false);
      return;
    }
    setFolds((f) => revealLine(f, diff, hit.id));
    pendingReveal.current = { id: hit.id, seq: revealAsk.seq, ...(revealAsk.symbol ? { symbol: revealAsk.symbol } : {}) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealAsk?.seq, diff]);
  useEffect(() => {
    const p = pendingReveal.current;
    const rows = p ? scrollRef.current?.querySelectorAll<HTMLElement>(`.line[data-id="${p.id}"]`) : undefined;
    const row = rows && rows.length > 0 ? rows[rows.length - 1]! : null; // a split row's new side is the last
    if (!p || !row) return;
    pendingReveal.current = null;
    row.scrollIntoView({ block: "center" });
    row.classList.add("rg-nav-target");
    const reg = highlights();
    const text = row.querySelector(".text");
    const word = p.symbol ? searchedWord(p.symbol) : "";
    const at = word && text ? (text.textContent ?? "").indexOf(word) : -1;
    const range = at >= 0 && text ? rangeIn(text, at, at + word.length) : null;
    if (reg && range) reg.set("rg-nav-target", makeHighlight([range]));
    window.setTimeout(() => {
      row.classList.remove("rg-nav-target");
      reg?.delete("rg-nav-target");
    }, 2500);
    latest.current.onRevealed?.(p.seq, true);
  });

  // ---- §81.4: Ctrl+Alt+] / Ctrl+Alt+[ step this list's change blocks (changeNav.ts); a file entered from the one before
  // or after it lands on its first / last block once its rows are drawn
  const changeNav = useMemo(() => domChangeNavigator(() => latest.current.path, () => paneRef.current, () => scrollRef.current?.querySelector(".unified-rows")), []);
  useEffect(() => registerChangeNavigator(changeNav), [changeNav]);
  useEffect(() => changeRowsShown(changeNav), [changeNav, props.path, diff]);

  // ---- "20줄 더 보기"
  const src = props.context;
  const fileLines = src?.lines ?? null;
  const fileFits = useMemo(() => (fileLines ? contextMatches(diff, fileLines) : true), [diff, fileLines]);
  const usable = fileLines !== null && fileFits ? fileLines : null;
  const contextBlocked = src?.unavailable ?? (fileFits ? null : t("The file changed on disk after this diff — its other lines cannot be shown"));
  const gaps = useMemo(
    () => (src && !diff.isBinary ? diffGaps(diff, { fileLines: usable ? usable.length : null, truncated: props.truncated }) : []),
    [src, diff, usable, props.truncated],
  );
  const expand = useCallback(
    (gap: Gap, dir: "up" | "down") => {
      setRevealed((c) => revealGap(c, gap, dir));
      const s = latest.current.context;
      if (s && s.lines === null && !s.loading) s.load();
    },
    [setRevealed],
  );

  // Paint the hits (CSS Custom Highlight API: React's DOM is never touched) and bring the current one into view.
  const scrolledTo = useRef<string>("");
  useEffect(() => {
    const reg = highlights();
    if (!reg) return;
    const root = scrollRef.current;
    if (!find.open || !root || matches.length === 0) {
      reg.delete("rg-diff-find");
      reg.delete("rg-diff-find-current");
      return;
    }
    const rows = new Map<number, Element>();
    root.querySelectorAll<HTMLElement>(".line[data-id]").forEach((el) => rows.set(Number(el.dataset["id"]), el));
    const ranges: Range[] = [];
    let cur: Range | null = null;
    let curRow: Element | null = null;
    matches.forEach((m, i) => {
      if (i !== current && ranges.length >= MAX_PAINTED) return;
      const row = rows.get(m.lineId);
      const text = row?.querySelector(".text");
      const r = text ? rangeIn(text, m.start, m.end) : null;
      if (!r) return;
      if (i === current) {
        cur = r;
        curRow = row ?? null;
      } else ranges.push(r);
    });
    reg.set("rg-diff-find", makeHighlight(ranges));
    if (cur) reg.set("rg-diff-find-current", makeHighlight([cur]));
    else reg.delete("rg-diff-find-current");
    const at = currentMatch ? `${find.query}\u0000${currentMatch.lineId}:${currentMatch.start}` : "";
    if (curRow && at !== scrolledTo.current) {
      scrolledTo.current = at;
      (curRow as HTMLElement).scrollIntoView({ block: "center" });
    }
  });
  useEffect(
    () => () => {
      highlights()?.delete("rg-diff-find");
      highlights()?.delete("rg-diff-find-current");
    },
    [],
  );

  // ---- right-click menu
  const linesById = useRef(new Map<number, DiffLine>());
  const onContextMenu = useCallback((e: ReactMouseEvent) => {
    const target = e.target as Element;
    const row = typeof target.closest === "function" ? target.closest<HTMLElement>(".line[data-id]") : null;
    const line = row ? linesById.current.get(Number(row.dataset["id"])) : undefined;
    if (!line || line.kind === "hunkHeader") return;
    e.preventDefault();
    const sel = window.getSelection();
    // the code only: no guide row, card or note between the lines, no other side in split (diffSelection.ts)
    const selection = sel && !sel.isCollapsed && scrollRef.current?.contains(sel.anchorNode) ? (diffSelectionCode(sel, true) ?? sel.toString()) : "";
    setMenu({ x: e.clientX, y: e.clientY, line, selection, nav: latest.current.path ? domTargetAt(e.clientX, e.clientY) : null });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  /** Ctrl+C over lines copies their code, as "선택 영역 복사" (diffSelection.ts). */
  const onCopy = useCallback((e: ReactClipboardEvent) => copyDiffCode(e, window.getSelection()), []);

  // MARK: wave4b w4b-files — §40.2 (comp-11): a move, a mode change or a binary's sizes say what changed.
  const meta = diff.isBinary || diff.hunks.length === 0 ? fileMetaLines(diff) : [];
  if (diff.isBinary) {
    return (
      <div className="empty" data-testid="Diff binary">
        <h2>{t("Binary file")}</h2>
        {meta.length > 0 ? meta.map((line) => <div key={line}>{line}</div>) : <div>{t("No textual diff is available for this file.")}</div>}
      </div>
    );
  }
  if (diff.hunks.length === 0) {
    return (
      <div className="empty" data-testid={meta.length > 0 ? "Diff meta only" : "Diff empty"}>
        <h2>{meta.length > 0 ? meta[0] : t("No changes")}</h2>
        <div>{meta.length > 1 ? meta.slice(1).join(" · ") : meta.length > 0 ? t("No line of the file changed.") : t("The patch for this file is empty.")}</div>
      </div>
    );
  }

  // A line with a note or a side thread is never folded away (the user's own note must not disappear in a fold).
  const plan = planFolds(diff, props.generated, pinnedLines(diff, props.highlighted, props.anchoredLines, props.markedLines).reduce((f, id) => revealLine(f, diff, id), folds));
  const byId = new Map<number, DiffLine>();
  linesById.current = byId;
  // The rows in display order: code lines (drawn below, one column or two — §34.11) and every other row as it is.
  const rows: RowEntry[] = [];
  /** §79.7: the guide rows among them — in split they sit between a change's pairs, never end its run (diffSplit.ts). */
  const between = new Set<RowEntry>();

  const codeRow = (line: DiffLine, hunk: DiffHunk | null, flags: string, actions?: ReactNode) => {
    byId.set(line.id, line);
    rows.push({ line, hunk, flags, actions });
  };

  /** A code line (`side`: one side of a split row) and, on its anchor side, what sits under it (notes, comments, composer). */
  const drawCode = (entry: CodeEntry, side?: "old" | "new") => {
    const { line, hunk } = entry;
    const key = lineKey(line);
    const id = key ? keyId(key) : null;
    const hl = id && props.highlighted?.has(id) ? " note-line" : "";
    const anchored = id && props.anchoredLines?.has(id) ? " side-anchored" : "";
    const marked = id !== null && props.markedLines?.has(id) === true; // MARK: wave3 desktop-flow — §36.13
    const anchorHere = side === undefined || side === anchorSide(line);
    const risk = id !== null && anchorHere ? (props.lineMarks?.get(id) ?? null) : null; // MARK: guide — §79.7
    return (
      <Fragment key={side ? `${side}-${line.id}` : line.id}>
        <Row
          line={line}
          side={side}
          hunkId={hunk && line.id >= 0 ? hunk.id : null}
          flags={`${hl}${entry.flags}${anchored}${marked && anchorHere ? " prereview-line" : ""}${risk !== null ? " guide-risk-line" : ""}`}
          mark={marked && anchorHere ? (props.markTitle ?? "") : null}
          guide={risk}
          canAdd={props.onAdd !== undefined && (props.noteSides !== "new" || line.kind !== "del") && (props.revealedActions !== false || line.id >= 0)}
          canAsk={props.onAsk !== undefined && (props.revealedActions !== false || line.id >= 0)}
          onAdd={onAdd}
          onAsk={onAsk}
          header={hunk?.header}
          label={line.kind === "hunkHeader" ? hunk?.label : undefined}
          actions={entry.actions}
        />
        {anchorHere && props.extra?.(line, key)}
        {side === undefined && props.below?.(line, key) /* MARK: guide — §80 (a split row's: under the whole row, drawRows) */}
      </Fragment>
    );
  };
  /** §80: what sits under a split row's side, drawn under the whole row (the anchor side's only). */
  const belowSplit = (entry: CodeEntry | null, side: "old" | "new") => {
    if (!entry || !props.below || anchorSide(entry.line) !== side) return null;
    const node = props.below(entry.line, lineKey(entry.line));
    return node ? <Fragment key={`below-${entry.line.id}`}>{node}</Fragment> : null;
  };

  // §65.8: the peek band's slot right under its row (a split row: under both sides), the pane's width wide.
  const band = (ids: (number | undefined)[]) =>
    bandRow !== null && props.path && ids.includes(bandRow) ? <BandSlot key="nav-band" path={props.path} rowId={bandRow} /> : null;
  const drawRows = (): ReactNode[] => {
    const draw = (entry: RowEntry) => (isCode(entry) ? [drawCode(entry), band([entry.line.id])] : entry);
    if (layout !== "split") return rows.flatMap(draw);
    return splitRows(rows, (entry) => (isCode(entry) && entry.line.kind !== "hunkHeader" ? entry.line : null), (entry) => between.has(entry)).flatMap((row) => {
      if (row.kind === "full") return draw(row.row);
      const left = row.left as CodeEntry | null;
      const right = row.right as CodeEntry | null;
      return [
        <div key={`split-${(left ?? right)!.line.id}`} className="split-row">
          <div className="split-side old" aria-hidden={left !== null && left === right ? true : undefined /* an unchanged line is read once, on the right */}>
            {left ? drawCode(left, "old") : <div className="split-pad" />}
          </div>
          <div className="split-side new">{right ? drawCode(right, "new") : <div className="split-pad" />}</div>
        </div>,
        belowSplit(left, "old"),
        belowSplit(right, "new"),
        band([left?.line.id, right?.line.id]),
      ];
    });
  };

  /** A gap's revealed lines around its "20줄 더 보기" row (the lines below the previous hunk, then those above the next). */
  let blockedShown = false;
  const gapRows = (gap: Gap, dirs: ("up" | "down")[], next: DiffHunk | null) => {
    const view = gapView(gap, usable ? revealed[gap.index] : undefined, usable ? usable.length : null);
    const near = next ?? diff.hunks[diff.hunks.length - 1] ?? null;
    for (const n of view.down) codeRow(contextRow(usable!, n, gap.oldOffset), near, " context-extra");
    if (view.hidden !== 0) {
      const reason = contextBlocked;
      rows.push(
        <ExpanderRow
          key={`gap-${gap.index}`}
          gap={gap}
          dirs={dirs}
          hidden={view.hidden}
          loading={src?.loading === true}
          blocked={reason}
          showReason={reason !== null && !blockedShown}
          onExpand={expand}
        />,
      );
      if (reason) blockedShown = true;
    }
    for (const n of view.up) codeRow(contextRow(usable!, n, gap.oldOffset), near, " context-extra");
  };

  if (props.top) rows.push(<Fragment key="top">{props.top}</Fragment>); // MARK: guide — §80.2 the file's cards
  if (plan.kind === "generated") {
    rows.push(
      <FoldRow key="generated" label={t("Generated file · +{0} lines · Expand", plan.lines)} title={generatedHelp(plan.generated)} onClick={() => setFolds(openGenerated)} testId="Generated fold" />,
    );
  } else {
    const gapAt = new Map(gaps.map((g) => [g.index, g]));
    // MARK: guide — §79.7: the rows above shown lines (each hunk's shown lines from its header; a fold ends them)
    const over = props.above?.(plan.hunks.flatMap((f) => f.hunk.lines.slice(0, f.shown)));
    plan.hunks.forEach((fold, i) => {
      const h = fold.hunk;
      const prev = i === 0 ? null : plan.hunks[i - 1]!;
      const prevWhole = prev === null || prev.hidden === 0;
      const gap = gapAt.get(i);
      // §81.2: above a hunk after a folded mechanical one, the lines over this hunk can still be shown (not those under the fold)
      if (gap && (prevWhole || prev?.mechanical)) gapRows(gap, prevWhole && prev !== null ? ["down", "up"] : ["up"], h);
      const aside = props.hunkAside?.(h);
      const own = props.hunkActions?.(h);
      const actions =
        aside || own ? (
          <>
            {aside && <span className="hunk-aside">{aside}</span>}
            {own}
          </>
        ) : undefined;
      const sel = props.selectedHunks?.has(h.id) ? " hunk-sel" : "";
      const hasHeader = h.lines.some((l) => l.kind === "hunkHeader");
      if (actions && !hasHeader) {
        rows.push(
          <div key={`head-${h.id}`} className={`line hunk${sel}`}>
            <span className="sr-only">{t("Changed part:")} </span>{/* MARK: wave4d w4d-speed — polish-10 */}
            <HunkHeaderText text={h.header} label={h.label} />
            <span className="hunk-actions">{actions}</span>
          </div>,
        );
      }
      for (let k = 0; k < fold.shown; k++) {
        const line = h.lines[k]!;
        const row = over?.get(line.id);
        if (row) {
          const node = <Fragment key={`above-${line.id}`}>{row}</Fragment>;
          between.add(node);
          rows.push(node);
        }
        codeRow(line, h, sel, line.kind === "hunkHeader" ? actions : undefined);
      }
      if (fold.hidden > 0 && fold.mechanical) {
        // §81.2: only import lines / only whitespace changed — one row under the header; a click opens it for this view
        rows.push(<FoldRow key={`fold-${h.id}`} label={mechanicalFoldLabel(fold.mechanical)} title={mechanicalFoldHelp(fold.mechanical)} onClick={() => setFolds((f) => expandFold(f, fold))} testId={`Mechanical fold ${h.id}`} mechanical />);
      } else if (fold.hidden > 0) {
        rows.push(<FoldRow key={`fold-${h.id}`} label={t("Large diff · {0} lines · Expand", fold.hidden)} onClick={() => setFolds((f) => expandFold(f, fold))} testId={`Large fold ${h.id}`} />);
      }
    });
    const last = plan.hunks[plan.hunks.length - 1];
    const tail = gapAt.get(plan.hunks.length);
    if (tail && last && last.hidden === 0) gapRows(tail, ["down"], null);
  }

  return (
    <div className="unified-pane" ref={paneRef} data-nav-path={props.path /* §62: Ctrl+click a name (src/renderer/nav/domTarget.ts) */}>
      <DiffToolsRow onFind={openFind} layout={{ fits: splitFits, shown: layout, chosen: props.forceLayout ?? chosenLayout, onHideSidebar: hideSidebarFits ? hideSidebar : null }}>{props.toolbar}</DiffToolsRow>
      {find.open && (
        <DiffFindBar
          query={find.query}
          onQuery={(query) => setFind((f) => ({ ...f, query, current: 0 }))}
          options={findOptions}
          onOptions={(options) => {
            useFindOptions.getState().set("diff", options);
            setFind((f) => ({ ...f, current: 0 }));
          }}
          error={findError}
          slow={regex.slow}
          searching={regexFind && !regex.slow && regex.result?.source !== diff}
          count={matches.length}
          current={current}
          capped={matches.length >= MAX_FIND_MATCHES}
          onStep={(dir) => setFind((f) => ({ ...f, current: stepIndex(current, matches.length, dir) }))}
          onClose={closeFind}
          focusSeq={find.focusSeq}
        />
      )}
      <div
        className={`unified scroll ${wrap ? "wrap" : "nowrap"}${layout === "split" ? " split" : ""}`}
        data-testid="Unified diff"
        data-layout={layout}
        ref={scrollRef}
        tabIndex={0}
        onContextMenu={onContextMenu}
        onCopy={onCopy}
      >
        <div className="unified-rows">{drawRows()}</div>
      </div>
      {menu &&
        createPortal(
          <LineMenu
            at={menu}
            path={props.path}
            oldPath={diff.oldPath}
            onClose={closeMenu}
            onOpen={props.onOpenLine}
            // §62: Go to Definition / Find References on the name under the pointer, Open in IDE at the line (its new side)
            items={[...navLineMenuItems(menu.nav ?? null, menu, props.path ? { path: props.path, line: newLineNear(diff, menu.line) ?? 1 } : null), ...(props.lineMenuItems?.(menu.line, menu.selection) ?? [])]}
          />,
          document.body,
        )}
    </div>
  );
}

// MARK: wave2 desktop-diff — rows

/** Sweep 3.2: "사이드바 숨기고 나란히 보기" — the store is loaded on demand (this view is rendered store-free in node tests). */
function hideSidebar(): void {
  void import("../store").then(({ useStore }) => {
    if (useStore.getState().sidebarVisible) useStore.getState().toggleSidebar();
  });
}

/** §65.8: where the peek band goes (NavViews.tsx portals it in); sticky at the left, the diff's width (nav.css). */
function BandSlot(props: { path: string; rowId: number }) {
  const { path, rowId } = props;
  const ref = useCallback((el: HTMLDivElement | null) => setBandSlot(el, { kind: "dom", path, rowId }), [path, rowId]);
  return <div ref={ref} className="nav-band-slot" data-testid="Peek band slot" />;
}

/** A code line of the list before it is drawn (one column, or a side of a split row — §34.11); other rows are drawn already. */
type CodeEntry = { line: DiffLine; hunk: DiffHunk | null; flags: string; actions?: ReactNode };
type RowEntry = CodeEntry | ReactNode;

function isCode(entry: RowEntry): entry is CodeEntry {
  return typeof entry === "object" && entry !== null && "line" in entry && "flags" in entry;
}

type RowProps = {
  line: DiffLine;
  /** §34.11: one side of a split row — that side's line number only. */
  side?: "old" | "new";
  /** The hunk the line belongs to (`data-hunk`); null for a revealed context line. */
  hunkId: number | null;
  /** Extra classes (note-line / hunk-sel / side-anchored / context-extra), each with its leading space. */
  flags: string;
  canAdd: boolean;
  canAsk: boolean;
  onAdd: (line: DiffLine, key: LineKey) => void;
  onAsk: (line: DiffLine, key: LineKey) => void;
  /** The hunk's header text (a header row whose own text is empty). */
  header?: string;
  /** §81.1: a header row's declaration (`DiffHunk.label`) — named in place of git's function context. */
  label?: unknown;
  /** Header rows: the hunk's controls at the row's right end. */
  actions?: ReactNode;
  /** MARK: wave3 desktop-flow — §36.13: a pre-review mark at the row's end (its title); null / absent: none. */
  mark?: string | null;
  /** MARK: guide — §79.7: a ▲ in the gutter (the guide's risk on this line, its text); null / absent: none. */
  guide?: string | null;
};

const Row = memo(function Row(p: RowProps) {
  const { line } = p;
  const key = lineKey(line);
  const cls = line.kind === "add" ? "add" : line.kind === "del" ? "del" : line.kind === "hunkHeader" ? "hunk" : "";
  const ws = line.wsOnly === true && (line.kind === "add" || line.kind === "del");
  return (
    <div
      className={`line ${cls}${ws ? " ws-only" : ""}${p.flags}`}
      data-id={line.id}
      data-hunk={p.hunkId ?? undefined}
      data-side={key?.side}
      data-line={key?.line}
      title={ws ? t("Only whitespace changed") : undefined}
    >
      {/* MARK: wave4d w4d-speed — polish-10: read as "추가된 줄 42: …" (the numbers and the sign are not read; the hover gutters are hidden until hovered) */}
      <span className="sr-only">{diffLinePrefix(line)} </span>
      {typeof p.guide === "string" && (
        <span className="guide-line-mark" title={p.guide} aria-label={t("Risk: {0}", p.guide)} data-testid="Guide risk mark">
          ▲
        </span>
      )}
      {p.side !== "new" && <span className="no" aria-hidden="true">{line.oldNo ?? ""}</span>}
      {p.side !== "old" && <span className="no" aria-hidden="true">{line.newNo ?? ""}</span>}
      <span className="gutter-add" onClick={() => key && p.canAdd && p.onAdd(line, key)} title={p.canAdd && key ? t("{0} ({1})", t("Add note"), "⌥⌘N") : undefined}>
        {p.canAdd && key ? "+" : ""}
      </span>
      {p.canAsk && (
        <span
          className="gutter-ask"
          onClick={() => key && p.onAsk(line, key)}
          title={key ? t("Ask why about this line (side question)") : undefined}
          data-testid={key ? `Ask line ${key.side}:${key.line}` : undefined}
        >
          {key ? "?" : ""}
        </span>
      )}
      <span className="sign" aria-hidden="true">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
      {line.kind === "hunkHeader" ? <HunkHeaderText text={line.text || p.header || ""} label={p.label} /> : <LineText line={line} />}
      {ws && <span className="sr-only">, {t("Only whitespace changed")}</span>}
      {line.kind === "hunkHeader" && p.actions && <span className="hunk-actions">{p.actions}</span>}
      {typeof p.mark === "string" && (
        <span className="prereview-mark" title={p.mark || undefined} aria-label={p.mark || undefined} data-testid="Pre-review line mark">
          ✦
        </span>
      )}
    </div>
  );
});

/**
 * §81.1: a hunk header — git's line as before, or with a label its range ("@@ -38,7 +38,9 @@", "+38" where the row is narrow —
 * diffLines.css) and the declaration's name instead of git's context, in pieces that give way container first and the
 * name last (`hunkLabelParts`); git's whole line is the tooltip.
 */
function HunkHeaderText({ text, label: raw }: { text: string; label?: unknown }) {
  const label = readHunkLabel(raw);
  if (!label) return <span className="text">{text}</span>;
  const parts = hunkHeaderParts(text);
  const name = hunkLabelParts(label);
  return (
    <span className="text hunk-head" title={text} data-testid="Hunk label">
      <span className="hunk-range full">{parts.range}</span>
      {parts.short && <span className="hunk-range short">{parts.short}</span>}
      <span className="hunk-label">
        {name.before && <span className="hunk-label-more">{name.before}</span>}
        {name.container && <span className="hunk-label-in">{name.container}</span>}
        <span className="hunk-label-name">{name.name}</span>
        {name.after && <span className="hunk-label-more">{name.after}</span>}
      </span>
    </span>
  );
}

/** The code of a line, its §34.7 changed parts marked (`.seg`). */
function LineText({ line }: { line: DiffLine }) {
  const parts = line.segments ? segmentParts(line.text, line.segments) : null;
  if (!parts || (parts.length === 1 && !parts[0]!.changed)) return <span className="text">{line.text}</span>;
  return (
    <span className="text">
      {parts.map((part, i) => (part.changed ? <span key={i} className="seg">{part.text}</span> : <Fragment key={i}>{part.text}</Fragment>))}
    </span>
  );
}

/** A fold's row; `mechanical`: a §81.2 hunk folded because a reader skips it — no stop for Ctrl+Alt+] / [ (changeNav.ts). */
function FoldRow(props: { label: string; title?: string; onClick: () => void; testId: string; mechanical?: boolean }) {
  return (
    <div className={props.mechanical ? "diff-fold mechanical" : "diff-fold"} data-testid={props.testId}>
      <button type="button" className="plain small" onClick={props.onClick} title={props.title}>
        <span aria-hidden="true">⋯</span> {props.label}
      </button>
    </div>
  );
}

/** "20줄 더 보기" between hunks: ↓ under the previous hunk, ↑ over the next; a gap of at most 20 lines opens whole. */
function ExpanderRow(props: {
  gap: Gap;
  dirs: ("up" | "down")[];
  /** Lines still hidden (null: unknown until the file is loaded). */
  hidden: number | null;
  loading: boolean;
  /** Why it cannot expand (disabled with this reason). */
  blocked: string | null;
  /** The reason is spelled out on the first blocked row only (no repeated notice). */
  showReason: boolean;
  onExpand: (gap: Gap, dir: "up" | "down") => void;
}) {
  const whole = props.hidden !== null && props.hidden <= CONTEXT_STEP && props.dirs.length === 2;
  const dirs = whole ? (["up"] as const) : props.dirs;
  const label = t("Show 20 more lines");
  return (
    <div className="diff-expander" data-testid={`Expand context ${props.gap.index}`}>
      {dirs.map((d) => (
        <button
          key={d}
          type="button"
          className="plain small"
          disabled={props.blocked !== null || props.loading}
          title={props.blocked ?? undefined}
          aria-label={`${label} ${d === "down" ? "↓" : "↑"}`}
          onClick={() => props.onExpand(props.gap, d)}
          data-testid={`Expand context ${props.gap.index} ${d}`}
        >
          <span aria-hidden="true">{whole ? "↕" : d === "down" ? "↓" : "↑"}</span> {label}
        </button>
      ))}
      {props.loading && <span className="spinner" />}
      {props.blocked && props.showReason && <span className="tiny faint truncate">{props.blocked}</span>}
    </div>
  );
}

/** §81.2: the fold row of a mechanical hunk — "import만 바뀜 · 펼치기" / "공백만 바뀜 · 펼치기". */
function mechanicalFoldLabel(kind: HunkMechanical): string {
  return kind === "import" ? t("Imports only · Expand") : t("Whitespace only · Expand");
}

function mechanicalFoldHelp(kind: HunkMechanical): string {
  return kind === "import" ? t("Only import lines changed in this part — click to show them") : t("Only whitespace changed in this part — click to show it");
}

function generatedHelp(kind: string): string | undefined {
  return kind === "lockfile" ? t("Build / dependency configuration or a lockfile") : undefined;
}

/** Ids of the diff lines a note (`highlighted`), a side thread (`anchored`) or a pre-review finding (`marked`) sits on; [] without any (no scan). */
function pinnedLines(diff: FileDiff, highlighted: ReadonlySet<string> | undefined, anchored: ReadonlySet<string> | undefined, marked?: ReadonlySet<string>): number[] {
  if (!highlighted?.size && !anchored?.size && !marked?.size) return [];
  const out: number[] = [];
  for (const h of diff.hunks) {
    for (const l of h.lines) {
      const k = lineKey(l);
      if (!k) continue;
      const id = keyId(k);
      if (highlighted?.has(id) || anchored?.has(id) || marked?.has(id)) out.push(l.id);
    }
  }
  return out;
}

/** The hunk a line is in (a revealed context line: the hunk right after it, else the last one). */
function hunkNear(diff: FileDiff, line: DiffLine): DiffHunk | null {
  const own = diff.hunks.find((h) => h.lines.includes(line));
  if (own) return own;
  if (line.newNo !== null) {
    const after = diff.hunks.find((h) => h.lines.some((l) => l.newNo !== null && l.newNo > line.newNo!));
    if (after) return after;
  }
  return diff.hunks[diff.hunks.length - 1] ?? null;
}

// ---- find highlights (the chat's find bar uses the same API under other names)

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
const highlights = (): HighlightRegistry | null => (typeof CSS !== "undefined" && "highlights" in CSS ? (CSS as unknown as { highlights: HighlightRegistry }).highlights : null);
const makeHighlight = (ranges: Range[]): unknown => new (window as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight(...ranges);

/** The DOM range of `[start, end)` of an element's text (its text nodes in order: the line's segment spans included). */
function rangeIn(el: Element, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let from: { node: Node; off: number } | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = n.nodeValue?.length ?? 0;
    if (!from && start < pos + len) from = { node: n, off: start - pos };
    if (from && end <= pos + len) {
      const r = document.createRange();
      r.setStart(from.node, from.off);
      r.setEnd(n, end - pos);
      return r;
    }
    pos += len;
  }
  return null;
}

/** Inline composer under a diff line (notes, PR drafts, replies). */
export function LineComposer(props: { title: string; submitTitle: string; busy?: boolean; onSubmit: (body: string) => void; onCancel: () => void; testId?: string }) {
  return (
    <form
      className="note-composer"
      data-testid={props.testId ?? "Line composer"}
      onSubmit={(e) => {
        e.preventDefault();
        const ta = e.currentTarget.querySelector("textarea")!;
        if (ta.value.trim()) props.onSubmit(ta.value);
      }}
    >
      <span className="caption muted">{props.title}</span>
      <textarea
        autoFocus
        placeholder={props.submitTitle}
        onKeyDown={(e) => {
          if (e.key === "Escape") props.onCancel();
          if (isEnter(e) && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <span className="tiny faint">{t("⌘↩ to {0}", props.submitTitle)}</span>
        <button type="button" className="small" onClick={props.onCancel}>{t("Cancel")}</button>
        <button type="submit" className="primary small" disabled={props.busy}>{props.submitTitle}</button>
      </div>
    </form>
  );
}
