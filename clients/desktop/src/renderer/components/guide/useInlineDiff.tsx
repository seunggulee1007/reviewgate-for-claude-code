/**
 * MARK: guide — docs/PROTOCOL.md §80: ask at the code in the review diff (classic and the terminal chat's drawer, unified
 * and split). The cards of the shown file's inline threads under their line, their hunk's header or the file's header
 * (guide.ts `placeCards`; their lines never folded away), the composer under its spot, and the ways to open it: a line's
 * menu (a selection's first line), a hunk header's "여기에 묻기", a guide block row's "⋯".
 */
import { useEffect, useMemo, type ReactNode } from "react";
import type { DiffHunk, DiffLine, FileDiff, GuideBlock } from "@reviewgate/engine";
import { inlineThreads, placeCards, type PlacedCards } from "../../guide";
import { useGuide } from "../../guideStore";
import { t } from "../../i18n";
import { sameSpot, useInlineAsk, type AskSpot } from "../../inlineAsk";
import { useStore } from "../../store";
import type { LineMenuItem } from "../diff/LineMenu";
import type { MenuItem } from "../Menu";
import { useSideThreads } from "../side/SideAsk";
import { keyId, lineKey, type LineKey } from "../UnifiedDiff";
import type { GuideDiffOptions } from "./useGuideDiff";
import { InlineCards, InlineComposer } from "./InlineAsk";

const NO_CARDS: PlacedCards = { lines: new Map(), hunks: new Map(), file: [], earlier: new Set() };

/** §80.1: the selection in the diff as a spot — its first line and side, its last line on that side, its text (null: none). */
export function selectionSpot(path: string, wholeReview: boolean): AskSpot | null {
  const sel = typeof window !== "undefined" && typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  const range = sel.getRangeAt(0);
  const rowOf = (n: Node | null): HTMLElement | null => {
    const el = n ? (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement) : null;
    return el?.closest<HTMLElement>(".unified .line[data-line]") ?? null;
  };
  const first = rowOf(range.startContainer) ?? rowOf(range.endContainer);
  if (!first) return null;
  const side = first.dataset["side"] === "old" ? "old" : "new";
  if (side === "old" && !wholeReview) return null; // §34.1: an old side names the whole review's lines
  const line = Number(first.dataset["line"]);
  if (!Number.isFinite(line)) return null;
  const end = rowOf(range.endContainer);
  const last = end && end.dataset["side"] === first.dataset["side"] ? Number(end.dataset["line"]) : NaN;
  const code = text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
  return { kind: "line", path, side, line, ...(last > line ? { last } : {}), code };
}

export type InlineDiff = {
  /** UnifiedDiff's `below`: the composer and the cards under a line or a hunk header. */
  below?: (line: DiffLine, key: LineKey | null) => ReactNode;
  /** UnifiedDiff's `top`: the cards about the file (and those whose place is not on screen). */
  top?: ReactNode;
  /** Lines with a card or the open composer: never folded away. */
  pinned: ReadonlySet<string>;
  /** "여기에 묻기" in a line's menu (a selection: its first line). */
  lineItems: (line: DiffLine, selection: string) => LineMenuItem[];
  /** "여기에 묻기" on a hunk header (the whole review only, §34.1). */
  hunkButton?: (hunk: DiffHunk) => ReactNode;
  /** A guide block row's "여기에 묻기" and its composer. */
  guide: GuideDiffOptions;
};

export function useInlineDiff(p: { path: string | undefined; diff: FileDiff; wholeReview: boolean }): InlineDiff {
  const { path, diff, wholeReview } = p;
  const threads = useSideThreads();
  const hidden = useGuide((s) => s.hiddenCards);
  const blob = useStore((s) => (path ? s.state.changedFiles.find((f) => f.path === path)?.blob : undefined));
  const hasProject = useStore((s) => s.state.project !== null);
  const spot = useInlineAsk((s) => (s.spot && s.spot.path === path ? s.spot : null));
  const open = useInlineAsk((s) => s.open);
  // Another file shown: a composer left open on the previous one closes (the question was about code no longer on screen).
  useEffect(() => {
    const s = useInlineAsk.getState();
    if (path && s.spot && s.spot.path !== path) s.close();
  }, [path]);
  // The diff's lines (`side:line`), its hunks with a header row (where a hunk's cards go; which header row is which hunk's),
  // and each hunk's first line (pinned while its header has a card: a folded generated file opens).
  const shape = useMemo(() => {
    const lines = new Set<string>();
    const hunks = new Set<number>();
    const headers = new Map<number, number>();
    const firsts = new Map<number, string>();
    for (const h of diff.hunks) {
      for (const l of h.lines) {
        if (l.kind === "hunkHeader") {
          headers.set(l.id, h.id);
          hunks.add(h.id);
        }
        const k = lineKey(l);
        if (!k) continue;
        lines.add(keyId(k));
        if (!firsts.has(h.id)) firsts.set(h.id, keyId(k));
      }
    }
    return { lines, hunks, headers, firsts };
  }, [diff]);
  const placed = useMemo(() => (path ? placeCards(inlineThreads(threads, path, hidden), { blob, lines: shape.lines, hunks: shape.hunks, wholeReview }) : NO_CARDS), [path, threads, hidden, blob, shape, wholeReview]);
  const spotLine = spot?.kind === "line" ? keyId({ side: spot.side, line: spot.line }) : null;
  const pinned = useMemo(() => {
    const set = new Set(placed.lines.keys());
    if (spotLine) set.add(spotLine);
    for (const id of placed.hunks.keys()) {
      const first = shape.firsts.get(id);
      if (first) set.add(first);
    }
    return set;
  }, [placed, spotLine, shape]);
  if (!path || !hasProject) return { pinned, lineItems: () => [], guide: {} };

  const composerAt = (at: AskSpot) => (spot && sameSpot(spot, at) ? <InlineComposer key="composer" spot={spot} /> : null);
  const below = (line: DiffLine, key: LineKey | null): ReactNode => {
    let cards: ReactNode = null;
    let composer: ReactNode = null;
    if (key) {
      const here = placed.lines.get(keyId(key));
      if (here) cards = <InlineCards key="cards" threads={here} earlier={placed.earlier} />;
      composer = composerAt({ kind: "line", path, side: key.side, line: key.line });
    } else if (line.kind === "hunkHeader") {
      const hunkId = shape.headers.get(line.id);
      if (hunkId === undefined) return null;
      const here = placed.hunks.get(hunkId);
      if (here) cards = <InlineCards key="cards" threads={here} earlier={placed.earlier} />;
      composer = composerAt({ kind: "hunk", path, hunkId });
    }
    return composer || cards ? [composer, cards] : null;
  };
  const top = placed.file.length > 0 ? <InlineCards threads={placed.file} earlier={placed.earlier} /> : undefined;

  const lineItems = (line: DiffLine, selection: string): LineMenuItem[] => {
    const key = lineKey(line);
    if (!key || (key.side === "old" && !wholeReview)) return [];
    const picked = selection.trim() ? selectionSpot(path, wholeReview) : null;
    const at: AskSpot = picked ?? { kind: "line", path, side: key.side, line: key.line, lineText: line.text };
    return [
      {
        label: t("Ask here"),
        title: picked ? t("Ask about the selected lines — the answer opens under the first one") : t("Ask about this line — the answer opens right below"),
        onClick: () => open(at),
        testId: "Ask here",
      },
    ];
  };

  // Only on a hunk with a header row (where its composer and cards are drawn).
  const hunkButton = wholeReview
    ? (h: DiffHunk) =>
        shape.hunks.has(h.id) ? (
          <button
            type="button"
            className="side-ask"
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              open({ kind: "hunk", path, hunkId: h.id });
            }}
            onMouseDown={(e) => e.stopPropagation()}
            title={t("Ask about this part — the answer opens right below")}
            aria-label={t("Ask here")}
            data-testid={`Ask here hunk ${h.id}`}
          >
            <span className="q" aria-hidden="true">↳</span>
            <span className="side-ask-label">{t("Ask here")}</span>
          </button>
        ) : null
    : undefined;

  /** A block: its start line on the new side, its shown new-side lines as the code. */
  const blockSpot = (b: GuideBlock): AskSpot => {
    const code = diff.hunks
      .flatMap((h) => h.lines)
      .filter((l) => l.kind !== "del" && l.kind !== "hunkHeader" && l.newNo !== null && l.newNo >= b.start && l.newNo <= b.end)
      .map((l) => l.text)
      .join("\n");
    return { kind: "block", path, start: b.start, end: b.end, ...(code ? { code } : {}) };
  };
  const guide: GuideDiffOptions = {
    askItems: (b): MenuItem[] => [{ kind: "item", label: t("Ask here"), title: t("Ask about this part — the answer opens right below"), onClick: () => open(blockSpot(b)), testId: `Guide ask ${b.start}` }],
    under: (b) => composerAt({ kind: "block", path, start: b.start, end: b.end }),
  };

  return { below, top, pinned, lineItems, hunkButton, guide };
}
