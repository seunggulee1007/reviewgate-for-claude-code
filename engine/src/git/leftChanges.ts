// MARK: task-changes — docs/PROTOCOL.md §82: uncommitted changes at a task start are a choice, never a dead end. `leave`
// puts them in a stash on the branch they were made on ("ReviewGate: left on <branch>"), `bring` lets git carry them over
// (and says which files when it cannot). Back on that branch, `restore_left_changes` puts exactly that stash back — never by
// itself, and never half: a restore that would conflict changes nothing.
// The stash stack is the repository's, shared by every worktree and by anything else that runs git there: a ReviewGate
// stash is found by its commit and its message (which carries a token of its own), never by a position such as
// `stash@{0}`, and an entry is dropped only through its position looked up again right before, checked after.
import { randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import type { GitCheckpoint } from "./checkpoint.js";
import { nulSplit } from "./exec.js";
import { matchesIgnore } from "./ignore.js";
import { pathspecArgs } from "./pathspecs.js";
import { gitErrorLine, overwrittenPaths } from "./remoteSync.js";

/** The message of a `leave` stash is this, then the branch (or HEAD's short commit) the changes were left on, then its token. */
export const LEFT_ON = "ReviewGate: left on ";

/** `ReviewGate: left on <name> (rg-<8 hex>)` — the token tells this stash apart from every other entry of the shared stack. */
export function leftOnMessage(on: string): string {
  return `${LEFT_ON}${on} (rg-${randomBytes(4).toString("hex")})`;
}

/**
 * The `<name>` of a ReviewGate stash's reflog subject ("On <branch>: ReviewGate: left on <name> (rg-…)"; the token is absent
 * from the first version of §82), null for any other entry. A branch name holds no `:` and no space.
 */
export function leftOnOf(subject: string): string | null {
  const m = /^On [^:]*: ReviewGate: left on (\S+)(?: \(rg-[0-9a-f]+\))?$/.exec(subject.trim());
  return m ? m[1]! : null;
}

/** A refusal names at most this many files (`paths`). */
export const MAX_CHANGE_PATHS = 20;
/** `state.branches.leftChanges[].paths` lists at most this many files of a stash. */
export const MAX_LEFT_PATHS = 50;
/** `state.branches.leftChanges` lists at most this many entries left on a name no branch has (the newest). */
export const MAX_ORPHANED_LEFT = 20;
/** The files of at most this many listed entries are read at once (a few git runs each). */
export const LEFT_FILES_CONCURRENCY = 4;
/** A restore weighs at most this many files the branch changed since (the rest count as conflicts). */
const MAX_MERGE_CHECKS = 100;

type Git = Pick<GitCheckpoint, "git" | "root">;

/** A ReviewGate stash: its commit, the name it was left on, when (unix seconds). */
export type LeftStash = { stash: string; on: string; at: number | null };

/**
 * What a `leave` stash is named after: the branch, else HEAD's short commit (detached); null without a commit. The branch is
 * `refs/heads/` stripped by hand: `--short` gives `heads/<name>` when a tag (or another ref) has the same name.
 */
export async function leftOnName(cp: Git): Promise<string | null> {
  const branch = await cp.git(["symbolic-ref", "--quiet", "HEAD"], { allowFailure: true });
  const head = await cp.git(["rev-parse", "--verify", "--quiet", "--short", "HEAD"], { allowFailure: true });
  if (head.status !== 0 || !head.text.trim()) return null;
  const ref = branch.status === 0 ? branch.text.trim() : "";
  return ref.startsWith("refs/heads/") && ref.length > "refs/heads/".length ? ref.slice("refs/heads/".length) : head.text.trim();
}

/**
 * 0.6.1: `name` is what a stash left on a detached HEAD is named after — HEAD's short commit (`leftOnName`): hex, and a commit
 * here. Such an entry was never left on a branch, so it is not one "whose branch is gone".
 */
export async function isCommitName(cp: Git, name: string): Promise<boolean> {
  if (!/^[0-9a-f]{7,40}$/.test(name)) return false;
  const out = await cp.git(["rev-parse", "--verify", "--quiet", `${name}^{commit}`], { allowFailure: true }).catch(() => null);
  return out?.status === 0;
}

/** `git status` entries one by one (untracked files each, a rename as both paths): the two status letters and the path. */
async function statusEntries(cp: Git): Promise<{ xy: string; path: string }[]> {
  const out = await cp.git(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
  return nulSplit(out.stdout).filter((e) => e.length > 3).map((e) => ({ xy: e.slice(0, 2), path: e.slice(3) }));
}

/** `git status` paths one by one (untracked files each, a rename as both paths). */
async function statusPaths(cp: Git): Promise<string[]> {
  return (await statusEntries(cp)).map((e) => e.path);
}

/**
 * The paths `leave` stashes (and whose presence makes a `bring` "brought"): every changed or untracked file the app's ignore
 * patterns do not hide — a tool's own folder (`.omc/`) stays where it is — and every staged one even where they hide it: a
 * stash records the whole index, so a staged file left in place would be in the stash too (되돌리기 would meet it as a local
 * change, and bring it back after it was dropped). Gitignored files are never listed. `everything`: the ignore patterns hid
 * none — the stash can take every change without naming them (`stashPaths`).
 */
export async function changedPaths(cp: Git, ignore: readonly string[]): Promise<{ paths: string[]; everything: boolean }> {
  const patterns = [...ignore];
  const all = await statusEntries(cp);
  const staged = (xy: string) => xy[0] !== " " && xy[0] !== "?" && xy[0] !== "!";
  const paths = [...new Set(all.filter((e) => staged(e.xy) || !matchesIgnore(e.path, patterns)).map((e) => e.path))].sort();
  return { paths, everything: paths.length === new Set(all.map((e) => e.path)).size };
}

/** The stash list as it is now, newest first: each entry's commit and reflog subject. */
async function stashEntries(cp: Git): Promise<{ sha: string; subject: string }[]> {
  const out = await cp.git(["stash", "list", "--format=%H%x1f%gs"], { allowFailure: true });
  if (out.status !== 0) return [];
  return out.text.split("\n").map((l) => l.split("\x1f")).filter((p) => p[0] && p[1] !== undefined)
    .map(([sha, subject]) => ({ sha: sha!.trim(), subject: (subject ?? "").trim() }));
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
 * `git stash push --include-untracked -m <message> -- <paths>` (literal pathspecs; gitignored files stay, never `--all`) —
 * without the paths when they are every change there is (`everything`: git then sets them aside with `reset --hard` and
 * `clean`, no path list on any command line). Returns the new stash's commit — the entry that carries `message`
 * (`leftOnMessage`: unique) and was not there before, wherever other stashes put it meanwhile; null when git made none
 * (nothing left to stash). When git stored the stash but a step after it failed — the steps git runs after the store get
 * the paths on their command line (past Windows' 32 767 characters with a few hundred files), or another git held the
 * index — the stash holds every change, so it is finished here (`finishStash`) and returned as made. Throws `StashError`
 * with git's line when no stash was made, or when even finishing failed (the stash then stays, `leftChanges` offers it).
 */
export async function stashPaths(cp: Git, paths: readonly string[], message: string, o: { everything?: boolean } = {}): Promise<string | null> {
  if (paths.length === 0) return null;
  const before = new Set((await stashEntries(cp)).map((e) => e.sha));
  const spec = o.everything ? null : await pathspecArgs(paths);
  let failed: string | null = null;
  try {
    // Not `--literal-pathspecs` without paths: git's own `clean :/` after the store would take `:/` as a file name.
    const args = spec ? ["--literal-pathspecs", "stash", "push", "--include-untracked", "-m", message, ...spec.args] : ["stash", "push", "--include-untracked", "-m", message];
    let out = await cp.git(args, { allowFailure: true, timeoutMs: 0 });
    if (out.status !== 0 && NO_IDENTITY.test(out.stderr)) out = await cp.git(args, { allowFailure: true, timeoutMs: 0, env: FALLBACK_IDENTITY });
    if (out.status !== 0) failed = gitErrorLine(out);
  } finally {
    await spec?.cleanup();
  }
  const mine = (await stashEntries(cp)).find((e) => !before.has(e.sha) && e.subject.endsWith(`: ${message}`));
  if (failed === null) return mine?.sha ?? null;
  if (!mine) throw new StashError(failed);
  await finishStash(cp, mine.sha, failed, paths);
  return mine.sha;
}

/**
 * The stash `stash` of `paths` was stored but git did not finish setting them aside (none of them, or some): they are set
 * aside here as git would have — those of its tracked paths that still differ back to HEAD in the index and the worktree
 * (`git restore`, a long list from a file), its untracked files (and a tracked one git left untracked) removed; a path the
 * stash holds only because git records the whole index stays as it is, as with git. Nothing is lost: the stash holds them
 * all. Throws `StashError` (git's first line, then the restore's).
 */
async function finishStash(cp: Git, stash: string, line: string, paths: readonly string[]): Promise<void> {
  const names = async (from: string, to: string): Promise<string[]> => {
    const out = await cp.git(["diff", "--name-only", "--no-renames", "-z", from, to], { allowFailure: true });
    if (out.status !== 0) throw new StashError(line);
    return nulSplit(out.stdout);
  };
  const asked = new Set(paths);
  const stashed = new Set([...(await names(`${stash}^1`, stash)), ...(await names(`${stash}^1`, `${stash}^2`))].filter((p) => asked.has(p)));
  const status = new Map((await statusEntries(cp)).map((e) => [e.path, e.xy]));
  const restore = [...stashed].filter((p) => status.has(p) && status.get(p) !== "??").sort();
  const remove = [...(await stashFiles(cp, stash)).untracked.filter((p) => asked.has(p)), ...[...stashed].filter((p) => status.get(p) === "??")];
  if (restore.length > 0) {
    const spec = await pathspecArgs(restore);
    try {
      const out = await cp.git(["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", ...spec.args], { allowFailure: true, timeoutMs: 0 });
      if (out.status !== 0) throw new StashError(`${line} — ${gitErrorLine(out)}`);
    } finally {
      await spec.cleanup();
    }
  }
  const folders = new Set<string>();
  for (const p of remove) {
    await rm(join(cp.root, p), { force: true });
    for (let d = posix.dirname(p); d !== "." && d !== "/" && d !== ""; d = posix.dirname(d)) folders.add(d);
  }
  // The folders the untracked files were in, when nothing else is left in them (as `git clean -d` / `apply -R` leave it).
  for (const d of [...folders].sort((a, b) => b.length - a.length)) await rmdir(join(cp.root, d)).catch(() => undefined);
}

/** The ReviewGate stashes in `git stash list`, newest first. */
export async function leftStashes(cp: Git): Promise<LeftStash[]> {
  const out = await cp.git(["stash", "list", "--format=%H%x1f%gs%x1f%ct"], { allowFailure: true });
  if (out.status !== 0) return [];
  const list: LeftStash[] = [];
  for (const line of out.text.split("\n")) {
    const [sha, subject, ct] = line.split("\x1f");
    if (!sha || !subject) continue;
    // `git stash push -m <msg>` names the entry "On <branch>: <msg>".
    const on = leftOnOf(subject);
    if (on === null) continue;
    const secs = parseInt((ct ?? "").trim(), 10);
    list.push({ stash: sha.trim(), on, at: Number.isNaN(secs) ? null : secs });
  }
  return list;
}

/**
 * The files a stash holds: changed tracked ones (its worktree commit against its base) and its untracked ones. `ok`: git
 * read them all (else the lists may be short).
 */
export async function stashFiles(cp: Git, stash: string): Promise<{ tracked: string[]; untracked: string[]; ok: boolean }> {
  const tracked = await cp.git(["diff", "--name-only", "--no-renames", "-z", `${stash}^1`, stash], { allowFailure: true });
  const third = await cp.git(["rev-parse", "--verify", "--quiet", `${stash}^3`], { allowFailure: true });
  const untracked = third.status === 0 ? await cp.git(["ls-tree", "-r", "-z", "--name-only", `${stash}^3`], { allowFailure: true }) : null;
  return {
    tracked: tracked.status === 0 ? nulSplit(tracked.stdout) : [],
    untracked: untracked && untracked.status === 0 ? nulSplit(untracked.stdout) : [],
    ok: tracked.status === 0 && (untracked === null || untracked.status === 0),
  };
}

/** A switch that failed: git's line and the files it named as in the way ("would be overwritten"). */
export type SwitchRun = { ok: true } | { ok: false; line: string; overwritten: string[] };

/**
 * `git switch -c <name> [from]` (`create`), else `git switch <name>` — never forced, never killed half-way (it moves the
 * real index and HEAD), and never over a gitignored file the branch tracks (`--no-overwrite-ignore`: a local `.env` or
 * config is the user's, kept by no stash — git names it as in the way instead). `noTrack`: `--no-track` (a remote branch
 * of another remote than origin, §82.3).
 */
export async function switchTo(cp: Git, name: string, from: string | null, create: boolean, noTrack = false): Promise<SwitchRun> {
  const args = create ? ["switch", "--no-overwrite-ignore", ...(noTrack ? ["--no-track"] : []), "-c", name, ...(from ? [from] : [])] : ["switch", "--no-overwrite-ignore", "--", name];
  const out = await cp.git(args, { allowFailure: true, timeoutMs: 0 });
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
  const weighed = overlap.slice(0, MAX_MERGE_CHECKS);
  const ownMerge = await notTextMerged(cp, weighed);
  for (const p of weighed) {
    if (ownMerge.has(p) || !(await mergesCleanly(cp, base, head, stash, p))) conflicts.push(p);
  }
  return conflicts.length > 0 ? { ok: false, kind: "branch", paths: firstPaths(conflicts) } : { ok: true };
}

/**
 * Of `paths`, those `git stash apply` would not merge as `git merge-file` does: a `merge` attribute (.gitattributes) other
 * than git's text merge — `-merge` or `binary` (changed on both sides: a conflict), a driver of the user's. All of them
 * when the attributes cannot be read.
 */
async function notTextMerged(cp: Git, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const out = await cp.git(["check-attr", "-z", "--stdin", "merge"], { allowFailure: true, stdin: Buffer.from(paths.join("\0") + "\0") });
  if (out.status !== 0) return new Set(paths);
  const parts = nulSplit(out.stdout);
  const special = new Set<string>();
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path, , value] = [parts[i], parts[i + 1], parts[i + 2]];
    if (path !== undefined && value !== undefined && !["unspecified", "set", "text"].includes(value)) special.add(path);
  }
  return special;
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

/**
 * Drops exactly the entry whose commit is `stash`. Its position (`stash@{n}`) is looked up right before the drop, and git's
 * "Dropped stash@{n} (<commit>)" is checked after it: should another stash have come or gone between the two, the entry
 * dropped by mistake is stored back at once under its own message (`git stash store`, tried again while another git holds
 * the stash ref) and ours is looked up again. Returns the commits of entries dropped by mistake that could not be stored
 * back (none, but for two races at once) — the caller says them, so `git stash store <commit>` can bring each back.
 */
async function dropStash(cp: Git, stash: string): Promise<string[]> {
  const lost: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const at = (await stashEntries(cp)).findIndex((e) => e.sha === stash);
    if (at < 0) break;
    const out = await cp.git(["stash", "drop", `stash@{${at}}`], { allowFailure: true });
    if (out.status !== 0) continue; // the list moved under it: look again
    const dropped = /\(([0-9a-f]{40,64})\)/.exec(`${out.text}\n${out.stderr}`)?.[1];
    if (!dropped || dropped === stash) break;
    // Someone else's entry: put it back as it was (the stash commit's own subject is its reflog message).
    const subject = await cp.git(["log", "-1", "--format=%s", dropped], { allowFailure: true });
    if (!(await storeBack(cp, dropped, subject.status === 0 ? subject.text.trim() : "On (unknown): restored by ReviewGate"))) lost.push(dropped);
  }
  return lost;
}

/** `git stash store -m <subject> <commit>`, tried again a few times (another git may hold the stash ref's lock); false when it never went. */
async function storeBack(cp: Git, commit: string, subject: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const out = await cp.git(["stash", "store", "-m", subject, commit], { allowFailure: true });
    if (out.status === 0) return true;
    await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
  }
  return false;
}

/**
 * §82.2 (0.6.1) 버리기: drops exactly the entry whose commit is `stash` (as a restore does, found again by its commit). `lost`:
 * another session's entries dropped by mistake on the way that could not be stored back.
 */
export async function dropLeftStash(cp: Git, stash: string): Promise<{ lost?: string[] }> {
  const lost = await dropStash(cp, stash);
  return lost.length > 0 ? { lost } : {};
}

/**
 * `git stash apply --index <stash>` (without `--index` when git cannot put the staged part back on this index), then drops
 * exactly that entry. A failed apply drops nothing. `lost`: another session's entries dropped by mistake on the way that
 * could not be stored back (their commits, still in the repository until git collects them).
 */
export async function applyAndDrop(cp: Git, stash: string): Promise<{ ok: true; lost?: string[] } | { ok: false; line: string }> {
  let out = await cp.git(["stash", "apply", "--index", stash], { allowFailure: true, timeoutMs: 0 });
  if (out.status !== 0 && /conflicts in index|try without --index/i.test(`${out.stderr}\n${out.text}`)) {
    out = await cp.git(["stash", "apply", stash], { allowFailure: true, timeoutMs: 0 });
  }
  if (out.status !== 0) return { ok: false, line: gitErrorLine(out) };
  const lost = await dropStash(cp, stash);
  return lost.length > 0 ? { ok: true, lost } : { ok: true };
}
