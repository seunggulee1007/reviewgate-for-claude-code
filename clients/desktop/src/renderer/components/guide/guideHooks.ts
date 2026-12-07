/**
 * MARK: guide — docs/PROTOCOL.md §79.7: the store reads the guide's screens share — the settings' known-language rule as
 * it is now, and a file's fresh guide as shown (its head from the state, its blocks from the detail cache once they came).
 */
import { useMemo } from "react";
import type { GuideFile, GuideFileHead } from "@reviewgate/engine";
import { freshGuideFile, guideHead, guideOf, guidePrefsOf, shownHead, type GuidePrefs } from "../../guide";
import { useGuide } from "../../guideStore";
import { useStore } from "../../store";

/** The settings' known-language rule as it is now. */
export function useGuidePrefs(): GuidePrefs {
  const known = useStore((s) => s.settings?.guideKnownLanguages);
  const detail = useStore((s) => s.settings?.guideKnownDetail);
  return useMemo(() => guidePrefsOf({ guideKnownLanguages: known, guideKnownDetail: detail }), [known, detail]);
}

/** The fresh guide head of `path` as shown (null: none, or hidden by "해설 안 함") — a list row's read, no blocks. */
export function useGuideHead(path: string): GuideFileHead | null {
  const prefs = useGuidePrefs();
  const head = useStore((s) => guideHead(guideOf(s.state.gate), path));
  return shownHead(head, prefs);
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
