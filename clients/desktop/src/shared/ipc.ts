/**
 * Renderer ↔ main contract. The engine protocol itself is docs/PROTOCOL.md (`@reviewgate/engine`
 * types); this file only adds the client-side settings shape, the `window.rg` bridge and the
 * menu → renderer messages.
 */
import type { EditBlock, EngineCommand, EngineEvent, PartialSeries, PeerInboundMode, PermissionMode, ReplyFor, SessionCapabilities } from "@reviewgate/engine";
import type { PickedImage } from "./attachments.js";
// MARK: wave3 desktop-flow
import type { PreReviewEffort, WorkbenchProgressEvent, WorkbenchSetup } from "@reviewgate/engine";
import type { WorkbenchSetupReport } from "./flowSettings.js";
import type { NotificationSounds } from "./notificationSounds.js"; // §39.7
import type { CloseGuardExtras } from "./closeGuard.js"; // MARK: polish p-lifecycle (P1-chrome-01)
import type { MenuEnabled } from "./menuState.js"; // MARK: polish p-lifecycle (P1-chrome-09)
import type { ProjectRuns, RunConfig } from "./runConfigs.js"; // MARK: c-panel (§57.18)
import type { TaskRule, TaskStartChanges, TaskStartSettings, TaskStartWay } from "./taskStartSettings.js"; // MARK: task-start (§63, §75, §82)

/** M18: UI theme. "system" follows the OS (`nativeTheme` in main, `prefers-color-scheme` in the renderer). */
export type Appearance = "system" | "light" | "dark";

/** Same keys as the Mac app's `AppSettings` (Core/Sources/ReviewGateCore/Session/AppSettings.swift). */
export type AppSettings = {
  /** M18: "system" | "light" | "dark" (default "system"); drives `nativeTheme.themeSource` and `<html data-theme>`. */
  appearance: Appearance;
  /** §54: the change limit is on (absent / false: off — the engine gets no budget); the numbers apply only then. */
  budgetEnabled?: boolean;
  budgetMaxFiles: number;
  budgetMaxLines: number;
  /** "" = the built-in append (§54: an earlier built-in text stored here reads as "" too). */
  systemPromptAppend: string;
  /** One pattern per line. */
  checkpointIgnorePatterns: string;
  autoAllowBash: boolean;
  /** M16: read-only shell commands (ls, git status, …) never ask (default true). */
  autoAllowReadOnlyBash: boolean;
  /** M16: Claude-style allow patterns, one per line (`Bash(npm test:*)`, `Bash(git *)`). */
  bashAllowPatterns: string;
  /**
   * Per-project allow patterns (same format), keyed by `projectRootHash(root)` — written by the permission
   * card's "Always allow in this project"; the engine gets the global lines plus the open project's.
   */
  projectBashAllowPatterns: Record<string, string>;
  // MARK: wave3 desktop-flow — per repository (the hash of its main worktree's folder; src/shared/flowSettings.ts)
  /** §36.11: the commit message template ("" / absent = none); the engine gets it as `settings.commitTemplate`. */
  projectCommitTemplate?: Record<string, string>;
  /** §36.12: how a new workbench is prepared (absent = defaults); the engine gets it as `settings.workbenchSetup`. */
  projectWorkbenchSetup?: Record<string, WorkbenchSetup>;
  /** §36.14: the command "Send to Claude" on PR comments starts with (`{pr}` = the number) — client only, never sent to the engine. */
  projectPrRespondCommand?: Record<string, string>;
  /** MARK: c-panel — §57.18: the bottom panel's Run tab per repository (src/shared/runConfigs.ts) — client only. */
  projectRunConfigs?: Record<string, ProjectRuns>;
  /** §36.13: the effort "AI pre-review" runs with (default medium). */
  preReviewEffort?: PreReviewEffort;
  // MARK: wave1 desktop-perms — Settings › Permissions (docs/PROTOCOL.md §33.4–33.7); optional so older settings files stay valid.
  /**
   * §33.4: agents that work in another worktree (`isolation`, a Workflow whose agents use it) may run — a card outside auto
   * mode — instead of a deny (M05b: default true, absent = on; next session start).
   */
  allowWorktreeIsolation?: boolean;
  /** §33.5: the user's Claude Code allow rules apply to tools that cannot change files (default true; live). */
  applyUserAllowRules?: boolean;
  /** MARK: r2-skills-side — §33.5 (M20): the user's `Bash(…)` allow rules count like app patterns (default true; live). */
  applyUserBashRules?: boolean;
  /** §33.7: "Allow for session" keys are kept per repository and restored on open (default true since r2 M21). */
  persistSessionAllows?: boolean;
  /**
   * MARK: r2-skills-side — the defaults this file was last saved with (main's `DEFAULTS_VERSION`): an older file's value that
   * was only the default then gives way to a changed default (`persistSessionAllows` false → true). Main writes it, never a renderer.
   */
  defaultsVersion?: number;
  /** OS notifications while the window is in the background (turn done, permission, plan, question, errors). Default true. */
  notifications: boolean;
  /** Play the system sound with those notifications. Default true. */
  notificationSound: boolean;
  loadUserSettings: boolean;
  ghHost: string;
  /** "" → `~/.reviewgate/worktrees`. */
  worktreeRoot: string;
  // MARK: §49 Run as Task
  /** "업무로 실행" in the composer's tools, File › and the sidebar's workbench section (absent = on). */
  runAsTaskEnabled?: boolean;
  /** The branch prefix "Run as Task" suggests — the one the last task branch used (absent: `task/`). */
  taskBranchPrefix?: string;
  // MARK: task-start — §63 (src/shared/taskStartSettings.ts)
  /** "다음부터 바로 시작": a project window opens straight into its chat, no start screen (absent = the start screen shows). */
  skipStartScreen?: boolean;
  /** §69: where New (no folder open) makes each project's folder — "" / absent = `<home>/ReviewGate`; `~/…` or absolute. */
  newProjectParent?: string;
  /** Settings › Tasks: the default every repository without its own uses (absent = the built-in default). */
  taskStartSettings?: TaskStartSettings;
  /** Settings › Tasks of a repository, keyed by `projectRootHash` of its main worktree. */
  projectTaskStartSettings?: Record<string, TaskStartSettings>;
  /** §75.1 Settings › Tasks › Rules: link pattern → read → branch / folder → where (ordered; the first match wins). */
  taskRules?: TaskRule[];
  /** §82: how the task sheet last started a task on a repository (its `projectRootHash`) — the next one's preselection. */
  projectTaskStartMode?: Record<string, TaskStartWay>;
  /** §82: a repository's last answer about uncommitted changes at a task start (absent = leave them on the current branch). */
  projectTaskStartChanges?: Record<string, TaskStartChanges>;
  /** §75.5 Settings › Git & Workbenches: finished workbenches without any warning are removed with their branch (absent = on). */
  autoCleanDoneWorkbenches?: boolean;
  claudePath: string;
  ghPath: string;
  gitPath: string;
  /** Most recent first. */
  recentProjects: string[];
  preferredEditor: "auto" | "vscode" | "idea" | "explorer";
  /** §62 "Open in" — where Open in IDE (Ctrl+Alt+O) opens a file: VS Code, IntelliJ IDEA or the system's default app (absent: VS Code). */
  openInIde?: IdeKind;
  /** §65.8 Settings › Review › Code navigation: Ctrl+click a name peeks its definition in place, or goes to it (absent: peek). */
  navCtrlClick?: "peek" | "jump";
  /** MARK: lsp — §73.5 Settings › Review › Code navigation: Go to Definition / Find References of JS / TS / Vue ask the bundled language server (absent: on). */
  languageServer?: boolean;
  /** M12: "Push to origin" default in the commit dialog. */
  commitPushByDefault: boolean;
  /** M12: trailer line appended to every commit message ("" → none). */
  commitTrailer: string;
  /** MARK: git-sync — §68.4: the quiet fetch on project open / window focus (absent: on). */
  autoFetch?: boolean;
  /** Restart the Claude session once (2 s backoff, at most once per turn) when it dies unexpectedly (default true; §8). */
  autoRestartSession: boolean;
  /** M20: permission mode a NEW session starts in (docs/M20-MODES.md); the live session is switched with `set_permission_mode`. */
  permissionMode: PermissionMode;
  cachedCapabilities: SessionCapabilities | null;
  /** §16: plugins kept off (`name@marketplace`); applied at the next session start (`restart_session`). */
  disabledPlugins: string[];
  /** §16: turn off every settings-file and plugin hook (ReviewGate's own hooks keep running); next session start. */
  disableUserHooks: boolean;
  /** §16: restart without user settings when the CLI has not initialized after this many ms (0 = off; default 20000). */
  extensionsInitTimeoutMs: number;
  /** §21: model of side-question sessions ("" = the main session's model). */
  sideModel?: string;
  /** §21: side questions may use WebFetch / WebSearch (default true). */
  sideAllowWeb?: boolean;
  /** M19: the windows open at the last quit, in order — reopened on launch (docs/M19-MULTIPROJECT.md). */
  openWindows: OpenWindow[];
  /** M19: reopen those windows on launch (default true). */
  reopenLastProjects: boolean;
  /** M15: per-project UI preferences keyed by `projectRootHash(root)` (src/shared/hash.ts). */
  ui?: Record<string, ProjectUI>;
  // MARK: wave1 desktop-session
  /** §29: messages from the user's other Claude sessions — "ask" (default), "auto" (run when idle) or "off"; a project's own choice (`peer_set`) wins. */
  peerInbound?: PeerInboundMode;
  // MARK: wave3 check-clients
  /** §34.9: the user's own test commands, one glob per line (`*` any run, `?` one char); live through `set_settings`. */
  testCommandPatterns?: string;
  // MARK: wave4 w4-longwork
  /** §38.2: the tool-call limit is on (absent / false: off — no limit, the engine gets 0); `maxTurns` applies only then. */
  maxTurnsLimit?: boolean;
  /** §38.2: the tool-call limit's number (10–1000, default 200; kept while off; the engine uses it at the next session start). */
  maxTurns?: number;
  // MARK: wave4b w4b-bigturn
  /** §39.1: untracked files at least this large (MB, 1–100000, default 50) are stubs in snapshots; live. */
  largeFileMB?: number;
  // MARK: wave3 desktop-session
  /**
   * §36.6: "Load local settings (settings.local.json)" per project, keyed by `projectRootHash(root)`; absent = on. Sent as
   * `settings.loadLocalSettings` before the project's `open_project` (src/main/sessionSettings.ts); next session start.
   */
  projectLoadLocalSettings?: Record<string, boolean>;
  // MARK: wave4 w4-safety
  /** daily-12: ask before closing a window / quitting while Claude works or waits for an answer (absent = on). */
  confirmCloseWhileWorking?: boolean;
  // MARK: wave4b w4b-tabs
  /** market-12 (§39.2): every exploration row in the chat instead of one folded "탐색: …" line per run (absent = off). */
  showExploreDetail?: boolean;
  // MARK: wave4b w4-notify
  /** §39.6: one switch per group below `notifications` (absent = on): permission requests · questions · plans / finished work / the rest. */
  notifyWaiting?: boolean;
  notifyTurnEnd?: boolean;
  notifyOther?: boolean;
  /** §39.6: the window's "the OS did not show a notification" banner was closed (Settings keeps the hint). */
  notificationsHintDismissed?: boolean;
  /** §39.7: the sound per kind of notification — "default", "none" or a Windows sound's name (absent: its own default). */
  notificationSounds?: NotificationSounds;
  // MARK: wave4b w4b-side
  /** §40.3: side questions on the web — "off" (absent: the default), "rules" (the sites the user's Claude Code rules allow), "on" (any site). */
  sideWeb?: "off" | "rules" | "on";
  // MARK: wave5 w5-model
  /** §43.4: "auto" picks the model of every message (absent / unknown: "manual", the chip's model); live. */
  modelMode?: "manual" | "auto";
  /** §43.4: how auto picks — "cost", "balanced" (absent / unknown), "quality"; live. */
  modelAutoPolicy?: "cost" | "balanced" | "quality";
  // MARK: §52
  /** §52: background commands and /loop as in the terminal (absent = on); the engine uses it at the next session start. */
  backgroundWork?: boolean;
  /** §52.2: subagents finish inside the turn that started them, as before 0.6 (absent = off); next session start. */
  subagentsInTurn?: boolean;
  /** §64: what waits for the review — "edits" (absent: the default), "prompts", "off"; live. */
  reviewFirst?: "edits" | "prompts" | "off";
  // MARK: guide — §79.7 Settings › Review › 해설 (live: the next run)
  /** §79: write a guide of the round's files after each turn (absent = on). */
  guideAuto?: boolean;
  /** §79.6: the `GuideLanguageId`s the user reads fluently (absent = none; unknown ids are dropped). */
  guideKnownLanguages?: string[];
  /** §79: what a file in a known language gets — "risks" (absent: the default) or "off" (no guide). */
  guideKnownDetail?: "risks" | "off";
  // MARK: wave6 w6-statusline
  /** §44.2: the user's Claude Code status line under the composer (default true; live). */
  showStatusLine?: boolean;
  /**
   * §44.2: the project's own statusLine command (code from the repository) the user allowed there — `{ <projectRootHash(root)>:
   * <sha256 of that command> }`; absent = none of its own runs. Sent as `settings.allowedProjectStatusLine` with the
   * project's settings (src/main/sessionSettings.ts); a changed command no longer matches and is asked about again; live.
   */
  projectStatusLineAllowed?: Record<string, string>;
  // MARK: polish p-foundation — settings the polish lanes add switches for (Settings › 일반) and read
  /** P1-chrome-01: closing the last window or quitting asks first (absent = on; the Mac's `AppSettings.confirmQuit`). */
  confirmQuit?: boolean;
  /** P4-composer-13: Enter sends the message and Shift+Enter starts a new line, as on the Mac (absent = on). */
  returnSends?: boolean;
  /** P5-sheets-49: look for a new release at launch and every 6 hours (absent = on). */
  autoCheckUpdates?: boolean;
  /** MARK: polish p-lifecycle (P5-sheets-49): the release whose banner the user closed with Later (main writes it). */
  dismissedUpdateVersion?: string;
  /** §48 Windows: written as the app quits to install an update, taken once by the next launch (main only). `at`: the
   * quit (ms); `pid`: the installer once it runs — a launch while it still runs leaves the record (src/main/updateInstall.ts). */
  pendingUpdateInstall?: { from: string; to: string; why?: string; at?: number; pid?: number };
  /** §48 Windows (the Mac's P5-sheets-48): the launch after an update's restart reopens the windows once, whatever `reopenLastProjects` says. */
  restoreOnceAfterRelaunch?: boolean;
  // MARK: terminal-win — PROTOCOL §57.17 (terminal-stage3 plan §2.3)
  /** Settings › Session › "Terminal chat (preview)": shows the terminal-chat entry points (absent = off). */
  terminalChatPreview?: boolean;
  /** "New chats open as" — used only while the preview is on (absent = "chat"). */
  newChatKind?: "chat" | "terminal";
  /** The terminal's renderer: WebGL with a DOM fallback ("auto", absent) or the DOM renderer ("off"). */
  terminalGpu?: "auto" | "off";
  /** The shell panel's default shell (absent = "powershell"). */
  terminalShell?: "powershell" | "cmd";
  /** `CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT=1` for a terminal chat's claude (absent = on). */
  terminalFullRepaint?: boolean;
  /** xterm font size, 9…28 (absent = 13). */
  terminalFontSize?: number;
  /** §57.15 "Answer terminal chats' permission prompts in ReviewGate too": the cards over the terminal (absent = on,
   * live). */
  terminalPermissionBridge?: boolean;
  /** §57.13 "Show terminal chats' cost and context": the statusLine tee in each spawn (absent = on, read at each spawn). */
  terminalStatusLine?: boolean;
  /** Filled by the main process (not persisted): the OS locale for `t()`. */
  locale?: string;
};

// MARK: wave4 w4-install
/** Audit daily-17: one recent project as the menus show it (temporary folders already dropped). */
export type RecentProjectEntry = { path: string; exists: boolean };

/**
 * Pane widths (px), sidebar tab, last selected review file and the diff-pane toggle (M16: undefined = auto —
 * collapsed while there is nothing to review), remembered per project.
 */
export type ProjectUI = {
  sidebarWidth?: number;
  chatWidth?: number;
  tab?: "changes" | "prs" | "history";
  selectedPath?: string | null;
  diffCollapsed?: boolean;
  /** §57.5: a terminal chat's split — the terminal's share beside the review panel (0…1; absent: 0.55). */
  terminalReviewSplit?: number;
  /** §57.17: the bottom shell panel's height in px (at least 80; the window keeps 200 above it). */
  terminalPanelHeight?: number;
  /** MARK: c-panel — §57.18: the panel's tab (absent: the terminal); §65.8 "references"; §47 "find" (Find in project). */
  terminalPanelTab?: "terminal" | "output" | "run" | "references" | "find";
  /** M19: the window frame this project was last seen with (clamped to a visible display on restore). */
  bounds?: WindowBounds;
  /** §84: the folder tree's open folders (repo-relative, in the order they were opened). */
  treeExpanded?: string[];
};

/** M19: a window frame in screen coordinates. */
export type WindowBounds = { x: number; y: number; width: number; height: number };

/** M19: one entry of `AppSettings.openWindows` — the project to reopen and the frame it had. */
export type OpenWindow = { path: string; bounds?: WindowBounds };

export type EditorKind = AppSettings["preferredEditor"];
/** §62: where "Open in IDE" opens a file (Settings "Open in"; absent = VS Code). */
export type IdeKind = "vscode" | "idea" | "system";
/** §84: what `revealInProject` / `showItemInFolder` did. */
export type RevealResult = "shown" | "bad_request" | "no_project" | "outside_project" | "not_found";
export type OpenInIdeResult = "opened" | "bad_request" | "no_project" | "outside_project" | "not_a_file" | "failed";

/** The tools whose path can be overridden — only through `pickExecutable` (main's native file dialog). */
export type ExecutableKind = "claude" | "gh" | "git";

export type MenuAction =
  | { type: "open_project" }
  | { type: "open_recent"; path: string }
  | { type: "switch_project" }
  | { type: "new_workbench" }
  // MARK: §49 — File › "업무로 실행…": the New Workbench sheet as "Run as Task" with an empty task
  | { type: "run_as_task" }
  | { type: "settings" }
  | { type: "toggle_sidebar" }
  | { type: "refresh" }
  // MARK: wave3 desktop-flow — §36.14: PR comments handed over by another window ("Send to Claude"), for the composer
  | { type: "composer_draft"; text: string }
  // MARK: wave4b w4b-follow — §39.4: a chat was handed to this window's worktree: take it (`chat_receive`; a refusal is shown here)
  | { type: "chat_receive" }
  // MARK: wave4d w4d-windows — polish-08: Help › Keyboard Shortcuts and the Mac's View menu toggles (keys: docs/SHORTCUTS.md)
  | { type: "shortcuts" }
  | { type: "toggle_diff_pane" }
  | { type: "toggle_agent_panel" }
  | { type: "toggle_side_panel" }
  // MARK: wave5 w5-board — §43.1: View › Agent Board (Ctrl+Alt+B)
  | { type: "toggle_board" }
  // §84: View › 폴더 트리 보기/숨기기 (Ctrl+Shift+E) — the folder tree column at the far left
  | { type: "toggle_folder_tree" }
  // MARK: r2-review-flow — M27: Help › Show Engine Log (the engine log is no line under every composer any more)
  | { type: "show_engine_log" }
  // MARK: polish p-lifecycle — P1-chrome-09 / P2-review-28 / P4-composer-06 / P5-sheets-46: the Mac's Review and Chat menus and
  // Edit › find (a click does what the key does — src/renderer/menuActions.lifecycle.ts)
  | { type: "accept" }
  | { type: "reject" }
  | { type: "next_pending" }
  | { type: "prev_pending" }
  // §81.4: Review › Next Change / Previous Change (Ctrl+Alt+] / Ctrl+Alt+[)
  | { type: "next_change" }
  | { type: "prev_change" }
  | { type: "accept_all" }
  | { type: "reject_all" }
  | { type: "finish_review" }
  | { type: "add_note" }
  | { type: "ask_selection" }
  | { type: "request_changes" }
  | { type: "commit" }
  | { type: "create_pr" }
  | { type: "new_chat" }
  | { type: "close_chat_tab" }
  | { type: "chat_tab"; index: number }
  | { type: "stop" }
  | { type: "find_chat" }
  | { type: "find_diff" }
  // §34.11: View › Split Diff (Ctrl+Alt+L)
  | { type: "diff_layout" }
  // P1-chrome-20: View › the sidebar's tabs (Ctrl+Alt+1–3)
  | { type: "sidebar_tab"; tab: "changes" | "history" | "prs" }
  // P1-chrome-28: File › Go to File… (Ctrl+P) / Find in Project… (Ctrl+Shift+F) — handled by lane p-window
  | { type: "quick_open" }
  | { type: "project_search" }
  // P1-chrome-06: File › Close Project (it asks first — P1-chrome-03)
  | { type: "close_project" }
  // MARK: terminal-win — §57.17: Chat › New Terminal Chat / New Chat (Classic) / Continue as Terminal Chat (while the preview
  // is on and a PTY is available), View › Toggle Terminal Panel (Ctrl+`, whenever the shell panel is available)
  | { type: "new_terminal_chat" }
  | { type: "new_classic_chat" }
  | { type: "continue_as_terminal" }
  | { type: "toggle_terminal_panel" }
  // §9 Chat › New Chat in a Workbench… (Ctrl+Alt+W, the renderer's key)
  | { type: "new_chat_in_workbench" }
  // §65.8 Navigate: the symbol palettes, the References tab's next / previous, Back / Forward, Rebuild Symbol Index;
  // §65.9 Search Everywhere on one of its tabs
  | { type: "nav_palette"; mode: "fileSymbols" | "everywhere"; tab?: "all" | "classes" | "files" | "symbols" }
  | { type: "nav_reference"; dir: 1 | -1 }
  | { type: "nav_history"; dir: "back" | "forward" }
  | { type: "nav_rebuild_index" };

// MARK: polish p-foundation — P5-sheets-44
/**
 * One line of the empty window's checklist: `ok`, or what is missing; `detail` — a version, an account, why it failed.
 * MARK: polish p-lifecycle (P5-sheets-44, src/main/readiness.ts): ok → the Claude Code version ("2.1.31"), the gh account
 * ("dev"), git's "Name <email>"; not ok → "missing" (not installed), the git keys not set ("user.name, user.email"), or none
 * (gh is installed but not logged in).
 */
export type ReadinessCheck = { ok: boolean; detail?: string };
/** What ReviewGate needs before a project opens: the Claude Code CLI, the GitHub CLI's login (PRs, updates), git's identity (commits). */
export type Readiness = { claude: ReadinessCheck; ghLogin: ReadinessCheck; gitIdentity: ReadinessCheck };

// MARK: polish p-lifecycle — P5-sheets-49 / §48 Windows: the update as every window's banner and Settings › Updates show it
/** The in-app install from [Install and Restart] to the quit, or why it failed (src/main/updateInstall.ts). */
export type UpdateInstallState =
  | { kind: "downloading"; received: number; total: number | null }
  | { kind: "verifying" }
  /** Claude works (or a card waits) in these windows: "acme-api: Claude is working". */
  | { kind: "waiting"; blockers: { id: number; line: string }[] }
  | { kind: "ready" }
  | { kind: "failed"; why: string };
/** What the launch after an update says once: the version now running, or why the update did not install. */
export type UpdateNoticeState = { kind: "updated"; version: string; from: string; hasNotes: boolean } | { kind: "failed"; version: string; why: string };
export type UpdateStatus = {
  current: string;
  /**
   * A newer release (null: none, or closed with Later while nothing is under way). `why`: it cannot be installed from the
   * app (said under the title too). `pending`: its Windows installer is not attached yet — [Check Again] helps. `elevated`:
   * an install for all users — Windows asks once for administrator rights.
   */
  release: { version: string; page: string; hasNotes: boolean; why: string | null; pending: boolean; elevated: boolean } | null;
  /** The install under way or failed, for `version`. */
  install: (UpdateInstallState & { version: string }) | null;
  notice: UpdateNoticeState | null;
  /** The release page of the version shown (the installer is there to download by hand), else the releases page. */
  downloadPage: string;
  /** The last check's result ("ReviewGate is up to date", why it failed …); null before the first. */
  lastCheck: { at: number; text: string } | null;
  checking: boolean;
};

/** MARK: crash-report — what the windows show of the last run's crash: "uncaughtException: TypeError: …" · its version. */
export type CrashNotice = { headline: string; version: string };

/** `rg:notify` (src/main/notify.ts validates it): what needs the user while the window is in the background. */
export type NotifyKind = "turn_done" | "permission" | "plan" | "question" | "error" | "side_answer" | "peer_message" | "agents_done"; // wave3 desktop-agents: agents_done = §36.4
/** `key` coalesces repeats (the same key within a few seconds is shown once). */
export type NotifyRequest = { kind: NotifyKind; title: string; body: string; key: string; target?: NotifyTarget; answers?: NotifyAnswers; stopped?: boolean }; // wave4b w4-notify: target; §39.7 stopped: a turn_done with a stop reason sounds as an error
// MARK: wave4b w4-notify
/** §39.6: where a click lands — the chat tab (`state.sessions.currentId` when posted) and the permission / question card. */
export type NotifyTarget = { chatId?: string; requestId?: string };
/**
 * §57.15 / §57.17: a terminal chat's bridged permission dialog — the toast's buttons, as the Mac's categories: [한 번 허용]
 * and [거부] when what is asked shows whole in it, else [거부] only.
 */
export type NotifyAnswers = "allowDeny" | "deny";
/**
 * `rg:notificationClick` (main → the window that posted it): the notification the user clicked (the window is already in
 * front) — or, `answer`, one of its buttons (§57.15: allow / deny; the window stays where it is).
 */
export type NotificationClick = { kind: NotifyKind; target?: NotifyTarget; answer?: boolean };

export type ToolchainInfo = {
  platform: NodeJS.Platform; electron: string; node: string; chrome: string;
  /** MARK: lsp — §73.4: whether this build carries the language server (`resources/lsp`; the dev workspace when unpackaged). */
  languageServer?: { available: boolean; typescript?: string };
};

/** `window.rg` — what the preload exposes (src/preload.ts). */
export type McpConfigFileResult = { ok: boolean; mtime: number | null; error?: "refused" | "missing" | "failed" };
/** §56.3: the external editor opened (`name`; `waits`: its closing ends the editing), or why not. */
export type DraftEditStart = { ok: true; id: string; name: string; waits: boolean } | { ok: false; error: string };
/** §56.3: a save of the draft `id` (`text`), the editor closed (`done`), or it failed to start (`error`). */
export type DraftEditEvent = { id: string; text?: string; done?: true; error?: string };

/**
 * What became of the other window that has a folder open (§83.7): none has it, it closed, or it stays because of its file
 * editor — the user kept editing, or a save there only just landed or may still land.
 */
export type WindowClosed = "none" | "closed" | "kept" | "saved";

export type RGBridge = {
  send(cmd: EngineCommand): void;
  request<C extends EngineCommand>(cmd: C): Promise<ReplyFor<C>>;
  /**
   * Like `request`, but a refusal resolves `{ok:false}` with the `result`'s `code` / `paths` (docs/PROTOCOL.md §19.6) —
   * an Error thrown across the context bridge keeps only its message. The renderer wraps it (src/renderer/engineRequest.ts).
   */
  requestDetailed<C extends EngineCommand>(cmd: C): Promise<{ ok: true; reply: ReplyFor<C> } | { ok: false; error: string; code?: string; paths?: string[]; partial?: PartialSeries; /** §83 */ version?: string; /** §83 */ reason?: EditBlock }>;
  onEvent(cb: (ev: EngineEvent) => void): () => void;
  onMenu(cb: (action: MenuAction) => void): () => void;
  chooseDirectory(): Promise<string | null>;
  /** §67.1 `/add-dir` alone and the chip's "디렉터리 추가…": main's folder dialog; the picked folder, null when cancelled. */
  pickAddDirectory?(): Promise<string | null>;
  /** §70.3 `/export`'s Save: main's save dialog (it asks before replacing) with `name` proposed; the path, null when cancelled. */
  saveExportFile?(name: string): Promise<string | null>;
  openInEditor(path: string, line: number | null, editor?: EditorKind): Promise<string | null>;
  /**
   * §62 Open in IDE: a repo-relative file of this window's project at a line / column, in VS Code or IntelliJ IDEA (main builds
   * the `vscode://` / `idea://` URL itself) or the system's default app. Resolves "opened" or why not (src/main/ideOpen.ts).
   */
  openInIde(ide: IdeKind, path: string, line: number, column: number): Promise<OpenInIdeResult>;
  openExternal(url: string): Promise<void>;
  /** Opens the main process log folder (userData/logs) in the file manager. */
  openLog(): Promise<void>;
  /**
   * An absolute path in the file manager: main shows it only inside this window's project / workbench / `/add-dir` folders or
   * the app's own folders, or when this window's engine named it (a waiting permission's file, a mod, an MCP config file)
   * (src/main/revealInProject.ts `showTarget`); "shown" or why not.
   */
  showItemInFolder(path: string): Promise<RevealResult>;
  /**
   * §84 the folder tree's "Show in Explorer": a repo-relative path of this window's project ("" the project folder). Main
   * resolves it under the project root and checks it stays there (src/main/revealInProject.ts); "shown" or why not.
   */
  revealInProject?(path: string): Promise<RevealResult>;
  /**
   * Settings › MCP servers: the file that defines a server (`.mcp.json` / `.claude.json`, absolute). `stat` → its modification
   * time, `open` → in the editor (else the default app), `create` → a new `.mcp.json` with an empty server list.
   */
  mcpConfigFile?(action: "stat" | "open" | "create", path: string): Promise<McpConfigFileResult>;
  /** MARK: wave4d w4d-config — §42.3: a Markdown file in the system's default app; "" when opened, else why not. */
  openMarkdown?(path: string): Promise<string>;
  /** MARK: wave5 w5-graph — §43.3: graphify's graph.html in the default browser; "" when opened, else why not. */
  openGraphHtml?(path: string): Promise<string>;
  getSettings(): Promise<AppSettings>;
  /** Main keeps only the renderer-writable keys with valid values (src/main/settingsGuard.ts); `claudePath` / `ghPath` / `gitPath` are ignored. */
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  /** Main shows a file dialog for `kind`, validates the file and stores it; null when cancelled, rejects when the file is refused. */
  pickExecutable(kind: ExecutableKind): Promise<AppSettings | null>;
  /** Clears the `kind` override (back to auto-detection). */
  clearExecutable(kind: ExecutableKind): Promise<AppSettings>;
  // MARK: wave3 desktop-session
  /**
   * §36.8: pins the native installer's `~/.local/share/claude/versions/<version>` as `claudePath` — main builds and checks
   * the path (the renderer never sends one); rejects with the reason ("no such version", …). Unpin: `clearExecutable("claude")`.
   */
  pinClaudeVersion(version: string): Promise<AppSettings>;
  /** Merges `patch` into `settings.ui[hash]` (no engine `set_settings`, no menu rebuild). */
  setUI(hash: string, patch: ProjectUI): Promise<void>;
  /**
   * Opens `path` in a new workbench window (or focuses the window that has it). wave3 desktop-flow (§36.12): `setupReport` —
   * the new workbench's setup failed; that window shows the exit and the log (`takeWorkbenchSetupReport`). §9 New Chat in a
   * Workbench: `draft` — a message held for a new chat, which that window puts into its composer (`takeWorkbenchDraft`).
   * §63.4: `created` — the app just created it, so the window opens without the start screen. §75.4: `autoSend` — a rule
   * asked for the task's first prompt to be sent once that window's chat is ready (`takeTaskAutoSend`).
   */
  openWorkbenchWindow(path: string, setupReport?: WorkbenchSetupReport, draft?: string, created?: boolean, autoSend?: boolean): Promise<void>;
  // MARK: wave3 desktop-flow
  /** §36.12: the failed setup's report of this window's new workbench (any of `paths` = its folder), once; null when none. */
  takeWorkbenchSetupReport?(paths: string[]): Promise<WorkbenchSetupReport | null>;
  /** §36.14: puts `text` into the composer of the window that has `path` open (it comes to the front); false when no other window has it. */
  composeInWindow?(path: string, text: string): Promise<boolean>;
  /** §9: the message held for a new chat that this window's new workbench was opened for (any of `paths`), once; null when none. */
  takeWorkbenchDraft?(paths: string[]): Promise<string | null>;
  /** §75.4: this window's new workbench (any of `paths`) sends its task's first prompt once its chat is ready — once; false when not. */
  takeTaskAutoSend?(paths: string[]): Promise<boolean>;
  /**
   * MARK: task-rules — §75.10: "업무로 시작" on another base project than this window's: an engine on `path` (the window that
   * has it open lends its own, else one opened without a window) — its remote refs, or why it did not open.
   */
  taskBaseOpen?(path: string): Promise<{ ok: true; remoteDefault: string | null; remotes: string[] } | { ok: false; error: string }>;
  /** One of the run's commands (`task_read`, `task_fetch`, `workbench_create`) on that engine, as `requestDetailed`; a create's reply carries `createdPath`. */
  taskBaseRequest?<C extends EngineCommand>(cmd: C): Promise<{ ok: true; reply: ReplyFor<C> } | { ok: false; error: string; code?: string; paths?: string[] }>;
  /** That engine's `workbench_progress` of the create in flight. */
  onTaskBaseProgress?(cb: (ev: WorkbenchProgressEvent) => void): () => void;
  /** The sheet went: an engine opened for it stops once what it runs has answered (a lent one stays its window's). */
  taskBaseClose?(): Promise<void>;
  /** M19: opens `path` — or a folder the user picks — in a NEW window; focuses the window that already has it. */
  openInNewWindow(path?: string): Promise<void>;
  /** M19: focuses another of our windows that has `path` open; false when no other window has it. */
  focusProjectWindow(path: string): Promise<boolean>;
  /** Before a workbench is removed: closes the other window that has it open. `kept` / `saved`: do not remove it. */
  closeProjectInWindow(path: string): Promise<WindowClosed>;
  toolchainInfo(): Promise<ToolchainInfo>;
  /** Writes a renderer error (ErrorBoundary, window.onerror) to the main process log. */
  logError(message: string): Promise<void>;
  /** Shows an OS notification for this window when it is not focused and notifications are on; true when shown. */
  notify(req: NotifyRequest): Promise<boolean>;
  // MARK: wave4b w4-notify
  /** §39.6: one of this window's notifications was clicked (main has already brought the window forward). */
  onNotificationClick?(cb: (click: NotificationClick) => void): () => void;
  /** §39.6: the OS did not show one of this window's notifications (Windows' `failed`: no Start menu shortcut, Focus assist…). */
  onNotificationTrouble?(cb: () => void): () => void;
  /** §39.6: opens the OS notification settings (a fixed address per platform); false when there is none. */
  openNotificationSettings?(): Promise<boolean>;
  /** §39.7: a notification of this window plays its kind's sound (a Windows sound file's bytes; the renderer plays them). */
  onPlaySound?(cb: (bytes: Uint8Array) => void): () => void;
  /** §39.7: the Windows sounds Settings lists (by name, sorted; none outside Windows). */
  notificationSounds?(): Promise<string[]>;
  /** §39.7: ▶ in Settings — the bytes of a pick ("default": Windows' notification sound); null when there is nothing to play. */
  notificationSoundPreview?(choice: string): Promise<Uint8Array | null>;
  // MARK: wave4 w4-install
  /** daily-17: the recent list without temporary folders, each row saying whether its folder still exists. */
  recentProjects?(): Promise<RecentProjectEntry[]>;
  /** daily-17: drops `path` (or, with no path, every folder that is gone) from the recent list; resolves the new settings. */
  removeRecentProject?(path: string | null): Promise<AppSettings>;
  /** Puts text on the system clipboard (main's `clipboard`; works without a secure-context Clipboard API). */
  copyText(text: string): Promise<void>;
  // MARK: composer parity — §56.3 Ctrl+G (optional: a test's bridge stub has none)
  /** Writes the draft to a temp .md file and opens it in the external editor; each save comes back by `onDraftEdit`. */
  draftEditStart?(text: string): Promise<DraftEditStart>;
  /** Done / Cancel: stops watching that draft and removes its file. */
  draftEditFinish?(id: string): Promise<void>;
  onDraftEdit?(cb: (ev: DraftEditEvent) => void): () => void;
  // MARK: polish p-foundation — seeds (optional: a test's bridge stub has none)
  /** P1-chrome-24: where a dropped `File` is on disk (`webUtils.getPathForFile`; "" for one that is not a file on disk). */
  pathForFile?(file: File): string;
  /** P4-composer-40: puts an image the renderer shows (`data:image/…;base64,…`) on the clipboard; false when it is none. */
  copyImage?(dataUrl: string): Promise<boolean>;
  /** P5-sheets-44: what the first screen checks before a project is open (main detects it; p-lifecycle). */
  readiness?(): Promise<Readiness>;
  // MARK: polish p-lifecycle
  /**
   * P1-chrome-01: main is about to ask before closing this window or quitting — `provide` says what only the page knows (the
   * lines its parts registered, the message being typed, the queue, side questions answering, a workbench being created).
   */
  onCloseGuardQuery?(provide: () => CloseGuardExtras): () => void;
  /**
   * P1-chrome-03: switching (`"switch"`) or closing (`"close"`) this window's project stops its session — main asks first when
   * a turn runs, a card waits or work would stop or be lost (a message box, the Mac's words). `asked`: a question was shown;
   * `ok`: go ahead.
   */
  confirmProjectChange?(change: "switch" | "close", extras: CloseGuardExtras): Promise<{ asked: boolean; ok: boolean }>;
  /** P1-chrome-09: what this window's Review and Chat menu items can do now (main builds the menu with the focused window's). */
  reportMenuState?(state: MenuEnabled): void;
  /** §83.7: the file with unsaved text in this window's editor (null: none) — a close, a quit and an update ask first. */
  reportUnsavedEdit?(name: string | null): void;
  /** §83.7: main asks before the window goes; `ask` resolves true to go on. `keep`: "Discard" keeps the text until then. */
  onLeaveEdit?(ask: (keep: boolean) => Promise<boolean | "saved">): () => void;
  /** P1-chrome-13: main says something it did happened (Help › Copy Diagnostics → "진단 정보를 복사했어요 — …"). */
  onToast?(cb: (text: string) => void): () => void;
  /** P5-sheets-49 / §48 Windows: the update's state, and when it changes; its download page; Later. */
  updateStatus?(): Promise<UpdateStatus>;
  onUpdateStatus?(cb: (status: UpdateStatus) => void): () => void;
  openUpdate?(): Promise<void>;
  dismissUpdate?(): Promise<void>;
  /** §48 Windows: [Install and Restart] / [Try Again]; [Cancel]; [Restart Now]; [×] on a failure or the launch's notice. */
  installUpdate?(): Promise<void>;
  cancelUpdate?(): Promise<void>;
  restartNowForUpdate?(): Promise<void>;
  dismissUpdateNotice?(which: "install" | "notice"): Promise<void>;
  /** Settings › Updates [Check Now] (the result lands in `lastCheck`). */
  checkUpdatesNow?(): Promise<void>;
  /** [Check Again] while the release's Windows installer is not attached yet (not twice within a few seconds). */
  checkUpdateAgain?(): Promise<void>;
  /** A window the restart waits for, brought to the front. */
  focusUpdateBlocker?(id: number): Promise<void>;
  /** [What's New]: that version's release notes (Markdown), null when they could not be read. */
  updateNotes?(version: string): Promise<string | null>;
  /**
   * MARK: crash-report — the last run's crash (null: none, or sent / closed), and when that changes; [Send Error] opens the
   * prefilled GitHub issue, [Copy Full Report] copies all of it, [Close] hides it in every window.
   */
  crashNotice?(): Promise<CrashNotice | null>;
  onCrashNotice?(cb: (notice: CrashNotice | null) => void): () => void;
  sendCrashReport?(): Promise<void>;
  copyCrashReport?(): Promise<void>;
  closeCrashNotice?(): Promise<void>;
  /** §24 attach button: main's image file dialog (png / jpeg / gif / webp, ≤ 5) — each file read and checked in main. [] when cancelled. */
  pickImages(): Promise<PickedImage[]>;
  /** OS path separator ("\\" on Windows) — for display only; paths are sent to the engine as given. */
  sep: string;
  locale: string;
  platform: NodeJS.Platform;
  /** `--e2e` mode (src/main/e2e.ts): null when not running the scripted sequence. */
  e2e: { role: "primary" | "secondary"; project: string } | null;
  e2eReport(result: unknown): void;
  e2eReadFile(path: string): Promise<string | null>;
  e2eScreenshot(name: string): Promise<string>;
  e2eOpenSecondary(): Promise<unknown>;
  /** `git log -1 --format=%H%n%s` of the e2e project (null when git fails). */
  e2eGitLog(): Promise<string | null>;
  /** PROTOCOL §57.17: terminal chats and the shell panel — PTYs that live in main (src/main/pty/). */
  pty: PtyBridge;
};

// MARK: terminal-win — PROTOCOL §57.17: the `rg:pty:*` contract (terminal-stage3 plan §2.2). The renderer never supplies
// a file, args, env or cwd: main builds every launch, asks the engine for `terminal_spec` and keeps the hook token.

export type ShellKind = "powershell" | "cmd";
export type PtyOpen =
  | { kind: "chat"; sessionId: string; cols: number; rows: number }
  | { kind: "shell"; shell: ShellKind; cols: number; rows: number }
  // MARK: c-panel — §57.18: a kept run configuration by id; main reads its command from the settings (never the renderer's text).
  | { kind: "run"; runId: string; cols: number; rows: number };
export type PtyRefusal =
  | "pty_unavailable" | "terminal_needs_native_claude" | "terminal_cmdline_too_long" | "spawn_failed"
  | "not_current" // not the current terminal chat
  | (string & {}); // engine codes passed through: cli_not_found, terminal_cli_too_old, terminal_hooks_disabled, terminal_not_current, no_project
export type PtyOpenResult = { ok: true; ptyId: string } | { ok: false; code: PtyRefusal; error: string };
export type PtyExit = { ptyId: string; exitCode: number | null; quickNoHooks: boolean; reason: "exited" | "killed" | "switched" | "closed" };
export type PtyInfo = { available: boolean; reason: string | null; osBuild: number | null; shells: ShellKind[] };
export type PtyListEntry = { ptyId: string; kind: "chat" | "shell" | "run"; sessionId?: string; shell?: ShellKind; runId?: string; running: boolean };
export type PtyAttach = { replay: string; running: boolean; exit: PtyExit | null };
export type PtyBridge = {
  info(): Promise<PtyInfo>; // invoke rg:pty:info
  open(req: PtyOpen): Promise<PtyOpenResult>; // invoke rg:pty:open (chat: idempotent for a running PTY of that chat)
  restart(ptyId: string): Promise<PtyOpenResult>; // invoke rg:pty:restart (chat only)
  kill(ptyId: string): Promise<void>; // invoke rg:pty:kill
  attach(ptyId: string): Promise<PtyAttach | null>; // after a renderer reload
  list(): Promise<PtyListEntry[]>;
  input(ptyId: string, data: string): void; // send rg:pty:input   (≤ 1 MiB / call)
  resize(ptyId: string, cols: number, rows: number): void; // send rg:pty:resize  (int, cols 2..1000, rows 1..500)
  ack(ptyId: string, chars: number): void; // send rg:pty:ack
  focus(focused: boolean): void; // send rg:pty:focus → webContents.setIgnoreMenuShortcuts
  detectRuns(): Promise<RunConfig[]>; // invoke rg:run:detect (§57.18): the window's project files' candidates, nothing runs
  onData(cb: (ptyId: string, data: string) => void): () => void; // rg:pty:data (batched)
  onExit(cb: (e: PtyExit) => void): () => void; // rg:pty:exit
};

declare global {
  interface Window {
    rg: RGBridge;
  }
}
