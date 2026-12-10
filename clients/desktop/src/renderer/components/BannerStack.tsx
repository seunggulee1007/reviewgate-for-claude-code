/**
 * The one banner area above the chat / diff (M16 banner tidy): the error banner, the one-time
 * "review restored" banner, the §19.6 slow-start hint (auto-hides after 8 s; docs/PROTOCOL.md §8) and the commit banner (Changes tab).
 * wave1 desktop-review: the §31–32 gate banners (GateBanners) and a restored banner that stays while the review is stale
 * or brought outside changes with it.
 * polish p-lifecycle (P5-sheets-49): a newer release, in every window (src/main/update.ts); §48 Windows: its install
 * (UpdateBanner.tsx). Sweep 2 f.4: after an update restart a plain restored note rides on the "updated" notice (one banner).
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { UpdateBanner, useUpdateStatus } from "./UpdateBanner";
import { CrashNoticeBanner } from "./CrashNotice"; // MARK: crash-report
import { restoredNotice, staleLines } from "../reviewGate";
import { useStore } from "../store";
import { CommitBanner } from "./diff/CommitBanner";
import { ErrorBanner, StartSlowBanner } from "./ErrorBanner";
import { ExtensionsFallbackBanner } from "./extensions/ExtensionsDialog";
import { TabAttentionBar } from "./TabAttention";
import { GateBanners } from "./GateBanners";
import { StorageBanners } from "./StorageNotices"; // MARK: wave4b w4b-bigturn
import { WindowNotices } from "./WindowNotices"; // r2-review-flow M27: the CLI version, notifications, a workbench's setup

const RESTORED_HIDE_MS = 8000;

/**
 * Sweep 2 f.4: the restored note is a plain one (not sticky: nothing came in meanwhile, the review is not old) — it can ride
 * on another banner's line instead of a row of its own.
 */
function usePlainRestored(): boolean {
  const restored = useStore((s) => s.state.gate.restored);
  const { sticky } = restoredNotice(useStore((s) => s.state));
  return restored && !sticky;
}

function RestoredBanner({ folded }: { folded: boolean }) {
  const restored = useStore((s) => s.state.gate.restored);
  // §31.5: changes made while the app was closed came back as outside changes, or the review is stale.
  const { external, stale, sticky } = restoredNotice(useStore((s) => s.state));
  const staleGate = useStore((s) => s.state.gate.stale ?? null);
  const openDialog = useStore((s) => s.openDialog);
  const keepReview = useStore((s) => s.keepReview);
  const revealExternal = useStore((s) => s.revealExternalChanges);
  const [dismissed, setDismissed] = useState(false);
  const wasRestored = useRef(false);

  // A fresh restore (false → true) re-arms the banner; it hides itself after 8 s or on Dismiss — not while it is sticky.
  useEffect(() => {
    if (restored && !wasRestored.current) setDismissed(false);
    wasRestored.current = restored;
    if (!restored || sticky) return;
    const id = setTimeout(() => setDismissed(true), RESTORED_HIDE_MS);
    return () => clearTimeout(id);
  }, [restored, sticky]);

  if (!restored || dismissed || (folded && !sticky)) return null;
  const text = [t("This project's review, as you left it") /* sweep 2 e.4: a project switch is not a "previous session" */, ...(external > 0 ? [t("{0} change(s) came in meanwhile", external)] : []), ...(stale ? [t("This review is old")] : [])].join(" · ");
  // r2-review-flow M29 (§31.5): the stale review's reasons on hover — the banner is where it is decided, never a dialog.
  const why = staleGate ? [text, ...staleLines(staleGate), "", t("Clean up empties the review list and leaves every file on disk as it is; Keep reviewing goes on with it — so does your next message.")].join("\n") : text;
  return (
    <div className={`banner ${sticky ? "orange" : "blue"}`} role="status" data-testid="Restored banner">
      <span className="grow truncate" title={why}>{text}</span>
      {stale && (
        <button type="button" className="small" onClick={() => openDialog({ kind: "finishReview" })} title={t("Empty the review list without touching any file")} data-testid="Restored clean up">
          {t("Clean up…")}
        </button>
      )}
      {stale && (
        <button type="button" className="small primary" onClick={() => void keepReview()} title={t("Keep this review as it is — sending a message keeps it too")} data-testid="Restored keep reviewing">
          {t("Keep reviewing")}
        </button>
      )}
      {!stale && external > 0 && (
        <button type="button" className="small" onClick={revealExternal} data-testid="Restored show outside">
          {t("Show outside changes")}
        </button>
      )}
      <button type="button" className="small" onClick={() => setDismissed(true)} data-testid="Dismiss restored">
        {t("Dismiss")}
      </button>
    </div>
  );
}

export function BannerStack() {
  const changesTab = useStore((s) => s.tab !== "prs" && s.state.project !== null);
  const update = useUpdateStatus();
  const plainRestored = usePlainRestored();
  // Sweep 2 f.4: after an update restart, "업데이트했어요" and "리뷰를 복원했어요" are one banner, not two.
  const fold = changesTab && update?.notice?.kind === "updated" && plainRestored;
  return (
    <div className="banner-stack" data-testid="Banner stack">
      <UpdateBanner status={update} also={fold ? t("Review restored") : null} />
      {/* MARK: crash-report — the last run crashed: Send Error / Copy Full Report / Close (in every window, as the update) */}
      <CrashNoticeBanner />
      {/* MARK: wave4b w4b-bigturn — §39.1: a save failed / under 1 GB free (once) */}
      <StorageBanners />
      <ErrorBanner />
      <StartSlowBanner />
      {/* r2-review-flow M27 (§49.2): the new CLI (§36.8), a notification the OS did not show (§39.6) and a new workbench's
          failed setup (§36.12, Changes tab) — two or more fold into one "알림 N개" chip */}
      <WindowNotices changesTab={changesTab} />
      <TabAttentionBar />
      {changesTab && <ExtensionsFallbackBanner />}
      {changesTab && <RestoredBanner folded={fold} />}
      {changesTab && <GateBanners />}
      {changesTab && <CommitBanner />}
    </div>
  );
}
