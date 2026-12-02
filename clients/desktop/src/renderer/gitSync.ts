/**
 * MARK: git-sync — docs/PROTOCOL.md §68 on Windows, as the Mac's Core `GitSync.swift` (`GitSyncText`, `GitSyncRules`):
 * Fetch / Pull in the branch menu, the ahead / behind badge on the branch chip, why each is off, the refusals' words and the
 * line a Fetch / Pull leaves under the branch line. The English strings are the Mac's (their Korean comes from its catalogs).
 */
import type { BranchInfo, FetchedEvent, PullBlocker, PulledEvent, RemoteSyncState, ReviewState } from "@reviewgate/engine";
import { t } from "./i18n";

/**
 * What the last Fetch / Pull the user asked for came to. Sweep 4.6: a failed fetch says it in plain words with git's own
 * line kept apart (`detail`, under a disclosure) and offers to try again (`retry`: the same fetch, all remotes or not).
 */
export type GitSyncNotice = { kind: "success" | "info" | "error"; text: string; paths: string[]; detail?: string; retry?: "fetch" | "fetchAll"; code?: string };

/** Git's words for a remote it could not reach (DNS, refused, timed out, offline, TLS). */
const NETWORK_FAILURE = /could not resolve host|unable to access|failed to connect|connection (?:timed out|refused|reset)|network is unreachable|could not read from remote|operation timed out|ssl/i;

/** Sweep 4.6: a refused `git_fetch` — "네트워크에 연결할 수 없어요" when git says so, git's line apart, a retry. */
export function fetchFailedNotice(error: string, all: boolean): GitSyncNotice {
  const raw = error.replace(/^fetch_failed:\s*/, "").trim();
  const text = NETWORK_FAILURE.test(raw) ? t("Can't reach the network — fetch didn't run") : t("Fetch failed");
  return { kind: "error", text, paths: [], ...(raw ? { detail: raw } : {}), retry: all ? "fetchAll" : "fetch" };
}

/**
 * A refused Fetch / Pull: `pull_would_overwrite` with its files counts them in the sentence and leaves the names to a line
 * of their own (`noticeListsPaths`) — never a name wrapped mid-way (the Mac's `GitSyncNotice.refusal`). Sweep 2 d.2:
 * `pull_conflict` (`error` = `pull_conflict:<rebase|merge>`) names the conflicted files the same way. `code` says which
 * way out the notice offers (`noticeOffersTerminal`).
 */
export function refusalNotice(code: string, text: string, paths: readonly string[], error = ""): GitSyncNotice {
  if (code === "pull_conflict" && paths.length > 0) return { kind: "error", text: pullConflictText(error.replace(/^pull_conflict:\s*/, ""), paths), paths: [...paths], code };
  if (code !== "pull_would_overwrite" || paths.length === 0) return { kind: "error", text, paths: [...paths], code };
  return { kind: "error", text: pullOverwriteText(paths), paths: [...paths], code };
}

/**
 * Sweep 2 d.2 — a rebase / merge that stopped on a conflict, undone by the engine: "README.md 파일이 양쪽에서 바뀌어 merge하지
 * 못했어요 — 되돌려서 아무것도 바뀌지 않았어요" (the first file named, unbroken; the rest counted; the Mac's
 * `GitSyncText.conflictNotice`).
 */
export function pullConflictText(operation: string, paths: readonly string[]): string {
  const op = operation === "rebase" ? "rebase" : "merge";
  const first = unbrokenPaths(paths[0] ?? "");
  return paths.length > 1
    ? t("{0} and {1} more files changed on both sides, so the {2} stopped — it was undone and nothing changed", first, paths.length - 1, op)
    : t("{0} changed on both sides, so the {1} stopped — it was undone and nothing changed", first, op);
}

/** Sweep 2 d.4: a pull refused over uncommitted files offers "Commit…" where it says so (the Mac's `offersCommit`). */
export function noticeOffersCommit(n: GitSyncNotice): boolean {
  return n.kind === "error" && n.code === "pull_would_overwrite" && n.paths.length > 0;
}

/** Sweep 2 d.1: a push the remote rejected (`push_behind`) — its way out is a pull. */
export function noticeOffersPull(n: GitSyncNotice): boolean {
  return n.kind === "error" && n.code === "push_behind";
}

/** Sweep 2 d.2: a conflict's way out — the terminal, to merge and resolve it there. */
export function noticeOffersTerminal(n: GitSyncNotice): boolean {
  return n.kind === "error" && n.code === "pull_conflict";
}

/**
 * Sweep 4.7 — one sentence on both platforms: "커밋하지 않은 변경이 덮어써질 수 있어 pull하지 않았어요: README.md 외 N개.
 * 아무것도 바뀌지 않았어요." (the first file named, unbroken; the rest counted).
 */
export function pullOverwriteText(paths: readonly string[]): string {
  const first = unbrokenPaths(paths[0] ?? "");
  return paths.length > 1
    ? t("Didn't pull: it would overwrite uncommitted changes in {0} and {1} more. Nothing changed.", first, paths.length - 1)
    : t("Didn't pull: it would overwrite uncommitted changes in {0}. Nothing changed.", first);
}

/** The files go on a line of their own under the text (a refusal naming them), not only in the tooltip. */
export function noticeListsPaths(n: GitSyncNotice): boolean {
  return n.kind === "error" && n.paths.length > 0;
}

type Syncy = Pick<ReviewState, "branches" | "project" | "changedFiles">;

/** `state.branches.sync`; null from an older engine or in a folder without git (Fetch / Pull hidden). */
export function syncOf(st: Syncy): RemoteSyncState | null {
  if (!st.project || st.project.vcs === "shadow") return null;
  return st.branches.sync ?? null;
}

export function currentBranch(st: Pick<ReviewState, "branches">): BranchInfo | null {
  return st.branches.list.find((b) => b.isCurrent) ?? null;
}

/** git's names of an unfinished operation, kept in English. */
function operationName(raw: string): string {
  return raw === "rebase" || raw === "cherry-pick" || raw === "revert" ? raw : "merge";
}

function blockedText(kind: string): string {
  switch (kind) {
    case "running":
      return t("Claude is working — pull when the turn ends");
    case "busy":
      return t("A fetch or pull is already running");
    case "detached":
      return t("Check out a branch first (HEAD is detached)");
    default:
      return t("Pull is not possible right now");
  }
}

const NO_UPSTREAM = "This branch has no upstream — push it first (git push -u) to pull into it";
const DIVERGED = "This branch and its upstream have diverged — a fast-forward is not possible. Merge or rebase it from the branch menu.";
const REVIEW_BEFORE_REBASE = "Finish the review before rebasing — a rebase rewrites the files under review";

/**
 * A list of paths ("src/cart.ts, README.md") whose names never break across lines: a word joiner (U+2060) after each "/",
 * ".", "-" and "_" inside a path, so a line ends only between two paths — the Mac's `GitSyncText.unbrokenPaths`.
 */
export function unbrokenPaths(list: string): string {
  return list
    .split(", ")
    .map((path) => [...path].map((ch, i, all) => ("/.-_".includes(ch) && i < all.length - 1 ? ch + "⁠" : ch)).join(""))
    .join(", ");
}

/** The §68 refusal codes (`refusalCodeText` asks here first); null for any other code. */
export function gitSyncRefusalText(code: string, detail: string): string | null {
  const d = detail.trim();
  switch (code) {
    case "pull_blocked":
      return blockedText(d);
    case "pull_no_upstream":
      return d ? t("{0} has no upstream — push it first (git push -u) to pull into it", d) : t(NO_UPSTREAM);
    case "pull_in_progress":
      return t("A {0} is in progress — finish or abort it in a terminal, then pull", operationName(d));
    case "pull_diverged": {
      const counts = d.split(",").map((n) => parseInt(n.trim(), 10));
      if (counts.length === 2 && counts.every((n) => Number.isFinite(n))) {
        return t("This branch and its upstream have diverged ({0} local, {1} incoming commits) — a fast-forward is not possible. Merge or rebase it from the branch menu.", counts[0], counts[1]);
      }
      return t(DIVERGED);
    }
    case "pull_would_overwrite":
      return pullOverwriteText(d.split(", ").map((p) => p.trim()).filter((p) => p.length > 0));
    case "pull_rebase_blocked":
      return d === "review" ? t(REVIEW_BEFORE_REBASE) : t("Commit your changes before rebasing");
    case "pull_rebase_failed":
      return t("The rebase stopped and was undone — nothing changed: {0}", d);
    case "pull_conflict": // sweep 2 d.2 — the files come with the refusal (`refusalNotice` names them)
      return t("The {0} stopped on a conflict — it was undone and nothing changed", d === "rebase" ? "rebase" : "merge");
    case "pull_failed":
      return t("Pull failed: {0}", d);
    case "push_behind": // sweep 2 d.1: git's "rejected (fetch first)" / "(non-fast-forward)" — the way out is a pull
      return t("The remote has new commits, so the push didn't go through — pull first");
    case "fetch_failed":
      return d ? t("Fetch failed: {0}", d) : t("Fetch failed");
    case "invalid_extra": // §68.5: a file outside the review that is not one any more (in the review now, or unchanged)
      return t("{0} is no longer a change outside the review — reopen the commit sheet", d);
    default:
      return null;
  }
}

export function pullBlockerText(b: PullBlocker): string {
  switch (b.kind) {
    case "noUpstream":
      return t(NO_UPSTREAM);
    case "operation":
      return t("A {0} is in progress — finish or abort it in a terminal, then pull", operationName(b.operation));
    default:
      return blockedText(b.kind);
  }
}

/** Why Pull is off (null: it can run, or the item is hidden). */
export function pullDisabledReason(sync: RemoteSyncState | null): string | null {
  if (!sync) return null;
  if (sync.fetching || sync.pulling) return blockedText("busy");
  return sync.pullBlocker ? pullBlockerText(sync.pullBlocker) : null;
}

export function fetchDisabledReason(sync: RemoteSyncState | null): string | null {
  if (!sync) return null;
  if (sync.fetching || sync.pulling) return blockedText("busy");
  if (sync.fetchBlocker?.kind === "noRemote") return t("The repository has no remote");
  if (sync.fetchBlocker?.kind === "busy") return blockedText("busy");
  return null;
}

/**
 * Sweep 2 a.9: the branch menu's Push — whenever the branch is ahead of its upstream, or has none yet while `origin`
 * exists (it is published: `git push -u origin <branch>`). Not only from the commit banner, which a restart, a dismissal
 * or a commit made in a terminal leaves out.
 */
export function pushItemShown(st: Syncy): boolean {
  const sync = syncOf(st);
  const b = currentBranch(st);
  if (!sync || !b || !st.project?.branch) return false;
  return b.upstream !== null ? b.ahead > 0 : sync.remotes.includes("origin");
}

/** Why Push is off: one runs, a fetch / pull runs, or the remote has commits the branch lacks (it would be rejected). */
export function pushDisabledReason(st: Syncy, pushing: boolean): string | null {
  if (pushing) return t("A push is already running");
  const sync = syncOf(st);
  if (sync && (sync.fetching || sync.pulling)) return blockedText("busy");
  if ((currentBranch(st)?.behind ?? 0) > 0) return t("The remote has new commits — pull first, then push");
  return null;
}

/** "Push 2 commit(s)" / "Push to origin" (no upstream yet). */
export function pushLabel(b: BranchInfo): string {
  return b.upstream !== null ? t("Push {0} commit(s)", b.ahead) : t("Push to origin");
}

export function pushHelp(b: BranchInfo): string {
  return b.upstream !== null
    ? t("git push: sends this branch's {0} commit(s) to {1}", b.ahead, b.upstream)
    : t("git push -u origin {0}: publishes this branch to origin and tracks it", b.name);
}

/** The notice after a Push from the branch menu (`before`: the branch as it was when Push was clicked). */
export function pushedText(before: BranchInfo | null): string {
  if (before?.upstream) return t("Pushed {0} commit(s) to {1}", before.ahead, before.upstream);
  return t("Pushed {0} to origin", before?.name ?? "HEAD");
}

/** Commits on both sides: Pull refuses, "Rebase onto <upstream>" is offered. */
export function isDiverged(b: BranchInfo | null): boolean {
  return b !== null && b.upstream !== null && b.ahead > 0 && b.behind > 0;
}

/** Pull's blockers in a rebase's own words (the Rebase item waits, not a pull) — the Mac's `GitSyncText.rebaseBlocker`. */
export function rebaseBlockerText(b: PullBlocker): string {
  switch (b.kind) {
    case "running":
      return t("Claude is working — rebase when the turn ends");
    case "detached":
      return t("Check out a branch to rebase it (HEAD is detached)");
    case "noUpstream":
      return t("This branch has no upstream to rebase onto");
    case "operation":
      return t("A {0} is in progress — finish or abort it in a terminal, then rebase", operationName(b.operation));
    default:
      return blockedText(b.kind);
  }
}

/** §68.3: Pull's blockers in a rebase's words, then files under review, then tracked changes. */
export function rebaseDisabledReason(st: Syncy): string | null {
  const sync = syncOf(st);
  if (sync && (sync.fetching || sync.pulling)) return blockedText("busy");
  if (sync?.pullBlocker) return rebaseBlockerText(sync.pullBlocker);
  if (st.changedFiles.length > 0) return t(REVIEW_BEFORE_REBASE);
  if (st.branches.switchBlocker?.kind === "dirtyWorktree") return t("Commit your changes before rebasing");
  return null;
}

/** The chip's badge: "↑2 ↓3" ("" when level or without an upstream). */
export function syncBadge(b: BranchInfo | null): string {
  if (!b || b.upstream === null) return "";
  const parts: string[] = [];
  if (b.ahead > 0) parts.push(`↑${b.ahead}`);
  if (b.behind > 0) parts.push(`↓${b.behind}`);
  return parts.join(" ");
}

/** "2 commit(s) to push · 3 commit(s) to pull — origin/main". */
export function syncBadgeHelp(b: BranchInfo | null): string | null {
  if (!b || b.upstream === null || (b.ahead === 0 && b.behind === 0)) return null;
  const parts: string[] = [];
  if (b.ahead > 0) parts.push(t("{0} commit(s) to push", b.ahead));
  if (b.behind > 0) parts.push(t("{0} commit(s) to pull", b.behind));
  return `${parts.join(" · ")} — ${b.upstream}`;
}

export function pulledText(r: Pick<PulledEvent, "mode" | "upstream" | "commits" | "fileCount">): string {
  switch (r.mode) {
    case "up_to_date":
      return t("Already up to date with {0}", r.upstream);
    case "rebase":
      return t("Rebased onto {0}: {1} incoming commit(s) · {2} file(s) changed", r.upstream, r.commits, r.fileCount);
    case "merge": // sweep 2 d.2
      return t("Merged {0} commit(s) from {1} · {2} file(s) changed", r.commits, r.upstream, r.fileCount);
    default:
      return t("Pulled {0} commit(s) from {1} · {2} file(s) changed", r.commits, r.upstream, r.fileCount);
  }
}

export function fetchedText(r: Pick<FetchedEvent, "remotes" | "behind">): string {
  const remotes = r.remotes.join(", ");
  if (r.behind !== null && r.behind > 0) return t("Fetched {0} — {1} incoming commit(s) to pull", remotes, r.behind);
  if (r.behind === null) return t("Fetched {0}", remotes);
  return t("Fetched {0} — up to date", remotes);
}

/** "Fetched 3 min ago" — the branch menu's quiet footer; null before the first fetch. */
export function lastFetchedText(iso: string | null, now: number = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return t("Fetched just now");
  if (minutes < 60) return t("Fetched {0} min ago", minutes);
  return t("Fetched {0} h ago", Math.floor(minutes / 60));
}
