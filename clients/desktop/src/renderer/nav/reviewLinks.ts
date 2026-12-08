/**
 * §81.3 (docs/PROTOCOL.md): links keep your place. A link to a review file — a "↳ 쓰는 코드" / "↰ 쓰는 곳" chip, a
 * turn-summary row, a guide risk (in the same file too: a scroll) — opens its diff at the right line and records Back
 * history first (Alt+← comes back to the line that was at the top of the diff), as Go to Definition does; an Alt+click on
 * a chip only peeks (the hover card, §65.5). Lines and the row a reveal lands on: fileLinks.ts.
 */
import { useStore } from "../store";
import { currentLocation, useNav } from "./navStore";

/** The new-side line at the top of `path`'s diff on screen (the DOM diff's rows) — null when that diff is not shown. */
export function readingLine(path: string): number | null {
  if (typeof document === "undefined" || typeof CSS === "undefined") return null;
  const rows = document.querySelector<HTMLElement>(`.unified-pane[data-nav-path="${CSS.escape(path)}"] .unified`);
  if (!rows) return null;
  const top = rows.getBoundingClientRect().top;
  for (const row of rows.querySelectorAll<HTMLElement>('.line[data-side="new"][data-line]')) {
    if (row.getBoundingClientRect().bottom > top + 1) return Number(row.dataset["line"]) || null;
  }
  return null;
}

/**
 * Opens review file `path` at `at` (a line: it or the first shown after it; "first": its first change), Back recorded.
 * False (nothing opened): `path` is not a file of the review.
 */
export function openReviewLink(path: string, at: number | "first"): boolean {
  const s = useStore.getState();
  if (!s.state.changedFiles.some((f) => f.path === path)) return false;
  const nav = useNav.getState();
  // Back comes back to what was being read, not to the top of that file.
  const reading = s.selectedPath && !nav.file && !s.historyView && s.tab !== "prs" ? readingLine(s.selectedPath) : null;
  if (reading !== null && s.selectedPath) nav.setHere(s.selectedPath, reading);
  nav.openReview(path, at, currentLocation());
  return true;
}

/**
 * A guide risk's line (§79.7): a review file's diff near that line, as every review link (a line the diff does not show
 * lands on the first shown one after it — never the project file view); a path outside the review opens where Go to
 * Definition would open it. Back recorded either way.
 */
export function openLineLink(path: string, line: number): void {
  if (!openReviewLink(path, line)) useNav.getState().openTarget({ path, line, column: 1 }, currentLocation());
}
