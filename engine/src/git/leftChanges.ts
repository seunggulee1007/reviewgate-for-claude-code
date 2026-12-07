// MARK: task-changes — docs/PROTOCOL.md §82: uncommitted changes at a task start are a choice, never a dead end. `leave`
// puts them in a stash on the branch they were made on ("ReviewGate: left on <branch>"), `bring` lets git carry them over
// (and says which files when it cannot). Back on that branch, `restore_left_changes` puts exactly that stash back — never by
// itself, and never half: a restore that would conflict changes nothing.
import { lstatSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitCheckpoint } from "./checkpoint.js";
import { nulSplit } from "./exec.js";
import { matchesIgnore } from "./ignore.js";
import { pathspecArgs } from "./pathspecs.js";
import { gitErrorLine, overwrittenPaths } from "./remoteSync.js";

/** The message of a `leave` stash is this, then the branch (or HEAD's short commit) the changes were left on. */
export const LEFT_ON = "ReviewGate: left on ";
/** A refusal names at most this many files (`paths`). */
export const MAX_CHANGE_PATHS = 20;
/** `state.branches.leftChanges[].paths` lists at most this many files of a stash. */
export const MAX_LEFT_PATHS = 50;
/** A restore weighs at most this many files the branch changed since (the rest count as conflicts). */
const MAX_MERGE_CHECKS = 100;

type Git = Pick<GitCheckpoint, "git" | "root">;

/** A ReviewGate stash: its commit, the name it was left on, when (unix seconds). */
export type LeftStash = { stash: string; on: string; at: number | null };

/** What a `leave` stash is named after: the branch, else HEAD's short commit (detached); null without a commit. */
export async function leftOnName(cp: Git): Promise<string | null> {
  const branch = await cp.git(["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true });
  const head = await cp.git(["rev-parse", "--verify", "--quiet", "--short", "HEAD"], { allowFailure: true });
  if (head.status !== 0 || !head.text.trim()) return null;
  return branch.status === 0 && branch.text.trim() ? branch.text.trim() : head.text.trim();
}

/** `git status` paths one by one (untracked files each, a rename as both paths). */
async function statusPaths(cp: Git): Promise<string[]> {
  const out = await cp.git(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
  return nulSplit(out.stdout).filter((e) => e.length > 3).map((e) => e.slice(3));
}

/**
 * The paths `leave` stashes (and whose presence makes a `bring` "brought"): every changed or untracked file the app's ignore
 * patterns do not hide — a tool's own folder (`.omc/`) stays where it is. Gitignored files are never listed.
 */
export async function changedPaths(cp: Git, ignore: readonly string[]): Promise<string[]> {
  const patterns = [...ignore];
  return [...new Set((await statusPaths(cp)).filter((p) => !matchesIgnore(p, patterns)))].sort();
}

/** The newest stash's commit (`refs/stash`), null without one. */
async function stashTop(cp: Git): Promise<string | null> {
  const out = await cp.git(["rev-parse", "--verify", "--quiet", "refs/stash"], { allowFailure: true });
  return out.status === 0 ? out.text.trim() || null : null;
}

/** A stash commit needs an identity: when git cannot find one, the stash is made as ReviewGate's (it never leaves this repository). */
const NO_IDENTITY = /please tell me who you are|unable to auto-detect email address|empty ident name/i;
const FALLBACK_IDENTITY = { GIT_AUTHOR_NAME: "ReviewGate", GIT_AUTHOR_EMAIL: "reviewgate@localhost", GIT_COMMITTER_NAME: "ReviewGate", GIT_COMMITTER_EMAIL: "reviewgate@localhost" };

export class StashError extends Error {
  constructor(readonly line: string) {
    super(line);
    this.name = "StashError";
  }
}

/**
 * `git stash push --include-untracked -m <message> -- <paths>` (literal pathspecs; gitignored files stay, never `--all`).
 * Returns the new stash's commit; null when git made none (nothing left to stash). Throws `StashError` with git's line.
 */
export async function stashPaths(cp: Git, paths: readonly string[], message: string): Promise<string | null> {
  if (paths.length === 0) return null;
  const before = await stashTop(cp);
  const spec = await pathspecArgs(paths);
  try {
    const args = ["--literal-pathspecs", "stash", "push", "--include-untracked", "-m", message, ...spec.args];
    let out = await cp.git(args, { allowFailure: true, timeoutMs: 0 });
    if (out.status !== 0 && NO_IDENTITY.test(out.stderr)) out = await cp.git(args, { allowFailure: true, timeoutMs: 0, env: FALLBACK_IDENTITY });
    if (out.status !== 0) throw new StashError(gitErrorLine(out));
  } finally {
    await spec.cleanup();
  }
  const after = await stashTop(cp);
  return after !== null && after !== before ? after : null;
}

/** The ReviewGate stashes in `git stash list`, newest first. */
export async function leftStashes(cp: Git): Promise<LeftStash[]> {
  const out = await cp.git(["stash", "list", "--format=%H%x1f%gs%x1f%ct"], { allowFailure: true });
  if (out.status !== 0) return [];
  const list: LeftStash[] = [];
  for (const line of out.text.split("\n")) {
    const [sha, subject, ct] = line.split("\x1f");
    if (!sha || !subject) continue;
    // `git stash push -m <msg>` names the entry "On <branch>: <msg>" (a branch name holds no ":").
    const m = /^On [^:]*: ReviewGate: left on (.+)$/.exec(subject.trim());
    if (!m) continue;
    const secs = parseInt((ct ?? "").trim(), 10);
    list.push({ stash: sha.trim(), on: m[1]!, at: Number.isNaN(secs) ? null : secs });
  }
  return list;
}

/** The files a stash holds: changed tracked ones (its worktree commit against its base) and its untracked ones. */
export async function stashFiles(cp: Git, stash: string): Promise<{ tracked: string[]; untracked: string[] }> {
  const tracked = await cp.git(["diff", "--name-only", "--no-renames", "-z", `${stash}^1`, stash], { allowFailure: true });
  const third = await cp.git(["rev-parse", "--verify", "--quiet", `${stash}^3`], { allowFailure: true });
  const untracked = third.status === 0 ? await cp.git(["ls-tree", "-r", "-z", "--name-only", `${stash}^3`], { allowFailure: true }) : null;
  return {
    tracked: tracked.status === 0 ? nulSplit(tracked.stdout) : [],
    untracked: untracked && untracked.status === 0 ? nulSplit(untracked.stdout) : [],
  };
}

/** A switch that failed: git's line and the files it named as in the way ("would be overwritten"). */
export type SwitchRun = { ok: true } | { ok: false; line: string; overwritten: string[] };

/** `git switch -c <name> [from]` — never forced, never killed half-way (it moves the real index and HEAD). */
export async function switchCreate(cp: Git, name: string, from: string | null): Promise<SwitchRun> {
  const out = await cp.git(["switch", "-c", name, ...(from ? [from] : [])], { allowFailure: true, timeoutMs: 0 });
  if (out.status === 0) return { ok: true };
  return { ok: false, line: gitErrorLine(out), overwritten: [...new Set(overwrittenPaths(out.stderr))] };
}

/** Why a restore would not go cleanly: changes here in its files (`local`), or the branch changed them since (`branch`). */
export type RestoreCheck = { ok: true } | { ok: false; kind: "local" | "branch"; paths: string[] };

const firstPaths = (paths: Iterable<string>): string[] => [...new Set(paths)].sort().slice(0, MAX_CHANGE_PATHS);

/**
 * Whether `git stash apply` of `stash` would go cleanly, decided before anything is touched: none of its files may hold
 * changes here (or, for its untracked files, be on disk at all), and every file the branch changed since the stash was made
 * must merge without a conflict (`git merge-file` on the three versions; a delete against a change, a link or a binary file
 * counts as one).
 */
export async function checkRestore(cp: Git, stash: string): Promise<RestoreCheck> {
  const files = await stashFiles(cp, stash);
  const dirty = new Set(await statusPaths(cp));
  const onDisk = (p: string) => {
    try {
      lstatSync(join(cp.root, p));
      return true;
    } catch {
      return false;
    }
  };
  const local = [...files.tracked.filter((p) => dirty.has(p)), ...files.untracked.filter((p) => dirty.has(p) || onDisk(p))];
  if (local.length > 0) return { ok: false, kind: "local", paths: firstPaths(local) };
  const [base, head] = await Promise.all([revParse(cp, `${stash}^1`), revParse(cp, "HEAD")]);
  if (!base || !head || base === head) return { ok: true };
  const moved = await cp.git(["diff", "--name-only", "--no-renames", "-z", base, head], { allowFailure: true });
  const changedHere = new Set(moved.status === 0 ? nulSplit(moved.stdout) : files.tracked);
  const overlap = files.tracked.filter((p) => changedHere.has(p));
  const conflicts = overlap.slice(MAX_MERGE_CHECKS);
  for (const p of overlap.slice(0, MAX_MERGE_CHECKS)) {
    if (!(await mergesCleanly(cp, base, head, stash, p))) conflicts.push(p);
  }
  return conflicts.length > 0 ? { ok: false, kind: "branch", paths: firstPaths(conflicts) } : { ok: true };
}

async function revParse(cp: Git, rev: string): Promise<string | null> {
  const out = await cp.git(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], { allowFailure: true });
  return out.status === 0 ? out.text.trim() || null : null;
}

/** `<mode> <id>` of `path` in `rev`, null when it is not there. */
async function entryOf(cp: Git, rev: string, path: string): Promise<{ mode: string; id: string } | null> {
  const out = await cp.git(["--literal-pathspecs", "ls-tree", "-z", rev, "--", path], { allowFailure: true });
  if (out.status !== 0) return null;
  for (const line of nulSplit(out.stdout)) {
    const tab = line.indexOf("\t");
    if (tab < 0 || line.slice(tab + 1) !== path) continue;
    const [mode, , id] = line.slice(0, tab).split(" ");
    if (mode && id) return { mode, id };
  }
  return null;
}

/** One file changed both in the stash and on the branch since: true when git's three-way merge of it has no conflict. */
async function mergesCleanly(cp: Git, base: string, head: string, stash: string, path: string): Promise<boolean> {
  const [b, o, t] = await Promise.all([entryOf(cp, base, path), entryOf(cp, head, path), entryOf(cp, stash, path)]);
  const same = (x: typeof b, y: typeof b) => (x === null && y === null) || (x !== null && y !== null && x.mode === y.mode && x.id === y.id);
  if (same(o, t) || same(o, b) || same(t, b)) return true;
  if (!b || !o || !t) return false; // added on both sides, or deleted against a change
  const regular = (e: { mode: string }) => e.mode === "100644" || e.mode === "100755";
  if (!regular(b) || !regular(o) || !regular(t)) return false;
  const blobs = await Promise.all([b, o, t].map((e) => cp.git(["cat-file", "blob", e.id], { allowFailure: true })));
  if (blobs.some((x) => x.status !== 0 || x.stdout.includes(0))) return false; // unreadable or binary
  const dir = await mkdtemp(join(tmpdir(), "rg-restore-"));
  try {
    const [bp, op, tp] = ["base", "ours", "theirs"].map((n) => join(dir, n));
    await Promise.all([writeFile(bp!, blobs[0]!.stdout), writeFile(op!, blobs[1]!.stdout), writeFile(tp!, blobs[2]!.stdout)]);
    // `-p`: the result goes to stdout, no file is written; the exit code counts the conflicts.
    const out = await cp.git(["merge-file", "-p", "-q", op!, bp!, tp!], { allowFailure: true });
    return out.status === 0;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** `stash@{n}` of the stash whose commit is `stash` now (the list shifts as stashes come and go); null when it is gone. */
async function stashRef(cp: Git, stash: string): Promise<string | null> {
  const out = await cp.git(["stash", "list", "--format=%H"], { allowFailure: true });
  if (out.status !== 0) return null;
  const at = out.text.split("\n").map((l) => l.trim()).indexOf(stash);
  return at < 0 ? null : `stash@{${at}}`;
}

/**
 * `git stash apply --index <stash>` (without `--index` when git cannot put the staged part back on this index), then drops
 * exactly that entry. A failed apply drops nothing.
 */
export async function applyAndDrop(cp: Git, stash: string): Promise<{ ok: true } | { ok: false; line: string }> {
  let out = await cp.git(["stash", "apply", "--index", stash], { allowFailure: true, timeoutMs: 0 });
  if (out.status !== 0 && /conflicts in index|try without --index/i.test(`${out.stderr}\n${out.text}`)) {
    out = await cp.git(["stash", "apply", stash], { allowFailure: true, timeoutMs: 0 });
  }
  if (out.status !== 0) return { ok: false, line: gitErrorLine(out) };
  const ref = await stashRef(cp, stash);
  if (ref) await cp.git(["stash", "drop", "--quiet", ref], { allowFailure: true });
  return { ok: true };
}
