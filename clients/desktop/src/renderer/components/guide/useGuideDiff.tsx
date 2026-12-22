/**
 * MARK: guide — docs/PROTOCOL.md §79.7: the review diff's guide (classic and the terminal chat's drawer, unified and split):
 * the shown file's fresh guide from the detail cache, the known-language rule applied at once, and — while "diff에 해설
 * 보이기" is on — the block rows above their first shown line, a block's notes above the line they name, and the ▲ of
 * each risk line. Nothing without a guide.
 */
import { useMemo, type ReactNode } from "react";
import type { DiffLine, GuideBlock } from "@reviewgate/engine";
import { isKnownFile, placeGuideRows, riskLines, shownBlocks } from "../../guide";
import { useGuide } from "../../guideStore";
import type { MenuItem } from "../Menu";
import { useFileGuide, useGuidePrefs } from "./guideHooks";
import { GuideBlockRow, GuideLineNotesRow } from "./GuideViews";

export type GuideDiffOptions = {
  /** §80: a block row's own "⋯" entries ("여기에 묻기"). */
  askItems?: (block: GuideBlock) => MenuItem[];
  /** §80: what sits right under a block's row (its ask composer). */
  under?: (block: GuideBlock) => ReactNode;
};

/** UnifiedDiff's `above` (the block rows) and `lineMarks` (▲ per risk line) for the shown file; empty without a guide. */
export function useGuideDiff(path: string | undefined, opts: GuideDiffOptions = {}): { above?: (shown: readonly DiffLine[]) => ReadonlyMap<number, ReactNode>; lineMarks?: ReadonlyMap<string, string> } {
  const shown = useGuide((s) => s.showInDiff);
  const prefs = useGuidePrefs();
  const guide = useFileGuide(path);
  const file = guide?.file ?? null;
  const blocks = useMemo(() => (shown && file ? shownBlocks(file, prefs) : []), [shown, file, prefs]);
  const lineMarks = useMemo(() => {
    const marks = new Map<string, string>();
    for (const [line, text] of riskLines(blocks)) marks.set(`new:${line}`, text);
    return marks;
  }, [blocks]);
  if (!path || !guide || blocks.length === 0) return {};
  const head = guide.head;
  const known = head.known === true || isKnownFile(head, prefs); // §79.7: a known language's syntax-only row stays closed
  const above = (lines: readonly DiffLine[]) => {
    const rows = new Map<number, ReactNode>();
    for (const [id, placed] of placeGuideRows(lines, blocks)) {
      rows.set(
        id,
        placed.map((row) => {
          const b = row.block;
          return row.line === undefined ? (
            <GuideBlockRow key={`${b.start}-${b.end}`} path={path} block={b} head={head} known={known} risks={row.risks} syntax={row.syntax} extraItems={opts.askItems?.(b)} after={opts.under?.(b)} />
          ) : (
            <GuideLineNotesRow key={`${b.start}-${b.end}@${row.line}`} path={path} row={row} known={known} />
          );
        }),
      );
    }
    return rows;
  };
  return { above, lineMarks };
}
