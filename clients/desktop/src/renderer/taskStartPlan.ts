/**
 * MARK: task-changes — docs/PROTOCOL.md §82.4 on Windows: the task sheet's choices and what it says before Start. How the
 * task starts (a new branch in this window, a new folder, or the current branch as it is — the rule's, else the project's
 * last, else Settings › Tasks), the values it makes (the base branch, the branch name, the workbench folder), each editable
 * with its suggestion a click away, and what Start would run into — from the engine's `task_start_check` (§82.3) and this
 * window's state — each with its fix, never a dead end: uncommitted changes (leave them / bring them / a new folder), a
 * pending review or Claude working, a branch already there, this task's workbench, a folder already there (the free one is
 * used), a name git refuses, a folder that cannot be made. During the run a refusal marks the step that failed and offers
 * its fix. Pure (taskStartPlan.test.ts); the strings are §82.5's.
 */
import type { BranchSwitchBlocker, TaskStartCheckEvent } from "@reviewgate/engine";
import { t } from "./i18n";
import type { TaskRule, TaskStartChanges, TaskStartWay } from "../shared/taskStartSettings";
import { patternLines, patternVariables, startNames, taskStartRef, templateVariables, type StartStepId, type TaskReadResult, type TaskStartSpec } from "./taskRules";

/** `task_start_check`'s answer without its envelope. */
export type StartCheck = Omit<TaskStartCheckEvent, "type" | "id">;

/** What the sheet chose — the run reads it again at each try, so what a fix changed goes into the next one. */
export type StartChoices = {
  way: TaskStartWay;
  /** The base the user picked (null: the rule's / Settings' — `<remote>/<base>`, fetched first; `from` "": the current branch). */
  base: { from: string; fetch: boolean } | null;
  /** The branch name the user typed (null: the suggestion; a `{name}` left in it is filled in after the read). */
  branch: string | null;
  /** 그 브랜치 열기: the branch is there and the run opens it (a switch here; a workbench checks it out anyway). */
  existing: boolean;
  /** The workbench folder: the user's, or the free one the sheet chose (null: the rule's / the location's, checked by the run). */
  folder: string | null;
  /** Uncommitted changes and a new branch here: left on the current branch or brought (null: asked when there are any). */
  changes: TaskStartChanges | null;
  /** A failed fetch is refused (not silently replaced by the local copy): the sheet offers the local copy itself. */
  requireFetch: boolean;
};

// ---------------------------------------------------------------- how it starts

/** The way the sheet preselects: the matching rule's, else the project's last, else Settings › Tasks; only "current" without git. */
export function preselectWay(spec: Pick<TaskStartSpec, "rule" | "where">, last: TaskStartWay | null, git: boolean | null = null): TaskStartWay {
  if (git === false) return "current";
  if (spec.rule) return spec.rule.where;
  return last ?? spec.where;
}

/** The segmented choice's words. */
export function wayLabel(way: TaskStartWay): string {
  switch (way) {
    case "branch":
      return t("New branch · this window");
    case "workbench":
      return t("New folder · workbench");
    case "current":
      return t("Current branch as it is");
  }
}

/** The line under the choice (and its tooltip). `from`: the base branch; `current`: the branch checked out now. */
export function wayDescription(way: TaskStartWay, o: { from: string | null; current: string | null }): string {
  switch (way) {
    case "branch":
      return t("Makes a branch from {0}; this window switches to it", o.from ?? o.current ?? "HEAD");
    case "workbench":
      return t("A folder, branch and window of its own — this folder's changes stay as they are");
    case "current":
      return t("No new branch, no switch: starts on {0}", o.current ?? "HEAD");
  }
}

/**
 * Why a way cannot start on `base` from this window (null: it can). A workbench goes on any git base (§75.10: another one
 * through an engine on it); a new branch or the current branch only in this window's own repository (or a window with none,
 * which becomes the base); a base without git (`git` false) only as it is.
 */
export function wayBlocker(way: TaskStartWay, base: string | null, windowRoot: string | null, samePath: (a: string, b: string) => boolean, name: (p: string) => string, git: boolean | null = null): string | null {
  if (!base) return t("Choose the base project");
  if (git === false && way !== "current") return t("Not a git repository");
  if (way === "workbench" || !windowRoot || samePath(base, windowRoot)) return null;
  return way === "branch"
    ? t("A new branch is made in this window's own project — choose {0}, or start the task in a workbench", name(windowRoot))
    : t("The current branch is this window's own project's — choose {0}, or start the task in a workbench", name(windowRoot));
}

// ---------------------------------------------------------------- the branch name

/** Why git would not take `raw` (trimmed) as a new branch name (`git check-ref-format --branch`); null: it would. */
export function branchNameProblem(raw: string): string | null {
  const name = raw.trim();
  if (!name) return t("Enter a branch name");
  if (name === "@" || name === "HEAD") return t("Can't be a branch name: {0}", name);
  if (name.startsWith("-")) return t("A branch name can't start with -");
  for (const ch of name) {
    if (/\s/u.test(ch)) return t("A branch name can't contain spaces");
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) return t("A branch name can't contain control characters");
    if ("~^:?*[\\".includes(ch)) return t("Not allowed in a branch name: {0}", ch);
  }
  if (name.includes("..")) return t("Not allowed in a branch name: {0}", "..");
  if (name.includes("@{")) return t("Not allowed in a branch name: {0}", "@{");
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) return t("A branch name can't start or end with / or contain //");
  const parts = name.split("/");
  if (parts.some((p) => p.startsWith("."))) return t("No part of a branch name can start with .");
  if (parts.some((p) => p.endsWith(".lock"))) return t("No part of a branch name can end with .lock");
  if (name.endsWith(".")) return t("A branch name can't end with .");
  return null;
}

/** A name still waiting for a value (`feature/{project}/{number}` before the read). */
export const hasPlaceholder = (text: string): boolean => /\{[A-Za-z_][A-Za-z0-9_]*\}/.test(text);

/** `<name>-2`, `-3`, … — the first one no branch has. */
export function freeBranchName(name: string, taken: readonly string[]): string {
  const used = new Set(taken);
  for (let n = 2; n < 1000; n++) {
    const next = `${name}-${n}`;
    if (!used.has(next)) return next;
  }
  return `${name}-${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------- the base branch

/** The bases the picker lists: the suggestion, the remote-tracking branches (the remote's default first), then the local ones. */
export function baseOptions(local: readonly string[], remotes: readonly string[], remoteDefault: string | null, suggested: string | null): string[] {
  const out: string[] = [];
  const add = (name: string | null) => {
    if (name && !out.includes(name)) out.push(name);
  };
  add(suggested);
  add(remoteDefault);
  remotes.forEach(add);
  local.forEach(add);
  return out;
}

/** What a picked base means for the run: a remote-tracking one (`origin/develop`, or `<remote>/…` of a known remote) is fetched first. */
export function baseRef(name: string, remotes: readonly string[]): { from: string; fetch: boolean } {
  const n = name.trim();
  const known = new Set(remotes.map((r) => r.split("/")[0]!));
  const remote = remotes.includes(n) || (n.includes("/") && known.has(n.slice(0, n.indexOf("/"))));
  return { from: n, fetch: remote };
}

/**
 * §82.3 (0.6.1): the remote of a remote-tracking branch (`upstream/x` → `upstream`) when it is not origin — a fork's upstream:
 * a branch made from it does not track it (ReviewGate pushes to origin). Null for origin or no remote.
 */
export function otherRemoteOf(remote: string): string | null {
  const slash = remote.indexOf("/");
  const name = slash > 0 ? remote.slice(0, slash) : "";
  return name && name !== "origin" ? name : null;
}

/**
 * 0.6.1: the names the remote-tracking branches stand for (`origin/feature/x` → `feature/x`) — a free name next to a branch
 * only on the remote avoids them too, so it is not another remote-only branch (as the Mac).
 */
export function remoteBranchNames(remotes: readonly string[]): string[] {
  return remotes.map((r) => (r.includes("/") ? r.slice(r.indexOf("/") + 1) : "")).filter((n) => n.length > 0);
}

/** "Only on the remote", naming the remote when it is not origin (as the Mac). */
export function onRemoteOnlyText(remote: string): string {
  const other = otherRemoteOf(remote);
  return other ? t("That branch is only on {0}, not on origin", other) : t("That branch is on the remote only");
}

/** The tooltip of "<remote>에서 시작": made from it and tracking it — or, from another remote than origin, not tracking it. */
export function fromRemoteHelp(remote: string): string {
  return otherRemoteOf(remote)
    ? t("Makes the branch from {0} without tracking it — pushes go to origin. The latest is fetched first", remote)
    : t("Makes the branch from {0} so it tracks it — the latest is fetched first", remote);
}

/** The copy a failed fetch can start from instead (가지고 있는 <base>로 시작): `from` when the check listed it, else the local branch of its name. */
export function localCopyOf(from: string, local: readonly string[], remotes: readonly string[]): string | null {
  if (remotes.includes(from)) return from;
  const slash = from.indexOf("/");
  const short = slash >= 0 ? from.slice(slash + 1) : from;
  return local.includes(short) ? short : null;
}

// ---------------------------------------------------------------- the sheet's values (§82.4 item 2)

/** The values the user changed in the sheet (each back to its suggestion with ↺). `noFetch`: 가지고 있는 <base>로 시작. */
export type SheetEdits = { base?: string; noFetch?: boolean; branch?: string; folder?: string };

/**
 * The base branch the sheet shows: the user's pick (a remote-tracking one fetched first, unless they chose the copy here),
 * else the suggestion — the rule's base on the remote, else the remote's default (§75.3); `from` null: the current branch.
 */
export function sheetBase(
  spec: Pick<TaskStartSpec, "base">,
  edits: SheetEdits,
  remotes: readonly string[],
  remoteDefault: string | null,
  branchRemote: string | null = null,
): { suggested: { from: string | null; fetch: boolean }; picked: { from: string; fetch: boolean } | null; from: string | null; fetches: boolean } {
  const suggested = taskStartRef(spec.base, remoteDefault, remotes);
  // §82.3 (0.6.1): the task branch's copy on the remote (`branch.remote`) — known as of the last fetch — is fetched first
  // even when the remote list does not show it (as the Mac).
  const fetchable = branchRemote ? [...remotes, branchRemote] : remotes;
  const picked = edits.base === undefined ? null : edits.base ? { from: edits.base, fetch: baseRef(edits.base, fetchable).fetch && !edits.noFetch } : { from: "", fetch: false };
  return { suggested, picked, from: picked ? picked.from || null : suggested.from, fetches: picked ? picked.fetch : suggested.fetch && !!suggested.from };
}

/**
 * The names the sheet shows: the suggestion (the rule's or Settings', `{name}` until the task is read) and the user's own
 * over it — a later suggestion (the read, a new rule) never overwrites what they typed. `ruleFolder`: the rule's folder
 * rendered with the branch shown (so it follows the branch); "" without one.
 */
export function sheetNames(
  spec: TaskStartSpec,
  base: string,
  values: Record<string, string>,
  edits: SheetEdits,
  /** §75.4: the task read ahead (taskPreRead.ts), its values in the suggestion before Start. */
  read: TaskReadResult | null = null,
): { suggested: string; branch: string; rendered: string; ruleFolder: string; taskId: string | null } {
  const suggested = startNames(spec, read, values, base).branch;
  const named = startNames(spec, read, values, base, { branch: edits.branch ?? null });
  // `rendered`: the branch as the run makes it (a typed `{name}` filled in once the task is read).
  return { suggested, branch: edits.branch ?? suggested, rendered: named.branch, ruleFolder: named.folder, taskId: named.values.id || null };
}

/**
 * The workbench folder the field shows: the user's own, else the rule's (rendered with the branch shown), else the engine's
 * default for that branch (`checked`), else the location's preview — every suggestion follows the branch until the folder
 * is edited.
 */
export function sheetFolder(edited: string | undefined, ruleFolder: string, checked: string | null, location: string): { folder: string; suggested: string } {
  const suggested = ruleFolder || checked || location;
  return { folder: edited ?? suggested, suggested };
}

/** What Start sends — the choices of the sheet as it is (`plan`: what the checks decided). */
export function sheetChoices(o: { way: TaskStartWay; picked: { from: string; fetch: boolean } | null; edits: SheetEdits; plan: StartPlan; changes: TaskStartChanges; changesPicked: TaskStartChanges | null }): StartChoices {
  return {
    way: o.way,
    base: o.picked,
    branch: o.edits.branch?.trim() || null,
    existing: o.way === "branch" && o.plan.existing,
    folder: o.way === "workbench" ? (o.plan.folder ?? (o.edits.folder?.trim() || null)) : null,
    // Shown before Start: Start always sends the answer. Not known yet (no answer from the engine): the run checks and asks.
    changes: o.plan.asksChanges ? o.changes : o.changesPicked,
    requireFetch: true,
  };
}

// ---------------------------------------------------------------- the workbench folder

const lastPart = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

const isFullPath = (p: string) => p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(p);

/**
 * Why a folder the user typed cannot be the new workbench's (null: it can): it needs a full path — a relative one would land
 * wherever the engine runs, and the location's preview (`…/<repo>-…/…`) is not one. A `{name}` in it is filled in later.
 */
export function folderPathProblem(raw: string): string | null {
  const p = raw.trim();
  return !p || p.includes("…") || !isFullPath(p) ? t("Enter the new folder's full path") : null;
}

/** The folder "선택…" makes in the picked one: the branch's last part, folder-safe (the engine's free folder rule's parts). */
export function folderNameFor(branch: string): string {
  const tail = branch.split("/").filter(Boolean).pop() ?? "";
  return tail.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "task";
}

/** "폴더가 이미 있어서 <name>(으)로 만들어요". */
export const movedFolderText = (path: string): string => t("The folder is taken — making {0} instead", lastPart(path));

/** "<name>(으)로 만들기" — a folder that turned out taken during the run, made as the free one next to it. */
export const makeFolderLabel = (path: string): string => t("Make {0} Instead", lastPart(path));

/**
 * §82.4 item 7: a rule's folder template without a per-task part — none of `{id}`, `{branch}`, `{title}`, or a pattern
 * line's last capture (where a link puts the task's own key or number; one before it, such as a project key, is the same
 * for every task of that project) — renders the same folder for every task. The fix appends `-{id}` (the task's key or
 * number). Null: it has one, or the rule names no folder (the location setting's folder is per task). A branch rule too:
 * the sheet can start any rule's task in a new folder, with this folder.
 */
export function folderTemplateWarning(rule: Pick<TaskRule, "match" | "branch" | "folder">): { suffix: string; fix: string } | null {
  const folder = rule.folder?.trim() ?? "";
  if (!folder) return null;
  const used = templateVariables(folder);
  const taskCaptures = patternLines(rule.match).map((line) => patternVariables(line).at(-1)).filter((v): v is string => !!v);
  if (used.some((v) => v === "id" || v === "branch" || v === "title" || taskCaptures.includes(v))) return null;
  const suffix = "-{id}";
  return { suffix, fix: `${folder.replace(/[\\/]+$/, "")}${suffix}` };
}

// ---------------------------------------------------------------- the checks before Start (§82.4 item 3)

/** This window's state when it shows the base project: what blocks a switch, and a new branch from HEAD. */
export type WindowFacts = { switchBlocker: BranchSwitchBlocker | null; createBlocker: BranchSwitchBlocker | null };

export type StartNotice =
  /** Uncommitted changes and a new branch here: leave them (default) / bring them, or start in a new folder. */
  | { kind: "changes"; count: number; current: string; choice: TaskStartChanges }
  /** A pending review or Claude working in this window stands in the way of a branch here. */
  | { kind: "busy"; review: number | null }
  /** The branch exists: 그 브랜치 열기 (`opening`: Start opens it) / 다른 이름 쓰기. */
  | { kind: "branchExists"; name: string; free: string; opening: boolean }
  /**
   * The branch is only on the remote (§82.3 `branch.remote`, 0.6.1): start from it (the base) / 다른 이름 쓰기 — `from`: the base
   * is it already (said, nothing waits); else Start waits (a new branch of that name from another base would part from it).
   */
  | { kind: "branchOnRemote"; name: string; remote: string; free: string; from: boolean }
  /** The branch is the one checked out here (a workbench cannot have it too): 지금 브랜치 그대로 / 다른 이름 쓰기. Start waits. */
  | { kind: "onBranch"; name: string; free: string }
  /** The branch is checked out in another folder: 열기 (that folder) / 다른 이름 쓰기. */
  | { kind: "otherFolder"; path: string; free: string }
  /** This task's workbench is there: 열기 (Start is off). */
  | { kind: "taskWorkbench"; path: string; free: string }
  /** The folder is taken: the free one next to it is made — 바꾸기. */
  | { kind: "folderMoved"; path: string; wanted: string }
  /** The name git refuses (said under the field). */
  | { kind: "branchName"; why: string }
  /** No folder can be made there (said under the field). */
  | { kind: "folder"; why: string };

/** What the user chose in the sheet so far. */
export type SheetChoice = {
  way: TaskStartWay;
  /** The branch the run makes (the user's, else the suggestion — `{name}` while a value is unknown). */
  branch: string;
  /** The base a new branch starts from (null: the current branch, HEAD). */
  from: string | null;
  changes: TaskStartChanges;
  /** 그 브랜치 열기 was chosen: Start opens the branch that is there. */
  opening: boolean;
  /** The workbench folder the user typed (absent: the suggestion — the rule's, the engine's default). */
  folder?: string;
};

export type StartPlan = {
  notices: StartNotice[];
  /** Why Start is off (null: it can start). */
  blocker: string | null;
  /** The workbench folder to make when it is not the one asked about (the free one next to a taken folder). */
  folder: string | null;
  /** A new branch here opens the branch that is there (`switch_branch`) — chosen, or the one checked out already. */
  existing: boolean;
  /** Uncommitted changes go with this start (Start sends the choice). */
  asksChanges: boolean;
};

/**
 * The notices between the fields and the steps, in order, and what Start does. `check`: the engine's answer for these
 * values (null: none yet — nothing is said, the run checks again); `win`: this window's state when it shows the base.
 */
export function startChecks(c: SheetChoice, check: StartCheck | null, win: WindowFacts | null, samePath: (a: string, b: string) => boolean): StartPlan {
  const plan: StartPlan = { notices: [], blocker: null, folder: null, existing: false, asksChanges: false };
  const block = (why: string) => (plan.blocker ??= why);
  if (c.way === "current") return plan;
  const name = c.branch.trim();
  const named = name.length > 0 && !hasPlaceholder(name);
  const b = named && check?.branch?.name === name ? check.branch : null;
  // An emptied name is a name to fix — never the suggestion the run would make in its place.
  if (named || !name) {
    const why = branchNameProblem(name) ?? (b && !b.valid ? t("Git doesn't take {0} as a branch name", name) : null);
    if (why) {
      plan.notices.push({ kind: "branchName", why });
      block(why);
      return plan;
    }
  }
  const free = () => freeBranchName(name, check?.branches ?? []);
  const onBranch = () => {
    plan.notices.push({ kind: "onBranch", name, free: free() });
    block(t("You're on this branch now"));
  };
  const onRemote = (br: NonNullable<StartCheck["branch"]>) => {
    if (br.exists || !br.remote) return;
    const from = c.from === br.remote;
    plan.notices.push({ kind: "branchOnRemote", name, remote: br.remote, free: freeBranchName(name, [...(check?.branches ?? []), name, ...remoteBranchNames(check?.remotes ?? [])]), from });
    if (!from) block(onRemoteOnlyText(br.remote));
  };
  if (c.way === "branch") {
    const onIt = named && !!check && check.current === name;
    const elsewhere = b?.worktree && check && !samePath(b.worktree, check.path) ? b.worktree : null;
    // The changes first (as the Mac): what Start does with them is chosen here, whatever else waits.
    const dirty = !onIt && !!check && check.uncommitted > 0;
    if (dirty) {
      plan.notices.push({ kind: "changes", count: check!.uncommitted, current: check!.current ?? "HEAD", choice: c.changes });
      plan.asksChanges = true;
    }
    if (onIt) onBranch(); // nothing to make or switch: 지금 브랜치 그대로 is the way
    else if (elsewhere) {
      plan.notices.push({ kind: "otherFolder", path: elsewhere, free: free() });
      block(t("Open in another folder"));
    } else if (b?.exists) {
      plan.notices.push({ kind: "branchExists", name, free: free(), opening: c.opening });
      if (c.opening) plan.existing = true;
      else block(t("That branch already exists"));
    } else if (b) onRemote(b);
    // The engine's guard for this start (§82.1): a switch, a base, or changes set aside touch the tree — a pending review
    // or a turn refuses them; a branch from HEAD that keeps the changes in place waits only for a turn (§61).
    const touches = plan.existing || c.from !== null || (dirty && c.changes === "leave");
    const guard = !onIt && win ? (touches ? win.switchBlocker : win.createBlocker) : null;
    if (guard && guard.kind !== "dirtyWorktree") {
      plan.notices.push({ kind: "busy", review: guard.kind === "pendingReview" ? guard.count : null });
      block(busyText(guard.kind === "pendingReview" ? guard.count : null));
    }
    return plan;
  }
  // A new folder: the user's folder must be a full path; this task's workbench (the branch checked out in a worktree, or
  // the folder is its worktree) is opened; a branch checked out right here cannot be a workbench's too.
  const typed = c.folder !== undefined ? folderPathProblem(c.folder) : null;
  if (typed) {
    plan.notices.push({ kind: "folder", why: typed });
    block(typed);
    return plan;
  }
  if (b?.worktree && check && samePath(b.worktree, check.path)) {
    onBranch();
    return plan;
  }
  if (b?.worktree) {
    plan.notices.push({ kind: "taskWorkbench", path: b.worktree, free: free() });
    block(t("This task already has a workbench"));
    return plan;
  }
  if (b) onRemote(b);
  const f = check?.folder;
  if (!f) return plan;
  if (f.state === "worktree" && f.branch === name) {
    plan.notices.push({ kind: "taskWorkbench", path: f.path, free: free() });
    block(t("This task already has a workbench"));
  } else if (f.state === "taken" || f.state === "file" || f.state === "worktree") {
    if (f.free) {
      plan.notices.push({ kind: "folderMoved", path: f.free, wanted: f.path });
      plan.folder = f.free;
    } else {
      const why = t("Can't make the workbench there: {0}", f.path);
      plan.notices.push({ kind: "folder", why });
      block(why);
    }
  } else if (f.state === "unwritable") {
    const why = t("Can't make the workbench there: {0}", f.path);
    plan.notices.push({ kind: "folder", why });
    block(why);
  }
  return plan;
}

/**
 * The check as far as it speaks for this start's folder: a folder the rule or the user gives (`given`) that was not asked
 * about (`asked` absent — a `{value}` still unknown, or no full path yet) is never the location's default folder the engine
 * answered about: its free neighbour would skip the rule's folder. The run checks the real one at Start.
 */
export function checkForFolder(check: StartCheck | null, given: string, asked: string | undefined): StartCheck | null {
  if (!check || !given.trim() || asked) return check;
  const { folder: _default, ...rest } = check;
  return rest;
}

/** The pending review / Claude working line. */
export function busyText(review: number | null): string {
  return review !== null ? t("{0} changes wait for review in this window", review) : t("Claude is working in this window");
}

/** A long branch name in a button's words, its middle left out (the tooltip has it whole) — as the Mac's: the choices and fixes stay inside the sheet. */
export function shortName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 30 ? `${chars.slice(0, 14).join("")}…${chars.slice(-14).join("")}` : name;
}

/** The uncommitted changes line. */
export const changesText = (count: number): string => t("Uncommitted changes ({0})", count);

/** The leave / bring choice's words, and their tooltips. */
export function changesLabel(choice: TaskStartChanges, current: string): string {
  return choice === "leave" ? t("Leave Them on {0}", current) : t("Bring Them to the New Branch");
}
export function changesHelp(choice: TaskStartChanges, current: string): string {
  return choice === "leave"
    ? t("Sets them aside on {0} — back on {0}, Restore puts them back", current)
    : t("They come along to the new branch — if a file differs there too, nothing changes and you choose again");
}

// ---------------------------------------------------------------- a refusal during the run (§82.4 item 4)

/** What a failed step offers in place (besides its message). */
export type StartFix =
  /** The fetch failed (offline / a VPN): 다시 시도 · 가지고 있는 <local>로 시작 (`local` null: none here). */
  | { kind: "fetch"; local: string | null }
  /**
   * The changes could not come along for these files: <current>에 두기로 시작 · 새 폴더로 시작. `left`: they were being left
   * (a file the ignore patterns keep is in the way) — bringing would meet the same files: 새 폴더로 시작 only.
   */
  | { kind: "bring"; paths: string[]; left: boolean }
  /** The changes could not be set aside: 새 브랜치로 가져가기로 시작 · 새 폴더로 시작. */
  | { kind: "stash" }
  /** Uncommitted changes and no answer yet (no check before Start): the choice, then 계속 — the run's own count when it knows. */
  | { kind: "changes"; count?: number; current?: string }
  /** A pending review / Claude working: 리뷰로 가기 · 다시 시도 · 새 폴더로 시작. */
  | { kind: "busy"; review: boolean }
  /** The folder was taken after all: <free>(으)로 만들기 · 바꾸기 (`free` null: none found). */
  | { kind: "folder"; taken: string; free: string | null }
  /** The branch is there: 그 브랜치 열기 · 다른 이름 쓰기. */
  | { kind: "branchExists"; name: string }
  /** The branch is only on the remote (0.6.1): <remote>에서 시작 · 다른 이름 쓰기. */
  | { kind: "branchOnRemote"; remote: string }
  /** The branch is the one checked out here: 지금 브랜치 그대로 · 다른 이름 쓰기. */
  | { kind: "onBranch"; name: string }
  /** The branch is checked out in another folder: 열기 · 다른 이름 쓰기. */
  | { kind: "otherFolder"; path: string }
  /** The branch name: 이름 바꾸기. */
  | { kind: "branchName" }
  /** Anything else: 다시 시도. */
  | { kind: "retry" };

/**
 * The step a refusal belongs to, its fix, and its words when §82.5 has them (null: the refusal's own). `create_branch`
 * checks its guard and the name before it fetches, so only `fetch_failed` is the fetch's; anything else is the create's.
 * `changes`: what the start sent about uncommitted changes.
 */
export function startFailure(
  r: { code: string; detail: string; paths?: string[]; error: string },
  o: { from: string | null; local: readonly string[]; remotes: readonly string[]; changes?: TaskStartChanges | null },
): { step: StartStepId; fix: StartFix; message: string | null } {
  switch (r.code) {
    case "fetch_failed":
      return { step: "fetch", fix: { kind: "fetch", local: o.from ? localCopyOf(o.from, o.local, o.remotes) : null }, message: t("Couldn't get the latest code: {0}", r.detail || r.error) };
    case "changes_conflict":
      return { step: "create", fix: { kind: "bring", paths: r.paths?.length ? r.paths : r.detail.split(", ").filter((p) => p && p !== "…"), left: o.changes === "leave" }, message: null };
    case "stash_failed":
      return { step: "create", fix: { kind: "stash" }, message: null };
    case "switch_blocked":
      if (r.detail === "dirtyWorktree") return { step: "create", fix: { kind: "changes" }, message: null };
      return { step: "create", fix: { kind: "busy", review: r.detail.startsWith("pendingReview") }, message: null };
    case "path_exists":
      return { step: "create", fix: { kind: "folder", taken: r.paths?.[0] ?? r.detail, free: null }, message: null };
    case "invalid_branch_name":
      return { step: "create", fix: { kind: "branchName" }, message: null };
    case "branch_failed": {
      const exists = /already exists/i.test(r.error) ? (/'([^']+)'/.exec(r.error)?.[1] ?? null) : null;
      return { step: "create", fix: exists ? { kind: "branchExists", name: exists } : { kind: "retry" }, message: exists ? t("That branch already exists") : null };
    }
    default:
      return { step: "create", fix: { kind: "retry" }, message: null };
  }
}

/** The refusals of §82 in the user's words; null: not one of them. */
export function changesRefusalText(code: string, detail: string, paths: readonly string[] = []): string | null {
  switch (code) {
    case "changes_conflict": {
      const files = paths.length > 0 ? paths : detail.split(", ").filter((p) => p && p !== "…");
      if (files.length === 0) return t("Your changes can't come along — the new branch changes the same files. Nothing changed.");
      return files.length > 1
        ? t("Your changes to {0} and {1} more can't come along — the new branch changes them too. Nothing changed.", files[0]!, files.length - 1)
        : t("Your changes to {0} can't come along — the new branch changes it too. Nothing changed.", files[0]!);
    }
    case "stash_failed":
      return detail ? t("Couldn't set your changes aside — nothing changed: {0}", detail) : t("Couldn't set your changes aside — nothing changed");
    case "stash_not_found":
      return t("Those changes are no longer set aside — they were put back or removed");
    case "restore_conflict": {
      const first = paths[0] ?? "";
      const more = Math.max(paths.length - 1, 0);
      if (detail === "local") {
        return more > 0
          ? t("{0} and {1} more files have changes here — commit them first. The changes stay set aside.", first, more)
          : t("{0} has changes here — commit it first. The changes stay set aside.", first);
      }
      return more > 0
        ? t("{0} and {1} more files changed on this branch since and don't merge cleanly. The changes stay set aside.", first, more)
        : t("{0} changed on this branch since and doesn't merge cleanly. The changes stay set aside.", first);
    }
    case "restore_failed":
      return t("Couldn't put the changes back — they stay set aside: {0}", detail);
    default:
      return null;
  }
}

/** What a made (or opened) branch did with the changes (`create_branch` / `switch_branch {changes}`'s reply), for the toast. */
export function changesOutcomeText(reply: unknown, current: string): string | null {
  const changes = (reply as { changes?: unknown } | null)?.changes;
  if (changes === "left") return t("Your changes were left on {0} — switch back to it to restore them", current);
  if (changes === "brought") return t("Your changes came along to the new branch");
  return null;
}

/** §82.4 item 6: the notice's tooltip — when they were left and their files. */
export function leftChangesHelp(entry: { at: string | null; paths: readonly string[]; fileCount?: number }, when: (iso: string) => string): string {
  // 0.6.1: "N more" of all its files (`fileCount`), past the 50 `paths` lists.
  const all = Math.max(entry.fileCount ?? entry.paths.length, entry.paths.length);
  const files = entry.paths.slice(0, 10).join("\n") + (all > 10 ? `\n${t("{0} more", all - Math.min(entry.paths.length, 10))}` : "");
  return entry.at ? `${t("Left {0}", when(entry.at))}\n${files}` : files;
}

/**
 * 0.6.1: how many files an entry holds — the engine's `fileCount`; from an older engine `paths` when it was not cut at 50 (nor
 * empty: a list git could not read); null when unknown, and then no number is said.
 */
export function leftFileCount(entry: { paths: readonly string[]; fileCount?: number }): number | null {
  if (entry.fileCount !== undefined) return entry.fileCount;
  return entry.paths.length > 0 && entry.paths.length < 50 ? entry.paths.length : null;
}
