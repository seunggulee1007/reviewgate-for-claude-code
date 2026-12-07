/**
 * §81.4: Ctrl+Alt+] / Ctrl+Alt+[ (Review › Next Change / Previous Change) — the navigator the key steps, and the review's
 * next / previous file of the Changes list as it is shown past a file's ends (changeNav.ts holds the blocks and the views).
 */
import { changeNavigators, landOnChange, neighbourOf, type ChangeDirection, type ChangeNavigator } from "./changeNav";
import { screenOrderOf } from "./reviewRound";
import { useStore } from "./store";

/** The review's own diff shows `path` (not a past round's, a PR's or the live diff): it may hand over to the next file. */
function reviewShows(path: string | undefined): boolean {
  const s = useStore.getState();
  return path !== undefined && path === s.selectedPath && s.historyView === null && s.liveView === null && s.tab !== "prs" && s.state.changedFiles.some((f) => f.path === path);
}

/** The navigator the key steps: the one holding the focus, else the review's diff, else the only one on screen. */
function activeNavigator(panes: readonly ChangeNavigator[]): ChangeNavigator | null {
  const focused = typeof document !== "undefined" ? document.activeElement : null;
  const holding = focused ? panes.find((n) => n.root()?.contains(focused)) : undefined;
  if (holding) return holding;
  return panes.find((n) => reviewShows(n.path())) ?? (panes.length === 1 ? panes[0]! : null);
}

/** The next / previous change; false when there is none that way (no diff on screen, the list's first / last change). */
export function goToChange(dir: ChangeDirection): boolean {
  const n = activeNavigator(changeNavigators());
  if (!n) return false;
  if (n.step(dir)) return true;
  const path = n.path();
  if (!reviewShows(path)) return false;
  const s = useStore.getState();
  const other = neighbourOf(dir, path!, screenOrderOf(s.state, s.riskFirst).map((f) => f.path));
  if (!other) return false;
  landOnChange(other, dir);
  s.selectFile(other);
  return true;
}
