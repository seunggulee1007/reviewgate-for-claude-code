/**
 * MARK: guide — docs/PROTOCOL.md §80: ask at the code. Where the composer is open (one at a time: a line or a selection's
 * first line, a hunk header, a guide block row) and what that spot asks — its anchor (`inline: true`, the file's blob when
 * asked, so a later version shows the card folded) and its chips' questions (explainQuestions.ts).
 */
import { create } from "zustand";
import type { SideAnchor } from "@reviewgate/engine";
import { diffSelectionCode } from "./diffSelection";
import { chipQuestion, type AskChip } from "./explainQuestions";

/**
 * A spot asked about. `line`: a diff line (`last`: a selection's last line on that side, `code`: the selection's text,
 * `lineText`: the one line's code); `hunk`: a hunk of the whole review (its header); `block`: a guide block (new-side
 * `start`…`end`, `code`: its shown lines).
 */
export type AskSpot =
  | { kind: "line"; path: string; side: "old" | "new"; line: number; last?: number; code?: string; lineText?: string }
  | { kind: "hunk"; path: string; hunkId: number }
  | { kind: "block"; path: string; start: number; end: number; code?: string };

/** §80.1: the thread's anchor — a block asks at its `start` line on the new side. */
export function spotAnchor(spot: AskSpot, blob: string | undefined): SideAnchor {
  const base: SideAnchor = { path: spot.path, inline: true, ...(blob ? { blob } : {}) };
  if (spot.kind === "hunk") return { ...base, hunkId: spot.hunkId };
  if (spot.kind === "block") return { ...base, line: spot.start, side: "new" };
  return { ...base, line: spot.line, side: spot.side };
}

/** §80.1: a chip's question about the spot (a selection's and a block's code go along; a hunk names the file). */
export function spotQuestion(chip: AskChip, spot: AskSpot): string {
  if (spot.kind === "hunk") return chipQuestion(chip, spot.path, {});
  if (spot.kind === "block") return chipQuestion(chip, spot.path, { line: spot.start, last: spot.end, code: spot.code ?? null });
  return chipQuestion(chip, spot.path, { line: spot.line, last: spot.last ?? null, code: spot.code ?? null, lineText: spot.lineText ?? null });
}

/**
 * §80.1: the selection in a diff as a spot — its first line and side, its last line on that side, its text (null: none, or
 * an old side outside the whole review, §34.1).
 */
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
  if (side === "old" && !wholeReview) return null;
  const line = Number(first.dataset["line"]);
  if (!Number.isFinite(line)) return null;
  const end = rowOf(range.endContainer);
  const last = end && end.dataset["side"] === first.dataset["side"] ? Number(end.dataset["line"]) : NaN;
  const selected = diffSelectionCode(sel) ?? text; // the code only — no guide row, card or other side (diffSelection.ts)
  const code = selected.length > 4000 ? `${selected.slice(0, 4000)}…` : selected;
  return { kind: "line", path, side, line, ...(last > line ? { last } : {}), code };
}

/** The same place on screen (where the composer is drawn). */
export function sameSpot(a: AskSpot | null, b: AskSpot): boolean {
  if (!a || a.path !== b.path || a.kind !== b.kind) return false;
  if (a.kind === "hunk" && b.kind === "hunk") return a.hunkId === b.hunkId;
  if (a.kind === "block" && b.kind === "block") return a.start === b.start && a.end === b.end;
  return a.kind === "line" && b.kind === "line" && a.side === b.side && a.line === b.line;
}

type InlineAskState = {
  /** Where the composer is open (null: nowhere). */
  spot: AskSpot | null;
  open(spot: AskSpot): void;
  close(): void;
};

export const useInlineAsk = create<InlineAskState>((set) => ({
  spot: null,
  open: (spot) => set({ spot }),
  close: () => set({ spot: null }),
}));
