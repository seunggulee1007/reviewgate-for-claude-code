/**
 * Renderer → engine command validation (docs/AUDIT-2026-09-14.md §2.1): only commands a client may
 * issue pass through `rg:cmd` / `rg:request`. `hello` is sent by main itself and `set_settings` is
 * derived from `rg:setSettings` — a renderer forging either (e.g. `claudePath`) is refused.
 */
import type { EngineCommand, EngineCommandType, EngineEvent } from "@reviewgate/engine";

const CLIENT_COMMANDS: ReadonlySet<EngineCommandType> = new Set<EngineCommandType>([
  "open_project",
  "switch_project",
  "close_project",
  "init_repo",
  // §59: review a folder that is no repository through a hidden one outside it
  "track_without_git",
  "cancel_git_init",
  "restart_session",
  "send",
  // §50: a message into the running turn (↩ while Claude works); §50.3: taking it back before Claude reads it
  "steer",
  "steer_take_back",
  // §56.1: /btw — a side question answered apart (own lane)
  "btw_ask",
  // §67.1 /add-dir (the chip's × too) and §67.2 the `!` command between turns
  "add_dir",
  "remove_dir",
  "shell_run",
  "shell_cancel",
  // §70.3 /export and /copy, §70.4 Alt+T
  "export_chat",
  "copy_response",
  "set_thinking",
  // §72.1 /hooks (a read), §72.2 /output-style (the CLI's own settings writer), §72.3 /plugin through `claude plugin`
  // (the engine checks the action, the target and the scope) and /reload-plugins
  "hooks_list",
  "output_styles",
  "output_style_set",
  "plugins_list",
  "plugin_run",
  "plugins_reload",
  "request_changes",
  "interrupt",
  "permission_response",
  "forget_allows",
  // MARK: wave1 desktop-perms — §33.8: the user's Claude Code allow rules (query lane, read-only)
  "permission_rules",
  "set_permission_mode",
  "plan_response",
  // MARK: wave4d w4d-plan — §42.1: the plan file this chat's "plan vs actual" follows
  "plan_follow",
  "accept",
  "accept_all",
  "unaccept", // the Undo of "Accept all"'s toast
  "review_first_allow_turn", // §64 [이번 턴만 허용]
  // §34.6 the running turn's changes so far (reads: the "진행 중 변경" section and its read-only diff)
  "live_changes",
  "live_diff",
  "reject",
  "reject_all",
  // §31.5 (wave1 desktop-review): empty the review list without touching files / dismiss the stale flag
  "finish_review",
  "keep_review",
  "retry_collect",
  "add_note",
  "remove_note",
  "reject_hunks",
  "review_history",
  "history_diff",
  "select_file",
  "full_file",
  "tool_output",
  "branches",
  "switch_branch",
  "create_branch",
  "restore_left_changes", // §82: 되돌리기 — the changes a task start left on this branch
  "drop_left_changes", // §82.2: 버리기 — left changes whose branch is gone
  "task_start_check", // §82.3: what a task start would run into, before Start (read-only, any folder)
  "pr_list",
  "pr_open",
  "pr_close",
  "pr_select_file",
  "pr_add_draft",
  "pr_remove_draft",
  "pr_submit",
  "pr_reply",
  "pr_reload_comments",
  "pr_comment", // §60: a general comment on the PR's conversation
  "task_fetch", // MARK: task-start — §63.1: one GitHub issue for "Start from a task" (gh, the PR lane)
  // MARK: task-rules — §75.2 a rule's task read by Claude through its MCP server (a detached read-only query, side lane);
  // §75.3 the finished workbenches (a read, the workbench lane). Typed by name until the engine's protocol names them.
  "task_read" as EngineCommandType,
  "workbench_done_scan" as EngineCommandType,
  // §69 start without a folder: the folder name preview, the create (mkdir, git init, open) and the remote match
  "project_name",
  "project_create",
  "project_match",
  // §74 clone from git: what a link clones (a read), the clone (git clone with the user's own sign-in, then the open), its stop
  "project_clone_preview",
  "project_clone",
  "project_clone_cancel",
  "accounts",
  "login_in_terminal",
  "workbench_list",
  "workbench_create",
  "workbench_remove",
  "workbench_prune",
  "pr_create",
  "commit",
  "push",
  // MARK: wave3 desktop-flow — §36.11 commit draft, §36.12 workbench preview, §36.13 AI pre-review (read-only forks / reads)
  "commit_draft",
  // §53 commits in meaningful units: the accepted hunks (a read), Claude's proposed split (read-only fork), the commits in order
  "commit_hunks",
  "commit_split_draft",
  "commit_series",
  // MARK: git-sync — §68 fetch (its own lane) and a safe pull of the current branch
  "git_fetch",
  "git_pull",
  "commit_others", // §68.5: the changed files outside the review (a read for the commit dialog)
  "workbench_preview",
  "prereview_start",
  "prereview_cancel",
  "prereview_dismiss",
  // MARK: guide — §79: write the guide (a read-only fork, as the pre-review) and stop it
  "guide_start",
  "guide_cancel",
  "shutdown",
  "refresh",
  "session_list",
  "session_new",
  "session_open",
  "session_rename",
  "session_archive",
  "session_delete",
  "tabs_set",
  // §21 side questions
  "side_ask",
  "side_list",
  "side_cancel",
  "side_close",
  "side_promote_draft",
  "side_promote",
  // §22 MCP servers
  "mcp_status",
  "mcp_reconnect",
  "mcp_toggle",
  "mcp_add",
  "mcp_remove",
  "mcp_auth",
  // §23–28 composer: @-mentions, image attachments, model / effort, rewind, compact
  "list_files",
  "attachment_get",
  "set_model",
  "rewind",
  "compact",
  // MARK: wave1 desktop-session — §29 messages from the user's other Claude sessions
  "peer_accept",
  "peer_dismiss",
  "peer_set",
  // MARK: wave3 desktop-agents — §36.1 a subagent's whole report (a read), §36.2 stop one subagent
  "agent_report",
  "stop_agent",
  // MARK: wave3 desktop-session — §36.7 extensions start, §36.8 CLI versions, §36.9 other Claude sessions
  "retry_extensions",
  "cli_versions",
  "cli_sessions",
  "cli_session_import",
  // MARK: wave4 w4-history — §38.3 older rows of a chat, search over every chat's messages (reads)
  "transcript_page",
  "transcript_search",
  // MARK: wave4b w4b-bigturn — §39.1 save again after a failure, old review history (counts first; removes with apply)
  "retry_save",
  "history_cleanup",
  // MARK: wave4b w4b-follow — §39.4 hand this chat to another worktree of the repository / take the chat handed here
  "chat_move",
  "chat_receive",
  // MARK: wave4c w4c-trust — §41.2 the repository's auto-accept rules, back to pending, undo the last reject
  "set_auto_accept",
  "auto_accept_undo",
  "reject_undo",
  // MARK: wave4c w4c-commit — §41.1 the team's commit format (a read), the PR sheet's draft
  "commit_format",
  "pr_draft",
  // §51 the PR sheet's "Fill with Claude": a read-only fork writes the title / description (nothing is pushed or created)
  "pr_ai_draft",
  // MARK: wave4c w4c-review — §41.3 reads: a past / PR diff's new side ("20줄 더 보기"), an image's two sides
  "history_file_lines",
  "pr_file_lines",
  "file_image",
  // MARK: wave4d w4d-config — §42.3 the project's CLAUDE.md: read, and saved over what was read (the user's own edit)
  "claude_md_read",
  "claude_md_write",
  // MARK: wave5 w5-brain — §43.2 the sub-brain (auto memory): read and watched while the board shows it, one memory's text (reads)
  "brain",
  "brain_read",
  // MARK: wave5 w5-graph — §43.3 the board's code graph (a read) and `graphify update .` (the user's click; one at a time)
  "code_graph",
  "code_graph_build",
  // MARK: wave6 w6-statusline — §44.2 the user's status line: the chat's width and whether it is on screen (a read; the
  // engine runs the user's own statusLine command, the one the terminal runs)
  "status_line",
  // §52 background work: stop a task, Ctrl+B / [백그라운드로], a task's last 64 KB of output
  "task_stop",
  "task_background",
  "task_output",
  // MARK: terminal-win — §57.17: Review now, Continue as Terminal Chat, Cancel a staged Request changes, answer a
  // bridged permission dialog. terminal_spec / terminal_started / terminal_exited
  // stay out: main asks for the spec and reports the PTY itself (the hook token never reaches the renderer).
  "terminal_end_turn",
  "session_continue_terminal",
  // §57.14: [취소] on a terminal chat's staged Request changes
  "terminal_request_cancel",
  // §57.15: [거부] / [한 번 허용] on a terminal chat's permission card (it answers one open hook request by its id)
  "terminal_permission_response",
  // §62 go to definition / find references (read-only searches, own lane); a definition outside the review opens through
  // §47's project_file (a read of one worktree file)
  "find_definition",
  "find_references",
  "project_file",
  // §83: the user's edit of an existing project file (the engine writes it only over the version it was opened with)
  "save_file",
  // §84: the folder tree — one folder's children at a time (a read of what Go to File lists, lane "query")
  "list_dir",
  // §85.1: the editor's / file view's diagnostics of a JS / TS / Vue file (the language server reads the text sent; lane "diag")
  "file_diagnostics",
  // §85.3: the Java / Kotlin compile check — the user's click or save runs the project's own build (only after the user's
  // consent for that root, which the engine keeps); its stop; the consent itself, given or revoked in the app's own dialog
  "build_check",
  "build_check_cancel",
  "build_check_consent",
  // §85.9: ESLint's consent — given (after the app's own question) or revoked by the user for the open project's root; the
  // engine keeps it apart from the compile check's
  "lint_consent",
  // §62: "Find in Project" from the "no definition found" notice (§47's search: read-only, lane "search")
  "project_search",
  // MARK: ide-nav — §65 the symbol index (read-only, lane "nav"): ⌘⇧O / ⌘T, the peek / hover preview, a rebuild
  "document_symbols",
  "workspace_symbols",
  "definition_preview",
  "nav_index_build",
]);

export type Validated = { ok: true; cmd: EngineCommand } | { ok: false; error: string };

/** A plain object whose `type` is in the client allowlist; anything else is refused with a reason. */
export function validateCommand(raw: unknown): Validated {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    return { ok: false, error: "rejected command: not a plain object" };
  }
  const type = (raw as { type?: unknown }).type;
  if (typeof type !== "string") return { ok: false, error: "rejected command: missing type" };
  if (!CLIENT_COMMANDS.has(type as EngineCommandType)) return { ok: false, error: `rejected command: ${type}` };
  return { ok: true, cmd: raw as EngineCommand };
}

/**
 * §57.17: whether an engine event may go to the renderer (`rg:evt`). Never a `terminal_spec`: its env carries the hook
 * token and its argv the hook URL — main asks for it and spawns the PTY itself.
 */
export function forwardsToRenderer(ev: EngineEvent): boolean {
  return ev.type !== "terminal_spec";
}

/** `^https?://` only — `file:`, `smb:`, custom URL handlers etc. never reach the shell (§2.2). */
export function isSafeExternalURL(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

// MARK: polish p-foundation — P4-composer-40
/** The most a copied image may be (its data URL's length): the attachments' 5 MiB limit, base64-encoded, with room. */
export const MAX_IMAGE_DATA_URL = 8_000_000;

/** An image the renderer shows (`data:image/png|jpeg|gif|webp;base64,…`, at most `MAX_IMAGE_DATA_URL` long) — what `rg:copyImage` takes. */
export function isImageDataURL(url: unknown): url is string {
  return typeof url === "string" && url.length <= MAX_IMAGE_DATA_URL && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(url);
}

export type AppOrigin = { fileURL: string; devURL?: string };

/** True when `url` is the app's own page: the renderer html file (any hash / query) or the dev server's origin. */
export function isAppURL(url: string, origin: AppOrigin): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (origin.devURL) {
    try {
      if (u.origin === new URL(origin.devURL).origin && (u.protocol === "http:" || u.protocol === "https:")) return true;
    } catch {
      /* malformed dev URL: only the file is allowed */
    }
  }
  if (u.protocol !== "file:") return false;
  const file = new URL(origin.fileURL);
  return u.host === file.host && decodeURIComponent(u.pathname) === decodeURIComponent(file.pathname);
}
