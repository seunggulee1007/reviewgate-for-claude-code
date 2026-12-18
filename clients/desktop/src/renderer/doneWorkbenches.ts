/**
 * MARK: task-rules — docs/PROTOCOL.md §75.5 on Windows: finished workbenches (`workbench_done_scan` → `workbench_done`) —
 * why each is finished, what would be lost (uncommitted changes, unpushed commits, another window on it), which rows of
 * "끝난 워크벤치 정리" are ticked, and which ones the automatic clean-up may remove. Pure (doneWorkbenches.test.ts).
 */
import { t } from "./i18n";

/** §75.3: one finished workbench (`workbench_done.items`). */
export type WorkbenchDone = {
  path: string;
  branch: string;
  reason: "pr_merged" | "merged" | "gone";
  pr?: number;
  dirty: boolean;
  unpushed: number;
  locked: boolean;
  /** Its HEAD commit at the scan: `workbench_remove {head}` (absent from an engine before it). */
  head?: string;
};

/** The reply's items, kept only when well-formed (an engine may send fields this client does not know). */
export function doneItemsOf(raw: unknown): WorkbenchDone[] {
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: WorkbenchDone[] = [];
  for (const v of items) {
    if (typeof v !== "object" || v === null) continue;
    const r = v as Record<string, unknown>;
    if (typeof r.path !== "string" || !r.path || typeof r.branch !== "string") continue;
    if (r.reason !== "pr_merged" && r.reason !== "merged" && r.reason !== "gone") continue;
    out.push({
      path: r.path,
      branch: r.branch,
      reason: r.reason,
      ...(typeof r.pr === "number" && Number.isInteger(r.pr) && r.pr > 0 ? { pr: r.pr } : {}),
      dirty: r.dirty === true,
      unpushed: typeof r.unpushed === "number" && r.unpushed > 0 ? Math.floor(r.unpushed) : 0,
      locked: r.locked === true,
      ...(typeof r.head === "string" && r.head ? { head: r.head } : {}),
    });
  }
  return out;
}

/** "PR #123 병합됨" / "기준 브랜치에 합쳐졌어요" / "원격 브랜치가 지워졌어요". */
export function doneReasonText(item: Pick<WorkbenchDone, "reason" | "pr">): string {
  switch (item.reason) {
    case "pr_merged":
      return item.pr ? t("PR #{0} merged", item.pr) : t("Merged into the base branch");
    case "merged":
      return t("Merged into the base branch");
    case "gone":
      return t("Remote branch deleted");
  }
}

/** What removing it would lose or hit. */
export function doneWarnings(item: WorkbenchDone): string[] {
  const out: string[] = [];
  if (item.dirty) out.push(t("Has uncommitted changes"));
  if (item.unpushed > 0) out.push(t("{0} commits not pushed", item.unpushed));
  if (item.locked) out.push(t("Open in another window"));
  return out;
}

/** The warnings of `now` (a new scan) that `ticked`, the row the user ticked, did not have; more commits count as new. */
export const newSinceTicked = (ticked: WorkbenchDone, now: WorkbenchDone): string[] =>
  doneWarnings({ ...now, dirty: now.dirty && !ticked.dirty, unpushed: now.unpushed > ticked.unpushed ? now.unpushed : 0, locked: now.locked && !ticked.locked });

/** A locked row (a live session holds it) cannot be ticked — the reason is its tooltip. */
export const doneTickable = (item: WorkbenchDone): boolean => !item.locked;

/** Rows without a warning are ticked; rows with one are not (the user may tick them, unless locked). */
export const doneTickedByDefault = (item: WorkbenchDone): boolean => doneWarnings(item).length === 0;

/** Why a row cannot be ticked (null: it can). */
export const doneTickBlocker = (item: WorkbenchDone): string | null =>
  item.locked ? t("Open in another window — close that window to clean it up") : null;

/** The automatic clean-up removes only rows without any warning that are not this window's own folder. */
export function autoRemovable(item: WorkbenchDone, currentPath: string | null, samePath: (a: string, b: string) => boolean): boolean {
  return doneWarnings(item).length === 0 && !(currentPath !== null && samePath(item.path, currentPath));
}

/** `workbench_remove`'s `force`: a ticked row with a warning (dirty, unpushed) is removed anyway — the user ticked it. */
export const removeForce = (item: WorkbenchDone): boolean => item.dirty || item.unpushed > 0;

/** The "끝남" tag's tooltip on a workbench of the list (null: not finished). */
export function doneTagTitle(items: readonly WorkbenchDone[], path: string, samePath: (a: string, b: string) => boolean): string | null {
  const hit = items.find((i) => samePath(i.path, path));
  return hit ? doneReasonText(hit) : null;
}
