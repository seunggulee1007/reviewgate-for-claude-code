/**
 * MARK: terminal-guard — docs/PROTOCOL.md §57.8: the PreToolUse guard of a terminal chat. Claude Code's TUI keeps its own
 * permission flow (its modes, rules and classifier), and it decides every other call — git that changes the repository
 * (a commit, a push, a merge, a checkout, …) included. On top of it ReviewGate blocks a git command that throws away
 * uncommitted work or rewrites the remote (§46 `destructiveGitReason`, which reads the line as git does: chains, pipes,
 * `bash -c` / `sh -c` / `eval`, substitutions, `xargs`, `find -exec`, `git -C`), and makes the TUI ask the user — in every
 * mode — before an edit the review does not see (outside the project, a nested repository, `.git`, Claude Code's settings).
 */
import { destructiveGitReason, type GitProbe } from "./gitDestructive.js";
import { isClaudeMemoryFile, isOutsideRoot } from "./hooks.js";
import { editScopeReason } from "./reviewScope.js";

/** What the guard answers a PreToolUse with (null: nothing — the TUI's own permission flow decides). */
export type GuardDecision = { decision: "ask" | "deny"; reason: string };

export const TERMINAL_GIT_DENY_REASON =
  "ReviewGate blocked this git command: it throws away uncommitted work or rewrites the remote, which the review cannot " +
  "bring back. Do not run it or a workaround; ask the user in the chat whether they want it run.";
export const terminalEditAskReason = (message: string): string => `ReviewGate: ${message} Confirm this edit.`;
export const terminalEditNoAskReason = (message: string): string =>
  `ReviewGate blocked this edit: ${message} In this permission mode Claude Code cannot ask the user — ask them in the chat first.`;

/** Modes in which Claude Code never shows its permission dialog: an `ask` there would not reach the user. */
const NO_ASK_MODES: ReadonlySet<string> = new Set(["bypassPermissions", "dontAsk"]);

export type BashGuardOptions = {
  /** Where the command runs (the hook's `cwd`). */
  cwd: string;
  /** The checkpoint root (the review's paths are relative to it). */
  root: string;
  /** Repo-relative paths still under review. */
  reviewPaths: ReadonlySet<string>;
  probe?: GitProbe;
};

/** A Bash command: deny what destroys work (§46); null for everything else — the TUI's own permission flow decides. */
export async function terminalBashDecision(command: string, o: BashGuardOptions): Promise<GuardDecision | null> {
  const destroys = await destructiveGitReason(command, { cwd: o.cwd, root: o.root, reviewPaths: o.reviewPaths, ...(o.probe ? { probe: o.probe } : {}) });
  return destroys ? { decision: "deny", reason: TERMINAL_GIT_DENY_REASON } : null;
}

export type EditGuardOptions = {
  root: string;
  scratchDirs?: readonly string[] | undefined;
  mode?: string | undefined;
  /** A plan file (plan mode) or Claude's memory: never asked for. */
  isPlanFile?: (file: string) => boolean;
};

/** An edit tool's target the review does not see (§33.3 `editScopeReason`): ask; null for a file of the review. */
export function terminalEditDecision(file: string, o: EditGuardOptions): GuardDecision | null {
  if (o.isPlanFile?.(file) || isClaudeMemoryFile(file)) return null;
  const reason = editScopeReason(file, o.root, isOutsideRoot, [], o.scratchDirs);
  if (!reason) return null;
  const message = reason.message;
  return o.mode !== undefined && NO_ASK_MODES.has(o.mode)
    ? { decision: "deny", reason: terminalEditNoAskReason(message) }
    : { decision: "ask", reason: terminalEditAskReason(message) };
}
