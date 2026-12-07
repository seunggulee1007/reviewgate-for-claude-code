/**
 * MARK: guide — docs/PROTOCOL.md §79.7: the review diff's guide (classic and the terminal chat's drawer, unified and split):
 * the shown file's fresh guide from the detail cache, the known-language rule applied at once, and — while "diff에 해설
 * 보이기" is on — the block rows above their first shown line and the ▲ of each risk line. Nothing without a guide.
 */
import { useMemo, type ReactNode } from "react";
import type { DiffLine, GuideBlock, GuideFile, GuideFileHead } from "@reviewgate/engine";
import { freshGuideFile, guideOf, guidePrefsOf, placeGuideRows, riskLines, shownBlocks, shownHead, type GuidePrefs } from "../../guide";
import { useGuide } from "../../guideStore";
import { useStore } from "../../store";
import type { MenuItem } from "../Menu";
import { GuideBlockRow } from "./GuideViews";

/** The settings' known-language rule as it is now. */
export function useGuidePrefs(): GuidePrefs {
  const known = useStore((s) => s.settings?.guideKnownLanguages);
  const detail = useStore((s) => s.settings?.guideKnownDetail);
  return useMemo(() => guidePrefsOf({ guideKnownLanguages: known, guideKnownDetail: detail }), [known, detail]);
}

/** The fresh guide of `path` as shown (null: none, or hidden by "해설 안 함"): its head, and its blocks once they came. */
export function useFileGuide(path: string | null | undefined): { head: GuideFileHead; file: GuideFile | null } | null {
  const guide = useStore((s) => guideOf(s.state.gate));
  const cache = useGuide((s) => s.files);
  const prefs = useGuidePrefs();
  return useMemo(() => {
    if (!path || !guide) return null;
    const head = shownHead(guide.files.find((f) => f.path === path), prefs);
    return head ? { head, file: freshGuideFile(cache, guide, path) } : null;
  }, [path, guide, cache, prefs]);
}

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
  const above = (lines: readonly DiffLine[]) => {
    const rows = new Map<number, ReactNode>();
    for (const [id, placed] of placeGuideRows(lines, blocks)) {
      rows.set(
        id,
        placed.map((b) => <GuideBlockRow key={`${b.start}-${b.end}`} path={path} block={b} head={head} extraItems={opts.askItems?.(b)} after={opts.under?.(b)} />),
      );
    }
    return rows;
  };
  return { above, lineMarks };
}
