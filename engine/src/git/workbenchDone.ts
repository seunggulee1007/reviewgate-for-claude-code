import type { WorkbenchDone } from "../protocol.js";
import type { RemoteRepo } from "../pr/create.js";
import type { ResolvedGH } from "../pr/store.js";
import { exec } from "../util/exec.js";
import { remoteDefaultBranch } from "./branches.js";
import type { GitCheckpoint } from "./checkpoint.js";
import { worktreeDirty, type GitWorktree } from "./worktrees.js";

/** §75.3: `workbench_done_scan` looks at this many worktrees (besides the main one) at most. */
export const DONE_SCAN_MAX_WORKTREES = 100;
/** §75.3: `gh pr list` calls at a time, and each one's limit. */
export const DONE_GH_CONCURRENCY = 4;
export const DONE_GH_TIMEOUT_MS = 15_000;

/** The merged PR of `branch`, null when none; throws when gh failed (no login, another host, a timeout). */
export type MergedPR = (branch: string) => Promise<number | null>;

/** `gh pr list --repo HOST/OWNER/REPO --head <branch> --state merged --json number --limit 1`. */
export function mergedPRArgs(remote: RemoteRepo, branch: string): string[] {
  return ["pr", "list", "--repo", `${remote.host}/${remote.owner}/${remote.repo}`, "--head", branch, "--state", "merged", "--json", "number", "--limit", "1"];
}

/** Runs `mergedPRArgs` (≤ 15 s): the PR's number, null when gh lists none; throws when gh failed. */
export async function mergedPR(gh: ResolvedGH, remote: RemoteRepo, branch: string): Promise<number | null> {
  const out = await exec(gh.path, mergedPRArgs(remote, branch), { env: gh.env, timeoutMs: DONE_GH_TIMEOUT_MS });
  if (out.timedOut || out.status !== 0) throw new Error(out.timedOut ? "gh timed out" : out.stderr.trim().split("\n")[0] || `gh exited ${out.status}`);
  const list: unknown = JSON.parse(out.stdout.toString("utf8") || "[]");
  const n = Array.isArray(list) ? (list[0] as { number?: unknown } | undefined)?.number : undefined;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * §75.3: the done workbenches among `worktrees` (the main one, bare, detached and prunable entries and the remote's default
 * branch itself are skipped; at most `DONE_SCAN_MAX_WORKTREES`). In order: `pr_merged` (`prMerged` names one), `merged`
 * (the branch tip is an ancestor of `<remote>/<default>`), `gone` (its configured upstream no longer exists). A branch that
 * was never pushed — no upstream of its own name (`<any remote>/<branch>`; tracking `origin/develop` it was created from
 * does not count), no `<remote>/<branch>` now — and has no merged PR is never listed. After the first gh failure no more
 * PRs are asked (a host gh cannot reach would cost 15 s a branch).
 */
export async function doneWorkbenches(
  cp: Pick<GitCheckpoint, "git">,
  opts: { worktrees: readonly GitWorktree[]; remote: string | null; prMerged: MergedPR | null; locked: (wt: GitWorktree) => Promise<boolean> },
): Promise<WorkbenchDone[]> {
  const remote = opts.remote;
  const base = remote ? await remoteDefaultBranch(cp, remote).catch(() => null) : null;
  const baseName = base && remote ? base.slice(remote.length + 1) : null;
  const candidates = opts.worktrees
    .slice(1)
    .filter((w): w is GitWorktree & { branch: string } => !w.bare && !w.detached && !w.prunable && w.branch !== null && w.branch !== baseName)
    .slice(0, DONE_SCAN_MAX_WORKTREES);
  if (candidates.length === 0) return [];
  // Each local branch's upstream (`refs/remotes/<r>/<b>`, and whether it is gone), and the remote's branches as they are now.
  const heads = await cp.git(["for-each-ref", "--format=%(refname)%00%(upstream)%00%(upstream:track)", "refs/heads"], { allowFailure: true });
  const upstreams = new Map<string, { ref: string; gone: boolean }>();
  for (const line of heads.status === 0 ? heads.text.split("\n") : []) {
    const [ref, up, track] = line.split("\0");
    if (!ref?.startsWith("refs/heads/")) continue;
    upstreams.set(ref.slice("refs/heads/".length), { ref: up ?? "", gone: (track ?? "").includes("gone") });
  }
  const remoteRefs = new Set<string>();
  if (remote) {
    const out = await cp.git(["for-each-ref", "--format=%(refname)", `refs/remotes/${remote}`], { allowFailure: true });
    for (const line of out.status === 0 ? out.text.split("\n") : []) if (line) remoteRefs.add(line);
  }
  let ghFailed = false;
  const prs = await mapLimit(candidates, DONE_GH_CONCURRENCY, async (wt) => {
    if (!opts.prMerged || ghFailed) return null;
    try {
      return await opts.prMerged(wt.branch);
    } catch {
      ghFailed = true;
      return null;
    }
  });
  const rows = await mapLimit(candidates, DONE_GH_CONCURRENCY, async (wt, i): Promise<WorkbenchDone | null> => {
    const pr = prs[i] ?? null;
    const up = upstreams.get(wt.branch) ?? { ref: "", gone: false };
    const ownUpstream = up.ref.startsWith("refs/remotes/") && up.ref.endsWith(`/${wt.branch}`);
    const pushed = ownUpstream || (remote !== null && remoteRefs.has(`refs/remotes/${remote}/${wt.branch}`));
    let reason: WorkbenchDone["reason"] | null = null;
    if (pr !== null) reason = "pr_merged";
    else if (!pushed) return null;
    else if (base && (await cp.git(["merge-base", "--is-ancestor", `refs/heads/${wt.branch}`, `refs/remotes/${base}`], { allowFailure: true })).status === 0) reason = "merged";
    else if (up.ref && up.gone) reason = "gone";
    if (reason === null) return null;
    const [dirty, unpushed, locked] = await Promise.all([
      worktreeDirty(wt.path),
      cp.git(["rev-list", "--count", `refs/heads/${wt.branch}`, "--not", "--remotes"], { allowFailure: true }),
      opts.locked(wt).catch(() => false),
    ]);
    const count = unpushed.status === 0 ? parseInt(unpushed.text.trim(), 10) : NaN;
    // Unknown is a warning: a row with a warning is never removed without the user ticking it.
    return { path: wt.path, branch: wt.branch, reason, ...(pr !== null ? { pr } : {}), dirty: dirty !== false, unpushed: Number.isNaN(count) ? 0 : count, locked, head: wt.head };
  });
  return rows.filter((r): r is WorkbenchDone => r !== null);
}
