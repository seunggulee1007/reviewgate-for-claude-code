/**
 * MARK: task-changes — docs/PROTOCOL.md §82.4 item 6 on Windows: changes a task start left on the checked-out branch
 * (`state.branches.leftChanges`, the engine's ReviewGate stashes) come back here — a quiet notice in the window's notices bar,
 * "이 브랜치에 두고 간 변경이 있어요 · 되돌리기" (the tooltip: when, and the files). 되돌리기 sends `restore_left_changes`
 * for the newest entry; a refusal (`restore_conflict` — the files in the way) keeps the entry and is said under the notice.
 * Never automatic.
 */
import { useState } from "react";
import type { LeftChanges } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { relativeTime, t } from "../i18n";
import { useStore } from "../store";
import { busyText, leftChangesHelp } from "../taskStartPlan";

/** The entry 되돌리기 puts back: the newest one left on this branch (null: none). */
export const leftChangesOf = (list: readonly LeftChanges[] | undefined): LeftChanges | null => list?.[0] ?? null;

export function LeftChangesNotice() {
  const entry = useStore((s) => leftChangesOf(s.state.branches.leftChanges));
  // The engine's guard (§82.2): it waits while Claude works or a review waits — said before the click, not after it.
  const blocker = useStore((s) => s.state.branches.switchBlocker);
  const waits = blocker && blocker.kind !== "dirtyWorktree" ? busyText(blocker.kind === "pendingReview" ? blocker.count : null) : null;
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<{ stash: string; text: string } | null>(null);
  if (!entry) return null;
  const restore = async () => {
    setBusy(true);
    setWhy(null);
    try {
      await engineRequest({ type: "restore_left_changes", stash: entry.stash });
      await useStore.getState().settle();
    } catch (e) {
      setWhy({ stash: entry.stash, text: refusalMessage(refusalOf(e)) });
    } finally {
      setBusy(false);
    }
  };
  const help = leftChangesHelp(entry, relativeTime);
  const reason = why?.stash === entry.stash ? why.text : null;
  return (
    <div className="banner col left-changes" style={{ alignItems: "stretch", gap: 4 }} role="status" data-testid="Left changes notice">
      <div className="row" style={{ gap: 8 }}>
        <span className="grow truncate" title={help}>{t("Changes were left on this branch")}</span>
        <button type="button" className="small" disabled={busy || waits !== null} title={busy ? t("Putting them back…") : (waits ?? `${t("Puts the changes back on this branch")}\n${help}`)} onClick={() => void restore()} data-testid="Left changes restore">
          {t("Restore")}
        </button>
      </div>
      {reason && <span className="hint error" role="alert" style={{ userSelect: "text" }} data-testid="Left changes reason">{reason}</span>}
    </div>
  );
}
