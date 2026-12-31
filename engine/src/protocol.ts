/**
 * Protocol v2 wire types (docs/PROTOCOL.md). NDJSON over stdio (Mac) or the same objects over
 * Electron IPC. Commands may carry `id`; every command with an `id` gets exactly one reply carrying
 * that `id` (the typed reply listed for it, else `result`).
 */
import type { ChangedFile, ChangeStatus, SkippedPath } from "./git/checkpoint.js";
import type { BranchInfo, BranchSwitchBlocker } from "./git/branches.js";
import type { FileDiff } from "./diff/parse.js";
import type { DraftComment, GHAccount, PRComment, PRDetail, PRFileMeta, PRIssueComment, PRReview, PRSummary, ReviewEvent } from "./pr/models.js";
import type { DiffSide, NoteAnchor, ReviewNote } from "./review/notes.js";
import type { FileOrigin } from "./session/provenance.js";
import type { FileRiskKind } from "./review/fileRisk.js"; // MARK: wave4b w4b-files
import type { ReviewFirstMode } from "./session/reviewFirst.js";

export type { FileOrigin, NoteAnchor, SkippedPath };

export const PROTOCOL_VERSION = 2 as const;

/**
 * The per-turn change budget. §54: opt-in — 0 is no limit on that count, and the engine's default `{0, 0}` is no change
 * budget at all (nothing counted, warned of or denied; Claude is told nothing).
 */
export type Budget = {
  maxFiles: number;
  maxLines: number;
  /** default 1.5 when absent; the engine's default settings carry 2.0 (docs/M16-FRICTION.md §4) */
  hardMultiplier?: number;
};

/**
 * `state.gate.reviewSummary`: totals over `changedFiles` (every state) for the composer label — `added` / `deleted` of a
 * file with an `acceptedBase` are its since-accepted lines (§66) — and the split by state the review list groups by (§66):
 * `pending`, `changesRequested`, and `acceptedUncommitted` (accepted, still in the list: not committed yet) — always sent by
 * this engine, absent from an older one.
 */
export type ReviewSummary = {
  files: number; added: number; deleted: number; pending?: number; changesRequested?: number; acceptedUncommitted?: number;
  /**
   * Sweep2 a.4: the review round in progress — every file it listed (a rejected or committed one included, which left
   * `changedFiles`) and how many of them were decided (accepted, rejected, sent back). Absent with no round / older engines.
   */
  roundFiles?: number;
  roundDecided?: number;
};

export type BudgetUsage = { files: number; lines: number; denied: boolean };

export type LogLevel = "debug" | "info" | "warn" | "error";

/** `tool_result.testOutcome`: a recognizable test runner's verdict (docs/PROTOCOL.md §2). */
export type TestOutcome = "pass" | "fail";

export type ActivityKind = "tool_start" | "tool_end" | "subagent_start" | "subagent_end" | "thinking" | "idle";

/**
 * §33: the subagent whose tool call raised a permission request (absent for the main agent). `agentId` is the SDK's
 * `agentID` (= the task id, `AgentNode.id`); the rest comes from `state.hud.agents` when the engine knows the agent.
 */
export type PermissionAgent = {
  agentId: string;
  /** The Agent/Task tool_use that spawned it (`AgentNode.toolUseId`). */
  agentToolUseId?: string;
  /** Its `subagent_type`. */
  subagentType?: string;
  description?: string;
};

/**
 * §33.3 / §33.4 / §33.9 / §46: why ReviewGate puts this call on a card although it would otherwise run — it works somewhere
 * this window's review does not see, (`claude_config`) it changes Claude Code's own settings, or (`git_command`) it is a git
 * command that throws away uncommitted work or rewrites the remote (r1-git). `message` is the English fallback; clients
 * localize on `code` (and show `message` for a code they do not know).
 */
export type PermissionReason = {
  code: "outside_project" | "nested_repository" | "other_worktree" | "worktree_command" | "worktree_isolation" | "claude_config" | "git_command" | "added_directory";
  message: string;
  /**
   * The nested repository / worktree root concerned (absolute, native); for `claude_config` the settings file itself; §67.1
   * `added_directory`: the directory the chat added with `/add-dir` that holds the file.
   */
  path?: string;
  /** §39.4 `worktree_command`: the worktree is another repository's (the command `cd`s / `-C`s there) — no chat can follow it. */
  otherRepository?: true;
  /**
   * M22 — §33.9 `claude_config` from an edit tool: the settings it changes that take effect before the review could reject
   * them — top-level keys (`hooks`, `permissions`, `mcpServers`, …) and `env.<NAME>` for a variable that runs code or
   * redirects traffic. Absent when that cannot be told (a Bash command, `.mcp.json`, a file that is not JSON).
   */
  keys?: string[];
};

export type PermissionRequest = {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** absolute path from file_path/notebook_path if present */
  file?: string;
  /** §33: the tool_use id of the call (`tool_use.id`). */
  toolUseId?: string;
  /** §33: set when a subagent asks. */
  agent?: PermissionAgent;
  /** §33.3: set when the call works outside what the review sees. */
  reason?: PermissionReason;
  /** §33.6: patterns "always allow in this project" may store for this call, most specific first (MCP tool / server, WebFetch domain, …). */
  allowPatterns?: string[];
  // MARK: wave4d w4d-peers
  /** §42.2: a SendMessage to another session's address — the live session it reaches (the registry); absent when none is known. */
  toSession?: PeerSessionInfo;
};

// MARK: wave4d w4d-peers
/** §42.2: the Claude session a cross-session address (`uds:<socket>`) names, as the user's session registry lists it (only read). */
export type PeerSessionInfo = {
  /** The address as the call named it. */
  address: string;
  pid: number;
  /** The registry's name (`acme-b4`, `ReviewGate · acme`); null when it has none. */
  name: string | null;
  cwd: string | null;
  status: CliSessionStatus;
  /** `cli` (a terminal), `sdk-ts` (an app such as ReviewGate), … */
  entrypoint: string | null;
  /**
   * MARK: r2-peers — §33.2: the conversation the registry says that process runs (its `sessionId`); absent when it lists
   * none. A SendMessage card offers "이 세션으로 보내는 메시지는 세션 동안 허용" only with it (`SendMessage:<sessionId>`).
   */
  sessionId?: string;
};

/** §42.2: this window's main session as the user's other sessions see it (`cli_sessions.self`). */
export type PeerSelf = {
  pid: number;
  /** The `--name` the registry lists (`ReviewGate · <project>…`); null when it has none. */
  name: string | null;
  /** `uds:<socket>` other sessions send to; null when the registry lists no socket (an older CLI, messaging off). */
  address: string | null;
};

export type TurnUsage = {
  inputTokens: number;
  outputTokens: number;
  /** This turn's cost (the SDK's cumulative `total_cost_usd` differenced against the previous turn). */
  costUsd: number;
  durationMs: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** input + cache_read + cache_creation of the last top-level assistant message of the turn = current context size. */
  contextTokens: number;
  contextWindow?: number;
  // MARK: wave4c w4c-commit
  /** §41.1 (SME-11): the conversation was compacted in this turn (`/compact`, or the CLI's own auto-compaction); absent otherwise. */
  compacted?: TurnCompaction;
  // MARK: wave4d w4d-agents2
  /** §42.4: what each model cost this turn (the SDK's cumulative `modelUsage` differenced), most expensive first; absent when the CLI sent none. */
  models?: ModelCost[];
};

/** §41.1: a `compact_boundary` of the turn — `manual` (`/compact`) or `auto`; `preTokens` the context before it. */
export type TurnCompaction = { trigger: "manual" | "auto"; preTokens?: number };

export type SessionCapabilities = {
  slashCommands: string[];
  skills: string[];
  plugins: string[];
  mcpServers: { name: string; status: string }[];
  /** The plugins with install path and `name@marketplace` id (§16); absent in caches written before it. */
  pluginDetails?: { name: string; path: string; id: string | null; version?: string }[];
  /** §36.5: the commands with description and argument hint (`initializationResult().commands`, then `system/commands_changed`); absent from older engines / caches. */
  commands?: SlashCommandInfo[];
  /** §36.5: `starting` until the CLI answered initialize (the lists are cached or empty meanwhile); absent = `ready`. */
  state?: CapabilitiesState;
};

/** A plugin of `SessionExtensions` (§16): loaded (`enabled`) or turned off through `settings.disabledPlugins`. */
export type ExtensionPlugin = { name: string; id: string | null; path: string | null; version?: string; enabled: boolean };
/** A hooks source besides ReviewGate's own (§16). */
export type ExtensionHook = { source: "user" | "project" | "plugin"; plugin?: string; path: string; events: string[]; active: boolean };
/** A memory file (CLAUDE.md, auto memory) the CLI loaded (`getContextUsage().memoryFiles`). */
export type MemoryFile = {
  path: string;
  type: string;
  tokens?: number;
  // MARK: wave4d w4d-config — §42.3
  /** What the file is and so when Claude reads it (the engine's one rule); absent from older engines. */
  kind?: InstructionKind;
  /** `claude_md_write` can save it: a CLAUDE.md / CLAUDE.local.md inside the project. */
  editable?: true;
};

/** What the running session applied from the user's extensions (`state.session.extensions`, §16). */
export type SessionExtensions = {
  /** The CLI's `settingSources` (§36.6: `local` = `.claude/settings.local.json` + the local-scope MCP servers). */
  settingSources: ("user" | "project" | "local")[];
  /** The session was restarted without user settings because the CLI did not initialize in time. */
  fallback: { reason: "init_timeout"; timeoutMs: number; at: string } | null;
  plugins: ExtensionPlugin[];
  /** Plugin ids passed as `enabledPlugins: {id: false}`. */
  disabledPlugins: string[];
  /** `settings.disabledPlugins` entries without `@` that no known plugin matched (ignored). */
  unresolvedDisabledPlugins: string[];
  /** `settings.disableUserHooks` applied (`disableAllHooks`): settings-file and plugin hooks do not run. */
  userHooksDisabled: boolean;
  skills: string[];
  slashCommands: string[];
  mcpServers: { name: string; status: string }[];
  /** null until the CLI reported them (shortly after start). */
  memoryFiles: MemoryFile[] | null;
  claudeMd: { user: boolean; project: boolean; source: "cli" | "files" };
  hooks: ExtensionHook[];
  /** §36.6: what the local settings hold that this session does not apply (`settings.loadLocalSettings: false`); null when they apply / hold nothing. */
  notApplied?: NotAppliedLocalSettings | null;
  // MARK: wave4d w4d-config — §42.3
  /** The project's own instruction files the app can edit (`claude_md_write`), whether they exist yet or not. */
  projectInstructions?: ProjectInstructionFile[];
  /** The subagents Claude can start (`initializationResult().agents`); absent until the CLI answered initialize. */
  agents?: SubagentInfo[];
  // MARK: wave5 w5-graph — §43.3
  /** The user's Claude Code mods (dev-mods and `CLAUDE_CODE_PLUGIN_DIRS`), read only; absent when there are none. */
  mods?: UserMod[];
};

/**
 * The permission modes we expose (docs/M20-MODES.md). The SDK's `bypassPermissions` / `dontAsk`
 * are deliberately NOT exposed — they would defeat the gate's approval flow.
 */
export const PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export function isPermissionMode(v: unknown): v is PermissionMode {
  return typeof v === "string" && (PERMISSION_MODES as readonly string[]).includes(v);
}

/** Reasoning effort levels of `set_model` / `settings.effort` (the SDK's `EffortLevel`; §25). */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export function isEffortLevel(v: unknown): v is EffortLevel {
  return typeof v === "string" && (EFFORT_LEVELS as readonly string[]).includes(v);
}

/** One entry of `state.session.availableModels` (the CLI's `supportedModels()`, else a static list; §25). */
export type ModelOption = {
  /** What `set_model.model` takes (an alias such as `sonnet`, or a full id). */
  value: string;
  displayName: string;
  description: string;
  /** The wire id the alias resolves to (`claude-sonnet-5-5`), when the CLI said. */
  resolvedModel?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: EffortLevel[];
};

/** Image types `send.attachments` accepts (§24). */
export const IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];
/** An image sent with `send` / `rewind` (§24): raw base64, no `data:` prefix. */
export type SendAttachment = { kind: "image"; mediaType: ImageMediaType; dataBase64: string };
/** What the transcript / `user_message` keep of an attachment: the bytes live in `<gitdir>/reviewgate/attachments/<hash>.<ext>` (`attachment_get`). */
export type AttachmentRef = { kind: "image"; hash: string; mediaType: ImageMediaType; bytes: number };

/** One `list_files` match (§23). `changed`: the file is in the current review (`changedFiles`); `ignored` (§65.9): git ignores it. */
export type FileItem = { path: string; kind: "file" | "dir"; changed?: true; ignored?: true };

/** `rewind.mode` (§26). */
export type RewindMode = "conversation" | "files" | "both";

/** One user turn of the current chat a client can rewind to (`state.session.checkpoints`, §26). */
export type TurnCheckpointView = {
  /** Transcript turn number (= `user_message.turn`). */
  turn: number;
  /** The user's text of that turn, ≤ 120 chars. */
  prompt: string;
  /** ISO-8601 */
  startedAt: string;
  /** ISO-8601; null while the turn runs or when it was never collected. */
  endedAt: string | null;
  /** Files the turn itself changed (its start tree → its end tree). */
  filesChanged: number;
  /** Files `rewind {mode: "files"}` to this turn would restore (changed by this turn and every later one). */
  filesSince: number;
  /** `rewind {mode: "files" | "both"}` is possible: this turn's start tree and every later end tree are known. */
  canRewindFiles: boolean;
  /** `rewind {mode: "conversation" | "both"}` is possible: the point right before this turn is known (or it is the chat's first turn). */
  canRewindConversation: boolean;
};

/** Largest plan file the engine reads back into `plan_proposed` / `state.session.pendingPlan`. */
export const MAX_PLAN_BYTES = 200 * 1024;

/**
 * The plan the last plan-mode turn proposed — through `ExitPlanMode` or by writing
 * `<home>/.claude/plans/<slug>.md` — waiting for `plan_response` (docs/M20-MODES.md).
 * Cleared by `plan_response` and by a plain `send`.
 */
export type PendingPlan = {
  /** Absolute path of the plan file, or `null` when the plan only came through `ExitPlanMode`. */
  path: string | null;
  /** Its content (truncated at `MAX_PLAN_BYTES`). */
  plan: string;
  /** ISO-8601 */
  at: string;
  // MARK: wave4d w4d-plan
  /** §42.1: the plan's steps (`parsePlanSteps`, §15) for per-step notes; absent from an older engine. */
  steps?: PlanStepBrief[];
};

export type Settings = {
  budget: Budget;
  /** Parsed, one entry per pattern. */
  ignorePatterns: string[];
  /** e.g. ["Bash"] */
  autoAllowTools: string[];
  loadUserSettings: boolean;
  /** Already rendered ({maxFiles}/{maxLines} substituted by the client). */
  systemPromptAppend: string;
  /** §36.8: also pins a CLI version (`~/.local/share/claude/versions/<ver>`); next session start. */
  claudePath?: string;
  ghPath?: string;
  gitPath?: string;
  /** PR browser host. */
  ghHost: string;
  model?: string;
  /** Base folder for managed workbenches (default `~/.reviewgate/worktrees`; docs/M10-WORKBENCHES.md). */
  worktreeRoot?: string;
  /** Default of `commit.push` when the command omits it (docs/M12-COMMIT.md; default false). */
  commitPushByDefault?: boolean;
  /** Appended to every commit message as a trailer line when non-empty (e.g. "Co-Authored-By: …"). */
  commitTrailer?: string;
  /** MARK: git-sync — §68.4: `git_fetch {auto: true}` (window focus, project open) runs at most every 5 minutes; false: never (default true). */
  autoFetch?: boolean;
  /** Restart the Claude session once (2 s backoff, at most once per turn) when it dies unexpectedly (default true). */
  autoRestartSession?: boolean;
  /** Read-only Bash commands (docs/M16-FRICTION.md §1) run without a permission_request (default true). */
  autoAllowReadOnlyBash?: boolean;
  /**
   * Claude-style allow patterns (`Bash(npm test:*)`, `Bash(git *)`) evaluated before asking (default []); since §33.6 also
   * `mcp__server__tool`, `mcp__server__*`, `WebFetch(domain:x)`, `WebSearch`, `Agent` for the other tools.
   */
  bashAllowPatterns?: string[];
  /** Permission mode a NEW session starts in (default `"default"`; docs/M20-MODES.md). Any other value refuses `invalid_mode`. */
  permissionMode?: PermissionMode;
  /**
   * With user settings loaded: restart without them when the CLI has not initialized after this many ms (default 20000; 0 = off; §16).
   * §36.7: a stall limit (every progress signal restarts it) and a floor: the engine waits max(this, the adaptive limit).
   */
  extensionsInitTimeoutMs?: number;
  /** Plugins to keep off (`name@marketplace`, or a bare name of a plugin seen before); next session start (§16). */
  disabledPlugins?: string[];
  /** Turn off every settings-file and plugin hook (ReviewGate's own hooks keep running); next session start (§16). */
  disableUserHooks?: boolean;
  /** Model of side-question sessions (§21; default: `model`). */
  sideModel?: string;
  /** §21, superseded by `sideWeb` (§40.3): `false` keeps the web off, `true` no longer turns it on. */
  sideAllowWeb?: boolean;
  /** Reasoning effort a NEW session starts with when the project has none stored (§25; default: the model's own). */
  effort?: EffortLevel;
  /**
   * §29: messages from the user's other Claude sessions — `auto` (default since r2-peers: a message from a live session of
   * the user's registry runs on arrival once Claude can take one, a review waiting included), `ask` (a card) or `off`; a
   * project's `peer_set` wins.
   */
  peerInbound?: PeerInboundMode;
  /**
   * §33.4: agents with `isolation` / a `cwd` elsewhere (and a Workflow whose agents use `isolation`) may run — a card in the
   * default mode, the CLI's call in auto mode — instead of a deny (M05b: default true; false turns them off; next session start).
   */
  allowWorktreeIsolation?: boolean;
  /**
   * §39.4 (M05b): what this window sends Claude once it moved the chat into a worktree by itself (EnterWorktree in auto mode,
   * ExitWorktree back) — a normal send there; `{name}` is the worktree folder's name. Default: "The working folder moved to
   * {name}. Please continue what you were doing." Clients send it in their language.
   */
  chatMoveFollowUp?: string;
  /** §33.5: the user's Claude Code `permissions.allow` rules apply to tools that cannot change files (default true; live). */
  applyUserAllowRules?: boolean;
  /**
   * MARK: r2-skills-side — §33.5 (M20): with `applyUserAllowRules`, the user's / project's `Bash(…)` allow rules count like the
   * app's allow patterns (their deny / ask rules win; reason cards stay) (default true; live).
   */
  applyUserBashRules?: boolean;
  /** §33.7: `remember` allows are kept per repository (`<git common dir>/reviewgate/allows.json`, every worktree's) and restored on `open_project` (default true since r2 M21). */
  persistSessionAllows?: boolean;
  /**
   * §34.9: extra test commands (`*` any run, `?` one char; whitespace collapsed) matched against every simple command of a
   * Bash call (split on `&&` `||` `;` `|` newlines), e.g. `./mvn-ci.sh*test*`; added to the built-in runners (default []; live).
   */
  testCommandPatterns?: string[];
  /** §36.6: also load `.claude/settings.local.json` and the local-scope MCP servers (per project in the clients; default true; next session start). */
  loadLocalSettings?: boolean;
  /** §36.11: the format `commit_draft` asks for; `{issue}` = the branch's issue number (§41.1: the number the recent subjects use, else the longest digit run), `{branch}` = the branch; without one the format learned from the subjects (per project; live). */
  commitTemplate?: string;
  /** §36.12: how `workbench_create` prepares a new workbench (per project; live). */
  workbenchSetup?: WorkbenchSetup;
  // MARK: wave4 w4-longwork
  /** §38.2: the tool-call limit of one message (the CLI's `maxTurns`; 0 or absent = no limit, the default; else 10–1000; next session start). */
  maxTurns?: number;
  /**
   * §52: background Bash / Monitor / Ctrl+B and turns Claude starts itself (a finished background task, `/loop`, cron)
   * as review turns (default true; next session start). Off: `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` and §18.
   */
  backgroundWork?: boolean;
  /**
   * §52.2: subagents finish inside the turn that started them (every Agent / Task call gets `run_in_background: false`), as
   * before 0.6 — off by default: they run as in the terminal and the main agent answers while they work (next session
   * start; only with `backgroundWork` on).
   */
  subagentsInTurn?: boolean;
  // MARK: wave4b w4b-bigturn
  /** §39.1: an untracked file at least this large (MB) is kept out of snapshots as a stub (1–100000, default 50; live). */
  largeFileMB?: number;
  // MARK: wave4b w4b-side
  /**
   * §40.3: side questions on the web — `off` (the default), `rules` (only what the user's `WebFetch(domain:…)` / `WebSearch`
   * allow rules and the app's allow patterns allow), `on` (any site). `sideAllowWeb` no longer turns the web on (both clients
   * sent `true` as their default); absent or unknown = `off`.
   */
  sideWeb?: SideWebMode;
  // MARK: wave5 w5-model
  /** §43.4: `auto` picks the model of every message (default / unknown: `manual`, the chip's model; live). */
  modelMode?: ModelMode;
  /** §43.4: how auto picks — `cost`, `balanced` (default / unknown), `quality` (live). */
  modelAutoPolicy?: AutoModelPolicy;
  // MARK: wave6 w6-statusline
  /** §44.2: run the user's Claude Code status line (`statusLine` of their settings) for the clients to show (default true; live). */
  showStatusLine?: boolean;
  /**
   * §44.2: the sha256 (hex) of the project's own `statusLine` command (`.claude/settings(.local).json` — code from the
   * repository) the user allowed for THIS project; it runs only while its command hashes to this ("" / absent: none;
   * per project, as `loadLocalSettings`; live).
   */
  allowedProjectStatusLine?: string;
  // MARK: terminal-default — §57.7
  /**
   * §57.7: the kind of the chat the engine makes by itself when a project has none (its first open, a lost current chat).
   * `"terminal"` is taken only from the mac and test clients (anything else: `"chat"`); absent = `"chat"`. `session_new`
   * never reads it — the client names the kind it wants (live).
   */
  newChatKind?: SessionKind;
  /** §57.15: answer Claude Code's permission dialogs of a terminal chat from the app too (default true; live). */
  terminalPermissionBridge?: boolean;
  /** §57.13: a terminal chat's spawn gets the statusLine tee — its cost and context in the app (default true; read at each spawn). */
  terminalStatusLine?: boolean;
  /**
   * §64: Claude's next work waits for the review — `edits` (default; absent or unknown too): while files from a finished
   * turn are pending / changes requested, only the files under review may be edited (Bash runs); `prompts`: every call
   * that changes files is denied and a new prompt is refused; `off`: neither (a send is a question that may edit, §3). Live.
   */
  reviewFirst?: ReviewFirstMode;
  /**
   * MARK: lsp — §73: Go to Definition / Find References from a JS / TS / Vue file ask the bundled TypeScript language
   * server (default true; live). false: never started — a running one is stopped — and §62 answers (`fallback: "off"`).
   */
  languageServer?: boolean;
  // MARK: guide — §79 the guide (코드 해설)
  /** §79: write a guide of the round's files after each collection that leaves eligible files without one (default true; live). */
  guideAuto?: boolean;
  /** §79.6: `GuideLanguageId`s the user reads fluently (default []; unknown ids ignored; live — the next run). */
  guideKnownLanguages?: string[];
  /** §79: what a file in a known language gets — `risks` (default, also for unknown values: summary, level and risks) or `off` (no guide). */
  guideKnownDetail?: GuideKnownDetail;
  /** §79: the client's UI language — the language the guide is written in (default and unknown: `en`; live — the next run). */
  uiLanguage?: UiLanguage;
};

/** §64: the review-first rule while it holds Claude back (`gate.reviewFirst`; null / absent: it does not). */
export type ReviewFirstState = {
  mode: Exclude<ReviewFirstMode, "off">;
  /** Files it waits on (pending + changes requested). */
  waiting: number;
  /** Calls it denied in the current (or, between turns, the last) turn. */
  blocked: number;
  /** The user lifted it for the running turn (`review_first_allow_turn`); absent otherwise. */
  allowedThisTurn?: true;
};

// ---------------------------------------------------------------- §34 review round 2

/**
 * §34.1: which part of a file's change a diff shows. The new side is always the review's B (`state.gate.reviewEndTree`);
 * the old side is A (`review`, the default), the last collected turn's own start tree (`turn`, "이번 턴"), B when the
 * last `request_changes` was sent (`request`, "요청 이후") or B when the file was accepted (`accepted`, "수락 이후").
 */
export const DIFF_SINCE = ["review", "turn", "request", "accepted"] as const;
export type DiffSince = (typeof DIFF_SINCE)[number];

export function isDiffSince(v: unknown): v is DiffSince {
  return typeof v === "string" && (DIFF_SINCE as readonly string[]).includes(v);
}

/**
 * §66: what `select_file` / `full_file` take — a `DiffSince`, or `round` (= `review`: A → B, the whole round). Absent: the
 * file's default range — `accepted` when it has an `acceptedBase`, else `review`. Replies never echo `round` (they say `review`).
 */
export type DiffSinceRequest = DiffSince | "round";

/**
 * §66: the content the user accepted of a file a later turn changed again (`changedFiles[].acceptedBase`, present exactly
 * when `changedSinceAccepted` is): the default diff, `reject`, `reject_hunks` and the file's `added` / `deleted` / risk are
 * "since accepted" (accepted content → B).
 */
export type AcceptedBase = {
  /** The tree entry id of `path` in the accepted tree; null = the file was deleted when accepted (a tombstone). */
  blob: string | null;
  /** The accepted tree (the B of the accept): the `baseTree` of the since-accepted diff and `reject_hunks.expectedBaseTree`. */
  tree: string;
  /** ISO-8601: when the user accepted it; null when unknown (a review saved before §66). */
  at: string | null;
  /** The collected turn whose result was accepted; null when unknown. */
  turn: number | null;
  /** The change accepted → B: `M`, `A` (deleted when accepted, here again) or `D` (deleted since). */
  status: "A" | "M" | "D";
  /** The whole round's lines (A → B); the file's `added` / `deleted` are the since-accepted ones. */
  roundAdded: number;
  roundDeleted: number;
};

/** §66 `reject.to`: what a reject of a file with an `acceptedBase` restores (default `accepted`); `round` = A, as before §66. */
export type RejectTarget = "accepted" | "round";

/** §34.1: a count of changed files with their added / deleted lines. */
export type ChangeTotals = { files: number; added: number; deleted: number };

/** §34.3: what the last collected turn itself changed (`changedThisTurn` files, its own start tree → B). */
export type LastTurnChanges = ChangeTotals & { turn: number };

/** §34.4: the last `request_changes` of the review in progress. `turn`: the follow-up turn; `notes`: how many it sent. */
export type ReviewRequestInfo = { turn: number; at: string; notes: number };

/** §34.7: why a file is folded by default — a lockfile, a generated file (gitattributes / marker), minified code. */
export type GeneratedKind = "lockfile" | "generated" | "minified";

/** §34.8: `tool_use.rationaleSource` — the text came from the call's own API message, or from earlier in the turn. */
export type RationaleSource = "same_message" | "earlier";

/** §34.8: where a file's `why` came from (`reported`: the turn-end report names the file; `none`: no record). */
export type WhySource = "reported" | "same_message" | "earlier" | "none";

/** §34.8: the best explanation the engine has for a file's change. */
export type FileWhy = {
  /** null with `source: "none"` ("원인 기록 없음"). */
  text: string | null;
  source: WhySource;
  /** `earlier`: tool calls of the same agent between the text and the change. */
  age?: number;
  /** `same_message` / `earlier`: the call whose rationale it is. */
  toolUseId?: string;
  /** The text is a subagent's (its own text before the call, or its report): the spawning Agent call. */
  agent?: { toolUseId: string; subagentType?: string };
  /** The change ran inside a subagent: the main agent's text before that Agent call ("위임 이유"). */
  delegation?: string;
  /** The transcript turn the text belongs to. */
  turn?: number;
};

/** §34.9: the last recognized test run of the turn, in execution order. */
export type LastTest = {
  verdict: TestOutcome;
  command: string;
  toolUseId: string;
  /** ISO-8601: when its tool_result arrived. */
  at: string;
  /** It ran after the turn's last file change (edit tool or file-changing Bash): "마지막 편집 이후 실행됨". */
  afterLastEdit: boolean;
  /** Recognized test runs in the turn (this one included). */
  runs: number;
};

/** §34.1–34.8: the review-round-2 fields of `state.changedFiles[]` (all optional; derived or kept by the engine). */
export type ChangedFileReview = {
  /** The last collected turn changed this file (its own start tree → B differ for it). */
  changedThisTurn?: true;
  /** With `changedThisTurn`: that turn's own +/- for the file. */
  turnAdded?: number;
  turnDeleted?: number;
  /** The tree entry id of `path` in B (absent for a deleted file): "봤음" is (path, blob). */
  blob?: string;
  /** Accepted earlier in this review, then a later turn changed it (it is pending again): `since: "accepted"` applies. */
  changedSinceAccepted?: true;
  /** §66: with `changedSinceAccepted`, what was accepted — the default range, reject target and counts are "since accepted". */
  acceptedBase?: AcceptedBase;
  /** Changed since the last `request_changes` of this review (or new since): `since: "request"` shows it. */
  changedSinceRequest?: true;
  generated?: GeneratedKind;
  /** Every changed line of the file differs only in whitespace. */
  whitespaceOnly?: true;
  /** Notes on the file already sent with `request_changes` (`noteCount` counts the unsent ones only). */
  sentNoteCount?: number;
  why?: FileWhy;
  // MARK: wave4b w4b-bigturn
  /** §39.1: an untracked file over `largeFileMB` on one side — its content was never stored (`uncaptured` too; not committed). */
  tooLarge?: true;
  /** §39.1: with `tooLarge`, the file's size in bytes as the newer snapshot recorded it. */
  largeBytes?: number;
  // MARK: wave4b w4b-files — §40.2 (comp-12): the risk badges, decided by the engine for both clients (`state.changedFiles[]`
  // only; derived whenever the state is built). Absent from an older engine: clients use their own rules.
  /** Badge kinds, most serious first (`FILE_RISK_KINDS` order); unknown kinds are ignored. */
  risks?: FileRiskKind[];
  /** The "risky first" order: higher first, ties in git order (sum of `FILE_RISK_WEIGHT`; a test file is below 0). */
  riskScore?: number;
  /** §76: the other review files whose added / changed code this file's added lines use (≤ 8, list order; ≤ 3 names each). */
  uses?: FileUse[];
  /** §81.2: every change of the file is mechanical — generated, whitespace only, or imports (and whitespace) only; sorts last. */
  mechanical?: FileMechanical;
  // MARK: wave4c w4c-trust
  /** §41.2: accepted by this repository's rule (state `accepted`); gone when the file is pending again. */
  autoAccepted?: AutoAcceptRule;
  /** M32 (§34.2): rejected while a turn runs — reverted right after its collection (the file is still `pending` until then). */
  rejectScheduled?: true;
  /** §83.4: the user saved it in the app since A: a reject of it warns, unless `origin` is `external` (theirs alone). */
  savedInApp?: true;
};

/**
 * §76: a review file whose changed declarations `names` another file's added lines use. §81.3 (optional, the length of
 * `names` — a client ignores one of another length): `lines` the B line of each name's declaration in `path`; `usedAt` the
 * first added line of THIS file that uses it.
 */
export type FileUse = { path: string; names: string[]; lines?: number[]; usedAt?: number[] };

/** §34.6: one file of `live_changes` (the running turn's changes so far; never reviewable from here). */
export type LiveChangedFile = {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  added: number;
  deleted: number;
  isBinary: boolean;
  /** The file is also in the standing review (`changedFiles`). */
  inReview: boolean;
  generated?: GeneratedKind;
};

// ---------------------------------------------------------------- §29 peer messages

/** §29: `ask` parks peer messages for the user (a card), `auto` runs them when the engine is idle, `off` refuses them. */
export const PEER_INBOUND_MODES = ["ask", "auto", "off"] as const;
export type PeerInboundMode = (typeof PEER_INBOUND_MODES)[number];

export function isPeerInboundMode(v: unknown): v is PeerInboundMode {
  return typeof v === "string" && (PEER_INBOUND_MODES as readonly string[]).includes(v);
}

/**
 * §29: one message another Claude session of the user sent to this one (SendMessage). `from` / `fromName` are what the
 * SENDER claims; `verifiedPeerPid` (kernel-verified pid of the connecting process) is known once the message was
 * delivered. The body is only known after delivery (the CLI holds it without showing it).
 */
export type PeerMessage = {
  /** The CLI's message uuid (`peer_accept.ids` / `peer_dismiss.ids`). */
  id: string;
  /** Reply address the sender gave (`uds:/tmp/cc-socks/<pid>.sock`). */
  from: string;
  fromName: string | null;
  verifiedPeerPid: number | null;
  /** Why the CLI held it (`explicit-setting` = ReviewGate's hold, `mode-mismatch`, …); null when it was not held. */
  cause: string | null;
  /** ISO-8601 */
  receivedAt: string;
  /** held → (peer_accept) delivering → delivered; or dropped. */
  state: "held" | "delivering" | "delivered" | "dropped";
  /** dropped: `refused` (peer_dismiss / off), `expired`, `discarded` (the session ended first), or the CLI's own word. */
  outcome?: string;
  /** What the peer wrote (envelope stripped), once delivered. */
  body?: string;
  /** The transcript turn it runs in (a review turn of its own) once accepted. */
  turn?: number;
  /** Delivered without being held (a CLI without hold support, or a policy that accepts): it ran outside the review gate, its changes were blocked (§18). */
  unprompted?: true;
  /**
   * MARK: r2-peers — the live session of the user's registry the `from` address names (the lookup a SendMessage card's
   * `toSession` uses, §42.2), found while the message is held; absent while unknown or when no live session lists the
   * address. In mode `auto` only messages with it run by themselves — the others wait for the user's answer.
   */
  sender?: PeerSessionInfo;
};

/** §29: a turn the CLI runs that is not ours (a peer message it delivered by itself, …): `send` waits (`gate_closed:external_turn`). */
export type ExternalTurn = { commandUuid: string | null; since: string; peer: { from: string; fromName: string | null; verifiedPeerPid: number | null } | null };

// ---------------------------------------------------------------- App → Engine

export type Cmd<T extends string, P = {}> = { type: T; id?: string } & P;

export type ClientKind = "mac" | "windows" | "test";

/** What a client can do beyond its kind (§57.17). Absent = nothing extra. */
export type ClientCapabilities = {
  /** §57.17: the client can run a terminal chat's PTY. Honoured for a `windows` client (mac / test always can). */
  terminalChat?: boolean;
  /** §57.14 / §57.17: the client shows a terminal chat's staged Request changes (`terminal.requestQueued`: when it reaches
   * Claude, Paste, Cancel) — `request_changes` works in a windows client's terminal chat. Honoured with `terminalChat`. */
  terminalRequestChanges?: boolean;
  /** §57.15 / §57.17: the client answers a terminal chat's bridged permission dialogs (`terminal.permissions`, Allow
   * once / Deny → `terminal_permission_response`) — its spec gets the `PermissionRequest` hook. With `terminalChat`. */
  terminalPermissionBridge?: boolean;
  /** §57.10 / §57.17: the client keeps a terminal chat's PTY running when the user switches away (and ends it when the
   * entry leaves `state.sessions.backgroundTerminals`) — a switch parks the chat instead of ending it. With `terminalChat`. */
  terminalBackground?: boolean;
  /** §57.13 / §57.17: the client shows a terminal chat's cost and context (`terminal.status`) — its spec gets the statusLine
   * tee (on a Windows host the PowerShell one), the user's own status line kept in the TUI. With `terminalChat`. */
  terminalStatusLine?: boolean;
};

export type HelloCommand = Cmd<"hello", {
  protocolVersion: 2;
  client: ClientKind;
  env?: Record<string, string>;
  settings: Settings;
  capabilities?: ClientCapabilities;
}>;

export type EngineCommand =
  | HelloCommand
  | Cmd<"set_settings", { settings: Partial<Settings> }>
  | Cmd<"open_project", { path: string; takeover?: boolean }>
  | Cmd<"switch_project", { path: string; takeover?: boolean }>
  | Cmd<"close_project">
  | Cmd<"init_repo">
  /**
   * §59: while `state.gitInit` is set — review the folder through a hidden repository kept outside it (no `.git` in the
   * folder), then start the session. `confirm` is required when `gitInit.looksUnsafe` (else refused `folder_unsafe`).
   */
  | Cmd<"track_without_git", { confirm?: boolean }>
  | Cmd<"cancel_git_init">
  | Cmd<"restart_session">
  /** `mentions`: repo-relative paths (§23); `attachments`: images (§24). */
  | Cmd<"send", { text: string; acceptPending?: boolean; mentions?: string[]; attachments?: SendAttachment[]
      /** MARK: wave5 w5-model — §43.4: this message only runs on this model (`set_model.model` rules); wins over auto. */
      model?: string }>
  | Cmd<"request_changes", { extra?: string; noteIds?: string[] }> // noteIds: only these unsent notes (default: all)
  /** §56.2 `takeBack`: also take back what waits in the turn (Esc with unsent messages) → `interrupted`. */
  | Cmd<"interrupt", { takeBack?: boolean }>
  | Cmd<"permission_response", { requestId: string; allow: boolean; message?: string; updatedInput?: Record<string, unknown>; remember?: boolean
      /** MARK: wave4b w4b-follow — §39.4: allow a worktree-creating command and hand this chat to the new worktree once it ran (`followUp` is sent there). */
      follow?: boolean; followUp?: string
      /** r2-chats-cards M25 — §33.10, with `allow: false`: "멈추기" also ends the turn like Stop (the main agent's card only). */
      interrupt?: boolean
      /** §33.10, with `allow: false` and no `message`: "건너뛰고 계속" — Claude goes on without this call. */
      skip?: boolean }>
  | Cmd<"forget_allows">
  | Cmd<"set_permission_mode", { mode: PermissionMode }>
  | Cmd<"plan_response", { approve: boolean; mode?: PermissionMode; message?: string
      /** MARK: wave4d w4d-plan — §42.1: implement in a fresh chat of this worktree, or in the workbench at `path` (approve only). */
      into?: PlanInto; path?: string }>
  /** MARK: wave4d w4d-plan — §42.1: the plan file this chat's "plan vs actual" follows (`null`: back to the automatic sources). */
  | Cmd<"plan_follow", { path: string | null }>
  | Cmd<"accept", { paths: string[] }>
  | Cmd<"unaccept", { paths: string[] }> // accepted → pending again (nothing on disk changes)
  | Cmd<"accept_all">
  /** §64: "Allow for this turn" — the review-first rule lets Claude's calls through until the running turn ends; refused `no_turn`. */
  | Cmd<"review_first_allow_turn">
  /** `force: true` reverts even files the user edited after the review was collected (otherwise refused `file_changed_since_review`). */
  /** §66 `to`: a file with an `acceptedBase` goes back to the accepted content (default) or to A (`round`); others always to A. */
  | Cmd<"reject", { paths: string[]; force?: boolean; to?: RejectTarget }>
  /** §31: without `includeExternal` only the pending files Claude changed (`origin` tool / bash) are reverted. */
  | Cmd<"reject_all", { force?: boolean; includeExternal?: boolean }>
  /**
   * Reverts only these hunks (`FileDiff.hunks[].id` of the file's current diff) of a pending modified file (§17).
   * §34.1 `expectedBaseTree`: the `file_diff.baseTree` the ids came from — A, or (§66) the file's `acceptedBase.tree` for the
   * since-accepted diff; anything else refuses `stale_diff`. Absent: the file's default range (§66).
   * §83.4 `force`: also when the file holds what the user saved in the app; a file that changed on disk is refused all the same.
   */
  | Cmd<"reject_hunks", { path: string; hunks: number[]; expectedEndTree?: string; expectedBaseTree?: string; force?: boolean }>
  | Cmd<"retry_collect">
  | Cmd<"add_note", { path: string; line: number | null; side: DiffSide; excerpt: string; body: string }>
  | Cmd<"remove_note", { noteId: string }>
  | Cmd<"edit_note", { noteId: string; body: string }> // an unsent note's text
  /** §34.1 `since`: which part of the change (default: §66 — `accepted` with an `acceptedBase`, else `review`); also served while a turn runs (§34.2, `stale`). */
  | Cmd<"select_file", { path: string; since?: DiffSinceRequest; /** MARK: wave4c w4c-review — §41.3: the diff with whitespace ignored (`-w`); its hunk ids are not `reject_hunks` ids. */ ignoreWhitespace?: boolean }>
  | Cmd<"full_file", { path: string; since?: DiffSinceRequest }>
  /** §34.6: the running turn's changes so far (read-only); replies `live_changes`. */
  | Cmd<"live_changes">
  /** §34.6: one file of `live_changes`; replies `file_diff {scope: "live"}`. */
  | Cmd<"live_diff", { path: string }>
  /** The kept output of a Bash `tool_result` (≤ ~20k chars, this engine's lifetime only); replies `tool_output`. */
  | Cmd<"tool_output", { toolUseId: string }>
  | Cmd<"branches">
  /** §82 `changes`: to an existing branch with uncommitted changes — left in a stash on the current branch, or brought along. */
  | Cmd<"switch_branch", { name: string; changes?: BranchChanges }>
  /**
   * §75.3 `fetch`: a remote-tracking `from` (`origin/develop`) is fetched first, as `workbench_create` does (`fetch_failed` when it fails and there is no local ref).
   * §82 `changes`: what happens to uncommitted changes — `leave` stashes them on the current branch first, `bring` lets git carry
   * them (`changes_conflict` when it cannot). Absent: as before (with `from`, a dirty tree refuses `switch_blocked:dirtyWorktree`).
   * §82 `requireFetch`: with `fetch`, a failed fetch is refused `fetch_failed` even when a local copy of `from` exists.
   */
  | Cmd<"create_branch", { name: string; from?: string; fetch?: boolean; changes?: BranchChanges; requireFetch?: boolean }>
  /** §82: puts back exactly the ReviewGate stash `stash` (a `state.branches.leftChanges[].stash`) and drops it; `restore_conflict` changes nothing. */
  | Cmd<"restore_left_changes", { stash: string }>
  /** §82.2 (0.6.1): drops exactly the ReviewGate stash `stash` (a `state.branches.leftChanges[].stash`) — 버리기; nothing else changes. */
  | Cmd<"drop_left_changes", { stash: string }>
  /**
   * §82.3: what a task start would meet in the base project at `path` (any folder; read-only, no project needed) → replies
   * `task_start_check`. `branch`: the branch the task would get; `folder`: the workbench folder the client would use (absent:
   * the one `workbench_create` chooses for `branch`, with `location`); `taskId`: the task's id, what a free folder gets first.
   */
  | Cmd<"task_start_check", { path: string; branch?: string; folder?: string; location?: WorkbenchLocation; taskId?: string }>
  | Cmd<"pr_list">
  | Cmd<"pr_open", { summaryId: string }>
  | Cmd<"pr_close">
  | Cmd<"pr_select_file", { filename: string }>
  | Cmd<"pr_add_draft", { path: string; line: number; side: "LEFT" | "RIGHT"; startLine?: number; body: string }>
  | Cmd<"pr_remove_draft", { draftId: string }>
  | Cmd<"pr_submit", { event: ReviewEvent; body: string }>
  | Cmd<"pr_reply", { commentId: number; body: string }>
  | Cmd<"pr_reload_comments">
  /** §60: a general comment on the selected PR's conversation; `no_pr_selected` / `empty_body` / `pr_comment_failed:<gh's first line>`. */
  | Cmd<"pr_comment", { body: string }>
  | Cmd<"accounts">
  | Cmd<"login_in_terminal", { host: string }>
  /** §50: a message into the turn that runs (as typing while Claude works in the terminal); `steer_unavailable:<why>` otherwise. */
  | Cmd<"steer", { text: string; mentions?: string[] }>
  /** §50.3: takes back a message of `state.session.steering` before Claude reads it; `steer_already_read` / `steer_take_back_failed` otherwise. */
  | Cmd<"steer_take_back", { messageId: string }>
  /** §56.1 `/btw`: a side question answered apart (no tools, never in the chat) → `btw_answer`. */
  | Cmd<"btw_ask", { question: string }>
  /** §67.1 `/add-dir`: Claude may also work in `path` (absolute, `~/…`, or relative to the project) from the next message on. */
  | Cmd<"add_dir", { path: string }>
  /** §67.1: the chat's added directory `path` (as `state.session.addedDirs` lists it) is no longer Claude's to work in. */
  | Cmd<"remove_dir", { path: string }>
  /** §70.4 Alt+T: extended thinking on or off for the current chat, from the CLI's next request on. */
  | Cmd<"set_thinking", { enabled: boolean }>
  /**
   * §70.3 `/export [file]`: the conversation as plain text → `chat_export`. With `path` (absolute, `~/…`, or relative to the
   * project folder) it is written there — an existing file is refused unless `replace` (a save dialog asked already).
   */
  | Cmd<"export_chat", { path?: string; replace?: boolean }>
  /** §70.3 `/copy [N]`: Claude's Nth-latest answer (1 = the latest) → `response_text`; the client puts it on the clipboard. */
  | Cmd<"copy_response", { n?: number }>
  /** §72.1 `/hooks`: the hooks in effect for the session, read from the settings files it loads → `hooks_list`. */
  | Cmd<"hooks_list">
  /** §72.2 `/output-style`: the styles the session offers, the current one and where it is set → `output_styles`. */
  | Cmd<"output_styles">
  /**
   * §72.2 `/output-style <name>`: switches the session's style through the CLI's own settings writer — `outputStyle` in
   * `.claude/settings.local.json`, live from the next message, as the terminal's command → `output_styles`.
   */
  | Cmd<"output_style_set", { name: string }>
  /** §72.3 `/plugin`: installed plugins, the ones the marketplaces offer, and the marketplaces → `plugins_list`. */
  | Cmd<"plugins_list">
  /**
   * §72.3: one of the CLI's own plugin commands (`claude plugin <action> <target> [--scope] --json`, never a shell) →
   * `plugin_result`. The clients confirm install, uninstall and the marketplace changes before they send it.
   */
  | Cmd<"plugin_run", { action: PluginAction; target: string; scope?: "user" | "project" | "local" }>
  /** §72.3 `/reload-plugins [--force]`: the session's plugins from disk again → `plugins_reloaded`. */
  | Cmd<"plugins_reload", { force?: boolean }>
  /** §67.2 `!`: runs `command` in the project folder between turns; its row and output go to Claude with the next message. */
  | Cmd<"shell_run", { command: string }>
  /** §67.2: stops the running `!` command (its process tree); refused `no_shell_running` when none runs. */
  | Cmd<"shell_cancel">
  /** §57: how to start `claude` for the current terminal chat; replies `terminal_spec`. Each call issues a fresh hook token (the previous one is retired). */
  | Cmd<"terminal_spec", { sessionId: string }>
  /** §57: the app's PTY runs it (pid of the exec'd claude). */
  | Cmd<"terminal_started", { sessionId: string; pid: number }>
  /** §57: the app's PTY ended; an open review turn ends (`stopReason: "terminal_exited"`). */
  | Cmd<"terminal_exited", { sessionId: string; exitCode: number | null }>
  /** §57: "Review now" — ends the open turn (Esc left it open); refused `no_turn` when none is open. */
  | Cmd<"terminal_end_turn", { sessionId: string }>
  /** §57.14: unstages a Request changes of the terminal chat; refused `no_request_queued`. */
  | Cmd<"terminal_request_cancel", { sessionId: string }>
  /** §57.15: answers a bridged permission dialog; refused `permission_gone` (answered in the TUI, or stale), `follow_not_allowed`. */
  | Cmd<"terminal_permission_response", { sessionId: string; requestId: string; allow: boolean; message?: string; follow?: boolean }>
  /** §52: stops a background task (`Query.stopTask`). */
  | Cmd<"task_stop", { taskId: string }>
  /** §52: Ctrl+B — the running Bash call (all foreground tasks without an id) goes on in the background; replies `task_background`. */
  | Cmd<"task_background", { toolUseId?: string }>
  /** §52: the last 64 KiB of a background task's output; replies `task_output`. */
  | Cmd<"task_output", { taskId: string }>
  | Cmd<"workbench_list">
  /** §36.12: `from` may be a remote branch (`origin/develop`), fetched first unless `fetch: false`; `setup` (default true) copies files and runs the setup command; §36.14 `fromPr`. */
  /** §49: `task` — the new workbench's window starts a fresh chat with this message (in `mode`), apart from this chat. */
  /** §82 `requireFetch`: a failed fetch of a remote `from` is refused `fetch_failed` even when a local copy exists; an existing empty `path` is taken. */
  | Cmd<"workbench_create", { branch: string; from?: string; path?: string; fetch?: boolean; setup?: boolean; location?: WorkbenchLocation; fromPr?: WorkbenchFromPr; task?: WorkbenchTask; requireFetch?: boolean }>
  /** §75.3 `deleteBranch`: then `git branch -d` (`-D` with `force`); a refused delete keeps the branch (`branchKept` in the reply). */
  /** §75.3 `head` / `branch`: the commit and branch the client acted on (`WorkbenchDone`); another HEAD or branch there now is refused `worktree_head_changed`. */
  | Cmd<"workbench_remove", { path: string; force?: boolean; deleteBranch?: boolean; head?: string; branch?: string }>
  | Cmd<"workbench_prune">
  /** §75.3: the workbenches whose work is finished (`fetch`, default true: `git fetch --prune` of the remote first); replies `workbench_done`. */
  | Cmd<"workbench_done_scan", { fetch?: boolean }>
  | Cmd<"pr_create", { base: string; title?: string; body?: string; draft?: boolean } & PRCreateMeta>
  /** §68.5 `extraPaths`: changed files outside the review (`commit_others`) committed along; never marked accepted. */
  | Cmd<"commit", { message: string; paths?: string[]; extraPaths?: string[]; push?: boolean }>
  | Cmd<"push">
  | Cmd<"refresh", { scope?: RefreshScope[] }>
  | Cmd<"session_list">
  | Cmd<"session_new", { kind?: SessionKind }>
  /**
   * MARK: terminal-continue — §57.9: carries chat `sessionId`'s Claude conversation into a new terminal chat (Mac only): its
   * CLI stops, the new chat resumes that conversation in the TUI and becomes the current one; the chat stays as a record.
   */
  | Cmd<"session_continue_terminal", { sessionId: string }>
  // `sessionId`, not `id`: `id` is the reply-correlation field of every command.
  | Cmd<"session_open", { sessionId: string }>
  | Cmd<"session_rename", { sessionId: string; title: string }>
  | Cmd<"session_archive", { sessionId: string; archived: boolean }>
  | Cmd<"session_delete", { sessionId: string }>
  | Cmd<"tabs_set", { openTabIds: string[] }>
  /** Past review rounds (docs/PROTOCOL.md §14); replies `review_history`. Default: the current session's; `all` = every session of the worktree. */
  | Cmd<"review_history", { sessionId?: string; all?: boolean }>
  /** Diff of one file of a history entry between its pinned trees; replies `history_diff`. */
  | Cmd<"history_diff", { entryId: string; path: string; final?: boolean }>
  // MARK: wave4c w4c-review — §41.3
  /** The new side of a history file's diff (the tree `history_diff` diffs to), for "20줄 더 보기"; replies `file_lines`. */
  | Cmd<"history_file_lines", { entryId: string; path: string; final?: boolean }>
  /** The open PR's file at its head commit, for "20줄 더 보기"; replies `file_lines`. */
  | Cmd<"pr_file_lines", { filename: string }>
  /** Both sides of a changed png / jpg / gif of the review (each ≤ 2 MB); replies `file_image`. */
  | Cmd<"file_image", { path: string }>
  // §21 side questions
  | Cmd<"side_ask", { threadId?: string; anchor?: SideAnchor; question: string; /** §40.3: fork the current main conversation again (with the thread's Q&A so far). */ refork?: boolean }>
  | Cmd<"side_list">
  | Cmd<"side_close", { threadId: string }>
  | Cmd<"side_cancel", { threadId: string }>
  | Cmd<"side_promote_draft", { threadId: string }>
  | Cmd<"side_promote", { threadId: string; as: "message" | "note"; text?: string; acceptPending?: boolean; /** §40.3: the client queued the text for the main conversation: only recorded. */ queued?: boolean }>
  // §22 MCP servers
  | Cmd<"mcp_status">
  | Cmd<"mcp_reconnect", { name: string }>
  | Cmd<"mcp_toggle", { name: string; enabled: boolean; /** §42.3: `repository` = every worktree of this repository; default this worktree. */ scope?: McpToggleScope }>
  | Cmd<"mcp_add", { name: string; scope: McpScope; config: McpAddConfig }>
  | Cmd<"mcp_remove", { name: string; scope: McpScope; /** §42.3: the `origin.file` the user confirmed — a folder above the project's `.mcp.json`. */ file?: string }>
  | Cmd<"mcp_auth", { name: string }>
  // §23–27
  /** Fuzzy file search for @-mentions (and Go to File, §65: `filesOnly` leaves the directories out); replies `files`. */
  | Cmd<"list_files", { query: string; limit?: number; filesOnly?: boolean; /** §65.9: git-ignored files too (`ignored: true`) */ includeIgnored?: boolean }>
  /** An image a transcript row references by hash; replies `attachment`. */
  | Cmd<"attachment_get", { hash: string }>
  /** Model / effort of the running session from its next request on; persisted per project. `effort: null` = the model's default. */
  | Cmd<"set_model", { model: string; effort?: EffortLevel | null }>
  /** Edit & retry: rewind the conversation and/or Claude's file changes to the start of `toTurn`; replies `rewound`. */
  | Cmd<"rewind", { toTurn: number; mode: RewindMode; editText?: string; mentions?: string[]; attachments?: SendAttachment[]; force?: boolean }>
  /** Runs the CLI's `/compact [focus]` as a turn. */
  | Cmd<"compact", { focus?: string }>
  // §29 peer messages
  /** Runs every held peer message as one review turn (gate rules of `send`); `ids` = the held ids the user saw (else `peer_inbox_changed`). */
  | Cmd<"peer_accept", { ids?: string[] }>
  /** Refuses every held peer message (the senders get a "not delivered" receipt); `ids` as for `peer_accept`. */
  | Cmd<"peer_dismiss", { ids?: string[] }>
  /** This project's peer mode, live and persisted (`settings.peerInbound` is the default). */
  | Cmd<"peer_set", { mode: PeerInboundMode }>
  // §31
  /** Empties the review list (notes too) without touching any file; what was pending stays on disk as it is. */
  | Cmd<"finish_review">
  /** Dismisses `state.gate.stale` ("이어서 리뷰"); the review is kept as it is. */
  | Cmd<"keep_review">
  /** §33.8: the user's Claude Code allow rules and what ReviewGate does with each; replies `permission_rules`. */
  | Cmd<"permission_rules">
  // §36 wave 3
  /** §36.1: a subagent's whole cleaned report (also after a restart: read back from the transcript); replies `agent_report`. */
  | Cmd<"agent_report", { toolUseId: string }>
  /** §36.2: stops that one subagent (`query.stopTask`); the main turn and the other agents go on. */
  | Cmd<"stop_agent", { toolUseId: string }>
  /** §36.7: after an init-timeout fallback, restart the session with the user's extensions again. */
  | Cmd<"retry_extensions">
  /** §36.8: the installed CLI versions; replies `cli_versions`. */
  | Cmd<"cli_versions">
  /** §36.9: the user's other Claude sessions of this repository; replies `cli_sessions`. */
  | Cmd<"cli_sessions">
  /** §36.9: resume a terminal Claude session as a new chat of this window (the review gate applies from then on). */
  | Cmd<"cli_session_import", { sessionId: string }>
  /** §36.11: a commit message drafted by a read-only fork; replies `commit_draft`. `paths` as `commit`. */
  | Cmd<"commit_draft", { paths?: string[] }>
  /** §36.12: where `workbench_create` would put the workbench and what it would copy; replies `workbench_preview`. */
  | Cmd<"workbench_preview", { branch: string; from?: string; location?: WorkbenchLocation }>
  /** §36.13: AI pre-review of the round in a read-only fork; replies `prereview` (status `running`). */
  | Cmd<"prereview_start", { scope: PreReviewScope; paths?: string[]; effort: PreReviewEffort }>
  | Cmd<"prereview_cancel", { prereviewId: string }>
  | Cmd<"prereview_dismiss", { prereviewId: string; findingId: string }>
  // MARK: guide — §79
  /**
   * §79: a guide of the round's files by a read-only fork; replies `guide` (run `running`). No field: the eligible files
   * without a fresh guide; `rewrite`: every eligible file; `paths`: those files, written again.
   */
  | Cmd<"guide_start", { paths?: string[]; rewrite?: boolean }>
  /** §79: stops a running guide run (it ends `cancelled`, the queue emptied). */
  | Cmd<"guide_cancel", { guideId: string }>
  // MARK: wave4 w4-history — §38.3
  /** Older rows of a chat's transcript (default the current chat), ending before row `before`; replies `transcript_page`. */
  | Cmd<"transcript_page", { sessionId?: string; before: number; beforeAt?: string; limit?: number }>
  /** The user messages and Claude answers of every chat of the worktree that contain `query`; replies `transcript_search`. */
  | Cmd<"transcript_search", { query: string; limit?: number; /** MARK: wave4c w4c-review — §41.3: matches per chat (1–10, default 1); the rest are counted. */ perChat?: number }>
  // MARK: wave4b w4b-bigturn — §39.1
  /** Saves the review, its history and the chat's checkpoints again after a failure; refused `save_failed` while one still fails. */
  | Cmd<"retry_save">
  /** Old review rounds and checkpoints of this worktree: `apply` false (default) only counts; replies `history_cleanup`. */
  | Cmd<"history_cleanup", { keep?: number; apply?: boolean }>
  // MARK: wave4b w4b-follow — §39.4
  /** Hands this chat to another worktree of this repository (`interrupt`: stop the running turn first); emits `chat_moved`. */
  | Cmd<"chat_move", { path: string; interrupt?: boolean; followUp?: string }>
  /** Takes the chats handed to this worktree by `chat_move` and opens the newest one. */
  | Cmd<"chat_receive">
  // MARK: wave4c w4c-trust — §41.2
  /** This repository's auto-accept rules (every worktree of it; a rule left out is off); applies from the next collection. */
  | Cmd<"set_auto_accept", { rules: AutoAcceptRules }>
  /** Files a rule accepted go back to pending (`paths` absent: every such file); nothing on disk changes. */
  | Cmd<"auto_accept_undo", { paths?: string[] }>
  /** Puts back the last single-file reject (`state.gate.rejectUndo`): the proposal returns to disk and to the review, pending. */
  | Cmd<"reject_undo", { path: string }>
  // MARK: wave4c w4c-commit — §41.1
  /** The commit format learned from the recent subjects and the branch's issue number; replies `commit_format`. */
  | Cmd<"commit_format">
  /** A PR title / body from the branch's commits since `base`, whether the branch has an upstream, whether `gh` is ready; replies `pr_draft`. */
  | Cmd<"pr_draft", { base: string }>
  /** §51: the PR sheet's title / description written by a read-only fork from the branch's commits and diff since `base`, the repository's PR template and the sheet's `title` / `body`; replies `pr_ai_draft`. */
  | Cmd<"pr_ai_draft", { base: string; title?: string; body?: string }>
  // §53 commits in meaningful units
  /** §53: the accepted files as hunks of `git diff HEAD` (what a commit takes from the worktree); replies `commit_hunks`. `paths` as `commit`. */
  | Cmd<"commit_hunks", { paths?: string[] }>
  /** §53: the commits in order (hooks run, the worktree untouched), then one push when `push` (default `settings.commitPushByDefault`); replies `committed_series`. */
  | Cmd<"commit_series", { commits: CommitPlan[]; push?: boolean }>
  /** §53: Claude's proposal of the split in a read-only fork (side lane); replies `commit_split_draft`. `paths` as `commit`. */
  | Cmd<"commit_split_draft", { paths?: string[] }>
  // MARK: git-sync — §68
  /** §68.1: `git fetch --prune` of the upstream's remote (else `origin`), every remote with `all`; `auto` is the throttled, quiet one; replies `fetched`. */
  | Cmd<"git_fetch", { all?: boolean; prune?: boolean; auto?: boolean }>
  /**
   * §68.2: the current branch from its upstream — fast-forward only; `rebase` (§68.3) only on a clean tree with no review;
   * `merge` (sweep 2 d.2) a merge commit when diverged (`git pull --no-rebase`); replies `pulled`.
   */
  | Cmd<"git_pull", { rebase?: boolean; merge?: boolean }>
  /** §68.5: changed files outside the review (the commit sheet's second group); replies `commit_others`. `paths`: the ticked ones — `suggestedMessage` then describes only those. */
  | Cmd<"commit_others", { paths?: string[] }>
  // MARK: wave4d w4d-config — §42.3
  /** A CLAUDE.md / CLAUDE.local.md of this project (`path` project-relative, or absolute inside it); replies `claude_md`. */
  | Cmd<"claude_md_read", { path: string }>
  /** Saves it: `baseSha` = the read's `sha` (null = create a missing file); refused while Claude works or the file is in the review; replies `claude_md`. */
  | Cmd<"claude_md_write", { path: string; text: string; baseSha: string | null }>
  // MARK: wave5 w5-brain — §43.2
  /** The sub-brain (auto memory) of this repository; `watch` true / false starts / stops the 4 s re-read that sends each change as `brain`; replies `brain`. */
  | Cmd<"brain", { watch?: boolean }>
  /** One memory's text (`name` as listed, read only); replies `brain_memory`. */
  | Cmd<"brain_read", { name: string }>
  // MARK: wave5 w5-graph — §43.3
  /** The code graph's summary (`<root>/graphify-out/GRAPH_REPORT.md`, else the main worktree's) and its freshness; replies `code_graph`. */
  | Cmd<"code_graph">
  /** Runs `graphify update .` in the project root (one at a time, ≤ 10 minutes); replies `code_graph` with `build.running`, then emits `code_graph` while it runs and when it ends. */
  | Cmd<"code_graph_build">
  // MARK: wave6 w6-statusline — §44.2
  /**
   * The user's Claude Code status line: `columns` = how wide the client draws it (20–1000, default 120; the command's
   * `COLUMNS`), `visible` = it is on screen (default true; the command runs only then). Replies `status_line`, then emits
   * `status_line` (no id) whenever what it shows changes.
   */
  | Cmd<"status_line", { columns?: number; visible?: boolean }>
  // MARK: code-browser — §47
  /** Any file of the project, read-only (repo-relative, as `list_files` / `project_search` name it); replies `project_file`. */
  | Cmd<"project_file", { path: string; /** §83: the reply's `edit` carries the file's whole text too. */ text?: boolean }>
  /**
   * §83: writes the user's `text` to an existing project file, when the disk still holds `version` (`project_file.edit`) — or
   * `overwrite`, the `version` a `file_changed_on_disk` refusal named. Replies `file_saved`.
   */
  | Cmd<"save_file", { path: string; text: string; version: string; overwrite?: string }>
  /**
   * `git grep` over the project's files (a fixed string, or with `regex` a Perl-compatible regular expression — refused
   * `invalid_regex:<reason>` when it does not compile; case ignored unless `caseSensitive`); replies `project_search`.
   */
  | Cmd<"project_search", { query: string; caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean; limit?: number }>
  /** MARK: file-tree — §84: one folder's children for the folder tree (repo-relative, "" = the root); replies `dir` (lane "query"). */
  | Cmd<"list_dir", { path: string }>
  // MARK: diagnostics — §85
  /**
   * §85.1: check a JS / TS / Vue file with the language server — `text` the editor's (unsaved) text, absent: the file on disk;
   * `version` the client's own token of that text, echoed by the `diagnostics` event (lane "diag"). Replies `result` at once;
   * the answer follows as `diagnostics` (no id) after a 300 ms pause, only for the latest `version` of the path. MARK: lint —
   * §85.9: while the project's own ESLint is allowed, it answers too, on an event of its own (`source: "eslint"`).
   */
  | Cmd<"file_diagnostics", { path: string; version: string; text?: string }>
  // MARK: build-check — §85.3
  /**
   * §85.3: compile the open Java / Kotlin project with its own Gradle wrapper or Maven (in the background; a running check
   * is stopped first). Replies `build_check` (`running`); emits `build_check` when it ends. Refused `build_check_needs_consent`
   * until `build_check_consent {allow: true}` for this root, `build_check_unavailable` when there is nothing to run.
   */
  | Cmd<"build_check">
  /** §85.3: stops the running check (`cancelled`); nothing running: nothing happens. */
  | Cmd<"build_check_cancel">
  /** §85.3: the user allows (or, false, no longer allows) this project root's build to run; remembered by the engine. */
  | Cmd<"build_check_consent", { allow: boolean }>
  /**
   * MARK: lint — §85.9: the user allows (or, false, no longer allows) this project root's own ESLint to run on
   * `file_diagnostics`; remembered by the engine apart from the build's consent. Replies `result` (lane "lint").
   */
  | Cmd<"lint_consent", { allow: boolean }>
  // MARK: code-nav — §62
  /**
   * Where `symbol` is declared (search-based, no language server): `fromPath` / `line` = where the user clicked (ranking by
   * its imports, package and folder). Replies `definitions`, best first, at most 50.
   */
  | Cmd<"find_definition", { symbol: string; fromPath?: string; line?: number; /** §65 */ column?: number; /** §65: `this`, `user`, `CartService` in `user.symbol` */ receiver?: string }>
  /** Every line holding `symbol` as a whole word (`git grep -w -F`), the clicked file first. Replies `references`. */
  | Cmd<"find_references", { symbol: string; fromPath?: string; limit?: number; /** §73: where the name is (the language server's position) */ line?: number; column?: number }>
  // MARK: ide-nav — §65
  /** The outline of one file (file order, `depth` = its containers); replies `document_symbols`. */
  | Cmd<"document_symbols", { path: string }>
  /** Fuzzy symbol search over the project's index (built on first use); replies `workspace_symbols`. */
  | Cmd<"workspace_symbols", { query: string; limit?: number; /** §65.9: only these kinds (Search Everywhere's Classes tab); absent / empty: every kind */ kinds?: DefinitionKind[] }>
  /** Lines around `line` of a file for a peek / hover (≤ 80); replies `definition_preview`. */
  | Cmd<"definition_preview", { path: string; line: number; before?: number; after?: number }>
  /** Builds the symbol index now (`full`: from scratch, else only what changed); replies `nav_index`, progress in `state.nav`. */
  | Cmd<"nav_index_build", { full?: boolean }>
  // MARK: task-start — §63
  /** One GitHub issue for "Start from a task" (`gh issue view`): `123`, `#123`, `owner/repo#123` or an issue URL. Replies `task_fetched`. */
  | Cmd<"task_fetch", { ref: string }>
  /** §75.2: a task read by Claude with one MCP server's tools (a fresh read-only query); replies `task_read`. */
  | Cmd<"task_read", { ref: string; server: string; fields: { name: string; hint?: string }[] }>
  // §69 start without a folder
  /** The folder name a new project would get from `text` (the first prompt, or a typed name) under `parent` (default `~/ReviewGate`); replies `project_name`. */
  | Cmd<"project_name", { text: string; parent?: string }>
  /** Makes `<parent>/<name>` (`-2`, `-3`, … when taken), `git init`s it and opens it; replies `project_created`. */
  | Cmd<"project_create", { name: string; parent?: string }>
  /** Which of `paths` (recent projects, most recent first) have the task's repository as a git remote; replies `project_matches`. */
  | Cmd<"project_match", { ref: string; paths: string[] }>
  /** §74: what a pasted repository URL clones — the folder under `parent`, the recent `paths` that already have it; replies `project_clone_preview`. */
  | Cmd<"project_clone_preview", { url: string; name?: string; parent?: string; paths?: string[] }>
  /** §74: `git clone` into `<parent>/<name>` (`-2`, … when taken) and an open, `project_clone_progress` meanwhile; replies `project_cloned`. */
  | Cmd<"project_clone", { url: string; name?: string; parent?: string; branch?: string }>
  /** §74: stops the running clone and removes its folder (that `project_clone` is refused `clone_cancelled`). */
  | Cmd<"project_clone_cancel">
  | Cmd<"shutdown">;

// ---------------------------------------------------------------- §21 side questions

/**
 * What a side question is about; every field optional. `entryId`: a review-history entry (§14) instead of the current review.
 * §36.14 `pr`: a line / hunk of the PR open in the PR tab (the other fields are then ignored).
 */
export type SideAnchor = {
  path?: string; hunkId?: number; line?: number; side?: DiffSide; toolUseId?: string; entryId?: string; pr?: SidePrAnchor; quote?: SideQuoteAnchor;
  /** §80: asked at the code — the clients show the thread as a card under its anchor (kept with the thread; the prompt ignores it). */
  inline?: true;
  /** §80: the file's `changedFiles[].blob` when asked (a card about another version is shown folded). */
  blob?: string;
};
/** A tool call the side session made (read-only tools only; `denied` when the read-only policy refused it). */
export type SideToolCall = { id: string; name: string; input: Record<string, unknown>; isError?: boolean; preview?: string; denied?: true };
export type SideMessage = {
  role: "user" | "assistant";
  text: string;
  /** ISO-8601 */
  at: string;
  toolCalls?: SideToolCall[];
  /** assistant only */
  costUSD?: number;
  durationMs?: number;
  stopReason?: string;
};
export type SideThread = {
  id: string;
  /** The main chat (SessionMeta.id) the thread belongs to. */
  mainSessionId: string | null;
  anchor: SideAnchor | null;
  createdAt: string;
  updatedAt: string;
  /** First line of the first question, ≤ 60 chars. */
  title: string;
  messages: SideMessage[];
  status: "idle" | "running" | "error";
  error: string | null;
  /** The side Claude session (a fork of the main one); null until the CLI started it. */
  sessionId: string | null;
  /** How the first question was started: forked at the main session's last completed turn, a full fork, or fresh (no main conversation yet). §36.10: `atTurn`, `runningTurn`. */
  fork: SideFork | null;
  /** Accumulated cost of the thread (every question + promote drafts). */
  costUSD: number;
  /** `side_promote` calls (newest last, ≤ 20). */
  promotions?: { as: "message" | "note"; at: string; /** §40.3: put in the client's queue (the main turn was running), not sent yet. */ queued?: true }[];
};

// ---------------------------------------------------------------- §22 MCP servers

/** §36.6 `local`: `claude mcp add/remove --scope local` (this project, only this user: `~/.claude.json`). */
export type McpScope = "session" | "project" | "user" | "local";
export type McpAddConfig =
  | { type?: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { type: "http" | "sse"; url: string; headers?: Record<string, string> };
export type McpServerInfo = {
  name: string;
  status: "connected" | "failed" | "needs-auth" | "pending" | "disabled";
  /** The SDK's raw scope string (project, user, local, claudeai, managed, dynamic, …), null when unknown. */
  scope: string | null;
  source: "user" | "project" | "local" | "plugin" | "claude.ai" | "managed" | "session" | "unknown";
  transport: "stdio" | "http" | "sse" | "sdk" | "claudeai-proxy" | "unknown";
  /** null when the server did not report tools (not connected). */
  toolCount: number | null;
  tools: string[];
  error: string | null;
  serverInfo: { name: string; version: string } | null;
  /** Redacted: env / header VALUES are never sent, only their keys; secret-looking args and URL query values read "***". */
  config: { command?: string; args?: string[]; url?: string; envKeys?: string[]; headerKeys?: string[] } | null;
  /** Turned off with `mcp_toggle {enabled:false}`; persisted per project and re-applied at every session start. */
  disabledByUser: boolean;
  /** Added with `mcp_add {scope:"session"}`. */
  sessionAdded: boolean;
  // MARK: wave4d w4d-config — §42.3
  /** The file that defines it and whether ReviewGate can remove it there; absent from older engines. */
  origin?: McpServerOrigin;
  /** Which choice turned it off (`disabledByUser`): this worktree's or the repository's (every worktree). */
  disabledIn?: McpToggleScope;
  /** `mcp_auth` opened a terminal for it: the engine reconnects it on its polls until it connects (at most 10 minutes). */
  authWaiting?: true;
};

/** What `refresh` re-reads (docs/M15-POLISH.md); omitted = every applicable scope. */
export type RefreshScope = "review" | "branches" | "workbenches" | "pr" | "accounts";

export type EngineCommandType = EngineCommand["type"];

/** §57: what a chat runs — the app's chat UI (`chat`, the default) or the real `claude` TUI in a terminal (`terminal`). */
export type SessionKind = "chat" | "terminal";

// ---------------------------------------------------------------- Engine → App

export type GatePhase = "idle" | "starting" | "running" | "collecting" | "collect_failed" | "reverting" | "reviewing";

export type BlockedReason =
  | "git_init_needed"
  | "no_session"
  | "starting"
  | "running"
  | "awaiting_permission"
  | "collecting"
  | "reverting"
  /** An older engine's: since M30 (§3) a failed collection no longer closes the input. */
  | "collect_failed"
  | "pending_review"
  | "changes_requested"
  /** §67.2: a `!` command runs (`state.session.shell`); a message waits until it ends. */
  | "shell_running";

export type HudActivity = {
  kind: "idle" | "working" | "thinking" | "tool" | "subagent";
  toolName?: string;
  detail?: string;
  /**
   * §50: Claude's question (a main-agent `AskUserQuestion` card) is open — nothing runs until the user answers. With `kind:
   * "working"`, what an older client shows.
   */
  waitingFor?: "answer";
};

export type ProjectState = {
  path: string;
  root: string;
  name: string;
  branch: string | null;
  remoteURL: string | null;
  /**
   * MARK: r2-skills-side — §33.6 (M21): `git rev-parse --git-common-dir` (absolute): the repository all its worktrees share —
   * the clients keep "이 저장소에서 항상 허용" by it. Absent outside a repository's common dir lookup (and from older engines).
   */
  commonDir?: string;
  /**
   * §59: how the folder is reviewed — `git`: its own repository; `shadow`: tracked without git (a hidden repository
   * ReviewGate keeps outside the folder; branches, worktrees, commits, push and PRs are refused `not_a_git_repo`). Absent
   * from older engines (= `git`).
   */
  vcs?: ProjectVcs;
};

/** §59: `state.project.vcs`. */
export type ProjectVcs = "git" | "shadow";

export type GitInitState = { path: string; candidates: string[]; looksUnsafe: boolean };

export type SessionState = {
  open: boolean;
  starting: boolean;
  sessionId: string | null;
  model: string | null;
  capabilities: SessionCapabilities | null;
  /** `capabilities` come from `<gitdir>/reviewgate/capabilities.json` (last session) until the CLI reports fresh ones. */
  capabilitiesCached: boolean;
  /** The request that has waited longest (= `pendingPermissions[0]`); kept for clients that show one card at a time. */
  pendingPermission: PermissionRequest | null;
  /**
   * §33: every open permission request, oldest first (parallel subagents can ask at the same time). Always sent by
   * this engine; optional in the type so clients' hand-built placeholder states stay valid.
   */
  pendingPermissions?: PermissionRequest[];
  /** `restart_session` is available: a project is open and no session start is in flight. */
  canRestart: boolean;
  /** `permission_response { remember: true }` keys (`Bash:<program> <verb>` per simple command, §19.3 / `<tool>:<tool>`); cleared by `forget_allows`. */
  rememberedAllows: string[];
  /** Mode of the running session (docs/M20-MODES.md); persisted per project and restored on `open_project`. */
  permissionMode: PermissionMode;
  /** Plan proposed by the last plan-mode turn, awaiting `plan_response`; a plain `send` clears it. */
  pendingPlan: PendingPlan | null;
  /**
   * MARK: wave6 w6-terminal — §44.1: while `permissionMode` is `plan`, the mode before it — entered with
   * `set_permission_mode` or by Claude itself (EnterPlanMode); `plan_response {approve}` without `mode` goes back to `auto`
   * when it is `auto` (else `default`). null otherwise (also for a plan mode restored from the project's stored mode).
   * Always sent by this engine; absent from an older one.
   */
  prePlanMode?: PermissionMode | null;
  /**
   * What the session applied from the user's extensions (§16); null without a session start. Always
   * sent by this engine; optional in the type so clients' hand-built placeholder states stay valid.
   */
  extensions?: SessionExtensions | null;
  /** §25: the effort the session runs with (`set_model` / `settings.effort`); null = the model's default. */
  effort?: EffortLevel | null;
  /** §25: the model `set_model` / `settings.model` asked for (alias or id); `model` is what the CLI reports. null = the CLI default. */
  selectedModel?: string | null;
  /** §25: what `set_model.model` offers (the CLI's `supportedModels()`, else a static list). */
  availableModels?: ModelOption[];
  /** §26: the current chat's user turns, oldest first (≤ 50). */
  checkpoints?: TurnCheckpointView[];
  /** §30: the CLI answered initialize — it accepted the start (a resume found its conversation); false while starting and after a death. */
  ready?: boolean;
  /** §29: the effective peer mode of this project (`peer_set`, else `settings.peerInbound`, else `auto`). */
  peerInbound?: PeerInboundMode;
  /** §29: peer messages waiting for the user (`held`) or running (`delivering`), oldest first. */
  peerInbox?: PeerMessage[];
  /** §29: a turn the CLI runs that is not ours; `canSend` is false meanwhile (`blockedReason: "running"`). */
  externalTurn?: ExternalTurn | null;
  /** MARK: composer — §50.2: messages put into the running turn (`steer`) that Claude has not read yet, oldest first. */
  steering?: SteeringMessage[];
  /** §52: the background tasks running now (Bash `run_in_background`, Monitor, …), oldest first. */
  backgroundTasks?: BackgroundTask[];
  /** §29: the running review turn is accepted peer messages (badge the permission card / HUD with the senders). */
  peerTurn?: { messageIds: string[]; fromNames: string[] } | null;
  /** §36.8: the CLI this session runs and whether ReviewGate verified it; null without a session start. */
  cli?: CliInfo | null;
  /** §36.7: what the starting CLI is waiting for (the latest progress signal); null once it initialized / outside a start. */
  extensionsWaitingOn?: ExtensionsWaitingOn | null;
  // MARK: wave4d w4d-plan
  /** §42.1: what the next turn summary's "plan vs actual" follows; absent without a chat (and from an older engine). */
  planSource?: PlanSourceState;
  // MARK: wave5 w5-model
  /** §43.4: the model the running / last turn was given (auto, this message's pick, or back to the chip's); absent before one. */
  autoModel?: AutoModelChoice | null;
  /** §57: the terminal chat's live state; null / absent for a chat-kind session. */
  terminal?: TerminalSessionState | null;
  /** §67.1: the current chat's directories added with `/add-dir` (absolute, real paths), in the order added. */
  addedDirs?: string[];
  /** §67.2: the `!` command running now (`canSend` is false meanwhile: `blockedReason: "shell_running"`); null when none. */
  shell?: ShellRunInfo | null;
  /** §67.2: `!` results of this chat that go to Claude with the next message (0 when none). */
  shellPending?: number;
  /** §70.4: extended thinking for the current chat (absent from an older engine). */
  thinking?: ThinkingState;
  /**
   * §71.2: Claude's to-do checklist in the current chat — the latest TodoWrite list, or the Task tools' list
   * (TaskCreate / TaskUpdate), whichever Claude used last; [] when it has none (absent from an older engine).
   */
  todos?: TodoItem[];
  /**
   * §72.2: the running session's output style ("default" without one) — the CLI's at initialize, then each
   * `output_style_set`; null while no session reported it (absent from an older engine).
   */
  outputStyle?: string | null;
  /**
   * §58.1: the question Claude's last finished reply in this chat ends with (`replyQuestion`: its last sentence, ≤ 120
   * chars) — the Changes list's primary then lets the user answer instead of sending "Continue.". Set at a turn's end,
   * null once the next turn starts (anything sent, a terminal prompt), after an interrupted or failed turn and in a new
   * chat; absent from an older engine.
   */
  lastReplyQuestion?: string | null;
};

/** §71.2: one item of Claude's to-do checklist (the terminal's Ctrl+T list). */
export type TodoStatus = "pending" | "in_progress" | "completed";
export type TodoItem = {
  text: string;
  status: TodoStatus;
  /** The words the terminal shows while the item runs ("Running the tests"); absent when Claude gave none. */
  activeForm?: string;
};

/**
 * §70.4: `enabled` — the chat's Alt+T choice (on unless turned off); `alwaysOn` — the model the next answer comes from thinks
 * anyway (Opus 5.5, Sonnet 5.5, Haiku 5.5, the Fable models), so the toggle has no effect there, as in the terminal.
 */
export type ThinkingState = { enabled: boolean; alwaysOn: boolean };

/** §67.2: a `!` command while it runs. */
export type ShellRunInfo = { id: string; command: string; cwd: string; startedAt: string };

/** §67.2: a finished `!` command — its transcript row (`kind: "shell"`) and the `shell_result` event. */
export type ShellResult = {
  id: string;
  command: string;
  /** Where it ran (the project folder). */
  cwd: string;
  /** stdout and stderr together, as a terminal shows them; ANSI escapes removed; the last `SHELL_OUTPUT_CHARS` when longer. */
  output: string;
  /** The output was longer: its start was cut. */
  truncated?: true;
  /** null: stopped (cancelled, timed out) or it could not start. */
  exitCode: number | null;
  timedOut?: true;
  cancelled?: true;
  durationMs: number;
  /** Project files it changed (repo-relative, at most 50) — they reach the next review as `external` (§31.1). */
  files?: string[];
  /** More files changed than `files` lists. */
  filesTruncated?: true;
};

/** §57: Claude Code waits for the user in the TUI (a permission dialog, a question). */
export type TerminalWaiting = { kind: "permission" | "question"; message: string; since: string };

/** §57: `state.session.terminal` of a terminal chat. */
export type TerminalSessionState = {
  /** terminal_started seen for the current spawn, no terminal_exited since. */
  running: boolean;
  /** A hook with the current spawn's token arrived. */
  hooksSeen: boolean;
  /** prompt_id of the open review turn (null: none open, or a turn Claude started itself). */
  promptId: string | null;
  /** Claude Code waits for the user in the TUI (Notification permission_prompt / elicitation_dialog); cleared by the next hook. */
  waiting: TerminalWaiting | null;
  /** A tool call ended `is_interrupt` (Esc) and no Stop came: the turn stays open until the next prompt, idle_prompt, End turn or exit. */
  interruptSuspected: boolean;
  /** §57.4: how many hooks the current spawn sent so far (absent: none) — a client that saw Esc in the PTY tells from it
   * whether a hook followed. */
  hookCount?: number;
  /** §57.13: the TUI's last status line input (statusLine tee), null before the first. */
  status?: TerminalStatus | null;
  /** §57.14: a Request changes waiting to reach Claude. */
  requestQueued?: TerminalRequestQueued | null;
  /** §57.15: permission dialogs the app may answer, oldest first (empty / absent: none). */
  permissions?: TerminalPermission[];
  /** §57.12: the chat is moving to another worktree — the app ends its PTY now (no restart). */
  moving?: TerminalPlace | null;
  /** §57.12: Claude Code works in another worktree of this repository (EnterWorktree, a cd) — the strip offers the move. */
  elsewhere?: TerminalElsewhere | null;
};

/** §57.13: what the terminal's status line was last given (cost of the CLI session so far, model, context). */
export type TerminalStatus = {
  costUsd: number | null;
  model: string | null;
  modelName: string | null;
  contextTokens: number | null;
  contextWindow: number | null;
  /** ISO-8601 */
  at: string;
};
/** §57.14: a Request changes staged for the terminal chat — at the running turn's Stop, or with the next prompt. */
export type TerminalRequestQueued = { via: "stop" | "next_prompt"; noteIds: string[] | null; extra: string | null; at: string };
/** §57.15: a Claude Code permission dialog the app may answer (`terminal_permission_response`). */
export type TerminalPermission = {
  requestId: string;
  toolName: string;
  summary: string;
  reason: string | null;
  since: string;
  /** EnterWorktree only: "Allow and follow" is offered. */
  canFollow?: boolean;
};
/** §57.12: a worktree of this repository. */
export type TerminalPlace = { path: string; name: string };
export type TerminalElsewhere = TerminalPlace & { toolName: "EnterWorktree" | "ExitWorktree" | "CwdChanged"; canMove: boolean };
/** §57.10: a terminal chat of this window whose Claude Code keeps running while another chat is current. */
export type BackgroundTerminalState = { chatId: string; running: boolean; hooksSeen: boolean; waiting: TerminalWaiting | null };

export type ToolchainState = {
  claude: string | null;
  gh: string | null;
  git: string | null;
  claudeVersion: string | null;
  ghVersion: string | null;
};

export type GateState = {
  phase: GatePhase;
  canSend: boolean;
  canRequestChanges: boolean;
  /**
   * flow sweep 3.1: `request_changes {extra}` with typed text alone (no unsent note) would be taken now — a classic chat's review
   * with files still pending and the gate otherwise as `canRequestChanges` needs it. Absent from an engine before it.
   */
  canRequestChangesWithText?: boolean;
  blockedReason: BlockedReason | null;
  collectError: string | null;
  pendingCount: number;
  changesRequestedCount: number;
  isRequestingChanges: boolean;
  turnStartTree: string | null;
  turnEndTree: string | null;
  /** The "[Review gate] Accepted: …" prefix that the next send will use. */
  lastReviewSummary: string | null;
  /** Absolute paths of edits outside the checkpoint root — or inside a nested repository under it (§33.3) — the user approved this turn (not in the review). */
  changedOutside: string[];
  /** Repo-relative paths the turn's edit tools touched that are gitignored (written but invisible to the review). */
  ignoredTouched: string[];
  /** Repo-relative changed paths hidden from `changedFiles` by `settings.ignorePatterns`. */
  filteredByPattern: string[];
  /** True after `open_project` restored a persisted review (`<gitdir>/reviewgate-review.json`); cleared on the next turn. */
  restored: boolean;
  /** Totals over `changedFiles` (all states) for the composer's "Accept N & Send" label. */
  reviewSummary: ReviewSummary;
  /** §31: pending files with `origin: "external"` — what `reject_all` leaves out unless `includeExternal`. Always sent by this engine. */
  externalPendingCount?: number;
  /** §31: HEAD / the branch moved while the last turn ran (a commit, pull or checkout outside the app); cleared when the next turn starts. */
  headMoved?: HeadMove | null;
  /** §31: other Claude Code processes working in this worktree, as found when the project opened / the last message was sent. */
  concurrentClaude?: ConcurrentClaude[];
  /** §31: the review `open_project` restored is stale (HEAD moved / older than 12 h): clients ask "정리 / 이어서 리뷰". */
  stale?: StaleReview | null;
  /** §32: `.claude/settings.local.json` changed during the last turn (hash comparison only: it is never captured). Cleared at the next turn. */
  localSettingsChanged?: LocalSettingsChange | null;
  /** §32: nested repositories the last turn changed — outside this review ("리뷰 밖 변경"). Cleared at the next turn. */
  nestedChanges?: NestedChange[];
  /** §32 (robustness-09): files the turn's snapshots had to leave out (git could not read them). Cleared at the next turn. */
  snapshotSkipped?: SkippedPath[];
  /**
   * §34.2: the B the review list and its diffs refer to — `turnEndTree`, or while a turn runs / is collected on a standing
   * review the B it started from (read-only until the collection). null without a review. Key diff caches on this.
   */
  reviewEndTree?: string | null;
  /** §34.3: transcript turns the review in progress spans (first turn + question / request-changes follow-ups). */
  reviewTurns?: number[];
  /** §34.3: what the last collected turn itself changed; null before the first collection of a review. */
  lastTurnChanges?: LastTurnChanges | null;
  /** §34.4: the last `request_changes` of this review (`since: "request"`); null when there was none. */
  lastRequest?: ReviewRequestInfo | null;
  /** §36.13: the AI pre-reviews of the review in progress (round runs and the main chat's ReportFindings), newest first. */
  prereviews?: PreReviewRun[];
  /** §79: the guide of the review in progress — always sent by this engine (empty arrays and `run: null` without one). */
  guide?: GuideState;
  // MARK: wave4c w4c-trust
  /** §41.2: the last single-file reject while [되돌리기] can put it back; absent otherwise. */
  rejectUndo?: RejectUndoState;
  /** §64: the review-first rule while it holds Claude back; null when it does not (off, nothing waits, a change request runs). */
  reviewFirst?: ReviewFirstState | null;
  /**
   * §58.1: the decisions `lastReviewSummary` will tell Claude with the next message — files accepted, and files rejected
   * (whole, some hunks, or later changes back to the accepted version) since the last message; null when there are none.
   */
  untoldDecisions?: UntoldDecisions | null;
};

/** §58.1: what the next message's review summary reports (`gate.untoldDecisions`). */
export type UntoldDecisions = { accepted: number; rejected: number };

/** §32: which parts of `.claude/settings.local.json` the turn changed (a file created / deleted counts for every part it has). */
export type LocalSettingsChange = { path: string; hooks: boolean; permissions: boolean; env: boolean; mcp: boolean };

/** §32: a repository inside the project — a linked worktree of it, a submodule, or another clone. */
export type NestedKind = "worktree" | "submodule" | "repo";

/** §32: a nested repository the last turn touched; its changes are outside this review. */
export type NestedChange = {
  /** Repo-relative (POSIX) path of the nested repository. */
  path: string;
  kind: NestedKind;
  /** Its branch now (null: detached / unknown). */
  branch: string | null;
  /** Its HEAD moved during the turn (a commit / checkout inside it). */
  head: { from: string; to: string } | null;
  /** `git status` entries in it now; null when git did not answer within 3 s. */
  dirtyFiles: number | null;
  /** Repo-relative paths (from the project root) the turn's edit tools changed in it, ≤ 20. */
  touchedFiles: string[];
  /** How the turn reached it: an edit tool's file, a Bash / MCP call that ran there or named it. */
  via: ("edit" | "bash" | "mcp")[];
};

/**
 * §31: why a restored review is stale. `savedHead` / `head`: HEAD when the review was last saved / now (null when
 * unknown); `externalFiles`: restored files nothing of Claude's explains (changes made while the app was closed).
 */
export type StaleReview = { reasons: ("head_moved" | "old")[]; savedAt: string; savedHead: HeadInfo | null; head: HeadInfo | null; externalFiles: number };

/** §31: another Claude Code process whose cwd is in this worktree (its `<config>/sessions/<pid>.json` registry entry). */
export type ConcurrentClaude = {
  pid: number;
  sessionId: string | null;
  cwd: string;
  /** The CLI's session name (`acme-b4`), as `claude --resume` / peer messages show it. */
  name: string | null;
  kind: string | null;
  /** `cli` (a terminal), `sdk-cli` / `sdk-ts` (an app or script driving the SDK), … */
  entrypoint: string | null;
  /** `busy` / `idle` / … as the CLI last wrote it. */
  status: string | null;
  /** ISO-8601 */
  startedAt: string | null;
};

/** §31: a commit (`sha` null = unborn HEAD) and branch (null = detached). */
export type HeadInfo = { sha: string | null; branch: string | null };
export type HeadMove = {
  from: HeadInfo;
  to: HeadInfo;
  /**
   * MARK: r1-git — §31.3 / §46 (`head_moved` only): Claude's own git commands made every step of the move (a commit, a branch,
   * a pull, …): no `state.gate.headMoved`, a chat row instead. Absent: someone else's move (or an older engine).
   */
  explainedBy?: "claude_git";
  /** With `explainedBy`: the short shas of the commits Claude's `git commit` made in the turn, oldest first (none: no commit). */
  commits?: string[];
};

/**
 * `origin` (§31) is always sent by this engine; optional for clients' placeholder states. `group` (§32): set for mods files.
 * `noteCount`: the file's unsent notes (§34.4). The §34 fields: `ChangedFileReview`.
 */
export type ChangedFileState = ChangedFile & ChangedFileReview & { noteCount: number; origin?: FileOrigin; group?: "mods" };

/** `AgentNode.status`: the SDK's task states, `killed` folded into `stopped`. */
export type AgentStatus = "pending" | "running" | "paused" | "completed" | "failed" | "stopped";

/** One subagent of the session (`state.hud.agents`, docs/PROTOCOL.md §13); the main agent is implicit. */
export type AgentNode = {
  /** The SDK task id once `task_started` arrived, else the spawning tool_use id (older CLIs). Key on `toolUseId`. */
  id: string;
  /** The Agent/Task tool_use that spawned it; inner calls carry it as `parentToolUseId`. */
  toolUseId: string;
  /** The tool_use of the agent that spawned this one (nested subagent); absent for top-level spawns. */
  parentToolUseId?: string;
  /** `subagent_type` ("general-purpose" when the call named none). */
  type: string;
  description: string;
  status: AgentStatus;
  isBackground: boolean;
  /** 1 for a top-level spawn, N+1 inside a depth-N agent. */
  depth: number;
  lastTool?: string;
  /** Progress summary (`agentProgressSummaries`) or the final notification summary. */
  summary?: string;
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
  /** epoch ms */
  startedAt: number;
  /** epoch ms; set once the status is completed / failed / stopped. */
  endedAt?: number;
  error?: string;
  /** Files its edit tools (and Bash calls, via the post-Bash snapshot) changed, nested agents included; repo-relative inside the repo. */
  files: string[];
  /** §36.1: the instructions (the Agent call's `prompt` / `task_started.prompt`), first 8 000 chars. */
  prompt?: string;
  /** §36.1: the Agent call's `model` (else a model the task messages report); null when none was named. */
  model?: string | null;
  /** §36.1: the cleaned report's first 600 chars, once the Agent call's result arrived. */
  reportPreview?: string;
  /** §36.1: the CLI's own agent id (the result's `agentId: …` line) — what SendMessage `to` names. */
  cliAgentId?: string;
  /** §36.2: set with `status: "stopped"` when `stop_agent` stopped it. */
  stoppedBy?: AgentStoppedBy;
  /** §36.3: how many times SendMessage continued it after it had finished. */
  resumeCount?: number;
  /** §36.3: the SendMessage tool_use of the latest continuation. */
  resumedBy?: string;
  // MARK: wave4b w4b-agents
  /** §39.3: its latest tool call — what it is doing now (absent before its first call). */
  lastStep?: AgentStep;
  /** §39.3: the CLI is retrying its API request (`tool_progress.subagent_retry`); cleared by its next call. */
  retry?: AgentRetry;
  /** §39.3: epoch ms anything was last heard from it (a call, a result, progress, a retry). */
  activeAt?: number;
  /** §39.3: the user turn it started in (the `user_message.turn` of that turn). */
  turn?: number;
  /** §39.3: the Agent call's `isolation` ("worktree", "remote", …) — its changes are outside this window's review. */
  isolation?: string;
  /** §39.3: the worktree an isolated agent worked in, and its branch (the CLI's `worktreePath` / `worktreeBranch`). */
  worktreePath?: string;
  worktreeBranch?: string;
  // MARK: wave4d w4d-agents2
  /** §42.4: the model its API answers came from (its assistant messages' `message.model`), absent until it answered once. */
  apiModel?: string;
};

// MARK: wave4b w4b-agents
/**
 * §39.3: a subagent's latest tool call. `detail` is the HUD's (`activityDetail`: file name, command start, skill, query)
 * or, for an MCP tool, its representative argument (`toolLabel`); `since` / `endedAt`: epoch ms (no `endedAt` while it runs).
 */
export type AgentStep = { tool: string; detail?: string; since: number; endedAt?: number };

/** §39.3: `tool_progress.subagent_retry` — attempt N of `max`; `status`: the HTTP status (null for a connection error). */
export type AgentRetry = { attempt: number; max: number; at: number; status?: number | null };

export type HudState = {
  contextTokens: number;
  contextWindow: number | null;
  sessionCostUSD: number;
  turnCount: number;
  lastTurnMs: number;
  activity: HudActivity;
  /** Foreground subagents still running (derived from `agents`). */
  subagentDepth: number;
  /** Subagents of the session: this turn's plus background ones still running from earlier turns. */
  agents: AgentNode[];
  /** epoch ms */
  turnStartedAt: number | null;
  /** Cost of side-question sessions (§21) since this session started; never part of `sessionCostUSD`. Optional for older clients' placeholder states. */
  sideCostUSD?: number;
  /** §34.6: distinct files the running turn's edit tools / Bash calls changed so far (0 between turns); `live_changes` lists them. */
  turnFiles?: number;
  /** §36.4: the main turn is blocked on foreground subagents; null otherwise. */
  waitingOnAgents?: WaitingOnAgents | null;
  // MARK: wave4 w4-longwork
  /** §38.2: the subscription's usage windows the CLI reported (`rate_limit_event`), one per kind; absent before the first. */
  rateLimits?: RateLimitWindow[];
  // MARK: wave4b w4b-agents
  /**
   * §39.3: finished subagents of this chat's earlier turns, newest first (at most 50; `turn` set; no `prompt` —
   * `agent_report` has it). Absent from older engines.
   */
  agentHistory?: AgentNode[];
  // MARK: wave4d w4d-agents2
  /** §42.4: the last finished turn's `usage.models` (absent when it had none). */
  turnModels?: ModelCost[];
  /** §42.4: `usage.models` summed per model over this chat's turns since the engine opened it (as `sessionCostUSD`). */
  sessionModels?: ModelCost[];
  // MARK: wave5 w5-model
  /** §43.4: messages auto sent to each family in this chat since the engine opened it, most first (reset with the HUD). */
  autoModelCounts?: AutoModelCount[];
  /** §71.1: the session block of the terminal's `/usage` (absent from an older engine). */
  sessionTotals?: SessionTotals;
};

/**
 * §71.1: what the terminal's `/usage` Session block adds to the cost — the live CLI's start (epoch ms; null while no CLI
 * runs: its "Total duration (wall)"), the API time of its results (`duration_api_ms`, summed), and the lines the collected
 * turns of this chat added / removed since the engine opened it (the status line's `cost.total_lines_*`, §44.2).
 */
export type SessionTotals = { startedAt: number | null; apiDurationMs: number; linesAdded: number; linesRemoved: number };

// MARK: wave4 w4-longwork
/**
 * §38.2: one usage window of a claude.ai subscription (`rate_limit_event.rate_limit_info`). `kind`: the CLI's
 * `rateLimitType` (`five_hour`, `seven_day`, `seven_day_opus`, …, kept as sent); `percent`: utilization 0–100 when the
 * CLI reports it; `resetsAt`: ISO-8601; `at`: when the engine got it.
 */
export type RateLimitWindow = {
  kind: string;
  status: "allowed" | "allowed_warning" | "rejected";
  percent?: number;
  /** MARK: wave6 w6-statusline — §44.2: the CLI's utilization as sent (a 0–1 fraction; above 1 a percentage), for the status line's one-decimal `used_percentage`. */
  utilization?: number;
  resetsAt?: string;
  at: string;
};

export type BranchesState = {
  list: BranchInfo[];
  isWorktreeDirty: boolean;
  /** §61: why switching to another existing branch is refused (`switch_branch`, `create_branch` with `from`). */
  switchBlocker: BranchSwitchBlocker | null;
  /** MARK: a-gitflow — §61: why `create_branch` from HEAD is refused (only `running`: changes come along, as in git). */
  createBlocker: BranchSwitchBlocker | null;
  /** §61: the branch PRs usually go to (`origin/HEAD`'s, else main / master); a PR from it is refused `pr_same_branch`. */
  defaultBranch: string | null;
  /** §75.3: the remote's default branch as a remote-tracking name (`origin/main`: `origin/HEAD`'s target, else origin/main / origin/master); absent when none. */
  remoteDefault?: string;
  /** §36.12: remote-tracking branches (`origin/develop`) as bases for `workbench_create`; never in `list` (no switching to them). */
  remotes?: RemoteBranchInfo[];
  /** §82: `git status` entries the app's ignore patterns do not hide (untracked ones too) — what `create_branch {changes: "leave"}` stashes; absent from an older engine. */
  uncommitted?: number;
  /** §82: changes a task start left on the checked-out branch (ReviewGate stashes), newest first; absent when there are none. */
  leftChanges?: LeftChanges[];
  /** MARK: git-sync — §68: fetch / pull of the current branch; absent from an older engine. */
  sync?: RemoteSyncState;
};

// ---------------------------------------------------------------- MARK: git-sync — §68 fetch and pull

/** §68.2: an unfinished git operation in the worktree. */
export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";

/** §68.2: why `git_pull` is refused right now (null: allowed). `busy`: a fetch or pull runs. */
export type PullBlocker =
  | { kind: "running" }
  | { kind: "busy" }
  | { kind: "detached" }
  | { kind: "noUpstream" }
  | { kind: "operation"; operation: GitOperation };

/** §68.1: why `git_fetch` is refused right now (null: allowed). */
export type FetchBlocker = { kind: "noRemote" } | { kind: "busy" };

export type RemoteSyncState = {
  /** A `git_fetch` (or the fetch of a pull) runs. */
  fetching: boolean;
  /** A `git_pull` runs. */
  pulling: boolean;
  /** ISO-8601 of the last fetch that succeeded (this engine), null before one. */
  lastFetchAt: string | null;
  /** `fetch_failed:<git's line>` of the last fetch when it failed (an automatic one included); null after a success. */
  lastFetchError: string | null;
  /** `git remote`, in git's order. */
  remotes: string[];
  /** The current branch's upstream (`origin/main`); null: none / detached. Its ahead / behind are the current branch's in `list`. */
  upstream: string | null;
  operation: GitOperation | null;
  pullBlocker: PullBlocker | null;
  fetchBlocker: FetchBlocker | null;
  /** `settings.autoFetch` is not false. */
  autoFetch: boolean;
};

/** §68.1: reply to `git_fetch`. `skipped`: an automatic fetch that did not run (off, too soon, no remote, one running). */
export type FetchedEvent = {
  type: "fetched";
  id?: string;
  remotes: string[];
  skipped?: true;
  /** The current branch against its upstream after the fetch; null without one. */
  ahead: number | null;
  behind: number | null;
};

/** §68.2: reply to `git_pull`. `mode` `up_to_date`: nothing came in (`from` = `to`). */
export type PulledEvent = {
  type: "pulled";
  id?: string;
  branch: string;
  upstream: string;
  /** `merge` (sweep 2 d.2): `git_pull {merge: true}` made a merge commit on a diverged branch. */
  mode: "up_to_date" | "fast_forward" | "rebase" | "merge";
  from: string;
  to: string;
  /** Commits that came in (`from..upstream`). */
  commits: number;
  /** Paths the pull changed (≤ 200), and how many in all. */
  files: string[];
  fileCount: number;
};

/** §68.5: a changed file outside the review. `status` as `git status` (`?` untracked); `hidden`: an ignore pattern of the app matches it. */
export type OtherChange = { path: string; oldPath: string | null; status: "M" | "A" | "D" | "R" | "T" | "?"; untracked: boolean; hidden?: true };

/**
 * §68.5: reply to `commit_others` (≤ 500 files; `truncated` when there were more). `suggestedMessage`: a neutral message for
 * a commit of only these files ("Update README.md", "Update 3 files") — `commit.suggestedMessage` comes from Claude's last
 * instruction, which does not describe the user's own edits (absent from an older engine).
 */
export type CommitOthersEvent = { type: "commit_others"; id?: string; files: OtherChange[]; truncated: boolean; suggestedMessage?: string };

export type SubmitResultState = { reviewURL: string; inlineCount: number; event: ReviewEvent; submittedAt: string };

/** Another engine holds the worktree's `reviewgate.lock` (docs/M10-WORKBENCHES.md); `open_project{takeover:true}` overrides. */
export type LockConflictState = { path: string; pid: number; since: string; client: string };

/** One git worktree of the open project's repository. */
export type WorkbenchInfo = {
  path: string;
  branch: string | null;
  head: string;
  isMain: boolean;
  isCurrent: boolean;
  /** The ReviewGate session lock of that worktree (live pid only), not git's `worktree lock`. */
  locked: { pid: number; since: string; client: string } | null;
  /** null = not computed yet / git did not answer within 2 s. */
  dirty: boolean | null;
};

export type WorkbenchesState = {
  list: WorkbenchInfo[];
  /** Path of this engine's worktree ("" without a project). */
  current: string;
  /** Where `workbench_create` puts worktrees by default ("" without a project). */
  managedRoot: string;
};

export type PRState = {
  host: string;
  mine: PRSummary[];
  reviewRequested: PRSummary[];
  selectedSummary: PRSummary | null;
  selected: PRDetail | null;
  /** PRFile WITHOUT `patch` (engine keeps patches; see pr_select_file). */
  files: PRFileMeta[];
  comments: PRComment[];
  reviews: PRReview[];
  /** §60: the PR's Conversation tab (general comments, `issues/N/comments`), oldest first; [] without a selected PR. Always sent (optional for older engines). */
  conversation?: PRIssueComment[];
  draftComments: DraftComment[];
  accounts: GHAccount[];
  isLoading: boolean;
  isSubmitting: boolean;
  /** §60: a `pr_comment` is being posted (never sets `isSubmitting`). Always sent (optional for older engines). */
  isCommenting?: boolean;
  errorText: string | null;
  lastSubmitResult: SubmitResultState | null;
  /** Last successful `pr_create` of this engine. */
  lastCreatedPR: { url: string; branch: string } | null;
};

/** The last successful `commit` of this engine (docs/M12-COMMIT.md). */
export type LastCommitState = {
  sha: string;
  shortSha: string;
  message: string;
  branch: string | null;
  pushed: boolean;
  /** Refusal code of the failed push (`no_remote`, `push_behind:<line>`, `push_failed:<line>`); null when pushed or not attempted. */
  pushError: string | null;
  files: string[];
  /** ISO-8601 */
  at: string;
};

export type CommitIdentity = { name: string | null; email: string | null };

export type CommitState = {
  lastCommit: LastCommitState | null;
  /** MARK: git-sync — §68.5: changed files outside the review (as of the last branches refresh); absent from an older engine. */
  otherChanges?: { tracked: number; untracked: number };
  /** Accepted files exist and the gate is not running / collecting / reverting. */
  canCommit: boolean;
  /**
   * Paths with state "accepted" in the current review, then the files accepted in an earlier round of this engine that no
   * commit took yet (sweep2 b.7, §7) — the default `commit.paths`.
   */
  acceptedPaths: string[];
  /** `suggestCommitMessage()`: a subject naming the files, every instruction of the round ("Requested:"), the accepted file list. */
  suggestedMessage: string;
  /** `user.name` / `user.email`, read at open_project and again on every commit. */
  identity: CommitIdentity;
};

/** One chat session of the open project (`<gitdir>/reviewgate/sessions/index.json`; docs/M15-POLISH.md). */
export type SessionMeta = {
  /** The Claude session id (`resume`). */
  id: string;
  /** "New chat" until the first user message, then its first line (≤ 60 chars) unless renamed. */
  title: string;
  /** ISO-8601 */
  createdAt: string;
  /** ISO-8601; bumped at every turn end / user message. */
  updatedAt: string;
  turns: number;
  costUSD: number;
  lastUserText: string | null;
  archived?: boolean;
  /** The CLI could not resume this session; a fresh one was started instead (the transcript stays readable). */
  resumeFailed?: boolean;
  /** §26: created by `rewind` from that chat, right before its turn `turn`. */
  forkedFrom?: { sessionId: string; turn: number };
  /**
   * §30: the CLI has a record of this conversation (it reported the id: a turn ran — also one it ran on its own, e.g. a
   * peer message). Such a chat is always resumed, never started again with `--session-id`.
   */
  cliKnown?: boolean;
  /** §36.9: made by `cli_session_import` from a terminal session (the review gate applies from `at` on). */
  imported?: ImportedSession;
  // MARK: wave4b w4b-follow — §39.4
  /** Handed to another worktree (`chat_move`): this window keeps it as a record; the conversation goes on there. */
  movedTo?: ChatMoveRef;
  /** Came from another worktree (`chat_move`): the review here starts at the move. */
  movedFrom?: ChatMoveRef;
  // MARK: wave4d w4d-plan
  /** §42.1: the plan file this chat's "plan vs actual" follows (`plan_follow`; absolute). */
  planFile?: string;
  /** §57: absent = "chat". Set once by `session_new`; never changes. Written only when "terminal". */
  kind?: SessionKind;
  /** §57: the CLI conversation the terminal last ran when it differs from `id` (`/clear` or `/resume` inside the TUI); `terminal_spec` resumes this one. */
  cliSessionId?: string;
  // MARK: terminal-continue — §57.9
  /** A terminal chat made by `session_continue_terminal`: the chat whose conversation it carries on. */
  continuedFrom?: string;
  /** A chat whose conversation goes on in that terminal chat (`session_continue_terminal`): it stays as a record. */
  continuedIn?: string;
  /** §57.16: the CLI config dir the terminal really uses (learned from a hook's `transcript_path`). */
  cliConfigDir?: string;
  /** §67.1: directories added with `/add-dir` (absolute, real paths); the CLI starts with them (`additionalDirectories`). */
  addedDirs?: string[];
  /** §70.4: extended thinking turned off for this chat (Alt+T); absent: on. The CLI starts with it (`thinking: disabled`). */
  thinkingOff?: true;
  /**
   * §58.1: the question this chat's last finished reply ends with, until the user's next turn — kept so a chat switched
   * back to, reopened or restored after a restart still answers instead of continuing (`session.lastReplyQuestion`).
   */
  lastReplyQuestion?: string;
};

export type SessionsState = {
  /** Newest first (`updatedAt`). */
  list: SessionMeta[];
  /** The session the engine is running (or starting); null without a project. */
  currentId: string | null;
  /** Tabs the client keeps open (`tabs_set`); persisted per worktree. */
  openTabIds: string[];
  /** §57.10: terminal chats of this window whose Claude Code keeps running while another chat is current. Absent = none. */
  backgroundTerminals?: BackgroundTerminalState[];
};

export type ReviewState = {
  /** Monotonic; clients drop out-of-order snapshots. */
  seq: number;
  project: ProjectState | null;
  gitInit: GitInitState | null;
  session: SessionState;
  toolchain: ToolchainState;
  gate: GateState;
  changedFiles: ChangedFileState[];
  reviewNotes: ReviewNote[];
  budget: Budget;
  budgetUsage: BudgetUsage;
  hud: HudState;
  branches: BranchesState;
  pr: PRState;
  lastError: string | null;
  workbenches: WorkbenchesState;
  lockConflict: LockConflictState | null;
  commit: CommitState;
  sessions: SessionsState;
  // MARK: wave4b w4b-bigturn
  /** §39.1: saves that failed and the free space of the repository's volume; absent from an older engine. */
  storage?: StorageState;
  // MARK: wave4c w4c-trust
  /** §41.2: this repository's auto-accept rules — present only while a project is open and at least one rule is on. */
  autoAcceptRules?: AutoAcceptRules;
  /** MARK: ide-nav — §65: the symbol index; present while a project is open. */
  nav?: NavState;
  /** MARK: file-tree — §84: the folder tree's listing; present while a project is open (absent: an older engine). */
  files?: FileTreeState;
  /** MARK: build-check — §85.3: the open project's compile check; present while it has a Gradle or Maven build. */
  buildCheck?: BuildCheckState;
  /** MARK: lint — §85.9: the open project's ESLint; present while its root has an ESLint config. */
  lint?: LintState;
};

/** Final verdict of a file in a review round; `pending` only when the round ended unresolved. */
export type HistoryVerdict = "accepted" | "rejected" | "changes_requested";

export type ReviewHistoryFile = {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  verdict: HistoryVerdict | "pending";
  adds: number;
  dels: number;
  toolUseIds: string[];
  /** Times the file was sent back with notes during the round. */
  changesRequested?: number;
  /** Hunks rejected with `reject_hunks` (the rest was kept). */
  rejectedHunks?: number;
  /**
   * The turn-end tree that still held the file's proposal (`history_diff` uses it instead of the entry's): a rejected
   * file's B before the revert, a partially reverted file's B before its first `reject_hunks`.
   */
  endTree?: string;
  /** Left the review through `commit`. */
  committed?: true;
  // MARK: wave4 w4-history
  /** §38.3: the commit it left the review with (its subject line, ≤ 200 chars). */
  commit?: HistoryCommit;
  // MARK: wave4c w4c-trust
  /** §41.2: `accepted` by this rule, not by the user. */
  autoAccepted?: AutoAcceptRule;
};

export type ReviewHistoryNote = { path: string; line: number | null; side: DiffSide; body: string };

/** One completed review round (docs/PROTOCOL.md §14). */
export type ReviewHistoryEntry = {
  id: string;
  sessionId: string | null;
  /** Transcript turn numbers the round spans (first turn + answer / request-changes follow-ups). */
  turns: number[];
  /** ISO-8601 */
  startedAt: string;
  /** ISO-8601 */
  endedAt: string;
  /** The user's prompt of the round's first turn, ≤ 200 chars. */
  prompt: string;
  files: ReviewHistoryFile[];
  notes: ReviewHistoryNote[];
  /** Pinned by `refs/reviewgate/<ns>/history/<id>/start|end` until the entry is pruned. */
  turnStartTree: string;
  turnEndTree: string;
  /** §31: the round was closed by `finish_review` (its `pending` files were left on disk unreviewed). */
  finished?: true;
  /** §34.4: the round still in progress (`review_history.current`); `endedAt` = its last update. */
  inProgress?: true;
};

export type ErrorScope = "engine" | "session" | "git" | "pr";

export type ReadyEvent = { type: "ready"; id?: string; engineVersion: string; platform: "darwin" | "win32" | "linux"; protocolVersion: 2; /** MARK: lsp — §73 */ languageServer?: LanguageServerInfo };
export type StateEvent = { type: "state"; state: ReviewState };
/**
 * `code`: the stable refusal / failure id (docs/PROTOCOL.md "Error and refusal codes"), always set on `ok:false` from this
 * engine; `paths`: the files a refusal is about (`file_changed_since_review` from `reject` / `reject_all`).
 */
export type ResultEvent = { type: "result"; id: string; ok: true } | { type: "result"; id: string; ok: false; error: string; code?: string; paths?: string[]; partial?: PartialSeries; /** §83 `file_changed_on_disk` */ version?: string; /** §83 `file_not_editable` */ reason?: EditBlock };
/**
 * `endTree` (scope `turn`): the B the diff was computed for (`gate.reviewEndTree`) — what `reject_hunks.expectedEndTree` must
 * echo (§17); scope `live`: the live snapshot. §34: `since` echoes the range (absent = `review`; §66: always present for a
 * file with an `acceptedBase`, so the reply says which base it used), `baseTree` is the old side (A for `review` — what
 * `reject_hunks.expectedBaseTree` echoes; hunk ids of `review` and, §66, of `accepted` are valid for `reject_hunks`, those
 * of `turn` / `request` are not), `stale` = served while a turn runs on the held B (read-only, §34.2).
 */
export type FileDiffEvent = {
  type: "file_diff";
  id?: string;
  scope: "turn" | "pr" | "live";
  path: string;
  diff: FileDiff;
  truncated: boolean;
  endTree?: string;
  since?: DiffSince;
  baseTree?: string;
  stale?: true;
  /** MARK: wave4c w4c-review — §41.3: `select_file {ignoreWhitespace}` — a `-w` diff (read-only: no `reject_hunks`, no hunk side question). */
  ignoreWhitespace?: true;
  /** §79: scope `turn` (any `since`, `-w` too): the file's guide while it is fresh (its blocks anchor to B's lines). */
  guide?: GuideFile;
};
export type FullFileContentEvent = {
  type: "full_file_content";
  id?: string;
  path: string;
  lines: string[];
  changedNewLines: number[];
  deletedAfterNewLine: Record<string, string[]>;
  isBinary: boolean;
  isTooLarge: boolean;
  /** old/new for a side-by-side editor; null when binary/too large. */
  oldText: string | null;
  newText: string | null;
  /** §34.1: the range `changedNewLines` / `deletedAfterNewLine` / `oldText` describe (absent = `review`). */
  since?: DiffSince;
  /** §34.2: served while a turn runs — the content is the held B's, not the worktree's. */
  stale?: true;
  /** §34.2: the B the content and the changed lines belong to. */
  endTree?: string;
};
export type PRCreatedEvent = { type: "pr_created"; id?: string; url: string; branch: string };
export type CommittedEvent = {
  type: "committed";
  id?: string;
  sha: string;
  shortSha: string;
  pushed: boolean;
  branch: string | null;
  /**
   * MARK: r1-git — §46: paths that had no change against HEAD any more (Claude's own commit holds them): not staged again,
   * they left the review as committed. When every path was one, no commit was made and `sha` is HEAD's.
   */
  alreadyCommitted?: string[];
};
/** MARK: composer — §50.2: a message put into the running turn, waiting for Claude to read it (its row comes then). */
export type SteeringMessage = { id: string; text: string; mentions?: string[] };

export type UserMessageEvent = { type: "user_message"; text: string; turn: number; mentions?: string[]; attachments?: AttachmentRef[]; /** MARK: wave5 w5-model — §43.4 */ autoModel?: AutoModelChoice; /** §50: put into the running turn (`steer`) */ steered?: true };
/** `unprompted`: Claude Code wrote it in a turn it ran on its own, outside any request (§18). */
export type TextDeltaEvent = { type: "text_delta"; text: string; unprompted?: true };
export type ToolUseEvent = {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
  file?: string;
  /** The Agent/Task tool_use this call runs under (a subagent's inner call); absent at top level. */
  parentToolUseId?: string;
  /** Assistant text right before this call in the same API message (trimmed; the last ≤ 400 chars). */
  rationale?: string;
  /** §34.8: where `rationale` came from — this API message, or the same agent's latest earlier text of the turn. */
  rationaleSource?: RationaleSource;
  /** §34.8: the agent's tool calls between that text and this call (0 = the first call after it). */
  rationaleAge?: number;
  /** §36.3: a SendMessage call that continues a subagent the engine knows. */
  continues?: AgentContinuation;
  // MARK: wave4b w4b-tabs
  /** §39.2: the call only reads or searches (Read, Glob, Grep, LS, read-only Bash, an MCP lookup); clients fold a run of them. */
  explore?: true;
};
export type ToolResultEvent = {
  type: "tool_result";
  toolUseId: string;
  isError: boolean;
  /** First 500 chars of the result. */
  preview: string;
  parentToolUseId?: string;
  /** The result is longer than `preview`; for Bash the engine keeps up to ~20k chars for `tool_output`. */
  truncated?: boolean;
  /** Bash running a recognizable test command (vitest/jest/npm test/pytest/swift test/go test/cargo test/xcodebuild test). */
  testOutcome?: TestOutcome;
  /** §36.1 (Agent / Task results): the parsed `<usage>` block. `preview` / `truncated` are about the cleaned report. */
  agentUsage?: AgentUsage;
  /** §36.1: the parsed `agentId: …` line. */
  cliAgentId?: string;
  /** §36.2: the agent was stopped with `stop_agent`. */
  stoppedBy?: AgentStoppedBy;
  /**
   * §52.2: the result of an Agent / Task call whose subagent went to work in the background ("Async agent launched …"):
   * no report — the agent's own result comes when it ends (`agentEnded`). Clients show the agent as working.
   */
  agentLaunched?: true;
  /**
   * §52.2: the agent of this Agent / Task call worked in the background and ended (`task_notification`): `preview` is its
   * report (what it handed back through SubagentHandback, else the CLI's summary); `isError` when it failed or was stopped.
   * A second `tool_result` for the same call — the last one is the call's result.
   */
  agentEnded?: true;
  /**
   * §38.2: a user or plugin PreToolUse hook denied this call before it ran (`hook`: the CLI's hook name, `PreToolUse:Read`;
   * `reason`: what it said — Claude reads it and adapts). Normal flow, not a failure: clients show a quiet row under the
   * call, and no `hook_blocked` notice is sent for it.
   */
  hookDenied?: { hook: string; reason: string };
  /**
   * §50: the CLI (2.1.345) never ran this call — it was planned next to an `AskUserQuestion` and "had no effects". `isError`
   * is true as the CLI sent it, for older clients; it is no failure and no edit: clients show a quiet "Skipped" row.
   */
  skipped?: true;
};
/** Reply to `tool_output`: `output` is null when the engine kept nothing for that id (not Bash, older run, evicted). */
export type ToolOutputEvent = { type: "tool_output"; id?: string; toolUseId: string; output: string | null; truncated: boolean };
/** One changed file of `turn_summary` (docs/PROTOCOL.md §15). */
export type TurnSummaryFile = {
  path: string;
  status: ChangeStatus;
  /** The file's review state right after the collection. */
  state: ChangedFile["state"];
  adds: number;
  dels: number;
  /** `rationale` (§12) of the first touching tool call that has one; null when none did. */
  why: string | null;
  whyToolUseId: string | null;
  tools: string[];
  toolUseIds: string[];
  /** §31: who changed it. */
  origin?: FileOrigin;
  /** §34.8: `why` with its source, age, agent and delegation (`why` / `whyToolUseId` mirror `whyDetail.text` / `.toolUseId`). */
  whyDetail?: FileWhy;
  /** §34.3: the file's +/- over the whole review (A → B); `adds` / `dels` are this turn's. */
  reviewAdds?: number;
  reviewDels?: number;
  // MARK: wave4b w4b-files — §40.2: the badges of `changedFiles[].risks` / `riskScore` (absent from an older engine).
  risks?: FileRiskKind[];
  riskScore?: number;
};
/** A Bash call of the turn (subagent calls included). */
export type TurnSummaryCommand = { toolUseId: string; command: string; isError: boolean; testOutcome?: TestOutcome; parentToolUseId?: string };
/** Approved plan ↔ changed files (heuristic: a step "mentions" a file by path, sub-path, basename or a distinctive stem). */
export type PlanVsActual = {
  /** The approved plan file, null when it only came through ExitPlanMode. */
  path: string | null;
  steps: { index: number; text: string; done?: boolean; files: string[] }[];
  unplannedFiles: string[];
  // MARK: wave4d w4d-plan
  /** §42.1: where the plan came from (absent: an older engine — the approved plan). `request`: `unplannedFiles` are outside the request. */
  source?: PlanSourceKind;
  /** §42.1: the plan file's name or the request's first sentence. */
  title?: string;
};
/**
 * After a collection whose turn changed files (§15; §34.3: `files` = the files THIS turn changed, none → no event): what
 * changed, why, the commands run, plan vs actual. §34: `review` = totals over the whole review list, `merged` = the turn
 * merged into a standing review, `lastTest` = the turn's last test run (§34.9).
 */
export type TurnSummaryEvent = {
  type: "turn_summary";
  turn: number;
  files: TurnSummaryFile[];
  commands: TurnSummaryCommand[];
  plan: PlanVsActual | null;
  review?: ChangeTotals;
  merged?: true;
  lastTest?: LastTest | null;
  // MARK: wave4c w4c-trust
  /** §41.2: the files this collection's rules accepted ("규칙으로 수락 N개"); absent when none. */
  autoAccepted?: AutoAcceptedFile[];
  // MARK: wave4d w4d-agents2
  /** §42.4: the turn's `usage.models` (absent when the CLI sent none). */
  models?: ModelCost[];
  // MARK: wave5 w5-model
  /** §43.4: the model the turn was given ("모델: opus (자동 · 설계 판단)"); absent when auto did not touch it. */
  autoModel?: AutoModelChoice;
};
/** The session was restarted without user settings (§16); also `state.session.extensions.fallback`. */
/** `resent`: a message sent before the timeout never reached a working CLI and was sent again after the restart (§16). */
export type ExtensionsFallbackEvent = { type: "extensions_fallback"; reason: "init_timeout"; timeoutMs: number; message: string; resent?: true };
/** Reply to `review_history`: newest first. §34.4 `current`: the round in progress (`inProgress: true`), never in `entries`. */
export type ReviewHistoryEvent = { type: "review_history"; id?: string; sessionId: string | null; entries: ReviewHistoryEntry[]; current?: ReviewHistoryEntry | null };
/** Reply to `history_diff`: same `diff` / `truncated` shape as `file_diff`. */
export type HistoryDiffEvent = { type: "history_diff"; id?: string; entryId: string; path: string; diff: FileDiff; truncated: boolean; final?: true } & HistoryDiffWhy;
export type PermissionRequestEvent = { type: "permission_request" } & PermissionRequest;
export type BudgetEventEvent = {
  type: "budget_event";
  kind: "warn" | "deny";
  toolName: string;
  file?: string;
  files: number;
  lines: number;
  budget: Budget;
};
export type ActivityEvent = { type: "activity"; kind: ActivityKind; toolName?: string; detail?: string };
/**
 * `external` (§31): how many of `files` nothing of Claude's explains (another writer during the turn). §34.3: `files` /
 * `added` / `deleted` count what THIS turn changed (its own start tree → B); `review` = totals over the whole review list;
 * `merged` = the turn merged into a standing review (a question / request-changes follow-up).
 */
export type TurnEndEvent = {
  type: "turn_end";
  stopReason: string;
  usage: TurnUsage;
  files: number;
  added: number;
  deleted: number;
  changedOutside: string[];
  external?: number;
  review?: ChangeTotals;
  merged?: true;
  // MARK: wave5 w5-model
  /** §43.4: the model the turn was given; absent when auto did not touch it. */
  autoModel?: AutoModelChoice;
};
/** One persisted transcript row (`<gitdir>/reviewgate-transcript.ndjson`); `at` is ISO-8601, `turn` the engine's turn counter. */
export type TranscriptItem = { at: string; turn: number } & (
  | { kind: "user_message"; text: string; mentions?: string[]; attachments?: AttachmentRef[]; /** MARK: wave5 w5-model (§43.4) */ autoModel?: AutoModelChoice; /** §50 */ steered?: true }
  | { kind: "assistant_text"; text: string; unprompted?: true }
  | { kind: "tool_use"; id: string; name: string; input: Record<string, unknown>; file?: string; parentToolUseId?: string; rationale?: string; rationaleSource?: RationaleSource; rationaleAge?: number; continues?: AgentContinuation; explore?: true /* MARK: wave4b w4b-tabs (§39.2) */ }
  /** §36.1: an Agent / Task result row also keeps the cleaned `report` (≤ 50 000 chars; never sent in `transcript_restore`, read with `agent_report`). */
  | { kind: "tool_result"; toolUseId: string; isError: boolean; preview: string; parentToolUseId?: string; truncated?: boolean; testOutcome?: TestOutcome; agentUsage?: AgentUsage; cliAgentId?: string; stoppedBy?: AgentStoppedBy; report?: string; reportTruncated?: true; /** §52.2 */ agentLaunched?: true; agentEnded?: true; /** §38.2 */ hookDenied?: { hook: string; reason: string }; /** §50 */ skipped?: true }
  | { kind: "permission"; requestId: string; toolName: string; allow: boolean; file?: string }
  | { kind: "budget_event"; event: "warn" | "deny"; toolName: string; file?: string; files: number; lines: number }
  | { kind: "turn_end"; stopReason: string; usage: TurnUsage; files: number; added: number; deleted: number; changedOutside: string[]; external?: number; review?: ChangeTotals; merged?: true; /** MARK: wave5 w5-model (§43.4) */ autoModel?: AutoModelChoice }
  /** §30: an `error` event the user saw (scopes session / git / engine; hints and PR errors are not rows). */
  | ({ kind: "error"; message: string; fatal: boolean; scope: ErrorScope; code?: string; detail?: string } & ErrorRowDetails)
  /** §29: a peer message once it was delivered (its turn's first row) or dropped. */
  | { kind: "peer_message"; id: string; from: string; fromName?: string; verifiedPeerPid?: number; state: "delivered" | "dropped"; outcome?: string; body?: string; unprompted?: true }
  /** §52: a turn Claude started itself (its first row). */
  | ({ kind: "auto_turn" } & AutoTurnInfo)
  /** MARK: wave4 w4-history — §38.3: the turn's `turn_summary` (bounded; `truncated`: lists or texts were cut). */
  | ({ kind: "turn_summary" } & TurnSummaryRow)
  /** §67.2: a `!` command the user ran between turns. */
  | ({ kind: "shell" } & ShellResult)
);
/** §31: HEAD / the branch moved between the start and the end of turn `turn` (mirrored in `state.gate.headMoved`). */
export type HeadMovedEvent = { type: "head_moved"; turn: number } & HeadMove;
/** §31: other Claude processes work in this worktree (only when there are any); mirrored in `state.gate.concurrentClaude`. */
export type ConcurrentClaudeEvent = { type: "concurrent_claude"; at: "open" | "send"; sessions: ConcurrentClaude[] };
/** §32: `.claude/settings.local.json` changed during turn `turn` (mirrored in `state.gate.localSettingsChanged`). */
export type LocalSettingsChangedEvent = { type: "local_settings_changed"; turn: number } & LocalSettingsChange;
/** §32: turn `turn` changed nested repositories (mirrored in `state.gate.nestedChanges`). */
export type NestedChangesEvent = { type: "nested_changes"; turn: number; repos: NestedChange[] };
/** Emitted after `open_project` / `session_new` / `session_open` with the last rows of the current session's transcript so clients can pre-fill. */
export type TranscriptRestoreEvent = { type: "transcript_restore"; items: TranscriptItem[] } & TranscriptRestorePaging;
/** A plan-mode turn proposed a plan (`ExitPlanMode` or a plan file); the client renders the plan card (docs/M20-MODES.md). */
export type PlanProposedEvent = { type: "plan_proposed"; path: string | null; plan: string; steps?: PlanStepBrief[] /* MARK: wave4d w4d-plan (§42.1) */ };
/** `plan_response { approve: true }` switched the mode; the follow-up `send` is issued right after. */
export type PlanApprovedEvent = { type: "plan_approved"; mode: PermissionMode; path: string | null
  /** MARK: wave4d w4d-plan — §42.1: `new_chat` (this is the fresh chat), `workbench` (`target`: handed to that workbench; `from`: received from it). */
  into?: PlanInto; target?: string; from?: string };
/**
 * §49: a task handed to this worktree by `workbench_create {task}` (in the window that made it), taken when the project
 * opened: `sent` — its text went out as the first message of a fresh chat; false — the session could not take a message,
 * the client puts `text` into the composer. MARK: task-start — §63 `draft`: the task came as a draft (`WorkbenchTask.draft`),
 * never sent (`sent` false).
 */
export type TaskStartedEvent = { type: "task_started"; text: string; mode: PermissionMode; from: string; sent: boolean; draft?: true };
/**
 * Optional, additive detail of an `error` event (docs/PROTOCOL.md §19.6). `code` is the stable id clients localize on;
 * `message` stays the English fallback. `resetAt` (ISO-8601) for `usage_limit` / `rate_limited` when the CLI reports it;
 * `attempt` / `maxRetries` / `retryDelayMs` / `status` for `api_retrying`.
 */
export type ErrorDetails = {
  code?: string;
  /** §21: the side thread an error belongs to. */
  threadId?: string;
  /** §22: the MCP server an error belongs to (`mcp_auth_required`, `mcp_failed`). */
  server?: string;
  /** §33.4 (`worktree_blocked`, `worktree_outside_review`): the tool, the worktree / folder concerned, the branch Claude wanted. */
  toolName?: string;
  path?: string;
  branch?: string;
  /** §33.4 `worktree_outside_review` of a command: the files it changed in `path` (relative to it, POSIX, sorted, ≤ 100). */
  files?: string[];
  resetAt?: string;
  attempt?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  status?: number | null;
  /**
   * §30: the CLI's own words — the first line of its stderr (home folder as `~`, tokens masked, ≤ 300 chars) — on the
   * fatal session errors (`session_start_failed`, `session_crashed`, an API code the CLI died of). Stable for the same
   * failure, so clients can merge repeats on `code` + `detail`.
   */
  detail?: string;
  /** §30: the CLI's exit code / signal when it died (fatal session errors). */
  exitCode?: number | null;
  signal?: string | null;
  /** §30: the chat (`SessionMeta.id`) a notice is about (`resume_not_found` / `resume_failed`: the chat that could not be continued). */
  sessionId?: string;
  /** §36.8: the `cli_version_changed` notice. */
  cli?: CliVersionChange;
  // MARK: wave4 w4-longwork
  /** §38.2 `max_turns`: the limit the turn hit. */
  maxTurns?: number;
  /** §38.2 `hook_failed`: the hook's name (`PreToolUse:Bash`, its event when it has none). */
  hookName?: string;
};
export type ErrorEvent = { type: "error"; message: string; fatal: boolean; scope: ErrorScope } & ErrorDetails;
export type LogEvent = { type: "log"; level: LogLevel; message: string };
// MARK: wave2 check-engine
/**
 * §35.3: what a `kind: "error"` transcript row keeps of its event besides `code` / `detail` — only the fields the event
 * carried — so the banner restored after a restart says what the live one said.
 */
export type ErrorRowDetails = Pick<ErrorDetails, "toolName" | "path" | "branch" | "exitCode" | "signal" | "sessionId" | "resetAt" | "status" | "files">;
/** §35.2: a file `reject_all` left as it was — its content was never captured (§32), so there is nothing to put back. */
export type RejectSkip = { path: string; code: "not_captured" };
/** §35.2: the reply of a `reject_all` (with an `id`) that left uncaptured files pending: `skipped` lists them. */
export type RejectAllResultEvent = Extract<ResultEvent, { ok: true }> & { skipped?: RejectSkip[] };
/** §75.3: `workbench_create`'s reply — `existingBranch` when the branch existed (without a worktree) and was checked out. */
export type WorkbenchCreateResultEvent = Extract<ResultEvent, { ok: true }> & { existingBranch?: true };
/** §82: `create_branch {changes}`'s and `switch_branch {changes}`'s reply — `left` (stashed as `stash` on the branch it left) or `brought`; absent: there were none. */
export type CreateBranchResultEvent = Extract<ResultEvent, { ok: true }> & { changes?: "left" | "brought"; stash?: string };
/** §75.3: `workbench_remove {deleteBranch}`'s reply — `branchKept` (git's line) when the branch could not be deleted (the worktree is gone). */
export type WorkbenchRemoveResultEvent = Extract<ResultEvent, { ok: true }> & { branchKept?: string };
/** §35.11: `rewound` of a file rewind that left files nothing of Claude's changed in those turns (`external`) as they are. */
export type RewoundKeptEvent = RewoundEvent & { keptFiles?: string[] };
/** §21: a thread snapshot (after every change; also the reply to `side_ask`). */
export type SideThreadEvent = { type: "side_thread"; id?: string; thread: SideThread };
/** §21: reply to `side_list`: the current chat's threads, newest first. */
export type SideThreadsEvent = { type: "side_threads"; id?: string; mainSessionId: string | null; threads: SideThread[] };
export type SideThreadClosedEvent = { type: "side_thread_closed"; threadId: string };
export type SideTextDeltaEvent = { type: "side_text_delta"; threadId: string; text: string };
export type SideToolUseEvent = { type: "side_tool_use"; threadId: string; id: string; name: string; input: Record<string, unknown> };
export type SideToolResultEvent = { type: "side_tool_result"; threadId: string; toolUseId: string; isError: boolean; preview: string; denied?: true };
export type SideTurnEndEvent = { type: "side_turn_end"; threadId: string; costUSD: number; durationMs: number; stopReason: string };
/** §21: reply to `side_promote_draft` (and `side_promote` without `text`): an editable instruction for the main agent. */
/**
 * §56.2: reply to `interrupt {takeBack: true}` — the messages of `state.session.steering` Claude will never read (taken back, in
 * order, with their text and mentions) and the ids it has or reads anyway (`read`).
 */
export type InterruptedEvent = { type: "interrupted"; id?: string; takenBack: { id: string; text: string; mentions?: string[] }[]; read: string[] };
/** §56.1: reply to `btw_ask` — `via` "session": the live CLI's `side_question`; "fork": a fork of the chat without tools. */
/** §70.3: `export_chat`'s reply — the text, the name a save dialog proposes, and where it was written (null: not written). */
export type ChatExportEvent = { type: "chat_export"; id?: string; text: string; name: string; path: string | null };
/** §72.1: where a hook is defined — the CLI's settings files, a plugin's `hooks/hooks.json`, the managed policy. */
export type HookSource = "user" | "project" | "local" | "plugin" | "managed";
/** §72.1: one hook handler, as the terminal's `/hooks` shows it. */
export type HookEntry = {
  event: string;
  /** The matcher group's `matcher`; "" for every one (the CLI's `"*"`, `""` or none). */
  matcher: string;
  /** `command` | `http` | `mcp_tool` | `prompt` | `agent` (as written; `command` when none is). */
  type: string;
  /** What it runs: the command (with its exec-form `args`), the URL, `server › tool`, the prompt (≤ 4000 chars). */
  text: string;
  if?: string;
  /** Seconds, as written. */
  timeout?: number;
  async?: true;
  statusMessage?: string;
  source: HookSource;
  /** The plugin's name (`source: "plugin"`). */
  plugin?: string;
  /** The file that defines it. */
  path: string;
  /** Whether it runs in this session (`disableAllHooks`, ReviewGate's "turn off my hooks", the managed switches). */
  active?: boolean;
};
/** §72.1: a file `hooks_list` read (`exists: false` — a settings file the session would load, not there yet). */
export type HookFile = { source: HookSource; plugin?: string; path: string; exists: boolean; count: number };
/**
 * §72.1: reply to `hooks_list`. `off`: why the settings and plugin hooks do not run — ReviewGate's switch (`app`), a
 * settings file's `disableAllHooks` (`settings`), the managed `allowManagedHooksOnly` (`managed_only`) or its
 * `disableAllHooks` (`managed`, the managed hooks too); null when they run.
 */
export type HooksListEvent = { type: "hooks_list"; id?: string; hooks: HookEntry[]; files: HookFile[]; off: "app" | "settings" | "managed_only" | "managed" | null };
/** §72.2: one output style — a built-in (`description` null: the clients have its words), a style file's, or `other`. */
export type OutputStyleInfo = {
  name: string;
  description: string | null;
  source: "builtin" | "user" | "project" | "plugin" | "managed" | "other";
  /** The style file. */
  path?: string;
  plugin?: string;
};
/** §72.2: the settings file whose `outputStyle` applies, and the value written there. */
export type OutputStyleSetIn = { source: "user" | "project" | "local" | "managed"; path: string; value: string };
/**
 * §72.2: reply to `output_styles` / `output_style_set`. `current`: the session's style ("default" without one; null while
 * no session reported it). `canSet: false` with `why` — `no_session`, `local_settings_off` (the CLI writes the local
 * settings file, which this session does not load), `unsupported` (a CLI without the settings writer).
 */
export type OutputStylesEvent = {
  type: "output_styles";
  id?: string;
  styles: OutputStyleInfo[];
  current: string | null;
  setIn: OutputStyleSetIn | null;
  canSet: boolean;
  why?: "no_session" | "local_settings_off" | "unsupported";
};
/** §72.3: what `plugin_run` asks the CLI to do (`marketplace_*`: `claude plugin marketplace <verb>`). */
export type PluginAction = "install" | "uninstall" | "enable" | "disable" | "update" | "marketplace_add" | "marketplace_remove" | "marketplace_update";
/** §72.3: an installed plugin, as `claude plugin list --json` reports it. */
export type PluginInstalled = {
  /** `name@marketplace` (`@inline`, `@skills-dir`, `@synced` for the other origins). */
  id: string;
  name: string;
  marketplace: string | null;
  version: string;
  /** `user` | `project` | `local` | `managed` | `session` | `synced`. */
  scope: string;
  /** Enabled in the merged settings. */
  enabled: boolean;
  installPath?: string;
  projectPath?: string;
  errors?: string[];
  notes?: string[];
  /** Off in ReviewGate (`settings.disabledPlugins`, §16) whatever the settings say. */
  appOff?: true;
};
/** §72.3: a plugin a marketplace offers that is not installed (`--available`). */
export type PluginAvailable = { id: string; name: string; marketplace: string; description?: string; version?: string; installCount?: number };
/** §72.3: a configured marketplace (`claude plugin marketplace list --json`). */
export type MarketplaceInfo = { name: string; source: string; repo?: string; url?: string; path?: string; ref?: string; installLocation?: string };
/** §72.3: reply to `plugins_list`; `error` — the CLI could not list (not found, an older CLI without `--json`). */
export type PluginsListEvent = { type: "plugins_list"; id?: string; installed: PluginInstalled[]; available: PluginAvailable[]; marketplaces: MarketplaceInfo[]; error?: string };
/**
 * §72.3: reply to `plugin_run` — the CLI's own words (`message`, its `--json` result) and what it printed (`output`,
 * ≤ 8 KB). A refused or failed command is `ok: false` here, not a refusal: the clients show its output.
 */
export type PluginResultEvent = { type: "plugin_result"; id?: string; action: PluginAction; target: string; ok: boolean; message: string; output: string };
/**
 * §72.3: reply to `plugins_reload` — the terminal's summary counts. `held`: not applied, it would change the tools this
 * conversation's prompt cache depends on (`cacheImpact`: the plugin MCP servers it would add or drop); `force` applies it.
 */
export type PluginsReloadedEvent = {
  type: "plugins_reloaded";
  id?: string;
  applied: boolean;
  held: boolean;
  cacheImpact?: { mcpServersAdded: string[]; mcpServersRemoved: string[]; lspToolChange: string | null };
  plugins: number;
  skills: number;
  agents: number;
  hooks: number;
  mcpServers: number;
  errors: number;
};
/** §70.3: `copy_response`'s reply. */
export type ResponseTextEvent = { type: "response_text"; id?: string; n: number; text: string };
export type BtwAnswerEvent = { type: "btw_answer"; id?: string; question: string; answer: string; via: "session" | "fork"; synthetic?: true };
/** §67.2: the running `!` command's output so far (its last `SHELL_LIVE_CHARS`), at most every 300 ms. */
export type ShellOutputEvent = { type: "shell_output"; id: string; output: string };
/** §67.2: a `!` command ended — its row (also in the transcript). */
export type ShellResultEvent = { type: "shell_result"; turn: number; at: string } & ShellResult;
/** §57: reply to `terminal_spec` — how the app starts `claude` in its PTY (a reply only, never broadcast). */
export type TerminalSpecEvent = {
  type: "terminal_spec";
  id?: string;
  sessionId: string;
  /** argv[0] = the claude executable (absolute when found). Never holds the token. */
  argv: string[];
  /** Added to the PTY env; only keys starting RG_ or CLAUDE_CODE_. Holds RG_HOOK_TOKEN. */
  env: Record<string, string>;
  cwd: string;
  /** true: argv has `--resume=<id>`; false: `--session-id=<id>`. */
  resume: boolean;
};
export type SidePromoteDraftEvent = { type: "side_promote_draft"; id?: string; threadId: string; text: string };
/** §23: reply to `list_files`. */
export type FilesEvent = { type: "files"; id?: string; query: string; items: FileItem[] };
/** §24: reply to `attachment_get`. */
export type AttachmentEvent = { type: "attachment"; id?: string; hash: string; mediaType: ImageMediaType; dataBase64: string };
/** §26: reply to `rewind`. `sessionId`: the chat that is current afterwards (the fork for a conversation rewind). */
export type RewoundEvent = { type: "rewound"; id?: string; toTurn: number; mode: RewindMode; restoredFiles: string[]; sessionId: string | null };
/** §27: the context use crossed 80 % of the window (once per crossing; again after it dropped below, e.g. after `compact`). */
export type ContextWarningEvent = { type: "context_warning"; percent: number; contextTokens: number; contextWindow: number };
/** §22: live MCP server list (reply to every `mcp_*` command but `mcp_auth`; also emitted whenever it changes). */
export type McpStatusEvent = {
  type: "mcp_status";
  id?: string;
  servers: McpServerInfo[];
  restartRequired: boolean;
  /** MARK: wave4d w4d-config — §42.3: `mcp_toggle {scope:"repository"}` works here (every worktree of the repository). */
  repositoryToggle?: true;
};
/** §29: a peer message arrived or changed state (held → delivering → delivered, or dropped). */
export type PeerMessageEvent = { type: "peer_message"; message: PeerMessage };

// MARK: §52 background work
/** §52: a background task of the session (`state.session.backgroundTasks`). */
export type BackgroundTask = {
  taskId: string;
  /** `task_type` local_bash → bash, a monitor → monitor, local_agent → agent, anything else → other. */
  kind: "bash" | "monitor" | "agent" | "other";
  description: string;
  /** The tool call that started it; null when the CLI did not say. */
  toolUseId: string | null;
  /** The transcript turn of that call; null when unknown. */
  turn: number | null;
  /** ISO-8601. */
  startedAt: string;
  /** Its output file is known (`task_output`). */
  hasOutput: boolean;
};
/** §52: why Claude started a turn itself — a background task ended, a scheduled job (`/loop`, cron) ran, or anything else (`/goal`). */
export type AutoTurnTrigger = "background" | "schedule" | "continue";
export type AutoTurnInfo = {
  trigger: AutoTurnTrigger;
  /**
   * `background`: the task whose notification came last. §52.2: `kind` as in `BackgroundTask` (`agent`: a subagent; absent
   * from an older engine); `toolUseId`: the call that started it; for a subagent `summary` is its report (the text it handed
   * back through SubagentHandback, else the CLI's summary).
   */
  task?: { taskId: string; description: string; status: string; summary?: string; kind?: BackgroundTask["kind"]; toolUseId?: string };
  /** `schedule`: the lifecycle frame's `wakeup_source` (`schedule_wakeup`, …). */
  wakeupSource?: string;
};
/** §52: the turn `turn` was started by Claude itself; its row opens the turn. */
export type AutoTurnEvent = { type: "auto_turn"; turn: number } & AutoTurnInfo;
/** §52: reply to `task_background`. */
export type TaskBackgroundEvent = { type: "task_background"; id?: string; moved: boolean };
/** §52: reply to `task_output` — the last 64 KiB of the task's output (`truncated` when cut); `running: false` once it ended. */
export type TaskOutputEvent = { type: "task_output"; id?: string; taskId: string; text: string; truncated: boolean; running: boolean };
/**
 * §34.6: reply to `live_changes` — the running turn's changes so far: its own start tree (`baseTree`) → a snapshot taken now
 * (`liveTree`; reused for 2 s). Nothing here can be accepted. `running: false` (no turn): `files` is empty.
 */
export type LiveChangesEvent = {
  type: "live_changes";
  id?: string;
  running: boolean;
  turn: number | null;
  baseTree: string | null;
  liveTree: string | null;
  /** ISO-8601: when `liveTree` was taken. */
  at: string;
  files: LiveChangedFile[];
  /** More than 200 files changed: the first 200 (path order). */
  truncated?: true;
};
/** §33.8: one Claude Code settings file `permission_rules` read. */
export type PermissionRuleSource = { scope: "user" | "project" | "local"; path: string; exists: boolean; error?: string };
/** §33.8: one `permissions.allow` entry of the user's Claude Code settings and what ReviewGate does with it. */
export type UserPermissionRule = {
  rule: string;
  source: "user" | "project" | "local";
  status: "applied" | "ignored";
  why:
    | "non_mutating_tool"
    | "read_mcp_tool"
    | "read_mcp_tools"
    | "already_allowed"
    | "mutating_mcp_tool"
    // MARK: r2-skills-side — §33.5 (M20): a `Bash(…)` rule applied like an app allow pattern (`applyUserBashRules`).
    | "bash_rule"
    | "bash"
    | "edit_tool"
    | "send_message"
    | "unsupported"
    | "invalid"
    | "rules_off"
    | "user_settings_off"
    // MARK: wave3 engine-session — §36.6: a local rule while `settings.loadLocalSettings` is off.
    | "local_settings_off";
  /** The app allow pattern importing it adds (`settings.bashAllowPatterns`, §33.6); null when it cannot be imported. */
  importAs: string | null;
};
/** §33.8: reply to `permission_rules`. */
export type PermissionRulesEvent = {
  type: "permission_rules";
  id?: string;
  sources: PermissionRuleSource[];
  rules: UserPermissionRule[];
  /** `permissions.defaultMode` of the most specific file that sets it (local > project > user). */
  defaultMode: string | null;
  /** `defaultMode` is one of the four modes ReviewGate offers (§11). */
  defaultModeSupported: boolean;
  applyUserAllowRules: boolean;
  /** MARK: r2-skills-side — §33.5 (M20): the `Bash(…)` rules apply (`settings.applyUserBashRules`, default true). */
  applyUserBashRules?: boolean;
  loadUserSettings: boolean;
};

export type EngineEvent =
  | ReadyEvent
  | StateEvent
  | ResultEvent
  | FileDiffEvent
  | FullFileContentEvent
  | PRCreatedEvent
  | CommittedEvent
  | UserMessageEvent
  | TextDeltaEvent
  | ToolUseEvent
  | ToolResultEvent
  | ToolOutputEvent
  | ReviewHistoryEvent
  | HistoryDiffEvent
  | PermissionRequestEvent
  | BudgetEventEvent
  | ActivityEvent
  | TurnEndEvent
  | TurnSummaryEvent
  | ExtensionsFallbackEvent
  | TranscriptRestoreEvent
  | PlanProposedEvent
  | PlanApprovedEvent
  | TaskStartedEvent
  | ErrorEvent
  | LogEvent
  | SideThreadEvent
  | SideThreadsEvent
  | SideThreadClosedEvent
  | SideTextDeltaEvent
  | SideToolUseEvent
  | SideToolResultEvent
  | SideTurnEndEvent
  | SidePromoteDraftEvent
  | BtwAnswerEvent // §56.1
  | InterruptedEvent // §56.2
  | ShellOutputEvent | ShellResultEvent // §67.2
  | ChatExportEvent | ResponseTextEvent // §70.3
  | HooksListEvent // §72.1
  | OutputStylesEvent // §72.2
  | PluginsListEvent | PluginResultEvent | PluginsReloadedEvent // §72.3
  | TerminalSpecEvent // §57 (a reply only)
  | McpStatusEvent
  | FilesEvent
  | AttachmentEvent
  | RewoundEvent
  | ContextWarningEvent
  | PeerMessageEvent
  | AutoTurnEvent
  | TaskBackgroundEvent
  | TaskOutputEvent
  | HeadMovedEvent
  | ConcurrentClaudeEvent
  | LocalSettingsChangedEvent
  | NestedChangesEvent
  | PermissionRulesEvent
  | LiveChangesEvent
  | AgentReportEvent
  | CliVersionsEvent
  | CliSessionsEvent
  | CommitDraftEvent
  | PRAiDraftEvent
  | CommitHunksEvent // §53
  | CommittedSeriesEvent
  | CommitSplitDraftEvent
  | WorkbenchPreviewEvent
  | WorkbenchDoneEvent // §75.3
  | WorkbenchProgressEvent
  | PreReviewEvent
  | GuideEvent // §79
  | TranscriptPageEvent // MARK: wave4 w4-history (§38.3)
  | TranscriptSearchEvent
  | HistoryCleanupEvent // MARK: wave4b w4b-bigturn (§39.1)
  | ChatMovedEvent // MARK: wave4b w4b-follow (§39.4)
  | CommitFormatEvent // MARK: wave4c w4c-commit (§41.1)
  | PRDraftEvent
  | FileLinesEvent // MARK: wave4c w4c-review (§41.3)
  | FileImageEvent
  | ClaudeMdEvent // MARK: wave4d w4d-config (§42.3)
  | BrainEvent // MARK: wave5 w5-brain (§43.2)
  | BrainMemoryEvent
  | CodeGraphEvent // MARK: wave5 w5-graph (§43.3)
  | StatusLineEvent // MARK: wave6 w6-statusline (§44.2)
  | ProjectFileEvent // MARK: code-browser (§47)
  | FileSavedEvent // §83
  | ProjectSearchEvent
  | DirEvent // MARK: file-tree (§84)
  | DiagnosticsEvent // MARK: diagnostics (§85)
  | BuildCheckEvent // MARK: build-check (§85.3)
  | DefinitionsEvent // MARK: code-nav (§62)
  | ReferencesEvent
  | DocumentSymbolsEvent | WorkspaceSymbolsEvent | SymbolPreviewEvent | NavIndexEvent // MARK: ide-nav (§65)
  | TaskFetchedEvent // MARK: task-start (§63)
  | TaskReadEvent // §75.2
  | TaskStartCheckEvent // §82.3
  | ProjectNameEvent | ProjectCreatedEvent | ProjectMatchesEvent // §69
  | ProjectClonePreviewEvent | ProjectCloneProgressEvent | ProjectClonedEvent // §74
  | FetchedEvent | PulledEvent | CommitOthersEvent; // MARK: git-sync (§68)

/** The typed reply a command with an `id` receives (`result` for everything without a dedicated reply). */
export type ReplyFor<C extends EngineCommand> =
  C extends { type: "hello" } ? ReadyEvent
  : C extends { type: "select_file" | "pr_select_file" | "live_diff" } ? FileDiffEvent
  : C extends { type: "full_file" } ? FullFileContentEvent
  : C extends { type: "pr_create" } ? PRCreatedEvent
  : C extends { type: "commit" | "push" } ? CommittedEvent
  : C extends { type: "tool_output" } ? ToolOutputEvent
  : C extends { type: "review_history" } ? ReviewHistoryEvent
  : C extends { type: "history_diff" } ? HistoryDiffEvent
  : C extends { type: "history_file_lines" | "pr_file_lines" } ? FileLinesEvent // MARK: wave4c w4c-review (§41.3)
  : C extends { type: "file_image" } ? FileImageEvent
  : C extends { type: "side_ask" } ? SideThreadEvent
  : C extends { type: "side_list" } ? SideThreadsEvent
  : C extends { type: "side_promote_draft" } ? SidePromoteDraftEvent
  : C extends { type: "side_promote" } ? (ResultEvent & { ok: true }) | SidePromoteDraftEvent
  : C extends { type: "mcp_status" | "mcp_reconnect" | "mcp_toggle" | "mcp_add" | "mcp_remove" } ? McpStatusEvent
  : C extends { type: "list_files" } ? FilesEvent
  : C extends { type: "attachment_get" } ? AttachmentEvent
  : C extends { type: "rewind" } ? RewoundEvent
  : C extends { type: "permission_rules" } ? PermissionRulesEvent
  : C extends { type: "live_changes" } ? LiveChangesEvent
  : C extends { type: "agent_report" } ? AgentReportEvent
  : C extends { type: "cli_versions" } ? CliVersionsEvent
  : C extends { type: "cli_sessions" } ? CliSessionsEvent
  : C extends { type: "commit_draft" } ? CommitDraftEvent
  : C extends { type: "pr_ai_draft" } ? PRAiDraftEvent
  : C extends { type: "commit_hunks" } ? CommitHunksEvent // §53
  : C extends { type: "commit_series" } ? CommittedSeriesEvent
  : C extends { type: "commit_split_draft" } ? CommitSplitDraftEvent
  : C extends { type: "task_background" } ? TaskBackgroundEvent
  : C extends { type: "task_output" } ? TaskOutputEvent
  : C extends { type: "workbench_preview" } ? WorkbenchPreviewEvent
  : C extends { type: "workbench_create" } ? WorkbenchCreateResultEvent // §75.3
  : C extends { type: "create_branch" } ? CreateBranchResultEvent // §82
  : C extends { type: "switch_branch" } ? CreateBranchResultEvent // §82
  : C extends { type: "workbench_remove" } ? WorkbenchRemoveResultEvent
  : C extends { type: "workbench_done_scan" } ? WorkbenchDoneEvent
  : C extends { type: "prereview_start" } ? PreReviewEvent
  : C extends { type: "guide_start" } ? GuideEvent // §79
  : C extends { type: "transcript_page" } ? TranscriptPageEvent // MARK: wave4 w4-history (§38.3)
  : C extends { type: "transcript_search" } ? TranscriptSearchEvent
  : C extends { type: "history_cleanup" } ? HistoryCleanupEvent // MARK: wave4b w4b-bigturn (§39.1)
  : C extends { type: "commit_format" } ? CommitFormatEvent // MARK: wave4c w4c-commit (§41.1)
  : C extends { type: "pr_draft" } ? PRDraftEvent
  : C extends { type: "claude_md_read" | "claude_md_write" } ? ClaudeMdEvent // MARK: wave4d w4d-config (§42.3)
  : C extends { type: "brain" } ? BrainEvent // MARK: wave5 w5-brain (§43.2)
  : C extends { type: "brain_read" } ? BrainMemoryEvent
  : C extends { type: "code_graph" | "code_graph_build" } ? CodeGraphEvent // MARK: wave5 w5-graph (§43.3)
  : C extends { type: "status_line" } ? StatusLineEvent // MARK: wave6 w6-statusline (§44.2)
  : C extends { type: "project_file" } ? ProjectFileEvent // MARK: code-browser (§47)
  : C extends { type: "save_file" } ? FileSavedEvent // §83
  : C extends { type: "project_search" } ? ProjectSearchEvent
  : C extends { type: "list_dir" } ? DirEvent // MARK: file-tree (§84)
  : C extends { type: "build_check" } ? BuildCheckEvent // MARK: build-check (§85.3)
  : C extends { type: "find_definition" } ? DefinitionsEvent // MARK: code-nav (§62)
  : C extends { type: "find_references" } ? ReferencesEvent
  : C extends { type: "document_symbols" } ? DocumentSymbolsEvent // MARK: ide-nav (§65)
  : C extends { type: "workspace_symbols" } ? WorkspaceSymbolsEvent
  : C extends { type: "definition_preview" } ? SymbolPreviewEvent
  : C extends { type: "nav_index_build" } ? NavIndexEvent
  : C extends { type: "task_fetch" } ? TaskFetchedEvent // MARK: task-start (§63)
  : C extends { type: "task_read" } ? TaskReadEvent // §75.2
  : C extends { type: "task_start_check" } ? TaskStartCheckEvent // §82.3
  : C extends { type: "project_name" } ? ProjectNameEvent // §69
  : C extends { type: "project_create" } ? ProjectCreatedEvent
  : C extends { type: "project_match" } ? ProjectMatchesEvent
  : C extends { type: "project_clone_preview" } ? ProjectClonePreviewEvent // §74
  : C extends { type: "project_clone" } ? ProjectClonedEvent
  : C extends { type: "git_fetch" } ? FetchedEvent // MARK: git-sync (§68)
  : C extends { type: "git_pull" } ? PulledEvent
  : C extends { type: "commit_others" } ? CommitOthersEvent
  : C extends { type: "btw_ask" } ? BtwAnswerEvent // §56.1
  : C extends { type: "export_chat" } ? ChatExportEvent // §70.3
  : C extends { type: "copy_response" } ? ResponseTextEvent
  : C extends { type: "hooks_list" } ? HooksListEvent // §72.1
  : C extends { type: "output_styles" | "output_style_set" } ? OutputStylesEvent // §72.2
  : C extends { type: "plugins_list" } ? PluginsListEvent // §72.3
  : C extends { type: "plugin_run" } ? PluginResultEvent
  : C extends { type: "plugins_reload" } ? PluginsReloadedEvent
  : C extends { type: "interrupt" } ? (ResultEvent & { ok: true }) | InterruptedEvent // §56.2: `interrupted` with `takeBack`
  : C extends { type: "terminal_spec" } ? TerminalSpecEvent // §57
  : ResultEvent & { ok: true };

export type ReplyEvent = ReadyEvent | ResultEvent | FileDiffEvent | FullFileContentEvent | PRCreatedEvent | CommittedEvent | ToolOutputEvent | ReviewHistoryEvent | HistoryDiffEvent
  | SideThreadEvent | SideThreadsEvent | SidePromoteDraftEvent | McpStatusEvent | FilesEvent | AttachmentEvent | RewoundEvent | PermissionRulesEvent
  | LiveChangesEvent
  | AgentReportEvent | CliVersionsEvent | CliSessionsEvent | CommitDraftEvent | PRAiDraftEvent | WorkbenchPreviewEvent | WorkbenchDoneEvent | PreReviewEvent
  | GuideEvent // §79
  | CommitHunksEvent | CommittedSeriesEvent | CommitSplitDraftEvent // §53
  | TaskBackgroundEvent | TaskOutputEvent
  | TranscriptPageEvent | TranscriptSearchEvent // MARK: wave4 w4-history (§38.3)
  | HistoryCleanupEvent // MARK: wave4b w4b-bigturn (§39.1)
  | CommitFormatEvent | PRDraftEvent // MARK: wave4c w4c-commit (§41.1)
  | FileLinesEvent | FileImageEvent // MARK: wave4c w4c-review (§41.3)
  | ClaudeMdEvent // MARK: wave4d w4d-config (§42.3)
  | BrainEvent | BrainMemoryEvent // MARK: wave5 w5-brain (§43.2)
  | CodeGraphEvent // MARK: wave5 w5-graph (§43.3)
  | StatusLineEvent // MARK: wave6 w6-statusline (§44.2)
  | ProjectFileEvent | FileSavedEvent | ProjectSearchEvent // MARK: code-browser (§47)
  | DirEvent // MARK: file-tree (§84)
  | BuildCheckEvent // MARK: build-check (§85.3)
  | DefinitionsEvent | ReferencesEvent // MARK: code-nav (§62)
  | DocumentSymbolsEvent | WorkspaceSymbolsEvent | SymbolPreviewEvent | NavIndexEvent // MARK: ide-nav (§65)
  | TaskFetchedEvent // MARK: task-start (§63)
  | TaskReadEvent // §75.2
  | TaskStartCheckEvent // §82.3
  | ProjectNameEvent | ProjectCreatedEvent | ProjectMatchesEvent // §69
  | ProjectClonePreviewEvent | ProjectClonedEvent // §74
  | FetchedEvent | PulledEvent | CommitOthersEvent // MARK: git-sync (§68)
  | BtwAnswerEvent // §56.1
  | InterruptedEvent // §56.2
  | ChatExportEvent | ResponseTextEvent // §70.3
  | HooksListEvent // §72.1
  | OutputStylesEvent // §72.2
  | PluginsListEvent | PluginResultEvent | PluginsReloadedEvent // §72.3
  | TerminalSpecEvent; // §57

// ---------------------------------------------------------------- §36 wave 3: agents, sessions and daily flow
// Types only (docs/PROTOCOL.md §36). Owners: engine-agents §36.1–36.4, engine-session §36.5–36.9, engine-flow §36.10–36.14.

/** §36.1: a subagent's usage — the `<usage>` block of its result (`subagent_tokens`, `tool_uses`, `duration_ms`). */
export type AgentUsage = { tokens: number; toolUses: number; durationMs: number };

/** §36.2: who stopped an agent (`stop_agent` is the only way the engine stops one by itself). */
export type AgentStoppedBy = "user";

/** §36.3: `tool_use.continues` of a SendMessage call whose `to` is a subagent the engine knows. */
export type AgentContinuation = {
  /** The Agent / Task call that started it (`AgentNode.toolUseId`): its group in the chat. */
  agentToolUseId: string;
  /** Its `subagent_type`. */
  agentType: string;
};

/**
 * §36.1: reply to `agent_report` — the subagent's whole report, cleaned (hand-back preamble, indentation, `agentId:` line
 * and `<usage>` block removed; another CLI's format is kept as it came). `truncated`: longer than the 50 000 chars kept.
 */
export type AgentReportEvent = {
  type: "agent_report";
  id?: string;
  toolUseId: string;
  text: string;
  truncated: boolean;
  usage: AgentUsage | null;
  model: string | null;
  /** The whole instructions (the Agent call's `prompt`, ≤ 50 000 chars); null when unknown. */
  prompt: string | null;
};

/** §36.4: the main turn waits on foreground subagents (`hud.waitingOnAgents`). */
export type WaitingOnAgents = {
  /** Live foreground top-level subagents (a blocking continuation included). */
  count: number;
  /** The one running longest. `startedAt`: epoch ms (of its current run when it was continued). */
  longest: { toolUseId: string; type: string; startedAt: number };
};

/** §36.5: `capabilities.state`. */
export type CapabilitiesState = "starting" | "ready";

/** §36.5: where a slash command comes from (palette groups). */
export type SlashCommandSource = "builtin" | "user" | "project" | "plugin" | "mcp" | "unknown";

/** §36.5: one command of `capabilities.commands` (the SDK's `SlashCommand` + its source). */
export type SlashCommandInfo = {
  /** Without the leading slash (`writer-kit:writer-deck`). */
  name: string;
  description: string;
  /** "" when the command takes none. */
  argumentHint: string;
  source: SlashCommandSource;
  /** `plugin`: the plugin's name. */
  plugin?: string;
  /** `mcp`: the server's name. */
  server?: string;
  aliases?: string[];
};

/** §36.6: what `.claude/settings.local.json` and the local-scope MCP servers hold that the session does not apply. Names and counts only — never a value. */
export type NotAppliedLocalSettings = {
  hooks: { event: string; command: string }[];
  envKeys: string[];
  mcpServers: string[];
  allowRuleCount: number;
};

/** §36.7: what a starting CLI waits for (`session.extensionsWaitingOn`). */
export type ExtensionsWaitingOn = { kind: "hook" | "mcp" | "plugin" | "unknown"; name: string | null };

/** §36.8: the CLI versions ReviewGate verified (inclusive, `compareVersions` order); an engine constant. */
export type CliVersionRange = { min: string; max: string };

/** §36.8: `session.cli`. */
export type CliInfo = {
  /** What the running CLI reports (`system/init` `claude_code_version`, else `toolchain.claudeVersion`). */
  version: string | null;
  /** `version` is inside `verifiedRange`. */
  verified: boolean;
  verifiedRange: CliVersionRange;
  /** The version used before this one (app-wide record); `path` set while it is still installed (pinnable). */
  previous: { version: string; path: string | null } | null;
};

/** §36.8: `error{code: "cli_version_changed"}.cli` — the notice sent once when the version differs from the last one seen. */
export type CliVersionChange = { from: string | null; to: string; verified: boolean };

/** §36.8: one installed version (`~/.local/share/claude/versions/<ver>`). */
export type CliVersionEntry = { version: string; path: string; verified: boolean };

/** §36.8: reply to `cli_versions`, newest first. `pinnedPath`: `settings.claudePath` when set. */
export type CliVersionsEvent = { type: "cli_versions"; id?: string; versions: CliVersionEntry[]; current: string | null; pinnedPath: string | null };

/** §36.9: a running Claude process's state as its registry entry says (`waiting` = waiting for the user's input). */
export type CliSessionStatus = "idle" | "busy" | "waiting" | "unknown";

/** §36.9: another live Claude process in this repository or one of its worktrees (`<config>/sessions/<pid>.json`). */
export type CliRunningSession = {
  pid: number;
  sessionId: string | null;
  name: string | null;
  cwd: string;
  status: CliSessionStatus;
  /** `cli` (a terminal), `sdk-ts` / `sdk-cli` (an app or script), … */
  entrypoint: string | null;
  /** Its cwd is inside this window's worktree. */
  sameWorktree: boolean;
  // MARK: wave4d w4d-peers
  /** §42.2: `uds:<socket>` a SendMessage reaches it at; absent when the registry lists no socket. */
  address?: string;
};

/** §36.9: a CLI conversation of this repository that can be resumed here (SDK `listSessions`). */
export type CliResumableSession = {
  sessionId: string;
  /** Custom title, else the CLI's summary / first prompt (≤ 120 chars). */
  title: string;
  /** ISO-8601 */
  updatedAt: string;
  cwd: string | null;
};

/** §36.9: reply to `cli_sessions`. */
export type CliSessionsEvent = {
  type: "cli_sessions"; id?: string; running: CliRunningSession[]; resumable: CliResumableSession[];
  // MARK: wave4d w4d-peers
  /** §42.2: this window's own session as the others see it; absent before its CLI registered (or from older engines). */
  self?: PeerSelf;
};

/** §36.9: `SessionMeta.imported`. `at`: ISO-8601 of the import; `cwd`: the folder the terminal session ran in. */
export type ImportedSession = { at: string; cwd: string | null };

/** §21 / §36.10: how a side thread's first question started. */
export type SideFork = {
  mode: "fork_at" | "fork_full" | "fresh";
  fromSessionId: string | null;
  /** `fork_at`: the chain uuid forked at. */
  at: string | null;
  /** §36.10: the last main turn the fork contains (null: fresh). */
  atTurn?: number | null;
  /** §36.10: the main turn that was running and is only summarized in the first prompt; null when none. */
  runningTurn?: number | null;
};

/** §36.11: reply to `commit_draft` — a message for the commit sheet's field (nothing is committed). */
export type CommitDraftEvent = { type: "commit_draft"; id?: string; message: string };
/** §51: reply to `pr_ai_draft` — for the PR sheet's fields (nothing is pushed or created); `title` "" when the answer had none. */
export type PRAiDraftEvent = { type: "pr_ai_draft"; id?: string; title: string; body: string };

// ---------------------------------------------------------------- §53 commits in meaningful units

/** §53: one hunk of `git diff HEAD -- <path>` (3 lines of context); `text` = its lines after the header (`+` / `-` / ` `), ≤ 300. */
export type CommitHunk = { id: number; header: string; added: number; deleted: number; text: string };
/** §53: an accepted file as a commit takes it from the worktree; `hunks` [] → it can only go whole. */
export type CommitFile = { path: string; oldPath?: string; status: ChangeStatus; binary: boolean; hunks: CommitHunk[] };
/** §53: reply to `commit_hunks`. */
export type CommitHunksEvent = { type: "commit_hunks"; id?: string; files: CommitFile[] };
/** §53: one part of a planned commit — a file whole (no `hunks`) or the hunks of `commit_hunks` it takes, by id. */
export type CommitPart = { path: string; hunks?: number[] };
/** §53: one planned commit; `why` (from `commit_split_draft`) says why its parts belong together. */
export type CommitPlan = { message: string; parts: CommitPart[]; why?: string };
/** §53: a commit `commit_series` made (`message` with `settings.commitTrailer`; `files` the parts' paths). */
export type SeriesCommit = { sha: string; shortSha: string; message: string; files: string[] };
/** §53: reply to `commit_series`. */
export type CommittedSeriesEvent = { type: "committed_series"; id?: string; commits: SeriesCommit[]; branch: string | null; pushed: boolean };
/** §53: reply to `commit_split_draft` — the proposed commits (only valid parts) and what none of them took. Nothing is committed. */
export type CommitSplitDraftEvent = { type: "commit_split_draft"; id?: string; commits: CommitPlan[]; unassigned: CommitPart[] };
/** §53: what a `commit_series` that failed in the middle made — on its `commit_failed` refusal. */
export type PartialSeries = { commits: SeriesCommit[]; branch: string | null; pushed: false };

/** §36.12: where a new workbench goes — `managed` (`settings.worktreeRoot`) or `sibling` (`<parent of the main worktree>/<repo>-<branch tail>`). */
export type WorkbenchLocation = "managed" | "sibling";

/** §36.12: `settings.workbenchSetup`. */
export type WorkbenchSetup = {
  /** Globs (repo-relative, `*` / `**` / `?`) of untracked or ignored files copied from this worktree. */
  copy?: string[];
  /** Also copy what `.worktreeinclude` lists (default true). */
  useWorktreeInclude?: boolean;
  /** Run in the new worktree after the copy (the user's login shell); "" / absent = none. */
  setupCommand?: string;
  /** Fetch a remote base before creating (default true). */
  fetchBase?: boolean;
  /** Default `managed`. */
  location?: WorkbenchLocation;
};

/** §36.14: `workbench_create.fromPr` — check out the PR's head (`refs/pull/<number>/head`). */
export type WorkbenchFromPr = { number: number; headRef: string };

/**
 * §49: `workbench_create.task` — the first message of the new workbench's fresh chat; `mode` its permission mode (else the
 * default). MARK: task-start — §63 `draft`: the text is not sent — it comes back for the composer (`task_started {sent: false,
 * draft: true}`) and the fresh chat is of the client's default kind.
 */
export type WorkbenchTask = { text: string; mode?: PermissionMode; draft?: boolean };
/** §49: a task's text is at most this many characters (`invalid_task` beyond, or when empty). */
export const MAX_TASK_TEXT = 100_000;

/** §36.12: one file `workbench_create` would copy. */
export type WorkbenchCopyItem = { path: string; bytes: number };

/** §36.12: reply to `workbench_preview`. `copy`: at most 500 entries (`truncated`); `totalBytes` counts every file. */
/** `count`: every file the create would copy (`copy` lists at most 500 of them; `totalBytes` counts all). */
export type WorkbenchPreviewEvent = { type: "workbench_preview"; id?: string; path: string; copy: WorkbenchCopyItem[]; totalBytes: number; count?: number; truncated?: true };

/**
 * §75.3: a workbench whose work is finished — its PR merged (`pr`), its branch merged into the remote's default branch, or
 * its upstream deleted. `dirty` (uncommitted changes), `unpushed` (commits on no remote branch) and `locked` (a live
 * ReviewGate session holds it) are the warnings. `head`: its HEAD commit at the scan (`workbench_remove {head}`).
 */
export type WorkbenchDone = { path: string; branch: string; reason: "pr_merged" | "merged" | "gone"; pr?: number; dirty: boolean; unpushed: number; locked: boolean; head: string };
/** §75.3: reply to `workbench_done_scan`, the done workbenches in `git worktree list` order. */
export type WorkbenchDoneEvent = { type: "workbench_done"; id?: string; items: WorkbenchDone[] };

/** §36.12: the steps of `workbench_create`. */
export type WorkbenchStep = "fetch" | "create" | "copy" | "setup" | "done";

/**
 * §36.12: progress of a `workbench_create` (keyed by the new worktree's `path` — an event's `id` is the reply id). `logTail`:
 * the step's last ≤ 4 000 chars of output; `exitCode`: of `fetch` / `setup` (null: killed / timed out); `done` repeats the
 * setup's (absent when no setup ran).
 */
export type WorkbenchProgressEvent = { type: "workbench_progress"; path: string; branch: string; step: WorkbenchStep; logTail?: string; exitCode?: number | null };

/** §36.12: one entry of `state.branches.remotes` (`name` = `origin/develop`). */
export type RemoteBranchInfo = BranchInfo & { remote: true };

/** §82: what `create_branch` does with uncommitted changes — stash them on the current branch, or let git carry them. */
export type BranchChanges = "leave" | "bring";

/**
 * §82: one ReviewGate stash left on the checked-out branch (`git stash push -m "ReviewGate: left on <branch>"`). `stash`: its
 * commit (what `restore_left_changes` / `drop_left_changes` take); `branch`: the name it was left on; `at`: ISO-8601, null when
 * unknown; `paths`: its files (changed and untracked, at most 50, sorted); `fileCount` (0.6.1): how many files it holds — all of
 * them, `paths` stops at 50 — absent when git could not read them (or from an older engine). `orphaned` (0.6.1): no local
 * branch has that name any more (renamed or deleted) — listed after this branch's own, so the changes stay reachable from any
 * branch. `detached` (0.6.1, with `orphaned`): left on a detached HEAD — `branch` is that commit's short id, no branch is gone.
 */
export type LeftChanges = { stash: string; branch: string; at: string | null; paths: string[]; fileCount?: number; orphaned?: true; detached?: true };

/**
 * §82.3 reply to `task_start_check`. `path`: the repository's top level (git's), else `path` as asked; `git` false: no git
 * repository there (a task starts as it is — no branch, no workbench); `current`: the checked-out branch (null: detached);
 * `uncommitted`: what `create_branch {changes: "leave"}` would stash (§82.1); `branches`: the local branches, the current
 * first, then newest; `remotes`: the remote-tracking ones (`origin/develop`), newest first, without `<remote>/HEAD`.
 */
export type TaskStartCheckEvent = {
  type: "task_start_check";
  id?: string;
  path: string;
  git: boolean;
  current: string | null;
  uncommitted: number;
  branches: string[];
  remotes: string[];
  remoteDefault: string | null;
  branch?: TaskStartBranchCheck;
  folder?: TaskStartFolderCheck;
};

/**
 * §82.3: the task's branch — git takes the name (`valid`), a local branch has it (`exists`), the worktree that has it checked
 * out; `remote` (0.6.1): without a local branch, the remote-tracking branch of that name (`origin/<name>`, origin first) —
 * starting from it makes the local branch that tracks it. Absent from an older engine.
 */
export type TaskStartBranchCheck = { name: string; valid: boolean; exists: boolean; worktree: string | null; remote?: string | null };

/** §82.3: what is at a workbench folder — nothing (`free`), an empty folder, a worktree of this repository, a folder with something in it, a file, or nothing but a parent that takes no folder. */
export type TaskStartFolderState = "free" | "empty" | "worktree" | "taken" | "file" | "unwritable";

/**
 * §82.3: the workbench folder. `branch`: the branch a `worktree` has checked out (null: detached, or not a worktree); `free`:
 * for `worktree`, `taken` and `file`, the first free folder — `<path>-<taskId>` (else the branch's last part), then `-2`, `-3` …
 * (null: none up to `-99`).
 */
export type TaskStartFolderCheck = { path: string; state: TaskStartFolderState; branch: string | null; free: string | null };

/** §36.13 */
export type PreReviewScope = "round" | "files";
export type PreReviewEffort = "low" | "medium" | "high";
export type PreReviewStatus = "running" | "done" | "failed" | "cancelled";

/** §36.13: one finding of a ReportFindings call (`file` repo-relative; `line` on the new side, null: the whole file). */
export type PreReviewFinding = {
  id: string;
  file: string;
  line: number | null;
  summary: string;
  shortSummary: string;
  failureScenario: string;
  category?: string;
};

/** §36.13: one pre-review (`state.gate.prereviews[]`, the `prereview` event). */
export type PreReviewRun = {
  prereviewId: string;
  status: PreReviewStatus;
  /** `round`: `prereview_start`; `main`: the main chat's own ReportFindings call (`prereviewId` = its tool_use id). */
  source: "round" | "main";
  scope?: PreReviewScope;
  paths?: string[];
  effort?: PreReviewEffort;
  /** The B the findings' lines refer to (`gate.reviewEndTree` when it ran). */
  endTree: string | null;
  /** ISO-8601 */
  startedAt: string;
  endedAt?: string;
  /** Dismissed findings are removed. */
  findings: PreReviewFinding[];
  /** `failed`: why (English; `code` words as refusals). */
  error?: string;
  costUSD?: number;
};

/** §36.13: a pre-review started, progressed or ended (also the reply to `prereview_start`); mirrored in `state.gate.prereviews`. */
export type PreReviewEvent = { type: "prereview"; id?: string } & PreReviewRun;

/** §36.14: `SideAnchor.pr` — a line / hunk of a PR diff. */
export type SidePrAnchor = {
  number: number;
  path: string;
  line: number | null;
  side: "LEFT" | "RIGHT";
  /** The hunk's text (≤ 4 000 chars; the engine cuts longer). */
  hunk: string;
  commitId?: string;
};

// ---------------------------------------------------------------- MARK: wave4 w4-history — §38.3 history that lasts
// Types only (docs/PROTOCOL.md §38.3).

/** §38.3: a `turn_summary` row — the event's fields without `type` / `turn` (the row's own `turn`), bounded. */
export type TurnSummaryRow = Omit<TurnSummaryEvent, "type" | "turn"> & { truncated?: true };

/**
 * §38.3: where `transcript_restore.items` start in the chat's file. `start`: the row index of `items[0]` (the position of
 * its line among the file's non-empty lines; `start > 0`: older rows exist, read them with `transcript_page`).
 * `sessionId`: the chat the rows are of. Both absent from an engine before §38.3.
 */
export type TranscriptRestorePaging = { start?: number; sessionId?: string | null };

/** §38.3: reply to `transcript_page` — rows `start`…`before - 1` (oldest first); `start > 0`: there are older ones. */
export type TranscriptPageEvent = { type: "transcript_page"; id?: string; sessionId: string; items: TranscriptItem[]; start: number; before: number };

/** §38.3: one chat whose messages contain the query — its newest matching user message or Claude answer. */
export type TranscriptSearchMatch = {
  sessionId: string;
  title: string;
  /** Row index of the matching row in the chat's file (as `transcript_restore.start`). */
  row: number;
  turn: number;
  /** ISO-8601 */
  at: string;
  kind: "user_message" | "assistant_text";
  /** The line that matched (≤ 160 chars, "…" where cut). */
  line: string;
  /** MARK: wave4c w4c-review — §41.3 (`perChat` > 1): the chat's next older matches, newest first. */
  more?: TranscriptSearchHit[];
  /** §41.3 (`perChat` > 1): every matching row of the chat (this one and `more` included). */
  total?: number;
};
/** §41.3: one more matching row of a chat (`TranscriptSearchMatch.more`). */
export type TranscriptSearchHit = Pick<TranscriptSearchMatch, "row" | "turn" | "at" | "kind" | "line">;

/** §38.3: reply to `transcript_search` — at most one match per chat, newest chat first. */
export type TranscriptSearchEvent = { type: "transcript_search"; id?: string; query: string; matches: TranscriptSearchMatch[] };

/** §38.3: `history_diff.why` — why the round changed the file, from its chat's rows; null: they say nothing. */
export type HistoryDiffWhy = { why?: FileWhy | null };

/** §38.3: `ReviewHistoryFile.commit`. */
export type HistoryCommit = { sha: string; subject: string };

// ---------------------------------------------------------------- MARK: wave4b w4b-bigturn — §39.1 big turns and a full disk
// Types only (docs/PROTOCOL.md §39.1).

/** §39.1: what could not be saved — the review file and its pins, the review history, a chat's checkpoints, a chat's rows. */
export type SaveWhat = "review" | "history" | "checkpoints" | "transcript";

/**
 * §39.1: saves failing right now. `code`: Node's / git's error code (`ENOSPC`, `EDQUOT`, `EROFS`, `EACCES`, …; null unknown);
 * `diskFull`: the code says the disk is full; `detail`: the newest failure's first line; `since`: when this run of failures
 * began (one banner per `since`); `at`: the newest failure. A kind leaves `what` with its next good save.
 */
export type SaveFailure = { what: SaveWhat[]; code: string | null; diskFull: boolean; detail: string; since: string; at: string };

/** §39.1: free space of the repository's volume. `low` below 2 GB, `critical` below 1 GB. */
export type DiskLevel = "ok" | "low" | "critical";
export type DiskSpace = { freeBytes: number; totalBytes: number; level: DiskLevel; at: string };

/** §39.1 `state.storage`. */
export type StorageState = { saveFailed: SaveFailure | null; disk: DiskSpace | null };

/**
 * §39.1: reply to `history_cleanup`. `rounds` / `checkpoints`: review-history rounds and checkpoint records that go (went,
 * with `applied`); `refs`: the app's refs under `refs/reviewgate/<ns>/` that go with them; `bytes`: the loose objects only
 * those refs keep (about what `git prune` frees; packed objects are not counted; null when it could not be measured);
 * `kept`: rounds kept.
 */
export type HistoryCleanupEvent = {
  type: "history_cleanup";
  id?: string;
  keep: number;
  rounds: number;
  checkpoints: number;
  refs: number;
  bytes: number | null;
  kept: number;
  applied: boolean;
};

// ---------------------------------------------------------------- MARK: wave4b w4b-follow — §39.4 following Claude into another worktree
// Types only (docs/PROTOCOL.md §39.4).

/** §39.4: the worktree a chat was handed to / came from. `path`: its root (absolute, native); `name`: its folder name; `at`: ISO-8601. */
export type ChatMoveRef = { path: string; name: string; at: string };

/**
 * §39.4: where the moved chat's first review starts. `head`: the worktree's HEAD commit — this chat created the worktree,
 * so what it did there before the move is reviewed; `disk`: the worktree as it was at the move (changes made before are
 * not reviewed — the worktree may hold the user's own work).
 */
export type ChatMoveBaseline = "head" | "disk";

/** §39.4: this window handed its chat over (`chat_move`, or a followed worktree command): the client opens / fronts the target's window. */
export type ChatMovedEvent = {
  type: "chat_moved";
  sessionId: string;
  /** The target worktree's root. */
  path: string;
  name: string;
  baseline: ChatMoveBaseline;
  /** A running turn was stopped for the move. */
  interrupted: boolean;
};

// ---------------------------------------------------------------- MARK: wave4b w4b-side — §40.3 side questions you can trust

/** §40.3: `settings.sideWeb`. */
export const SIDE_WEB_MODES = ["off", "rules", "on"] as const;
export type SideWebMode = (typeof SIDE_WEB_MODES)[number];

/** §40.3: `SideAnchor.quote` — a passage of Claude's answer the user selected (≤ 2000 chars) and the main turn it is from. */
export type SideQuoteAnchor = { text: string; turn?: number | null };

// ---------------------------------------------------------------- MARK: wave4c w4c-trust — §41.2 trusted auto-accept, undoing a reject
// Types only (docs/PROTOCOL.md §41.2; the rules: engine/src/review/trust.ts).

/** §41.2: the opt-in rules that accept a file on their own — whitespace only, a lockfile with its manifest, a test that passed. */
export const AUTO_ACCEPT_RULES = ["whitespace", "lockfile", "tests"] as const;
export type AutoAcceptRule = (typeof AUTO_ACCEPT_RULES)[number];

/** §41.2: which rules this repository turned on (absent / false = off; every rule is off by default). */
export type AutoAcceptRules = { [K in AutoAcceptRule]?: boolean };

/** §41.2 `turn_summary.autoAccepted[]`: a file this collection's rules accepted. */
export type AutoAcceptedFile = { path: string; rule: AutoAcceptRule };

/**
 * §41.2 `state.gate.rejectUndo`: the last single-file reject while it can still be put back — until the next turn starts,
 * another file is rejected or the review moves underneath it. `available: false` + `reason`: the button is disabled.
 */
export type RejectUndoState = {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  available: boolean;
  reason?: RejectUndoBlock;
};
/** `changed_on_disk`: the file is no longer what the reject left; `review_changed`: A moved (a commit) or the review ended. */
export type RejectUndoBlock = "changed_on_disk" | "review_changed";

// ---------------------------------------------------------------- MARK: wave4c w4c-commit — §41.1 commits and PRs in the team's format

/** §41.1: the shape the recent subjects follow (`PAY-1800: …` / `[PAY-12] …`, `#shop/12/…`, `#12 …` / `[#12] …`, `feat(x): …`). */
export type CommitFormatKind = "path" | "key" | "number" | "conventional";

/** §41.1: reply to `commit_format`. */
export type CommitFormatEvent = {
  type: "commit_format";
  id?: string;
  /** The format most recent subjects follow, as a commit template (`PAY-{issue}: {title} - {summary}`); null when none. */
  learned: string | null;
  kind: CommitFormatKind | null;
  /** Recent subjects that follow it, newest first (≤ 5). */
  examples: string[];
  /** The branch's issue number as `{issue}` renders it ("" without one). */
  issue: string;
  branch: string | null;
  /** `settings.commitTemplate`, else `learned`, with `{issue}` / `{branch}` filled in: what `commit_draft` asks for; null when neither. */
  effective: string | null;
  /** Where `effective` comes from. */
  source: "settings" | "learned" | null;
};

/** §41.1: `pr_create` metadata — one `gh pr create` flag per value (`@me` = the logged-in user). */
export type PRCreateMeta = { assignees?: string[]; labels?: string[]; reviewers?: string[]; projects?: string[] };

/** §41.1: whether `gh pr create` can run: `not_found` (no gh), `not_logged_in` (no account for the remote's host). */
export type GHReadiness = "ok" | "not_found" | "not_logged_in";

/** §41.1: reply to `pr_draft`. */
export type PRDraftEvent = {
  type: "pr_draft";
  id?: string;
  /** Proposed from the branch's commits (`prDraftFrom`); "" without commits. */
  title: string;
  body: string;
  /** The branch's commit subjects since the base, oldest first (≤ 50; merges left out). */
  commits: string[];
  /** The ref the commits were counted from (`origin/<base>` when it exists, else `<base>`); null when neither exists. */
  baseRef: string | null;
  /** False: `pr_create` pushes the branch first (`git push -u origin <branch>`, only when the user creates the PR). */
  hasUpstream: boolean;
  gh: GHReadiness;
  /** The remote's host (`ghe.example.com`); null without a parseable `origin`. */
  host: string | null;
};

// ---------------------------------------------------------------- MARK: wave4c w4c-review — §41.3 review leftovers
// Types only (docs/PROTOCOL.md §41.3).

/**
 * §41.3: reply to `history_file_lines` / `pr_file_lines` — the file as the diff's new side has it (lines split on `\r?\n`,
 * the last empty one dropped), for "20줄 더 보기". `lines` is empty when `isBinary` / `isTooLarge` (over 2 MB or 20 000
 * lines). `entryId`: the history entry; `sha`: the PR's head commit.
 */
export type FileLinesEvent = {
  type: "file_lines";
  id?: string;
  scope: "history" | "pr";
  path: string;
  entryId?: string;
  sha?: string;
  lines: string[];
  isBinary: boolean;
  isTooLarge: boolean;
};

/** §41.3: one side of an image (`file_image`); `dataBase64` absent when `tooLarge` (over 2 MB). */
export type FileImageSide = { size: number; dataBase64?: string; tooLarge?: true };

/**
 * §41.3: reply to `file_image` — a changed png / jpg / gif before (A, at `oldPath` for a rename) and after (the review's
 * B); `old` null for an added file, `new` null for a deleted one. `mediaType`: from the path's extension.
 */
export type FileImageEvent = {
  type: "file_image";
  id?: string;
  path: string;
  oldPath: string | null;
  mediaType: "image/png" | "image/jpeg" | "image/gif";
  old: FileImageSide | null;
  new: FileImageSide | null;
  /** The B the new side is read from (`gate.reviewEndTree`). */
  endTree: string;
};

// ---------------------------------------------------------------- MARK: wave4d w4d-agents2 — §42.4 subagent cost and the agents panel
/**
 * §42.4: what one model cost in a turn — the delta of the SDK's cumulative `result.modelUsage[model]` (main loop,
 * subagents, compaction; the CLI's estimate, not a bill). `model`: the id as the CLI keyed it
 * (`claude-opus-4-1-20250805`); tokens as the SDK counts them (cache reads apart from input).
 */
export type ModelCost = {
  model: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
};

// ---------------------------------------------------------------- MARK: wave4d w4d-config — §42.3 MCP servers and Claude's instructions
// Types only (docs/PROTOCOL.md §42.3).

/** §42.3: where `mcp_toggle` keeps a choice — this worktree (`<git dir>`) or every worktree of the repository (`<git common dir>`). */
export type McpToggleScope = "worktree" | "repository";

/** §42.3: why ReviewGate cannot remove a server where it is defined. */
export type McpNotRemovableReason = "plugin" | "claude_ai" | "managed" | "not_found" | "read_only" | "unknown";

/** §42.3: the file that defines a server and whether `mcp_remove` can remove it there. */
export type McpServerOrigin = {
  /** Absolute, native: a `.mcp.json` of the project or of a folder above it, or the user's `.claude.json`; null when unknown. */
  file: string | null;
  /** `project` inside the project; `parent` a folder above it (every project below that folder uses it); `home` the user's `.claude.json`. */
  place: "project" | "parent" | "home" | null;
  /** `mcp_remove` removes it (a `parent` file only with `file` set to it). */
  removable: boolean;
  reason?: McpNotRemovableReason;
  /** What removes it in a terminal, when ReviewGate cannot. */
  command?: string;
};

/**
 * §42.3: what an instruction file is, and so when Claude reads it. `user` ~/.claude/CLAUDE.md (every project, at the start);
 * `project` the project's CLAUDE.md / .claude/CLAUDE.md (shared through git, at the start); `local` CLAUDE.local.md (only
 * you, at the start); `parent` a CLAUDE.md in a folder above the project (at the start); `nested` one in a folder below the
 * root (when Claude reads files there); `rules` .claude/rules/*.md; `auto_memory` the CLI's own memory (MEMORY.md);
 * `managed` the organization's; `other` anything else.
 */
export type InstructionKind = "user" | "project" | "local" | "parent" | "nested" | "rules" | "auto_memory" | "managed" | "other";

/** §42.3: one of the project's own instruction files (`SessionExtensions.projectInstructions`). */
export type ProjectInstructionFile = { path: string; relPath: string; kind: "project" | "local"; exists: boolean };

/** §42.3: a subagent of the session. `source` / `path` when its definition file was found (else built in or defined elsewhere). */
export type SubagentInfo = { name: string; description: string; model?: string; source?: "project" | "user" | "plugin"; path?: string };

/** §42.3: reply to `claude_md_read` / `claude_md_write`: the file as it is on disk now (`sha` null = missing). */
export type ClaudeMdEvent = {
  type: "claude_md";
  id?: string;
  /** Absolute, native. */
  path: string;
  /** Project-relative, "/"-separated. */
  relPath: string;
  kind: "project" | "local" | "nested";
  text: string;
  sha: string | null;
  exists: boolean;
  /** The reply to a write. */
  saved?: true;
};

// ---------------------------------------------------------------- MARK: wave4d w4d-plan — §42.1 plans you can review and follow

/** §42.1: a step of a proposed plan — 0-based `index` (the clients show index + 1) and its text (≤ 300 chars). */
export type PlanStepBrief = { index: number; text: string };
/** §42.1: `plan_response.into`. */
export const PLAN_INTO = ["new_chat", "workbench"] as const;
export type PlanInto = (typeof PLAN_INTO)[number];
/** §42.1: where a turn summary's plan comes from, in this order: approved in ReviewGate, a plan file, Claude's to-do list, the first message's list, the request. */
export type PlanSourceKind = "approved" | "file" | "todos" | "message" | "request";
/** §42.1: `state.session.planSource`. */
export type PlanSourceState = {
  /** What the next summary follows; null: nothing yet (no plan, no list, the request @mentions no file). */
  kind: PlanSourceKind | null;
  /** The plan file (kind `file`): repo-relative inside the worktree, else absolute. */
  path?: string;
  /** `plan_follow` chose it (not found in the chat by itself). */
  chosen?: boolean;
  /** Plan files to choose from (`.omc/plans/`, `.claude/plans/`, plan-named files under `docs/`, the newest of `~/.claude/plans/`). */
  candidates: string[];
};

// ---------------------------------------------------------------- MARK: wave5 w5-model — §43.4 auto model

/** §43.4: `settings.modelMode` — `manual` (the default: the model chip's choice) or `auto` (the engine picks per message). */
export const MODEL_MODES = ["manual", "auto"] as const;
export type ModelMode = (typeof MODEL_MODES)[number];
/** §43.4: `settings.modelAutoPolicy` — how readily auto picks opus / haiku (default `balanced`). */
export const AUTO_MODEL_POLICIES = ["cost", "balanced", "quality"] as const;
export type AutoModelPolicy = (typeof AUTO_MODEL_POLICIES)[number];
/** §43.4: the model families auto chooses between (the newest of each the session offers). */
export type ModelFamily = "opus" | "sonnet" | "haiku";
/**
 * §43.4: why a turn runs on its model. opus: `plan_mode`, `plan_implementation`, `after_failure`, `after_revert`,
 * `changes_requested`, `design`, `debug`, `refactor`, `why`, `wide_scope`, `long_message`, `attachments`,
 * `quality_policy`; haiku: `trivial_edit`, `quick_question`, `short_message`; sonnet: `standard`, `cost_policy`
 * (a reason for opus the cost policy left on sonnet), `simple_task` (quality's floor); `continuation` (a bare "계속"
 * keeps the previous turn's family); `user_choice` (this message's own pick); `manual` (back to the chip's model after a
 * one-message pick).
 */
export const AUTO_MODEL_REASONS = [
  "plan_mode", "plan_implementation", "after_failure", "after_revert", "changes_requested",
  "design", "debug", "refactor", "why", "wide_scope", "long_message", "attachments", "quality_policy",
  "trivial_edit", "quick_question", "short_message",
  "standard", "cost_policy", "simple_task", "continuation",
  "user_choice", "manual",
] as const;
export type AutoModelReason = (typeof AUTO_MODEL_REASONS)[number];

/**
 * §43.4: the model a turn was given before it went out. `model`: the value sent to `Query.setModel` (an option's
 * `value`; null = the CLI's default, only `by: "manual"`); `by`: `auto` (the engine decided), `user` (`send.model`) or
 * `manual` (the chip's model again after a one-message pick); `switched` / `from`: the session was on another model
 * before (`from`: that value, or the id the CLI reported). Absent from a turn auto did not touch.
 */
export type AutoModelChoice = {
  model: string | null;
  family?: ModelFamily;
  reason: AutoModelReason;
  policy: AutoModelPolicy;
  by: "auto" | "user" | "manual";
  switched?: true;
  from?: string | null;
};

/** §43.4: how many messages auto sent to a family in this chat since the engine opened it (`hud.autoModelCounts`). */
export type AutoModelCount = { family: string; count: number };

// ---------------------------------------------------------------- MARK: wave5 w5-brain — §43.2 the sub-brain

/**
 * §43.2: what kind of memory a file is — its frontmatter `type` (top level or under `metadata:`), else the file name's
 * prefix (`feedback_x.md`, `project-y.md`), else `other`.
 */
export const BRAIN_MEMORY_TYPES = ["user", "feedback", "project", "reference", "other"] as const;
export type BrainMemoryType = (typeof BRAIN_MEMORY_TYPES)[number];

/** §43.2: one auto-memory file (`<memory dir>/<name>.md`; MEMORY.md is the index, not a memory). */
export type BrainMemory = {
  /** The file name without `.md` — what [[links]] and MEMORY.md name. */
  name: string;
  /** The frontmatter `name` when it has one. */
  title?: string;
  type: BrainMemoryType;
  /** The frontmatter `description` (≤ 300 chars; "" when none). */
  description: string;
  /** epoch ms */
  mtime: number;
  size: number;
  /** MEMORY.md links it. */
  indexed: boolean;
  /** The memories its [[links]] reach (their names, ≤ 50; case, `-` and `_` do not matter). */
  links: string[];
  /** Touched during this session: `add` when it is new this session (changed after or not), else `change`. */
  session?: "add" | "change";
};

export type BrainChangeKind = "add" | "change" | "remove";

/**
 * §43.2: who wrote a memory — Claude (`main`), one of its subagents (`agent` + `agentType`), or something the engine did
 * not see write it (`external`: a shell command, an editor, another Claude session, the CLI's own background memory work).
 */
export type BrainWriter = "main" | "agent" | "external";

/** §43.2: a memory added, changed or removed during this session. */
export type BrainChange = {
  /** epoch ms the engine saw it */
  at: number;
  kind: BrainChangeKind;
  name: string;
  title?: string;
  type: BrainMemoryType;
  description: string;
  by: BrainWriter;
  /** `by: "agent"`: its `subagent_type`. */
  agentType?: string;
};

/** §43.2: reply to `brain`, and — while a client watches — the folder after each change. */
export type BrainEvent = {
  type: "brain";
  id?: string;
  /** The auto-memory folder (absolute); null without a project. */
  dir: string | null;
  /** How it was found: the CLI's loaded MEMORY.md, `autoMemoryDirectory` of the user's settings, or the CLI's own rule. */
  dirSource?: "cli" | "settings" | "default";
  /** The folder exists (it may still hold no memory). */
  exists: boolean;
  /** Newest first, ≤ 2 000. */
  memories: BrainMemory[];
  counts: Record<BrainMemoryType, number>;
  /** MEMORY.md exists. */
  hasIndex: boolean;
  /** Memories MEMORY.md does not link (empty without an index). */
  unindexed: string[];
  /** Names MEMORY.md links whose file is not there. */
  missing: string[];
  /** [[links]] that reach no memory. */
  brokenLinks: { from: string; to: string }[];
  /** This session's changes, newest first (≤ 100). */
  changes: BrainChange[];
  /** Every change of this session (`changes` may be cut). */
  tally: { add: number; change: number; remove: number };
  /** Distinct memories added or changed this session and still there — "이번 세션에 쌓인 것". */
  sessionCount: number;
  /** epoch ms of the first scan (the baseline) and of the latest one; null before the first. */
  baselineAt: number | null;
  scannedAt: number | null;
  /** More than 2 000 memory files: the rest are not listed. */
  truncated?: true;
  /** The folder could not be read (it exists). */
  error?: string;
  /** A client watches (`brain {watch: true}`): the engine re-reads the folder every 4 s and sends each change. */
  watching?: boolean;
};

/** §43.2: reply to `brain_read` — one memory's text (≤ 64 KiB), only read. */
export type BrainMemoryEvent = {
  type: "brain_memory";
  id?: string;
  name: string;
  /** Absolute. */
  path: string;
  text: string;
  truncated?: true;
};

// ---------------------------------------------------------------- MARK: wave5 w5-graph — §43.3 the code graph and mods

/** §43.3: a node of the graph with its number of edges ("God Nodes" of the report: the most connected). */
export type CodeGraphNode = { name: string; edges: number };
/** §43.3: an edge the report calls surprising (`from --relation--> to`); the files are repo-relative as the report wrote them. */
export type CodeGraphLink = { from: string; relation: string; to: string; confidence: string; fromFile: string | null; toFile: string | null };
/** §43.3: a community of the report (`### Community <id> - "<name>"`), largest first. */
export type CodeGraphCommunity = { id: number; name: string; nodes: number; cohesion: number | null };
/** §43.3: what `GRAPH_REPORT.md` says (graphify's report; graph.json is never read). Every list is capped, names ≤ 160 chars. */
export type CodeGraphReport = {
  /** `# Graph Report - <name>  (<date>)`. */
  name: string | null;
  date: string | null;
  /** Corpus check: source files and words read. */
  files: number | null;
  words: number | null;
  nodes: number;
  edges: number;
  communities: number;
  /** Extraction: edges found in the code / inferred / ambiguous (percent). */
  extractedPct: number | null;
  inferredPct: number | null;
  ambiguousPct: number | null;
  /** "Built from commit" (short sha), null when the report has none (no git). */
  commit: string | null;
  /** "Community Hubs (Navigation)": the first 20 distinct names; `hubCount` counts every entry. */
  hubs: string[];
  hubCount: number;
  /** The most connected nodes, ≤ 15. */
  gods: CodeGraphNode[];
  /** ≤ 10. */
  surprises: CodeGraphLink[];
  /** The largest communities, ≤ 15. */
  bigCommunities: CodeGraphCommunity[];
  /** Knowledge gaps: nodes with ≤ 1 connection, null when the report does not say. */
  isolated: number | null;
};
/** §43.3: the last `graphify update .` (this engine, this project). */
export type CodeGraphBuild = {
  running: boolean;
  /** ISO-8601 */
  startedAt: string;
  finishedAt?: string;
  ok?: boolean;
  exitCode?: number | null;
  /** Stopped after 10 minutes. */
  timedOut?: true;
  /** graphify's latest line while it runs, its result line once it ended (`[graphify watch]` removed, ≤ 200 chars). */
  line?: string;
};
/** §43.3: reply to `code_graph` / `code_graph_build`, also emitted while a build runs and when it ends. */
export type CodeGraphEvent = {
  type: "code_graph";
  id?: string;
  /** The project root: where a build runs and its `graphify-out/` goes. */
  root: string;
  /** The report shown (absolute); null when neither this worktree nor the main worktree has one. */
  reportPath: string | null;
  /** The report is the main worktree's (this linked worktree has none of its own). */
  shared?: true;
  /** The report file's modification time (ISO-8601). */
  builtAt: string | null;
  report: CodeGraphReport | null;
  /** The report exists but could not be read (`unreadable`) or is over 8 MiB (`too_large`). */
  reportError?: "unreadable" | "too_large";
  /** HEAD of the project (short sha); null outside git / without a commit. */
  head: string | null;
  /** Commits HEAD has that the report's commit has not (`git rev-list --count <commit>..HEAD`); null when unknown. */
  behind: number | null;
  /** graph.html beside the report, when it exists (the client opens it in the default browser). */
  htmlPath: string | null;
  /** The graphify program found (`~/.local/bin/graphify`, else PATH); null: not installed. */
  graphify: string | null;
  /** `graphify-out/` is ignored by git in the project (a build never lands in a review); null outside git. */
  outIgnored: boolean | null;
  build: CodeGraphBuild | null;
};
/** §43.3: a Claude Code mod of the user (a plugin folder with `.claude-plugin/plugin.json`), read only. */
export type UserMod = {
  name: string;
  description: string;
  version?: string;
  /** The mod's folder (absolute). */
  path: string;
  /** `dev`: `<config>/dev-mods/<session id>/<name>` (loaded only by the session that made it); `plugin_dirs`: named in `CLAUDE_CODE_PLUGIN_DIRS`. */
  source: "dev" | "plugin_dirs";
  /** The session that made a `dev` mod. */
  sessionId?: string;
  /** The running session reported it among its plugins. */
  loaded: boolean;
  /** It has a hooks file (`hooks/hooks.json`: hook modules or hooks). */
  hasHooks: boolean;
};

// ---------------------------------------------------------------- MARK: wave6 w6-statusline — §44.2 the user's status line

/** §44.2: the settings file the `statusLine` that runs comes from (`user` = `<config>/settings.json`). */
export type StatusLineSource = "user" | "project" | "local" | "managed";

/**
 * §44.2: the last run failed — `timeout` (stopped after the limit), `exit` (a non-zero exit; `exitCode`), `spawn` (the
 * shell did not start). `message`: the first line of its stderr, else the reason; `at`: ISO-8601. The lines stay the
 * last good run's.
 */
export type StatusLineError = { code: "timeout" | "exit" | "spawn"; message: string; at: string; exitCode?: number | null };

/**
 * §44.2: a `statusLine` the project's own settings define: where, the command, its sha256 (what the user allows, per
 * project: `settings.allowedProjectStatusLine`), and whether it runs.
 */
export type StatusLineProject = { path: string; command: string; sha256: string; allowed: boolean };

/**
 * §44.2: what the user's Claude Code status line shows — the reply to `status_line`, and sent (no id) whenever it
 * changes. `lines`: the command's output as printed (ANSI escapes and OSC 8 links kept; the clients draw them), [] when
 * nothing runs or it printed nothing. `updatedAt`: when the engine got these lines (null before the first run).
 */
export type StatusLineEvent = {
  type: "status_line";
  id?: string;
  lines: string[];
  updatedAt: string | null;
  /** `settings.showStatusLine` is not false. */
  enabled: boolean;
  /** A `statusLine` command is configured and allowed (it runs while a project is open and the line is on screen). */
  configured: boolean;
  /** Where it comes from: the settings file's kind and path, and the command as configured (absent when not configured). */
  source?: StatusLineSource;
  path?: string;
  command?: string;
  /** `statusLine.padding`: blank columns on each side (0–20; default 0). */
  padding?: number;
  /** The last run failed (absent after a good one). */
  error?: StatusLineError;
  /** The project's settings define a `statusLine` (absent when they do not). */
  project?: StatusLineProject;
  /**
   * Why nothing runs: `disable_all_hooks` — a settings file (or "my hooks off") says `disableAllHooks: true`; `managed_policy`
   * — the organization's managed settings cannot be read (fail closed) or allow only their own status line.
   */
  disabled?: "disable_all_hooks" | "managed_policy";
};

// ---------------------------------------------------------------- MARK: code-browser — §47 browsing the project
// Types only (docs/PROTOCOL.md §47).

/**
 * §47: reply to `project_file` — the worktree file split into lines (`\r?\n`, the last empty one dropped). `lines` is
 * empty when `isBinary`; `truncated` when only its first 2 MB / 20 000 lines are sent. `size`: the file's bytes.
 */
export type ProjectFileEvent = { type: "project_file"; id?: string; path: string; lines: string[]; isBinary: boolean; truncated: boolean; size: number; edit?: ProjectFileEdit };
/**
 * §83: whether the file can be edited in the app (absent: an engine before §83). `version` names the bytes on disk;
 * `text` (asked with `text: true`) is the whole file with its own line endings, without its byte order mark.
 */
export type ProjectFileEdit = { version: string; text?: string } | { blocked: EditBlock };
/** §83: why a file is read-only here. `too_large`: over §47's limits; `read_only`: the user may not write it (or its folder). */
export type EditBlock = "binary" | "too_large" | "not_utf8" | "symlink" | "read_only" | "nested_repository";
/** §83: reply to `save_file` — the file holds the text; `version` is what the next save is checked against. */
export type FileSavedEvent = { type: "file_saved"; id?: string; path: string; version: string; size: number };

/**
 * §47: one matching line — repo-relative path, 1-based line, its text (≤ 400 characters around the first match, "…" where
 * cut). `windowStart`: a line cut at its start — the 0-based UTF-16 index in the line of the text's first character after
 * its leading "…".
 */
export type ProjectSearchMatch = { path: string; line: number; text: string; windowStart?: number };

/**
 * §47: reply to `project_search` — the matches in git's order (file by file, line by line). `truncated`: there were more
 * than `limit`; `timedOut`: git was stopped after 20 s (the matches are what it found until then). `regex`: the query was
 * searched as a regular expression.
 */
export type ProjectSearchEvent = { type: "project_search"; id?: string; query: string; regex?: true; matches: ProjectSearchMatch[]; truncated: boolean; timedOut?: true };

// ---------------------------------------------------------------- MARK: file-tree — §84 the folder tree
// Types only (docs/PROTOCOL.md §84).

/** §84: one child of a folder — its name (no `/`), a folder or a file (a symlink is a file, as git lists it). */
export type DirEntry = { name: string; kind: "dir" | "file" };
/**
 * §84: reply to `list_dir` — the folder's children, folders first, then by name (natural, case-insensitive). `truncated`: only
 * the first 5 000 of `total`. `treeVersion`: the `state.files.treeVersion` the listing was read at (another one in state: ask again).
 */
export type DirEvent = { type: "dir"; id?: string; path: string; entries: DirEntry[]; truncated: boolean; total: number; treeVersion: number };
/**
 * §84 `state.files`: `treeVersion` changes whenever what the tree lists may have changed (+1; a restarted engine starts at its
 * start time in ms). Clients ask again for the folders they show when it differs from the last one they saw.
 */
export type FileTreeState = { treeVersion: number };

// ---------------------------------------------------------------- MARK: code-nav — §62 go to definition / find references
// Types only (docs/PROTOCOL.md §62).

/** §62: what a definition line declares (a component / tag / file found by its file name: `line` 1, `column` 1). */
export type DefinitionKind =
  | "class" | "interface" | "enum" | "record" | "annotation" | "object" | "type" | "module"
  | "function" | "method" | "constructor" | "field" | "property" | "variable" | "constant"
  | "component" | "tag" | "file";

/**
 * §62: one place `symbol` may be declared — repo-relative path, 1-based line and column (UTF-16 code units of the line), the
 * line without its indent (≤ 200 characters around the symbol), and a relative `score` (higher is better; only for order).
 */
export type DefinitionCandidate = { path: string; line: number; column: number; kind: DefinitionKind; preview: string; score: number; /** §65 */ container?: string };

/**
 * §62: reply to `find_definition` — candidates best first (≤ 50). `truncated`: more candidates than sent, or the word was on
 * more than 100 000 lines and only those were read; `timedOut`: the search was stopped after 10 s (what it found until then).
 */
export type DefinitionsEvent = {
  type: "definitions"; id?: string; symbol: string; candidates: DefinitionCandidate[]; truncated: boolean; timedOut?: true;
  /** MARK: lsp — §73: who answered (absent: an older engine — the search). */
  source?: NavSource;
  /** §73: source "grep" for a JS / TS / Vue file — why the language server did not answer. */
  fallback?: LspFallback;
  /** §73: the clicked name's type / signature (source "lsp"). */
  quickInfo?: LspQuickInfo;
};

/** §62: one line holding the symbol as a whole word; `kind` when that line is a definition by §62's patterns. */
export type ReferenceHit = { path: string; line: number; column: number; preview: string; kind?: DefinitionKind };

/**
 * §62: reply to `find_references` — the clicked file's lines first, then its folder's, then the rest by path, line order in a
 * file. `files`: how many files they are in. `truncated`: more than `limit`; `timedOut`: stopped after 15 s.
 */
export type ReferencesEvent = {
  type: "references"; id?: string; symbol: string; hits: ReferenceHit[]; files: number; truncated: boolean; timedOut?: true;
  /** MARK: lsp — §73 (as `DefinitionsEvent`). */
  source?: NavSource;
  fallback?: LspFallback;
};

// ---------------------------------------------------------------- MARK: lsp — §73 the language server for JS / TS / Vue
// Types only (docs/PROTOCOL.md §73).

/** §73: the language server (exact) or §62 / §65's search (approximate). */
export type NavSource = "lsp" | "grep";
/** §73.3: why a JS / TS / Vue lookup was answered by the search. */
export type LspFallback = "off" | "starting" | "timeout" | "failed" | "unavailable" | "no_result";
/** §73.3: tsserver's quickinfo of the clicked name — `display` (`function f(n: number): string`), its doc comment, its kind. */
export type LspQuickInfo = { display: string; documentation?: string; kind?: string };
/** §73.2: `state.nav.lsp` — absent while idle (not started, stopped after 10 idle minutes) or off. */
export type LspState = {
  status: "starting" | "ready" | "failed" | "unavailable";
  typescript?: { version: string; source: "project" | "bundled" };
  /** failed / unavailable: why (English). */
  error?: string;
  /** Crashes since the project opened (each restarted with backoff). */
  restarts?: number;
};
/** §73: `ready.languageServer` — the bundled server is there (its TypeScript version). */
export type LanguageServerInfo = { available: boolean; typescript?: string };

// ---------------------------------------------------------------- MARK: ide-nav — §65 the symbol index
// Types only (docs/PROTOCOL.md §65).

/**
 * §65: one declaration. `container`: the enclosing type / object / component, nested ones dotted (`Outer.Inner`; a Kotlin
 * extension function: its receiver type); `signature`: its line trimmed (a trailing `{` dropped, ≤ 200 characters);
 * `endLine`: where a container's body ends (containers only).
 */
export type NavSymbol = { name: string; kind: DefinitionKind; path: string; line: number; column: number; container?: string; signature?: string; endLine?: number };
/** §65: `depth` = how many containers of the file enclose it (0 = top level); with file order it is the outline's tree. */
export type DocumentSymbol = NavSymbol & { depth: number };
/** §65: `matches` = 0-based UTF-16 offsets into `name` of the query's characters (for highlighting). */
export type WorkspaceSymbol = NavSymbol & { matches: number[] };
/** §65: `state.nav.index` — the symbol index of the open worktree. */
export type NavIndexState = {
  status: "idle" | "building" | "ready" | "failed";
  files: number;
  symbols: number;
  /** The symbol cap (300 000) or the time budget cut the build short. */
  truncated: boolean;
  /** ISO-8601 of the last finished build, null before. */
  builtAt: string | null;
  /** While building: the files to read. */
  filesTotal?: number;
  /** The last build's duration. */
  durationMs?: number;
  /** `failed`: git's first line. */
  error?: string;
};
export type NavState = { index: NavIndexState; /** MARK: lsp — §73.2 */ lsp?: LspState };

// ---------------------------------------------------------------- MARK: diagnostics — §85 compile and lint errors
// Types only (docs/PROTOCOL.md §85).

/** §85: how bad a diagnostic is — tsserver's `suggestion` / `message` and javac's notes are `info`. */
export type DiagnosticSeverity = "error" | "warning" | "info";
/** §85: who found it — §85.9: `eslint`, the project's own ESLint. */
export type DiagnosticSource = "ts" | "javac" | "kotlinc" | "eslint";
/**
 * §85: one problem in a file. Lines and columns are 1-based, columns in UTF-16 code units (as §62 / §73); the end is
 * exclusive. A compiler that knows only the start (javac without a caret line) gives `endLine = line`, `endColumn = column`.
 */
export type Diagnostic = {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  severity: DiagnosticSeverity;
  message: string;
  /** tsserver's number as text (`"2322"`); ESLint's rule id (`"no-unused-vars"`, §85.9; absent for a parse error); absent for javac / kotlinc. */
  code?: string;
  source: DiagnosticSource;
};
/** §85.1: `ok`, or why the language server gave no answer (as §73's fallbacks). */
export type DiagnosticsStatus = "ok" | "starting" | "timeout" | "failed" | "unavailable";
/**
 * §85.1: the language server's diagnostics of one file for the text of `version` (emitted, no id); §85.9: the project's
 * ESLint answers the same request with an event of its own, `source: "eslint"` — a client keeps the marks of each source.
 */
export type DiagnosticsEvent = {
  type: "diagnostics";
  /** As the `file_diagnostics` command sent it. */
  path: string;
  version: string;
  source: "ts" | "eslint";
  status: DiagnosticsStatus;
  /** Errors first, then warnings, then info; each group in line order; ≤ 200. Empty unless `ok`. */
  diagnostics: Diagnostic[];
  /** More than 200: the rest left out. */
  truncated?: true;
  /** `failed`: why, in English. */
  error?: string;
};
/**
 * §85.9: `state.lint` — present while the open project's root has an ESLint config. ESLint runs (on `file_diagnostics`)
 * only while `allowed` and not `unavailable`.
 */
export type LintState = {
  /** The config ESLint reads, at the root (`eslint.config.mjs`, `.eslintrc.json`, `package.json`). */
  config: string;
  /** `node_modules/eslint`'s version (absent: not installed). */
  version?: string;
  /** The user allowed this project's ESLint to run (`lint_consent`). */
  allowed: boolean;
  /**
   * ESLint lints TypeScript (`.ts .tsx .mts .cts`) / Vue files: always under a flat config; under a legacy one only when it
   * names a TypeScript / Vue parser. Absent: those files get no ESLint answer (JavaScript files always do).
   */
  ts?: true;
  vue?: true;
  /** Why it cannot run (ESLint not installed in the project); absent: it can. */
  unavailable?: string;
};

/** §85.3: the build a Java / Kotlin project's compile check runs. */
export type BuildCheckTool = "gradle" | "maven";
/** §85.3: a check's state — `failed`: the build exited non-zero (its errors in `files`, else `tail` says why). */
export type BuildCheckRunState = "running" | "ok" | "failed" | "timeout" | "cancelled";
/** §85.4: one file's problems (repo-relative path), errors first then line order, ≤ 100. */
export type BuildCheckFile = { path: string; diagnostics: Diagnostic[] };
/**
 * §85.3: one compile check — the reply to `build_check` (`running`) and emitted (no id) when it ends. A client shows the
 * latest `runId` only.
 */
export type BuildCheckEvent = {
  type: "build_check";
  id?: string;
  runId: number;
  tool: BuildCheckTool;
  /** What runs, as a user would type it (`./gradlew -q --offline … compileJava compileTestJava`). */
  command: string;
  state: BuildCheckRunState;
  /** ISO-8601. */
  startedAt: string;
  finishedAt?: string;
  /** The build's exit status once it ended by itself (absent: running, timed out, cancelled). */
  exitCode?: number | null;
  files: BuildCheckFile[];
  /** Counted before the caps. */
  errors: number;
  warnings: number;
  /** More than 100 in a file or 500 in all: the rest left out. */
  truncated?: true;
  /** `failed` with no problem read from the output, `timeout`: the output's last lines (≤ 30 lines, 4 000 characters). */
  tail?: string;
};
/** §85.3: `state.buildCheck` — present while the open project has a Gradle or Maven build. */
export type BuildCheckState = {
  tool: BuildCheckTool;
  command: string;
  /** The user allowed this project's build to run (`build_check_consent`); false: `build_check` is refused `build_check_needs_consent`. */
  allowed: boolean;
  running: boolean;
  /** Why it cannot run here (the wrapper's Gradle / Maven not downloaded yet, no `mvn`); absent: it can. */
  unavailable?: string;
};
export type DocumentSymbolsEvent = { type: "document_symbols"; id?: string; path: string; language: string; symbols: DocumentSymbol[]; truncated: boolean };
export type WorkspaceSymbolsEvent = { type: "workspace_symbols"; id?: string; query: string; symbols: WorkspaceSymbol[]; truncated: boolean; index: NavIndexState };
export type SymbolPreviewEvent = {
  type: "definition_preview"; id?: string; path: string; line: number; startLine: number; lines: string[]; totalLines: number; language: string;
  /** The file was longer than §47's 2 MB / 20 000 lines (`totalLines` counts what was read). */
  truncated: boolean;
  symbol?: NavSymbol;
};
export type NavIndexEvent = { type: "nav_index"; id?: string; index: NavIndexState };

// ---------------------------------------------------------------- MARK: task-start — §63 start from a task
// Types only (docs/PROTOCOL.md §63).

/**
 * §63: reply to `task_fetch` — one GitHub issue: `id` its number as text, `body` ≤ 65 536 characters, `labels` their names.
 * Refused `bad_task_ref`, `gh_missing`, `no_remote` (a number without an `origin` to name the repository), `not_found`,
 * `task_fetch_failed:<gh's first line>`.
 */
/** §69: `name` (the folder name rule's result), `parent` (resolved), `path` (the first free `<parent>/<name>[-n]`). */
export type ProjectNameEvent = { type: "project_name"; id?: string; name: string; parent: string; path: string };
/** §69: the folder made and opened. */
export type ProjectCreatedEvent = { type: "project_created"; id?: string; path: string };
/** §69: `repo` the task's `owner/repo` (null: the text names none), `matches` the paths whose remote is it, `guess` the one to preselect. */
export type ProjectMatchesEvent = { type: "project_matches"; id?: string; repo: string | null; matches: string[]; guess: string | null };
/**
 * §74: what `url` clones — `url` credential-free as git gets it (a shorthand expanded, a browser link cut to the repository),
 * `repo` its `owner/repo` (or its name), `host` (null: a local path), `branch` one the link named (null: the default), `name`
 * the folder name (the repository's, or the one sent), `path` the first free `<parent>/<name>[-n]`, `matches` the recent
 * paths whose remote is this repository on this host (the client offers to open the first instead).
 */
export type ProjectClonePreviewEvent = { type: "project_clone_preview"; id?: string; url: string; repo: string; host: string | null; branch: string | null; name: string; parent: string; path: string; matches: string[] };
/** §74: a step of the running clone (never a reply): `percent` the whole clone's 0–100, `detail` the size and speed while receiving. */
export type ProjectCloneProgressEvent = { type: "project_clone_progress"; path: string; phase: "connecting" | "counting" | "compressing" | "receiving" | "resolving" | "checkout"; percent: number; phasePercent: number | null; detail: string | null };
/** §74: the folder cloned and opened. */
export type ProjectClonedEvent = { type: "project_cloned"; id?: string; path: string };
export type TaskFetchedEvent = { type: "task_fetched"; id?: string; task: { id: string; number: number; title: string; body: string; url: string; labels: string[] } };
/**
 * §75.2: reply to `task_read` — `title` (≤ 300), each asked field (≤ 200; "" when not found), `summary` (≤ 4 000). Refused
 * `no_project`, `bad_task_read`, `side_limit`, `cli_not_found` / `cli_not_executable`, `task_read_failed:<why>` (`timeout`,
 * `cancelled`, `no JSON in the answer`, `mcp_server_missing:<name>`, the query's error).
 */
export type TaskReadEvent = { type: "task_read"; id?: string; title: string; fields: Record<string, string>; summary: string };

// ---------------------------------------------------------------- MARK: guide — §79 the guide, §80 ask at the code, §81 conveniences
// Types only (docs/PROTOCOL.md §79–§81).

/** §79: how careful to be — nothing notable, read carefully, likely a bug / data loss / a security hole / a breaking change. */
export type GuideLevel = "routine" | "check" | "risk";
export const GUIDE_LEVELS = ["routine", "check", "risk"] as const;
/** §79 `settings.guideKnownDetail`: a known-language file gets summary, level and risks (`risks`) or no guide (`off`). */
export type GuideKnownDetail = "risks" | "off";
/** §79 `settings.uiLanguage`: the client's UI language. */
export type UiLanguage = "ko" | "en";
export type GuideRunStatus = "running" | "done" | "failed" | "cancelled";
/** §79: `auto` — started by a collection (`settings.guideAuto`); `user` — `guide_start`. */
export type GuideTrigger = "auto" | "user";

/** §79: a concrete risk of a block; `line` a new-side (B) line inside the block (absent: about the whole block). Text ≤ 200. */
export type GuideRisk = { line?: number; text: string };
/**
 * §79: a construct of the language explained for a reader who has never written it (only in a language the user does not
 * know); `line` a new-side (B) line inside the block where the term is used (absent: about the block). term ≤ 40, text ≤ 360.
 */
export type GuideSyntax = { line?: number; term: string; text: string };

/** §79: one hunk (or logical group of hunks) of a file's guide, anchored to new-side (B) lines `start` … `end`. */
export type GuideBlock = {
  start: number;
  end: number;
  level: GuideLevel;
  /** 1–2 short sentences (≤ 240): what the block does. Absent for a known-language file (§79.5). */
  does?: string;
  /** ≤ 3 */
  risks?: GuideRisk[];
  /** ≤ 5; never for a known-language file */
  syntax?: GuideSyntax[];
};

/** §79: one file's guide without its blocks (`state.gate.guide.files[]`). */
export type GuideFileHead = {
  path: string;
  /** The B content it describes (`changedFiles[].blob`): the guide is dropped once the file's blob changes. */
  blob: string;
  /** §79.6: the file's language by its extension; absent when the extension is not in the table. */
  language?: GuideLanguageId;
  /** Written as a file in a known language: summary, level and risks only. */
  known?: true;
  level: GuideLevel;
  /** 1–2 short sentences (≤ 200): what the change of this file does. */
  summary: string;
  blockCount: number;
  riskCount: number;
  syntaxCount: number;
  /** The run that wrote it. */
  guideId: string;
};

/** §79: one file's whole guide (the `guide` event, `file_diff.guide`): blocks sorted by `start`, never overlapping (≤ 40). */
export type GuideFile = GuideFileHead & { blocks: GuideBlock[] };

/** §79: one run of the guide fork. */
export type GuideRun = {
  /** `gd-` + 8 hex digits. */
  guideId: string;
  status: GuideRunStatus;
  trigger: GuideTrigger;
  /** The files this run writes, in the prompt's order. */
  paths: string[];
  /** The B the run describes (`gate.reviewEndTree` when it started). */
  endTree: string;
  /** ISO-8601 */
  startedAt: string;
  endedAt?: string;
  /** `failed`: why (English) — `interrupted`, `interrupted (ReviewGate was closed)`, `superseded`, `no_guide`, `stale`, `side_limit`, or the CLI's first line. */
  error?: string;
  costUSD?: number;
  /** Files whose patch was cut at the 3 000-line cap. */
  truncated?: string[];
};

/** §79: `state.gate.guide`. */
export type GuideState = {
  /** The latest run (running, or how the last one ended); null before the first of the round. */
  run: GuideRun | null;
  /** Files waiting for a following run (the cap left them out), in the order they go. */
  queued: string[];
  /** Eligible files (§79.1) without a fresh guide, in list order. */
  missing: string[];
  /** ≤ 3 short lines (≤ 160 each) about the latest turn's change as a whole; [] none. */
  overview: string[];
  /** The suggested reading order (review paths, each once); [] none. Files not in it follow (§79.7). */
  order: string[];
  /** Every fresh guide, in `changedFiles` order. */
  files: GuideFileHead[];
  /**
   * A run is about to start (the engine decided to — an automatic start after a collection, a continuation, a
   * `guide_start` — and reads the patches or starts the fork); absent once it is `running` or the start failed. The
   * clients treat it as a run that runs, so `missing` does not flash "해설 없는 파일 N개" first (§79.2).
   */
  starting?: true;
};

/** §79: a run started, wrote a file (`file`) or ended; also the reply to `guide_start`. Mirrored in `state.gate.guide`. */
export type GuideEvent = { type: "guide"; id?: string; run: GuideRun; file?: GuideFile };

/** §79.6: the languages of the guide — `id` on the wire, `name` in the settings, `exts` read by the engine only. */
export const GUIDE_LANGUAGES = [
  { id: "java", name: "Java", exts: ["java"] },
  { id: "kotlin", name: "Kotlin", exts: ["kt", "kts"] },
  { id: "scala", name: "Scala", exts: ["scala", "sc"] },
  { id: "groovy", name: "Groovy", exts: ["groovy", "gradle"] },
  { id: "swift", name: "Swift", exts: ["swift"] },
  { id: "objc", name: "Objective-C", exts: ["m", "mm"] },
  { id: "c", name: "C", exts: ["c", "h"] },
  { id: "cpp", name: "C++", exts: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"] },
  { id: "csharp", name: "C#", exts: ["cs"] },
  { id: "go", name: "Go", exts: ["go"] },
  { id: "rust", name: "Rust", exts: ["rs"] },
  { id: "python", name: "Python", exts: ["py", "pyi"] },
  { id: "ruby", name: "Ruby", exts: ["rb"] },
  { id: "php", name: "PHP", exts: ["php"] },
  { id: "javascript", name: "JavaScript", exts: ["js", "jsx", "mjs", "cjs"] },
  { id: "typescript", name: "TypeScript", exts: ["ts", "tsx", "mts", "cts"] },
  { id: "dart", name: "Dart", exts: ["dart"] },
  { id: "lua", name: "Lua", exts: ["lua"] },
  { id: "r", name: "R", exts: ["r"] },
  { id: "perl", name: "Perl", exts: ["pl", "pm"] },
  { id: "shell", name: "Shell", exts: ["sh", "bash", "zsh"] },
  { id: "powershell", name: "PowerShell", exts: ["ps1", "psm1"] },
  { id: "sql", name: "SQL", exts: ["sql"] },
  { id: "html", name: "HTML", exts: ["html", "htm"] },
  { id: "css", name: "CSS", exts: ["css", "scss", "sass", "less"] },
  { id: "vue", name: "Vue", exts: ["vue"] },
  { id: "jsp", name: "JSP", exts: ["jsp", "jspf", "jspx", "tag"] },
  { id: "xml", name: "XML", exts: ["xml"] },
  { id: "yaml", name: "YAML", exts: ["yml", "yaml"] },
  { id: "json", name: "JSON", exts: ["json"] },
  { id: "toml", name: "TOML", exts: ["toml"] },
  { id: "properties", name: "Properties", exts: ["properties"] },
  { id: "markdown", name: "Markdown", exts: ["md", "markdown"] },
] as const satisfies readonly { id: string; name: string; exts: readonly string[] }[];
export type GuideLanguageId = (typeof GUIDE_LANGUAGES)[number]["id"];

/** §81.1: the declaration a hunk changes (`DiffHunk.label`, review diffs). */
export type HunkLabel = {
  /** `cancelOrder`; a constructor: its type's name. */
  name: string;
  kind: DefinitionKind;
  /** The enclosing type as §65 names it (`OrderService`); absent at the top level. */
  container?: string;
  /** The declaration's line on its side. */
  line: number;
  /** `old`: labelled from the old side's symbols (a hunk that only deletes); absent: the new side (B). */
  side?: "old";
  /** The hunk adds the declaration (its line is an added line) / removes it (side `old`, its line a deleted line). */
  change?: "added" | "removed";
  /** How many other declarations the hunk's changed lines touch (absent: none). */
  more?: number;
};
/** §81.2: a hunk whose every change is whitespace, or imports only (`DiffHunk.mechanical`). */
export type HunkMechanical = "import" | "whitespace";
/** §81.2: `changedFiles[].mechanical` — generated (§34.7), whitespace only, or imports (and whitespace) only. */
export type FileMechanical = "import" | "whitespace" | "generated";
