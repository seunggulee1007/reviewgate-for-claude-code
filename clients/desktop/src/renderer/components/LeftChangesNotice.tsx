/**
 * MARK: task-changes — docs/PROTOCOL.md §82.4 item 6 on Windows: changes a task start left on the checked-out branch
 * (`state.branches.leftChanges`, the engine's ReviewGate stashes) come back here — a quiet notice in the window's notices bar,
 * "이 브랜치에 두고 간 변경이 있어요 · 되돌리기" (the tooltip: when, and the files). 되돌리기 sends `restore_left_changes`
 * for the newest entry; a refusal (`restore_conflict` — the files in the way) keeps the entry and is said under the notice.
 * Never automatic. 0.6.1: changes left on a branch that is gone (renamed or deleted, `orphaned`) show when this branch has
 * none — "<name>에 두고 간 변경이 있어요 — 그 브랜치는 이제 없어요" — with 되돌리기 (onto this branch) and 버리기
 * (`drop_left_changes`, after a confirmation), as the Mac. One left on a detached HEAD (`detached`, named after its commit)
 * says "커밋 <sha>에 두고 간 변경이 있어요" instead — no branch was ever there to be gone.
 */
import { useState } from "react";
import type { LeftChanges } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { relativeTime, t } from "../i18n";
import { useStore } from "../store";
import { busyText, leftChangesHelp, leftFileCount } from "../taskStartPlan";
import { ConfirmDialog } from "./dialogs/ConfirmDialog";

/** The entry the notice shows: the newest one left on this branch, else (0.6.1) the newest whose branch is gone (null: none). */
export const leftChangesOf = (list: readonly LeftChanges[] | undefined): LeftChanges | null => list?.find((l) => !l.orphaned) ?? list?.[0] ?? null;

/** What the disabled buttons say while one runs: putting them back, or discarding them (null: nothing runs). */
export const runningText = (busy: "restore" | "drop" | null): string | null =>
  busy === "drop" ? t("Discarding them…") : busy === "restore" ? t("Putting them back…") : null;

/** Where an entry was left, as the sentences around it say it: the branch, or "커밋 <sha>" from a detached HEAD (0.6.1). */
const leftOn = (l: LeftChanges): string => (l.detached ? t("commit {0}", l.branch) : l.branch);

export function LeftChangesNotice() {
  const entry = useStore((s) => leftChangesOf(s.state.branches.leftChanges));
  // The engine's guard (§82.2): it waits while Claude works or a review waits — said before the click, not after it.
  const blocker = useStore((s) => s.state.branches.switchBlocker);
  const waits = blocker && blocker.kind !== "dirtyWorktree" ? busyText(blocker.kind === "pendingReview" ? blocker.count : null) : null;
  // What runs now — 되돌리기 or 버리기: both buttons wait, and say which.
  const [busy, setBusy] = useState<"restore" | "drop" | null>(null);
  const [why, setWhy] = useState<{ stash: string; text: string } | null>(null);
  const [discarding, setDiscarding] = useState<LeftChanges | null>(null);
  if (!entry) return null;
  const send = async (type: "restore_left_changes" | "drop_left_changes", stash: string) => {
    setBusy(type === "drop_left_changes" ? "drop" : "restore");
    setWhy(null);
    try {
      await engineRequest({ type, stash });
      await useStore.getState().settle();
    } catch (e) {
      setWhy({ stash, text: refusalMessage(refusalOf(e)) });
    } finally {
      setBusy(null);
    }
  };
  const help = leftChangesHelp(entry, relativeTime);
  const running = runningText(busy);
  const reason = why?.stash === entry.stash ? why.text : null;
  return (
    <div className="banner col left-changes" style={{ alignItems: "stretch", gap: 4 }} role="status" data-testid="Left changes notice">
      <div className="row" style={{ gap: 8 }}>
        <span className="grow truncate" title={help}>{!entry.orphaned ? t("Changes were left on this branch") : entry.detached ? t("Changes were left at commit {0}", entry.branch) : t("Changes were left on {0} — that branch is gone", entry.branch)}</span>
        <button type="button" className="small" disabled={busy !== null || waits !== null} title={running ?? waits ?? `${t("Puts the changes back on this branch")}\n${help}`} onClick={() => void send("restore_left_changes", entry.stash)} data-testid="Left changes restore">
          {t("Restore")}
        </button>
        {entry.orphaned && (
          <button type="button" className="small" disabled={busy !== null} title={running ?? t("Deletes them — this can't be undone")} onClick={() => setDiscarding(entry)} data-testid="Left changes discard">
            {t("Discard")}
          </button>
        )}
      </div>
      {reason && <span className="hint error" role="alert" style={{ userSelect: "text" }} data-testid="Left changes reason">{reason}</span>}
      {discarding && (
        <ConfirmDialog
          title={t("Discard the Left Changes?")}
          message={leftFileCount(discarding) === null
            ? t("Deletes the changes left on {0}. This can't be undone.", leftOn(discarding))
            : t("Deletes the changes left on {0} ({1} files). This can't be undone.", leftOn(discarding), leftFileCount(discarding)!)}
          confirmLabel={t("Discard")}
          danger
          onConfirm={() => {
            const stash = discarding.stash;
            setDiscarding(null);
            void send("drop_left_changes", stash);
          }}
          onCancel={() => setDiscarding(null)}
          testId="Left changes discard confirm"
        />
      )}
    </div>
  );
}
