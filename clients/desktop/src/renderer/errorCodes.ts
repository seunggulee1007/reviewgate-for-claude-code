/**
 * The one place error / refusal codes become words (docs/PROTOCOL.md §19.6). Clients localize on `code` and fall
 * back to the engine's `message` / `error` text for a code they do not know. English strings are the i18n keys
 * (ko.extra.json / ko.json hold the Korean).
 */
import type { EditBlock } from "@reviewgate/engine";
import { blockedText } from "./fileEdit/editModel"; // §83
import { unavailableText } from "./diagnostics/buildModel"; // §85.3
import { currentLanguage, t } from "./i18n";
import { gateText, requestChangesUnavailableText } from "./gateText"; // MARK: wave4d w4d-windows
import { cliChangeText } from "./sessionTools"; // MARK: wave3 desktop-session
import { longWorkErrorText } from "./longWork"; // MARK: wave4 w4-longwork
import { chatMoveNoticeText } from "./chatMove"; // MARK: wave4b w4b-follow
import { autoModeErrorText, autoModeRefusalText } from "./autoMode"; // MARK: wave4b w4b-auto
import { scopeRowText } from "./scopeNotices"; // MARK: r1-scope
import { gitNoticeText } from "./gitNotices"; // MARK: r1-git
import { reviewFlowNoticeText } from "./rejectSchedule"; // MARK: r2-review-flow (M32)
import { terminalStartRefusal } from "./terminalStrip"; // MARK: terminal-win (§57.17)
import { folderTooLargeText, notGitRepoReason, trackFailedText } from "./noGit"; // §59
import { gitSyncRefusalText } from "./gitSync"; // MARK: git-sync (§68)
import { changesRefusalText } from "./taskStartPlan"; // MARK: task-changes (§82)

/** `error` event codes (§19.6 "Claude CLI / API failures" + "Other engine error codes"). */
export const ERROR_EVENT_CODES = [
  "auth_required",
  "usage_limit",
  "rate_limited",
  "api_error",
  "api_retrying",
  "cli_start_slow",
  "session_crashed",
  "cli_not_found",
  "cli_not_executable",
  "session_start_failed",
  "send_failed",
  "plan_followup_failed",
  "extensions_init_timeout",
  "unprompted_blocked",
  "project_open_failed",
  "git_init_failed",
  // §59: a folder tracked without git could not be reopened on its hidden repository (the git-init prompt is back)
  "folder_too_large",
  "track_failed",
  "collect_failed",
  "refresh_failed",
  "revert_failed",
  "branch_failed",
  "workbench_failed",
  "commit_failed",
  "command_failed",
  "side_failed",
  "mcp_auth_required",
  "mcp_failed",
  // MARK: wave1 desktop-session — §29 / §30 / §32 / §33.4
  "session_id_in_use",
  "resume_not_found",
  "resume_failed",
  "peer_release_failed",
  "lfs_missing",
  "worktree_blocked",
  "worktree_outside_review",
  // MARK: wave3 desktop-session — §36.8 the notice of a CLI that changed since the last session
  "cli_version_changed",
  // MARK: wave4 w4-longwork — §38.2 the tool-call limit and hooks (`cli_warning` / `cli_notice` show the CLI's own words, unlocalized)
  "max_turns",
  "hook_failed",
  "hook_blocked",
  // MARK: wave4b w4b-follow — §39.4 a chat that moved in (info), a followed move that did not happen (warning)
  "chat_moved_in",
  "chat_moved_in_disk",
  "chat_move_failed",
  // MARK: wave4b w4b-auto — §39.5 what auto mode blocked, an auto mode the CLI cannot run
  "auto_mode_denied",
  "auto_mode_unavailable",
  // MARK: r1-git — §46 / §31.3 what Claude's git commands did
  "git_stashed",
  "claude_committed",
  "claude_moved_head",
  "reject_committed",
  // MARK: r2-review-flow — M32 (§34.2) a reject while Claude works
  "reject_scheduled",
  "reject_applied",
  "reject_changed_again",
  "review_first_blocked", // §64: a call denied while files wait for the review
] as const;

/** `result{ok:false}` refusal codes (§19.6 "Refusal codes"). */
export const REFUSAL_CODES = [
  "auto_mode_unavailable", // MARK: wave4b w4b-auto (§39.5)
  "binary_file",
  "branch_in_use",
  "cannot_remove_current",
  "cannot_remove_main",
  "collect_failed",
  "commit_failed",
  "detached_head",
  "diff_mismatch",
  "empty_base",
  "empty_message",
  "empty_note",
  "empty_title",
  "engine_disposed",
  "file_changed_since_review",
  // §83 project_file / save_file (the editor says the first two in its own words, fileEdit/EditPane.tsx)
  "file_changed_on_disk",
  "file_not_editable",
  "file_not_found",
  "file_unreadable",
  "invalid_text",
  "not_a_file",
  "write_failed",
  // §84 list_dir (the folder tree says a gone folder by dropping it, the rest beside the folder with a retry)
  "invalid_path",
  "not_a_folder",
  "list_dir_failed",
  // §85.3 the compile check (needs_consent opens the question instead, diagnostics/buildStore.ts)
  "build_check_unavailable",
  "build_check_needs_consent",
  "invalid_consent",
  "build_check_consent_failed",
  // §85.9 ESLint's consent (invalid_consent is the compile check's too)
  "lint_consent_failed",
  "gate_closed",
  "git_identity_missing",
  "git_init_not_needed",
  // §59 track_without_git / a command that needs a real repository
  "folder_unsafe",
  "folder_too_large",
  "track_failed",
  "not_a_git_repo",
  "history_trees_gone",
  "invalid_branch_name",
  "invalid_mode",
  "locked_by_other_session",
  "no_hunks",
  "no_plan",
  "no_project",
  "no_remote",
  "no_review",
  "no_session",
  "not_a_changed_file",
  // §32 (wave1 desktop-review): a reverted batch held a file whose content was never captured
  "not_captured",
  "not_in_history_entry",
  "not_pending",
  "notes_pending",
  "nothing_to_commit",
  "nothing_to_push",
  "nothing_to_retry",
  "partial_reject_unsupported",
  "path_exists",
  "plan_followup_failed",
  // MARK: a-gitflow — §61 pr_create
  "pr_no_commits",
  "pr_same_branch",
  // MARK: git-sync — §68 git_fetch / git_pull (gitSync.ts has their words)
  "fetch_failed",
  "pull_blocked",
  "pull_no_upstream",
  "pull_in_progress",
  "pull_diverged",
  "pull_would_overwrite",
  "pull_rebase_blocked",
  "pull_rebase_failed",
  "pull_conflict", // sweep 2 d.2
  "pull_failed",
  "invalid_extra", // §68.5 commit.extraPaths
  "push_behind", // sweep 2 d.1
  "push_failed",
  "request_changes_unavailable",
  "refresh_failed",
  "revert_failed",
  "branch_failed",
  "workbench_failed",
  "reverting",
  "review_pending",
  "session_busy",
  "session_current",
  "session_running",
  "stale_diff",
  "starting",
  "switch_blocked",
  // MARK: task-changes — §82 a task start's uncommitted changes (left / brought) and 되돌리기 (taskStartPlan.ts has their words)
  "changes_conflict",
  "stash_failed",
  "stash_not_found",
  "restore_conflict",
  "restore_failed",
  "unknown_command",
  "unknown_history_entry",
  "unknown_hunk",
  "unknown_pr_file",
  // §60 pr_comment (the PR conversation's composer shows these under itself)
  "no_pr_selected",
  "empty_body",
  "pr_comment_failed",
  // MARK: wave1 desktop-perms — §33.1: the card's request is no longer open (a toast; the card turns "handled")
  "unknown_permission_request",
  "unknown_worktree",
  "unsupported_remote",
  "worktree_dirty",
  "worktree_head_changed",
  "worktree_locked",
  "command_failed",
  // §21 side questions
  "empty_question",
  "question_too_long",
  "unknown_side_thread",
  "side_busy",
  "side_limit",
  "side_no_answer",
  "side_no_anchor",
  "side_draft_failed",
  "invalid_promote",
  "invalid_plan_file", // MARK: wave5 w5-fixes — §43.5: the basis menu's plan_follow
  "send_failed",
  // §35.1: a send / peer_accept whose snapshot A failed for want of git-lfs is refused with it (the banner's words)
  "lfs_missing",
  "cli_not_found",
  "cli_not_executable",
  // MARK: wave2 desktop-flow — §34.10
  "range_unavailable",
  "invalid_since",
  "no_live_turn",
  "not_a_live_file",
  // MARK: terminal-win — §57.1 / §57.17: a terminal chat's refusals (terminalStrip.ts has their words)
  "terminal_chat",
  "terminal_unsupported",
  "terminal_not_current",
  "terminal_cli_too_old",
  "terminal_hooks_disabled",
  "no_turn",
  // §22 MCP servers
  "invalid_mcp_name",
  "invalid_mcp_scope",
  "invalid_mcp_config",
  "unknown_mcp_server",
  "mcp_unsupported",
  "mcp_failed",
  "mcp_cli_failed",
  "terminal_failed",
  // §23–27 composer
  "invalid_mention",
  "too_many_mentions",
  "list_files_failed",
  "too_many_attachments",
  "attachment_type",
  "attachment_too_large",
  "attachment_invalid",
  "unknown_attachment",
  "invalid_model",
  "invalid_effort",
  "set_model_failed",
  "invalid_rewind_mode",
  "unknown_turn",
  "rewind_unavailable",
  "focus_too_long",
  // MARK: wave1 desktop-session — §29 peer messages
  "peer_none",
  "peer_inbox_changed",
  "peer_unsupported",
  "peer_release_failed",
  "peer_dismiss_failed",
  "invalid_peer_mode",
  // MARK: wave3 desktop-session — §36.7–36.9
  "extensions_on",
  "cli_session_running",
  // MARK: §49 Run as Task — `workbench_create {task}`
  "invalid_task",
  "task_handoff_failed",
  // §67.1 /add-dir and §67.2 `!` (terminal_chat is listed above)
  "dir_empty_path",
  "dir_path_too_long",
  "dir_not_found",
  "dir_not_directory",
  "dir_is_project",
  "dir_already_added",
  "dir_too_many",
  "dir_busy",
  "dir_not_added",
  "empty_command",
  "command_too_long",
  "shell_busy",
  "shell_running",
  "turn_running",
  "no_shell_running",
  // §70.3 /export and /copy
  "export_empty",
  "export_empty_path",
  "export_path_too_long",
  "export_exists",
  "export_failed",
  "invalid_copy_n",
  "no_response",
  // §70.4 Alt+T
  "invalid_thinking",
  "set_thinking_failed",
  // §72.2 /output-style
  "unknown_output_style",
  "invalid_output_style",
  "local_settings_off",
  "output_style_unsupported",
  "output_style_failed",
  // §72.3 /plugin and /reload-plugins
  "invalid_plugin_target",
  "invalid_plugin_action",
  "invalid_plugin_scope",
  "plugins_turn_running",
  "plugins_reloading",
  "plugins_reload_unsupported",
  "plugins_reload_failed",
] as const;

/** The detail fields an `error` event may carry (engine `ErrorDetails`). */
export type ErrorInfo = {
  code?: string;
  /** §22: the MCP server of `mcp_auth_required` / `mcp_failed`. */
  server?: string;
  message: string;
  resetAt?: string;
  attempt?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  status?: number | null;
  // MARK: wave1 desktop-session — §30 / §33.4 detail fields
  /** §30: the CLI's own first stderr line (fatal session errors, resume notices). */
  detail?: string;
  exitCode?: number | null;
  signal?: string | null;
  /** §30: the chat a resume notice is about. */
  sessionId?: string;
  /** §33.4: the tool, folder and branch of a worktree notice. */
  toolName?: string;
  path?: string;
  branch?: string;
  /** MARK: r1-scope — §33.4 `worktree_outside_review` of a command: what it changed in `path` (relative to it). */
  files?: string[];
  // MARK: wave3 desktop-session
  /** §36.8: the `cli_version_changed` notice's versions. */
  cli?: { from: string | null; to: string; verified: boolean };
  // MARK: wave4 w4-longwork
  /** §38.2 `max_turns`: the limit the turn hit; `hook_failed`: the hook's name. */
  maxTurns?: number;
  hookName?: string;
};

/** How the window presents an `error` event (ErrorBanner / HUD / plan card). */
export type ErrorPresentation =
  /** `api_retrying`: a transient HUD chip, no banner, no transcript row. */
  | "retrying"
  /** `cli_start_slow`: a non-sticky hint banner. */
  | "startSlow"
  /** `plan_followup_failed`: the plan card comes back with the reason. */
  | "planFailed"
  /** `auth_required`: banner with the `claude /login` instructions. */
  | "auth"
  /** `side_failed` (§21): shown in its side thread, not as a window banner. */
  | "side"
  /** `mcp_auth_required` (§22): banner with a sign-in action for `server`. */
  | "mcpAuth"
  /** `session_crashed` / `cli_not_found` / `cli_not_executable` / `session_start_failed` / `session_id_in_use`: a fatal banner with the way back. */
  | "fatalSession"
  // MARK: wave1 desktop-session — notices (M4): never a red failure, never a paused queue or a "needs you" notification
  /** `resume_not_found` / `resume_failed` (§30): something already handled — an information banner. */
  | "info"
  /** `worktree_blocked` / `worktree_outside_review` (§33.4), `peer_release_failed` (§29), `unprompted_blocked` (§18): a warning. */
  | "warning"
  // MARK: wave3 desktop-session
  /** `cli_version_changed` (§36.8): a transcript row only — the banner comes from `session.cli`, never a second one. */
  | "row"
  | "banner";

export function presentationOf(code: string | undefined): ErrorPresentation {
  switch (code) {
    case "api_retrying":
      return "retrying";
    case "cli_start_slow":
      return "startSlow";
    case "plan_followup_failed":
      return "planFailed";
    case "auth_required":
      return "auth";
    case "side_failed":
      return "side";
    case "mcp_auth_required":
      return "mcpAuth";
    case "session_crashed":
    case "cli_not_found":
    case "cli_not_executable":
    case "session_start_failed":
    case "session_id_in_use":
      return "fatalSession";
    case "resume_not_found":
    case "resume_failed":
    case "chat_moved_in": // MARK: wave4b w4b-follow (§39.4)
    case "chat_moved_in_disk":
      return "info";
    case "worktree_blocked":
    case "peer_release_failed":
    case "unprompted_blocked":
    case "chat_move_failed": // MARK: wave4b w4b-follow (§39.4)
      return "warning";
    // MARK: r1-scope — §33.4: what already ran outside the review is a chat row (with its folder's actions), never a banner
    case "worktree_outside_review":
      return "row";
    // MARK: wave3 desktop-session — §36.8
    case "cli_version_changed":
      return "row";
    // MARK: wave4 w4-longwork — §38.2: the tool-call limit is a warning banner ([이어서 계속]); hooks / the CLI are rows only
    case "max_turns":
      return "warning";
    case "hook_failed":
    case "hook_blocked":
    case "cli_warning":
    case "cli_notice":
      return "row";
    // MARK: wave4b w4b-auto — §39.5: gray rows only
    case "auto_mode_denied":
    case "auto_mode_unavailable":
      return "row";
    // MARK: r1-git — §46: gray rows only
    case "git_stashed":
    case "claude_committed":
    case "claude_moved_head":
    case "reject_committed":
      return "row";
    // MARK: r2-review-flow — M32: gray rows only
    case "reject_scheduled":
    case "reject_applied":
    case "reject_changed_again":
    case "review_first_blocked": // §64
      return "row";
    default:
      return "banner";
  }
}

/** §32 `lfs_missing`: the command that installs git-lfs on this platform (copied from the banner). */
export function lfsInstallCommand(platform: string = defaultPlatform()): string {
  return platform === "darwin" ? "brew install git-lfs && git lfs install" : "git lfs install";
}

function defaultPlatform(): string {
  const g = globalThis as { window?: { rg?: { platform?: string } } };
  return g.window?.rg?.platform ?? "darwin";
}

/**
 * M05b (§39.4): Claude moved its own folder (EnterWorktree / ExitWorktree) and the chat did not follow — the row says where
 * it went and offers the move (the Mac's words, SessionNotices). Null for any other tool.
 */
function followRowText(toolName: string | undefined, path: string | undefined): string | null {
  if (toolName === "EnterWorktree") {
    return path
      ? t("Claude went into a worktree: {0}. Its work there is outside this window's review — move this chat there to review it there.", path)
      : t("Claude went into a worktree. Its work there is outside this window's review.");
  }
  if (toolName === "ExitWorktree" && path) {
    return t("Claude went back to the folder it came from: {0}. What it does next is outside this window's review — move this chat there to review it there.", path);
  }
  return null;
}

/** §33.4 `worktree_blocked` in words — the tool Claude reached for decides the sentence. */
function worktreeBlockedText(toolName: string | undefined, branch: string | undefined): string {
  if (toolName === "EnterWorktree") {
    return branch
      ? t("Claude tried to work in a separate worktree ('{0}'), so it was blocked — this window's review would not see that work.", branch)
      : t("Claude tried to work in a separate worktree, so it was blocked — this window's review would not see that work.");
  }
  if (toolName === "Workflow") return t("The Workflow tool runs its agents outside this window, so it was blocked.");
  if (toolName === "Agent" || toolName === "Task") return t("A subagent in isolation (worktree) mode was blocked.");
  return t("Claude tried to work outside this folder (another worktree), so it was blocked — this window's review would not see that work.");
}

/** A reset time in the user's local time: "오후 2:30" today, "10월 21일 오후 2:30" another day. */
export function resetTimeText(iso: string, opts: { now?: Date; timeZone?: string } = {}): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const locale = currentLanguage() === "ko" ? "ko" : "en";
  const tz = opts.timeZone ? { timeZone: opts.timeZone } : {};
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { ...tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  const sameDay = day(d) === day(opts.now ?? new Date());
  const fmt = new Intl.DateTimeFormat(locale, sameDay ? { ...tz, hour: "numeric", minute: "2-digit" } : { ...tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return fmt.format(d);
}

/** "재시도 중 (2/10)…" — the HUD chip of `api_retrying`. */
export function retryChipText(attempt: number | undefined, maxRetries: number | undefined): string {
  if (attempt !== undefined && maxRetries !== undefined) return t("Retrying ({0}/{1})…", attempt, maxRetries);
  if (attempt !== undefined) return t("Retrying ({0})…", attempt);
  return t("Retrying…");
}

const httpSuffix = (status: number | null | undefined) => (typeof status === "number" ? ` (HTTP ${status})` : "");

/** An `error` event in words: a known `code` localized, an unknown one (or none) → the engine's `message`. */
export function errorEventText(ev: ErrorInfo, opts: { now?: Date; timeZone?: string; platform?: string } = {}): string {
  const longWork = longWorkErrorText(ev); // MARK: wave4 w4-longwork (§38.2)
  if (longWork !== null) return longWork;
  const auto = autoModeErrorText(ev); // MARK: wave4b w4b-auto (§39.5)
  if (auto !== null) return auto;
  const git = gitNoticeText(ev); // MARK: r1-git (§46)
  if (git !== null) return git;
  const flow = reviewFlowNoticeText(ev); // MARK: r2-review-flow (M32)
  if (flow !== null) return flow;
  const withDetail = (summary: string) => (ev.message ? `${summary}: ${ev.message}` : summary);
  switch (ev.code) {
    case "auth_required":
      return t("Claude login required");
    case "usage_limit": {
      const at = ev.resetAt ? resetTimeText(ev.resetAt, opts) : null;
      return at ? t("Claude usage limit reached — it resets at {0}.", at) : t("Claude usage limit reached — try again once it resets.");
    }
    case "rate_limited": {
      const at = ev.resetAt ? resetTimeText(ev.resetAt, opts) : null;
      return at ? t("Claude API rate limit hit — try again after {0}.", at) : t("Claude API rate limit hit — wait a moment, then send again.");
    }
    case "api_error":
      return t("Claude API error{0} — try again in a moment. If it keeps happening, check status.anthropic.com.", httpSuffix(ev.status));
    case "api_retrying":
      return retryChipText(ev.attempt, ev.maxRetries);
    case "cli_start_slow":
      return t("Claude Code is slow to start. A VPN / proxy, the plugin marketplace or MCP servers may be holding it up — still waiting.");
    case "session_crashed":
      return t("The Claude session ended unexpectedly.");
    case "cli_not_found":
      return t("Claude Code (claude) was not found. Install it, or choose the program in Settings.");
    case "cli_not_executable":
      return t("The claude program could not be found — choose claude.exe in Settings.");
    case "session_start_failed":
      // §30: the CLI's own words go on the banner's second line (`detail`), not into the sentence.
      return t("Claude Code exited right after it started.");
    case "send_failed":
      return withDetail(t("The message could not be sent to Claude"));
    case "plan_followup_failed":
      return t("The plan answer could not be sent to Claude — the plan is still waiting. Answer it again to retry.");
    case "extensions_init_timeout":
      return t("Extensions took too long to load, so the session started without them.");
    case "unprompted_blocked":
      return withDetail(t("A turn Claude Code started on its own was blocked"));
    case "project_open_failed":
      return withDetail(t("The project could not be opened"));
    case "git_init_failed":
      return withDetail(t("The git repository could not be initialized"));
    case "folder_too_large": // §59: "folder_too_large:files — …"
      return folderTooLargeText(/^folder_too_large:(\w+)/.exec(ev.message ?? "")?.[1] ?? "");
    case "track_failed":
      return trackFailedText(ev.message ?? "");
    case "collect_failed":
      return withDetail(t("The changes could not be collected"));
    case "refresh_failed":
      return withDetail(t("Refresh failed"));
    case "revert_failed":
      return withDetail(t("The files could not be reverted"));
    case "branch_failed":
      return withDetail(t("The branch operation failed"));
    case "workbench_failed":
      return withDetail(t("The workbench operation failed"));
    case "commit_failed":
      return withDetail(t("The commit failed"));
    case "command_failed":
      return withDetail(t("The command failed"));
    case "side_failed":
      return withDetail(t("The side question failed"));
    case "mcp_auth_required":
      return ev.server ? t("MCP server {0} needs you to sign in.", ev.server) : t("An MCP server needs you to sign in.");
    case "mcp_failed":
      return ev.server ? t("MCP server {0} failed: {1}", ev.server, ev.message) : withDetail(t("The MCP server failed"));
    // MARK: wave1 desktop-session — §29 / §30 / §32 / §33.4
    case "session_id_in_use":
      return t("This chat could not be continued. Start a new chat.");
    case "resume_not_found":
      return t("Claude Code has no record of this chat any more (cleaned up after 30 days, or deleted), so a new chat was started. The previous chat stays readable in the list.");
    case "resume_failed":
      return t("Claude Code could not load this chat's record, so a new chat was started. The previous chat stays readable in the list.");
    case "peer_release_failed":
      return t("The other session's message could not be handed to Claude. Try again, or decline it.");
    case "lfs_missing":
      return lfsMissingText(opts.platform ?? defaultPlatform());
    case "worktree_blocked":
      return worktreeBlockedText(ev.toolName, ev.branch);
    case "worktree_outside_review":
      return scopeRowText(ev) ?? followRowText(ev.toolName, ev.path) ?? (ev.path ? t("Claude worked where this window's review does not see it: {0}", ev.path) : t("Claude worked where this window's review does not see it."));
    // MARK: wave3 desktop-session — §36.8
    case "cli_version_changed":
      return cliChangeText(ev);
    // MARK: wave4b w4b-follow — §39.4
    case "chat_moved_in":
    case "chat_moved_in_disk":
    case "chat_move_failed":
      return chatMoveNoticeText(ev.code, ev.path, ev.detail) ?? ev.message;
    default:
      return ev.message;
  }
}

/** §32 `lfs_missing` (an error event, or §35.1 a refused send): what is missing and the command that installs it here. */
function lfsMissingText(platform: string): string {
  return platform === "darwin"
    ? t("This repository uses Git LFS, but git-lfs is missing. Run {0} in a terminal, then try again.", lfsInstallCommand("darwin"))
    : t("This repository uses Git LFS, but git-lfs is missing. Install it (git-lfs.com), run {0} in a terminal, then try again.", lfsInstallCommand("win32"));
}

/** MARK: a-gitflow — §61: `switch_blocked:<kind>` — why a branch switch (or a new branch) was refused, per kind (as on the Mac). */
export function switchBlockedText(kind: string): string {
  switch (kind) {
    case "pendingReview":
      return t("Finish the review before switching branches");
    case "dirtyWorktree":
      return t("Working tree has uncommitted changes — commit them before switching branches");
    case "running":
      return t("Claude is working — switch branches when the turn ends");
    default:
      return t("Switching is not possible right now.");
  }
}

/** A refusal (`result{ok:false}`) in words, or null for a code this client does not know. */
export function refusalCodeText(code: string, detail: string, paths?: string[]): string | null {
  const d = detail.trim();
  const sync = gitSyncRefusalText(code, d); // MARK: git-sync (§68)
  if (sync !== null) return sync;
  const changes = changesRefusalText(code, d, paths ?? []); // MARK: task-changes (§82)
  if (changes !== null) return changes;
  switch (code) {
    case "terminal_chat":
    case "terminal_unsupported":
    case "terminal_not_current":
    case "terminal_cli_too_old":
    case "terminal_hooks_disabled":
    case "no_turn":
      return terminalStartRefusal(code, d); // §57.1 / §57.17
    case "auto_mode_unavailable": // MARK: wave4b w4b-auto (§39.5)
      return autoModeRefusalText();
    case "binary_file":
      return t("This is a binary file.");
    case "branch_in_use":
      return t("That branch is already checked out in {0}", d);
    case "cannot_remove_current":
      return t("This window's own workbench cannot be removed from here.");
    case "cannot_remove_main":
      return t("The main workbench cannot be removed.");
    case "collect_failed":
      return t("Retry collecting the changes first");
    case "commit_failed":
      return d ? t("The commit failed: {0}", d) : t("The commit failed");
    case "detached_head":
      return t("Check out a branch first (HEAD is detached).");
    case "diff_mismatch":
    case "unknown_hunk":
      return t("The diff no longer matches the file. Refresh (⌘R) and try again.");
    case "empty_base":
      return t("Choose a base branch.");
    case "empty_message":
      return t("Enter a commit message.");
    case "empty_note":
      return t("Write the note first.");
    case "empty_title":
      return t("Enter a title.");
    case "engine_disposed":
      return t("The engine has shut down — reopen the project.");
    case "file_changed_since_review": {
      const list = paths && paths.length > 0 ? paths.join(", ") : d;
      return t("Changed after the review: {0}. Reverting would discard those changes.", list);
    }
    case "file_changed_on_disk":
      return t("The file changed on disk since you opened it: {0}", d);
    case "file_not_editable":
      return blockedText(d as EditBlock);
    case "file_not_found":
      return t("The file is no longer there: {0}", d);
    case "not_a_file":
      return t("This is not a regular file: {0}", d);
    // §84: the Mac's words (Core FileTreeText.refusal) — the path itself is the row's, so only list_dir_failed says why
    case "invalid_path":
      return t("This path is outside the project");
    case "not_a_folder":
      return t("This folder is no longer in the project");
    case "list_dir_failed":
      return d ? t("Could not list this folder: {0}", d) : t("Could not list this folder");
    case "build_check_unavailable":
      return d ? unavailableText(d.trim(), t) : t("This project has no Gradle or Maven build");
    case "build_check_needs_consent":
      return t("Allow this project's build first — the compile check asks when you press it");
    case "invalid_consent":
      return t("The engine did not understand the answer — try again");
    case "build_check_consent_failed":
      return t("Could not save that the compile check is allowed");
    case "lint_consent_failed":
      return d ? t("Could not remember the permission: {0}", d) : t("Could not remember the permission");
    case "file_unreadable":
      return t("The file could not be read ({0})", d);
    case "invalid_text":
      return t("The text holds a character a file can't store (a NUL or half an emoji) — remove it and save again");
    case "write_failed":
      if (d === "ENOSPC") return t("The disk is full");
      if (/^(EBUSY|EPERM|EACCES)$/.test(d)) return t("Another program is holding the file, or writing to it isn't allowed");
      return t("The file could not be written ({0})", d);
    case "gate_closed":
      // §29: another session's turn is running — the message waits in the queue (composer hint, no banner).
      if (d === "external_turn") return t("It goes out once the other work is done.");
      return gateText(d); // MARK: wave4d w4d-windows (polish-07): the Mac's words, never the raw state
    case "git_identity_missing":
      return t("Git identity is not configured (user.name / user.email).{0}", d ? ` ${d}` : "");
    case "git_init_not_needed":
      return t("This folder is already a git repository.");
    case "folder_unsafe":
      return t("This looks like a large or personal folder — confirm before tracking it without git.");
    case "folder_too_large":
      return folderTooLargeText(d);
    case "track_failed":
      return trackFailedText(d);
    case "not_a_git_repo":
      return notGitRepoReason();
    case "history_trees_gone":
      return t("The snapshots of this round were cleaned up; its diff can no longer be shown.");
    case "invalid_branch_name":
      return t("Not a valid branch name: {0}", d);
    case "invalid_mode":
      return t("Not a permission mode: {0}", d);
    // MARK: §49 Run as Task — nothing is created for an empty / too long task; a failed handoff leaves the worktree
    case "invalid_task":
      return t("Describe the task first (at most 100,000 characters).");
    case "task_handoff_failed":
      return t("The workbench was created, but the task could not be handed to it: {0}", d);
    case "locked_by_other_session":
      return t("Another ReviewGate session (pid {0}) has this project open.", d);
    case "no_hunks":
      return t("Select at least one part to revert.");
    case "no_plan":
      return t("There is no plan waiting for an answer.");
    case "no_project":
      return t("Open a project first (⌘O)");
    case "no_remote":
      return t("The repository has no remote to push to.");
    case "no_review":
      return t("There is no review in progress.");
    case "no_session":
      return t("Session ended — Restart to continue");
    case "not_a_changed_file":
      return t("{0} is not part of the current review.", d);
    case "not_captured":
      return t("Content that was not captured cannot be reverted: {0} — fix it by hand or accept it", paths && paths.length > 0 ? paths.join(", ") : d);
    case "not_in_history_entry":
      return t("{0} is not part of this review round.", d);
    case "not_pending":
      return t("Only files still pending review can be changed.");
    case "notes_pending":
      return t("Send or delete your review notes first");
    case "nothing_to_commit":
      return t("No accepted files to commit.");
    case "nothing_to_push":
      return t("Nothing to push yet.");
    case "nothing_to_retry":
      return t("There is nothing to retry.");
    case "partial_reject_unsupported":
      if (d === "uncaptured") return t("This file's content was not captured, so no part of it can be reverted either");
      return t("This file cannot be reverted in parts — reject the whole file instead.");
    case "path_exists":
      return t("The folder already exists: {0}", d);
    case "plan_followup_failed":
      return d ? t("The plan answer could not be sent to Claude ({0}) — the plan is still waiting. Answer it again to retry.", d) : t("The plan answer could not be sent to Claude — the plan is still waiting. Answer it again to retry.");
    case "push_failed":
      return t("The commit was created but the push failed: {0}", d);
    case "request_changes_unavailable":
      return requestChangesUnavailableText(d); // MARK: wave4d w4d-windows (polish-07)
    case "refresh_failed":
      return d ? t("Refresh failed: {0}", d) : t("Refresh failed");
    case "revert_failed":
      return d ? t("The files could not be reverted: {0}", d) : t("The files could not be reverted");
    case "branch_failed":
      return d ? t("The branch operation failed: {0}", d) : t("The branch operation failed");
    case "workbench_failed":
      return d ? t("The workbench operation failed: {0}", d) : t("The workbench operation failed");
    case "reverting":
      return t("Reverting…");
    case "review_pending":
      return t("Review pending files first");
    case "session_busy":
    case "session_running":
      return t("Claude is working…");
    case "session_current":
      return t("The current chat cannot be deleted.");
    case "stale_diff":
      return t("The diff changed in the meantime. Refresh (⌘R) and try again.");
    case "starting":
      return t("The session is still starting…");
    case "switch_blocked":
      return switchBlockedText(d); // MARK: a-gitflow — §61
    case "pr_same_branch":
      return d ? t("You're on {0}, the base branch — create a branch for this work first", d) : t("This is the base branch — create a branch for this work first");
    case "pr_no_commits":
      return t("This branch has no commits since {0}", d);
    case "unknown_command":
      return t("This engine does not support the command — update ReviewGate.");
    case "unknown_history_entry":
      return t("This review round is no longer in the history.");
    case "unknown_pr_file":
      return t("That file is not part of the pull request.");
    case "no_pr_selected":
      return t("Open a pull request first.");
    case "empty_body":
      return t("Write a comment first.");
    case "pr_comment_failed":
      return d ? t("The comment could not be posted: {0}", d) : t("The comment could not be posted.");
    case "unknown_permission_request":
      return t("This permission request was already handled");
    case "unknown_session":
      return t("No such chat: {0}", d);
    case "unknown_worktree":
      return t("No such workbench: {0}", d);
    case "unsupported_remote":
      return t("The origin remote is not a GitHub URL: {0}", d);
    case "worktree_dirty":
      return t("The workbench has uncommitted changes.");
    case "worktree_head_changed":
      return t("Its commits changed since it was ticked");
    case "worktree_locked":
      return t("The workbench is in use by another session (pid {0}).", d);
    case "command_failed":
      return d ? t("The command failed: {0}", d) : t("The command failed");
    case "empty_question":
      return t("Type a question first.");
    case "question_too_long":
      return t("The question is too long (at most 20,000 characters).");
    case "unknown_side_thread":
      return t("This side thread no longer exists.");
    case "side_busy":
      return t("This side thread is still answering — wait for it or cancel it.");
    case "side_limit":
      return t("Three side questions are already running — wait for one to finish.");
    case "side_no_answer":
      return t("There is no answer to summarize yet.");
    case "side_no_anchor":
      return t("This thread is not about a file, so it cannot become a review note — send it as a message instead.");
    case "side_draft_failed":
      return d ? t("The summary could not be written: {0}", d) : t("The summary could not be written.");
    case "invalid_promote":
      return t("Choose message or review note.");
    case "invalid_plan_file": // MARK: wave5 w5-fixes — §43.5
      return t("That plan file cannot be read any more — choose another one");
    case "send_failed":
      return d ? t("The message could not be sent to Claude: {0}", d) : t("The message could not be sent to Claude");
    case "lfs_missing":
      return lfsMissingText(defaultPlatform());
    case "cli_not_found":
      return t("Claude Code (claude) was not found. Install it, or choose the program in Settings.");
    case "cli_not_executable":
      return t("The claude program could not be found — choose claude.exe in Settings.");
    case "invalid_mcp_name":
      return t("Not a valid server name: letters, digits, _ . - only (start with a letter or digit, at most 64).");
    case "invalid_mcp_scope":
      return t("Choose where to add the server: this session, project or user.");
    case "invalid_mcp_config":
      return d ? t("The server settings are not valid: {0}", d) : t("The server settings are not valid.");
    case "unknown_mcp_server":
      return t("No such MCP server: {0}", d);
    case "mcp_unsupported":
      return t("This session cannot manage MCP servers — update Claude Code.");
    case "mcp_failed":
      return d ? t("The MCP server operation failed: {0}", d) : t("The MCP server operation failed.");
    case "mcp_cli_failed":
      return d ? t("claude mcp failed: {0}", d) : t("claude mcp failed.");
    case "terminal_failed":
      return d ? t("No terminal could be opened: {0}", d) : t("No terminal could be opened.");
    case "invalid_mention":
      return d ? t("This file cannot be mentioned: {0}", d) : t("This file cannot be mentioned.");
    case "too_many_mentions":
      return t("Mention at most 20 files or folders.");
    case "list_files_failed":
      return d ? t("The project's files could not be listed: {0}", d) : t("The project's files could not be listed.");
    case "too_many_attachments":
      return t("Attach at most 5 images.");
    case "attachment_type":
      return d ? t("Only PNG, JPEG, GIF and WebP images can be attached ({0}).", d) : t("Only PNG, JPEG, GIF and WebP images can be attached.");
    case "attachment_too_large":
      return d ? t("Images must be 5 MB or smaller ({0}).", d) : t("Images must be 5 MB or smaller.");
    case "attachment_invalid":
      return d ? t("The image could not be read ({0}).", d) : t("The image could not be read.");
    case "unknown_attachment":
      return t("The image is no longer stored.");
    case "invalid_model":
      return d ? t("Not a model Claude Code knows: {0}", d) : t("Not a model Claude Code knows.");
    case "invalid_effort":
      return d ? t("Not an effort level: {0}", d) : t("Not an effort level.");
    case "set_model_failed":
      return d ? t("The model could not be changed: {0}", d) : t("The model could not be changed.");
    case "invalid_rewind_mode":
      return t("Choose what to rewind: the conversation, the files or both.");
    case "unknown_turn":
      return t("This message can no longer be rewound to.");
    case "rewind_unavailable":
      return d === "files"
        ? t("Claude's file changes from this point on can no longer be put back.")
        : d === "conversation"
          ? t("The conversation can no longer be rewound to this point.")
          : t("This point can no longer be rewound to.");
    case "focus_too_long":
      return t("The focus is too long (at most 2,000 characters).");
    // MARK: wave1 desktop-session — §29 peer messages
    case "peer_none":
      return t("No message from another session is waiting.");
    case "peer_inbox_changed":
      return t("New messages arrived and the list changed. Check it again.");
    case "peer_unsupported":
      return t("This Claude Code cannot hold messages from other sessions — update Claude Code.");
    case "peer_release_failed":
      return d ? t("The message could not be handed to Claude ({0}). It is still waiting — try again or decline it.", d) : t("The message could not be handed to Claude. It is still waiting — try again or decline it.");
    case "peer_dismiss_failed":
      return d ? t("The message could not be declined ({0}). Try again.", d) : t("The message could not be declined. Try again.");
    case "invalid_peer_mode":
      return t("Not a setting for messages from other sessions.");
    // MARK: wave3 desktop-session — §36.7–36.9
    case "extensions_on":
      return t("Extensions are already on — there is nothing to retry.");
    case "cli_session_running":
      return t("That conversation is still running in a terminal — end it there first (two processes on one conversation would corrupt it).");
    // MARK: wave2 desktop-flow — §34.10 diff ranges and live changes
    case "range_unavailable":
      return t("This range is not available for the file ({0}) — the whole review is shown", rangeWords(d));
    case "invalid_since":
      return t("Unknown diff range: {0}", d);
    case "no_live_turn":
      return t("No turn is running — its changes so far are in the review now");
    case "not_a_live_file":
      return t("{0} is not among this turn's changes so far", d);
    // §67.1 /add-dir (the path in the detail is the resolved one)
    case "dir_empty_path":
      return t("Type the directory's path: /add-dir <path>");
    case "dir_path_too_long":
      return t("The path is too long (at most 4,096 characters).");
    case "dir_not_found":
      return t("No such directory: {0}", d);
    case "dir_not_directory":
      return t("Not a directory: {0}", d);
    case "dir_is_project":
      return t("That is the project folder or inside it — Claude works there already ({0})", d);
    case "dir_already_added":
      return t("Already added to this chat ({0})", d);
    case "dir_too_many":
      return t("A chat can have at most 20 added directories.");
    case "dir_busy":
      return t("Wait until Claude's work is done — the chat's directories do not change while it works");
    case "dir_not_added":
      return t("Not a directory added to this chat: {0}", d);
    // §67.2 `!`
    case "empty_command":
      return t("Type a command after the !");
    case "command_too_long":
      return t("The command is too long (at most 10,000 characters).");
    case "shell_busy":
      return t("A shell command is already running — wait for it or stop it");
    case "shell_running":
      return t("Reject is available when the shell command ends");
    case "turn_running":
      return t("Claude is working — run the command once the turn ends");
    case "no_shell_running":
      return t("No shell command is running");
    // §70.3 /export and /copy
    case "export_empty":
      return t("There is nothing in this chat to export yet");
    case "export_empty_path":
      return t("Type a file name after /export");
    case "export_path_too_long":
      return t("The path is too long (at most 4,096 characters).");
    case "export_exists":
      return d ? t("{0} exists already — /export never replaces a file", d) : t("That file exists already — /export never replaces one");
    case "export_failed":
      return t("Could not write the file: {0}", d);
    case "invalid_copy_n":
      return t("Type a number after /copy — /copy 2 copies the answer before the last");
    case "no_response":
      return d === "" || d === "1" ? t("Claude has not answered in this chat yet") : t("This chat has fewer than {0} answers", d);
    // §70.4 Alt+T
    case "invalid_thinking":
      return t("Could not change thinking — the app sent something the engine does not take");
    case "set_thinking_failed":
      return d ? t("Claude Code could not change thinking: {0}", d) : t("Claude Code could not change thinking");
    // §72.2 /output-style (the Mac's words, Core OutputStyleText)
    case "unknown_output_style":
      return t("No output style is called “{0}” — type /output-style to see the list", d);
    case "invalid_output_style":
      return t("Type a style after /output-style — /output-style concise");
    case "local_settings_off":
      return t("This project's chats do not load .claude/settings.local.json (Settings › Extensions), where the style is saved");
    case "output_style_unsupported":
      return t("This Claude Code cannot switch the style from the app — update it, or use a terminal chat");
    case "output_style_failed":
      return t("Claude Code could not switch the style: {0}", d);
    // §72.3 /plugin and /reload-plugins (the Mac's words, Core PluginText)
    case "invalid_plugin_target":
      return t("Type a plugin after the command — name@marketplace");
    case "invalid_plugin_action":
    case "invalid_plugin_scope":
      return t("The app asked Claude Code for something it does not do");
    case "plugins_turn_running":
      return t("Claude is working — reload the plugins once the turn ends");
    case "plugins_reloading":
      return t("The plugins are reloading already");
    case "plugins_reload_unsupported":
      return t("This Claude Code cannot reload its plugins in a chat — start a new chat to load them");
    case "plugins_reload_failed":
      return t("Could not reload the plugins: {0}", d);
    default:
      return null;
  }
}

/** wave2 desktop-flow — a §34.1 `since` in the selector's words (unknown values as sent). */
function rangeWords(since: string): string {
  switch (since) {
    case "review":
      return t("Whole review");
    case "turn":
      return t("This turn");
    case "request":
      return t("Since request");
    case "accepted":
      return t("Since accepted");
    default:
      return since;
  }
}

/** A refusal in words from its parts — unknown code → the engine's `error` text unchanged. */
export function refusalMessage(r: { code: string; error: string; detail: string; paths?: string[] }): string {
  // `command_failed`'s text is the underlying error itself (no `command_failed:` prefix).
  const detail = r.code === "command_failed" && !r.error.startsWith("command_failed") ? r.error : r.detail;
  return refusalCodeText(r.code, detail, r.paths) ?? r.error;
}
