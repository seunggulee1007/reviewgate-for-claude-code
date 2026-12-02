/**
 * Banner above the diff pane after `commit` (docs/M12-COMMIT.md): green "Committed <shortSha> on
 * <branch> · Pushed/Not pushed" with "Create PR…" and — when pushed to a GitHub remote — "Open"
 * (<web>/commit/<sha>); red with "Push now" (→ `push`) when the push failed. Dismissed per `at`.
 * Sweep 2 d.1: when the remote has commits the branch lacks (`push_behind`, or ↓behind on its branch) a push would only
 * fail again — the banner offers Pull (`git_pull {merge: true}`: `git pull --no-rebase`) instead of Push now.
 */
import { useState } from "react";
import type { BranchInfo, LastCommitState } from "@reviewgate/engine";
import { prCreateBlocker } from "../../branchFlow";
import { currentBranch, pullDisabledReason, syncOf } from "../../gitSync";
import { t } from "../../i18n";
import { commitOf, refusalText, useStore } from "../../store";

/** Sweep 2 d.1: the commit's branch is behind its remote — pull before pushing (the banner's Pull replaces Push now). */
export function commitNeedsPull(last: Pick<LastCommitState, "branch" | "pushed" | "pushError">, current: BranchInfo | null): boolean {
  if (last.pushed) return false;
  if (last.pushError?.startsWith("push_behind:")) return true;
  return current !== null && current.name === last.branch && current.behind > 0;
}

export function CommitBanner() {
  const commit = useStore((s) => commitOf(s.state));
  const remoteURL = useStore((s) => s.state.project?.remoteURL ?? null);
  const dismissedAt = useStore((s) => s.dismissedCommitAt);
  const dismiss = useStore((s) => s.dismissCommitBanner);
  const openDialog = useStore((s) => s.openDialog);
  const pushNow = useStore((s) => s.pushNow);
  const gitPull = useStore((s) => s.gitPull);
  const current = useStore((s) => currentBranch(s.state));
  const pullOff = useStore((s) => pullDisabledReason(syncOf(s.state)));
  const pulling = useStore((s) => syncOf(s.state)?.pulling === true);
  const prBlocker = useStore((s) => prCreateBlocker(s.state)); // MARK: a-gitflow — §61: on the default branch a branch comes first
  const [pushing, setPushing] = useState(false);
  const last = commit.lastCommit;
  if (!last || dismissedAt === last.at) return null;

  const web = remoteURL ? githubWebURL(remoteURL) : null;
  const push = async () => {
    setPushing(true);
    await pushNow();
    setPushing(false);
  };

  const needsPull = commitNeedsPull(last, current);
  const pullButton = (
    <button type="button" className="small" disabled={pulling || pullOff !== null} title={pullOff ?? t("Brings in the remote's new commits (git pull --no-rebase) — then push")} onClick={() => void gitPull(false, true)} data-testid="Pull before push">
      {t("Pull")}
    </button>
  );

  if (last.pushError !== null && !last.pushed) {
    return (
      <div className="banner red" data-testid="Commit banner">
        <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
          <span className="caption bold">{t("Committed {0} on {1}", last.shortSha, last.branch ?? t("detached"))} · {t("Not pushed")}</span>
          <span className="tiny truncate" title={last.pushError}>{refusalText(last.pushError)}</span>
        </div>
        {(pushing || pulling) && <span className="spinner" />}
        {needsPull ? pullButton : <button type="button" className="small" disabled={pushing} onClick={() => void push()} data-testid="Push now">{t("Push now")}</button>}
        <button type="button" className="plain small" onClick={dismiss} aria-label={t("Dismiss")} data-testid="Dismiss commit banner">✕</button>
      </div>
    );
  }

  return (
    <div className="banner green" data-testid="Commit banner">
      <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
        <span className="caption bold">
          {t("Committed {0} on {1}", last.shortSha, last.branch ?? t("detached"))} · {last.pushed ? t("Pushed") : t("Not pushed")}
        </span>
        <span className="tiny muted truncate" title={last.message}>{last.message.split("\n")[0]}</span>
      </div>
      {(pushing || pulling) && <span className="spinner" />}
      {!last.pushed && (needsPull ? pullButton : (
        <button type="button" className="small" disabled={pushing} onClick={() => void push()} data-testid="Push now">{t("Push now")}</button>
      ))}
      <button type="button" className="small" disabled={prBlocker !== null} title={prBlocker ?? t("Push this branch and open a pull request (gh pr create)")} onClick={() => openDialog({ kind: "createPR" })} data-testid="Create PR…">{t("Create PR…")}</button>
      {last.pushed && web && (
        <button type="button" className="small" onClick={() => void window.rg.openExternal(`${web}/commit/${last.sha}`)} data-testid="Open commit">{t("Open")}</button>
      )}
      <button type="button" className="plain small" onClick={dismiss} aria-label={t("Dismiss")} data-testid="Dismiss commit banner">✕</button>
    </div>
  );
}

/** `git@github.example.com:org/repo.git` / `https://github.example.com/org/repo(.git)` → web URL; null for non-GitHub remotes. */
export function githubWebURL(remote: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|(?:[^@]+@))([^/:]+)(?::\d+)?[/:]+(.+?)(?:\.git)?\/?$/.exec(remote.trim());
  if (!m) return null;
  const host = m[1]!.toLowerCase();
  if (!/(^|\.)github\./.test(host) && host !== "github.com") return null;
  return `https://${host}/${m[2]}`;
}
