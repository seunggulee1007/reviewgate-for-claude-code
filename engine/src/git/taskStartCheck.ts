// MARK: task-changes — docs/PROTOCOL.md §82.3: what a task start would meet in its base project, asked before Start so the
// sheet can say it quietly with its fix instead of refusing half-way: uncommitted changes, the branch already there (and
// the worktree that has it), the workbench folder already there — and, when it is not this task's, the first free folder.
// Read-only, any folder (the window's own engine answers it with or without a project of its own); never a lock, never a
// session.
import { accessSync, constants, lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { TaskStartBranchCheck, TaskStartCheckEvent, TaskStartFolderCheck, TaskStartFolderState } from "../protocol.js";
import { samePath, toNativeAbs } from "../platform/paths.js";
import { MAX_REMOTE_BRANCHES, remoteBranches, remoteDefaultBranch, worktreeStatus } from "./branches.js";
import type { GitCheckpoint } from "./checkpoint.js";
import { runGit } from "./exec.js";
import { matchesIgnore } from "./ignore.js";
import { canonicalPath, commonDir, isValidBranchName, listWorktrees, type GitWorktree } from "./worktrees.js";

/** A free folder is looked for among `<folder>-<tail>`, then `-2` … up to this suffix. */
const MAX_FREE_SUFFIX = 99;
/** Each git read of the check is capped (a check never holds the sheet). */
const CHECK_TIMEOUT_MS = 15_000;

type Git = Pick<GitCheckpoint, "git" | "root">;

/** git for `root` as it is on disk: no §59 hidden repository (a folder tracked without git has no branches to start on). */
function gitAt(root: string): Git {
  return { root, git: (args, opts = {}) => runGit(root, args, { timeoutMs: CHECK_TIMEOUT_MS, ...opts, discover: true }) } as Git;
}

/** A folder part made of what a folder name holds everywhere: `ACME 123` → `ACME-123`; "" when nothing is left. */
export function folderPart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "");
}

/**
 * What is at `path` for a new workbench: `free` (nothing, and the nearest folder above it takes a new one), `empty` (an
 * empty folder — git takes it), `worktree` (one of `worktrees`), `taken` (a folder with something in it), `file`, or
 * `unwritable` (nothing there, but the folder above cannot take one).
 */
export function folderState(path: string, worktrees: readonly GitWorktree[]): { state: TaskStartFolderState; branch: string | null } {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    let above = dirname(path);
    for (let i = 0; i < 64; i++) {
      try {
        const st = lstatSync(above);
        if (!st.isDirectory()) return { state: "unwritable", branch: null };
        accessSync(above, constants.W_OK);
        return { state: "free", branch: null };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { state: "unwritable", branch: null };
      }
      const up = dirname(above);
      if (up === above) break;
      above = up;
    }
    return { state: "unwritable", branch: null };
  }
  if (!stat.isDirectory()) return { state: "file", branch: null };
  const real = canonicalPath(path);
  const wt = worktrees.find((w) => !w.bare && (samePath(w.path, path) || samePath(canonicalPath(w.path), real)));
  if (wt) return { state: "worktree", branch: wt.branch };
  try {
    return { state: readdirSync(path).length === 0 ? "empty" : "taken", branch: null };
  } catch {
    return { state: "taken", branch: null };
  }
}

/**
 * §82.3: the first free folder for a workbench whose folder `path` is taken — `<path>-<the task's id>` (else the branch's
 * last part; nothing added when the name ends with it already), then `-2`, `-3` … The id goes first so the folder says
 * which task it is; null when none is free up to `-99`.
 */
export function freeFolder(path: string, id: string | null, branch: string | null, worktrees: readonly GitWorktree[]): string | null {
  const clean = path.replace(/[\\/]+$/, "");
  const parent = dirname(clean);
  const name = basename(clean);
  const fromBranch = branch ? folderPart(branch.split("/").filter(Boolean).pop() ?? "") : "";
  const tail = (id ? folderPart(id) : "") || fromBranch;
  const stem = tail && name !== tail && !name.endsWith(`-${tail}`) ? `${name}-${tail}` : name;
  const candidates = [...(stem !== name ? [stem] : []), ...Array.from({ length: MAX_FREE_SUFFIX - 1 }, (_, i) => `${stem}-${i + 2}`)];
  for (const candidate of candidates) {
    const at = join(parent, candidate);
    const { state } = folderState(at, worktrees);
    if (state === "free" || state === "empty") return at;
    if (state === "unwritable") return null;
  }
  return null;
}

/**
 * The local branches by name only — the checked-out one first, then newest — without what `branches` adds (each one's
 * ahead / behind its upstream is a walk of history: too much for a check asked at every pause in typing).
 */
async function branchNames(g: Git): Promise<string[]> {
  const out = await g.git(["for-each-ref", "--format=%(refname:short)%00%(HEAD)%00%(committerdate:unix)", "refs/heads"]);
  const list: { name: string; current: boolean; at: number }[] = [];
  for (const line of out.text.split("\n")) {
    const [name, head, at] = line.split("\0");
    if (!name) continue;
    const secs = parseInt((at ?? "").trim(), 10);
    list.push({ name, current: head === "*", at: Number.isNaN(secs) ? Number.NEGATIVE_INFINITY : secs });
  }
  return list
    .sort((a, b) => (a.current !== b.current ? (a.current ? -1 : 1) : a.at !== b.at ? b.at - a.at : a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((b) => b.name);
}

/**
 * §82.3: the remote-tracking branch named `name` on one of the repository's remotes (`origin` first, then in git's order) —
 * read by its ref, so a remote with more branches than the check lists is still seen; null when none has it.
 */
async function remoteBranchNamed(g: Git, name: string): Promise<string | null> {
  const listed = await g.git(["remote"], { allowFailure: true }).catch(() => null);
  const remotes = (listed?.status === 0 ? listed.text : "").split("\n").map((r) => r.trim()).filter(Boolean);
  for (const remote of [...remotes.filter((r) => r === "origin"), ...remotes.filter((r) => r !== "origin")]) {
    const ref = await g.git(["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${name}`], { allowFailure: true }).catch(() => null);
    if (ref?.status === 0) return `${remote}/${name}`;
  }
  return null;
}

/**
 * §82.3 `task_start_check`. `defaultFolder`: the folder `workbench_create` would choose for a branch without a `path`
 * (the engine's location rule, which knows the app's settings). A git read that fails throws (the command's refusal):
 * the local branches and the worktrees are not guessed — an empty list would say "a new branch" or "a free folder".
 */
export async function taskStartCheck(
  path: string,
  want: { branch: string | null; folder: string | null; id: string | null },
  ignore: readonly string[],
  defaultFolder: (branch: string, common: string, worktrees: GitWorktree[]) => string,
): Promise<Omit<TaskStartCheckEvent, "type" | "id">> {
  const top = await runGit(path, ["rev-parse", "--show-toplevel"], { allowFailure: true, discover: true, timeoutMs: CHECK_TIMEOUT_MS }).catch(() => null);
  // git prints `C:/x` on Windows; everything answered and used below is the native form.
  const printed = top && top.status === 0 ? top.text.trim() : "";
  const root = printed ? toNativeAbs(printed) : "";
  if (!root) return { path, git: false, current: null, uncommitted: 0, branches: [], remotes: [], remoteDefault: null };
  const g = gitAt(root);
  const [head, status, local, remotes, remoteDefault, worktrees, common] = await Promise.all([
    g.git(["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true }),
    worktreeStatus(g, [...ignore]),
    branchNames(g),
    remoteBranches(g).catch(() => []),
    remoteDefaultBranch(g).catch(() => null),
    listWorktrees(root),
    commonDir(root).catch(() => join(root, ".git")),
  ]);
  const patterns = [...ignore];
  const out: Omit<TaskStartCheckEvent, "type" | "id"> = {
    path: root,
    git: true,
    current: head.status === 0 && head.text.trim() ? head.text.trim() : null,
    uncommitted: status.entries.filter((e) => e.paths.some((p) => !matchesIgnore(p, patterns))).length,
    branches: local.slice(0, MAX_REMOTE_BRANCHES),
    remotes: remotes.map((r) => r.name),
    remoteDefault,
  };
  const name = want.branch?.trim() ?? "";
  if (name) {
    const valid = await isValidBranchName(root, name);
    const exists = valid && local.includes(name);
    const branch: TaskStartBranchCheck = {
      name,
      valid,
      exists,
      // A worktree whose folder was deleted (`prunable`) is nobody's: workbench_create clears it (§82.1).
      worktree: valid ? worktrees.find((w) => w.branch === name && !w.prunable)?.path ?? null : null,
      // 0.6.1: only on a remote — a new branch of that name from another base would part from it; the sheet offers it as the base.
      remote: valid && !exists ? await remoteBranchNamed(g, name) : null,
    };
    out.branch = branch;
  }
  const folder = want.folder?.trim() ? want.folder.trim() : name && out.branch?.valid ? defaultFolder(name, common, worktrees) : "";
  if (folder) {
    const at = folderState(folder, worktrees);
    const check: TaskStartFolderCheck = { path: folder, state: at.state, branch: at.branch, free: null };
    if (at.state === "taken" || at.state === "file" || at.state === "worktree") check.free = freeFolder(folder, want.id, name || null, worktrees);
    out.folder = check;
  }
  return out;
}
