/**
 * The review's "Commit…" button — the Changes list's and, while the file list steps aside, the terminal review drawer's
 * (§57.5, sweep 2 m.4): whether it opens the commit dialog, its tooltip (the reason when it is off) and how many files
 * were accepted. One rule for both, so the drawer's button is the sidebar's.
 */
import type { ReviewState } from "@reviewgate/engine";
import { commitListed } from "./acceptCommit";
import { commitLockReason } from "./commitLock";
import { otherChangesTotal } from "./commitOthers";
import { t } from "./i18n";
import { commitOf } from "./store";

export type CommitEntry = { canOpen: boolean; help: string; accepted: number };

export function commitEntry(state: ReviewState): CommitEntry {
  const commit = commitOf(state);
  const lock = commitLockReason(state);
  // MARK: r2-review-flow — M28: the commit dialog takes pending files too (accepted as the commit goes); §68.5 files outside the review too.
  const canOpen = state.project !== null && lock === null
    && (commit.canCommit || commitListed([], state.changedFiles).length > 0 || otherChangesTotal(state) > 0);
  const accepted = commit.acceptedPaths.length;
  const help = lock ?? (!canOpen ? t("No files to commit") : accepted > 0 ? t("Commit the accepted files (⌘⇧K)") : t("Commit — the files you tick are marked reviewed as they are committed (⌘⇧K)"));
  return { canOpen, help, accepted };
}
