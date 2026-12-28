import { createHash, randomUUID } from "node:crypto";
import { FileIndex, IGNORED_LIST_BUDGET_MS, LIST_FILES_MAX, mentionToken, walkIgnored } from "./files/fileIndex.js";
import { FileTree, LIST_DIR_GIT_TIMEOUT_MS, parseTreeListing, treeDirPath } from "./files/tree.js"; // MARK: file-tree (§84)
import { loadAttachment, prepareAttachments, storeAttachments, type PreparedImage } from "./session/attachments.js";
import { STATIC_MODELS, toModelOptions, validateEffort, validateModel } from "./session/models.js";
import {
  checkpointRefs,
  checkpointViews,
  filesPlan,
  indexOfTurn,
  loadCheckpoints,
  newRecord,
  referencedRecordIds,
  removeCheckpoints,
  renameCheckpoints,
  saveCheckpoints,
  type CheckpointFile,
  type CheckpointRecord,
  type ForkPoint,
} from "./review/checkpoints.js";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { branches as listBranches, createBranch, defaultBranch, remoteDefaultBranch, switchBranch, worktreeStatus } from "./git/branches.js";
import { GitCheckpoint, initRepository, LfsMissingError, openCheckpoint, OpenSupersededError } from "./git/checkpoint.js";
import { commit as gitCommit, gitIdentity, push as gitPush, stagePaths } from "./git/commit.js";
import { CommandRefused, refusalFields } from "./errors.js";
import { getGitPath, NotARepositoryError, registerShadowRepo, setGitPath } from "./git/exec.js";
import { FolderTooLargeError, hasShadowRepo, markShadowRepo, prepareShadowRepo, scanShadowFolder, shadowBaseline } from "./git/shadow.js";
import { findGitCandidates, looksUnsafeForGitInit } from "./git/repo.js";
import {
  addWorktree,
  branchExists,
  canonicalPath,
  commonDir,
  gitDir as resolveGitDir,
  isValidBranchName,
  linkedGitDir,
  listWorktrees,
  managedWorktreeRoot,
  pruneWorktrees,
  removeWorktree,
  slugify,
  worktreeDirty,
  type GitWorktree,
} from "./git/worktrees.js";
import { createPlatform, type Platform } from "./platform/index.js";
import { DirtyScanner, mapLimit } from "./git/dirtyScan.js"; // MARK: wave4 w4-install (daily-08)
import { CodeGraph, findGraphify } from "./board/codeGraph.js"; // MARK: wave5 w5-graph (§43.3)
import { listUserMods, settingsPluginDirs } from "./board/mods.js"; // MARK: wave5 w5-graph (§43.3)
import { locateToolchain, type Toolchain } from "./platform/toolchain.js";
import { createPR, parseRemoteURL } from "./pr/create.js";
import { fetchTask, parseTaskRef, type FetchedTask } from "./pr/task.js"; // MARK: task-start (§63)
import { createProjectFolder, freeProjectPath, matchProjects, projectSlug, removeEmptyFolder, resolveProjectParent } from "./git/newProject.js"; // §69
import { CloneError, clonedAlready, cloneFolderName, parseCloneSource, redactCredentials, startClone, type CloneRun, type CloneSource } from "./git/cloneProject.js"; // §74
import { DEFAULT_GH_HOST, PRStore, type ResolvedGH } from "./pr/store.js";
import type {
  ActivityKind,
  AttachmentEvent,
  AttachmentRef,
  EffortLevel,
  FilesEvent,
  DirEvent, // MARK: file-tree (§84)
  ModelOption,
  RewindMode,
  RewoundEvent,
  HeadInfo,
  HeadMove,
  LocalSettingsChange,
  NestedChange,
  SendAttachment,
  Budget,
  BudgetUsage,
  CommittedEvent,
  EngineCommand,
  EngineEvent,
  ErrorDetails,
  ErrorScope,
  FileDiffEvent,
  HistoryDiffEvent,
  ReviewHistoryEntry,
  ReviewHistoryEvent,
  AgentNode,
  FullFileContentEvent,
  HudState,
  ToolOutputEvent,
  ExtensionPlugin,
  MemoryFile,
  SessionExtensions,
  LogLevel,
  McpAddConfig,
  McpScope,
  McpServerInfo,
  McpStatusEvent,
  PermissionMode,
  PermissionRequest,
  PermissionRulesEvent,
  SideAnchor,
  PRCreatedEvent,
  ProjectClonePreviewEvent,
  ReadyEvent,
  RefreshScope,
  ReplyEvent,
  ReplyFor,
  ReviewState,
  SessionMeta,
  Settings,
  ToolchainState,
  TranscriptItem,
  TurnUsage,
  WorkbenchInfo,
  ExternalTurn,
  PeerInboundMode,
  PeerMessage,
  PeerSessionInfo,
  // MARK: wave4d w4d-plan (§42.1)
  PendingPlan,
  PlanInto,
  PlanSourceState,
  PlanVsActual,
  ReviewFirstState, // §64
} from "./protocol.js";
import { isPeerInboundMode, isPermissionMode, MAX_PLAN_BYTES, PLAN_INTO, PROTOCOL_VERSION } from "./protocol.js";
import { ReviewGate, errorMessage, truncateDiff } from "./review/gate.js";
import { suggestOthersMessage } from "./review/commitMessage.js"; // MARK: git-sync (§68.5)
import { rangeRefPrefix, sinceOf, withReviewTotals, withTurnCounts } from "./review/ranges.js"; // wave2 engine-review
import type { DiffSince, RejectTarget } from "./protocol.js"; // §66
import type { ChatExportEvent, ResponseTextEvent, ThinkingState, TodoItem } from "./protocol.js"; // §70.3, §70.4, §71.2
import type { HooksListEvent, OutputStylesEvent, PluginAction, PluginResultEvent, PluginsListEvent, PluginsReloadedEvent } from "./protocol.js"; // §72.1–§72.3
import { parseMarketplaces, parsePluginList, pluginActionTimeoutMs, pluginRunArgs, pluginRunOutcome, reloadCounts } from "./session/pluginCli.js"; // §72.3
import { hookEntriesOf } from "./session/hooksList.js"; // §72.3
import { safeReadOrNull } from "./util/safeRead.js"; // §72.3
import { listHooks } from "./session/hooksList.js"; // §72.1
import { canonicalStyle, listOutputStyles, outputStyleSetIn } from "./session/outputStyles.js"; // §72.2
import { managedSettingsDir } from "./statusline/managed.js"; // §72.2
import { chatExportText, exportFileName, nthResponse, writeExport } from "./session/exportChat.js"; // §70.3
import { appendCapped, completeRound, entryTreeRefs, historyView, loadHistory, saveHistory } from "./review/history.js";
import { parseUnifiedDiff } from "./diff/parse.js";
import { withFileMeta } from "./diff/fileMeta.js"; // MARK: wave4b w4b-files
import { markMechanical } from "./diff/hunkClass.js"; // §81.2
import { markLabels } from "./diff/hunkLabels.js"; // §81.1
import { buildTurnSummary, parsePlanSteps, type PlanStep, type ToolCallInfo } from "./review/summary.js";
import { acquireLock, isPidAlive, readLock, releaseLock, type LockOwner } from "./review/lock.js";
import { findConcurrentClaude } from "./review/concurrent.js";
import { isModsPath, LOCAL_SETTINGS, localSettingsChange, localSettingsDigest, type LocalSettingsDigest } from "./git/mods.js";
import { nestedChanges, worktreeHeads } from "./review/nested.js";
import { clearReview, loadCapabilities, loadReview, loadSessionState, refNamespace, refPrefix, saveCapabilities, saveReview, saveSession, siblingWorktreeMode, staleWorktreeNamespaces, type PersistedReview } from "./review/persist.js";
import { NEW_CHAT_TITLE, SessionIndex, sessionTitle } from "./review/sessions.js";
import { TRANSCRIPT_RESTORE_ROWS, type TranscriptStore } from "./review/transcript.js";
// MARK: wave4 w4-history — §38.3
import { historyWhy, readTranscriptRows, readTranscriptWindow, searchTranscriptFile, summaryRow, TRANSCRIPT_PAGE_MAX, TRANSCRIPT_PAGE_ROWS, TRANSCRIPT_SEARCH_HITS, TRANSCRIPT_SEARCH_MAX_QUERY } from "./review/transcriptHistory.js";
import { ClaudeSession, claudeLaunchProblem, USER_SKIPPED_MESSAGE, type ClaudeSessionLike, type ClaudeSessionOptions } from "./session/claude.js";
import { codeOfErrorText } from "./session/apiErrors.js";
import { cliSessionExists, cliSessionFile, cliSessionGone, codeOfStartFailure, START_FAILURE_MESSAGES, type StartFailureCode } from "./session/cliRecords.js";
import { rememberKeys, type ReadOnlyContext } from "./session/bashClass.js";
import { isExploreCall, markExplore } from "./session/explore.js"; // MARK: wave4b w4b-tabs (§39.2)
import { autoAllowReason, EDIT_TOOLS_MATCHER } from "./session/hooks.js";
import { reviewFirstContext, reviewFirstFixable, reviewFirstMode, reviewFirstPromptDecision, reviewFirstWaiting, type ReviewFirstHold } from "./session/reviewFirst.js"; // §64
import { readOnlyContext, scopeNoticeMessage } from "./session/reviewScope.js";
import { skillAllowedTools, slashCommandName } from "./session/skillTools.js"; // MARK: r2-skills-side (§33.5, M20)
import { classifyRules, loadPermissionRules, matchesToolPattern, mcpToolName, rememberable, sessionUserRules, userRuleAllows, type LoadedRules, type UserRules } from "./session/permissionRules.js";
import { parseTaskRead, taskReadPrompt, taskReadRequest, TASK_READ_SYSTEM, TASK_READ_TIMEOUT_MS } from "./side/taskRead.js"; // §75.2
import type { TaskReadEvent } from "./protocol.js";
import { clearRememberedAllows, forgetRememberedAllows, loadRememberedAllows, readAllowsFile, saveRememberedAllows } from "./session/allowsStore.js";
import { sendMessageKey } from "./session/peerSend.js"; // MARK: r2-peers (§33.2)
import type { SessionEvent, ToolFileEntry } from "./session/events.js";
import type { GitCommandResult } from "./session/events.js"; // MARK: r1-git (§46)
import { namedTools, originOf, type ToolWindow } from "./session/provenance.js";
import { ToolOutputStore } from "./session/toolOutput.js";
import { AgentTracker, STOP_AGENT_TIMEOUT_MS } from "./session/agents.js";
import { realpathLenient, repoRelativeInside, samePath, toNativeAbs, toRepoRelative } from "./platform/paths.js";
import { exec } from "./util/exec.js";
import { anchorLineText, buildSidePrompt, PROMOTE_PROVENANCE, summarizeInput, type AnchorData } from "./side/context.js";
import type { SideQueryOptions } from "./side/sideQuery.js";
import { SideThreads, type ForkSource, type SideQueryLike } from "./side/threads.js";
import { loadMcpPrefs, mcpAddArgs, mcpRemoveArgs, sdkMcpConfig, toServerInfo, validateMcpConfig, validateMcpName, validateMcpScope, validateServerRef, type RawMcpStatus } from "./mcp/mcp.js";
import { resolveClaudeExecutable } from "./session/claude.js";
import { claudeConfigDir, claudeMdStatus, discoverHooks, pluginIdFromPath, pluginList, resolveDisabledPlugins } from "./session/extensions.js";
import { acceptedPaths, blockedReason, buildState, canRequestChanges, canRequestChangesWithText, canSend, changesBlocker, createBlocker, gatePhase, switchBlocker, type EngineSlices } from "./state.js";
import type { RejectAllResultEvent, RewoundKeptEvent, WorkbenchCreateResultEvent, WorkbenchRemoveResultEvent } from "./protocol.js"; // MARK: wave2 check-engine (§35.2, §35.11)
import type { BranchChanges, CreateBranchResultEvent, LeftChanges, TaskStartCheckEvent } from "./protocol.js"; // §82
import type { TranscriptPageEvent, TranscriptRestoreEvent, TranscriptSearchEvent, TranscriptSearchMatch } from "./protocol.js"; // MARK: wave4 w4-history (§38.3)
import { errorRow } from "./review/errorRow.js"; // MARK: wave2 check-engine (§35.3)
// MARK: wave4c w4c-trust (§41.2)
import type { AutoAcceptedFile, AutoAcceptRule, AutoAcceptRules } from "./protocol.js";
import { anyAutoAcceptRule, normalizeAutoAcceptRules, planAutoAccept } from "./review/trust.js";
import { loadAutoAcceptRules, saveAutoAcceptRules } from "./review/trustStore.js";
import { lastTestOf } from "./review/tests.js";

import { ENGINE_VERSION } from "./version.js";
// MARK: git-sync — §68
import { aheadBehind, fastForward, fetchRemotes, gitErrorLine, gitOperation, mergeBase, mergeUpstream, pullOverlap, rebaseOnto, remoteList, upstreamOf, type FetchRun, type Upstream } from "./git/remoteSync.js";
import { nulSplit } from "./git/exec.js";
import { MAX_OTHER_CHANGES, otherChanges, otherSpecs } from "./git/otherChanges.js";
import type { CommitOthersEvent, FetchedEvent, OtherChange, PulledEvent } from "./protocol.js";
// MARK: wave2 engine-why
import type { FileSavedEvent, FileWhy, LiveChangesEvent } from "./protocol.js";
import type { ChangedFile } from "./git/checkpoint.js";
import type { AnnotateArgs, ScheduledRejectOutcome, SummaryPaths } from "./review/gate.js";
import type { TurnDelta } from "./review/turnDelta.js"; // MARK: wave3 check-engine (§37.3)
import { annotateDetail } from "./review/detail.js";
// MARK: wave4c w4c-review — §41.3 review leftovers
import { readFile } from "node:fs/promises";
import type { FileImageEvent, FileLinesEvent } from "./protocol.js";
import { fileLinesOf, historyFileLines, ignoreWhitespacePatch, imageMediaType, imageSide, perChatOf, prHeadContent, searchTranscriptMany } from "./review/reviewLeftovers.js";
import { liveChangesEvent, liveFileList, liveKey, LiveView } from "./review/live.js";
import { fileWhy, isFileWhy } from "./review/why.js";
// MARK: wave3 engine-agents
import { agentReportFromRows, reportRowFields, withoutReports } from "./session/agentReport.js";
import type { AgentReportEvent } from "./protocol.js";
// MARK: wave3 engine-session
import { toCommandInfos } from "./session/commands.js";
import { localHookSources, notAppliedLocalSettings } from "./session/localSettings.js";
import { settingSourcesOf } from "./session/extensions.js";
import { initStallLimit, loadStartHistory, noteStartDuration, saveStartHistory, WaitingOn } from "./session/startWatch.js";
import { cliInfo, defaultCliVersionsDir, listCliVersions, noteCliVersion, parseCliVersion, verifiedCliVersions } from "./session/cliVersion.js";
import type { CliSessionsEvent, CliVersionsEvent } from "./protocol.js";
import { listSessions } from "@anthropic-ai/claude-agent-sdk";
import { registryHasSession, resumableCliSessions, runningCliSessions, type ListSessionsFn } from "./review/cliSessions.js";
import { peerAtAddress, peerAtAddressSync, selfPeer } from "./review/cliSessions.js"; // MARK: wave4d w4d-peers; r2-peers
// MARK: wave3 engine-flow
import { RUNNING_TURN_ROWS, runningTurnBlock, runningTurnFromRows } from "./side/runningTurn.js";
import { normalizeSideAnchor } from "./side/context.js";
// MARK: wave4b w4b-side — §40.3
import { deleteSession as sdkDeleteSession, renameSession as sdkRenameSession } from "@anthropic-ai/claude-agent-sdk";
import { sideWebMode, sideWebRuleAllows } from "./side/sideQuery.js";
import { copySideThreads } from "./side/threads.js";
import type { CommitDraftEvent, PRAiDraftEvent, WorkbenchDoneEvent, WorkbenchPreviewEvent, WorkbenchSetup, WorkbenchStep } from "./protocol.js";
import { doneWorkbenches, mergedPR, type MergedPR } from "./git/workbenchDone.js"; // §75.3
import type { BtwAnswerEvent, InterruptedEvent } from "./protocol.js";
import type { ShellResult, ShellRunInfo } from "./protocol.js"; // §67.2
import { findAddedDir, validateAddDir, withAddedDir } from "./session/addedDirs.js"; // §67.1
import { cleanShellOutput, shellCommandOf, shellContext, SHELL_FILES_MAX, SHELL_OUTPUT_CHARS, SHELL_OUTPUT_MS, SHELL_TIMEOUT_MS, withPendingShell } from "./session/shellRun.js"; // §67.2
import { BTW_SYSTEM, BTW_TIMEOUT_MS, BtwHistory, btwForkPrompt, MAX_BTW_QUESTION } from "./side/btw.js"; // §56.1
import type { CommitHunksEvent, CommitSplitDraftEvent, CommittedSeriesEvent, HistoryCommit, SeriesCommit } from "./protocol.js"; // §53
import { COMMIT_SPLIT_LINES, COMMIT_SPLIT_SYSTEM, commitSplitPrompt, hunkLines, parseCommitSplit, validateSplit } from "./review/commitSplit.js";
import { headHunks, splitContent, type HeadFile } from "./git/commitHunks.js"; // §53
import { commitOnHead, indexToHead, SeriesCommitError, worktreeBlob, writeBlob, type SeriesBlob } from "./git/series.js";
import type { AutoTurnInfo, BackgroundTask, TaskBackgroundEvent, TaskOutputEvent } from "./protocol.js"; // §52
import { autoTurnPrompt, readTail } from "./session/background.js";
import { cutPatch, findPRTemplate, parsePRAiDraft, PR_AI_DIFF_LINES, PR_AI_DRAFT_SYSTEM, prAiDraftPrompt } from "./review/prAiDraft.js";
import { isAbsolute } from "node:path";
import { PreReviewRunner } from "./review/prereview.js";
import { GuideRunner, guideSettings } from "./review/guide.js"; // MARK: guide (§79)
import { copyFiles, copyLog, copyPatternsFor, fetchRef, filesToCopy, firstLogLine, matchingFiles, PREVIEW_MAX_ENTRIES, refExists, remoteNames, runSetupCommand, siblingPath, splitRemoteRef, type SetupRun } from "./git/workbenchSetup.js";
import { remoteBranches, type BranchSwitchBlocker } from "./git/branches.js";
import { applyAndDrop, changedPaths, checkRestore, dropLeftStash, isCommitName, LEFT_FILES_CONCURRENCY, leftOnMessage, leftOnName, leftStashes, MAX_CHANGE_PATHS, MAX_LEFT_PATHS, MAX_ORPHANED_LEFT, StashError, stashFiles, stashPaths, switchTo } from "./git/leftChanges.js"; // §82
import { matchesIgnore } from "./git/ignore.js"; // §82
import { taskStartCheck } from "./git/taskStartCheck.js"; // §82.3
import { runGit } from "./git/exec.js";
import { projectFileLines, readProjectBytes, searchProject } from "./files/browse.js"; // MARK: code-browser (§47)
import { clearSaveTemps, diskVersion, projectFileEdit, saveProjectFile } from "./files/edit.js"; // §83
import { findDefinition, findReferences } from "./files/navigate.js"; // MARK: code-nav (§62)
import { gitFiles, SymbolIndex } from "./files/symbolIndex.js"; // MARK: ide-nav (§65)
import { findBundle, type LspBundle } from "./lsp/locate.js"; // MARK: lsp (§73)
import { LSP_FILE, LSP_FILE_MAX_BYTES, LspService, type LspTiming } from "./lsp/service.js";
import { DiagnosticsQueue } from "./lsp/diagnostics.js"; // MARK: diagnostics (§85.1)
import { BuildCheck } from "./buildcheck/check.js"; // MARK: build-check (§85.3)
import { Lint } from "./lint/eslint.js"; // MARK: lint (§85.9)
import { definitionPreview } from "./files/symbols.js";
import { cleanCommitDraft, COMMIT_DRAFT_DIFF_LINES, COMMIT_DRAFT_SUBJECTS, COMMIT_DRAFT_SYSTEM, commitDraftPrompt, renderCommitTemplate } from "./review/commitDraft.js";
import { roundPatch } from "./review/roundPatch.js";
// MARK: wave4 w4-longwork
import type { RateLimitWindow } from "./protocol.js";
import type { HudActivity } from "./protocol.js"; // MARK: wave7 w7-state (§45.2)
import { budgetChangeNote, budgetNumbers, isLongWorkNotice, rateLimitChanges, upsertRateLimit, type BudgetNumbers } from "./session/longWork.js";
// MARK: wave4b w4b-bigturn
import type { DiskSpace, HistoryCleanupEvent, SaveWhat } from "./protocol.js";
import { diskChanged, readDiskSpace, SaveHealth } from "./review/storage.js";
import { largeFileBytes, setLargeFileLimit } from "./git/largeFiles.js";
import { applyCleanup, cleanupKeep, planCleanup } from "./review/cleanup.js";
// MARK: wave4b w4b-follow — §39.4
import { dropIncoming, moveRefusal, moveTarget, readIncoming, waitForExit, writeHandoff, type ChatHandoff } from "./review/chatMove.js";
// MARK: wave4d w4d-plan — §42.1
import { applyTaskTool, displayPlanPath, messageSteps, planCandidates, planFilesNamed, planStepBriefs, planView, readPlanFile, requestScope, resolvePlanPath, taskItemsAsTodos, todoWriteItems, todoWriteSteps, type TaskItem } from "./review/planSources.js";
import { implementPlanText, takePlanHandoff, writePlanHandoff, type PlanHandoff } from "./review/planHandoff.js";
import { takeTaskHandoff, taskText, writeTaskHandoff, type TaskHandoff } from "./review/taskHandoff.js";
import { sessionTranscriptPath } from "./review/sessions.js";
import { turnRefs } from "./review/persist.js";
import type { ChatMoveBaseline } from "./protocol.js";
import { autoModeUnavailableNotice, isAutoModeNotice } from "./session/autoMode.js"; // MARK: wave4b w4b-auto (§39.5); notice: wave6 w6-terminal (§44.1)
// MARK: wave4c w4c-commit — §41.1
import type { CommitFormatEvent, GHReadiness, PRCreateMeta, PRDraftEvent } from "./protocol.js";
import { branchIssue, COMMIT_FORMAT_SUBJECTS, learnCommitFormat, PR_DRAFT_COMMITS, prDraftFrom, type LearnedCommitFormat } from "./review/commitFormat.js";
import { prMetaValues } from "./pr/create.js";
import { addModelCosts } from "./session/modelCost.js"; // MARK: wave4d w4d-agents2 (§42.4)
import { agentHistoryFromRows } from "./session/agentHistoryRows.js"; // MARK: wave4d w4d-agents2 (§42.4)
import type { ModelCost } from "./protocol.js"; // MARK: wave4d w4d-agents2 (§42.4)
// MARK: wave4d w4d-config — §42.3
import { McpFileIndex, mcpOriginOf } from "./mcp/mcpOrigin.js";
import { inheritedMcpFiles, inheritedMcpServers, knownMcpNames, mainCheckoutOf, rejectedMcpjsonServers, terminalMcpConfig, type InheritedMcpServer } from "./mcp/mcpInherit.js";
import { applyMcpToggle, loadRepoToggles, loadWorktreeToggles, mcpOffBy, mcpOffNames, repoTogglesStamp, saveRepoToggle, saveWorktreeToggles, type McpToggles } from "./mcp/mcpScopes.js";
import { claudeJsonPath, folderTrusted } from "./session/localSettings.js";
import { describeMemoryFile, instructionTarget, projectInstructionFiles, readInstruction, subagentList, writeInstruction } from "./instructions/claudeMd.js";
import type { ClaudeMdEvent, McpToggleScope, SubagentInfo } from "./protocol.js";
// MARK: wave5 w5-model — §43.4 auto model
import { autoModelPolicy, decideAutoModel, modelFamily, pickFamilyModel, type AutoModelInput } from "./session/autoModel.js";
import type { AutoModelChoice, AutoModelCount, ModelFamily } from "./protocol.js";
// MARK: wave5 w5-brain — §43.2
import { autoMemoryDir, SubBrain, type BrainCaller } from "./brain/subBrain.js";
import type { BrainEvent, BrainMemoryEvent } from "./protocol.js";
// MARK: wave6 w6-statusline — §44.2
import { StatusLine, statusShell } from "./statusline/runner.js";
import { processStatusTeeProbe, type StatusTeeProbe } from "./session/statusTeeProbe.js";
import { resolveStatusLine, type StatusLineResolution } from "./statusline/settings.js";
import { readManagedPolicy, type ManagedPolicy } from "./statusline/managed.js";
import { ContextWindows } from "./statusline/contextWindows.js";
import { gitWorktreeName, lastTranscriptUsage, modelDisplayName, modelTakesEffort, repoOfRemote, thinkingAlwaysOn, type StatusLineSnapshot } from "./statusline/input.js";
// MARK: terminal-chat (§57)
import { HookServer, RETIRED_REASON } from "./session/hookServer.js";
import { TerminalSession, type PromptAnswer } from "./session/terminalSession.js";
import { replyQuestion } from "./session/replyQuestion.js";
import { HOOK_TOKEN_ENV, hookSettings, type HookSettingsOptions, hooksDisabled, isCliSessionId, MIN_TERMINAL_CLI, statusLineTeeCommandWindows, terminalArgv, terminalEnv, WINDOWS_STATUS_TEE_MAX, windowsPowerShell } from "./session/terminalSpec.js";
import { defaultScratchDirs } from "./session/reviewScope.js";
import { compareVersions } from "./platform/toolchain.js";
import type { ClientCapabilities, SessionKind, TerminalElsewhere, TerminalRequestQueued, TerminalSpecEvent } from "./protocol.js";
export { ENGINE_VERSION };
export { CommandRefused } from "./errors.js";

export type EngineOptions = {
  /** default createPlatform(process.platform) */
  platform?: Platform;
  /** Base env for every child process (PATH from the client); `hello.env` is merged over it. */
  env?: Record<string, string>;
  log?: (level: LogLevel, msg: string) => void;
  /** Test seam (FakeClaudeSession). */
  sessionFactory?: (opts: ClaudeSessionOptions) => ClaudeSessionLike;
  /** Test seam for `hud.turnStartedAt`. */
  now?: () => number;
  /** Identity written into `reviewgate.lock` (default `process.pid` / `os.hostname()`). */
  lockOwner?: Partial<Pick<LockOwner, "pid" | "host">>;
  /** Backoff before the automatic session restart (default 2000 ms; test seam). */
  autoRestartDelayMs?: number;
  /** Test seam: stands in for a side-question CLI process (§21). */
  sideQueryFactory?: (opts: SideQueryOptions) => SideQueryLike;
  /** MCP status poll interval while a session is alive (default 10 000 ms; 0 = off; §22). */
  mcpPollMs?: number;
  /** §36.5: how often the plugin files are looked at while a session is alive (default 5 000 ms; 0 = off). */
  pluginSyncMs?: number;
  /** Test seam: runs `claude <args>` (mcp add / remove) instead of the real CLI. */
  runClaude?: (args: string[], cwd: string) => Promise<{ status: number | null; stdout: string; stderr: string }>;
  /** How long `interrupt` waits for the turn to end and its changes to be collected before it replies (default 15 000 ms; §28). */
  interruptWaitMs?: number;
  /** Sweep2 a.5: how long a reject stays undoable (`state.gate.rejectUndo`; default `REJECT_UNDO_MS`, 10 s; test seam). */
  rejectUndoMs?: number;
  /** §67.2: a `!` command is stopped after this long (default `SHELL_TIMEOUT_MS`; test seam). */
  shellTimeoutMs?: number;
  /** M30 (§3): how long after a failed collection the engine retries it once by itself (default 2000 ms; 0 = never; test seam). */
  collectRetryMs?: number;
  /** r2-chats-cards M33 — §9.1: how long the chat switched away from keeps its idle CLI (default 5 min; 0 = stop it at once). */
  parkIdleMs?: number;
  // MARK: wave3 engine-session
  /** §36.7: how long the session stays idle after an extensions fallback before the engine retries once (default 5000 ms; 0 = never; test seam). */
  extensionsAutoRetryMs?: number;
  /** §36.8: the app-wide data folder (`cli-versions.json`); default `REVIEWGATE_DATA_DIR`, else `~/.reviewgate` (§20). */
  dataDir?: string;
  /** §36.8: the native installer's versions folder (default `~/.local/share/claude/versions`; test seam). */
  cliVersionsDir?: string;
  /** §36.9: stands in for the SDK's `listSessions` (test seam). */
  listCliSessions?: ListSessionsFn;
  // MARK: wave4b w4b-side
  /** §40.3: stand in for the SDK's `deleteSession` / `renameSession` of side sessions (test seam). */
  sideSessionFiles?: { delete(sessionId: string, dir: string): Promise<void>; rename(sessionId: string, title: string, dir: string): Promise<void> };
  // MARK: wave5 w5-graph
  /** §43.3: the graphify program (null: not installed); default `~/.local/bin/graphify`, else PATH (test seam). */
  graphifyPath?: string | null;
  /** §43.3: limit of a `code_graph_build` run (default 10 minutes; test seam). */
  graphBuildTimeoutMs?: number;
  /** MARK: build-check — §85.3: limit of a `build_check` run (default 180 s; test seam). */
  buildCheckTimeoutMs?: number;
  /** §85.3: how long a run's end waits after its exit / kill (default 2 s; test seam). */
  buildCheckGraceMs?: number;
  /** MARK: lint — §85.9: ESLint's pause per path and limit of a run (default 600 ms, 30 s; test seam). */
  lintTiming?: { debounceMs?: number; timeoutMs?: number };
  // MARK: wave6 w6-statusline
  /** §44.2: the managed settings tier (default: read from this machine's managed sources; test seam). */
  managedPolicy?: () => ManagedPolicy;
  /** §44.2: the status line's debounce, refresh and limit (test seam); wave7 (§45.2): its least interval between runs. */
  statusLineTiming?: { debounceMs?: number; maxWaitMs?: number; recheckMs?: number; timeoutMs?: number; minIntervalMs?: number };
  /** MARK: r2-peers — §52.1: how long a turn Claude starts itself waits for the gate (a collection, its retry; default 60 000 ms; test seam). */
  autoTurnWaitMs?: number;
  /** §57: how long a terminal chat's prompt waits for the gate (the collection in flight; default 100 000 ms, under the hook's 120 s). */
  terminalPromptWaitMs?: number;
  /** §57.10: how many background terminals a window keeps (default `MAX_BACKGROUND_TERMINALS`; test seam). */
  maxBackgroundTerminals?: number;
  /** §57.13: whether this machine's PowerShell runs the Windows statusLine tee (default: one probe per process; test seam). */
  statusTeeProbe?: StatusTeeProbe;
  /** §75.2: how long a `task_read` query may run (default `TASK_READ_TIMEOUT_MS`, 120 s; test seam). */
  taskReadTimeoutMs?: number;
  // MARK: lsp
  /** §73.4: the language server's bundle folder (Windows: `resources/lsp`); default `REVIEWGATE_LSP_DIR`, `lsp/` next to the engine file, the dev workspace. */
  lspDir?: string;
  /** §73: the language server's time budgets, idle and backoff (test seam). */
  lspTiming?: LspTiming;
};

/** §57.10: the engine's own cap of background terminals per window (the Mac app ends the least recently shown past 4). */
export const MAX_BACKGROUND_TERMINALS = 8;

/** MARK: terminal-chat — §57: default of `EngineOptions.terminalPromptWaitMs` (the UserPromptSubmit hook gives up at 120 s). */
export const TERMINAL_PROMPT_WAIT_MS = 100_000;
/**
 * §57.1: what the TUI does itself in a terminal chat — refused `terminal_chat` (and `side_promote {as: "message"}`).
 * `restart_session` too: stopping the session would retire the live terminal's token and leave it silently disconnected;
 * the app restarts the chat's PTY instead (a new spec, the conversation resumed).
 */
const TERMINAL_REFUSED: ReadonlySet<string> = new Set([
  "restart_session", "send", "steer", "steer_take_back", "btw_ask", "interrupt", "permission_response", "set_permission_mode",
  "set_model", "plan_response", "plan_follow", "rewind", "compact", "peer_accept", "task_stop", "task_background", "stop_agent",
  "retry_extensions", "mcp_reconnect", "mcp_toggle",
]);

/**
 * §59: what needs a real git repository — refused `not_a_git_repo` while the open folder is tracked without git
 * (`state.project.vcs == "shadow"`); `plan_response {into: "workbench"}` too.
 */
const SHADOW_REFUSED: ReadonlySet<string> = new Set([
  "branches", "switch_branch", "create_branch", "restore_left_changes", "drop_left_changes",
  "workbench_list", "workbench_create", "workbench_preview", "workbench_remove", "workbench_prune", "workbench_done_scan", "chat_move",
  "commit", "commit_hunks", "commit_series", "commit_draft", "commit_split_draft", "commit_format", "push",
  "git_fetch", "git_pull", "commit_others", // MARK: git-sync (§68)
  "pr_list", "pr_open", "pr_select_file", "pr_add_draft", "pr_remove_draft", "pr_submit", "pr_reply", "pr_reload_comments",
  "pr_comment", "pr_file_lines", "pr_create", "pr_draft", "pr_ai_draft",
]);

/** MARK: git-sync — §68.4: an automatic `git_fetch` runs at most this often (any fetch attempt counts). */
const AUTO_FETCH_INTERVAL_MS = 5 * 60_000;

/** §68.2: `pull_would_overwrite:<the first five>` with every path the pull would replace. */
/** Sweep 2 d.2: a rebase / merge stopped on conflicts in `paths` and was undone — nothing changed. */
function pullConflictRefusal(operation: "rebase" | "merge", paths: readonly string[]): CommandRefused {
  return new CommandRefused(`pull_conflict:${operation}`, { code: "pull_conflict", paths: [...paths] });
}

function pullOverwriteRefusal(paths: readonly string[]): CommandRefused {
  return new CommandRefused(`pull_would_overwrite:${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ", …" : ""}`, { code: "pull_would_overwrite", paths: [...paths] });
}

/** §57.15: how long "Allow and follow" waits for the EnterWorktree it allowed. */
const TERMINAL_FOLLOW_ARM_MS = 120_000;

/** §57.10–57.15: a Stage 2 terminal feature the client must run itself (`terminalFeature`). */
type TerminalFeature = "background" | "permissionBridge" | "statusLine" | "worktreeMove" | "requestChanges";

/** §57.4: how long past its own deadline a terminal prompt's adoption may hold the queue (it never settled: logged, dropped). */
const TERMINAL_ADOPT_GRACE_MS = 10_000;

/** §57.4: a terminal prompt that came while the previous one was still being adopted, and waited past its budget. */
const TERMINAL_PROMPT_QUEUED_REASON = "ReviewGate is still starting the review of your previous prompt. Send this one again in a moment.";

/** §57.4: what a terminal prompt the gate cannot take is blocked with (the TUI shows it; the user sends it again). */
function terminalBlockedReason(code: string): string {
  if (code === "collecting" || code === "reverting") return "ReviewGate is still collecting the last turn's changes. Send the prompt again in a moment.";
  if (code === "running" || code === "awaiting_permission" || code === "external_turn") return "ReviewGate still has a turn running. Send the prompt again once it ended.";
  if (code === "git_init_needed") return "ReviewGate needs this folder to be a git repository before it can review a turn.";
  return `ReviewGate cannot start a review now (${code}). Send the prompt again in a moment.`;
}

/** Default of `EngineOptions.interruptWaitMs`. */
export const INTERRUPT_WAIT_MS = 15_000;
/** The remote ReviewGate pushes a new branch to (`git push -u origin`, git/commit.ts) — the only one a new branch tracks (§82.3). */
const PUSH_REMOTE = "origin";
/** Sweep2 a.5: default of `EngineOptions.rejectUndoMs` — a reject stays undoable this long. */
export const REJECT_UNDO_MS = 10_000;
/** Default of `EngineOptions.parkIdleMs` (§9.1): one idle CLI besides the live one, for five minutes at most. */
export const PARK_IDLE_MS = 5 * 60_000;
/** §9.1: what a parked CLI may say and still be taken back (none of it is work); anything else ends it. */
const PARKED_QUIET_EVENTS: ReadonlySet<string> = new Set(["rate_limit_info", "extensions_info", "models_info", "commands_info", "agents_info", "output_style_info"]);
/** §31: a restored review saved longer ago than this is stale (`state.gate.stale.reasons` "old"). */
export const STALE_REVIEW_MS = 12 * 60 * 60 * 1000;
/** `context_warning` threshold (§27). */
export const CONTEXT_WARNING_PERCENT = 80;
/** At most this many `send.mentions` (§23). */
export const MAX_MENTIONS = 20;
/** Longest `compact.focus` (§27). */
export const MAX_COMPACT_FOCUS = 2000;
/** Suffix of the chat a conversation rewind left behind (§26). */
export const REWOUND_TITLE_SUFFIX = " (되돌리기 전)";
/** MARK: terminal-continue — §57.9: the title of a terminal chat that carries a chat's conversation on. */
export const CONTINUED_TITLE_SUFFIX = " (터미널)";

/** What `send` takes besides the text (§23, §24, §27). */
type SendOptions = { mentions?: { path: string; kind: "file" | "dir" }[]; images?: PreparedImage[]; command?: boolean; /** MARK: wave5 w5-model — §43.4: this message's own model (null = the CLI's default). */ model?: string | null };
/** What a turn handed to the session (kept for the init-timeout resend, §16). */
type TurnMessage = { text: string; checkpointTree: string | undefined; images?: { mediaType: SendAttachment["mediaType"]; dataBase64: string }[] };

export const MCP_POLL_MS = 10_000;
/** §36.5: the plugin files (`installed_plugins.json`, the settings with `enabledPlugins`) are looked at this often. */
export const PLUGIN_SYNC_MS = 5_000;
const MCP_CALL_TIMEOUT_MS = 8000;
// MARK: wave4d w4d-config — §42.3: after `mcp_auth` the polls reconnect a server still needing a login, this long, this far apart.
export const MCP_AUTH_WAIT_MS = 10 * 60_000;
export const MCP_AUTH_RETRY_MS = 20_000;

export const AUTO_RESTART_DELAY_MS = 2000;
/** M30 (§3): a failed collection is retried once by itself after this long (`EngineOptions.collectRetryMs`). */
export const COLLECT_RETRY_MS = 2000;
/** `settings.extensionsInitTimeoutMs` default (§16); §36.7: the floor of the stall limit. */
export const EXTENSIONS_INIT_TIMEOUT_MS = 20_000;
/** MARK: wave3 engine-session — §36.7: idle time after an extensions fallback before the one automatic retry. */
export const EXTENSIONS_AUTO_RETRY_MS = 5000;
/** MARK: wave3 engine-session — §36.9: a CLI conversation id as `cli_session_import` takes it (the CLI's are uuids). */
const CLI_SESSION_ID_RE = /^[A-Za-z0-9-]{1,128}$/;
/** Banner (scope session) when Claude Code tried to act without a request and the guard blocked it (§18). */
export const UNPROMPTED_NOTICE = "Claude가 요청 없이 작업을 시도해 차단했어요. (Claude Code continued on its own without a request; its changes were blocked and nothing was modified.)";
// MARK: wave4d w4d-peers — §42.2: the session's `--name` (the CLI keeps 64 code points of a peer name) and the least of the
// chat's title worth adding after `ReviewGate · <project>`.
const PEER_NAME_MAX = 64;
const PEER_NAME_TOPIC_MIN = 8;

export const DEFAULT_SETTINGS: Settings = {
  // §54: no change budget unless the client sends one (0 = no limit on that count).
  budget: { maxFiles: 0, maxLines: 0, hardMultiplier: 2.0 },
  ignorePatterns: [],
  autoAllowTools: [],
  loadUserSettings: true,
  systemPromptAppend: "",
  ghHost: "github.com",
  commitPushByDefault: false,
  commitTrailer: "",
  autoAllowReadOnlyBash: true,
  bashAllowPatterns: [],
  // MARK: guide — §79: a guide after each collection, no known language, a known one gets risks, English.
  guideAuto: true,
  guideKnownLanguages: [],
  guideKnownDetail: "risks",
  uiLanguage: "en",
};

/** §79.2: a guide's file / overview / order lines reach the review file at most this often (a run's start and end at once). */
const GUIDE_PERSIST_MS = 1000;

const ZERO_USAGE: BudgetUsage = { files: 0, lines: 0, denied: false };

/** Edit tools never get a queued request answered for them (§33): they only reach a card for a path outside the review. */
const EDIT_TOOL_NAME_RE = new RegExp(`^(${EDIT_TOOLS_MATCHER})$`);

function initialHud(): HudState {
  return {
    contextTokens: 0,
    contextWindow: null,
    sessionCostUSD: 0,
    turnCount: 0,
    lastTurnMs: 0,
    activity: { kind: "idle" },
    subagentDepth: 0,
    agents: [],
    turnStartedAt: null,
    sideCostUSD: 0,
    turnFiles: 0,
    waitingOnAgents: null, // MARK: wave3 engine-agents (§36.4)
  };
}

/** `task_progress` / `tool_progress` reach the snapshot at most this often (≤ 4/s); lifecycle changes go out at once. */
const AGENT_PROGRESS_MS = 250;
/**
 * MARK: wave7 w7-state — §45.2: the HUD's churn (the activity line, subagent steps, the usage windows) reaches the clients
 * in at most one snapshot per this many ms — the first at once, the rest trailing (nothing is lost). Prompts, errors,
 * the turn's end and command replies are not held.
 */
export const STATE_CHURN_GAP_MS = 100;

/** Tool calls remembered for `turn_summary.files[].why` / `commands`. */
const MAX_TOOL_CALLS = 2000;

/** The edit tools (hooks.ts `EDIT_TOOLS_MATCHER`): their `file` is what they change. */
const EDIT_TOOL_RE = /^(Edit|Write|MultiEdit|NotebookEdit)$/;

function zeroUsage(): TurnUsage {
  return { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 };
}

type Pending = { resolve: (ev: ReplyEvent) => void; reject: (e: Error) => void };

/** `TranscriptItem` without the fields `record()` fills in (distributive over the union). */
type TranscriptRow = TranscriptItem extends infer T ? (T extends TranscriptItem ? Omit<T, "at" | "turn"> : never) : never;

/**
 * The single business-logic core (docs/PROTOCOL.md v2): command dispatch, session lifecycle,
 * review gate, HUD accounting, branches, PR browsing. State is derived by `buildState` and emitted
 * as one coalesced `state` snapshot per macrotask; commands with an `id` get exactly one reply.
 */
export class ReviewEngine {
  private readonly platform: Platform;
  private readonly baseEnv: Record<string, string>;
  private readonly logFn: (level: LogLevel, msg: string) => void;
  private readonly sessionFactory: (opts: ClaudeSessionOptions) => ClaudeSessionLike;
  private readonly now: () => number;

  private settings: Settings = { ...DEFAULT_SETTINGS, budget: { ...DEFAULT_SETTINGS.budget }, bashAllowPatterns: [] };
  private clientEnv: Record<string, string> = {};
  /** §57.17: what the client said it can do in `hello`. */
  private clientCaps: ClientCapabilities = {};
  private toolchain: ToolchainState = { claude: null, gh: null, git: null, claudeVersion: null, ghVersion: null };
  private toolchainPromise: Promise<Toolchain> | null = null;
  private toolchainPath: string | null = null;

  private project: EngineSlices["project"] = null;
  // MARK: wave5 w5-brain — §43.2: the repository's auto memory (read only); a watched folder's changes go out as `brain`.
  private readonly subBrain = new SubBrain({ now: () => this.now(), onChange: (ev) => this.emit(ev) });
  private gitInit: EngineSlices["gitInit"] = null;
  /** §59: the open folder is tracked without git — its hidden repository, registered for every git call of the folder. */
  private shadow: { gitDir: string; release: () => void } | null = null;
  private session: ClaudeSessionLike | null = null;
  private sessionState: EngineSlices["session"] = emptySession();
  // MARK: terminal-chat (§57)
  /** The hook server of the terminal chats (created at the first `terminal_spec`, closed with the engine). */
  private hookServer: HookServer | null = null;
  private readonly terminalPromptWaitMs: number;
  private readonly statusTeeProbe: StatusTeeProbe;
  private readonly maxBackgroundTerminals: number;
  private readonly taskReadTimeoutMs: number; // §75.2
  /** §57.15: "Allow and follow" on a bridged EnterWorktree — the chat's next main-agent EnterWorktree before `until` is followed. */
  private terminalFollowArm: { chatId: string; until: number } | null = null;
  /** §57.10: terminal chats of this window whose Claude Code keeps running while another chat is current (by chat id). */
  private readonly backgroundTerminals = new Map<string, TerminalSession>();
  /** §57.14: a terminal chat's staged Request changes whose terminal ended (a switch, a cap) — staged again when it is live. */
  private readonly keptRequests = new Map<string, TerminalRequestQueued>();
  /** §57.4: the terminal prompts being adopted, one after another (settles once every one queued so far is done). */
  private terminalAdopting: Promise<void> | null = null;
  /** `permission_response { remember: true }` keys (docs/M16-FRICTION.md §2); shared live with the Claude session's hooks. */
  private readonly rememberedAllows = new Set<string>();
  /** Release-2 review (§33.7): when each remembered key joined the set, and the newest clear of the repository's file applied. */
  private readonly allowsKeyAt = new Map<string, number>();
  private allowsClearSeen = 0;
  /** `<gitdir>/reviewgate/capabilities.json` of the open project, applied until a fresh `session_info` arrives. */
  private cachedCapabilities: EngineSlices["session"]["capabilities"] = null;
  private readonly gate = new ReviewGate();
  private readonly pr: PRStore;
  private budgetUsage: BudgetUsage = { ...ZERO_USAGE };
  private hud: HudState = initialHud();
  // MARK: wave4 w4-longwork
  /** §38.2: the subscription's usage windows (account-wide: a new chat keeps them) → `state.hud.rateLimits`. */
  private rateLimits: RateLimitWindow[] = [];
  // MARK: wave4b w4b-bigturn — §39.1
  /** Saves failing now (review, history, checkpoints, transcript) → `state.storage.saveFailed`. */
  private saveHealth = new SaveHealth();
  /** Free space of the project's volume → `state.storage.disk` (read at open, every minute, after a failed save). */
  private disk: DiskSpace | null = null;
  private diskTimer: ReturnType<typeof setInterval> | null = null;
  private diskReading = false;
  /** daily-18: the budget the client's `systemPromptAppend` was rendered with (set with it). */
  private promptBudget: BudgetNumbers | null = null;
  /** daily-18: the budget the running session's Claude was last told about (its system prompt, then each note). */
  private toldBudget: BudgetNumbers | null = null;
  private branches: EngineSlices["branches"] = { list: [], isWorktreeDirty: false };
  /** MARK: git-sync — §68: this engine's fetch / pull (`lastAttemptMs` throttles the automatic fetch; not sent). */
  private syncFlags = { fetching: false, pulling: false, lastFetchAt: null as string | null, lastFetchError: null as string | null };
  private lastFetchAttemptMs = Number.NEGATIVE_INFINITY;
  private fetchInFlight: Promise<FetchRun> | null = null;
  private lastError: string | null = null;
  /** Number of `fail` calls so far (lets a caller tell whether a step it awaited emitted an error). */
  private failCount = 0;
  private turn = 0;
  private workbenches: EngineSlices["workbenches"] = emptyWorkbenches();
  // MARK: wave4 w4-install
  /** daily-08: the workbench dirty (●) checks — four at a time, the last answer shown while a new one runs. */
  private readonly dirtyScan = new DirtyScanner();
  private lockConflict: EngineSlices["lockConflict"] = null;
  private commitSlice: EngineSlices["commit"] = emptyCommit();
  /** The worktree gitdir whose `reviewgate.lock` we hold. */
  private lockedGitDir: string | null = null;
  private readonly lockOwner: LockOwner;
  /** The open whose first git call is running (`openCheckpoint`): a newer open / switch / close aborts it. */
  private openAbort: AbortController | null = null;
  /** §74: the `git clone` running for `project_clone` (one at a time); `project_clone_cancel` stops it. */
  private cloneRun: CloneRun | null = null;
  /** `git rev-parse --git-dir` of the open worktree: home of the review / session / transcript files. */
  private projectGitDir: string | null = null;
  /** Serializes the review-file writes; each write captures the gate at call time. */
  private persistChain: Promise<void> = Promise.resolve();
  private pinned: { start: string | null; end: string | null } = { start: null, end: null };
  /** `<gitdir>/reviewgate/history.json`, oldest first (docs/PROTOCOL.md §14). */
  private history: ReviewHistoryEntry[] = [];
  /** The round-tree refs last pinned by `persistReview` (skip the git calls when unchanged). */
  private pinnedRoundKey = "";
  private transcript: TranscriptStore | null = null;
  /** `<gitdir>/reviewgate/sessions/` (docs/M15-POLISH.md); null without a gitdir. */
  private sessions: SessionIndex | null = null;
  /** The session the engine runs (or starts) — `state.sessions.currentId`. */
  private currentSessionId: string | null = null;
  private openTabIds: string[] = [];
  /** Ids the CLI reported (`session_info` / `turn_end`) in this process: resumable even with 0 turns. */
  private readonly confirmedSessionIds = new Set<string>();
  /** Set by a failed resume: the next `restart_session` starts a brand-new session instead. */
  private fallbackFresh = false;
  /** Assistant text of the running turn (text_delta accumulated; stored once at turn_end). */
  private turnText = "";
  /** `turnText` was written outside any request (an unprompted turn, §18). */
  private turnTextUnprompted = false;
  /** The unprompted-turn notice was shown for the current episode (reset at its end and at the next send; §18). */
  private unpromptedNoticed = false;
  /** §64: calls the review-first rule denied, and the turn they were denied in (its row once per turn). */
  private reviewFirstBlocked: { turn: number; count: number } | null = null;
  /** §64: the turn whose Request changes went to Claude at a terminal Stop (§57.14) — it may edit for the rest of it. */
  private reviewFirstRequestTurn: number | null = null;
  /** §64: the turn the user allowed with "이번 턴만 허용" (`review_first_allow_turn`) — over when it ends. */
  private reviewFirstAllowTurn: number | null = null;
  /** What the running turn handed to `sessionUser` (message + snapshot A), for the init-timeout resend (§16). */
  private turnSent: TurnMessage | null = null;
  /**
   * §52.1: how many `send` / `request_changes` / `peer_accept` passed their check and prepare their turn (before
   * `gate.running`): a turn Claude starts meanwhile joins it. A count, so overlapping ones never clear each other's.
   */
  private turnPreparing = 0;
  /** The CLI produced something for the running turn (session_info, text, a tool call…): it did receive the message. */
  private turnSawOutput = false;
  /** Set by an init-timeout fallback while the turn's message never reached a working CLI: re-sent once after the restart. */
  private resendAfterRestart: TurnMessage | null = null;
  /** Bash outputs longer than the preview, for `tool_output` (bounded; this engine's lifetime only). */
  private readonly toolOutputs = new ToolOutputStore();
  /** Tool calls of the session (bounded): rationale / Bash command / outcome for `turn_summary` (§15). */
  private readonly toolCalls = new Map<string, ToolCallInfo>();
  /** Bash tool_use ids of the running turn, in order. */
  private turnCommandIds: string[] = [];
  /**
   * §31: what the running turn's own events said about its files — edit tools by their `file` (a call whose result was
   * an error dropped), Bash by the post-Bash `tool_files`. The attribution of a turn that ends without the session's
   * `turn_end` (`restart_session` mid-turn, a chat that moved); otherwise the session's `toolFiles` are used.
   */
  private readonly turnFiles = new Map<string, ToolFileEntry>();
  /** Edit tool_use id → its file, for dropping a failed call from `turnFiles`. */
  private readonly turnEditCalls = new Map<string, string>();
  /** Edit calls of `turnEditCalls` without a result: they may wait on a card and have changed nothing (§8). */
  private readonly turnOpenEdits = new Set<string>();
  /** Sweep2 c.1: the user stopped the running turn (`interrupt`, deny & stop): its failing calls are `stoppedBy: "user"`. */
  private turnStoppedByUser = false;
  /** §31: HEAD / branch when the running turn started (compared after its collection → `head_moved`). */
  private turnHead: HeadInfo | null = null;
  /** MARK: r1-git — §46: the HEAD moves Claude's git commands made in the running turn (the session's `git_result`), in order. */
  private turnGitMoves: { from: HeadInfo; to: HeadInfo; foreign: boolean; ownCommits: string[] }[] = [];
  /** §32: hashes of `.claude/settings.local.json` when the running turn started (→ `local_settings_changed`). */
  private turnLocalSettings: LocalSettingsDigest | null = null;
  /** §32: HEADs of the linked worktrees inside the project when the running turn started (→ `nested_changes`). */
  private turnNestedHeads = new Map<string, { head: string | null; branch: string | null }>();
  /** The plan approved in this session (`plan_response{approve:true}`): `turn_summary.plan` maps it to the changed files. */
  private approvedPlan: { path: string | null; plan: string } | null = null;
  /** Set when the CLI did not initialize with user settings in time: sessions of this project start without them (§16). */
  private extensionsFallback: SessionExtensions["fallback"] = null;
  /** What the current session start applied + what the CLI reported since (→ `state.session.extensions`). */
  private ext: {
    loadUser: boolean;
    /** MARK: wave3 engine-session — §36.6: `settingSources` has "local". */
    loadLocal?: boolean;
    disabledIds: string[];
    unresolved: string[];
    hooksDisabled: boolean;
    plugins: { name: string; path: string | null; version?: string }[] | null;
    memoryFiles: MemoryFile[] | null;
    mcpServers: { name: string; status: string }[] | null;
  } | null = null;
  /** Plans already proposed in the running turn (`path:<file>` / `plan:<sha1>`); dedupes ExitPlanMode vs turn_end. */
  private readonly proposedPlanKeys = new Set<string>();
  // MARK: wave4d w4d-plan — §42.1
  /** The open chat's plan sources (its first request, the plan files it named, Claude's to-do list); null until read from its rows. */
  private chatPlan: ChatPlanMemory | null = null;
  /** A plan another worktree handed here (`plan_response{into:"workbench"}`): implemented in a fresh chat once the session runs. */
  private receivedPlan: PlanHandoff | null = null;
  /** §49: a task handed to this worktree (`workbench_create {task}` in another window), sent once the session runs. */
  private receivedTask: TaskHandoff | null = null;
  /** Plan files `plan_follow` can choose from (read when the project opens and after every turn). */
  private planCandidateList: string[] = [];
  /**
   * MARK: wave6 w6-terminal — §44.1: the chat is in plan mode because Claude entered it (EnterPlanMode): the project's
   * stored mode and a new chat's mode stay the user's (`userMode`). Cleared by every mode the user or the engine sets.
   */
  private planByClaude = false;
  /**
   * The `resume` id the current session was started with and whether it produced a `session_info`; §30: whether the CLI
   * answered initialize (`ready`, which decides a resume's success) and how it refused the start (`failure`).
   */
  private sessionStart: { resume: string | null; gotInfo: boolean; ready?: boolean; failure?: StartFailureCode; failureDetail?: string } = { resume: null, gotInfo: false };
  /** §30: the chat whose `--session-id` start was refused as "already in use" and resumed once since (no second retry). */
  private inUseResumed: string | null = null;
  /** §30: the next `restart_session` resumes this id, whatever else it would pick (the in-use recovery). */
  private forceResumeId: string | null = null;
  /** §30: what the new chat of a failed resume says once it is current (`resume_not_found` / `resume_failed`). */
  private resumeNotice: { code: StartFailureCode; sessionId: string; detail?: string } | null = null;
  /**
   * MARK: wave2 check-engine — §35.4: while a chat the CLI could not resume (`resumeFailed`) is open as a record, the id
   * its fresh CLI was started with; the first turn from there makes it a new chat (`adoptRecordOnly`).
   */
  private recordOnlyNext: string | null = null;
  private autoRestartsThisTurn = 0;
  private autoRestartTimer: NodeJS.Timeout | null = null;
  private readonly autoRestartDelayMs: number;
  /** M30 (§3): the one automatic retry of a failed collection (`collectRetried`: it was scheduled for this turn already). */
  private collectRetryTimer: NodeJS.Timeout | null = null;
  private collectRetried = false;
  private readonly collectRetryMs: number;

  private seq = 0;
  private lastState: ReviewState | null = null;
  private stateTimer: NodeJS.Immediate | null = null;
  /** Subagents of the session → `hud.agents` / `hud.subagentDepth` (docs/PROTOCOL.md §13). */
  private readonly agents: AgentTracker = new AgentTracker(() => this.now(), (abs) => this.repoRelative(abs));
  private agentTimer: NodeJS.Timeout | null = null;
  private lastAgentEmit = 0;
  // MARK: wave7 w7-state — §45.2
  /** The trailing snapshot of HUD churn (`touchChurn`), and when churn last went out (Date.now ms). */
  private churnTimer: NodeJS.Timeout | null = null;
  private lastChurnAt = 0;
  /** What the agent fields of the HUD last were (`agentsChanged` touches only when they differ). */
  private agentsKey = "";
  private listeners = new Set<(ev: EngineEvent) => void>();
  private readonly pending = new Map<string, Pending>();
  private readonly lanes: Record<Lane, Promise<void>> = { main: Promise.resolve(), pr: Promise.resolve(), side: Promise.resolve(), sidectl: Promise.resolve(), mcp: Promise.resolve(), query: Promise.resolve(), live: Promise.resolve(), workbench: Promise.resolve(), search: Promise.resolve(), tree: Promise.resolve(), nav: Promise.resolve(), diag: Promise.resolve(), build: Promise.resolve(), lint: Promise.resolve(), steer: Promise.resolve(), btw: Promise.resolve(), remote: Promise.resolve(), plugin: Promise.resolve() };
  /** Side threads of the current chat (§21). */
  private readonly side: SideThreads;
  /** §56.1: the current chat's /btw exchanges (in memory: the CLI keeps none for an SDK session). */
  private readonly btwHistory = new BtwHistory();
  /** Chain uuid of the main session's last completed turn: where a side question forks while a turn runs (§21). */
  private lastForkPoint: { sessionId: string; uuid: string } | null = null;
  // ---- MCP (§22)
  private readonly mcpPollMs: number;
  private readonly runClaudeFn: EngineOptions["runClaude"];
  private mcpTimer: NodeJS.Timeout | null = null;
  // MARK: composer — §36.5: a plugin installed or switched since the CLI started (another session's /plugin)
  private readonly pluginSyncMs: number;
  private pluginTimer: NodeJS.Timeout | null = null;
  /** The plugin files as the live session last loaded them (null: not looked at yet). */
  private pluginStamp: string | null = null;
  private pluginReloading = false;
  private mcpPolling: Promise<McpStatusEvent | null> | null = null;
  private mcpLast: McpServerInfo[] = [];
  private mcpLastJson = "";
  /** `mcp_toggle {enabled:false}` names of this project (`<gitdir>/reviewgate/mcp.json`), re-applied at every session start. */
  private readonly mcpDisabled = new Set<string>();
  /** `mcp_add {scope:"session"}` servers of the open project, re-applied when a new session starts. */
  private readonly mcpSessionServers = new Map<string, McpAddConfig>();
  /** §42.3: the servers of the `.mcp.json` files above the main checkout a worktree outside it would lose (mcpInherit.ts). */
  private mcpInherited = new Map<string, InheritedMcpServer>();
  /** A project / user server was added or removed since the session started: it applies at the next session start. */
  private mcpRestartRequired = false;
  private readonly mcpAuthNotified = new Set<string>();
  /** The persisted toggles / session servers were applied to the running session. */
  private mcpApplied = false;
  // MARK: wave4d w4d-config — §42.3
  /** This worktree's choices (`worktreeOff` is `mcpDisabled`) and the repository's (every worktree). */
  private readonly mcpToggles: McpToggles = { worktreeOff: this.mcpDisabled, worktreeOn: new Set(), repoOff: new Set() };
  /** The repository file's stamp when it was last read: a poll re-reads it when it changed. */
  private mcpRepoStamp: string | null = null;
  /** `mcp_auth` names → until when the polls reconnect them while they still need a login, and their last try. */
  private readonly mcpAuthWaiting = new Map<string, { until: number; lastTry: number }>();
  private readonly mcpFiles = new McpFileIndex();
  /** `initializationResult().agents` of the running session, with their files. */
  private cliAgents: SubagentInfo[] | null = null;
  /** §72.2: each CLI's output style and the styles it offers (`initializationResult()`, then `output_style_set`). */
  private readonly outputStyleOf = new WeakMap<ClaudeSessionLike, { current: string; available: string[] }>();
  private disposing: Promise<void> | null = null;
  private closed = false;
  // ---- §23–28
  private readonly interruptWaitMs: number;
  /** Sweep2 a.5: `rejectUndoMs` and the timer that ends the current reject undo. */
  private readonly rejectUndoMs: number;
  private rejectUndoTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly shellTimeoutMs: number; // §67.2
  private readonly autoTurnWaitMs: number; // MARK: r2-peers (§52.1)
  /** r2-chats-cards M33 — §9.1: the chat switched away from, its CLI idle and kept (at most one besides the live one). */
  private parked: ParkedSession | null = null;
  private readonly parkIdleMs: number;
  /** §9.1: parked CLIs on their way out, by chat — a new CLI on the same conversation waits until its process is gone. */
  private readonly parkedGoing = new Map<string, Promise<void>>();
  /** `list_files` index of the open project (invalidated at turn end, refresh, rewind, branch switch). */
  private fileIndex: FileIndex | null = null;
  /** MARK: file-tree — §84: the folder tree's listing of the open project (dropped where `fileIndex` is). */
  private fileTree: FileTree | null = null;
  /**
   * §84 `state.files.treeVersion`: +1 whenever what the tree lists may have changed (any project). Starts at the engine's start
   * time (ms), so a restarted engine's value is another one than the last engine's.
   */
  private treeVersion: number;
  /** MARK: ide-nav — §65: the open project's symbol index (built on first use; refreshed where `fileIndex` is invalidated). */
  private symbolIndex: SymbolIndex | null = null;
  /** MARK: lsp — §73: the open project's language server for JS / TS / Vue (started on first use). */
  private lsp: LspService | null = null;
  /** MARK: diagnostics — §85.1: the `file_diagnostics` requests waiting for the language server. */
  private readonly diagnostics = new DiagnosticsQueue({
    check: (rel, text) => {
      const lsp = this.lsp;
      return lsp ? lsp.diagnostics(rel, text) : Promise.resolve({ status: "failed" as const, error: "no project" });
    },
    emit: (ev) => this.emit(ev),
  });
  private lspBundleFound: LspBundle | null | undefined;
  private readonly lspDir: string | undefined;
  private readonly lspTiming: LspTiming | undefined;
  /** Turn checkpoints of the current chat (`<gitdir>/reviewgate/checkpoints/<chatId>.json`, §26). */
  private checkpoints: CheckpointFile = { version: 1, records: [] };
  /** The record of the running turn (null between turns). */
  private turnRecord: CheckpointRecord | null = null;
  /** The CLI's `supportedModels()` (kept across sessions of this engine). */
  private models: ModelOption[] | null = null;
  /** The project's `set_model` choice (persisted in `reviewgate-session.json`); undefined fields = the settings apply. */
  private modelChoice: { model?: string | null; effort?: EffortLevel | null } = {};
  /** `context_warning` went out for the current crossing of 80 %. */
  private contextWarned = false;
  // MARK: wave5 w5-model — §43.4 auto model
  /** The model each live session was last set to (its start options, `set_model`, a turn's pick); null = the CLI's default. */
  private readonly liveModels = new WeakMap<ClaudeSessionLike, string | null>();
  /** The next message implements a plan just approved (§42.1's follow-ups). */
  private planImplementNext = false;
  /** What happened since the last message that makes the next one a retry. */
  private autoRetry: "failed" | "rewound" | "rejected" | null = null;
  /** The model the running turn was given (its `turn_end` / `turn_summary` carry it). */
  private turnAutoModel: AutoModelChoice | null = null;
  // ---- §29 peer messages
  /** Held / delivering peer messages of the live session, in arrival order. */
  private readonly peerInbox = new Map<string, PeerMessage>();
  /** The project's `peer_set` (persisted in `reviewgate-session.json`); undefined = `settings.peerInbound`. */
  private peerChoice: PeerInboundMode | undefined;
  /** A turn the CLI runs that is not ours (`state.session.externalTurn`). */
  private externalTurn: ExternalTurn | null = null;
  /** MARK: composer — §50.2: messages put into the running turn that Claude has not read yet (their rows wait for it). */
  private steering: { id: string; text: string; mentions?: string[]; turn: number; sent: string }[] = [];
  /**
   * §28: what was put into a turn whose CLI was ended for not answering a plain Stop (`steer_withdrawn {resend}`), as sent
   * (oldest first): it goes to the resumed CLI in front of this chat's next message.
   */
  private steerResend: string[] = [];
  /** The running review turn is accepted peer messages. */
  private peerTurn: { messageIds: string[]; fromNames: string[] } | null = null;
  /** The unprompted turn running now delivered a peer message: a card says it, not the §18 banner. */
  private externalPeerEpisode = false;
  // ---- §52 background work
  /** Session events held while a turn Claude started is being taken (snapshot A first); replayed in order after it. */
  private adoptQueue: { source: ClaudeSessionLike; ev: SessionEvent }[] | null = null;
  /** A background task was live when the last turn was collected (or after): the next turn keeps A (§52.1). */
  private bgCarry = false;
  /** §67.2: the `!` command running now; `dropped`: its chat or project went away before it ended (no row). */
  private shellRun: { info: ShellRunInfo; stop: () => void; cancelled: boolean; dropped: boolean; done: Promise<void> } | null = null;
  /** §67.2: this chat's `!` results that go to Claude with the next message (oldest first). */
  private shellPending: ShellResult[] = [];
  /** The collection of the turn that ended last (a turn Claude starts right after it waits for it). */
  private collection: Promise<void> | null = null;
  /** An automatic `peer_accept` (mode auto) is queued on the main lane. */
  private peerAutoQueued = false;
  /** Held messages whose release failed once: `auto` leaves them to the user (no retry loop). */
  private readonly peerReleaseFailed = new Set<string>();
  // ---- §33 permission requests
  /** §33.4 notices already reported this turn (`code|tool|path|branch`). */
  private readonly scopeNoticed = new Set<string>();
  /** §33.5: the user's Claude Code rules the current session applies (read at session start, live with `applyUserAllowRules`). */
  private userRules: UserRules = { allow: [], block: [] };
  /** §33.1: requests the engine answered itself this turn (remember / a new pattern); a late `permission_response` to one is a no-op. */
  private readonly autoAnswered = new Set<string>();
  // MARK: wave4b w4b-follow — §39.4
  /** Worktree roots (canonical) a chat created with a worktree command this engine saw run: chat id → roots. */
  private readonly createdWorktrees = new Map<string, Set<string>>();
  /** "허용하고 따라가기": the worktree command's tool_use id → where to move once it ran, and what to send there. */
  private readonly followAfterTool = new Map<string, { path: string | null; followUp: string | null }>();
  /** The handoff `loadSessions` took for the chat it made current: its baseline, notice and follow-up once the project is open. */
  private receivedMove: { meta: SessionMeta; handoff: ChatHandoff } | null = null;
  /**
   * A worktree command's card (tool_use id) → whether its path was a worktree already when the card came (then it created
   * nothing), and every worktree there was then (the one the command adds is the new one, whatever its words said).
   */
  private readonly worktreeBeforeCommand = new Map<string, Promise<{ was: boolean; roots: string[] }>>();
  // MARK: wave2 engine-review
  /** §34.1: the range trees last pinned by `persistReview` (skip the git calls when unchanged). */
  private pinnedRangeKey = "";
  /** §34.4: when the review last changed (`review_history.current.endedAt`). */
  private reviewUpdatedAt: string | null = null;
  // MARK: wave2 engine-why
  /** §34.6: the running turn's live-tree cache (`live_changes` / `live_diff`); reset at every turn start and end. */
  private readonly live = new LiveView(() => this.now());
  /** §34.8: the main agent's text after its last tool call in the running turn (the turn-end report `why` reads). */
  private turnReport = "";
  /** §58.1: the question a turn Claude started itself (§52.1) found unanswered — it stands unless that turn asks anew. */
  private autoTurnQuestion: string | null = null;
  /** §34.8 / §34.9: tool_use and tool_result order of the session's calls (`ToolCallInfo.seq` / `resultSeq`). */
  private callSeq = 0;
  private resultSeq = 0;
  // MARK: wave3 engine-session
  /** §36.5: `git rev-parse --git-common-dir` of the open project: the capability cache a new workbench replays (§36.7: the start history). */
  private projectCommonDir: string | null = null;
  /** §36.7: the repository's last successful start durations with user settings (ms, newest last; `<common>/reviewgate/extensions-start.json`). */
  private startHistory: number[] = [];
  /** §36.7: the start in flight — when `session.start()` was called and whether it loads user settings — until initialize answers. */
  private startClock: { at: number; loadUser: boolean } | null = null;
  /** §36.7: what the starting CLI works on (`session.extensionsWaitingOn`). */
  private readonly waitingOn = new WaitingOn();
  /** §36.7: a `retry_extensions` restart is starting (a timeout now falls back for good); the one automatic retry after a fallback. */
  private extRetry: { running: boolean; auto: "none" | "pending" | "done"; timer: NodeJS.Timeout | null } = { running: false, auto: "none", timer: null };
  private readonly extensionsAutoRetryMs: number;
  /** §36.8: `<data dir>/cli-versions.json` (app-wide) and the installer's versions folder. */
  private readonly dataDir: string;
  private readonly cliVersionsDir: string;
  /** The window each model ran with last, for a status line run before this session's first result. */
  private readonly contextWindows: ContextWindows;
  /** §36.9: the SDK's `listSessions`. */
  private readonly listCliSessionsFn: ListSessionsFn;
  // MARK: wave3 engine-flow
  /** §36.12: stops of the workbench setup commands running now (killed on dispose). */
  private readonly setupStops = new Set<() => void>();
  /** §36.13: AI pre-reviews in read-only forks and the main chat's ReportFindings (runs in `gate.prereviews`). */
  private readonly prereviews = new PreReviewRunner({
    gate: this.gate,
    startFork: (run) => this.side.startDetached(run),
    rel: (file) => this.findingPath(file),
    emit: (ev) => this.emit(ev),
    changed: () => {
      this.persistReview();
      this.touch();
    },
    log: (level, msg) => this.log(level, msg),
    now: () => this.now(),
  });
  // MARK: guide
  /** §79: the guide — a read-only fork of the chat writes a reading guide of the round's files (`gate.guide`). */
  private readonly guide = new GuideRunner({
    gate: this.gate,
    settings: () => guideSettings(this.settings),
    startFork: (run) => this.side.startDetached(run),
    model: () => this.guideModel(),
    root: () => this.gate.checkpoint?.root ?? null,
    emit: (ev) => this.emit(ev),
    changed: (final) => this.guideChanged(final),
    log: (level, msg) => this.log(level, msg),
    now: () => this.now(),
  });
  /** §79.2: the throttled save of a running guide's lines (`GUIDE_PERSIST_MS`). */
  private guidePersistTimer: NodeJS.Timeout | null = null;

  // MARK: wave5 w5-graph — §43.3
  /** The board's code graph: graphify's report, its freshness, `graphify update .` (built in the constructor: it needs the platform). */
  private readonly codeGraph: CodeGraph;
  /** MARK: build-check — §85.3: the Java / Kotlin compile check (built in the constructor: it needs the platform and the data dir). */
  private readonly buildCheck: BuildCheck;
  /** MARK: lint — §85.9: the project's own ESLint on `file_diagnostics` (built in the constructor: it needs the platform and the data dir). */
  private readonly lint: Lint;
  /** `EngineOptions.graphifyPath` when given. */
  private readonly graphifyOverride: string | null | undefined;
  /** The graphify found, re-looked for after a minute (the board polls every 15 s). */
  private graphifyFound: { at: number; path: string | null } | null = null;
  /** §43.3: the mods list is re-read at most every 10 s (extensions refresh on many events). */
  private modsCache: { at: number; key: string; mods: NonNullable<SessionExtensions["mods"]> } | null = null;
  // MARK: wave6 w6-statusline — §44.2
  /** The user's Claude Code status line (built in the constructor: it needs the platform). */
  private readonly statusLine: StatusLine;
  /** `EngineOptions.managedPolicy` when given. */
  private readonly managedPolicyOverride: (() => ManagedPolicy) | undefined;
  /** When the live session started and the `--name` it started with (`cost.total_duration_ms`, `session_name`). */
  private sessionStartedAt: number | null = null;
  private sessionStartName: string | null = null;
  /** Lines the collected turns of this chat added / removed since the engine opened it (`cost.total_lines_*`). */
  private chatLines = { added: 0, removed: 0 };

  constructor(opts: EngineOptions = {}) {
    this.platform = opts.platform ?? createPlatform(process.platform);
    // MARK: wave5 w5-graph — §43.3
    this.graphifyOverride = opts.graphifyPath;
    this.codeGraph = new CodeGraph({
      root: () => this.project?.root ?? null,
      graphify: () => this.graphifyPath(),
      env: () => ({ ...this.childEnv(), ...(this.toolchainPath ? { PATH: this.toolchainPath } : {}) }),
      killTree: (pid) => this.platform.killTree(pid),
      isWindows: this.platform.isWindows,
      emit: (ev) => this.emit(ev),
      log: (level, msg) => this.log(level, msg),
      ...(opts.graphBuildTimeoutMs !== undefined ? { timeoutMs: opts.graphBuildTimeoutMs } : {}),
    });
    this.lspDir = opts.lspDir; // MARK: lsp (§73)
    this.lspTiming = opts.lspTiming;
    // MARK: wave6 w6-statusline — §44.2
    this.managedPolicyOverride = opts.managedPolicy;
    this.statusLine = new StatusLine({
      resolve: () => this.statusLineResolution(),
      snapshot: () => this.statusLineSnapshot(),
      enabled: () => this.settings.showStatusLine !== false,
      env: () => ({ ...this.childEnv(), ...(this.toolchainPath ? { PATH: this.toolchainPath } : {}) }),
      platform: this.platform,
      scope: () => this.project?.path ?? null,
      emit: (ev) => this.emit(ev),
      log: (level, msg) => this.log(level, msg),
      now: () => this.now(),
      ...(opts.statusLineTiming ?? {}),
    });
    this.baseEnv = { ...(opts.env ?? {}) };
    this.logFn = opts.log ?? (() => {});
    this.sessionFactory = opts.sessionFactory ?? ((o) => new ClaudeSession(o));
    this.now = opts.now ?? Date.now;
    this.treeVersion = this.now(); // MARK: file-tree (§84)
    this.lockOwner = { pid: opts.lockOwner?.pid ?? process.pid, host: opts.lockOwner?.host ?? hostname(), client: "test", token: randomUUID() };
    this.autoRestartDelayMs = opts.autoRestartDelayMs ?? AUTO_RESTART_DELAY_MS;
    this.collectRetryMs = opts.collectRetryMs ?? COLLECT_RETRY_MS;
    this.mcpPollMs = opts.mcpPollMs ?? MCP_POLL_MS;
    this.pluginSyncMs = opts.pluginSyncMs ?? PLUGIN_SYNC_MS;
    this.runClaudeFn = opts.runClaude;
    this.interruptWaitMs = opts.interruptWaitMs ?? INTERRUPT_WAIT_MS;
    this.rejectUndoMs = opts.rejectUndoMs ?? REJECT_UNDO_MS;
    this.shellTimeoutMs = opts.shellTimeoutMs ?? SHELL_TIMEOUT_MS;
    this.autoTurnWaitMs = opts.autoTurnWaitMs ?? AUTO_TURN_WAIT_MS; // MARK: r2-peers (§52.1)
    this.terminalPromptWaitMs = opts.terminalPromptWaitMs ?? TERMINAL_PROMPT_WAIT_MS; // MARK: terminal-chat (§57)
    this.maxBackgroundTerminals = opts.maxBackgroundTerminals ?? MAX_BACKGROUND_TERMINALS; // §57.10
    this.statusTeeProbe = opts.statusTeeProbe ?? processStatusTeeProbe; // §57.13
    this.taskReadTimeoutMs = opts.taskReadTimeoutMs ?? TASK_READ_TIMEOUT_MS; // §75.2
    this.parkIdleMs = opts.parkIdleMs ?? PARK_IDLE_MS;
    // MARK: wave3 engine-session (§36.7, §36.8)
    this.extensionsAutoRetryMs = opts.extensionsAutoRetryMs ?? EXTENSIONS_AUTO_RETRY_MS;
    this.dataDir = opts.dataDir ?? (opts.env?.REVIEWGATE_DATA_DIR || process.env.REVIEWGATE_DATA_DIR || join(homedir(), ".reviewgate"));
    this.contextWindows = new ContextWindows(this.dataDir);
    this.buildCheck = new BuildCheck({ // MARK: build-check (§85.3)
      root: () => this.project?.root ?? null,
      env: () => ({ ...this.childEnv(), ...(this.toolchainPath ? { PATH: this.toolchainPath } : {}) }),
      which: (name) => this.platform.which(name, { ...this.childEnv(), ...(this.toolchainPath ? { PATH: this.toolchainPath } : {}) }),
      killTree: (pid) => this.platform.killTree(pid),
      isWindows: this.platform.isWindows,
      dataDir: this.dataDir,
      emit: (ev) => this.emit(ev),
      onChange: () => this.touch(),
      log: (level, msg) => this.log(level, msg),
      ...(opts.buildCheckTimeoutMs !== undefined ? { timeoutMs: opts.buildCheckTimeoutMs } : {}),
      ...(opts.buildCheckGraceMs !== undefined ? { graceMs: opts.buildCheckGraceMs } : {}),
    });
    this.lint = new Lint({ // MARK: lint (§85.9)
      root: () => this.project?.root ?? null,
      env: () => ({ ...this.childEnv(), ...(this.toolchainPath ? { PATH: this.toolchainPath } : {}) }),
      killTree: (pid) => this.platform.killTree(pid),
      isWindows: this.platform.isWindows,
      dataDir: this.dataDir,
      emit: (ev) => this.emit(ev),
      onChange: () => this.touch(),
      log: (level, msg) => this.log(level, msg),
      ...(opts.lintTiming ?? {}),
    });
    this.cliVersionsDir = opts.cliVersionsDir ?? defaultCliVersionsDir();
    this.listCliSessionsFn = opts.listCliSessions ?? ((o) => listSessions(o));
    this.side = new SideThreads({
      gitDir: () => this.projectGitDir,
      forkSource: () => this.sideForkSource(),
      launch: () => this.sideLaunch(),
      firstPrompt: async (question, anchor, source, earlier) => buildSidePrompt(question, { ...(await this.sideAnchorData(anchor)), ...this.sideRunningTurn(source), ...(earlier ? { earlier } : {}) }),
      emit: (ev) => this.emit(ev),
      onCost: (usd) => {
        this.hud.sideCostUSD = (this.hud.sideCostUSD ?? 0) + usd;
        this.touch();
      },
      log: (level, msg) => this.log(level, msg),
      ...(opts.sideQueryFactory ? { makeQuery: opts.sideQueryFactory } : {}),
      // MARK: wave4b w4b-side — §40.3: the side sessions live next to the main one (the CLI keys them by the project's cwd).
      deleteSession: async (id) => {
        const dir = this.project?.path;
        if (dir) await (opts.sideSessionFiles?.delete ?? ((i, d) => sdkDeleteSession(i, { dir: d })))(id, dir);
      },
      renameSession: async (id, title) => {
        const dir = this.project?.path;
        if (dir) await (opts.sideSessionFiles?.rename ?? ((i, t, d) => sdkRenameSession(i, t, { dir: d })))(id, title, dir);
      },
      isChat: (id) => this.sessions?.get(id) !== undefined || id === this.sessionState.sessionId,
    });
    this.gate.ignorePatterns = () => this.settings.ignorePatterns;
    this.gate.onChange = () => this.persistReview();
    this.gate.onRoundComplete = (entry) => this.recordHistory(entry);
    // MARK: wave4c w4c-trust — §41.2: a reject that completed its round was put back: the round is in progress again.
    this.gate.onRoundReopened = (id) => {
      if (!this.history.some((e) => e.id === id)) return;
      this.history = this.history.filter((e) => e.id !== id);
      this.saveHistoryFile();
    };
    // MARK: wave2 engine-why
    this.gate.annotateFiles = (args) => this.annotateReviewFiles(args);
    this.pr = new PRStore(
      {
        resolveGH: () => this.resolveGH(),
        platform: this.platform,
        onChange: () => this.touch(),
      },
      this.settings.ghHost,
    );
  }

  // ------------------------------------------------------------------ public surface

  on(listener: (ev: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Last emitted snapshot (a pending coalesced emission is flushed first — wave7: the trailing HUD churn too). */
  get state(): ReviewState {
    if (this.stateTimer || this.churnTimer) {
      if (this.stateTimer) clearImmediate(this.stateTimer);
      this.stateTimer = null;
      this.emitState();
    }
    return this.lastState ?? buildState(this.slices());
  }

  /**
   * Dispatches one command. Never throws; failures surface as `result{ok:false}` (if id) and/or
   * `error` events. Commands run in order on one lane, PR commands (slow `gh` calls) on their own.
   */
  handle(cmd: EngineCommand): Promise<void> {
    if (this.closed) {
      if (cmd.id) this.reply(cmd.id, { type: "result", id: cmd.id, ok: false, error: "engine disposed", code: "engine_disposed" });
      return Promise.resolve();
    }
    // A newer open / switch / close never waits behind an open whose git does not answer: that open ends quietly.
    if (cmd.type === "open_project" || cmd.type === "switch_project" || cmd.type === "close_project") this.openAbort?.abort();
    const lane = laneOf(cmd);
    const run = this.lanes[lane].then(() => this.handleNow(cmd));
    this.lanes[lane] = run.catch(() => undefined);
    return run;
  }

  private async handleNow(cmd: EngineCommand): Promise<void> {
    if (this.closed) {
      if (cmd.id) this.reply(cmd.id, { type: "result", id: cmd.id, ok: false, error: "engine disposed", code: "engine_disposed" });
      return;
    }
    if (cmd.type === "shutdown") {
      if (cmd.id) this.reply(cmd.id, { type: "result", id: cmd.id, ok: true });
      await this.dispose();
      return;
    }
    let reply: ReplyEvent | undefined;
    try {
      reply = await this.dispatch(cmd);
      if (STATUS_LINE_COMMANDS.has(cmd.type)) this.statusLine.poke(); // MARK: wave6 w6-statusline (§44.2)
    } catch (e) {
      const message = errorMessage(e);
      if (!(e instanceof CommandRefused)) this.fail(message, false, scopeOf(cmd.type), { code: "command_failed" });
      else this.log("debug", `${cmd.type} refused: ${message}`);
      if (cmd.id) this.reply(cmd.id, { type: "result", id: cmd.id, ok: false, error: message, ...refusalFields(e) });
      return;
    }
    // Typed replies (ready / file_diff / full_file_content) always go out; `result` only for an id.
    if (reply) this.reply(cmd.id, cmd.id ? { ...reply, id: cmd.id } : reply);
    else if (cmd.id) this.reply(cmd.id, { type: "result", id: cmd.id, ok: true });
  }

  /** In-process convenience (Electron / tests): assigns an id (any given one is replaced), resolves with the typed reply or rejects. */
  request<C extends EngineCommand>(cmd: C): Promise<ReplyFor<C>> {
    const id = randomUUID();
    return new Promise<ReplyFor<C>>((resolve, reject) => {
      this.pending.set(id, { resolve: (ev) => resolve(ev as ReplyFor<C>), reject });
      void this.handle({ ...cmd, id });
    });
  }

  /** close_project + stop children (≤2.5s), then no more events. */
  dispose(): Promise<void> {
    if (this.disposing) return this.disposing;
    this.disposing = (async () => {
      this.cancelAutoRestart();
      this.cancelCollectRetry(); // M30 (§3)
      this.cancelExtensionsRetry(); // MARK: wave3 engine-session (§36.7)
      this.subBrain.close(); // MARK: wave5 w5-brain — §43.2: no re-read outlives the engine
      this.guide.stop(); // MARK: guide — §79: nor a guide start in progress, nor a throttled save
      this.cancelGuidePersist();
      await this.side.stopAll().catch(() => undefined);
      for (const stop of this.setupStops) stop(); // MARK: wave3 engine-flow — §36.12: no setup outlives the engine
      this.cloneRun?.cancel(); // §74: nor a clone (its folder is removed)
      this.codeGraph.stop(); // MARK: wave5 w5-graph — §43.3: nor a graphify build
      this.buildCheck.reset(); // MARK: build-check — §85.3: nor a compile check
      this.lint.reset(); // MARK: lint — §85.9: nor an ESLint run
      this.symbolIndex?.stop(); // MARK: ide-nav — §65: nor a symbol index build
      await this.stopLsp(); // MARK: lsp — §73.2: nor a language server
      this.statusLine.dispose(); // MARK: wave6 w6-statusline — §44.2: nor a status line run
      // §31 (daily-01): a review with only accepted files left is done — like close_project, it goes now instead of
      // coming back days later. Kept while a turn was running (its changes are not collected yet: the crash path).
      const done = this.gate.checkpoint !== null && !this.gate.running && !this.gate.collecting && this.gate.turnEndTree !== null
        && !this.gate.hasPendingReview && this.gate.unsentNoteCount === 0 && !this.gate.isRequestingChanges && this.gate.changedFiles.length > 0;
      if (this.parked) await this.disposeParked(this.parked, "the engine stops"); // r2-chats-cards M33 (§9.1)
      await this.disposeBackgroundTerminals("the engine stops"); // §57.10
      await this.stopSession();
      await this.hookServer?.close(); // MARK: terminal-chat (§57)
      this.hookServer = null;
      if (done) {
        this.gate.completeRound();
        this.persistChain = this.persistChain.then(() => this.clearPersistedReview()).catch((e) => this.log("warn", `persist: ${errorMessage(e)}`));
      }
      await this.persistChain.catch(() => undefined);
      await this.releaseProjectLock();
      this.gate.reset();
      // One last snapshot (session.open = false) so a client that stays alive sees the final state.
      if (this.stateTimer) {
        clearImmediate(this.stateTimer);
        this.stateTimer = null;
      }
      if (this.agentTimer) {
        clearTimeout(this.agentTimer);
        this.agentTimer = null;
      }
      if (this.churnTimer) clearTimeout(this.churnTimer); // MARK: wave7 w7-state (§45.2): the last snapshot below carries it
      this.churnTimer = null;
      this.stopDiskWatch(); // MARK: wave4b w4b-bigturn (§39.1)
      this.releaseShadow(); // §59
      this.emitState();
      this.closed = true;
      for (const [id, p] of this.pending) p.reject(new Error(`engine disposed (${id})`));
      this.pending.clear();
      this.listeners.clear();
    })();
    return this.disposing;
  }

  // ------------------------------------------------------------------ dispatch

  private async dispatch(cmd: EngineCommand): Promise<ReplyEvent | undefined> {
    // MARK: terminal-chat — §57.1: the TUI does these itself in a terminal chat.
    if (this.terminal && (TERMINAL_REFUSED.has(cmd.type) || (cmd.type === "side_promote" && cmd.as === "message"))) {
      throw new CommandRefused(`terminal_chat:${cmd.type}`, { code: "terminal_chat" });
    }
    if (this.shadow && (SHADOW_REFUSED.has(cmd.type) || (cmd.type === "plan_response" && cmd.into === "workbench"))) {
      throw new CommandRefused(`not_a_git_repo:${cmd.type}`, { code: "not_a_git_repo" });
    }
    switch (cmd.type) {
      case "hello": {
        this.clientEnv = { ...(cmd.env ?? {}) };
        this.lockOwner.client = cmd.client;
        this.clientCaps = { ...(cmd.capabilities ?? {}) };
        this.applySettings(cmd.settings);
        this.startStatusTeeProbe();
        this.toolchainPromise = null;
        void this.locate().catch(() => undefined);
        this.touch();
        const ready: ReadyEvent = {
          type: "ready",
          engineVersion: ENGINE_VERSION,
          platform: this.platform.name,
          protocolVersion: PROTOCOL_VERSION,
          languageServer: ((b) => (b ? { available: true, typescript: b.typescriptVersion } : { available: false }))(this.lspBundle()), // MARK: lsp (§73)
        };
        return ready;
      }
      case "set_settings": {
        const teeWasOn = this.settings.terminalStatusLine !== false;
        this.applySettings(cmd.settings);
        if (!teeWasOn) this.startStatusTeeProbe(); // §57.13: turned on again
        // MARK: wave3 engine-session — §36.8: a pinned / unpinned CLI shows in `toolchain` now; the next start uses it.
        if (cmd.settings.claudePath !== undefined && this.toolchainPromise === null) void this.locate().catch(() => undefined);
        this.touch();
        return;
      }
      case "open_project":
      case "switch_project":
        await this.openProject(cmd.path, cmd.takeover === true);
        return;
      case "close_project":
        await this.closeProject();
        return;
      case "init_repo":
        await this.initRepo();
        return;
      case "track_without_git": // §59
        await this.trackWithoutGit(cmd.confirm === true);
        return;
      case "cancel_git_init":
        if (this.gitInit) {
          this.gitInit = null;
          this.touch();
        }
        return;
      case "restart_session":
        await this.restartSession(true);
        return;
      case "send": {
        // MARK: wave4c w4c-commit — §41.1 (SME-11): the CLI's /clear would empty Claude's memory under a chat that still
        // shows it; it is the app's new chat instead (the earlier chat stays in the list). Its arguments mean nothing, as in the CLI.
        if (this.isClearCommand(cmd.text)) {
          this.requireProject();
          await this.sessionNew();
          return;
        }
        const opts = this.sendOptions(cmd.mentions, cmd.attachments);
        if (cmd.model !== undefined) opts.model = validateModel(cmd.model); // MARK: wave5 w5-model (§43.4, refused before anything)
        // MARK: wave3 engine-flow — one of the session's slash commands goes out as that command (§27 rule of /compact).
        if (this.isSessionSlashCommand(cmd.text)) opts.command = true;
        // §64 `prompts`: a new message waits for the review ("Accept N & Send" accepts first; a slash command starts no work).
        if (cmd.acceptPending !== true && reviewFirstPromptDecision(this.reviewFirstModeNow(), this.reviewFirstWaitingNow(), cmd.text)) {
          // `gate_closed` as any closed gate: a client that sent it anyway (an older state) keeps the message and waits.
          throw new CommandRefused("gate_closed:review_first");
        }
        await this.syncForgottenAllows(); // release-2 review (§33.7): another worktree's window may have cleared the set
        await this.send(cmd.text, cmd.acceptPending === true, opts);
        return;
      }
      case "request_changes":
        await this.requestChanges(cmd.extra ?? null, cmd.noteIds);
        return;
      case "steer": // §50
        this.steer(cmd.text, cmd.mentions);
        return;
      case "steer_take_back": // §50.3
        await this.steerTakeBack(cmd.messageId);
        return;
      case "interrupt":
        if (cmd.takeBack === true) return this.interruptTurn(true); // §56.2
        await this.interruptTurn(false);
        return;
      case "permission_response": {
        const session = this.session;
        if (!session) throw new CommandRefused("no_session");
        // §33: the response answers exactly the request it names, wherever it sits in the queue.
        const pending = this.sessionState.pendingPermissions.find((p) => p.requestId === cmd.requestId);
        if (!pending) {
          // Answered by the engine already (a remembered key / a pattern saved for this very card): nothing left to do.
          if (this.autoAnswered.has(cmd.requestId)) return;
          throw new CommandRefused("unknown_permission_request");
        }
        this.dequeuePermission(cmd.requestId);
        this.record({ kind: "permission", requestId: cmd.requestId, toolName: pending.toolName, allow: cmd.allow, ...(pending.file !== undefined ? { file: pending.file } : {}) });
        // r2-chats-cards M25 (§33.10): no message = the terminal's "No"; `skip` goes on without the call; `interrupt` stops the turn.
        const denyMessage = cmd.message ?? (!cmd.allow && cmd.skip === true ? USER_SKIPPED_MESSAGE : undefined);
        // A worktree command runs only once the list of worktrees before it is read: with a slow git (Windows) the list
        // could land after the command, and the "one worktree added" fallback of a followed move found none.
        const before = cmd.allow && pending.toolUseId ? this.worktreeBeforeCommand.get(pending.toolUseId) : undefined;
        if (before) {
          let timer: NodeJS.Timeout | undefined;
          await Promise.race([before, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2000); })]); // a git that hangs never holds the answer longer
          clearTimeout(timer);
        }
        if (!cmd.allow && cmd.interrupt === true && this.gate.running) this.turnStoppedByUser = true; // sweep2 c.1: deny & stop
        session.respondPermission(cmd.requestId, cmd.allow, denyMessage, cmd.updatedInput, { interrupt: !cmd.allow && cmd.interrupt === true });
        // §33.2 / §33.3: a card with a reason, SendMessage, a worktree / plan tool or a question keeps asking — `remember`
        // from an older client stores nothing for it (and would answer nothing: hooks.autoAllowReason).
        if (cmd.allow && cmd.remember === true && !pending.reason && rememberable(pending.toolName)) {
          // §19.3 (M21): a key for every simple command of the line, as the hooks will see it (a leading `cd` into the project dropped).
          for (const key of rememberKeys(pending.toolName, pending.input, this.allowContext())) this.addRememberedKey(key);
          this.sessionState.rememberedAllows = [...this.rememberedAllows];
          this.saveAllows();
          this.resolveCoveredPermissions();
        }
        // MARK: wave4b w4b-follow — §39.4 "허용하고 따라가기": once that worktree command ran, the chat moves into it.
        // Not for another repository's worktree (§39.4): no chat of this window can go there — a plain allow.
        if (cmd.allow && cmd.follow === true && pending.reason?.code === "worktree_command" && pending.reason.otherRepository !== true && pending.toolUseId) {
          this.followAfterTool.set(pending.toolUseId, { path: pending.reason.path ?? null, followUp: typeof cmd.followUp === "string" ? cmd.followUp : null });
        }
        if (cmd.allow && cmd.remember === true) this.rememberPeerSend(pending); // MARK: r2-peers (§33.2)
        this.touch();
        return;
      }
      case "forget_allows":
        this.rememberedAllows.clear();
        this.allowsKeyAt.clear();
        this.sessionState.rememberedAllows = [];
        this.forgetPersistedAllows();
        this.touch();
        return;
      case "permission_rules":
        return this.permissionRules();
      case "set_permission_mode":
        await this.setPermissionMode(cmd.mode);
        return;
      case "plan_response":
        await this.planResponse(cmd.approve, cmd.mode, cmd.message, cmd.into, cmd.path); // MARK: wave4d w4d-plan (§42.1: into / path)
        break;
      // MARK: wave4d w4d-plan — §42.1
      case "plan_follow":
        this.planFollow(cmd.path);
        return;
      case "accept":
        await this.acceptFiles(cmd.paths);
        return;
      case "accept_all":
        await this.acceptFiles(null);
        return;
      case "review_first_allow_turn": // §64 "이번 턴만 허용"
        if (!this.gate.running) throw new CommandRefused("no_turn", { code: "no_turn" });
        this.reviewFirstAllowTurn = this.turn;
        this.log("info", `review first: the user allowed turn ${this.turn}`);
        this.touch();
        return;
      case "unaccept":
        // M28 (§34.2): like `accept`, also while a turn runs on a standing review (the undo of an accept made then).
        if (this.gate.collecting || this.gate.reverting || (this.gate.running && !this.gate.isStale)) throw new CommandRefused("session_running");
        this.gate.unaccept(cmd.paths);
        this.touch();
        return;
      // MARK: wave4c w4c-trust — §41.2
      case "set_auto_accept":
        await this.setAutoAccept(cmd.rules);
        return;
      case "auto_accept_undo":
        this.gate.undoAutoAccept(Array.isArray(cmd.paths) ? cmd.paths.filter((p): p is string => typeof p === "string") : null);
        this.touch();
        return;
      case "reject_undo":
        await this.rejectUndo(cmd.path);
        return;
      case "reject":
        this.guardNoShell();
        // M32 (§34.2): while a turn runs on a standing review the reject waits for its end; Claude is told at once.
        if (this.rejectSchedulable()) {
          await this.scheduleRejects(Array.isArray(cmd.paths) ? cmd.paths : [], cmd.force === true);
          return;
        }
        this.guardReviewMutation();
        await this.reject(cmd.paths, cmd.force === true, cmd.to === "round" ? "round" : "accepted"); // §66 `to`
        this.autoRetry = "rejected"; // MARK: wave5 w5-model (§43.4)
        this.armRejectUndoExpiry(); // sweep2 a.5
        return;
      case "reject_all": {
        this.guardNoShell();
        const scheduled = this.rejectSchedulable(); // M32 (§34.2)
        if (!scheduled) this.guardReviewMutation();
        // §31: changes nothing of Claude's explains stay unless the user explicitly includes them.
        const targets = this.gate.rejectAllPaths(cmd.includeExternal === true);
        // MARK: wave2 check-engine — §35.2: an uncaptured file (§32) cannot be put back: it is skipped, not a reason to
        // refuse the whole batch; nothing revertible at all is still refused `not_captured`.
        const uncaptured = new Set(this.gate.changedFiles.filter((f) => f.uncaptured === true).map((f) => f.path));
        const skipped = targets.filter((p) => uncaptured.has(p));
        const revertible = targets.filter((p) => !uncaptured.has(p));
        if (revertible.length === 0 && skipped.length > 0) throw new CommandRefused(`not_captured:${skipped.join(", ")}`, { code: "not_captured", paths: skipped });
        if (scheduled) await this.scheduleRejects(revertible, cmd.force === true);
        else await this.reject(revertible, cmd.force === true);
        if (revertible.length > 0 && !scheduled) this.autoRetry = "rejected"; // MARK: wave5 w5-model (§43.4)
        if (skipped.length === 0) return;
        this.log("info", `reject_all left ${skipped.length} uncaptured file(s) as they are: ${skipped.join(", ")}`);
        if (!cmd.id) return;
        const reply: RejectAllResultEvent = { type: "result", id: cmd.id, ok: true, skipped: skipped.map((path) => ({ path, code: "not_captured" })) };
        return reply;
      }
      case "reject_hunks":
        this.guardNoShell();
        this.guardReviewMutation();
        await this.rejectHunks(cmd.path, Array.isArray(cmd.hunks) ? cmd.hunks : [], cmd.expectedEndTree ?? null, cmd.expectedBaseTree ?? null, cmd.force === true);
        this.autoRetry = "rejected"; // MARK: wave5 w5-model (§43.4)
        return;
      case "retry_collect":
        await this.retryCollect();
        return;
      case "add_note":
        this.guardNoteMutation();
        if (!this.gate.addNote(cmd)) throw new CommandRefused("empty note", { code: "empty_note" });
        this.touch();
        return;
      case "remove_note":
        this.guardNoteMutation();
        this.gate.removeNote(cmd.noteId);
        this.touch();
        return;
      case "edit_note":
        this.guardNoteMutation();
        if (!this.gate.editNote(cmd.noteId, cmd.body)) throw new CommandRefused("note not editable", { code: "note_not_editable" });
        this.touch();
        return;
      case "select_file": {
        // §34.1 / §34.2: any range, also while a turn runs (from the held B: `stale`). §66: no `since` = the file's default.
        const since = sinceOf(cmd.since) ?? this.gate.defaultSince(cmd.path);
        const { diff, truncated, endTree, baseTree, stale } = await this.gate.diffRange(cmd.path, since);
        const ev: FileDiffEvent = { type: "file_diff", scope: "turn", path: cmd.path, diff, truncated, endTree, ...(this.echoSince(cmd.path, since) ? { since } : {}), baseTree, ...(stale ? { stale: true as const } : {}) };
        // MARK: wave4b w4b-files — §40.2: a binary's sizes (and its modes / similarity, which no patch named).
        ev.diff = await withFileMeta(this.gate.checkpoint, this.gate.changedFiles.find((f) => f.path === cmd.path), diff, { baseTree, endTree, review: since === "review" });
        // MARK: guide — §79: the file's guide while it is fresh (any `since`, `-w` too: its blocks anchor to B's lines).
        const guide = this.gate.freshGuide(cmd.path);
        if (guide) ev.guide = guide;
        // MARK: wave4c w4c-review — §41.3: the same range with whitespace ignored (read-only: its hunks are not A's hunks).
        if (cmd.ignoreWhitespace === true) return this.ignoringWhitespace(ev);
        return ev;
      }
      case "full_file": {
        const since = sinceOf(cmd.since) ?? this.gate.defaultSince(cmd.path); // §66
        const view = await this.gate.fullFile(cmd.path, since);
        const ev: FullFileContentEvent = {
          type: "full_file_content",
          path: view.path,
          lines: view.lines,
          changedNewLines: view.changedNewLines,
          deletedAfterNewLine: Object.fromEntries(Object.entries(view.deletedAfterNewLine)),
          isBinary: view.isBinary,
          isTooLarge: view.isTooLarge,
          oldText: view.oldText,
          newText: view.newText,
          ...(this.echoSince(cmd.path, since) ? { since } : {}),
          ...(view.stale ? { stale: true as const } : {}),
          endTree: view.endTree,
        };
        return ev;
      }
      // MARK: wave2 engine-why — §34.6
      case "live_changes":
        return this.liveChanges();
      case "live_diff":
        return this.liveDiff(cmd.path);
      case "tool_output": {
        const kept = this.toolOutputs.get(cmd.toolUseId);
        const ev: ToolOutputEvent = { type: "tool_output", toolUseId: cmd.toolUseId, output: kept?.output ?? null, truncated: kept?.truncated ?? false };
        return ev;
      }
      case "branches":
        await this.refreshBranches();
        return;
      case "switch_branch":
        // §82: `changes` — to an existing branch with uncommitted changes, as `create_branch {changes}` does.
        if (cmd.changes === "leave" || cmd.changes === "bring") return this.branchWithChanges({ name: cmd.name, from: null, create: false, fetch: false, requireFetch: false, changes: cmd.changes, id: cmd.id });
        await this.withBranchGuard(cmd.name, "switch to", switchBlocker, (cp) => switchBranch(cp, cmd.name));
        return;
      case "create_branch":
        // §82: `changes` — the uncommitted changes are left in a stash or brought along (never a dead end).
        if (cmd.changes === "leave" || cmd.changes === "bring") {
          return this.branchWithChanges({ name: cmd.name, from: cmd.from ?? null, create: true, fetch: cmd.fetch === true, requireFetch: cmd.requireFetch === true, changes: cmd.changes, id: cmd.id });
        }
        // MARK: a-gitflow — §61: from HEAD the changes come along (only a turn in flight blocks); `from` is a switch.
        // §75.3: `fetch` — a remote-tracking `from` is fetched first, as `workbench_create` does (§82 `requireFetch`: no stale fallback).
        await this.withBranchGuard(cmd.name, "create", cmd.from ? switchBlocker : createBlocker, async (cp) => createBranch(cp, cmd.name, cmd.from ?? null, true, await this.fromOtherRemote(cp, cmd.from ?? null)),
          cmd.from && cmd.fetch === true ? (cp) => this.fetchRemoteBase(cp, cmd.from!, true, undefined, cmd.requireFetch === true) : undefined);
        return;
      case "drop_left_changes": // §82.2 (0.6.1)
        await this.dropLeftChanges(cmd.stash);
        return;
      case "restore_left_changes": // §82
        await this.restoreLeftChanges(cmd.stash);
        return;
      case "task_start_check": // §82.3 (read-only, any folder: the query lane)
        return this.taskStartCheck(cmd);
      case "pr_list":
        await this.pr.refresh();
        return;
      case "pr_open":
        await this.pr.open(cmd.summaryId);
        return;
      case "pr_close":
        this.pr.close();
        return;
      case "pr_select_file": {
        this.pr.selectFile(cmd.filename);
        const diff = this.pr.selectedFile?.filename === cmd.filename ? this.pr.selectedDiff : null;
        if (!diff) throw new CommandRefused(`Unknown PR file: ${cmd.filename}`, { code: "unknown_pr_file" });
        const ev: FileDiffEvent = { type: "file_diff", scope: "pr", path: cmd.filename, diff, truncated: false };
        return ev;
      }
      case "pr_add_draft":
        this.pr.addDraft({ path: cmd.path, line: cmd.line, side: cmd.side, startLine: cmd.startLine ?? null, body: cmd.body });
        return;
      case "pr_remove_draft":
        this.pr.removeDraft(cmd.draftId);
        return;
      case "pr_submit":
        await this.pr.submit(cmd.event, cmd.body);
        return;
      case "pr_reply":
        await this.pr.reply(cmd.commentId, cmd.body);
        return;
      case "pr_reload_comments":
        await this.pr.reloadComments();
        return;
      case "pr_comment": // §60
        if (!this.pr.selectedSummary) throw new CommandRefused("no_pr_selected");
        if (typeof cmd.body !== "string" || !cmd.body.trim()) throw new CommandRefused("empty_body");
        try {
          await this.pr.comment(cmd.body);
        } catch (e) {
          throw new CommandRefused(`pr_comment_failed:${firstLineOf(errorMessage(e))}`, { code: "pr_comment_failed" });
        }
        return;
      case "accounts":
        await this.pr.refreshAccounts();
        return;
      case "login_in_terminal":
        await this.pr.openLoginInTerminal(cmd.host);
        return;
      case "workbench_list":
        this.requireProject();
        await this.refreshWorkbenches(true);
        return;
      case "workbench_create":
        return this.workbenchCreate(cmd); // MARK: wave3 engine-flow — §36.12 / §36.14 (its own lane)
      case "workbench_preview": // MARK: wave3 engine-flow — §36.12
        return this.workbenchPreview(cmd.branch, cmd.location);
      case "workbench_remove":
        return this.workbenchRemove(cmd.path, cmd.force === true, cmd.deleteBranch === true, cmd.id, typeof cmd.head === "string" && cmd.head ? cmd.head : null, typeof cmd.branch === "string" && cmd.branch ? cmd.branch : null); // §75.3 deleteBranch, head, branch
      case "workbench_done_scan": // §75.3 (the workbench lane)
        return this.workbenchDoneScan(cmd.fetch !== false);
      case "workbench_prune":
        await pruneWorktrees(this.requireProject().root);
        await this.pruneWorktreeNamespaces(this.requireProject());
        await this.refreshWorkbenches(false);
        return;
      case "pr_create":
        return this.prCreate(cmd.base, cmd.title ?? null, cmd.body ?? null, cmd.draft === true, cmd); // wave4c w4c-commit: + §41.1 meta
      case "commit":
        return this.commit(cmd.message, cmd.paths ?? null, cmd.push ?? this.settings.commitPushByDefault === true, Array.isArray(cmd.extraPaths) ? cmd.extraPaths : []);
      case "git_fetch": // MARK: git-sync — §68
        if (cmd.auto !== true) this.endRejectUndo(); // sweep2 a.5: the user moved on (not the quiet automatic fetch)
        return this.gitFetch(cmd.all === true, cmd.prune !== false, cmd.auto === true);
      case "git_pull":
        this.endRejectUndo(); // sweep2 a.5
        return this.gitPull(cmd.rebase === true, cmd.merge === true);
      case "commit_others":
        return this.commitOthers(cmd.paths);
      case "commit_hunks": // §53
        return this.commitHunks(Array.isArray(cmd.paths) ? cmd.paths : null);
      case "commit_series":
        return this.commitSeries(cmd.commits, cmd.push ?? this.settings.commitPushByDefault === true);
      case "push":
        return this.pushLastCommit();
      case "refresh":
        await this.refresh(cmd.scope ?? null);
        return;
      case "session_list":
        this.touch();
        return;
      case "session_new":
        await this.sessionNew(cmd.kind);
        return;
      case "session_continue_terminal": // MARK: terminal-continue (§57.9)
        await this.sessionContinueTerminal(cmd.sessionId);
        return;
      // MARK: terminal-chat (§57)
      case "terminal_spec":
        return this.terminalSpec(cmd.sessionId);
      case "terminal_started": {
        const pid = cmd.pid;
        if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) throw new CommandRefused("invalid_pid", { code: "invalid_pid" });
        this.requireTerminal(cmd.sessionId).started(pid);
        return;
      }
      case "terminal_exited": {
        // §57.10: a background terminal's PTY ended (its tab closed, the app's cap): it is gone.
        const bg = this.backgroundTerminals.get(cmd.sessionId);
        if (bg) {
          bg.ptyExited();
          await this.disposeBackgroundTerminals("its terminal exited", cmd.sessionId);
          return;
        }
        // A chat already switched away from has no terminal any more: nothing to end.
        const ts = this.terminal;
        if (ts && ts.chatId === cmd.sessionId && this.currentSessionId === cmd.sessionId) ts.ptyExited();
        else this.log("debug", `terminal_exited for ${cmd.sessionId}: not the current terminal chat (nothing to end)`);
        return;
      }
      case "terminal_end_turn": // §57.4 "Review now": a turn Esc left open ends here
        if (!this.requireTerminal(cmd.sessionId).endTurnByUser()) throw new CommandRefused("no_turn", { code: "no_turn" });
        return;
      case "terminal_request_cancel": // §57.14
        this.terminalRequestCancel(cmd.sessionId);
        return;
      case "terminal_permission_response": // §57.15
        this.terminalPermissionResponse(cmd);
        return;
      case "session_open":
        await this.sessionOpen(cmd.sessionId);
        return;
      case "session_rename": {
        const meta = this.requireSession(cmd.sessionId);
        const title = cmd.title.trim();
        if (!title) throw new CommandRefused("empty_title");
        meta.title = title;
        this.persistSessions();
        this.touch();
        return;
      }
      case "session_archive": {
        const meta = this.requireSession(cmd.sessionId);
        if (cmd.archived) meta.archived = true;
        else delete meta.archived;
        this.persistSessions();
        this.touch();
        return;
      }
      case "session_delete": {
        const meta = this.requireSession(cmd.sessionId);
        if (meta.id === this.currentSessionId) throw new CommandRefused("session_current");
        if (this.parked?.chatId === meta.id) void this.disposeParked(this.parked, "its chat was deleted"); // r2-chats-cards M33 (§9.1)
        if (this.backgroundTerminals.has(meta.id)) await this.disposeBackgroundTerminals("its chat was deleted", meta.id); // §57.10
        this.keptRequests.delete(meta.id); // §57.14
        this.sessions!.remove(meta.id);
        this.removeTerminalMcpFiles([meta.id]); // §57.11
        void this.side.removeFor(meta.id);
        if (this.projectGitDir) removeCheckpoints(this.projectGitDir, meta.id);
        this.pruneTurnRefs();
        this.openTabIds = this.openTabIds.filter((id) => id !== meta.id);
        this.persistSessions();
        this.touch();
        return;
      }
      case "tabs_set": {
        const idx = this.sessions;
        if (!idx) throw new CommandRefused("no_project");
        this.openTabIds = [...new Set(cmd.openTabIds.filter((id) => idx.get(id) !== undefined))];
        this.persistSessions();
        this.touch();
        return;
      }
      case "review_history": {
        if (!this.gate.checkpoint) throw new CommandRefused("no_project");
        const sessionId = cmd.all === true ? undefined : cmd.sessionId ?? this.currentSessionId;
        // §34.4: the round in progress rides along as `current` (never one of `entries`).
        const ev: ReviewHistoryEvent = { type: "review_history", sessionId: sessionId ?? null, entries: historyView(this.history, sessionId), current: this.gate.roundInProgress(this.reviewUpdatedAt) };
        return ev;
      }
      case "history_diff":
        return this.historyDiff(cmd.entryId, cmd.path, cmd.final === true);
      // MARK: wave4c w4c-review — §41.3
      case "history_file_lines":
        return this.historyFileLinesEvent(cmd.entryId, cmd.path, cmd.final === true);
      case "pr_file_lines":
        return this.prFileLinesEvent(cmd.filename);
      case "file_image":
        return this.fileImageEvent(cmd.path);
      case "btw_ask": // §56.1
        return this.btwAsk(cmd.question);
      case "add_dir": // §67.1
        await this.addDir(cmd.path);
        return;
      case "remove_dir":
        await this.removeDir(cmd.path);
        return;
      case "set_thinking": // §70.4
        await this.setThinking(cmd.enabled);
        return;
      case "export_chat": // §70.3
        return this.exportChat(cmd.path, cmd.replace === true);
      case "copy_response":
        return this.copyResponse(cmd.n);
      case "hooks_list": // §72.1
        return this.hooksList();
      case "output_styles": // §72.2
        return this.outputStyles();
      case "output_style_set":
        return this.setOutputStyle(cmd.name);
      case "plugins_list": // §72.3
        return this.pluginsList();
      case "plugin_run":
        return this.pluginRun(cmd.action, cmd.target, cmd.scope);
      case "plugins_reload":
        return this.pluginsReload(cmd.force === true);
      case "shell_run": // §67.2
        await this.shellRunStart(cmd.command);
        return;
      case "shell_cancel":
        if (!this.shellRun) throw new CommandRefused("no_shell_running");
        this.cancelShell();
        return;
      // ---- §21 side questions
      case "side_ask": {
        // MARK: r2-skills-side — §21 (M18): a skill / slash command the session knows runs in the main conversation only.
        const command = this.knownSlashCommand(cmd.question);
        if (command) throw new CommandRefused(`side_command:${command}`, { code: "side_command" });
        // MARK: wave3 engine-flow — §36.14: a well-formed `anchor.pr` replaces the review-anchor fields.
        const thread = await this.side.ask(cmd.threadId, normalizeSideAnchor(cmd.anchor && typeof cmd.anchor === "object" ? cmd.anchor : null), cmd.question, { refork: cmd.refork === true }); // §40.3 refork
        return { type: "side_thread", thread };
      }
      case "side_list":
        return { type: "side_threads", mainSessionId: this.side.currentMainSessionId, threads: this.side.list() };
      case "side_close":
        await this.side.close(cmd.threadId);
        return;
      case "side_cancel":
        await this.side.cancel(cmd.threadId);
        return;
      case "side_promote_draft":
        return { type: "side_promote_draft", threadId: cmd.threadId, text: await this.side.draft(cmd.threadId) };
      case "side_promote": {
        // MARK: wave4b w4b-side — §40.3: the client queued the conclusion (the main turn runs): only recorded.
        if (cmd.queued === true) {
          this.side.get(cmd.threadId);
          this.side.notePromotion(cmd.threadId, "message", true);
          return;
        }
        if (typeof cmd.text !== "string" || !cmd.text.trim()) return { type: "side_promote_draft", threadId: cmd.threadId, text: await this.side.draft(cmd.threadId) };
        await this.sidePromote(cmd.threadId, cmd.as, cmd.text, cmd.acceptPending === true);
        return;
      }
      // MARK: wave3 engine-flow — §36.11 commit message draft (side lane), §36.13 AI pre-review
      case "commit_draft":
        return this.commitDraft(Array.isArray(cmd.paths) ? cmd.paths : null);
      case "commit_split_draft": // §53
        return this.commitSplitDraft(Array.isArray(cmd.paths) ? cmd.paths : null);
      // MARK: wave4c w4c-commit — §41.1 the team's format (a read) and the PR draft (PR lane)
      case "commit_format":
        return this.commitFormat();
      case "pr_draft":
        return this.prDraft(typeof cmd.base === "string" ? cmd.base : "");
      case "pr_ai_draft": // §51
        return this.prAiDraft(typeof cmd.base === "string" ? cmd.base : "", typeof cmd.title === "string" ? cmd.title : "", typeof cmd.body === "string" ? cmd.body : "");
      case "prereview_start":
        return this.prereviews.start(cmd.scope, cmd.paths, cmd.effort);
      case "prereview_cancel":
        await this.prereviews.cancel(cmd.prereviewId);
        return;
      case "prereview_dismiss":
        this.prereviews.dismiss(cmd.prereviewId, cmd.findingId);
        return;
      // MARK: guide — §79
      case "guide_start":
        return this.guide.start(cmd.paths, cmd.rewrite);
      case "guide_cancel":
        await this.guide.cancel(cmd.guideId);
        return;
      // ---- §22 MCP
      case "mcp_status":
        return this.mcpStatusReply();
      case "mcp_reconnect": {
        const name = validateServerRef(cmd.name);
        await this.mcpCall("reconnectMcpServer", (s) => s.reconnectMcpServer!(name), name);
        return this.mcpStatusReply();
      }
      case "mcp_toggle":
        return this.mcpToggle(validateServerRef(cmd.name), cmd.enabled !== false, cmd.scope === "repository" ? "repository" : "worktree");
      case "mcp_add":
        return this.mcpAdd(validateMcpName(cmd.name), validateMcpScope(cmd.scope), validateMcpConfig(cmd.config));
      case "mcp_remove":
        return this.mcpRemove(validateMcpName(cmd.name), validateMcpScope(cmd.scope), typeof cmd.file === "string" ? cmd.file : undefined);
      case "mcp_auth":
        await this.mcpAuth(validateServerRef(cmd.name));
        return;
      // ---- §23–27
      case "list_files":
        return this.listFiles(cmd.query, cmd.limit, cmd.filesOnly === true, cmd.includeIgnored === true);
      case "attachment_get":
        return this.attachmentGet(cmd.hash);
      case "set_model":
        await this.setModel(cmd.model, cmd.effort);
        return;
      case "rewind": {
        // MARK: wave5 w5-model — §43.4: the message an edit & retry sends (else the next one) is a retry.
        const before = this.autoRetry;
        this.autoRetry = "rewound";
        try {
          return await this.rewind(cmd.toTurn, cmd.mode, cmd);
        } catch (e) {
          if (this.autoRetry === "rewound") this.autoRetry = before;
          throw e;
        }
      }
      case "compact":
        await this.compact(cmd.focus);
        return;
      // ---- §29 peer messages
      case "peer_accept":
        await this.peerAccept(cmd.ids);
        return;
      case "peer_dismiss":
        await this.peerDismiss(cmd.ids);
        return;
      case "peer_set":
        await this.peerSet(cmd.mode);
        return;
      // ---- §31
      case "finish_review":
        this.guardReviewMutation();
        if (this.gate.reverting) throw new CommandRefused("reverting");
        if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
        if (this.gate.changedFiles.length === 0 && this.gate.reviewNotes.length === 0 && this.gate.stale === null) return;
        // §52.2: background work since B — the next turn starts from this B, so what it writes is still reviewed.
        this.gate.finishReview(this.bgCarry || (this.sessionState.backgroundTasks ?? []).length > 0);
        this.keptRequests.clear(); // §57.14: the round they asked about is over
        this.touch();
        return;
      case "keep_review":
        this.gate.stale = null;
        this.touch();
        return;
      // MARK: wave3 engine-agents
      case "agent_report":
        return this.agentReport(cmd.toolUseId);
      case "stop_agent":
        await this.stopAgent(cmd.toolUseId);
        return;
      case "task_stop": // §52
        await this.taskStop(cmd.taskId);
        return;
      case "task_background":
        return this.taskBackground(cmd.toolUseId);
      case "task_output":
        return this.taskOutput(cmd.taskId);
      // MARK: wave3 engine-session
      case "retry_extensions":
        await this.retryExtensions();
        return;
      case "cli_versions":
        return this.cliVersions();
      case "cli_sessions":
        return this.cliSessions();
      case "cli_session_import":
        await this.cliSessionImport(cmd.sessionId);
        return;
      // MARK: wave4 w4-history — §38.3
      case "transcript_page":
        return this.transcriptPage(cmd.sessionId, cmd.before, cmd.beforeAt, cmd.limit);
      case "transcript_search":
        return this.transcriptSearch(cmd.query, cmd.limit, cmd.perChat); // MARK: wave4c w4c-review — §41.3 perChat
      // MARK: wave4b w4b-bigturn — §39.1
      case "retry_save":
        await this.retrySave();
        return;
      case "history_cleanup":
        return this.historyCleanup(cmd.keep, cmd.apply === true);
      // MARK: wave4b w4b-follow — §39.4
      case "chat_move":
        await this.chatMove(cmd.path, cmd.interrupt === true, cmd.followUp);
        return;
      case "chat_receive":
        await this.chatReceive();
        return;
      // MARK: wave4d w4d-config — §42.3
      case "claude_md_read":
        return this.claudeMdRead(cmd.path);
      case "claude_md_write":
        return this.claudeMdWrite(cmd.path, cmd.text, cmd.baseSha);
      // MARK: wave5 w5-brain — §43.2
      case "brain":
        return this.brainSnapshot(cmd.watch);
      case "brain_read":
        return this.brainRead(cmd.name);
      // MARK: wave5 w5-graph — §43.3
      case "code_graph":
        return this.codeGraph.snapshot();
      case "code_graph_build":
        return this.codeGraph.startBuild();
      // MARK: wave6 w6-statusline — §44.2
      case "status_line":
        return this.statusLine.request(cmd.columns, cmd.visible);
      // MARK: code-browser — §47: read-only, any file of the project
      case "project_file": {
        const root = this.requireProject().root;
        const read = readProjectBytes(root, cmd.path);
        const file = projectFileLines(read);
        this.symbolIndex?.refresh([file.path]); // MARK: ide-nav — §65: a file read is a file the index re-checks
        this.navLsp().warm(file.path); // MARK: lsp — §73.2: a JS / TS / Vue file shown starts the server (its project loads)
        return { type: "project_file", ...file, edit: projectFileEdit(root, cmd.path, read, file, cmd.text === true) };
      }
      case "save_file": // §83
        return this.saveFile(cmd);
      case "list_dir": // MARK: file-tree (§84)
        return this.listDir(cmd.path);
      case "file_diagnostics": // MARK: diagnostics (§85.1)
        this.fileDiagnostics(cmd.path, cmd.version, cmd.text);
        return;
      case "build_check": // MARK: build-check (§85.3)
        return this.buildCheck.start();
      case "build_check_cancel": // answered at once: the run's end event says `cancelled`
        this.buildCheck.cancel();
        return;
      case "build_check_consent":
        if (typeof cmd.allow !== "boolean") throw new CommandRefused("invalid_consent");
        await this.buildCheck.setConsent(cmd.allow);
        return;
      case "lint_consent": // MARK: lint (§85.9)
        if (typeof cmd.allow !== "boolean") throw new CommandRefused("invalid_consent");
        this.lint.setConsent(cmd.allow);
        return;
      case "project_search": {
        const found = await searchProject(this.requireProject().root, { query: cmd.query, caseSensitive: cmd.caseSensitive, wholeWord: cmd.wholeWord, regex: cmd.regex, limit: cmd.limit });
        return {
          type: "project_search", query: found.query, ...(found.regex ? { regex: true as const } : {}), matches: found.matches, truncated: found.truncated,
          ...(found.timedOut ? { timedOut: true as const } : {}),
        };
      }
      // MARK: code-nav — §62: read-only, search-based
      case "find_definition": {
        const root = this.requireProject().root;
        const index = this.symbolIndex; // MARK: ide-nav — §65: containers from the index (files read on demand, never the whole build)
        const symbolsOf = index ? { symbolsOf: (p: string) => index.fileSymbols(p) } : {};
        // MARK: lsp — §73.3: the language server for a JS / TS / Vue file; §62 / §65 for everything else and as its fallback
        const exact = await this.navLsp().definition({ symbol: cmd.symbol, fromPath: cmd.fromPath, line: cmd.line, column: cmd.column, ...symbolsOf });
        if (exact.ok) {
          return { type: "definitions", symbol: exact.symbol, candidates: exact.candidates, truncated: false, source: "lsp", ...(exact.quickInfo ? { quickInfo: exact.quickInfo } : {}) };
        }
        return {
          type: "definitions",
          ...(await findDefinition(root, {
            symbol: cmd.symbol, fromPath: cmd.fromPath, line: cmd.line, column: cmd.column, receiver: cmd.receiver, ...symbolsOf,
          })),
          source: "grep", ...(exact.fallback ? { fallback: exact.fallback } : {}),
        };
      }
      case "find_references": {
        const root = this.requireProject().root;
        const index = this.symbolIndex;
        const exact = await this.navLsp().references({ // MARK: lsp — §73.3
          symbol: cmd.symbol, fromPath: cmd.fromPath, line: cmd.line, column: cmd.column, limit: cmd.limit,
          ...(index ? { symbolsOf: (p: string) => index.fileSymbols(p) } : {}),
        });
        if (exact.ok) return { type: "references", symbol: exact.symbol, hits: exact.hits, files: exact.files, truncated: exact.truncated, source: "lsp" };
        return {
          type: "references", ...(await findReferences(root, { symbol: cmd.symbol, fromPath: cmd.fromPath, limit: cmd.limit })),
          source: "grep", ...(exact.fallback ? { fallback: exact.fallback } : {}),
        };
      }
      // MARK: ide-nav — §65: read-only, lane "nav"
      case "document_symbols":
        this.requireProject();
        this.navLsp().warm(cmd.path); // MARK: lsp — §73.2
        return { type: "document_symbols", ...(await this.navIndex().documentSymbols(cmd.path)) };
      case "workspace_symbols":
        this.requireProject();
        return { type: "workspace_symbols", ...(await this.navIndex().search(cmd.query, cmd.limit, undefined, cmd.kinds)) };
      case "definition_preview":
        return { type: "definition_preview", ...definitionPreview(this.requireProject().root, cmd) };
      case "nav_index_build": {
        this.requireProject();
        const index = this.navIndex();
        void index.build(cmd.full === true).catch(() => undefined);
        return { type: "nav_index", index: index.state };
      }
      case "task_fetch": // MARK: task-start — §63
        return { type: "task_fetched", task: await this.taskFetch(cmd.ref) };
      case "task_read": // §75.2 (side lane)
        return this.taskRead(cmd.ref, cmd.server, cmd.fields);
      case "project_name": { // §69
        const parent = this.projectParent(cmd.parent);
        const name = projectSlug(typeof cmd.text === "string" ? cmd.text : "");
        return { type: "project_name", name, parent, path: freeProjectPath(parent, name) };
      }
      case "project_create": // §69
        return { type: "project_created", path: await this.projectCreate(cmd.name, cmd.parent) };
      case "project_match": // §69
        return { type: "project_matches", ...(await matchProjects(typeof cmd.ref === "string" ? cmd.ref : "", Array.isArray(cmd.paths) ? cmd.paths : [])) };
      case "project_clone_preview": // §74
        return await this.projectClonePreview(cmd.url, cmd.name, cmd.parent, cmd.paths);
      case "project_clone":
        return { type: "project_cloned", path: await this.projectClone(cmd.url, cmd.name, cmd.parent, cmd.branch) };
      case "project_clone_cancel":
        this.cloneRun?.cancel();
        return;
      case "shutdown":
        return;
      default:
        throw new CommandRefused(`unknown command: ${String((cmd as { type?: unknown }).type)}`, { code: "unknown_command" });
    }
  }

  /**
   * `set_permission_mode` (docs/M20-MODES.md): switches the live session's mode and persists it per
   * project. Refused (`session_busy`) while a session starts or a turn's changes are collected / reverted. While a turn
   * runs (§39.5) a switch among default / acceptEdits / auto goes to the CLI at once and applies from its next tool call,
   * as Shift+Tab in the terminal (cards already open stay the user's); one into or out of plan mode waits for the turn's
   * end (`session_busy`). Files are collected at the turn's end in every mode, and our PreToolUse rules (the budget deny,
   * the git card of §46) run before mode evaluation, so they still apply in every mode.
   */
  private async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (!isPermissionMode(mode)) throw new CommandRefused("invalid_mode");
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (this.sessionState.starting || this.gate.collecting || this.gate.reverting) throw new CommandRefused("session_busy");
    const turnRuns = this.gate.running || session.isTurnActive;
    if (turnRuns && (mode === "plan" || this.sessionState.permissionMode === "plan")) throw new CommandRefused("session_busy");
    const before = this.sessionState.permissionMode;
    await session.setPermissionMode(mode);
    // MARK: wave6 w6-terminal — §44.1: into plan mode the mode before it is kept (approving the plan can go back to it).
    this.sessionState.prePlanMode = mode !== "plan" ? null : before !== "plan" ? before : this.prePlanModeNow();
    this.sessionState.permissionMode = mode;
    this.planByClaude = false;
    this.persistSessions();
    this.touch();
  }

  // MARK: wave6 w6-terminal — §44.1

  /** While the chat is in plan mode, the mode before it (null outside plan mode, or when unknown). */
  private prePlanModeNow(): PermissionMode | null {
    return this.sessionState.permissionMode === "plan" ? this.sessionState.prePlanMode ?? null : null;
  }

  /** The mode approving a plan switches to when the answer names none: back to auto when the chat came from it, else default. */
  private planReturnMode(): PermissionMode {
    return this.prePlanModeNow() === "auto" ? "auto" : "default";
  }

  /**
   * The user's mode: the one stored for the project and a new chat starts in — while Claude's own plan mode runs, the mode
   * before it (Claude chose plan mode for this conversation, the user did not choose it for the project).
   */
  private userMode(): PermissionMode {
    return this.planByClaude ? this.prePlanModeNow() ?? this.sessionState.permissionMode : this.sessionState.permissionMode;
  }

  /** A new chat's session slice: the user's mode (a plan mode they picked keeps the mode before it); Claude's plan mode ends. */
  private freshSessionState(): EngineSlices["session"] {
    const mode = this.userMode();
    const fresh = emptySession(mode, mode === "plan" ? this.prePlanModeNow() : null);
    this.planByClaude = false;
    return fresh;
  }

  /** Sets a mode that comes from storage or another chat (never Claude's own plan mode; the mode before plan is unknown). */
  private restoreMode(mode: PermissionMode): void {
    this.sessionState.permissionMode = mode;
    this.sessionState.prePlanMode = null;
    this.planByClaude = false;
  }

  /**
   * `plan_response` (docs/M20-MODES.md): answers the `plan_proposed` card. Approving switches the
   * mode (default `"default"`), emits `plan_approved` and sends the follow-up instruction as a normal
   * `send` — so the review gate applies to the implementation turn. Rejecting stays in plan mode and
   * sends a "keep planning" nudge. Both clear `pendingPlan`.
   */
  private async planResponse(approve: boolean, mode?: PermissionMode, message?: string, into?: unknown, target?: unknown): Promise<void> {
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (this.sessionState.starting || this.gate.running || this.gate.collecting || this.gate.reverting || session.isTurnActive) {
      throw new CommandRefused("session_busy");
    }
    const pending = this.sessionState.pendingPlan;
    if (!pending) throw new CommandRefused("no_plan");
    if (mode !== undefined && !isPermissionMode(mode)) throw new CommandRefused("invalid_mode");
    // Everything the follow-up send checks is validated before the mode switches (§19.5): nothing changes on a refusal.
    const slices = this.slices();
    if (!canSend(slices)) throw new CommandRefused(`gate_closed:${blockedReason(slices) ?? "unknown"}`);
    const custom = typeof message === "string" && message.trim().length > 0 ? message : null;
    // MARK: wave4d w4d-plan — §42.1: implement in a fresh chat here, or hand the plan to another workbench (an unknown `into`: here).
    const where = approve && typeof into === "string" && (PLAN_INTO as readonly string[]).includes(into) ? (into as PlanInto) : null;
    // MARK: wave6 w6-terminal — §44.1: no `mode` → back to auto when the chat came from it (`planReturnMode`), else default.
    if (where === "new_chat") return this.planInNewChat(pending, mode ?? this.planReturnMode(), custom);
    if (where === "workbench") return this.planToWorkbench(pending, mode ?? this.planReturnMode(), target);
    const prevMode = this.sessionState.permissionMode;
    const prevPre = this.prePlanModeNow(); // MARK: wave6 w6-terminal — §44.1: put back with the mode on a failed follow-up
    const prevByClaude = this.planByClaude;
    const prevKeys = [...this.proposedPlanKeys];
    let text: string;
    if (approve) {
      let next = mode ?? this.planReturnMode();
      try {
        await this.setPermissionMode(next);
      } catch (e) {
        // MARK: wave6 w6-terminal — §44.1: back to an auto mode the CLI cannot run (another model, a policy): the plan runs
        // in the default mode instead, said as the usual notice — never a refusal the card would loop on.
        if (next !== "auto" || prevPre !== "auto" || !(e instanceof CommandRefused) || e.code !== "auto_mode_unavailable") throw e;
        next = "default";
        await this.setPermissionMode(next);
        const n = autoModeUnavailableNotice(next);
        this.notice(n.message, "session", { code: n.code, ...(n.detail ? { detail: n.detail } : {}) });
      }
      this.sessionState.pendingPlan = null;
      this.approvedPlan = { path: pending.path, plan: pending.plan };
      this.emit({ type: "plan_approved", mode: next, path: pending.path });
      this.planImplementNext = true; // MARK: wave5 w5-model (§43.4)
      this.touch();
      text =
        custom ??
        (pending.path !== null
          ? `Implement the approved plan at ${pending.path}.`
          : "Implement the plan you just proposed.");
    } else {
      this.sessionState.pendingPlan = null;
      this.touch();
      text = custom ?? "Keep planning — revise the plan; do not implement yet.";
    }
    let failure: unknown = null;
    let sent = false;
    const failsBefore = this.failCount;
    try {
      sent = await this.send(text);
    } catch (e) {
      failure = e;
    }
    if (sent) return;
    // The follow-up did not go out: put the plan card and the previous mode back so the user can answer again.
    if (this.sessionState.permissionMode !== prevMode) {
      try {
        await session.setPermissionMode(prevMode);
        this.sessionState.permissionMode = prevMode;
        this.sessionState.prePlanMode = prevPre; // MARK: wave6 w6-terminal (§44.1)
        this.planByClaude = prevByClaude;
        this.persistSessions();
      } catch (e) {
        this.log("warn", `plan_response: restoring permission mode ${prevMode} failed: ${errorMessage(e)}`);
      }
    }
    this.sessionState.pendingPlan = pending;
    if (approve) this.approvedPlan = null;
    for (const k of prevKeys) this.proposedPlanKeys.add(k);
    const reason = failure !== null ? errorMessage(failure) : this.failCount !== failsBefore && this.lastError ? this.lastError : "send_failed";
    this.fail(`The plan answer could not be sent to Claude (${reason}); the plan is still pending.`, false, "session", { code: "plan_followup_failed" });
    throw new CommandRefused(`plan_followup_failed:${reason}`, { code: "plan_followup_failed" });
  }

  /**
   * Offers a plan-mode plan to the client. Two sources (docs/M20-MODES.md): `ExitPlanMode` (CLI
   * 2.1.275+), whose text arrives with the call, and — for CLIs without the tool — the
   * `<home>/.claude/plans/<slug>.md` file the turn wrote, read back at `turn_end`. Both can happen
   * in one turn, so the same plan is only proposed once (by path and by content).
   */
  private proposePlan(planFiles: string[], planText?: string): void {
    if (this.sessionState.permissionMode !== "plan") return;
    const path = planFiles.length > 0 ? planFiles[planFiles.length - 1]! : null;
    let plan: string;
    if (planText !== undefined && planText.length > 0) {
      plan = planText.slice(0, MAX_PLAN_BYTES);
    } else if (path === null) {
      return;
    } else {
      try {
        plan = readFileSync(path, "utf8").slice(0, MAX_PLAN_BYTES);
      } catch (e) {
        this.log("warn", `plan file ${path} could not be read: ${errorMessage(e)}`);
        return;
      }
    }
    const keys = [...(path !== null ? [`path:${path}`] : []), `plan:${createHash("sha1").update(plan).digest("hex")}`];
    if (keys.some((k) => this.proposedPlanKeys.has(k))) return;
    for (const k of keys) this.proposedPlanKeys.add(k);
    const steps = planStepBriefs(plan); // MARK: wave4d w4d-plan — §42.1: the card's per-step notes
    this.sessionState.pendingPlan = { path, plan, at: new Date().toISOString(), steps };
    this.emit({ type: "plan_proposed", path, plan, steps });
  }

  // ------------------------------------------------------------------ MARK: wave4d w4d-plan — §42.1 plans you can review and follow

  /**
   * `plan_response {approve, into: "new_chat"}`: the plan is implemented in a fresh chat of this worktree, so a conversation
   * long research filled is not carried on. Checked like `session_new` before anything changes; the fresh chat's CLI starts
   * in the approved mode, its summaries follow the plan, and its first message names the plan file — a normal send through
   * the gate. A follow-up that does not go out leaves the plan pending in the fresh chat (`plan_followup_failed`).
   */
  private async planInNewChat(pending: PendingPlan, mode: PermissionMode, custom: string | null): Promise<void> {
    if (!isPermissionMode(mode) || mode === "plan") throw new CommandRefused("invalid_mode");
    this.guardSessionSwitch();
    const prevMode = this.sessionState.permissionMode;
    const prev = { pre: this.prePlanModeNow(), byClaude: this.planByClaude }; // MARK: wave6 w6-terminal (§44.1)
    this.sessionState.pendingPlan = null;
    this.proposedPlanKeys.clear();
    this.restoreMode(mode); // the fresh chat's CLI starts in it
    await this.switchSession(this.sessions!.create(), false);
    this.persistSessions();
    if (!this.session || !this.sessionState.open) return this.planRestore(pending, prevMode, "session_start_failed", prev);
    this.approvedPlan = { path: pending.path, plan: pending.plan };
    this.emit({ type: "plan_approved", mode, path: pending.path, into: "new_chat" });
    this.planImplementNext = true; // MARK: wave5 w5-model (§43.4)
    this.touch();
    let failure: unknown = null;
    let sent = false;
    const failsBefore = this.failCount;
    try {
      sent = await this.send(custom ?? implementPlanText(pending.path, pending.plan));
    } catch (e) {
      failure = e;
    }
    if (sent) return;
    const reason = failure !== null ? errorMessage(failure) : this.failCount !== failsBefore && this.lastError ? this.lastError : "send_failed";
    return this.planRestore(pending, prevMode, reason, prev);
  }

  /** The fresh chat's follow-up did not go out: the plan waits there on its card, in the mode it was proposed in. */
  private async planRestore(pending: PendingPlan, prevMode: PermissionMode, reason: string, prev = { pre: null as PermissionMode | null, byClaude: false }): Promise<void> {
    this.approvedPlan = null;
    this.sessionState.pendingPlan = pending;
    if (this.sessionState.permissionMode !== prevMode) {
      try {
        if (this.session) await this.session.setPermissionMode(prevMode);
        this.sessionState.permissionMode = prevMode;
        this.sessionState.prePlanMode = prev.pre; // MARK: wave6 w6-terminal (§44.1)
        this.planByClaude = prev.byClaude;
        this.persistSessions();
      } catch (e) {
        this.log("warn", `plan_response: restoring permission mode ${prevMode} failed: ${errorMessage(e)}`);
      }
    }
    this.touch();
    this.fail(`The plan answer could not be sent to Claude (${reason}); the plan is still pending.`, false, "session", { code: "plan_followup_failed" });
    throw new CommandRefused(`plan_followup_failed:${reason}`, { code: "plan_followup_failed" });
  }

  /**
   * `plan_response {approve, into: "workbench", path}`: the plan goes to another workbench of this repository (the client
   * created it and opens its window next). Its handoff is written into that worktree's git dir; that window's engine takes
   * it once on `open_project` and implements it in a fresh chat there. This chat stays as it is (its mode too) — only the
   * card is answered.
   */
  private async planToWorkbench(pending: PendingPlan, mode: PermissionMode, path: unknown): Promise<void> {
    if (!isPermissionMode(mode) || mode === "plan") throw new CommandRefused("invalid_mode");
    const cp = this.gate.checkpoint;
    const project = this.project;
    if (!cp || !project) throw new CommandRefused("no_project");
    const target = moveTarget(path, cp.root, await listWorktrees(cp.root));
    if ("refused" in target) throw new CommandRefused(await moveRefusal(target.refused, path, cp.root));
    const targetGitDir = await resolveGitDir(target.root).catch(() => null);
    if (!targetGitDir) throw new CommandRefused("not_a_worktree");
    const handoff: PlanHandoff = {
      version: 1,
      from: { path: project.root, name: basename(project.root) },
      planPath: pending.path,
      plan: pending.plan,
      mode,
      text: implementPlanText(pending.path, pending.plan),
      at: new Date().toISOString(),
    };
    await writePlanHandoff(targetGitDir, handoff);
    this.sessionState.pendingPlan = null;
    this.proposedPlanKeys.clear();
    this.log("info", `plan handed to ${target.root} (${mode})`);
    this.emit({ type: "plan_approved", mode: this.sessionState.permissionMode, path: pending.path, into: "workbench", target: target.root });
    this.touch();
  }

  /** A plan handed to this worktree: implemented in the fresh chat `loadSessions` made, once the session runs (else its card waits). */
  private afterPlanReceived(): void {
    const got = this.receivedPlan;
    this.receivedPlan = null;
    if (!got) return;
    this.approvedPlan = { path: got.planPath, plan: got.plan };
    this.log("info", `plan from ${got.from.path}: implementing in a fresh chat (${got.mode})`);
    if (!canSend(this.slices())) {
      this.sessionState.pendingPlan = { path: got.planPath, plan: got.plan, at: new Date().toISOString(), steps: planStepBriefs(got.plan) };
      this.touch();
      return;
    }
    this.emit({ type: "plan_approved", mode: got.mode, path: got.planPath, into: "workbench", from: got.from.path });
    this.planImplementNext = true; // MARK: wave5 w5-model (§43.4)
    void this.handle({ type: "send", text: got.text });
  }

  /**
   * §49: a task handed to this worktree: its text is the fresh chat's first message — a normal send through the gate — once
   * the session runs; when it cannot take a message the client gets the text back for the composer (`sent: false`).
   */
  private afterTaskReceived(): void {
    const got = this.receivedTask;
    this.receivedTask = null;
    if (!got) return;
    // MARK: task-start — §63: a draft is never sent; it waits in the composer (or the terminal's prompt) for the user.
    const sent = !got.draft && canSend(this.slices());
    this.log("info", `task from ${got.from.path}: ${sent ? "sent in a fresh chat" : got.draft ? "a draft for the composer" : "the session cannot take it yet — back to the composer"} (${this.sessionState.permissionMode})`);
    this.emit({ type: "task_started", text: got.text, mode: this.sessionState.permissionMode, from: got.from.path, sent, ...(got.draft ? { draft: true as const } : {}) });
    if (sent) void this.handle({ type: "send", text: got.text });
  }

  /** `plan_follow {path}`: the plan file this chat's summaries follow (kept with the chat); null / "" = the automatic sources. */
  private planFollow(path: unknown): void {
    const root = this.project?.root;
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!root || !meta) throw new CommandRefused("no_project");
    if (path === null || path === undefined || (typeof path === "string" && !path.trim())) {
      delete meta.planFile;
    } else {
      if (typeof path !== "string") throw new CommandRefused("invalid_plan_file", { code: "invalid_plan_file" });
      const abs = resolvePlanPath(path, root, homedir());
      if (readPlanFile(abs) === null) throw new CommandRefused(`invalid_plan_file:${path}`, { code: "invalid_plan_file" });
      meta.planFile = abs;
    }
    this.persistSessions();
    this.touch();
  }

  /** The open chat's plan sources, read back from its rows the first time they are needed after it was opened. */
  private chatPlanMemory(): ChatPlanMemory {
    if (this.chatPlan) return this.chatPlan;
    const mem: ChatPlanMemory = { first: null, named: [], todos: null, tasks: [], todoItems: null, lastTool: null, turnCalls: [] };
    const rows = this.transcript?.tail(PLAN_ROWS_SCAN) ?? [];
    const skipped = new Set(rows.flatMap((row) => (row.kind === "tool_result" && row.skipped ? [row.toolUseId] : []))); // §50: never ran
    for (const row of rows) {
      if (row.kind === "user_message") notePlanMessage(mem, row.text, row.mentions ?? []);
      else if (row.kind === "tool_use" && row.parentToolUseId === undefined && !skipped.has(row.id)) notePlanTool(mem, row.id, row.name, row.input);
    }
    this.chatPlan = mem;
    return mem;
  }

  /** Plan files `plan_follow` offers, read again (when the project opens, after a turn). */
  private refreshPlanCandidates(): void {
    const root = this.project?.root ?? this.gate.checkpoint?.root;
    this.planCandidateList = root ? planCandidates(root, join(claudeConfigDir(this.childEnv()), "plans")).map((p) => displayPlanPath(p, root)) : [];
  }

  /** `state.session.planSource`: what the next summary follows (no file is read here) and the plan files to choose from. */
  private planSourceSlice(): { planSource?: PlanSourceState } {
    const root = this.project?.root;
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!root || !meta) return {};
    const candidates = [...this.planCandidateList];
    const shown = (raw: string) => displayPlanPath(resolvePlanPath(raw, root, homedir()), root);
    let view: PlanSourceState;
    if (this.approvedPlan) view = { kind: "approved", ...(this.approvedPlan.path ? { path: this.approvedPlan.path } : {}), candidates };
    else if (meta.planFile) view = { kind: "file", path: shown(meta.planFile), chosen: true, candidates };
    else {
      const mem = this.chatPlanMemory();
      const named = mem.named[mem.named.length - 1];
      if (named) view = { kind: "file", path: shown(named), candidates };
      else if ((mem.todos?.length ?? 0) > 0 || mem.tasks.length > 0) view = { kind: "todos", candidates };
      else if (mem.first?.listed) view = { kind: "message", candidates };
      else if (mem.first && mem.first.mentions.length > 0) view = { kind: "request", candidates };
      else view = { kind: null, candidates };
    }
    if (view.kind === null && candidates.length === 0) return {};
    return { planSource: view };
  }

  /**
   * Without a plan approved here: what the chat itself planned — the plan file it chose (`plan_follow`) or named last, Claude's
   * to-do list, the first message's numbered list — else the first request's @mentioned files ("outside the request").
   */
  private followedPlan(files: string[]): PlanVsActual | null {
    const root = this.project?.root;
    if (!root) return null;
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    const mem = this.chatPlanMemory();
    const fromFile = (raw: string): PlanVsActual | null => {
      const abs = resolvePlanPath(raw, root, homedir());
      const text = readPlanFile(abs);
      if (text === null) return null;
      const steps = parsePlanSteps(text);
      return steps.length > 0 ? planView(steps, files, "file", abs, basename(abs)) : null;
    };
    const chosen = meta?.planFile ? fromFile(meta.planFile) : null;
    if (chosen) return chosen;
    for (const raw of [...mem.named].reverse()) {
      const v = fromFile(raw);
      if (v) return v;
    }
    const todos = mem.todos && mem.todos.length > 0 ? mem.todos : mem.tasks.map((t) => ({ text: t.text, done: t.done, body: t.body }));
    if (todos.length > 0) return planView(todos, files, "todos", null);
    if (!mem.first) return null;
    const listed = messageSteps(mem.first.text);
    if (listed) return planView(listed, files, "message", null);
    return requestScope(mem.first.text, mem.first.mentions, files);
  }

  // ------------------------------------------------------------------ settings / toolchain

  private applySettings(raw: Partial<Settings>): void {
    const before = this.settings;
    if (raw.permissionMode !== undefined && !isPermissionMode(raw.permissionMode)) throw new CommandRefused("invalid_mode");
    if (raw.peerInbound !== undefined && !isPeerInboundMode(raw.peerInbound)) throw new CommandRefused("invalid_peer_mode");
    const peerBefore = this.peerMode();
    // A client may omit fields (`hello` without `budget`): keys present but undefined keep the defaults.
    const partial = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) as Partial<Settings>;
    this.settings = { ...before, ...partial };
    if (partial.systemPromptAppend !== undefined) this.promptBudget = budgetNumbers(this.settings.budget); // MARK: wave4 w4-longwork (daily-18)
    if ("largeFileMB" in partial) setLargeFileLimit(largeFileBytes(partial.largeFileMB)); // MARK: wave4b w4b-bigturn (§39.1, live)
    if (partial.languageServer !== undefined) this.lsp?.setEnabled(partial.languageServer !== false); // MARK: lsp — §73 (live)
    if (partial.languageServer === false) this.diagnostics.clear(); // MARK: diagnostics — §85.1: nothing asked is answered
    if (partial.budget) this.session?.setBudget(partial.budget);
    if (partial.autoAllowReadOnlyBash !== undefined || partial.bashAllowPatterns !== undefined) {
      this.session?.setPermissionSettings({
        ...(partial.autoAllowReadOnlyBash !== undefined ? { autoAllowReadOnlyBash: partial.autoAllowReadOnlyBash } : {}),
        ...(partial.bashAllowPatterns !== undefined ? { bashAllowPatterns: partial.bashAllowPatterns } : {}),
      });
    }
    // §33.5: the user's rules switch on / off live (re-read from the settings files).
    if ((partial.applyUserAllowRules !== undefined || partial.applyUserBashRules !== undefined) && this.session && this.project) {
      this.userRules = sessionUserRules(this.readUserRules(this.ext?.loadUser ?? this.settings.loadUserSettings !== false), this.settings.applyUserAllowRules !== false, this.settings.applyUserBashRules !== false);
      this.session.setPermissionSettings({ userRules: this.userRules });
    }
    // §33.7: turning persistence on saves the current set, off removes the file.
    if (partial.persistSessionAllows !== undefined && partial.persistSessionAllows !== (before.persistSessionAllows !== false)) {
      if (partial.persistSessionAllows) this.saveAllows();
      else this.clearPersistedAllows();
    }
    // §33.1: queued requests a new pattern / rule now covers are answered.
    if (partial.autoAllowReadOnlyBash !== undefined || partial.bashAllowPatterns !== undefined || partial.applyUserAllowRules !== undefined || partial.applyUserBashRules !== undefined) this.resolveCoveredPermissions();
    // The mode of a LIVE session only changes through `set_permission_mode`; from the settings it
    // takes effect at the next session start (docs/M20-MODES.md).
    if (partial.permissionMode !== undefined && !this.session) this.restoreMode(partial.permissionMode);
    // §29: a project without its own `peer_set` follows the setting, live.
    if (peerFlag(this.peerMode()) !== peerFlag(peerBefore)) void this.applyPeerFlag();
    if (partial.ghHost !== undefined) this.pr.host = partial.ghHost.trim() || this.pr.host;
    if (partial.claudePath !== before.claudePath || partial.ghPath !== before.ghPath || partial.gitPath !== before.gitPath) {
      if (partial.claudePath !== undefined || partial.ghPath !== undefined || partial.gitPath !== undefined) {
        this.toolchainPromise = null;
      }
    }
    // MARK: wave6 w6-statusline — §44.2: the status line follows its two settings (and "my hooks off") live — when they
    // change, not whenever a client sends its whole settings again.
    const statusSwitches = (s: Settings) => `${s.showStatusLine !== false}|${s.allowedProjectStatusLine ?? ""}|${s.disableUserHooks === true}|${s.loadLocalSettings !== false}`;
    if (statusSwitches(before) !== statusSwitches(this.settings)) this.statusLine.settingsChanged();
  }

  private childEnv(): Record<string, string | undefined> {
    return { ...process.env, ...this.baseEnv, ...this.clientEnv };
  }

  private locate(): Promise<Toolchain> {
    if (!this.toolchainPromise) {
      const s = this.settings;
      this.toolchainPromise = locateToolchain(this.platform, this.childEnv(), {
        claude: s.claudePath,
        gh: s.ghPath,
        git: s.gitPath,
      }).then((tc) => {
        this.toolchain = { claude: tc.claude, gh: tc.gh, git: tc.git, claudeVersion: tc.claudeVersion, ghVersion: tc.ghVersion };
        this.toolchainPath = tc.path;
        if (tc.git) setGitPath(tc.git);
        this.touch();
        return tc;
      });
    }
    return this.toolchainPromise;
  }

  private async resolveGH(): Promise<ResolvedGH> {
    const tc = await this.locate();
    if (!tc.gh) throw new Error("gh CLI not found. Install GitHub CLI or set its path in Settings.");
    return { path: tc.gh, env: { ...this.childEnv(), PATH: tc.path } };
  }

  // ------------------------------------------------------------------ project lifecycle

  private async openProject(path: string, takeover: boolean): Promise<void> {
    await this.stopShell(); // §67.2
    this.cancelAutoRestart();
    await this.stopSideQueries();
    await this.side.load(null);
    if (this.parked) await this.disposeParked(this.parked, "another project opened"); // r2-chats-cards M33 (§9.1)
    await this.disposeBackgroundTerminals("another project opened"); // §57.10
    await this.stopSession();
    await this.releaseProjectLock();
    this.resetProjectState();
    this.touch();
    let cp: GitCheckpoint;
    const abort = new AbortController();
    this.openAbort = abort;
    try {
      cp = await openCheckpoint(path, abort.signal, { discover: true });
    } catch (e) {
      if (e instanceof OpenSupersededError) {
        this.log("info", "an open superseded by a newer one while its git did not answer");
        return;
      }
      if (e instanceof NotARepositoryError) {
        // §59: a folder tracked without git before goes straight to its hidden repository.
        if (hasShadowRepo(this.dataDir, shadowFolder(path))) {
          await this.openShadow(path, takeover, false);
          return;
        }
        this.gitInit = { path, candidates: findGitCandidates(path), looksUnsafe: looksUnsafeForGitInit(path) };
        this.touch();
        return;
      }
      this.fail(errorMessage(e), true, "git", { code: "project_open_failed" });
      return;
    } finally {
      if (this.openAbort === abort) this.openAbort = null;
    }
    await this.lockProject(cp, takeover);
    await this.adoptCheckpoint(cp, path);
  }

  /**
   * Writes `<gitdir>/reviewgate.lock` (docs/M10-WORKBENCHES.md). A live lock by another session
   * refuses the open with `locked_by_other_session:<pid>` and sets `state.lockConflict`; the lock is
   * advisory — `takeover` overwrites it and the other engine keeps running.
   */
  private async lockProject(cp: GitCheckpoint, takeover: boolean): Promise<void> {
    let dir: string;
    try {
      dir = await resolveGitDir(cp.root);
    } catch (e) {
      this.log("warn", `lock: ${errorMessage(e)}`);
      return;
    }
    let result: Awaited<ReturnType<typeof acquireLock>>;
    try {
      result = await acquireLock(dir, this.lockOwner, { takeover });
    } catch (e) {
      this.log("warn", `lock: ${errorMessage(e)}`);
      return;
    }
    if (!result.ok) {
      const c = result.conflict;
      this.lockConflict = { path: cp.root, pid: c.pid, since: c.since, client: c.client };
      this.touch();
      throw new CommandRefused(`locked_by_other_session:${c.pid}`);
    }
    this.lockedGitDir = dir;
  }

  private async releaseProjectLock(): Promise<void> {
    const dir = this.lockedGitDir;
    this.lockedGitDir = null;
    if (dir) await releaseLock(dir, this.lockOwner).catch(() => undefined);
  }

  private async initRepo(): Promise<void> {
    const pending = this.gitInit;
    if (!pending) throw new CommandRefused("git_init_not_needed");
    this.gitInit = null;
    this.touch();
    let cp: GitCheckpoint;
    try {
      await initRepository(pending.path);
      cp = await openCheckpoint(pending.path, undefined, { discover: true });
    } catch (e) {
      this.fail(errorMessage(e), true, "git", { code: "git_init_failed" });
      return;
    }
    await this.lockProject(cp, false);
    await this.adoptCheckpoint(cp, pending.path);
  }

  /** §59 `track_without_git`: the folder of `state.gitInit` is reviewed through a hidden repository (never a `.git` in it). */
  private async trackWithoutGit(confirm: boolean): Promise<void> {
    const pending = this.gitInit;
    if (!pending) throw new CommandRefused("git_init_not_needed");
    if (pending.looksUnsafe && !confirm) throw new CommandRefused("folder_unsafe");
    await this.openShadow(pending.path, false, true);
  }

  /**
   * §59: opens `path` on its hidden repository: created when missing, the size guard, a baseline of the folder as it is now
   * (kept as it was while a review of it waits — `restoreReview` brings that back), the choice remembered, then the open
   * goes on as for a repository. `fromPrompt` (`track_without_git`): a refusal keeps `state.gitInit`; a reopen that fails
   * shows the prompt again with the error.
   */
  private async openShadow(path: string, takeover: boolean, fromPrompt: boolean): Promise<void> {
    const folder = shadowFolder(path);
    let release: (() => void) | null = null;
    let gitDir: string;
    try {
      gitDir = await prepareShadowRepo(this.dataDir, folder);
      release = registerShadowRepo(folder, gitDir);
      const cp = new GitCheckpoint(folder);
      const head = await cp.head();
      if (head.sha !== null && (await loadReview(gitDir).catch(() => null)) !== null) await scanShadowFolder(folder);
      else {
        const b = await shadowBaseline(folder);
        this.log("info", `tracking ${folder} without git (${b.files} files, ${b.bytes} bytes${b.committed ? ", new baseline" : ""}; hidden repository ${gitDir})`);
      }
      await markShadowRepo(this.dataDir, folder);
    } catch (e) {
      release?.();
      const tooLarge = e instanceof FolderTooLargeError;
      const code = tooLarge ? "folder_too_large" : "track_failed";
      if (!fromPrompt) {
        this.gitInit = { path, candidates: findGitCandidates(path), looksUnsafe: looksUnsafeForGitInit(path) };
        this.fail(errorMessage(e), false, "git", { code });
        return;
      }
      this.log("warn", `track without git: ${errorMessage(e)}`);
      throw new CommandRefused(tooLarge ? `folder_too_large:${e.limit}` : `track_failed: ${errorMessage(e)}`, { code });
    }
    this.gitInit = null;
    this.shadow = { gitDir, release };
    this.touch();
    const cp = new GitCheckpoint(folder);
    try {
      await this.lockProject(cp, takeover);
    } catch (e) {
      this.releaseShadow();
      throw e;
    }
    await this.adoptCheckpoint(cp, path);
  }

  /** §59: the folder's git calls stop going to its hidden repository (the project closed or another one opens). */
  private releaseShadow(): void {
    this.shadow?.release();
    this.shadow = null;
  }

  private async adoptCheckpoint(cp: GitCheckpoint, path: string): Promise<void> {
    this.gate.checkpoint = cp;
    this.projectGitDir = await resolveGitDir(cp.root).catch((e) => {
      this.log("warn", `gitdir: ${errorMessage(e)}`);
      return null;
    });
    if (this.projectGitDir) {
      try {
        clearSaveTemps(saveTempDir(this.projectGitDir)); // §83.2: before a snapshot can see one beside its target
      } catch (e) {
        this.log("warn", `what a save left: ${errorMessage(e)}`);
      }
      const common = await commonDir(cp.root).catch(() => this.projectGitDir!);
      this.gate.refNs = refNamespace(this.projectGitDir, common);
      this.history = await loadHistory(this.projectGitDir);
      this.projectCommonDir = common; // MARK: wave3 engine-session (§36.5)
      this.autoAcceptRules = await loadAutoAcceptRules(common).catch(() => ({})); // MARK: wave4c w4c-trust (§41.2)
    }
    const current = await this.loadSessions();
    await this.restoreRememberedAllows();
    this.cachedCapabilities = this.projectGitDir ? await loadCapabilities(this.projectGitDir) : null;
    // MARK: wave3 engine-session — §36.5: a worktree without its own cache (a new workbench) replays the repository's.
    if (!this.cachedCapabilities && this.projectCommonDir && this.projectGitDir && !samePath(this.projectCommonDir, this.projectGitDir)) {
      this.cachedCapabilities = await loadCapabilities(this.projectCommonDir);
    }
    // §36.7: the repository's start history sets the init watchdog's adaptive limit.
    this.startHistory = this.projectCommonDir ? await loadStartHistory(this.projectCommonDir) : [];
    this.applyCachedCapabilities();
    // §59: a hidden repository's branch and identity are ReviewGate's own, never shown as the folder's.
    const [branch, remoteURL] = this.shadow ? [null, null] : await Promise.all([cp.branchName(), cp.remoteURL()]);
    this.codeGraph.reset(); // MARK: wave5 w5-graph — §43.3: another project's report, freshness and build are not this one's
    this.buildCheck.reset(); // MARK: build-check — §85.3: another project's check stops, unreported
    this.lint.reset(); // MARK: lint — §85.9: nor is another project's lint answered
    // MARK: r2-skills-side — §33.6 (M21): the repository every worktree of it shares (the clients' per-repository allow list).
    this.project = { path, root: cp.root, name: basename(path), branch, remoteURL, ...(this.projectCommonDir ? { commonDir: this.projectCommonDir } : {}), vcs: this.shadow ? "shadow" : "git" };
    this.statusLine.projectChanged(); // MARK: wave6 w6-statusline — §44.2: the last project's lines go now, a run of it stops
    // MARK: wave5 w5-brain — §43.2: the session's baseline of the memory folder (read in the background).
    this.refreshBrainDir();
    void this.subBrain.scan().catch(() => undefined);
    this.commitSlice.identity = this.shadow ? { name: null, email: null } : await gitIdentity(cp.root);
    this.startDiskWatch(); // MARK: wave4b w4b-bigturn (§39.1)
    this.touch();
    await this.restoreReview();
    await this.applyReceivedBaseline(); // MARK: wave4b w4b-follow — §39.4
    this.pruneHistoryRefs();
    this.pruneTurnRefs();
    this.pruneRangeRefs();
    this.fileIndex = new FileIndex(() => listRepoFiles(cp), () => listIgnoredFiles(cp));
    this.symbolIndex?.stop(); // MARK: ide-nav — §65: idle until a query needs it
    this.stopLsp(); // MARK: lsp — §73.2: a new project, a new server (started on first use)
    this.symbolIndex = new SymbolIndex({ root: cp.root, onChange: () => this.touch() });
    this.refreshPlanCandidates(); // MARK: wave4d w4d-plan (§42.1)
    if (this.gate.refNs === "main") void this.pruneWorktreeNamespaces(cp);
    this.restoreAgentHistory(); // MARK: wave4d w4d-agents2 (§42.4)
    this.emit(this.restoreEvent()); // MARK: wave4 w4-history — §38.3 (+ start / sessionId)
    await this.refreshBranches();
    await this.refreshWorkbenches(false);
    // §31: before the session starts — nothing may be awaited between the start and the reply, or a restart the start
    // queued (the §16 init-timeout fallback) would let a snapshot of the abandoned session out first. The engine's own
    // CLI processes are never listed (their parent is the engine), so the order does not change the result.
    await this.checkConcurrent("open");
    // MARK: wave2 check-engine — §35.4: a record is never resumed again (the CLI has no conversation for it).
    // MARK: wave4b w4b-follow — §39.4: a chat handed to another worktree is a record here (its conversation goes on there).
    if (current?.resumeFailed === true || current?.movedTo !== undefined || current?.continuedIn !== undefined) await this.startSession(path, null, this.recordOnlyId());
    else if (current && this.isResumable(current)) await this.startSession(path, current.id);
    else await this.startSession(path, null, current?.id ?? null);
    this.afterReceived(); // MARK: wave4b w4b-follow — §39.4 (nothing awaited after the start)
    this.afterPlanReceived(); // MARK: wave4d w4d-plan — §42.1
    this.afterTaskReceived(); // §49
  }

  /**
   * §31: other Claude Code processes whose cwd is this worktree (a terminal session, an IDE plugin, another app) write
   * into the same files; their changes reach the review as `external`. Checked when the project opens and on every
   * send: `state.gate.concurrentClaude`, plus `concurrent_claude` while there are any.
   */
  private async checkConcurrent(at: "open" | "send"): Promise<void> {
    const cp = this.gate.checkpoint;
    if (!cp) return;
    const own = this.ownCliPids(); // r2-chats-cards M33: a parked CLI is this window's too (§9.1)
    const sessions = await findConcurrentClaude({
      configDir: claudeConfigDir(this.childEnv()),
      root: cp.root,
      selfPid: process.pid,
      ...(own ? { excludePids: own } : {}),
    }).catch((e) => {
      this.log("warn", `concurrent Claude check: ${errorMessage(e)}`);
      return null;
    });
    if (sessions === null || this.gate.checkpoint !== cp) return;
    this.gate.concurrentClaude = sessions;
    if (sessions.length > 0) {
      this.log("warn", `${sessions.length} other Claude process(es) work in this worktree: ${sessions.map((s) => `${s.pid}${s.name ? ` (${s.name})` : ""}`).join(", ")}`);
      this.emit({ type: "concurrent_claude", at, sessions: sessions.map((s) => ({ ...s })) });
    }
    this.touch();
  }

  /** Shows the cached capabilities (`capabilitiesCached: true`) until the CLI's `session_info` replaces them (docs/M16-FRICTION.md). */
  private applyCachedCapabilities(): void {
    if (!this.cachedCapabilities || this.sessionState.capabilities !== null) return;
    this.sessionState.capabilities = this.cachedCapabilities;
    this.sessionState.capabilitiesCached = true;
    // MARK: wave3 engine-session — §36.5: the last session's `state` is not this one's (startSession sets it).
    if (this.cachedCapabilities.state !== undefined) {
      const { state: _state, ...cached } = this.cachedCapabilities;
      this.sessionState.capabilities = cached;
    }
  }

  // ------------------------------------------------------------------ chat sessions (docs/M15-POLISH.md)

  /**
   * Opens `<gitdir>/reviewgate/sessions/` (migrating the legacy transcript), picks the current session
   * from `reviewgate-session.json` (a new "New chat" when none) and binds its transcript. Returns the
   * current meta (null without a gitdir).
   */
  private async loadSessions(): Promise<SessionMeta | null> {
    const dir = this.projectGitDir;
    if (!dir) return null;
    const stored = await loadSessionState(dir);
    // The stored mode is restored as-is, `plan` included (docs/M20-MODES.md): the user may have parked here. A worktree
    // without one (a new workbench) starts as its repository's other worktrees ran last, then as the client says (§11).
    const sibling = stored.permissionMode === null && this.projectCommonDir ? await siblingWorktreeMode(dir, this.projectCommonDir) : null;
    this.restoreMode(stored.permissionMode ?? sibling ?? this.settings.permissionMode ?? "default");
    this.modelChoice = { ...(stored.model !== undefined ? { model: stored.model } : {}), ...(stored.effort !== undefined ? { effort: stored.effort } : {}) };
    this.peerChoice = stored.peerInbound;
    const idx = await SessionIndex.open(dir, stored.sessionId, (m) => this.log("warn", m));
    this.sessions = idx;
    const received = await this.takeIncoming(idx, dir); // MARK: wave4b w4b-follow — §39.4: a chat handed here is the current one
    // MARK: wave4d w4d-plan — §42.1: a plan handed here is implemented in a fresh chat, in the mode it was approved for (a
    // moved chat comes first: the plan waits for the next open).
    const planIn = received ? null : takePlanHandoff(dir);
    if (planIn) {
      this.receivedPlan = planIn;
      this.restoreMode(planIn.mode);
    }
    // §49: a task started here from another window gets a fresh chat too (a moved chat or a plan comes first: it waits).
    const taskIn = received || planIn ? null : takeTaskHandoff(dir);
    if (taskIn) {
      this.receivedTask = taskIn;
      if (taskIn.mode) this.restoreMode(taskIn.mode);
    }
    const existing = stored.sessionId ? idx.get(stored.sessionId) : undefined;
    // MARK: terminal-default — §57.7: a project with no chat gets the client's default kind; a plan or a task handed here
    // is sent for the user, so its fresh chat stays a chat.
    // MARK: task-start — §63: a draft task is the user's to send — its fresh chat is of the client's default kind.
    const current = received ?? (planIn || (taskIn && !taskIn.draft) ? idx.create() : undefined) ?? (taskIn?.draft ? idx.create(undefined, undefined, this.firstChatKind()) : undefined) ?? existing ?? idx.create(undefined, undefined, this.firstChatKind());
    this.openTabIds = [...new Set(stored.openTabIds.filter((id) => idx.get(id) !== undefined))];
    this.bindSession(current);
    await this.side.load(current.id);
    void this.side.pruneFiles(idx.list().map((m) => m.id)).catch(() => undefined);
    for (const n of await loadMcpPrefs(dir)) this.mcpDisabled.add(n);
    await this.loadMcpScopes(dir); // MARK: wave4d w4d-config (§42.3)
    return current;
  }

  /** Makes `meta` the current session: transcript, turn counter, tab, session file. */
  private bindSession(meta: SessionMeta): void {
    const idx = this.sessions!;
    this.currentSessionId = meta.id;
    if (!this.openTabIds.includes(meta.id)) this.openTabIds.push(meta.id);
    this.transcript = idx.transcript(meta.id);
    this.chatPlan = null; // MARK: wave4d w4d-plan — §42.1: read back from this chat's rows when needed
    this.turn = meta.turns;
    this.turnText = "";
    this.turnTextUnprompted = false;
    this.bindCheckpoints(meta.id);
    this.persistSessions();
  }

  /**
   * A session the CLI knows (§30): a message was sent to it, it reported its id (`cliKnown`, persisted — also for a turn
   * it ran on its own, e.g. a peer message), or its record file exists. Such a chat is resumed, never started again with
   * `--session-id` (the CLI refuses that: "Session ID … is already in use"). MARK: wave2 check-engine — §35.5:
   * `countLastUserText` false when that text may be a message the CLI never took (a resend after its restart).
   */
  private isResumable(meta: SessionMeta, countLastUserText = true): boolean {
    return meta.turns > 0 || (countLastUserText && meta.lastUserText !== null) || meta.cliKnown === true || this.confirmedSessionIds.has(meta.id) || this.cliHasRecord(meta.id);
  }

  /** The CLI's `<config>/projects/<cwd key>/<id>.jsonl` exists for the open project (a positive signal only, §30). */
  private cliHasRecord(id: string): boolean {
    const cwd = this.project?.path;
    return cwd ? cliSessionExists(cwd, id, this.childEnv()) : false;
  }

  private requireSession(id: string): SessionMeta {
    const meta = this.sessions?.get(id);
    if (!meta) throw new CommandRefused(this.sessions ? `unknown_session:${id}` : "no_project");
    return meta;
  }

  /**
   * `session_new` / `session_open` are refused while a turn, collection or revert is in flight (`session_busy` — the
   * clients hold such a switch and send it once the turn is over, §9) and after a failed collection (`collect_failed`,
   * the retry belongs here). r2-chats-cards M31: the review never holds a switch — pending files, notes (unsent too) and
   * files sent back with notes are worktree state that outlives the chat, so a new chat opens next to them.
   */
  private guardSessionSwitch(): void {
    if (!this.project || this.gitInit !== null || !this.sessions) throw new CommandRefused("no_project");
    if (this.sessionState.starting || this.gate.running || this.gate.collecting || this.gate.reverting) throw new CommandRefused("session_busy");
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
  }

  /** §57.7: the kind of a chat the engine makes by itself — `settings.newChatKind`, terminal only for a client that runs terminal chats. */
  private firstChatKind(): SessionKind | undefined {
    return this.settings.newChatKind === "terminal" && this.terminalClient() ? "terminal" : undefined;
  }

  /** §57.17: mac and test always run terminal chats; a windows client when its hello advertises `capabilities.terminalChat`. */
  private terminalClient(): boolean {
    const c = this.lockOwner.client;
    return c === "mac" || c === "test" || (c === "windows" && this.clientCaps.terminalChat === true);
  }

  /**
   * §57.10–57.15: the Stage 2 terminal features a client runs itself — background terminals, the permission bridge, the
   * status line tee, following / moving between worktrees, Request changes (it shows the queued request). The mac app (and
   * tests) run them all; a client capability (`hello`) opens one to another client that runs terminal chats (§57.17) —
   * Request changes with `capabilities.terminalRequestChanges`, the permission bridge with `terminalPermissionBridge`,
   * background terminals with `terminalBackground`, the status line tee with `terminalStatusLine`.
   */
  private terminalFeature(feature: TerminalFeature): boolean {
    const c = this.lockOwner.client;
    if (c === "mac" || c === "test") return true;
    if (!this.terminalClient()) return false;
    if (feature === "requestChanges") return this.clientCaps.terminalRequestChanges === true;
    if (feature === "permissionBridge") return this.clientCaps.terminalPermissionBridge === true;
    if (feature === "background") return this.clientCaps.terminalBackground === true;
    if (feature === "statusLine") return this.clientCaps.terminalStatusLine === true;
    return false;
  }

  /**
   * §57.13: the Windows tee's probe begins early (hello, the setting turned on), so the first terminal chat's spec rarely
   * waits for it — only on a Windows host, for a client that shows the status line, with the setting on: a user who turned
   * it off never gets a hidden PowerShell. A spawn probes by itself otherwise.
   */
  private startStatusTeeProbe(): void {
    if (!this.platform.isWindows || !this.terminalFeature("statusLine") || this.settings.terminalStatusLine === false) return;
    this.statusTeeProbe.start(windowsPowerShell(this.childEnv()), this.childEnv());
  }

  private async sessionNew(kind?: SessionKind): Promise<void> {
    // MARK: terminal-chat — §57.1: a terminal chat needs the app's PTY (Mac only in Stage 1).
    const terminal = kind === "terminal";
    if (terminal && !this.terminalClient()) {
      throw new CommandRefused(`terminal_unsupported:${this.lockOwner.client}`, { code: "terminal_unsupported" });
    }
    this.guardSessionSwitch();
    await this.switchSession(this.sessions!.create(undefined, undefined, terminal ? "terminal" : undefined), false);
  }

  /**
   * MARK: terminal-continue — §57.9: chat `sessionId`'s conversation goes on in a new terminal chat. Refused like a switch
   * (`session_busy`, `collect_failed`), for a client without terminal chats (`terminal_unsupported`), a terminal chat
   * (`not_a_chat`), a record (`chat_is_record`), a chat the CLI has no conversation of yet (`nothing_to_continue`) and while
   * files wait in the review (`review_pending` — accept or reject them first: the new chat's review starts from its own
   * first prompt). The chat's CLI — live or parked — stops first (two processes on one conversation conflict), the new chat
   * resumes it (`cliSessionId`), and the chat stays as a record that names it (`continuedIn`).
   */
  private async sessionContinueTerminal(sessionId: unknown): Promise<void> {
    if (!this.terminalClient()) throw new CommandRefused(`terminal_unsupported:${this.lockOwner.client}`, { code: "terminal_unsupported" });
    this.guardSessionSwitch();
    if (typeof sessionId !== "string" || !sessionId) throw new CommandRefused("unknown_session");
    const src = this.requireSession(sessionId);
    if (src.kind === "terminal") throw new CommandRefused(`not_a_chat:${src.id}`, { code: "not_a_chat" });
    if (src.resumeFailed === true || src.movedTo !== undefined || src.continuedIn !== undefined) {
      throw new CommandRefused(`chat_is_record:${src.id}`, { code: "chat_is_record" });
    }
    const known = src.cliKnown === true || this.confirmedSessionIds.has(src.id) || this.cliHasRecord(src.id);
    if (!isCliSessionId(src.id) || !known) throw new CommandRefused(`nothing_to_continue:${src.id}`, { code: "nothing_to_continue" });
    if (this.pathsUnderReview().size > 0) throw new CommandRefused("review_pending");
    const idx = this.sessions!;
    // Its CLI goes first: a parked one, or the live one (a switch would park it).
    const parked = this.takeParked(src.id);
    if (parked) await this.disposeParked(parked, "its conversation continues in a terminal chat");
    if (this.currentSessionId === src.id) await this.stopSession();
    await this.parkedGoing.get(src.id);
    const meta = idx.create(undefined, undefined, "terminal");
    meta.title = `${src.title}${CONTINUED_TITLE_SUFFIX}`;
    meta.cliSessionId = src.id;
    meta.cliKnown = true;
    meta.continuedFrom = src.id;
    src.continuedIn = meta.id;
    this.log("info", `continuing chat ${src.id} in terminal chat ${meta.id}`);
    await this.switchSession(meta, true);
    this.persistSessions();
  }

  private async sessionOpen(id: string): Promise<void> {
    this.guardSessionSwitch();
    const meta = this.requireSession(id);
    if (meta.id === this.currentSessionId) {
      this.emit(this.restoreEvent()); // MARK: wave4 w4-history — §38.3 (+ start / sessionId)
      return;
    }
    await this.switchSession(meta, this.isResumable(meta));
  }

  /**
   * Stops the live Claude session — or parks it, idle, for a while (§9.1) — binds `meta`, replays its transcript and
   * starts (resume or fresh with its id), or takes back the chat's own parked CLI when nothing about its start changed.
   */
  private async switchSession(meta: SessionMeta, resume: boolean): Promise<void> {
    const project = this.project!;
    await this.stopShell(); // §67.2: its row lands in the chat it ran in
    this.shellPending = [];
    this.steerResend = []; // §28: this chat's
    this.cancelAutoRestart();
    await this.stopSideQueries();
    const back = this.takeParked(meta.id);
    await this.parkOrStopSession();
    this.recordOnlyNext = null; // MARK: wave2 check-engine — §35.4: leaving a record before a turn made nothing
    this.sessionState = this.freshSessionState(); // MARK: wave6 w6-terminal — §44.1 (the user's mode; was: the same mode)
    this.sessionState.rememberedAllows = [...this.rememberedAllows];
    this.applyCachedCapabilities();
    this.hud = initialHud();
    this.chatLines = { added: 0, removed: 0 }; // MARK: wave6 w6-statusline (§44.2)
    this.contextWarned = false;
    this.agents.reset();
    this.budgetUsage = { ...ZERO_USAGE };
    this.autoRestartsThisTurn = 0;
    this.approvedPlan = null;
    this.bindSession(meta);
    await this.side.load(meta.id);
    this.restoreAgentHistory(); // MARK: wave4d w4d-agents2 (§42.4)
    this.touch();
    this.emit(this.restoreEvent()); // MARK: wave4 w4-history — §38.3 (+ start / sessionId)
    // MARK: terminal-chat — §57.10: the chat's own background terminal is current again (a record's ends).
    const bg = this.backgroundTerminals.get(meta.id);
    if (bg) {
      this.backgroundTerminals.delete(meta.id);
      if (meta.resumeFailed !== true && meta.movedTo === undefined && meta.continuedIn === undefined) return this.resumeBackgroundTerminal(bg, meta);
      await bg.dispose().catch(() => undefined);
    }
    // r2-chats-cards M33 (§9.1): the chat's own idle CLI, started the way a new one would be — no restart.
    if (back && meta.resumeFailed !== true && meta.movedTo === undefined && meta.continuedIn === undefined && back.key === this.launchKey()) return this.unpark(back);
    if (back) void this.disposeParked(back, "its start changed");
    await this.parkedGoing.get(meta.id); // its parked CLI is gone before a new one resumes the same conversation
    // MARK: wave2 check-engine — §35.4: a record shows its rows; the CLI starts fresh for whatever comes next.
    // MARK: wave4b w4b-follow — §39.4: a chat handed to another worktree opens as a record here.
    // MARK: terminal-continue — §57.9: a chat continued in a terminal chat is a record too.
    if (meta.resumeFailed === true || meta.movedTo !== undefined || meta.continuedIn !== undefined) await this.startSession(project.path, null, this.recordOnlyId());
    else if (resume) await this.startSession(project.path, meta.id);
    else await this.startSession(project.path, null, meta.id);
  }

  // ------------------------------------------------------------------ r2-chats-cards M33 — §9.1 the chat left keeps its CLI a while

  /** §9.1: what decides how a chat's CLI starts — a parked one is taken back only while this is the same. */
  private launchKey(): string {
    return JSON.stringify([
      this.project?.path ?? null, this.settings, this.extensionsFallback !== null, this.startModel(), this.peerMode(),
      this.peerSessionName(), this.clientEnv, this.sessionState.permissionMode, this.sessionState.prePlanMode,
    ]);
  }

  /** §9.1: the live CLI is idle and nothing of this chat's runs in it (no turn, task, card, plan, held message, fork). */
  private canPark(): boolean {
    const s = this.session;
    const st = this.sessionState;
    return this.parkIdleMs > 0 && s !== null && !this.closed && this.currentSessionId !== null
      && st.open && !st.starting && this.sessionStart.ready === true && !s.isTurnActive
      && !this.gate.running && !this.gate.collecting && !this.gate.reverting && this.externalTurn === null && this.adoptQueue === null
      && st.pendingPermissions.length === 0 && st.pendingPlan === null && (st.backgroundTasks ?? []).length === 0
      && this.agents.foregroundRunning === 0 && !this.agents.list.some((n) => n.isBackground && ["pending", "running", "paused"].includes(n.status))
      && this.heldPeers().length === 0 && this.recordOnlyNext === null && !this.openChatIsRecord() && this.checkpoints.pendingFork === null
      && this.terminal === null; // MARK: terminal-chat (§57): its CLI is the app's PTY — never parked, its token retired
  }

  /** The chat switched away from: its CLI parked, idle (the one parked before goes), else stopped as before. */
  private async parkOrStopSession(): Promise<void> {
    // MARK: terminal-chat — §57.10: an idle terminal chat keeps running in the background (its token stays live).
    const ts = this.terminal;
    if (ts && this.canParkTerminal(ts)) return this.parkTerminal(ts);
    const s = this.session;
    const chatId = this.currentSessionId;
    if (!s || !chatId || !this.canPark()) return this.stopSession();
    if (this.parked) void this.disposeParked(this.parked, "another chat's CLI took its place");
    const parked: ParkedSession = {
      chatId, session: s, key: this.launchKey(), slice: { ...this.sessionState },
      startedAt: this.sessionStartedAt, startName: this.sessionStartName, timer: null,
    };
    parked.timer = setTimeout(() => void this.disposeParked(parked, "idle"), this.parkIdleMs);
    parked.timer.unref?.();
    // Detached like a stop — nothing of it shows any more — but the process stays.
    this.stopMcpPolling();
    this.session = null;
    this.sessionStartedAt = null;
    this.sessionStartName = null;
    this.sessionState.open = false;
    this.startClock = null;
    this.endCapabilitiesStart();
    this.setPendingPermissions([]);
    this.endPeerState(); // as a stop: nothing of that chat's peers or tasks shows in the next one (none runs: canPark)
    this.parked = parked;
    this.log("info", `chat ${chatId}: its Claude Code process waits, idle, for ${Math.round(this.parkIdleMs / 1000)} s`);
  }

  /**
   * §57.10: the current terminal chat may run on in the background — the client runs background terminals, its PTY runs,
   * no review turn is open or being collected / reverted, no prompt is being adopted, no turn of another CLI is taken.
   */
  private canParkTerminal(ts: TerminalSession): boolean {
    return this.terminalFeature("background") && !this.closed && this.currentSessionId === ts.chatId && ts.state.running && !ts.isTurnActive
      && !this.gate.running && !this.gate.collecting && !this.gate.reverting && this.terminalAdopting === null && this.externalTurn === null
      && !this.openChatIsRecord();
  }

  /** §57.10: the current terminal chat goes to the background — detached like a stop, but its token and PTY stay. */
  private parkTerminal(ts: TerminalSession): void {
    ts.setBackground(true);
    this.backgroundTerminals.set(ts.chatId, ts);
    // Past the cap the one in the background longest ends (its token retired: the app ends its PTY).
    for (const id of [...this.backgroundTerminals.keys()].slice(0, Math.max(0, this.backgroundTerminals.size - this.maxBackgroundTerminals))) {
      void this.disposeBackgroundTerminals("too many background terminals", id);
    }
    this.stopMcpPolling();
    this.session = null;
    this.sessionStartedAt = null;
    this.sessionStartName = null;
    this.sessionState.open = false;
    this.startClock = null;
    this.endCapabilitiesStart();
    this.setPendingPermissions([]);
    this.endPeerState();
    this.log("info", `terminal chat ${ts.chatId}: its Claude Code keeps running in the background`);
  }

  /** §57.10: the chat's background terminal is current again — the same session and token; nothing is respawned. */
  private resumeBackgroundTerminal(ts: TerminalSession, meta: SessionMeta): void {
    ts.setBackground(false);
    ts.setBudget(this.settings.budget); // §54: it may have changed meanwhile
    this.session = ts;
    this.sessionStart = { resume: null, gotInfo: false, ready: true };
    this.sessionState.open = true;
    this.sessionState.starting = false;
    this.sessionState.sessionId = meta.id;
    this.log("info", `terminal chat ${meta.id}: back from the background (no restart)`);
    this.touch();
  }

  /** §57.10: ends a background terminal (its token retired: the app ends its PTY); every one when `chatId` is absent. */
  private async disposeBackgroundTerminals(why: string, chatId?: string): Promise<void> {
    for (const [id, ts] of [...this.backgroundTerminals]) {
      if (chatId !== undefined && id !== chatId) continue;
      this.backgroundTerminals.delete(id);
      this.log("info", `terminal chat ${id}: its background terminal ends (${why})`);
      this.keepRequest(ts);
      await ts.dispose().catch(() => undefined);
    }
    this.touch();
  }

  /** §57.14: the ending terminal's staged Request changes waits for its chat to be live again (with the next prompt). */
  private keepRequest(ts: TerminalSession): void {
    const q = ts.requestQueued;
    if (!q) return;
    // "All notes" means the ones unsent now: frozen, so it never takes notes written later or in a later review.
    const noteIds = q.noteIds ?? this.gate.reviewNotes.filter((n) => !n.sent).map((n) => n.id);
    if (noteIds.length === 0) return;
    this.keptRequests.set(ts.chatId, { ...q, via: "next_prompt", noteIds });
    this.log("info", `terminal chat ${ts.chatId}: Request changes kept until the chat is live again`);
  }

  /** The parked CLI of `chatId`, out of the parking (the caller takes it back or ends it); null when there is none. */
  private takeParked(chatId: string): ParkedSession | null {
    const p = this.parked;
    if (!p || p.chatId !== chatId) return null;
    if (p.timer) clearTimeout(p.timer);
    this.parked = null;
    return p;
  }

  /** The chat's own idle CLI is live again: what it reported before (id, model, capabilities) comes back with it. */
  private unpark(p: ParkedSession): void {
    const prev = p.slice;
    this.session = p.session;
    this.sessionStartedAt = p.startedAt;
    this.sessionStartName = p.startName;
    this.sessionStart = { resume: p.chatId, gotInfo: true, ready: true };
    this.sessionState = {
      ...this.sessionState,
      open: true,
      starting: false,
      sessionId: prev.sessionId,
      model: prev.model,
      capabilities: prev.capabilities,
      capabilitiesCached: prev.capabilitiesCached,
      extensions: prev.extensions,
      cli: prev.cli,
    };
    this.startMcpPolling(p.session);
    this.startPluginSync(p.session); // MARK: composer (§36.5)
    this.log("info", `chat ${p.chatId}: its Claude Code process taken back (no restart)`);
    this.touch();
  }

  /**
   * Ends a parked CLI (idle too long, its start changed, its chat went, the project closed, it began to work); resolves
   * once its process is gone — awaited wherever another CLI could take the same conversation next.
   */
  private disposeParked(p: ParkedSession, why: string): Promise<void> {
    if (p.timer) clearTimeout(p.timer);
    if (this.parked === p) this.parked = null;
    this.log("info", `chat ${p.chatId}: its parked Claude Code process ends (${why})`);
    const gone = p.session.dispose().catch(() => undefined).finally(() => {
      if (this.parkedGoing.get(p.chatId) === gone) this.parkedGoing.delete(p.chatId);
    });
    this.parkedGoing.set(p.chatId, gone);
    return gone;
  }

  /** Every CLI of this engine (the live one and a parked one): never "another Claude in this worktree" (§31.4, §36.9). */
  private ownCliPids(): Set<number> | null {
    // §57: a terminal chat's session carries its PTY's claude pid (`terminal_started`); §57.10: so do the background ones.
    const pids = [this.session?.pid, this.parked?.session.pid, ...[...this.backgroundTerminals.values()].map((t) => t.pid)].filter((p): p is number => p !== undefined);
    return pids.length > 0 ? new Set(pids) : null;
  }

  // MARK: terminal-chat (§57)

  /** The live session when the current chat is a terminal chat. */
  private get terminal(): TerminalSession | null {
    return this.session instanceof TerminalSession ? this.session : null;
  }

  /** §57.1: the current chat's terminal session, or `terminal_not_current`. */
  private requireTerminal(sessionId: string): TerminalSession {
    const ts = this.terminal;
    if (!ts || ts.chatId !== sessionId || this.currentSessionId !== sessionId) {
      throw new CommandRefused(`terminal_not_current:${sessionId}`, { code: "terminal_not_current" });
    }
    return ts;
  }

  /** §57.2: a terminal chat starts nothing — its session only waits for the hooks of the PTY the app runs. */
  private async startTerminalSession(meta: SessionMeta, cwd: string): Promise<void> {
    this.sessionStart = { resume: null, gotInfo: false };
    const ts: TerminalSession = new TerminalSession({
      chatId: meta.id,
      cliSessionId: meta.cliSessionId ?? meta.id,
      cwd,
      ignorePatterns: [...this.settings.ignorePatterns],
      // A little longer than the engine's own bound, so the prompt gets the engine's reason, not the session's.
      promptWaitMs: this.terminalPromptWaitMs + 10_000,
      plansDir: join(claudeConfigDir(this.childEnv()), "plans"),
      ...(meta.cliConfigDir ? { configDir: meta.cliConfigDir } : {}), // §57.16
      scratchDirs: defaultScratchDirs(),
      reviewPaths: () => this.pathsUnderReview(), // MARK: terminal-guard (§57.8)
      userSaves: this.gate.userSaves, // §83.3
      reviewFirst: () => this.reviewFirstHoldNow(), // §64
      // §57.14: the notes go with the running turn's Stop (marked sent with it); back when the answer never went out.
      // §64: that turn is a change request from then on — it may edit.
      stopFeedback: (q) => {
        if (this.session !== ts || !this.gate.running) return "later";
        const taken = this.gate.takeNotesForStop(this.turn, q.noteIds, q.extra);
        if (taken) this.reviewFirstRequestTurn = this.turn;
        return taken;
      },
      budget: this.settings.budget, // §54
      // §57.15: the setting (default on) and a client that answers the dialogs.
      permissionBridge: () => this.settings.terminalPermissionBridge !== false && this.terminalFeature("permissionBridge"),
      // §57.15: "Allow and follow" only for a client that moves terminal chats (§57.12).
      bridgeFollow: () => this.terminalFeature("worktreeMove"),
      stopFeedbackLost: (ids) => {
        this.gate.untakeNotesForStop(ids);
        this.touch();
      },
      emit: (ev) => this.onSessionEvent(ts, ev),
      log: (level, msg) => this.log(level, msg),
    });
    this.session = ts;
    this.sessionState.open = true;
    this.sessionState.starting = false;
    this.sessionState.sessionId = meta.id;
    const kept = this.keptRequests.get(meta.id);
    if (kept) {
      this.keptRequests.delete(meta.id);
      ts.stageRequest(kept);
      this.log("info", `terminal chat ${meta.id}: Request changes staged again (next_prompt) — kept while the chat was not live`);
    }
    await ts.start();
    this.log("info", `terminal chat ${meta.id}: waiting for the app's terminal`);
    this.touch();
  }

  /** §57.1 / §57.3 `terminal_spec`: how the app starts claude — preflight, a fresh token (the previous one retired), argv. */
  private async terminalSpec(sessionId: string): Promise<TerminalSpecEvent> {
    const project = this.project;
    if (!project || this.gitInit !== null || !this.sessions) throw new CommandRefused("no_project");
    const ts = this.requireTerminal(sessionId);
    // §57.12: a terminal chat moved / continued elsewhere is a record here — no claude for it.
    const rec = this.requireSession(sessionId);
    if (rec.movedTo !== undefined || rec.continuedIn !== undefined) throw new CommandRefused(`chat_is_record:${sessionId}`, { code: "chat_is_record" });
    const tc = await this.locate();
    if (!tc.claude) throw new CommandRefused("cli_not_found", { code: "cli_not_found" });
    const version = parseCliVersion(tc.claudeVersion);
    if (version === null || compareVersions(version, MIN_TERMINAL_CLI) < 0) {
      throw new CommandRefused(`terminal_cli_too_old:${version ?? "unknown"} (needs ${MIN_TERMINAL_CLI})`, { code: "terminal_cli_too_old" });
    }
    const configDir = claudeConfigDir(this.childEnv());
    const managedPolicy = this.managedPolicyOverride ? this.managedPolicyOverride() : readManagedPolicy({ platform: this.platform.name, configDir });
    const managed = managedPolicy.settings;
    const known = this.requireSession(sessionId);
    // §57.16: the engine's config dir and the one the terminal was seen using — refused when either says hooks are off.
    let off: ReturnType<typeof hooksDisabled> = null;
    for (const dir of this.terminalConfigDirs(known)) off ??= hooksDisabled({ configDir: dir, projectDir: project.path, managed });
    if (off) throw new CommandRefused(`terminal_hooks_disabled:${off}`, { code: "terminal_hooks_disabled" });
    // §57.13: the client shows it and the user has not turned it off (Settings › Terminal).
    const tee = this.terminalFeature("statusLine") && this.settings.terminalStatusLine !== false ? await this.terminalStatusLine(managedPolicy) : null;
    const server = (this.hookServer ??= new HookServer((msg) => this.log("debug", msg)));
    await server.start();
    if (this.session !== ts || this.closed) throw new CommandRefused(`terminal_not_current:${sessionId}`, { code: "terminal_not_current" });
    const token = server.issue(ts);
    ts.setToken(token, (t) => server.retire(t));
    const meta = this.requireSession(sessionId);
    let cliId = meta.cliSessionId ?? meta.id;
    let resume = meta.cliSessionId !== undefined || this.isResumable(meta);
    if (resume && this.terminalCliGone(meta, cliId)) {
      // The CLI no longer has that conversation (purged): `--resume` would only end in "No conversation found", and every
      // Restart again. A fresh conversation under a new id — the chat keeps its own and resumes this one from now on.
      this.log("warn", `terminal chat ${sessionId}: Claude Code no longer has conversation ${cliId}; starting a new one`);
      cliId = randomUUID();
      resume = false;
      meta.cliSessionId = cliId;
      this.persistSessions();
    }
    const settings = hookSettings(server.url, {
      permissionRequest: this.terminalFeature("permissionBridge"),
      elsewhereTools: this.terminalFeature("background") || this.terminalFeature("worktreeMove"),
      statusLine: tee ? { ...tee, statusUrl: server.statusUrl } : null,
    });
    const mcpConfigFile = await this.terminalMcpConfigFile(meta);
    const argv = terminalArgv({ claude: tc.claude, id: cliId, resume, settingsJson: JSON.stringify(settings), mcpConfigFile });
    this.log("info", `terminal chat ${sessionId}: ${resume ? "resume" : "new"} spec issued (hooks on ${server.url})`);
    this.touch();
    return { type: "terminal_spec", sessionId, argv, env: terminalEnv({ [HOOK_TOKEN_ENV]: token }), cwd: project.path, resume };
  }

  /**
   * §57.14 `request_changes` in a terminal chat: staged, never typed into the TUI — `via: "stop"` while a review turn runs
   * (it reaches Claude as that turn's Stop block reason), else `via: "next_prompt"` once the review can take a request (it
   * goes with the next prompt the user sends, as a chat's request would). A turn an Esc stopped in a tool call
   * (`interruptSuspected`, no dialog open) gets no Stop: `next_prompt` at once. A later request joins a staged one (its
   * notes added — all notes when either names none; its text replaces the staged text).
   */
  private terminalRequestChanges(ts: TerminalSession, extra: string | null, noteIds?: readonly string[]): void {
    if (noteIds && !this.gate.hasUnsentNote(noteIds)) throw new CommandRefused("request_changes_unavailable:no_notes");
    if (this.gate.unsentNoteCount === 0) throw new CommandRefused("request_changes_unavailable:no_notes");
    const slices = this.slices();
    const { waiting, interruptSuspected } = ts.state;
    const open = ts.isTurnActive && this.gate.running;
    const interrupted = open && interruptSuspected && waiting === null;
    const via = open && !interrupted ? "stop" : interrupted || canRequestChanges(slices) ? "next_prompt" : null;
    if (!via) {
      const why = blockedReason(slices) ?? (this.gate.collectError !== null ? "collect_failed" : "no_review");
      throw new CommandRefused(`request_changes_unavailable:${why}`);
    }
    const prior = ts.requestQueued;
    const ids = !noteIds || (prior && prior.noteIds === null) ? null : [...new Set([...(prior?.noteIds ?? []), ...noteIds])];
    const text = extra && extra.trim() ? extra : (prior?.extra ?? null);
    ts.stageRequest({ via, noteIds: ids, extra: text, at: new Date().toISOString() });
    const why = interrupted ? "; the turn was interrupted — no Stop will come"
      : via === "stop" && waiting ? `; Claude Code waits for the user: ${waiting.kind}`
      : "";
    this.log("info", `terminal chat ${ts.chatId}: Request changes ${prior ? "restaged" : "staged"} (${via}${why})`);
    this.touch();
  }

  /** §57.14 `terminal_request_cancel`: unstages the chat's Request changes; refused `no_request_queued` when none is staged. */
  private terminalRequestCancel(sessionId: string): void {
    const ts = this.requireTerminal(sessionId);
    if (!ts.requestQueued) throw new CommandRefused("no_request_queued", { code: "no_request_queued" });
    ts.stageRequest(null);
    this.log("info", `terminal chat ${sessionId}: Request changes cancelled`);
    this.touch();
  }

  /**
   * §57.15 `terminal_permission_response`: answers one bridged dialog (allow once / deny); refused `permission_gone` when it
   * is no longer open (the TUI answered first, the CLI gave up), `follow_not_allowed` for `follow` on anything but
   * EnterWorktree, or from a client that does not move terminal chats (§57.12). `follow` with an allow: the main
   * agent's next EnterWorktree of this chat within 120 s moves the chat there.
   */
  private terminalPermissionResponse(cmd: { sessionId: string; requestId: string; allow: boolean; message?: string; follow?: boolean }): void {
    const ts = this.requireTerminal(cmd.sessionId);
    const entry = typeof cmd.requestId === "string" ? ts.permission(cmd.requestId) : undefined;
    if (!entry) throw new CommandRefused(`permission_gone:${String(cmd.requestId)}`, { code: "permission_gone" });
    const follow = cmd.follow === true && cmd.allow === true;
    if (follow && (entry.toolName !== "EnterWorktree" || !this.terminalFeature("worktreeMove"))) {
      throw new CommandRefused(`follow_not_allowed:${entry.toolName}`, { code: "follow_not_allowed" });
    }
    if (!ts.answerPermission(cmd.requestId, cmd.allow === true, typeof cmd.message === "string" ? cmd.message : undefined)) {
      throw new CommandRefused(`permission_gone:${cmd.requestId}`, { code: "permission_gone" });
    }
    if (follow) this.terminalFollowArm = { chatId: ts.chatId, until: Date.now() + TERMINAL_FOLLOW_ARM_MS };
    this.log("info", `terminal chat ${ts.chatId}: ${entry.toolName} ${cmd.allow ? "allowed" : "denied"} from the app${follow ? " (and followed)" : ""}`);
    this.touch();
  }

  /**
   * §57.11: in a worktree outside its main checkout, the `.mcp.json` servers above the main checkout as a `--mcp-config`
   * file (`<dataDir>/terminal-mcp/<chat>.json`, 0600: not on the command line, whose length is capped on Windows and which
   * other processes can read). Skipped: names the CLI loads by itself (user and local scope, its own walk), names settings
   * reject (`disabledMcpjsonServers`), names turned off in ReviewGate and ReviewGate's session-scope servers. `${VAR}` stays
   * for the CLI to expand. Null (and no file) when there is nothing to add or the files could not be read.
   */
  private async terminalMcpConfigFile(meta: SessionMeta): Promise<string | null> {
    const file = this.terminalMcpFile(meta.id);
    const main = this.outsideMainCheckout();
    let json: string | null = null;
    if (main) {
      try {
        const cwd = this.project!.path;
        const env = this.childEnv();
        const dirs = this.terminalConfigDirs(meta);
        const skip = await rejectedMcpjsonServers([
          ...dirs.map((d) => join(d, "settings.json")),
          join(cwd, ".claude", "settings.json"),
          join(cwd, ".claude", "settings.local.json"),
        ]);
        for (const d of dirs) for (const n of await knownMcpNames({ cwd, claudeJson: claudeJsonPath({ ...env, CLAUDE_CONFIG_DIR: d }) })) skip.add(n);
        for (const n of mcpOffNames(this.mcpToggles)) skip.add(n);
        for (const n of this.mcpSessionServers.keys()) skip.add(n);
        const found = await inheritedMcpServers(cwd, main, { skip, env, expand: false });
        json = terminalMcpConfig(found);
        if (json) this.log("info", `terminal chat ${meta.id}: ${found.size} MCP server(s) from .mcp.json files above ${main}`);
      } catch (e) {
        this.log("warn", `terminal: reading the .mcp.json files above the main checkout failed: ${errorMessage(e)}`);
      }
    }
    if (!json) {
      rmSync(file, { force: true });
      return null;
    }
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    chmodSync(dirname(file), 0o700); // an existing folder keeps its mode through mkdirSync
    writeFileSync(file, json, { mode: 0o600 });
    chmodSync(file, 0o600); // an existing file keeps its mode through writeFileSync
    return file;
  }

  /** §57.11: chat `chatId`'s `--mcp-config` file (it exists only while there are servers to add). */
  private terminalMcpFile(chatId: string): string {
    return join(this.dataDir, "terminal-mcp", `${chatId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  }

  /** §57.11: the `--mcp-config` files of these chats go (a deleted chat; the project closing — the next spawn writes its own). */
  private removeTerminalMcpFiles(chatIds: string[]): void {
    for (const id of chatIds) {
      try {
        rmSync(this.terminalMcpFile(id), { force: true });
      } catch (e) {
        this.log("warn", `terminal: could not remove the MCP config file of ${id}: ${errorMessage(e)}`);
      }
    }
  }

  /**
   * §57.13: the statusLine tee of a spawn — the user's own status line, its padding and refresh copied. Resolved from the
   * engine's own config dir, never one a hook named (§57.16); the project's own command only in a folder Claude Code
   * trusts (`.claude.json`) or when the user allowed that very command (§44.2), else the user's and the managed one. On a
   * Windows host the Windows tee, the user's command run as the CLI would run it (`statusShell`); null — no statusLine, the
   * user's own runs untouched — when the probe says this PowerShell cannot run it (statusTeeProbe.ts; tried again at the
   * next spawn) or the tee would be longer than WINDOWS_STATUS_TEE_MAX.
   */
  private async terminalStatusLine(managed: ManagedPolicy): Promise<Omit<NonNullable<HookSettingsOptions["statusLine"]>, "statusUrl"> | null> {
    const env = this.childEnv();
    const cwd = this.project?.path ?? null;
    const own = resolveStatusLine({
      configDir: claudeConfigDir(env),
      cwd,
      managed,
      allowedProjectSha: this.settings.allowedProjectStatusLine || null,
      trustProject: cwd !== null && folderTrusted({ projectPath: cwd, env }),
    }).config;
    const tee = {
      userCommand: own?.command ?? null,
      ...(own ? { padding: own.padding } : {}),
      ...(own?.refreshIntervalMs ? { refreshInterval: Math.max(1, Math.round(own.refreshIntervalMs / 1000)) } : {}),
    };
    if (!this.platform.isWindows) return tee;
    const powershell = windowsPowerShell(env);
    const why = await this.statusTeeProbe.run(powershell, env);
    if (why !== null) {
      this.log("warn", `terminal: the status line tee is left out — ${why}; Claude Code runs the user's status line itself (no cost shown)`);
      return null;
    }
    const shell = own ? await statusShell(own, env, this.platform) : null;
    const windows = { powershell, userShell: shell ? { file: shell.file, args: shell.args } : null };
    // The port is not known yet: the longest one stands in for it.
    if (statusLineTeeCommandWindows({ statusUrl: "http://127.0.0.1:65535/status", ...windows }).length > WINDOWS_STATUS_TEE_MAX) {
      this.log("warn", "terminal: the status line tee would be too long for the command line; Claude Code runs the user's status line itself (no cost shown)");
      return null;
    }
    return { ...tee, windows };
  }

  /** §57.16: the config dirs a terminal chat's CLI may use — the engine's, then the one its hooks showed (when another). */
  private terminalConfigDirs(meta: SessionMeta): string[] {
    const own = claudeConfigDir(this.childEnv());
    return meta.cliConfigDir && meta.cliConfigDir !== own ? [own, meta.cliConfigDir] : [own];
  }

  /**
   * §57.2 / §57.16: the CLI no longer has conversation `cliId` — it is in none of the config dirs the terminal may use, and
   * each of them says gone (its projects folder for the project exists without the record). Unknown is never gone.
   */
  private terminalCliGone(meta: SessionMeta, cliId: string): boolean {
    // §57.12: a moved chat's conversation is recorded under the folder it ran in before the move.
    const cwds = [this.project!.path, ...(meta.movedFrom?.path ? [meta.movedFrom.path] : [])];
    const envs = this.terminalConfigDirs(meta).map((dir) => ({ ...this.childEnv(), CLAUDE_CONFIG_DIR: dir }));
    if (envs.some((env) => cwds.some((cwd) => cliSessionExists(cwd, cliId, env)))) return false;
    return envs.every((env) => cwds.every((cwd) => cliSessionGone(cwd, cliId, env)));
  }

  /** §57.10: what a background terminal reports — ids and config dir go to its own chat; waits and state touch; nothing else. */
  private onBackgroundTerminalEvent(ts: TerminalSession, ev: SessionEvent): void {
    switch (ev.type) {
      case "terminal_session_id":
        this.onTerminalSessionId(ts.chatId, ev.sessionId);
        return;
      case "terminal_config_dir":
        this.onTerminalConfigDir(ts.chatId, ev.dir);
        return;
      case "terminal_attention":
        this.log("info", `background terminal chat ${ts.chatId} waits for the user (${ev.notificationType}): ${ev.message}`);
        this.touch();
        return;
      case "terminal_state":
        this.touch();
        return;
      default:
        this.log("debug", `background terminal chat ${ts.chatId}: ${ev.type} dropped`);
    }
  }

  /** §57.16: the terminal's hooks show the config dir its CLI really uses: kept on the chat for the next spec's checks. */
  private onTerminalConfigDir(chatId: string, dir: string): void {
    const meta = this.sessions?.get(chatId);
    if (!meta || meta.cliConfigDir === dir) return;
    meta.cliConfigDir = dir;
    this.log("info", `terminal chat ${chatId}: its Claude Code uses the config dir ${dir}`);
    this.persistSessions();
    this.touch();
  }

  /** §57: the TUI runs another CLI conversation (`/clear`, `/resume`): the chat resumes that one from now on. */
  private onTerminalSessionId(chatId: string, cliId: string): void {
    const meta = this.sessions?.get(chatId);
    if (!meta) return;
    if (cliId === meta.id) delete meta.cliSessionId;
    else meta.cliSessionId = cliId;
    meta.cliKnown = true;
    this.log("info", `terminal chat ${meta.id}: the terminal runs conversation ${cliId}`);
    this.persistSessions();
    this.touch();
  }

  /** Waits (≤ `deadline`) until no collection, revert or retry is in flight for the terminal's session. */
  private async terminalGateSettled(ts: TerminalSession, deadline: number): Promise<void> {
    const left = (): number => Math.max(0, deadline - Date.now());
    if (this.collection) await Promise.race([this.collection.catch(() => undefined), pause(left())]);
    while ((this.gate.collecting || this.gate.reverting || this.collectRetryPending()) && this.session === ts && Date.now() < deadline) await pause(50);
  }

  /**
   * §57.4: terminal prompts are adopted one at a time — a second one (the CLI gave up on the first, a forged hook) waits
   * for the one in flight within its own wait budget, or is blocked with TERMINAL_PROMPT_QUEUED_REASON.
   */
  private queueTerminalPrompt(ts: TerminalSession, ev: Extract<SessionEvent, { type: "terminal_prompt" }>): void {
    const deadline = Date.now() + this.terminalPromptWaitMs;
    const prior = this.terminalAdopting;
    const run = (async (): Promise<void> => {
      if (prior && !(await settlesWithin(prior, deadline - Date.now()))) {
        this.log("warn", "terminal prompt blocked: the previous prompt is still being adopted");
        if (this.session === ts) ts.answerPrompt(ev.seq, { ok: false, reason: TERMINAL_PROMPT_QUEUED_REASON });
        return;
      }
      await this.adoptTerminalPrompt(ts, ev, deadline);
    })();
    // The queue's tail settles when this one and every one before it did (a prompt refused early leaves the earlier one in
    // flight) — or at the latest TERMINAL_ADOPT_GRACE_MS after this prompt's own deadline: an adoption that never settles
    // (its prompt was blocked by its own timer long before) must not block every later prompt.
    const all = prior ? Promise.all([prior, run]).then(() => undefined) : run;
    const tail = settlesWithin(all, deadline + TERMINAL_ADOPT_GRACE_MS - Date.now()).then((settled) => {
      if (!settled) this.log("warn", "terminal: a prompt adoption never settled; the queue moves on");
    });
    this.terminalAdopting = tail;
    // Both handlers: a rejected adoption must not become an unhandled rejection (it would end the engine process).
    const clear = (): void => {
      if (this.terminalAdopting === tail) this.terminalAdopting = null;
    };
    void tail.then(clear, clear);
  }

  /**
   * §57.4: the user submitted a prompt in the TUI — taken as `send` takes a message, minus sending it: the collection in
   * flight first, the gate's checks, snapshot A (kept while a review stands), the review summary and unsent notes as the
   * hook's `additionalContext`, the turn's start. The hook waits for the answer; any failure blocks the prompt with why.
   */
  private async adoptTerminalPrompt(ts: TerminalSession, ev: Extract<SessionEvent, { type: "terminal_prompt" }>, deadline: number): Promise<void> {
    const answer = (a: PromptAnswer): boolean => this.session === ts && ts.answerPrompt(ev.seq, a);
    const trimmed = ev.prompt.trim();
    let started = false;
    let taken: SummaryPaths | null = null;
    let requested: Awaited<ReturnType<ReviewGate["prepareRequestChanges"]>> = null;
    let staged: TerminalRequestQueued | null = null;
    try {
      await this.terminalGateSettled(ts, deadline);
      if (this.session !== ts || this.closed) return void answer({ ok: false, reason: RETIRED_REASON });
      if (this.gate.running && !ts.isTurnActive) {
        // The session has no turn open but the gate still runs one (it was never closed): it ends now, then the prompt.
        this.log("warn", "terminal: a review turn without an open terminal turn ends before the next prompt");
        this.endTurnAbnormally("interrupted");
        await this.terminalGateSettled(ts, deadline);
        if (this.session !== ts || this.closed) return void answer({ ok: false, reason: RETIRED_REASON });
      }
      if (this.externalTurn !== null && this.adoptQueue === null) {
        // A terminal's only turn not ours is a write tool's while the engine takes it (§52.1, `adoptQueue`): with none
        // being taken, the mark is stale — the prompt proves the CLI is not in a turn. It ends, then the prompt.
        this.log("warn", "terminal: a prompt arrived with a turn Claude started still marked running and none being taken; it ends");
        this.externalTurn = null;
      }
      const slices = this.slices();
      if (!this.gate.checkpoint || !canSend(slices)) return void answer({ ok: false, reason: terminalBlockedReason(this.closedReason(slices)) });
      await this.followHeadMove();
      // A slash command keeps the review summary for the next real prompt (as `/compact` in a chat, §27).
      const command = trimmed.startsWith("/");
      // §64 `prompts`: a new prompt waits for the review — not one that carries a staged Request changes (§57.14).
      const reviewWaiting = this.reviewFirstWaitingNow();
      const held = ts.requestQueued && !command ? null : reviewFirstPromptDecision(this.reviewFirstModeNow(), reviewWaiting, trimmed);
      if (held) {
        this.log("info", "terminal prompt blocked: files wait for the review (review first: prompts)");
        return void answer({ ok: false, reason: held });
      }
      // §57.14: a staged Request changes goes with this prompt (a slash command keeps it staged): A kept, the noted files
      // `changesRequested`, the notes sent with this turn — the user's prompt is the turn's prompt.
      const queued = ts.requestQueued;
      if (queued && !command) {
        staged = queued;
        ts.stageRequest(null);
        requested = await this.gate.prepareRequestChanges(queued.extra, this.turn + 1, queued.noteIds ?? undefined);
        if (!requested) this.log("info", "terminal prompt: the staged Request changes has no notes left; the prompt goes alone");
        else this.log("info", `terminal chat ${ts.chatId}: Request changes delivered with the prompt`);
      }
      if (!requested) await this.gate.prepareAnswer(this.takeBgCarry());
      const keptA = requested !== null || this.gate.keepsTurnStart;
      this.gate.running = true;
      let tree: string;
      if (requested) tree = requested.checkpointTree;
      else {
        try {
          tree = await this.gate.snapshotStart();
        } catch (e) {
          this.gate.abortTurn();
          this.touch();
          this.log("warn", `terminal prompt refused: snapshot A failed: ${errorMessage(e)}`);
          return void answer({ ok: false, reason: `ReviewGate could not snapshot the project: ${firstLineOf(errorMessage(e))}` });
        }
      }
      const skippedAtStart = this.gate.snapshotSkipped;
      this.sessionState.pendingPlan = null;
      this.proposedPlanKeys.clear();
      let parts: string[];
      if (requested) parts = [requested.message];
      else {
        const sendParts = this.gate.beginSendParts(command);
        const { summary, notes } = sendParts;
        taken = sendParts.taken;
        // §64: files still wait — Claude knows the rule before it tries.
        const rule = reviewWaiting && !command ? reviewFirstContext(this.reviewFirstModeNow(), reviewWaiting) : null;
        parts = [summary, rule, notes].filter((p): p is string => p !== null);
      }
      // §54: the budget Claude was told in this terminal changed (it was told none at first) — said with the prompt.
      const budgetNote = command ? null : budgetChangeNote(ts.toldBudget, this.settings.budget);
      if (budgetNote) parts.push(budgetNote);
      const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
      if (!command) {
        this.commitSlice.lastUserText = trimmed;
        if (meta) {
          if (meta.title === NEW_CHAT_TITLE) meta.title = sessionTitle(trimmed);
          meta.lastUserText = trimmed;
        }
      }
      if (meta) {
        meta.updatedAt = new Date().toISOString();
        meta.cliKnown = true; // the CLI has this conversation now: the terminal resumes it from here on
        this.persistSessions();
      }
      this.beginTurn(trimmed);
      this.gate.snapshotSkipped = skippedAtStart;
      await this.noteTurnStartState();
      await this.startRecord(keptA ? null : tree);
      this.gate.noteTurnStart(this.turnRecord?.startTree ?? null); // §34.1: "this turn" starts here
      if (this.session !== ts) throw new Error("the terminal chat was left");
      started = true;
      const delivered = answer({ ok: true, additionalContext: parts.length > 0 ? parts.join("\n\n") : null, checkpointTree: this.turnHookTree(tree) });
      if (delivered && budgetNote) ts.toldBudget = budgetNumbers(this.settings.budget);
      if (!delivered && taken) {
        // The prompt no longer waited (blocked meanwhile, the CLI gave up): Claude never got the summary — the next one does.
        this.gate.restoreSummary(taken);
        this.log("info", "terminal prompt: its review summary never reached Claude; it goes with the next prompt");
      }
      this.touch();
      // §57.4: not awaited — the adoption (and the queue behind it) is done once the prompt has its answer.
      void this.checkConcurrent("send").catch((e: unknown) => this.log("debug", `terminal: the concurrent-CLI check failed: ${errorMessage(e)}`));
    } catch (e) {
      this.log("warn", `terminal prompt could not start a review turn: ${errorMessage(e)}`);
      if (!started && taken) this.gate.restoreSummary(taken);
      if (!started && requested) {
        // §57.14: the request never reached Claude — its notes are unsent again and it is staged as it was.
        this.gate.undoRequestChanges(requested.endTree);
        this.dropRecord();
        this.hud.turnStartedAt = null;
        this.setIdle();
        this.touch();
        if (staged && this.session === ts && !ts.requestQueued) ts.stageRequest(staged);
      }
      if (!started && this.gate.running) {
        this.gate.abortTurn();
        this.dropRecord();
        this.hud.turnStartedAt = null;
        this.setIdle();
        this.touch();
      }
      if (!started) answer({ ok: false, reason: `ReviewGate could not start the review: ${firstLineOf(errorMessage(e))}` });
    }
  }

  // MARK: wave2 check-engine — §35.4 record-only chats

  /** MARK: wave3 check-engine — §37.4: the open chat is a record (`resumeFailed`): the CLI no longer has its conversation. */
  private openChatIsRecord(): boolean {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    return meta?.resumeFailed === true || meta?.movedTo !== undefined || meta?.continuedIn !== undefined; // MARK: wave4b w4b-follow (§39.4), §57.9
  }

  /** The id the fresh CLI of the open record starts with — the same across restarts until a turn makes it a chat. */
  private recordOnlyId(): string {
    this.recordOnlyNext ??= randomUUID();
    return this.recordOnlyNext;
  }

  /**
   * The first turn from a record (a send, request_changes, peer_accept, or one the CLI starts by itself): its new chat is
   * created now — once, with the id its CLI runs under — and becomes current (its tab, an empty `transcript_restore`);
   * the record stays as it was. A no-op otherwise.
   */
  private adoptRecordOnly(): Promise<void> {
    const id = this.recordOnlyNext;
    const idx = this.sessions;
    if (id === null || !idx) return Promise.resolve();
    this.recordOnlyNext = null;
    this.bindSession(idx.get(id) ?? idx.create(id));
    this.emit({ type: "transcript_restore", items: [] });
    this.touch();
    // The record's side questions stay with it.
    return this.stopSideQueries().then(() => this.side.load(id)).catch((e: unknown) => this.log("warn", `side threads: ${errorMessage(e)}`));
  }

  /**
   * The CLI reported `reported` for the current session. Usually equal to the pre-chosen id; when it
   * differs (id not honoured, test double) the meta + transcript file follow the CLI's id.
   */
  private adoptReportedSessionId(reported: string): void {
    // MARK: wave2 check-engine — §35.4: a turn the CLI ran from a record (one it started by itself) is the new chat's.
    if (this.recordOnlyNext !== null) void this.adoptRecordOnly();
    const idx = this.sessions;
    const current = this.currentSessionId;
    this.confirmedSessionIds.add(reported);
    if (!idx || !current || current === reported) return;
    const meta = idx.get(current);
    if (!meta) return;
    idx.rename(current, reported);
    this.currentSessionId = reported;
    this.gate.renameSession(current, reported);
    if (this.history.some((e) => e.sessionId === current)) {
      for (const e of this.history) if (e.sessionId === current) e.sessionId = reported;
      this.saveHistoryFile();
    }
    this.openTabIds = [...new Set(this.openTabIds.map((id) => (id === current ? reported : id)))];
    this.transcript = idx.transcript(reported);
    if (this.projectGitDir) renameCheckpoints(this.projectGitDir, current, reported);
    this.side.rebind(reported);
    this.log("debug", `session ${current} is ${reported} according to the CLI`);
  }

  /** `reviewgate-session.json` (current id + open tabs) and `sessions/index.json`, serialized behind the persist chain. */
  private persistSessions(): void {
    const dir = this.projectGitDir;
    const idx = this.sessions;
    const id = this.currentSessionId;
    if (!dir || !idx || !id) return;
    const tabs = [...this.openTabIds];
    const mode = this.userMode(); // MARK: wave6 w6-terminal — §44.1: never Claude's own plan mode
    const choice = { ...this.modelChoice, ...(this.peerChoice ? { peerInbound: this.peerChoice } : {}) };
    this.persistChain = this.persistChain
      .then(async () => {
        await saveSession(dir, id, tabs, mode, choice);
        await idx.save();
      })
      .catch((e) => this.log("warn", `persist sessions: ${errorMessage(e)}`));
  }

  // MARK: wave4d w4d-agents2
  /** §42.4: `hud.turnModels` = the finished turn's models (none: cleared), `hud.sessionModels` their running sum. */
  private noteTurnModels(models: ModelCost[] | undefined): void {
    if (!models || models.length === 0) {
      delete this.hud.turnModels;
      return;
    }
    this.hud.turnModels = models.map((m) => ({ ...m }));
    this.hud.sessionModels = addModelCosts(this.hud.sessionModels ?? [], models);
  }

  /** Every turn end (normal or abnormal) accumulates into the current session's meta. */
  private noteTurnEnd(usage: TurnUsage | null): void {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!meta) return;
    meta.turns += 1;
    meta.costUSD += usage?.costUsd ?? 0;
    meta.updatedAt = new Date().toISOString();
    this.persistSessions();
  }

  /**
   * `refresh` (docs/M15-POLISH.md): `review` re-snapshots B and re-diffs while reviewing; `branches` /
   * `workbenches` (with per-worktree dirty) and the git identity while a project is open; `pr` /
   * `accounts` re-run `pr_list` (+ `pr_reload_comments`) / `accounts` on the PR lane — by default only
   * when the PR browser was used before. `scope` null = every applicable one.
   */
  private async refresh(scope: RefreshScope[] | null): Promise<void> {
    const wants = (s: RefreshScope) => scope === null || scope.includes(s);
    const cp = this.gate.checkpoint;
    if (wants("review")) {
      this.listingChanged();
      this.symbolIndex?.refresh(); // MARK: ide-nav — §65: every file whose mtime / size changed
      this.lsp?.filesChanged(); // MARK: lsp (§73.2)
      this.buildCheck.invalidate(); // MARK: build-check — §85.3: a wrapper or a build file may have come or gone
      this.lint.invalidate(); // MARK: lint — §85.9: an ESLint config or node_modules/eslint may have come or gone
    }
    if (cp && wants("review") && gatePhase(this.slices()) === "reviewing") {
      try {
        await this.followHeadMove(false);
        await this.gate.refresh();
      } catch (e) {
        this.fail(`Failed to refresh the review: ${errorMessage(e)}`, false, "git", { code: "refresh_failed" });
        throw new CommandRefused(errorMessage(e), { code: "refresh_failed" });
      }
      this.touch();
    }
    // MARK: wave4c w4c-trust — §41.2: [되돌리기] after a reject is offered only while the file is as the reject left it.
    if (cp && wants("review") && (await this.gate.recheckRejectUndo())) this.touch();
    if (cp && wants("branches")) await this.refreshBranches();
    if (cp && wants("workbenches")) await this.refreshWorkbenches(true, true); // wave4 w4-install: an explicit refresh re-checks all
    if (cp && !this.shadow && (wants("branches") || wants("workbenches"))) {
      this.commitSlice.identity = await gitIdentity(cp.root);
      this.touch();
    }
    const prUsed = this.pr.mine.length > 0 || this.pr.reviewRequested.length > 0 || this.pr.selected !== null;
    if (!this.shadow && (scope?.includes("pr") || (scope === null && prUsed))) {
      void this.handle({ type: "pr_list" });
      if (this.pr.selected) void this.handle({ type: "pr_reload_comments" });
    }
    if (scope?.includes("accounts") || (scope === null && this.pr.accounts.length > 0)) void this.handle({ type: "accounts" });
  }

  private async closeProject(): Promise<void> {
    await this.stopShell(); // §67.2
    this.cancelAutoRestart();
    await this.stopSideQueries();
    await this.side.load(null);
    if (this.parked) await this.disposeParked(this.parked, "the project closed"); // r2-chats-cards M33 (§9.1)
    await this.disposeBackgroundTerminals("the project closed"); // §57.10
    await this.stopSession();
    this.removeTerminalMcpFiles((this.sessions?.list() ?? []).filter((m) => m.kind === "terminal").map((m) => m.id)); // §57.11
    // Nothing pending: the persisted review has served its purpose (accepted files stay on disk).
    // Chained behind the in-flight writes so a late save cannot resurrect the file. (§34.4: sent notes do not count.)
    if (!this.gate.hasPendingReview && this.gate.unsentNoteCount === 0) {
      // The persisted review (and its round) goes away: the round is complete (accepted files stay on disk).
      if (!this.gate.isRequestingChanges) this.gate.completeRound();
      this.persistChain = this.persistChain.then(() => this.clearPersistedReview()).catch((e) => this.log("warn", `persist: ${errorMessage(e)}`));
    }
    await this.persistChain.catch(() => undefined);
    await this.releaseProjectLock();
    this.resetProjectState();
    this.touch();
  }

  // ------------------------------------------------------------------ review persistence (docs/PROTOCOL.md §8)

  /** Mirrors the gate to `<gitdir>/reviewgate-review.json` + `refs/reviewgate/*` after every mutation (serialized, best effort). */
  private persistReview(): void {
    this.prereviews.sync(); // MARK: wave3 engine-flow — §36.13: a fork whose round ended stops; a turn's own report joins its review
    this.guide.sync(); // MARK: guide — §79: so does a guide's
    const dir = this.projectGitDir;
    const cp = this.gate.checkpoint;
    if (!dir || !cp) return;
    if (this.gate.isFullyResolved) {
      this.persistChain = this.persistChain.then(() => this.clearPersistedReview()).then(() => this.saveOk("review")).catch((e) => this.log("warn", `persist: ${errorMessage(e)}`));
      return;
    }
    const review: PersistedReview = {
      ...this.gate.persisted(),
      lastUserText: this.commitSlice.lastUserText,
      sessionId: this.sessionState.sessionId,
      savedAt: new Date().toISOString(),
      ...this.runningTurnFiles(), // sweep2 f.1
    };
    this.reviewUpdatedAt = review.savedAt;
    this.persistChain = this.persistChain
      .then(async () => {
        if (this.gate.checkpoint !== cp) return;
        if (this.pinned.start !== review.turnStartTree || this.pinned.end !== review.turnEndTree) {
          await this.gate.pinRefs();
          this.pinned = { start: review.turnStartTree, end: review.turnEndTree };
        }
        // §34.1: the trees a diff range refers to (turn base, request tree, accepted trees, the held B).
        const rangeKey = this.gate.rangeTrees().join(" ");
        if (rangeKey !== this.pinnedRangeKey) {
          await this.gate.pinRanges();
          this.pinnedRangeKey = rangeKey;
        }
        // The round's trees (rejected proposals included) are pinned under its future history id.
        const partial = review.round ? completeRound(review.round) : null;
        const key = partial ? JSON.stringify(entryTreeRefs(this.gate.refNs, partial)) : "";
        if (partial && key !== this.pinnedRoundKey) {
          await this.pinEntryTrees(cp, partial);
          this.pinnedRoundKey = key;
        }
        // §31: HEAD at save time; the restore compares it with HEAD then (`gate.stale`).
        await saveReview(dir, { ...review, head: await cp.head().catch(() => null) });
        this.saveOk("review"); // MARK: wave4b w4b-bigturn (§39.1)
      })
      .catch((e) => this.saveFailed("review", e, "persist"));
  }

  private async clearPersistedReview(): Promise<void> {
    const dir = this.projectGitDir;
    if (!dir) return;
    await clearReview(dir);
    await this.gate.unpinRefs().catch((e) => this.log("warn", `unpin: ${errorMessage(e)}`));
    this.pinned = { start: null, end: null };
    this.pinnedRangeKey = "";
  }

  // ------------------------------------------------------------------ review history (docs/PROTOCOL.md §14)

  /** A finished round: appended (newest last, capped), its trees pinned, the refs of dropped entries deleted. */
  private recordHistory(entry: ReviewHistoryEntry): void {
    const dir = this.projectGitDir;
    const cp = this.gate.checkpoint;
    if (!dir || !cp) return;
    const { entries, dropped } = appendCapped(this.history, entry);
    this.history = entries;
    const ns = this.gate.refNs;
    this.persistChain = this.persistChain
      .then(async () => {
        await this.pinEntryTrees(cp, entry);
        await saveHistory(dir, entries);
        this.saveOk("history"); // MARK: wave4b w4b-bigturn (§39.1)
        for (const d of dropped) await cp.deleteRefsUnder(`${refPrefix(ns)}history/${d.id}/`);
      })
      .catch((e) => this.saveFailed("history", e, "persist history"));
  }

  private async pinEntryTrees(cp: GitCheckpoint, entry: ReviewHistoryEntry): Promise<void> {
    for (const { ref, sha } of entryTreeRefs(this.gate.refNs, entry)) await cp.pinRef(ref, sha);
  }

  private saveHistoryFile(): void {
    const dir = this.projectGitDir;
    if (!dir) return;
    const entries = [...this.history];
    this.persistChain = this.persistChain.then(() => saveHistory(dir, entries)).then(() => this.saveOk("history")).catch((e) => this.saveFailed("history", e, "persist history"));
  }

  /** Deletes `refs/reviewgate/<ns>/history/<id>/…` of ids that are neither in the history nor the round in progress. */
  private pruneHistoryRefs(): void {
    const cp = this.gate.checkpoint;
    if (!cp) return;
    const keep = new Set([...this.history.map((e) => e.id), ...(this.gate.round ? [this.gate.round.id] : [])]);
    const prefix = `${refPrefix(this.gate.refNs)}history/`;
    this.persistChain = this.persistChain
      .then(async () => {
        const out = await cp.git(["for-each-ref", "--format=%(refname)", prefix], { allowFailure: true });
        const ids = new Set(out.text.split("\n").map((l) => l.trim().slice(prefix.length).split("/")[0]).filter((id): id is string => !!id));
        for (const id of ids) if (!keep.has(id)) await cp.deleteRefsUnder(`${prefix}${id}/`);
      })
      .catch((e) => this.log("warn", `prune history refs: ${errorMessage(e)}`));
  }

  /**
   * Deletes `refs/reviewgate/wt-<name>/…` of linked worktrees that no longer exist (no
   * `<common>/worktrees/<name>`): their review / history pins would otherwise keep the trees forever.
   * Run on `open_project` of the main worktree and after `workbench_remove` / `workbench_prune`.
   */
  private pruneWorktreeNamespaces(cp: GitCheckpoint): Promise<void> {
    const run = this.persistChain.then(async () => {
      const common = await commonDir(cp.root);
      const refs = await cp.refsUnder("refs/reviewgate/");
      const admin = await readdir(join(common, "worktrees")).catch(() => [] as string[]);
      for (const ns of staleWorktreeNamespaces(refs, admin, common)) {
        await cp.deleteRefsUnder(refPrefix(ns));
        this.log("info", `pruned refs of removed worktree namespace ${ns}`);
      }
    });
    this.persistChain = run.catch((e) => this.log("warn", `prune worktree refs: ${errorMessage(e)}`));
    return this.persistChain;
  }

  /**
   * `history_diff`: the file's diff between the entry's pinned trees — the proposal (a rejected or partially
   * reverted file: the B that still held all of it), or with `final` the round's last B (what was left).
   */
  private async historyDiff(entryId: string, path: string, final = false): Promise<HistoryDiffEvent> {
    const cp = this.requireProject();
    // §34.4: the round in progress (`review_history.current`) diffs its A → reviewEndTree (or the file's endTree).
    const current = this.gate.round?.id === entryId ? this.gate.roundInProgress(this.reviewUpdatedAt) : null;
    const entry = this.history.find((e) => e.id === entryId) ?? current;
    if (!entry) throw new CommandRefused(`unknown_history_entry:${entryId}`);
    const file = entry.files.find((f) => f.path === path);
    if (!file) throw new CommandRefused(`not_in_history_entry:${path}`);
    const end = final ? entry.turnEndTree : file.endTree ?? entry.turnEndTree;
    if (!(await cp.hasObjects([entry.turnStartTree, end]))) throw new CommandRefused("history_trees_gone");
    const patch = await cp.patch(entry.turnStartTree, end, file.path, file.oldPath);
    const parsed = parseUnifiedDiff(patch);
    const { diff, truncated } = parsed.isBinary ? { diff: { ...parsed, hunks: [] }, truncated: false } : truncateDiff(parsed);
    // MARK: wave4 w4-history — §38.3: why the round changed it, from its chat's rows.
    const why = this.historyFileWhy(entry, file);
    return { type: "history_diff", entryId, path, diff, truncated, ...(final ? { final: true as const } : {}), why };
  }

  // MARK: wave4 w4-history — §38.3 history that lasts

  /** `transcript_restore` of the current chat: its last rows, the row index they start at and the chat. */
  private restoreEvent(): TranscriptRestoreEvent {
    const store = this.transcript;
    if (!store) return { type: "transcript_restore", items: [] };
    const w = readTranscriptWindow(store.path, null, TRANSCRIPT_RESTORE_ROWS);
    // An empty chat has nothing to page: the event stays as before §38.3.
    if (w.items.length === 0) return { type: "transcript_restore", items: [] };
    // MARK: wave4b w4b-tabs — §39.2: rows saved before the explore mark get it here
    return { type: "transcript_restore", items: markExplore(w.items), start: w.start, sessionId: this.currentSessionId };
  }

  // MARK: wave4d w4d-agents2
  /**
   * §42.4: "이전 턴" after a restart — the chat's finished agents rebuilt from its last rows (§38.3 keeps them) into an
   * empty tracker (a fresh engine, a chat just opened); a tracker that already has a history keeps its own.
   */
  private restoreAgentHistory(): void {
    const store = this.transcript;
    if (!store) return;
    try {
      const rows = readTranscriptWindow(store.path, null, TRANSCRIPT_PAGE_MAX).items;
      if (this.agents.restoreHistory(agentHistoryFromRows(rows, (abs) => this.repoRelative(abs)))) this.agentsChanged(false);
    } catch (e) {
      this.log("warn", `agent history from the rows: ${errorMessage(e)}`);
    }
  }

  /** `transcript_page`: rows of a chat (default the current one) before row `before`; kept agent reports stay out. */
  private transcriptPage(sessionId: unknown, before: unknown, beforeAt: unknown, limit: unknown): TranscriptPageEvent {
    const idx = this.sessions;
    if (!idx) throw new CommandRefused("no_project");
    const id = typeof sessionId === "string" && sessionId ? sessionId : this.currentSessionId;
    if (!id || !idx.get(id)) throw new CommandRefused(`unknown_session:${id ?? ""}`);
    const end = typeof before === "number" && Number.isFinite(before) && before >= 0 ? Math.floor(before) : null;
    const n = typeof limit === "number" && Number.isFinite(limit) ? Math.min(TRANSCRIPT_PAGE_MAX, Math.max(1, Math.floor(limit))) : TRANSCRIPT_PAGE_ROWS;
    const path = id === this.currentSessionId && this.transcript ? this.transcript.path : idx.transcript(id).path;
    const w = readTranscriptWindow(path, end, n, typeof beforeAt === "string" ? beforeAt : undefined);
    const items = markExplore(withoutReports({ type: "transcript_restore", items: w.items }).items); // MARK: wave4b w4b-tabs (§39.2)
    return { type: "transcript_page", sessionId: id, items, start: w.start, before: w.end };
  }

  /** `transcript_search`: per chat (newest first) its newest user message / Claude answer containing `query`. */
  private async transcriptSearch(query: unknown, limit: unknown, perChat?: unknown): Promise<TranscriptSearchEvent> {
    const idx = this.sessions;
    if (!idx) throw new CommandRefused("no_project");
    const q = typeof query === "string" ? query.trim().slice(0, TRANSCRIPT_SEARCH_MAX_QUERY) : "";
    const max = typeof limit === "number" && Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.floor(limit))) : TRANSCRIPT_SEARCH_HITS;
    const per = perChatOf(perChat); // MARK: wave4c w4c-review — §41.3: 1 = the §38.3 reply, unchanged
    const matches: TranscriptSearchMatch[] = [];
    if (q) {
      for (const meta of idx.list()) {
        if (matches.length >= max) break;
        const path = meta.id === this.currentSessionId && this.transcript ? this.transcript.path : idx.transcript(meta.id).path;
        if (per > 1) {
          const many = await readFile(path, "utf8").then((text) => searchTranscriptMany(text, q, per), () => null);
          if (many) matches.push({ sessionId: meta.id, title: meta.title, ...many });
          continue;
        }
        const m = await searchTranscriptFile(path, q);
        if (m) matches.push({ sessionId: meta.id, title: meta.title, ...m });
      }
    }
    return { type: "transcript_search", query: typeof query === "string" ? query : "", matches };
  }

  // MARK: wave4c w4c-review — §41.3 review leftovers

  /** `select_file {ignoreWhitespace}`: the range of `ev` diffed again with `-w` (a binary keeps its own reply). */
  private async ignoringWhitespace(ev: FileDiffEvent): Promise<FileDiffEvent> {
    const cp = this.gate.checkpoint;
    const file = this.gate.changedFiles.find((f) => f.path === ev.path);
    if (!cp || !file || ev.diff.isBinary || !ev.baseTree || !ev.endTree) return ev;
    const parsed = parseUnifiedDiff(await ignoreWhitespacePatch(cp, ev.baseTree, ev.endTree, file.path, file.oldPath));
    // Nothing but whitespace changed: still name the file (as an empty range does, §34.1).
    const named = parsed.hunks.length === 0 ? { ...parsed, oldPath: parsed.oldPath ?? file.oldPath ?? file.path, newPath: parsed.newPath ?? file.path } : parsed;
    markMechanical(named, file.path); // §81.2: a review diff, `-w` too
    await markLabels(named, cp, { oldPath: parsed.oldPath, oldTree: ev.baseTree, newPath: parsed.newPath, newTree: ev.endTree }); // §81.1
    const { diff, truncated } = truncateDiff(named);
    const meta = { ...(ev.diff.oldMode !== undefined ? { oldMode: ev.diff.oldMode } : {}), ...(ev.diff.newMode !== undefined ? { newMode: ev.diff.newMode } : {}), ...(ev.diff.similarity !== undefined ? { similarity: ev.diff.similarity } : {}) };
    return { ...ev, diff: { ...diff, ...meta }, truncated, ignoreWhitespace: true };
  }

  /** `history_file_lines`: the new side of `history_diff`'s diff, for "20줄 더 보기". */
  private async historyFileLinesEvent(entryId: string, path: string, final: boolean): Promise<FileLinesEvent> {
    const cp = this.requireProject();
    const current = this.gate.round?.id === entryId ? this.gate.roundInProgress(this.reviewUpdatedAt) : null;
    const entry = this.history.find((e) => e.id === entryId) ?? current;
    if (!entry) throw new CommandRefused(`unknown_history_entry:${entryId}`);
    const file = entry.files.find((f) => f.path === path);
    if (!file) throw new CommandRefused(`not_in_history_entry:${path}`);
    const view = await historyFileLines(cp, entry, file, final);
    return { type: "file_lines", scope: "history", path, entryId, ...view };
  }

  /** `pr_file_lines`: the open PR's file at its head commit (this repository's objects first, else GitHub). */
  private async prFileLinesEvent(filename: string): Promise<FileLinesEvent> {
    const head = this.pr.headOf(filename);
    if (!head) throw new CommandRefused(`unknown_pr_file:${filename}`, { code: "unknown_pr_file" });
    const bytes = await prHeadContent(this.gate.checkpoint, head.sha, filename, () => this.pr.fetchHeadContent(head, filename));
    const view = bytes === null ? { lines: [], isBinary: false, isTooLarge: true } : fileLinesOf(bytes);
    return { type: "file_lines", scope: "pr", path: filename, sha: head.sha, ...view };
  }

  /** `file_image`: a changed image of the review before (A) and after (the review's B). */
  private async fileImageEvent(path: string): Promise<FileImageEvent> {
    const cp = this.requireProject();
    const file = this.gate.changedFiles.find((f) => f.path === path);
    if (!file) throw new CommandRefused(`not_a_changed_file:${path}`);
    const mediaType = imageMediaType(file.path);
    if (!mediaType) throw new CommandRefused(`not_an_image:${path}`);
    const start = this.gate.turnStartTree;
    const end = this.gate.reviewEndTree;
    if (start === null || end === null) throw new CommandRefused("no_review");
    const oldPath = file.oldPath ?? null;
    const before = file.status === "A" ? null : await imageSide(cp, start, oldPath ?? file.path);
    const after = file.status === "D" ? null : await imageSide(cp, end, file.path);
    return { type: "file_image", path: file.path, oldPath, mediaType, old: before, new: after, endTree: end };
  }

  /** `history_diff.why`: the reason in the round's chat rows (null when they say nothing or the chat is gone). */
  private historyFileWhy(entry: ReviewHistoryEntry, file: ReviewHistoryEntry["files"][number]): FileWhy | null {
    const idx = this.sessions;
    const id = entry.sessionId;
    if (!idx || !id) return null;
    const path = id === this.currentSessionId && this.transcript ? this.transcript.path : idx.transcript(id).path;
    try {
      return historyWhy(readTranscriptRows(path), entry, file);
    } catch (e) {
      this.log("warn", `history why: ${errorMessage(e)}`);
      return null;
    }
  }

  /**
   * Commits that landed outside the app while the review stands (a pull, a merge, a checkout) go into A, so the list
   * keeps only Claude's changes (`ReviewGate.followHead`). `rediff`: re-diff here (the refresh command re-diffs itself).
   */
  private async followHeadMove(rediff = true): Promise<void> {
    if (gatePhase(this.slices()) !== "reviewing") return;
    try {
      if (!(await this.gate.followHead())) return;
      this.listingChanged(); // §84: a checkout / merge / reset outside the app may have changed the files
      this.log("info", "HEAD moved outside the app: its commits were carried into the review's start");
      if (rediff) await this.gate.refresh();
      this.touch();
    } catch (e) {
      this.log("warn", `follow HEAD: ${errorMessage(e)}`);
    }
  }

  /** `open_project`: rebuilds the gate from the persisted review when its trees are still pinned. */
  private async restoreReview(): Promise<void> {
    const dir = this.projectGitDir;
    if (!dir) return;
    const saved = await loadReview(dir);
    if (!saved) return;
    try {
      if (await this.gate.restore(saved)) {
        this.reviewUpdatedAt = saved.savedAt || this.reviewUpdatedAt;
        this.commitSlice.lastUserText = saved.lastUserText;
        this.log("info", `restored review from ${dir}: ${this.gate.changedFiles.length} file(s), ${this.gate.reviewNotes.length} note(s)`);
        await this.followHeadMove();
        await this.checkStale(saved);
        this.guide.restored(); // MARK: guide — §79 log
      } else {
        this.log("info", `stale review file in ${dir} ignored`);
        await this.clearPersistedReview();
      }
    } catch (e) {
      this.log("warn", `restore review: ${errorMessage(e)}`);
    }
    this.touch();
  }

  /**
   * §31: a restored review whose HEAD moved since it was saved (commits, a pull or a checkout while the app was
   * closed) or that is older than `STALE_REVIEW_MS` is stale: `state.gate.stale` until `keep_review` / `finish_review` /
   * the next turn. Whatever changed meanwhile is in the list as `external` either way.
   */
  private async checkStale(saved: PersistedReview): Promise<void> {
    const head = await this.readHead();
    const reasons: ("head_moved" | "old")[] = [];
    const before = saved.head ?? null;
    // A review that knows its A's HEAD (`baseHead`) followed the move itself (`followHeadMove`).
    if (!saved.baseHead && before && head && (before.sha !== head.sha || before.branch !== head.branch)) reasons.push("head_moved");
    const savedMs = Date.parse(saved.savedAt);
    if (Number.isFinite(savedMs) && this.now() - savedMs >= STALE_REVIEW_MS) reasons.push("old");
    if (reasons.length === 0) return;
    const externalFiles = this.gate.changedFiles.reduce((n, f) => (originOf(f) === "external" ? n + 1 : n), 0);
    this.gate.stale = { reasons, savedAt: saved.savedAt, savedHead: before, head, externalFiles };
    this.log("info", `restored review is stale (${reasons.join(", ")}; ${externalFiles} file(s) changed outside the app)`);
  }

  /** Appends one row to `<gitdir>/reviewgate-transcript.ndjson`. */
  private record(item: TranscriptRow): void {
    this.transcript?.append({ at: new Date().toISOString(), turn: this.turn, ...item } as TranscriptItem);
    // MARK: wave4b w4b-bigturn — §39.1: the store logged it already.
    if (this.transcript?.lastError) this.saveFailed("transcript", this.transcript.lastError, null);
    else if (this.transcript) this.saveOk("transcript");
  }

  // MARK: wave4b w4b-bigturn — §39.1 saves that fail and the free space

  /** A save failed: logged (`what` = the log's prefix, null when the caller logged it) and shown until its next good save. */
  private saveFailed(kind: SaveWhat, e: unknown, what: string | null): void {
    if (what !== null) this.log("warn", `${what}: ${errorMessage(e)}`);
    if (this.saveHealth.fail(kind, e)) this.touch();
    void this.checkDisk();
  }

  private saveOk(kind: SaveWhat): void {
    if (this.saveHealth.ok(kind)) this.touch();
  }

  /** Reads the project volume's free space; a state update only when it moved enough (`diskChanged`). */
  private async checkDisk(): Promise<void> {
    const root = this.project?.root ?? this.gate.checkpoint?.root;
    if (!root || this.diskReading) return;
    this.diskReading = true;
    try {
      const next = await readDiskSpace(root);
      if (diskChanged(this.disk, next)) {
        this.disk = next;
        this.touch();
      }
    } finally {
      this.diskReading = false;
    }
  }

  private startDiskWatch(): void {
    this.stopDiskWatch();
    void this.checkDisk();
    this.diskTimer = setInterval(() => void this.checkDisk(), 60_000);
    this.diskTimer.unref?.();
  }

  private stopDiskWatch(): void {
    if (this.diskTimer) clearInterval(this.diskTimer);
    this.diskTimer = null;
  }

  /** `retry_save`: the review, its history and the chat's checkpoints saved again; refused `save_failed` while one fails. */
  private async retrySave(): Promise<void> {
    this.saveHealth.ok("transcript"); // rows that failed are gone; the next row says whether appends work again
    this.persistReview();
    this.saveHistoryFile();
    this.saveCheckpointFile();
    await this.persistChain.catch(() => undefined);
    await this.checkDisk();
    this.touch();
    const v = this.saveHealth.view;
    if (v) throw new CommandRefused(`save_failed:${v.detail}`, { code: "save_failed" });
  }

  /** `history_cleanup`: counts (default) or removes the review rounds and checkpoint records beyond the newest `keep`. */
  private async historyCleanup(keepRaw: unknown, apply: boolean): Promise<HistoryCleanupEvent> {
    const cp = this.gate.checkpoint;
    const dir = this.projectGitDir;
    if (!cp || !dir) throw new CommandRefused("no_project", { code: "no_project" });
    // A running turn adds checkpoint records and may finish a round meanwhile: the files are rewritten only when idle.
    if (apply && (this.gate.running || this.gate.collecting)) throw new CommandRefused("session_running");
    const keep = cleanupKeep(keepRaw);
    const chat = this.currentSessionId;
    const run = this.persistChain.then(async () => {
      const plan = await planCleanup({ cp, gitDir: dir, ns: this.gate.refNs, history: this.history, keep, live: chat ? { chatId: chat, file: this.checkpoints } : null });
      if (apply) {
        await applyCleanup(cp, dir, this.gate.refNs, plan, (m) => this.log("warn", m));
        const dropped = new Set(plan.droppedHistory.map((e) => e.id));
        this.history = this.history.filter((e) => !dropped.has(e.id));
        const mine = chat ? plan.chats.find((c) => c.chatId === chat) : undefined;
        if (mine) this.checkpoints = { ...this.checkpoints, records: [...mine.file.records] };
        this.log("info", `history cleanup: ${plan.droppedHistory.length} round(s), ${plan.chats.reduce((n, c) => n + c.dropped, 0)} checkpoint(s), ${plan.refs.length} ref(s)`);
      }
      return plan;
    });
    this.persistChain = run.then(() => undefined, () => undefined);
    const plan = await run;
    if (apply) {
      this.touch();
      void this.checkDisk();
    }
    return {
      type: "history_cleanup",
      keep,
      rounds: plan.droppedHistory.length,
      checkpoints: plan.chats.reduce((n, c) => n + c.dropped, 0),
      refs: plan.refs.length,
      bytes: plan.bytes,
      kept: plan.keptHistory.length,
      applied: apply,
    };
  }

  /**
   * MARK: guide — §79.2: stops every side query, the guide's starts first: a guide start in progress (reading its patches)
   * would otherwise start its fork after `stopAll` took its list, and that fork would run on for a closed project or chat.
   */
  private async stopSideQueries(): Promise<void> {
    this.guide.stop();
    await this.side.stopAll();
  }

  private resetProjectState(): void {
    this.gate.reset();
    this.keptRequests.clear(); // §57.14: their notes were the closed project's
    this.guide.stop(); // MARK: guide — §79: no guide start of the closed project
    this.cancelGuidePersist();
    this.shellPending = []; // §67.2
    this.steerResend = []; // §28
    this.autoAcceptRules = {}; // MARK: wave4c w4c-trust (§41.2)
    this.gate.checkpoint = null;
    this.projectGitDir = null;
    this.transcript = null;
    this.sessions = null;
    this.currentSessionId = null;
    this.openTabIds = [];
    this.confirmedSessionIds.clear();
    this.fallbackFresh = false;
    this.recordOnlyNext = null; // MARK: wave2 check-engine (§35.4)
    this.turnText = "";
    this.turnTextUnprompted = false;
    this.pinned = { start: null, end: null };
    this.history = [];
    this.pinnedRoundKey = "";
    this.pinnedRangeKey = "";
    this.reviewUpdatedAt = null;
    this.toolCalls.clear();
    this.turnCommandIds = [];
    this.approvedPlan = null;
    this.extensionsFallback = null;
    this.ext = null;
    this.sessionStart = { resume: null, gotInfo: false };
    this.inUseResumed = null;
    this.forceResumeId = null;
    this.resumeNotice = null;
    this.autoRestartsThisTurn = 0;
    this.codeGraph.reset(); // MARK: wave5 w5-graph — §43.3: a build of the closed project stops with it
    this.buildCheck.reset(); // MARK: build-check (§85.3)
    this.lint.reset(); // MARK: lint (§85.9)
    this.project = null;
    this.statusLine.projectChanged(); // MARK: wave6 w6-statusline — §44.2: its lines go with it
    this.subBrain.close(); // MARK: wave5 w5-brain (§43.2)
    // MARK: wave4b w4b-bigturn (§39.1)
    this.stopDiskWatch();
    this.disk = null;
    this.saveHealth.clear();
    this.gitInit = null;
    this.releaseShadow(); // §59
    this.sessionState = emptySession(this.settings.permissionMode ?? "default");
    this.planByClaude = false; // MARK: wave6 w6-terminal (§44.1)
    this.rememberedAllows.clear();
    this.allowsKeyAt.clear();
    this.allowsClearSeen = 0;
    this.cachedCapabilities = null;
    this.hud = initialHud();
    this.chatLines = { added: 0, removed: 0 }; // MARK: wave6 w6-statusline (§44.2)
    this.agents.reset();
    this.budgetUsage = { ...ZERO_USAGE };
    this.branches = { list: [], isWorktreeDirty: false };
    this.syncFlags = { fetching: false, pulling: false, lastFetchAt: null, lastFetchError: null }; // MARK: git-sync (§68)
    this.lastFetchAttemptMs = Number.NEGATIVE_INFINITY;
    this.fetchInFlight = null;
    this.lastError = null;
    this.turn = 0;
    this.workbenches = emptyWorkbenches();
    this.lockConflict = null;
    this.commitSlice = emptyCommit();
    this.lastForkPoint = null;
    this.mcpDisabled.clear();
    // MARK: wave4d w4d-config — §42.3
    this.mcpToggles.worktreeOn.clear();
    this.mcpToggles.repoOff.clear();
    this.mcpRepoStamp = null;
    this.mcpAuthWaiting.clear();
    this.cliAgents = null;
    this.mcpSessionServers.clear();
    this.mcpInherited = new Map();
    this.mcpRestartRequired = false;
    this.mcpLast = [];
    this.mcpLastJson = "";
    this.fileIndex = null;
    this.fileTree = null; // MARK: file-tree — §84: another project's tree (or none): clients ask again
    this.treeVersion += 1;
    this.symbolIndex?.stop(); // MARK: ide-nav (§65)
    this.symbolIndex = null;
    this.stopLsp(); // MARK: lsp (§73.2)
    this.checkpoints = { version: 1, records: [] };
    this.turnRecord = null;
    this.modelChoice = {};
    this.contextWarned = false;
    this.peerInbox.clear();
    this.peerChoice = undefined;
    this.externalTurn = null;
    this.peerTurn = null;
    this.externalPeerEpisode = false;
    this.peerReleaseFailed.clear();
    // MARK: wave3 engine-session
    this.projectCommonDir = null;
    this.startHistory = [];
    this.startClock = null;
    this.waitingOn.reset();
    this.cancelExtensionsRetry();
    this.extRetry = { running: false, auto: "none", timer: null };
  }

  /** `resume` continues that Claude session; otherwise a fresh one, pre-named `sessionId` when given (docs/M15-POLISH.md). */
  private async startSession(cwd: string, resume: string | null = null, sessionId: string | null = null): Promise<void> {
    // MARK: terminal-chat — §57.2: a terminal chat's CLI is the app's PTY; the engine only takes its hooks.
    const current = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (current?.kind === "terminal") return this.startTerminalSession(current, cwd);
    this.sessionState.starting = true;
    this.setCapabilitiesState("starting"); // MARK: wave3 engine-session (§36.5)
    // §26: a rewind fork the CLI has not materialized yet starts as a fork again (whatever the caller asked for).
    const fork = this.checkpoints.pendingFork && this.currentSessionId ? { ...this.checkpoints.pendingFork, id: this.currentSessionId } : null;
    // A fork that dies before reporting in is a failed resume of the fork's own chat (→ a fresh chat, §8).
    this.sessionStart = { resume: fork ? fork.id : resume, gotInfo: false };
    if (fork) this.log("info", `forking session ${fork.sessionId} at ${fork.uuid} into ${fork.id}`);
    else if (resume) this.log("info", `resuming session ${resume}`);
    this.touch();
    try {
      const tc = await this.locate();
      if (!tc.claude) {
        this.fail("claude CLI not found. Install Claude Code or set its path in Settings.", true, "engine", { code: "cli_not_found" });
        return;
      }
      const launchProblem = claudeLaunchProblem(tc.claude, this.platform.isWindows);
      if (launchProblem) {
        this.fail(launchProblem, true, "engine", { code: "cli_not_executable" });
        return;
      }
      this.noteCliVersionOf(parseCliVersion(tc.claudeVersion)); // MARK: wave3 engine-session (§36.8)
      const s = this.settings;
      const loadUser = s.loadUserSettings !== false && this.extensionsFallback === null;
      const { ids: disabledIds, unresolved } = resolveDisabledPlugins(s.disabledPlugins ?? [], this.knownPlugins());
      if (unresolved.length > 0) this.log("warn", `disabledPlugins without a known plugin id ignored: ${unresolved.join(", ")} (use name@marketplace)`);
      this.ext = { loadUser, disabledIds, unresolved, hooksDisabled: s.disableUserHooks === true, plugins: null, memoryFiles: null, mcpServers: null };
      // MARK: wave3 engine-session — §36.6: local settings per project (default on); the §16 fallback drops them with user.
      this.ext.loadLocal = s.loadLocalSettings !== false && this.extensionsFallback === null;
      this.refreshExtensions();
      // §33.5: the user's Claude Code allow rules for the tools that cannot change files (re-read at every start).
      this.userRules = sessionUserRules(this.readUserRules(loadUser, cwd), s.applyUserAllowRules !== false, s.applyUserBashRules !== false);
      const sessionName = this.peerSessionName();
      const session = this.sessionFactory({
        cwd,
        settings: {
          budget: s.budget,
          ignorePatterns: s.ignorePatterns,
          autoAllowTools: s.autoAllowTools,
          loadUserSettings: loadUser,
          loadLocalSettings: this.ext.loadLocal, // MARK: wave3 engine-session (§36.6)
          disabledPlugins: disabledIds,
          disableUserHooks: s.disableUserHooks === true,
          // MARK: wave3 engine-session — §36.7: a stall limit; the setting is its floor, the repository's history adapts it.
          initTimeoutMs: initStallLimit(s.extensionsInitTimeoutMs ?? EXTENSIONS_INIT_TIMEOUT_MS, this.startHistory),
          systemPromptAppend: s.systemPromptAppend,
          maxTurns: s.maxTurns, // MARK: wave4 w4-longwork (§38.2)
          backgroundWork: s.backgroundWork !== false, // §52
          addedDirs: this.startAddedDirs(), // §67.1
          ...(this.currentThinking() ? {} : { thinking: false }), // §70.4
          subagentsInTurn: s.subagentsInTurn === true, // §52.2
          ...this.startModel(),
          autoAllowReadOnlyBash: s.autoAllowReadOnlyBash !== false,
          bashAllowPatterns: [...(s.bashAllowPatterns ?? [])],
          allowWorktreeIsolation: s.allowWorktreeIsolation !== false, // M05b: default on (§33.4)
          userRules: this.userRules,
          permissionMode: this.sessionState.permissionMode,
          ...(this.prePlanModeNow() ? { prePlanMode: this.prePlanModeNow()! } : {}), // MARK: wave6 w6-terminal (§44.1)
          // §29: peer messages are parked for the user (or refused), and the session says it is ReviewGate's.
          crossSessionInbound: peerFlag(this.peerMode()),
          sessionName,
          ...(fork ? { resumeSessionId: fork.sessionId, forkAt: fork.uuid, sessionId: fork.id } : resume ? { resumeSessionId: resume } : sessionId ? { sessionId } : {}),
          // MARK: r2-peers — §52.1: a turn Claude starts right after a restart / chat switch of a chat with turns is a review turn.
          ...(!fork && resume && (this.sessions?.get(resume)?.turns ?? 0) > 0 ? { resumedWithTurns: true } : {}),
        },
        claudePath: tc.claude,
        env: { ...this.baseEnv, ...this.clientEnv, PATH: tc.path },
        platform: this.platform,
        rememberedAllows: this.rememberedAllows,
        testCommandPatterns: () => this.testCommandPatterns(),
        emit: (ev) => this.onSessionEvent(session, ev),
        log: (level, msg) => this.log(level, msg),
        // MARK: wave4d w4d-peers — §42.2: whom a SendMessage address reaches (the registry, only read).
        resolvePeer: (address) => peerAtAddress({ configDir: claudeConfigDir(this.childEnv()), address }),
        reviewPaths: () => this.pathsUnderReview(), // MARK: r1-git (§46)
        userSaves: this.gate.userSaves, // §83.3
        reviewFirst: () => this.reviewFirstHoldNow(), // §64
        skillAllowedTools: (name, since) => this.skillAllowedTools(name, since), // MARK: r2-skills-side (§33.5, M20)
      });
      this.session = session;
      this.liveModels.set(session, this.startModel().model ?? null); // MARK: wave5 w5-model (§43.4)
      // MARK: wave6 w6-statusline — §44.2: the CLI's session clock and `--name` start with its process.
      this.sessionStartedAt = this.now();
      this.sessionStartName = sessionName;
      this.toldBudget = this.promptBudget ?? budgetNumbers(s.budget); // MARK: wave4 w4-longwork (daily-18)
      this.sessionState.open = true;
      // MARK: wave3 engine-session — §36.7: the clock of this start and what it waits on.
      this.startClock = { at: Date.now(), loadUser };
      this.waitingOn.reset();
      this.sessionState.extensionsWaitingOn = null;
      this.mcpApplied = false;
      this.mcpRestartRequired = false;
      this.mcpAuthNotified.clear();
      this.cliAgents = null; // MARK: wave4d w4d-config (§42.3)
      try {
        await session.start();
        this.startMcpPolling(session);
        this.startPluginSync(session); // MARK: composer (§36.5)
      } catch (e) {
        if (this.session === session) {
          this.session = null;
          this.sessionState.open = false;
        }
        this.fail(errorMessage(e), true, "session", { code: codeOfErrorText(errorMessage(e)) ?? "session_start_failed" });
      }
    } finally {
      this.sessionState.starting = false;
      if (!this.session) this.endCapabilitiesStart(); // MARK: wave3 engine-session (§36.5: no CLI, no "starting")
      this.touch();
    }
  }

  private async stopSession(): Promise<void> {
    const s = this.session;
    this.stopMcpPolling();
    this.session = null;
    // MARK: wave6 w6-statusline — §44.2: the CLI's clock and `--name` end with its process.
    this.sessionStartedAt = null;
    this.sessionStartName = null;
    this.sessionState.open = false;
    this.sessionState.extensionsWaitingOn = null; // MARK: wave3 engine-session (§36.7)
    this.startClock = null;
    this.endCapabilitiesStart(); // MARK: wave3 engine-session (§36.5)
    this.setPendingPermissions([]);
    this.gate.running = false;
    this.endPeerState(); // §29: what that CLI held goes with it
    if (s instanceof TerminalSession) this.keepRequest(s);
    if (s) await s.dispose().catch(() => undefined);
    // Whatever that CLI still ran (background agents) died with it.
    if (this.agents.stopAll()) this.agentsChanged();
  }

  /**
   * `restart_session` (audit 1.4): a new Claude session for the open project WITHOUT touching the gate
   * — the pending review, notes and accepted files survive. Resumes the stored session id when
   * `resume` is set and one is known; a running turn is closed and collected first.
   */
  private async restartSession(resume: boolean): Promise<void> {
    const project = this.project;
    if (!project || this.gitInit !== null) throw new CommandRefused("no_project");
    if (this.sessionState.starting) throw new CommandRefused("starting");
    this.cancelAutoRestart();
    if (this.fallbackFresh && this.sessions) {
      // A resume that failed (docs/M15-POLISH.md): the session stays in the history, a new one starts.
      this.fallbackFresh = false;
      const notice = this.resumeNotice;
      this.resumeNotice = null;
      await this.switchSession(this.sessions.create(), false);
      // §30: said in the new chat (after its transcript_restore), so it stays with the chat the user now sees.
      if (notice) this.notice(START_FAILURE_MESSAGES[notice.code], "session", { code: notice.code, sessionId: notice.sessionId, ...(notice.detail ? { detail: notice.detail } : {}) });
      return;
    }
    // The init-timeout fallback (§16) keeps a turn whose message the hung CLI never took: the new CLI gets it.
    const resend = this.gate.running ? this.resendAfterRestart : null;
    this.resendAfterRestart = null;
    if (this.gate.running && !resend) this.endTurnAbnormally("session restarted");
    await this.stopSession();
    if (resend) this.gate.running = true; // stopSession opened the gate; the user's turn is still on
    await this.persistChain.catch(() => undefined); // session-file writes land before the id is read back
    const current = this.currentSessionId ? this.sessions?.get(this.currentSessionId) ?? null : null;
    const forced = this.forceResumeId;
    this.forceResumeId = null;
    // MARK: wave2 check-engine — §35.4: an open record restarts fresh under its next chat's id, never resumed.
    const record = this.recordOnlyNext;
    // §35.5: the message about to be sent again never reached the CLI — it does not make a brand-new chat resumable.
    const id = forced ?? (resume && record === null ? this.sessionState.sessionId ?? (current && this.isResumable(current, resend === null) ? current.id : null) : null);
    await this.startSession(project.path, id, id === null ? record ?? this.currentSessionId : null);
    if (resend) this.resendTurn(resend);
  }

  /** Hands the running turn's message to the restarted CLI (once); closes the turn when that is impossible. */
  private resendTurn(resend: TurnMessage): void {
    const session = this.session;
    if (!this.gate.running) return;
    if (!session) {
      this.endTurnAbnormally("session restarted");
      return;
    }
    try {
      this.turnSent = resend;
      session.sendUser(resend.text, resend.checkpointTree, resend.images ?? []);
      this.log("info", "init-timeout fallback: the message sent before the restart was sent again");
      this.hud.activity = { kind: "working" };
      this.touch();
    } catch (e) {
      this.endTurnAbnormally("session restarted");
      this.fail(errorMessage(e), false, "session", { code: "send_failed" });
    }
  }

  private cancelAutoRestart(): void {
    if (this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }
  }

  /**
   * The session died on its own (`closed` without `stopSession`). §30: a start the CLI refused is recovered right away —
   * "already in use" resumes that conversation (once), a resume the CLI cannot find / load falls back to a fresh chat
   * (with a notice) — and any other death before initialize is not retried with the same arguments (it would fail the
   * same way; `restart_session` / a new chat are the user's). Otherwise one automatic restart per turn after a short
   * backoff (`settings.autoRestartSession !== false`); a resume that initialized resumes again.
   *
   * §28 `interrupt_unanswered`: the session ended a CLI that never answered a Stop. No crash: the conversation is resumed
   * at once (whatever `autoRestartSession` says, not counted as the turn's restart), so the next message goes on with it.
   */
  private onSessionDied(reason?: "interrupt_unanswered"): void {
    if (this.closed || this.disposing || !this.project || this.autoRestartTimer) return;
    const start = this.sessionStart;
    if (reason === "interrupt_unanswered") {
      this.log("warn", "Claude Code did not answer the stop and was ended; resuming the conversation");
      this.autoRestartTimer = setTimeout(() => {
        this.autoRestartTimer = null;
        void this.handle({ type: "restart_session" });
      }, 0);
      return;
    }
    if (start.failure === "session_id_in_use" && this.currentSessionId) {
      this.inUseResumed = this.currentSessionId;
      this.forceResumeId = this.currentSessionId;
      this.sessionStart = { resume: null, gotInfo: false };
      this.autoRestartTimer = setTimeout(() => {
        this.autoRestartTimer = null;
        void this.handle({ type: "restart_session" });
      }, 0);
      return;
    }
    if (start.resume && (start.failure === "resume_not_found" || start.failure === "resume_failed")) {
      this.log("warn", `resume of session ${start.resume} failed (${start.failure}); starting a fresh session`);
      this.sessionState.sessionId = null;
      const failed = this.sessions?.get(start.resume);
      if (failed) failed.resumeFailed = true;
      this.fallbackFresh = true;
      this.resumeNotice = { code: start.failure, sessionId: start.resume, ...(start.failureDetail ? { detail: start.failureDetail } : {}) };
      this.autoRestartTimer = setTimeout(() => {
        this.autoRestartTimer = null;
        void this.handle({ type: "restart_session" }); // no id: the fresh start happens on the main lane
      }, 0);
      this.sessionStart = { resume: null, gotInfo: false };
      return;
    }
    if (!start.ready && !start.gotInfo) {
      this.log("warn", "Claude Code exited before it finished starting; not restarted automatically (restart_session or a new chat)");
      return;
    }
    if (this.settings.autoRestartSession === false || this.autoRestartsThisTurn >= 1) return;
    this.autoRestartsThisTurn += 1;
    this.log("warn", `session died; automatic restart in ${this.autoRestartDelayMs} ms`);
    this.autoRestartTimer = setTimeout(() => {
      this.autoRestartTimer = null;
      void this.handle({ type: "restart_session" });
    }, this.autoRestartDelayMs);
    this.autoRestartTimer.unref();
  }

  // ------------------------------------------------------------------ turns

  /**
   * A plain send never changes review state (docs/PROTOCOL.md §10): while files await review it asks
   * a question — every file keeps its state, A is kept and the answer turn merges into the same review.
   * `acceptPending` (docs/M16-FRICTION.md §3, only when the user explicitly chose "Accept N & Send")
   * accepts every pending file first; it is refused with `gate_closed:changes_requested` while
   * changes-requested files exist (use `request_changes`), and like a plain send while running.
   */
  /**
   * Resolves true once the message went to the session; false when the session refused it (an `error` was emitted).
   * Snapshot A failing refuses the send (`send_failed` / `lfs_missing`) before anything of it happened (§35.1).
   */
  private async send(text: string, acceptPending = false, opts: SendOptions = {}): Promise<boolean> {
    if (acceptPending) {
      const g = this.gate;
      // M30 (§3): after a failed collection too — its files are accepted against the held B (§34.2), as `accept_all` is.
      const idle = !g.running && !g.collecting && !g.reverting;
      if (idle && g.changesRequestedFiles.length > 0) throw new CommandRefused("gate_closed:changes_requested");
      if (idle && g.pendingFiles.length > 0) {
        if (g.collectError !== null) await this.acceptFiles(null);
        else g.acceptAll();
        this.touch();
      }
    }
    const slices = this.slices();
    if (!canSend(slices)) throw new CommandRefused(`gate_closed:${this.closedReason(slices)}`);
    const trimmed = text.trim();
    if (trimmed.length === 0) throw new CommandRefused("empty message", { code: "empty_message" });
    const session = this.session;
    if (!session) throw new CommandRefused("gate_closed:no_session");
    const mentions = opts.mentions ?? [];
    const images = opts.images ?? [];
    this.turnPreparing += 1;
    try {
      await this.followHeadMove();
      await this.gate.prepareAnswer(this.takeBgCarry());
    } finally {
      this.turnPreparing -= 1;
    }
    // MARK: wave2 check-engine — snapshot A first, the gate closed meanwhile: a failure refuses the send with nothing
    // of it done (no user message row, the chat's title / lastUserText, the review-summary prefix, the notes and a
    // pending plan all stay), so the client keeps the message instead of dropping it on an `ok`.
    // A request-changes turn — and an answer to a standing review — keeps snapshot A so the follow-up diff stays cumulative.
    const keptA = this.gate.keepsTurnStart;
    this.gate.running = true;
    let tree: string;
    try {
      tree = await this.gate.snapshotStart();
    } catch (e) {
      this.gate.abortTurn();
      this.touch();
      const code = e instanceof LfsMissingError ? "lfs_missing" : "send_failed";
      this.log("warn", `send refused (${code}): snapshot A failed: ${errorMessage(e)}`);
      throw new CommandRefused(`${code}:${firstLineOf(errorMessage(e))}`, { code });
    }
    const skippedAtStart = this.gate.snapshotSkipped;
    await this.adoptRecordOnly(); // MARK: wave2 check-engine — §35.4: the first message from a record makes its new chat
    // The user's own message supersedes a plan awaiting an answer (docs/M20-MODES.md).
    this.sessionState.pendingPlan = null;
    this.proposedPlanKeys.clear();
    // A slash command (`/compact`, §27) keeps the review summary for the next real message and is no instruction.
    // §64: files still wait (a question during a review) — Claude knows the rule before it tries; read before `beginSend`.
    const waiting = opts.command === true ? null : this.reviewFirstWaitingNow();
    // §28: what a CLI ended for not answering a plain Stop never read goes first (a slash command must start with "/").
    const resent = opts.command === true ? [] : [...this.steerResend];
    let outgoing = this.gate.beginSend([...resent, trimmed].join("\n\n"), opts.command === true);
    if (waiting) outgoing = `${reviewFirstContext(this.reviewFirstModeNow(), waiting)}\n\n${outgoing}`;
    // MARK: wave4 w4-longwork — daily-18: a budget Claude was not told about yet goes in front of the message.
    const budgetNote = opts.command === true ? null : budgetChangeNote(this.toldBudget, this.settings.budget);
    if (budgetNote) outgoing = `${budgetNote}\n\n${outgoing}`;
    // §23: the CLI expands `@path` itself (the file's content goes in as context, no Read call) — verified, CLI 2.1.305.
    if (mentions.length > 0) outgoing += `\n\nReferenced files: ${mentions.map((m) => mentionToken(m.path, m.kind)).join(" ")}`;
    // §67.2: the user's `!` commands since the last message (a slash command must start with "/": they wait for the next one).
    const shellNote = opts.command === true ? "" : shellContext(this.shellPending);
    if (shellNote) outgoing = `${shellNote}\n\n${outgoing}`;
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (opts.command !== true) {
      this.commitSlice.lastUserText = trimmed;
      if (meta) {
        if (meta.title === NEW_CHAT_TITLE) meta.title = sessionTitle(trimmed);
        meta.lastUserText = trimmed;
      }
    }
    if (meta) {
      meta.updatedAt = new Date().toISOString();
      this.persistSessions();
    }
    const refs = images.map((i) => i.ref);
    if (images.length > 0 && this.projectGitDir) {
      try {
        await storeAttachments(this.projectGitDir, images);
      } catch (e) {
        this.log("warn", `attachments: ${errorMessage(e)}`);
      }
    }
    // MARK: wave5 w5-model — §43.4: the model of this message, set before it goes out (never during a turn: the gate is closed).
    const autoModel = opts.command === true ? null : await this.chooseTurnModel({ text: trimmed, mentions: mentions.length, attachments: images.length }, opts.model);
    // MARK: r2-skills-side — §33.5 (M20): a slash command's `allowed-tools` hold for its turn, as in the terminal.
    const commandName = opts.command === true ? slashCommandName(trimmed) : null;
    const command = commandName ? { name: commandName, allowedTools: await this.skillAllowedTools(commandName) } : null;
    this.beginTurn(trimmed, { ...(mentions.length > 0 ? { mentions: mentions.map((m) => m.path) } : {}), ...(refs.length > 0 ? { attachments: refs } : {}), ...(autoModel ? { autoModel } : {}) });
    // `beginTurn` clears the per-turn signals; what snapshot A had to leave out (§32) is this turn's.
    this.gate.snapshotSkipped = skippedAtStart;
    const sessionImages = images.map((i) => ({ mediaType: i.mediaType, dataBase64: i.dataBase64 }));
    try {
      await this.noteTurnStartState();
      // §26: the turn's own start tree (A is the review's, kept across question turns).
      await this.startRecord(keptA ? null : tree);
      this.gate.noteTurnStart(this.turnRecord?.startTree ?? null); // §34.1: "this turn" starts here
      const hookTree = this.turnHookTree(tree);
      this.turnSent = { text: outgoing, checkpointTree: hookTree, images: sessionImages };
      session.sendUser(outgoing, hookTree, sessionImages, command ? { command } : {});
      if (budgetNote) this.toldBudget = budgetNumbers(this.settings.budget); // MARK: wave4 w4-longwork
      if (shellNote) this.shellPending = []; // §67.2: Claude has them now
      if (resent.length > 0) this.steerResend = this.steerResend.slice(resent.length); // §28: and these
    } catch (e) {
      // The session went away while the turn was being prepared (snapshot A had succeeded).
      this.gate.abortTurn();
      this.dropRecord();
      this.hud.turnStartedAt = null;
      this.fail(errorMessage(e), false, "session", { code: "send_failed" });
      this.touch();
      return false;
    }
    this.touch();
    await this.checkConcurrent("send");
    return true;
  }

  /**
   * §50 `steer {text, mentions?}`: the message goes into the turn that runs — the CLI gives it to Claude once the current
   * tool call is done, as typing while Claude works does in the terminal. Its changes are this turn's (one review). Refused
   * `steer_unavailable:<why>` when no turn of ours runs or its review is being collected (the client queues it then).
   */
  private steer(text: unknown, mentionsIn: unknown): void {
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (trimmed.length === 0) throw new CommandRefused("empty message", { code: "empty_message" });
    const session = this.session;
    const g = this.gate;
    const why = !session?.steerUser ? "no_session"
      : this.sessionState.externalTurn ? "external_turn"
      : g.collecting || g.reverting ? "collecting"
      : !g.running || !session.isTurnActive ? "not_running"
      : null;
    if (why !== null || !session?.steerUser) throw new CommandRefused(`steer_unavailable:${why ?? "no_session"}`, { code: "steer_unavailable" });
    const mentions = this.sendOptions(mentionsIn, undefined).mentions ?? [];
    let outgoing = trimmed;
    if (mentions.length > 0) outgoing += `\n\nReferenced files: ${mentions.map((m) => mentionToken(m.path, m.kind)).join(" ")}`;
    const id = session.steerUser(outgoing);
    // MARK: composer — §50.2: it waits above the input, as in the terminal, until Claude reads it (`steer_read`); its row
    // comes into the transcript then, where Claude read it.
    this.steering.push({ id, text: trimmed, ...(mentions.length > 0 ? { mentions: mentions.map((m) => m.path) } : {}), turn: this.turn, sent: outgoing });
    this.log("info", `message put into turn ${this.turn}`);
    this.touch();
  }

  /**
   * §50.3 `steer_take_back {messageId}`: a message put into the turn comes back before Claude reads it, as the terminal
   * lets a queued message be pulled back (↑) or dropped. The CLI drops it (`cancel_async_message`): it leaves
   * `state.session.steering` with no row. Refused `steer_already_read` when Claude has it (its row is in the chat, or comes
   * with the turn's end) and `steer_take_back_failed` when the CLI could not be asked (it still waits; Claude reads it).
   */
  private async steerTakeBack(messageId: unknown): Promise<void> {
    const id = typeof messageId === "string" ? messageId : "";
    const session = this.session;
    if (!id || !this.steering.some((m) => m.id === id)) {
      throw new CommandRefused("steer_already_read: Claude already read this message — it stays in the chat", { code: "steer_already_read" });
    }
    if (!session?.takeBackSteer) throw new CommandRefused("steer_take_back_failed: this session cannot take a message back", { code: "steer_take_back_failed" });
    const outcome = await session.takeBackSteer(id);
    if (outcome === "taken") {
      this.dropSteering(id);
      this.log("info", `message taken back from turn ${this.turn}`);
      return;
    }
    if (outcome === "read") {
      throw new CommandRefused("steer_already_read: Claude already read this message — it stays in the chat", { code: "steer_already_read" });
    }
    throw new CommandRefused("steer_take_back_failed: the CLI could not take the message back — Claude still reads it", { code: "steer_take_back_failed" });
  }

  // ------------------------------------------------------------------ §67.1 /add-dir

  /** The current chat's `/add-dir` directories (§67.1). */
  private currentAddedDirs(): string[] {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    return [...(meta?.addedDirs ?? [])];
  }

  /** What a starting CLI is given: the chat's added directories that still exist (one gone is left out and logged). */
  private startAddedDirs(): string[] {
    return this.currentAddedDirs().filter((d) => {
      const ok = existsSync(d);
      if (!ok) this.log("warn", `added directory ${d} is gone: the session starts without it`);
      return ok;
    });
  }

  /** The chat `add_dir` / `remove_dir` change: refused without a project, for a terminal chat, and while work runs. */
  private addedDirsChat(): SessionMeta {
    this.requireProject();
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!meta) throw new CommandRefused("no_session");
    if (meta.kind === "terminal") throw new CommandRefused("terminal_chat"); // the TUI has its own /add-dir
    const g = this.gate;
    if (this.sessionState.starting || g.running || g.collecting || g.reverting || this.session?.isTurnActive || this.sessionState.externalTurn) {
      throw new CommandRefused("dir_busy");
    }
    return meta;
  }

  /**
   * §67.1 `add_dir {path}`: `path` joins the chat's directories (validated: an existing directory outside the project, not
   * added yet) and is kept with the chat. The CLI takes them at its start: a running one restarts, resuming the
   * conversation, so the next message has it.
   */
  private async addDir(path: unknown): Promise<void> {
    const meta = this.addedDirsChat();
    const dir = await validateAddDir(path, this.project!.path, meta.addedDirs ?? []);
    meta.addedDirs = withAddedDir(meta.addedDirs ?? [], dir);
    this.persistSessions();
    this.log("info", `chat ${meta.id}: directory added (${meta.addedDirs.length} in all)`);
    await this.applyAddedDirs();
  }

  /** §67.1 `remove_dir {path}`: refused `dir_not_added:<path>` when the chat has no such directory. */
  private async removeDir(path: unknown): Promise<void> {
    const meta = this.addedDirsChat();
    const dir = findAddedDir(meta.addedDirs ?? [], path);
    if (dir === null) throw new CommandRefused(`dir_not_added:${typeof path === "string" ? path : ""}`, { code: "dir_not_added" });
    const rest = (meta.addedDirs ?? []).filter((d) => d !== dir);
    if (rest.length > 0) meta.addedDirs = rest;
    else delete meta.addedDirs;
    this.persistSessions();
    this.log("info", `chat ${meta.id}: directory removed (${rest.length} left)`);
    await this.applyAddedDirs();
  }

  private async applyAddedDirs(): Promise<void> {
    this.touch();
    if (this.session && this.sessionState.open) await this.restartSession(true);
  }

  // ------------------------------------------------------------------ §70.3 /export, /copy

  /** The current classic chat's transcript rows (refused without a project / chat, and for a terminal chat). */
  private exportRows(): TranscriptItem[] {
    this.requireProject();
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!meta || !this.transcript) throw new CommandRefused("no_session");
    if (meta.kind === "terminal") throw new CommandRefused("terminal_chat"); // the TUI has its own /export and /copy
    return this.transcript.tail(Number.MAX_SAFE_INTEGER);
  }

  /** §70.3 `export_chat {path?, replace?}`: the conversation as plain text; written to `path` when one is given. */
  private async exportChat(path: unknown, replace: boolean): Promise<ChatExportEvent> {
    const rows = this.exportRows();
    const text = chatExportText(rows);
    if (!text) throw new CommandRefused("export_empty", { code: "export_empty" });
    const name = exportFileName(rows, new Date(this.now()));
    if (path === undefined || path === null) return { type: "chat_export", text, name, path: null };
    const written = await writeExport(path, this.project!.path, text, replace);
    this.log("info", `chat exported (${text.length} chars)`);
    return { type: "chat_export", text, name, path: written };
  }

  /** §70.3 `copy_response {n?}`: Claude's Nth-latest answer. */
  private copyResponse(n: unknown): ResponseTextEvent {
    const text = nthResponse(this.exportRows(), n);
    return { type: "response_text", n: typeof n === "number" ? n : 1, text };
  }

  // ------------------------------------------------------------------ §70.4 extended thinking (Alt+T)

  /** The current chat's Alt+T choice: on unless the chat turned it off. */
  private currentThinking(): boolean {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    return meta?.thinkingOff !== true;
  }

  /** `state.session.thinking`: the choice, and whether the next answer's model thinks anyway. */
  private thinkingSlice(): ThinkingState {
    const id = this.statusModelId(this.models ?? STATIC_MODELS, null);
    return { enabled: this.currentThinking(), alwaysOn: id !== "" && thinkingAlwaysOn(id) };
  }

  /**
   * §70.4 `set_thinking {enabled}`: the chat's extended thinking, kept with the chat (`SessionMeta.thinkingOff`). A running
   * CLI takes it live (`Query.setMaxThinkingTokens`) from its next model request — allowed while a turn runs, as Alt+T is
   * in the terminal; a starting one gets it with the next start.
   */
  private async setThinking(enabled: unknown): Promise<void> {
    if (typeof enabled !== "boolean") throw new CommandRefused("invalid_thinking: enabled must be a boolean", { code: "invalid_thinking" });
    this.requireProject();
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!meta) throw new CommandRefused("no_session");
    if (meta.kind === "terminal") throw new CommandRefused("terminal_chat"); // the TUI has its own Alt+T
    const session = this.session;
    if (session && !this.sessionState.starting && typeof session.setThinking === "function") {
      try {
        await withTimeout(session.setThinking(enabled), 15_000, "setThinking");
      } catch (e) {
        throw new CommandRefused(`set_thinking_failed:${firstLineOf(errorMessage(e))}`, { code: "set_thinking_failed" });
      }
    }
    if (enabled) delete meta.thinkingOff;
    else meta.thinkingOff = true;
    this.persistSessions();
    this.log("info", `chat ${meta.id}: extended thinking ${enabled ? "on" : "off"}`);
    this.touch();
  }

  // ------------------------------------------------------------------ §67.2 `!` shell mode

  /**
   * §67.2 `shell_run {command}`: runs the user's command in the project folder between turns and replies once it started;
   * `shell_output` follows while it runs, `shell_result` (and its row) when it ends. Refused: `empty_command`,
   * `command_too_long`, `no_project`, `terminal_chat`, `shell_busy` (one runs), `turn_running` (a turn, its collection or a
   * revert). Its changes reach the next review: a snapshot first (`noteShellBase`), and the next turn keeps the review's A.
   */
  private async shellRunStart(commandIn: unknown): Promise<void> {
    const command = shellCommandOf(commandIn);
    this.requireProject();
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (meta?.kind === "terminal") throw new CommandRefused("terminal_chat"); // the TUI has its own `!`
    const busy = () => {
      if (this.shellRun) throw new CommandRefused("shell_busy");
      const g = this.gate;
      if (g.running || g.collecting || g.reverting || this.session?.isTurnActive || this.sessionState.externalTurn) throw new CommandRefused("turn_running");
    };
    busy();
    let before: string | null = null;
    try {
      before = await this.gate.noteShellBase();
    } catch (e) {
      this.log("warn", `! command: the snapshot before it failed: ${errorMessage(e)}`);
    }
    busy();
    this.bgCarry = true; // §52.1: the next turn keeps the review's A (or the base just carried) — what it writes is reviewed
    const cwd = this.project!.path;
    const tc = await this.locate().catch(() => null);
    const env = { ...this.childEnv(), ...(tc?.path ? { PATH: tc.path } : {}) };
    const startedMs = Date.now();
    let stopFn: (() => void) | null = null;
    const run = {
      info: { id: randomUUID(), command, cwd, startedAt: new Date(startedMs).toISOString() },
      stop: () => stopFn?.(),
      cancelled: false,
      dropped: false,
      done: Promise.resolve(),
    };
    this.shellRun = run;
    this.log("info", `! command started in the project folder (${command.length} chars)`);
    this.touch();
    const ended = runSetupCommand(command, cwd, env, {
      platform: this.platform,
      timeoutMs: this.shellTimeoutMs,
      throttleMs: SHELL_OUTPUT_MS,
      keepChars: SHELL_OUTPUT_CHARS,
      label: "command",
      onOutput: (tail) => {
        if (this.shellRun === run) this.emit({ type: "shell_output", id: run.info.id, output: cleanShellOutput(tail) });
      },
      onStart: (s) => {
        stopFn = s;
        this.setupStops.add(s); // the engine's dispose stops it
      },
    });
    run.done = ended
      .then((r) => this.shellEnded(run, r, before, startedMs))
      .catch((e) => this.log("warn", `! command: ${errorMessage(e)}`))
      .finally(() => {
        if (stopFn) this.setupStops.delete(stopFn);
        if (this.shellRun === run) {
          this.shellRun = null;
          this.touch();
        }
      });
  }

  /** §67.2: a `!` command ended — its row in its chat, the files it changed, and the result waiting for the next message. */
  private async shellEnded(run: NonNullable<ReviewEngine["shellRun"]>, r: SetupRun, before: string | null, startedMs: number): Promise<void> {
    let files: string[] = [];
    if (before !== null && !run.dropped) files = await this.gate.changedSince(before).catch(() => []);
    const result: ShellResult = {
      id: run.info.id,
      command: run.info.command,
      cwd: run.info.cwd,
      output: cleanShellOutput(r.logTail),
      ...(r.truncated ? { truncated: true as const } : {}),
      exitCode: run.cancelled ? null : r.exitCode,
      ...(r.timedOut ? { timedOut: true as const } : {}),
      ...(run.cancelled ? { cancelled: true as const } : {}),
      durationMs: Math.max(0, Date.now() - startedMs),
      ...(files.length > 0 ? { files: files.slice(0, SHELL_FILES_MAX) } : {}),
      ...(files.length > SHELL_FILES_MAX ? { filesTruncated: true as const } : {}),
    };
    this.log("info", `! command ended: ${result.cancelled ? "stopped" : result.timedOut ? "timed out" : `exit ${result.exitCode}`}, ${files.length} file(s) changed`);
    if (this.shellRun === run) this.shellRun = null;
    if (!run.dropped && this.project?.path === run.info.cwd) this.listingChanged(); // §84: a `!` command may make or delete files
    if (run.dropped || this.project?.path !== run.info.cwd) return;
    this.record({ kind: "shell", ...result });
    this.shellPending = withPendingShell(this.shellPending, result);
    this.emit({ type: "shell_result", turn: this.turn, at: new Date().toISOString(), ...result });
    this.touch();
  }

  /** §67.2: stops the running `!` command (its process tree); its row says so. */
  private cancelShell(): void {
    const run = this.shellRun;
    if (!run || run.cancelled) return;
    run.cancelled = true;
    run.stop();
    this.log("info", "! command stopped by the user");
  }

  /** §67.2: before the chat or the project changes — the command stops, and its row lands in the chat it ran in. */
  private async stopShell(): Promise<void> {
    const run = this.shellRun;
    if (!run) return;
    this.cancelShell();
    await withTimeout(run.done, 5000, "! command stop").catch(() => {
      run.dropped = true;
    });
  }

  /**
   * §56.1 `btw_ask {question}`: `/btw` as in the terminal — the live CLI answers from the conversation as it is, with no
   * tools, while the turn runs (`side_question`, with the chat's earlier /btw exchanges). A session that cannot (none yet,
   * an older CLI, a refusal) leaves it to a one-shot fork of the chat with no tools. Nothing joins the chat or its history.
   */
  private async btwAsk(question: unknown): Promise<BtwAnswerEvent> {
    const q = typeof question === "string" ? question.trim() : "";
    if (!q) throw new CommandRefused("empty_question");
    if (q.length > MAX_BTW_QUESTION) throw new CommandRefused(`question_too_long:${q.length} > ${MAX_BTW_QUESTION}`, { code: "question_too_long" });
    this.requireProject();
    const chatId = this.currentSessionId;
    const history = this.btwHistory.of(chatId);
    const fail = (why: string) => new CommandRefused(`btw_failed:${why}`, { code: "btw_failed" });
    let answer: { text: string; via: "session" | "fork"; synthetic: boolean } | null = null;
    const session = this.session;
    if (session?.askSideQuestion) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new Error("timed out")), BTW_TIMEOUT_MS);
      timer.unref?.();
      try {
        const a = await session.askSideQuestion(q, history, abort.signal);
        if (a === null) throw fail("cancelled");
        answer = { text: a.response, via: "session", synthetic: a.synthetic };
      } catch (e) {
        if (e instanceof CommandRefused) throw e;
        if (abort.signal.aborted) throw fail(`no answer in ${Math.round(BTW_TIMEOUT_MS / 1000)} s`);
        this.log("warn", `/btw: the session could not answer (${errorMessage(e)}) — a fork of the chat answers`);
      } finally {
        clearTimeout(timer);
      }
    }
    if (!answer) {
      const run = await this.side.startDetached({
        key: `btw:${randomUUID()}`,
        prompt: btwForkPrompt(q, history),
        options: { persistSession: false, allowWeb: false, system: BTW_SYSTEM, maxTurns: 1, tools: [] },
      });
      const result = await run.done;
      if (result.stopReason === "interrupted") throw fail("cancelled");
      if (result.error) throw fail(firstLineOf(result.error));
      if (!result.text.trim()) throw fail("empty answer");
      answer = { text: result.text.trim(), via: "fork", synthetic: false };
    }
    if (!answer.synthetic) this.btwHistory.add(chatId, { question: q, response: answer.text });
    this.log("info", `/btw answered (${answer.via})`);
    return { type: "btw_answer", question: q, answer: answer.text, via: answer.via, ...(answer.synthetic ? { synthetic: true as const } : {}) };
  }

  /** §50.3: a message taken back from the turn leaves the list without a row. */
  private dropSteering(id: string): void {
    const before = this.steering.length;
    this.steering = this.steering.filter((m) => m.id !== id);
    if (this.steering.length !== before) this.touch();
  }

  /**
   * MARK: composer — §50.2: steered messages Claude read (`id`), or every one left (the turn ended, the session closed):
   * their user rows, recorded and emitted with the turn they went into, and the chat's last text follows them.
   */
  private flushSteering(id?: string): void {
    const read = id === undefined ? this.steering : this.steering.filter((m) => m.id === id);
    if (read.length === 0) return;
    this.steering = id === undefined ? [] : this.steering.filter((m) => m.id !== id);
    for (const m of read) {
      const extras = m.mentions ? { mentions: m.mentions } : {};
      this.record({ kind: "user_message", text: m.text, ...extras, steered: true });
      this.emit({ type: "user_message", text: m.text, turn: m.turn, ...extras, steered: true });
      this.commitSlice.lastUserText = m.text;
      const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
      if (meta) {
        meta.lastUserText = m.text;
        meta.updatedAt = new Date().toISOString();
        this.persistSessions();
      }
    }
    this.touch();
  }

  private async requestChanges(extra: string | null, noteIds?: readonly string[]): Promise<void> {
    const ts = this.terminal; // MARK: terminal-chat — §57.14: staged, never typed into the TUI
    if (ts) {
      // §57.14: only for a client that shows the queued request (`terminal.requestQueued`); elsewhere as in Stage 1.
      if (!this.terminalFeature("requestChanges")) throw new CommandRefused("terminal_chat:request_changes", { code: "terminal_chat" });
      return this.terminalRequestChanges(ts, extra, noteIds);
    }
    // Flow sweep 3.1: with no unsent note, the typed text alone is the request (every pending file is asked about).
    const textOnly = !noteIds && this.gate.unsentNoteCount === 0 && (extra?.trim() ?? "") !== "";
    if (!(textOnly ? canRequestChangesWithText(this.slices()) : canRequestChanges(this.slices()))) {
      // M30 (§3): a failed collection leaves the input open but not a change request (retry first, or send).
      const why = blockedReason(this.slices()) ?? (this.gate.collectError !== null ? "collect_failed" : textOnly ? "no_review" : "no_notes");
      throw new CommandRefused(`request_changes_unavailable:${why}`);
    }
    if (noteIds && !this.gate.hasUnsentNote(noteIds)) throw new CommandRefused("request_changes_unavailable:no_notes");
    this.turnPreparing += 1; // §52.1: a turn Claude starts meanwhile joins this one
    try {
      await this.followHeadMove();
    } finally {
      this.turnPreparing -= 1;
    }
    const session = this.session;
    if (!session) throw new CommandRefused("gate_closed:no_session");
    this.gate.running = true; // close the gate before the async preparation
    this.touch();
    // §34.4: the notes are marked sent with the follow-up turn's number (`beginTurn` below counts it).
    const prepared = await this.gate.prepareRequestChanges(extra, this.turn + 1, noteIds);
    if (!prepared) {
      this.gate.running = false;
      this.touch();
      throw new CommandRefused("request_changes_unavailable:no_review");
    }
    await this.adoptRecordOnly(); // MARK: wave2 check-engine (§35.4)
    const autoModel = await this.chooseTurnModel({ text: prepared.message, retry: "changes_requested" }); // MARK: wave5 w5-model (§43.4)
    this.beginTurn(prepared.message, autoModel ? { autoModel } : {});
    await this.startRecord(null);
    this.gate.noteTurnStart(this.turnRecord?.startTree ?? null); // §34.1: "this turn" starts here
    await this.noteTurnStartState();
    try {
      const hookTree = this.turnHookTree(prepared.checkpointTree);
      this.turnSent = { text: prepared.message, checkpointTree: hookTree };
      session.sendUser(prepared.message, hookTree);
    } catch (e) {
      // Undo the marking so the user can retry (notes are kept).
      this.gate.undoRequestChanges(prepared.endTree);
      this.dropRecord();
      this.hud.turnStartedAt = null;
      this.fail(errorMessage(e), false, "session", { code: "send_failed" });
    }
    this.touch();
  }

  /**
   * The tree the session's hooks count a turn from: the turn's own start (§34.1) — A only when the turn has none. A
   * request-changes turn or a question keeps A for the review, but the opt-in budget is per turn (§54).
   */
  private turnHookTree(a: string): string {
    return this.gate.runningTurnStart ?? a;
  }

  /** Transcript / HUD bookkeeping shared by `send` and `requestChanges` (and §29 `peer_accept`: no user message — the peer row comes with the body). */
  private beginTurn(displayText: string, extras: { mentions?: string[]; attachments?: AttachmentRef[]; autoModel?: AutoModelChoice } = {}, peer = false): void {
    // Text of an unprompted turn that never saw its own end is kept as its own (marked) row.
    if (this.turnTextUnprompted) this.flushTurnText();
    this.turn += 1;
    this.cancelCollectRetry(); // M30 (§3): this turn folds a failed collection in; its own may be retried once again
    this.collectRetried = false;
    this.gate.beginTurn({ turn: this.turn, prompt: displayText, startedAt: new Date().toISOString(), sessionId: this.currentSessionId });
    this.turnText = "";
    this.turnTextUnprompted = false;
    this.autoTurnQuestion = null;
    this.setReplyQuestion(null); // §58.1: the user answered (or sent something else); an auto turn puts it back
    this.turnCommandIds = [];
    this.turnFiles.clear();
    this.turnEditCalls.clear();
    this.turnOpenEdits.clear();
    if (this.chatPlan) this.chatPlan.turnCalls = [];
    this.turnStoppedByUser = false; // sweep2 c.1
    this.resetTurnWhy();
    this.autoRestartsThisTurn = 0;
    this.unpromptedNoticed = false;
    this.scopeNoticed.clear();
    this.followAfterTool.clear(); // MARK: wave4b w4b-follow — §39.4: a followed card belongs to its turn
    this.worktreeBeforeCommand.clear();
    this.autoAnswered.clear();
    this.turnSent = null;
    this.turnSawOutput = false;
    this.turnAutoModel = extras.autoModel ?? null; // MARK: wave5 w5-model (§43.4)
    if (!peer) {
      notePlanMessage(this.chatPlanMemory(), displayText, extras.mentions ?? []); // MARK: wave4d w4d-plan (§42.1, before its row)
      this.record({ kind: "user_message", text: displayText, ...extras });
      this.emit({ type: "user_message", text: displayText, turn: this.turn, ...extras });
    }
    this.openRecord(displayText);
    this.hud.turnStartedAt = this.now();
    this.hud.activity = { kind: "working" };
    this.agents.beginTurn();
    this.agents.setTurn(this.turn); // MARK: wave4b w4b-agents — §39.3: agents started from now on are this turn's
    this.agentsChanged(false);
    this.budgetUsage = { ...ZERO_USAGE };
    this.touch();
  }

  /** Snapshots B and rebuilds the review list; emits `turn_end` once the collection succeeded. */
  private async finishTurn(toolFiles: ToolFileEntry[], stopReason: string, usage: TurnUsage | null, windows: ToolWindow[] = []): Promise<void> {
    if (!this.gate.checkpoint || this.gate.turnStartTree === null || this.gate.turnEndTree !== null) return;
    // This turn's §26 record, held now: the gate is open again once the collection is done, so a send (the queue) can
    // open the next turn's record while the tail below still awaits — the tail closes this one, never that one.
    const record = this.turnRecord;
    // MARK: wave5 w5-model — §43.4: this turn's model (held before the gate opens for the next one); a failure steers the next message.
    const autoModel = this.turnAutoModel;
    if (/^error/i.test(stopReason)) this.autoRetry = "failed";
    const guideBefore = this.gate.reviewEndTree; // MARK: guide — §79.1: the B a guide may describe (the held one)
    const run = this.gate.finishTurn(toolFiles, stopReason, usage, windows);
    this.touch();
    try {
      const r = await run;
      if (r) {
        // MARK: wave4c w4c-trust — §41.2: the repository's rules accept what they trust, before the turn's end is told.
        const autoAccepted = this.applyAutoAccept(lastTestOf(this.toolCalls, this.turn));
        // §34.3: files / added / deleted / external count what THIS turn changed; `review` totals the whole list.
        const review = { files: r.files.length, added: r.added, deleted: r.deleted };
        this.chatLines = { added: this.chatLines.added + r.turn.added, removed: this.chatLines.removed + r.turn.deleted }; // MARK: wave6 w6-statusline (§44.2)
        this.statusLine.poke();
        const ev = { stopReason, usage: usage ?? zeroUsage(), files: r.turn.files.length, added: r.turn.added, deleted: r.turn.deleted, changedOutside: [...this.gate.changedOutside], external: r.turn.external, review, ...(r.merged ? { merged: true as const } : {}), ...(autoModel ? { autoModel: { ...autoModel } } : {}) };
        this.record({ kind: "turn_end", ...ev });
        this.emit({ type: "turn_end", ...ev });
        if (r.turn.files.length > 0) {
          const built = buildTurnSummary({ turn: this.turn, files: r.turn.files.map(withTurnCounts), calls: this.toolCalls, commandIds: this.turnCommandIds, plan: this.approvedPlan });
          // MARK: wave4d w4d-plan — §42.1: the approved plan says so; without one, the chat's own plan sources.
          const summary = { ...built, plan: built.plan ? { ...built.plan, source: "approved" as const } : this.followedPlan(built.files.map((f) => f.path)) };
          if (autoAccepted.length > 0) Object.assign(summary, { autoAccepted }); // MARK: wave4c w4c-trust (§41.2)
          if (usage?.models && usage.models.length > 0) summary.models = usage.models.map((m) => ({ ...m })); // MARK: wave4d w4d-agents2 (§42.4)
          if (autoModel) Object.assign(summary, { autoModel: { ...autoModel } }); // MARK: wave5 w5-model (§43.4)
          this.emit({ type: "turn_summary", ...withReviewTotals(summary, { files: r.files, totals: review, merged: r.merged }) });
          // MARK: wave4 w4-history — §38.3: the card comes back with the chat (bounded row).
          this.record({ kind: "turn_summary", ...summaryRow({ type: "turn_summary", ...withReviewTotals(summary, { files: r.files, totals: review, merged: r.merged }) }) });
        }
        if (r.rejects) this.reportScheduledRejects(r.rejects); // M32 (§34.2)
        // MARK: guide — §79.1: a run on the old B stops; the files without a fresh guide get one (classic and terminal chats).
        void this.guide.afterCollection(guideBefore).catch((e: unknown) => this.log("warn", `guide: ${errorMessage(e)}`));
        this.refreshPlanCandidates(); // MARK: wave4d w4d-plan (§42.1)
        // After turn_end (nothing may come between the collection and it: `interrupt` replies once it is out).
        const turn = this.turn;
        // What the record closes on: this collection's B and list (a send meanwhile clears B for its own turn).
        const closing = { end: this.gate.turnEndTree, listed: this.gate.changedFiles, delta: r.delta };
        const moved = await this.headMove();
        if (moved) this.emit({ type: "head_moved", turn, from: { ...moved.from }, to: { ...moved.to }, ...(moved.explainedBy ? { explainedBy: moved.explainedBy } : {}), ...(moved.commits ? { commits: [...moved.commits] } : {}) });
        if (moved?.explainedBy) this.noteClaudeHeadMove(moved); // MARK: r1-git (§46)
        const local = await this.localSettingsMove();
        if (local) this.emit({ type: "local_settings_changed", turn, ...local });
        const nested = await this.nestedMove(toolFiles, windows);
        if (nested.length > 0) this.emit({ type: "nested_changes", turn, repos: nested.map((n) => ({ ...n })) });
        await this.closeRecord(record, closing.end, closing.listed, toolFiles, windows, closing.delta);
      }
    } catch (e) {
      this.fail(`Failed to collect changes: ${errorMessage(e)}`, false, "git", { code: e instanceof LfsMissingError ? "lfs_missing" : "collect_failed" });
      this.scheduleCollectRetry(); // M30 (§3)
    }
    this.listingChanged();
    this.lsp?.filesChanged(); // MARK: lsp — §73.2: the implicit project's list again on the next request
    this.buildCheck.invalidate(); // MARK: build-check (§85.3)
    this.lint.invalidate(); // MARK: lint (§85.9)
    // MARK: ide-nav — §65: the review's files again (the rest at the next query's 30 s re-check)
    this.symbolIndex?.refresh(this.gate.changedFiles.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path])));
    this.touch();
    await this.refreshBranches();
    await this.refreshWorkbenches(false);
  }

  /** HEAD / branch of the open project; null when git could not tell. */
  private async readHead(): Promise<HeadInfo | null> {
    return (await this.gate.checkpoint?.head().catch(() => null)) ?? null;
  }

  /** What a turn's end is compared with: HEAD (§31), `.claude/settings.local.json` (§32, hashes only) and nested worktrees' HEADs (§32). */
  private async noteTurnStartState(): Promise<void> {
    const root = this.gate.checkpoint?.root;
    this.turnHead = await this.readHead();
    this.turnGitMoves = []; // MARK: r1-git (§46)
    this.turnLocalSettings = root ? await localSettingsDigest(root).catch(() => null) : null;
    this.turnNestedHeads = root ? await worktreeHeads(root).catch(() => new Map()) : new Map();
  }

  /**
   * §32: nested repositories (linked worktrees under the project, submodules, clones) the turn changed through its
   * edit tools, or ran a Bash / MCP call in, or named in a command — none of it reaches the review (one gitlink line at
   * most): `state.gate.nestedChanges` until the next turn + `nested_changes`.
   */
  private async nestedMove(toolFiles: ToolFileEntry[], windows: ToolWindow[]): Promise<NestedChange[]> {
    const cp = this.gate.checkpoint;
    if (!cp) return [];
    const before = this.turnNestedHeads;
    this.turnNestedHeads = new Map();
    const startTree = this.turnRecord?.startTree ?? this.gate.turnStartTree;
    const editedFiles = toolFiles.filter((tf) => (tf.toolUseIds?.length ?? 0) > 0 && tf.tools.some((t) => EDIT_TOOL_RE.test(t))).map((tf) => tf.path);
    const calls = windows.map((w) => ({ via: w.name === "Bash" ? ("bash" as const) : ("mcp" as const), cwds: [w.cwd, w.cwdAfter].filter((c): c is string => !!c), ...(w.command !== undefined ? { command: w.command } : {}) }));
    if (editedFiles.length === 0 && calls.length === 0) return [];
    try {
      const changes = await nestedChanges({
        root: cp.root,
        commonDir: await commonDir(cp.root),
        touches: { editedFiles, calls },
        headsBefore: before,
        gitlinkBefore: async (rel) => (startTree ? await cp.blobId(startTree, rel) : null),
      });
      this.gate.nestedChanges = changes;
      return changes;
    } catch (e) {
      this.log("warn", `nested repositories: ${errorMessage(e)}`);
      return [];
    }
  }

  /**
   * §32: `.claude/settings.local.json` is never captured (it may hold secrets), so a change Claude made to it can be
   * neither diffed nor reverted — it is reported instead: `state.gate.localSettingsChanged` + `local_settings_changed`.
   */
  private async localSettingsMove(): Promise<LocalSettingsChange | null> {
    const before = this.turnLocalSettings;
    this.turnLocalSettings = null;
    const root = this.gate.checkpoint?.root;
    if (!before || !root) return null;
    const after = await localSettingsDigest(root).catch(() => null);
    const change = after ? localSettingsChange(before, after) : null;
    if (!change) return null;
    this.gate.localSettingsChanged = { path: LOCAL_SETTINGS, ...change };
    return { ...this.gate.localSettingsChanged };
  }

  /**
   * MARK: r1-git — §46: what one of Claude's git commands did. A HEAD move while a turn runs is noted (`turnGitMoves`, for
   * `headMove`) and the commits its `git commit` made go to the gate (`noteOwnCommits`: never carried into A). A `git stash`
   * that took files out of the working tree is a gray chat row naming them (`git_stashed`): they are no longer on disk, so the
   * review cannot show them until a `git stash pop` brings them back.
   */
  private onGitResult(ev: GitCommandResult): void {
    // A HEAD move of the running turn: its commits stay in the review; the move explains the turn's `head_moved`.
    if (ev.from && ev.to && this.gate.running) {
      this.turnGitMoves.push({ from: { ...ev.from }, to: { ...ev.to }, foreign: ev.foreign === true, ownCommits: [...(ev.ownCommits ?? [])] });
    }
    // §52.2: so do the commits of a subagent working in the background between turns (only background work runs git then):
    // the next turn's review keeps its A, and they are never carried into it as someone else's.
    if (ev.from && ev.to && ev.ownCommits && ev.ownCommits.length > 0) {
      this.log("info", `Claude committed ${ev.ownCommits.map((c) => c.slice(0, 7)).join(", ")}${this.gate.running ? "" : " in the background"}: kept in the review`);
      this.gate.noteOwnCommits(ev.ownCommits, ev.amended ?? []);
    }
    const stashed = ev.stashed ?? [];
    if (stashed.length > 0) {
      const shown = stashed.slice(0, STASHED_SHOWN).join(", ") + (stashed.length > STASHED_SHOWN ? ` (+${stashed.length - STASHED_SHOWN})` : "");
      this.log("info", `git stash took ${stashed.length} file(s) out of the working tree: ${shown}`);
      this.notice(`Stashed and out of the review: ${shown} — git stash pop brings them back.`, "session", { code: "git_stashed", detail: shown });
      this.touch();
    }
  }

  /** MARK: r1-git — §46: repo-relative paths still under review (pending, changes requested) — the hooks' git card. */
  private pathsUnderReview(): ReadonlySet<string> {
    return new Set(this.gate.changedFiles.filter((f) => f.state === "pending" || f.state === "changesRequested").map((f) => f.path));
  }

  /** §64: the review-first setting (absent / unknown: `edits`). */
  private reviewFirstModeNow(): ReturnType<typeof reviewFirstMode> {
    return reviewFirstMode(this.settings.reviewFirst);
  }

  /**
   * §64: the files the review-first rule waits on now, or null when nothing holds Claude back — read at every tool call,
   * so an accept / reject lifts it at once. A change request's turn (a chat's, or a terminal's from the Stop that carried
   * the notes) is meant to edit.
   */
  private reviewFirstWaitingNow(): string[] | null {
    const requesting = this.gate.isRequestingChanges || (this.reviewFirstRequestTurn === this.turn && this.gate.running);
    return reviewFirstWaiting(this.reviewFirstModeNow(), { files: this.gate.changedFiles, requestingChanges: requesting });
  }

  /** §64: the user allowed the running turn ("이번 턴만 허용") — over once it ends (the next turn has another number). */
  private reviewFirstAllowedNow(): boolean {
    return this.reviewFirstAllowTurn === this.turn && this.gate.running;
  }

  /** §64: what the PreToolUse hooks hold Claude back with now (null: nothing) — read at every call. */
  private reviewFirstHoldNow(): ReviewFirstHold | null {
    const mode = this.reviewFirstModeNow();
    const waiting = this.reviewFirstWaitingNow();
    if (mode === "off" || !waiting || this.reviewFirstAllowedNow()) return null;
    return { mode, waiting, fixable: reviewFirstFixable(this.gate.changedFiles), root: this.gate.checkpoint?.root ?? null };
  }

  /** §64: `gate.reviewFirst` — while the rule holds Claude back. */
  private reviewFirstSlice(): ReviewFirstState | null {
    const mode = this.reviewFirstModeNow();
    const waiting = this.reviewFirstWaitingNow();
    if (mode === "off" || !waiting) return null;
    const b = this.reviewFirstBlocked;
    return { mode, waiting: waiting.length, blocked: b && b.turn === this.turn ? b.count : 0, ...(this.reviewFirstAllowedNow() ? { allowedThisTurn: true as const } : {}) };
  }

  /** §64: a call the rule denied — a quiet row once per turn ("리뷰 대기 중이라 수정을 막았어요"), the count in `gate.reviewFirst`. */
  private onReviewFirstDenied(toolName: string): void {
    const waiting = this.reviewFirstWaitingNow()?.length ?? 0;
    this.log("info", `review first: denied ${toolName} while ${waiting} file(s) wait for the review`);
    const b = this.reviewFirstBlocked && this.reviewFirstBlocked.turn === this.turn ? this.reviewFirstBlocked : { turn: this.turn, count: 0 };
    b.count += 1;
    this.reviewFirstBlocked = b;
    if (b.count === 1) {
      this.notice(`Claude's changes were blocked while ${waiting} file(s) wait for your review.`, "session", { code: "review_first_blocked", detail: String(waiting) });
    }
    this.touch();
  }

  /**
   * §31: HEAD at the turn's start vs now. MARK: r1-git — §46: when Claude's own git commands made every step of it (each
   * reported move starts where the one before ended, from the turn's start to now, none with someone else's move in it) it
   * is `explainedBy: "claude_git"` (with the commits Claude made): no `state.gate.headMoved` — a chat row says it. Any other
   * move (a commit, pull or checkout outside the app while the turn ran) is reported once: `state.gate.headMoved` until the
   * next turn + `head_moved`.
   */
  private async headMove(): Promise<HeadMove | null> {
    const from = this.turnHead;
    const moves = this.turnGitMoves;
    this.turnHead = null;
    this.turnGitMoves = [];
    if (!from) return null;
    const to = await this.readHead();
    if (!to || sameHead(to, from)) return null;
    let at: HeadInfo = from;
    const explained = moves.length > 0 && moves.every((m) => {
      if (m.foreign || !sameHead(m.from, at)) return false;
      at = m.to;
      return true;
    }) && sameHead(at, to);
    if (explained) {
      // A commit of Claude's that left HEAD's history with no copy in it (a squash, a checkout elsewhere) took its files out
      // of the review: that move is reported, never "its files stay in the review". A rebased one is named by its copy.
      const made = moves.flatMap((m) => m.ownCommits);
      const lost = await this.gate.ownCommitsLost(from.sha, made).catch(() => []);
      if (lost.length === 0) {
        const commits = [...new Set(made.map((sha) => this.gate.ownCommitNow(sha)))].map((sha) => sha.slice(0, 7));
        return { from, to, explainedBy: "claude_git", ...(commits.length > 0 ? { commits } : {}) };
      }
      this.log("info", `Claude's commits ${lost.map((c) => c.slice(0, 7)).join(", ")} left HEAD's history: the move is reported`);
    }
    this.gate.headMoved = { from, to };
    return { from, to };
  }

  /** MARK: r1-git — §46: the chat row of a HEAD move Claude's git commands made (`claude_committed` / `claude_moved_head`). */
  private noteClaudeHeadMove(moved: HeadMove): void {
    const label = (h: HeadInfo) => (h.branch && h.sha ? `${h.branch}@${h.sha.slice(0, 7)}` : h.sha ? h.sha.slice(0, 7) : h.branch ?? "?");
    const commits = moved.commits ?? [];
    if (commits.length > 0) {
      const detail = commits.join(", ");
      this.notice(`Claude committed ${detail} — its files stay in the review.`, "session", { code: "claude_committed", detail });
    } else {
      const detail = `${label(moved.from)} → ${label(moved.to)}`;
      this.notice(`Claude's git command moved HEAD (${detail}); the review shows only Claude's own changes.`, "session", { code: "claude_moved_head", detail });
    }
  }

  private async retryCollect(): Promise<void> {
    this.cancelCollectRetry(); // M30 (§3): the user's retry is the one
    const pending = this.gate.pendingCollect;
    if (this.gate.collectError === null || !pending || this.gate.collecting) throw new CommandRefused("nothing_to_retry");
    this.gate.collectError = null;
    await this.finishTurn(pending.toolFiles, pending.stopReason, pending.usage, pending.windows ?? []);
  }

  /**
   * M30 (§3): a collection that failed is retried once by itself, `collectRetryMs` later, on the main lane like the user's
   * `retry_collect` (a send meanwhile folds the failed turn into its own and the retry finds nothing to do). When that fails
   * too, the gate stays `collect_failed` with the input open: the next turn keeps A and collects everything.
   */
  private scheduleCollectRetry(): void {
    if (this.collectRetried || this.collectRetryTimer || this.collectRetryMs <= 0 || this.closed || this.disposing) return;
    if (this.gate.collectError === null || !this.gate.pendingCollect) return;
    this.collectRetried = true;
    this.log("info", `collection failed; one automatic retry in ${this.collectRetryMs} ms`);
    this.collectRetryTimer = setTimeout(() => {
      this.collectRetryTimer = null;
      if (this.gate.collectError === null || !this.gate.pendingCollect) return;
      void this.handle({ type: "retry_collect" });
    }, this.collectRetryMs);
    this.collectRetryTimer.unref();
  }

  /** M30 (§3): a failed collection's automatic retry is still to run (§52.1: a turn Claude starts waits for it). */
  private collectRetryPending(): boolean {
    return this.gate.collectError !== null && this.collectRetryTimer !== null;
  }

  private cancelCollectRetry(): void {
    if (this.collectRetryTimer) {
      clearTimeout(this.collectRetryTimer);
      this.collectRetryTimer = null;
    }
  }

  // M32 (§34.2) — reject while Claude works

  /** A turn of ours runs on a standing review (a held B) and its collection has not begun: a reject is scheduled for its end. */
  private rejectSchedulable(): boolean {
    const g = this.gate;
    return g.running && !g.collecting && !g.reverting && g.isStale;
  }

  /**
   * `reject` / `reject_all` while a turn runs on a standing review: the files are reverted right after the turn's collection
   * when the turn left them alone (else a row asks), shown `rejectScheduled` meanwhile; Claude is told at once (a message into
   * the turn, §50) not to build on them, and a gray row says so.
   */
  private async scheduleRejects(paths: string[], force: boolean): Promise<void> {
    const scheduled = await this.gate.scheduleReject(paths, force);
    this.touch();
    if (scheduled.length === 0) return;
    const shown = shownPaths(scheduled);
    this.log("info", `reject scheduled for the end of turn ${this.turn}: ${shown}`);
    this.notice(`Rejected while Claude works: ${shown} — reverted when the turn ends; Claude was told not to build on it.`, "session", { code: "reject_scheduled", detail: shown });
    const session = this.session;
    if (!session?.steerUser || !session.isTurnActive || this.sessionState.externalTurn) return;
    try {
      session.steerUser(rejectSteerText(scheduled));
    } catch (e) {
      this.log("warn", `telling Claude about the reject: ${errorMessage(e)}`);
    }
  }

  /** After the collection's `turn_end`: what became of the rejects scheduled during the turn, as gray rows. */
  private reportScheduledRejects(out: ScheduledRejectOutcome): void {
    if (out.rejected.length > 0) {
      const shown = shownPaths(out.rejected);
      this.autoRetry = "rejected"; // MARK: wave5 w5-model (§43.4)
      this.notice(`Reverted on disk as you asked while Claude worked: ${shown}`, "session", { code: "reject_applied", detail: shown });
    }
    for (const path of out.changedAgain) {
      this.notice(`Claude changed ${path} again after you rejected it, so it was not reverted — reject it again or keep it.`, "session", { code: "reject_changed_again", detail: path });
    }
    if (out.error !== undefined) this.fail(`Failed to revert the files rejected during the turn: ${out.error}`, false, "git", { code: "revert_failed" });
  }

  /**
   * `reject` / `reject_all` / `reject_hunks` / `finish_review` are refused with `session_running` while a turn
   * (an answer to the standing review, a change request) or its collection is in flight: a revert
   * re-snapshots B mid-turn, after which the turn's end-of-turn collection would be skipped and its
   * changes never reach the review. (§34.2: `accept` goes through `acceptFiles` — applied against the held B.)
   * MARK: wave3 check-engine — §37.1: so are they while a collection failed (`collect_failed`): a revert moved B, and
   * `retry_collect` — which collects only while B is unset — then did nothing (the turn never reached the review).
   */
  private guardNoShell(): void {
    if (this.shellRun) throw new CommandRefused("shell_running"); // §67.2: a `!` command is writing files — a revert would race it
  }

  private guardReviewMutation(): void {
    if (this.gate.running || this.gate.collecting) throw new CommandRefused("session_running");
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
  }

  // MARK: wave2 engine-review
  /**
   * §34.2: `accept` / `accept_all` (`paths` null = every pending file). While a turn runs on a standing review — or its
   * collection failed — they apply at once against the held B (kept only if the turn leaves the file alone); refused
   * `session_running` while the collection runs and during a fresh turn (nothing is pending); otherwise as before.
   */
  private async acceptFiles(paths: string[] | null): Promise<void> {
    const g = this.gate;
    if (g.collecting) throw new CommandRefused("session_running");
    if (g.isStale) await g.acceptHeld(paths ?? g.pendingFiles.map((f) => f.path));
    else if (g.running) throw new CommandRefused("session_running");
    else if (paths === null) g.acceptAll();
    else g.accept(paths);
    if (!g.running && !g.collecting) this.applyAutoAccept(null, ["lockfile"]); // MARK: wave4c w4c-trust — §41.2: a manifest's lockfile follows it
    this.touch();
  }

  // MARK: wave4c w4c-trust — §41.2
  /** This repository's auto-accept rules (`<common dir>/reviewgate/auto-accept.json`), loaded on open. */
  private autoAcceptRules: AutoAcceptRules = {};

  /**
   * Runs the repository's rules over the review list (`only`: some of them) and accepts what they trust; returns the files
   * accepted. Never throws: a rule that cannot decide leaves the file pending.
   */
  private applyAutoAccept(lastTest: ReturnType<typeof lastTestOf>, only?: readonly AutoAcceptRule[]): AutoAcceptedFile[] {
    if (!anyAutoAcceptRule(this.autoAcceptRules) || this.gate.changedFiles.length === 0) return [];
    try {
      const recent = this.history.slice(-HISTORY_REJECT_ROUNDS).flatMap((e) => e.files.filter((f) => f.verdict === "rejected" || (f.rejectedHunks ?? 0) > 0).flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path])));
      const plan = planAutoAccept(this.gate.changedFiles, {
        root: this.gate.checkpoint?.root ?? null,
        rules: this.autoAcceptRules,
        lastTest,
        rejectedBefore: this.gate.rejectedForTrust(recent),
        noted: this.gate.notedPaths(),
        ...(only ? { only } : {}),
      });
      return plan.length > 0 ? this.gate.autoAccept(plan) : [];
    } catch (e) {
      this.log("warn", `auto-accept: ${errorMessage(e)}`);
      return [];
    }
  }

  /** `set_auto_accept`: saved for the repository (every worktree of it) and applied from the next collection. */
  private async setAutoAccept(rules: unknown): Promise<void> {
    const common = this.projectCommonDir;
    if (!this.project || !common) throw new CommandRefused("no_project");
    const next = normalizeAutoAcceptRules(rules);
    await saveAutoAcceptRules(common, next);
    this.autoAcceptRules = next;
    this.touch();
  }

  /** Sweep2 a.5: a reject just offered its undo — it ends by itself after `rejectUndoMs` (a newer reject re-arms it). */
  private armRejectUndoExpiry(): void {
    if (this.rejectUndoTimer) clearTimeout(this.rejectUndoTimer);
    this.rejectUndoTimer = null;
    if (this.gate.rejectUndoState() === null) return;
    this.rejectUndoTimer = setTimeout(() => {
      this.rejectUndoTimer = null;
      this.endRejectUndo();
    }, this.rejectUndoMs);
    this.rejectUndoTimer.unref?.();
  }

  /** Sweep2 a.5: the reject undo's moment passed; the state goes out when one was offered. */
  private endRejectUndo(): void {
    if (this.closed || !this.gate.expireRejectUndo()) return;
    this.touch();
  }

  /** `reject_undo`: refusals are `result{ok:false}` (and the state says why); a git failure also emits `error{scope:"git"}`. */
  private async rejectUndo(path: unknown): Promise<void> {
    if (typeof path !== "string" || path.length === 0) throw new CommandRefused("invalid_path");
    this.guardNoShell();
    this.guardReviewMutation();
    const run = this.gate.undoReject(path);
    this.touch();
    try {
      await run;
    } catch (e) {
      if (!(e instanceof CommandRefused)) this.fail(errorMessage(e), false, "git", { code: "revert_failed" });
      throw e instanceof CommandRefused ? e : new CommandRefused(errorMessage(e), { code: "revert_failed" });
    } finally {
      this.listingChanged(); // §84: a rejected new file comes back
    }
  }

  /** §34.1: without a review nothing references a range tree — leftover pins (a crash, an old file) go on `open_project`. */
  private pruneRangeRefs(): void {
    const cp = this.gate.checkpoint;
    if (!cp || this.gate.turnStartTree !== null) return;
    const prefix = rangeRefPrefix(this.gate.refNs);
    this.persistChain = this.persistChain.then(() => cp.deleteRefsUnder(prefix)).catch((e) => this.log("warn", `prune range refs: ${errorMessage(e)}`));
  }

  /** Notes are refused while a change request is in flight (§34.2 keeps the rule; its collection now keeps the sent notes). */
  private guardNoteMutation(): void {
    if (this.gate.isRequestingChanges && (this.gate.running || this.gate.collecting)) throw new CommandRefused("session_running");
  }

  /**
   * `reject` / `reject_all`: refused with `file_changed_since_review` (`paths`: every such file, nothing reverted)
   * when the user edited a file after the review was collected, unless `force`. A git failure emits `error{scope:"git"}`.
   */
  private async reject(paths: string[], force = false, to: RejectTarget = "accepted"): Promise<void> {
    if (this.gate.reverting) throw new CommandRefused("reverting");
    // MARK: r1-git — §46: a file Claude committed is reverted on disk like any other; its commit stays — a row says so.
    const committed = this.gate.changedFiles.filter((f) => f.committedIn && paths.includes(f.path)).map((f) => `${f.path} (${f.committedIn})`);
    const run = this.gate.reject(paths, force, to);
    this.touch();
    try {
      await run;
    } catch (e) {
      if (e instanceof CommandRefused) {
        this.touch();
        throw e;
      }
      this.fail(errorMessage(e), false, "git", { code: "revert_failed" });
      return;
    } finally {
      this.listingChanged(); // §84: a rejected new file is deleted, a rejected deletion is back
    }
    if (committed.length > 0) {
      const detail = committed.join(", ");
      this.notice(`Reverted on disk; Claude's commit still holds the change (git reset --soft or git revert undoes it): ${detail}`, "session", { code: "reject_committed", detail });
    }
    this.touch();
  }

  /**
   * §34.1 / §66: whether a `file_diff` / `full_file_content` reply names its range — every range but `review`, and `review`
   * too for a file with an `acceptedBase` (its default is `accepted`, so the reply says which base it used).
   */
  private echoSince(path: string, since: DiffSince): boolean {
    return since !== "review" || this.gate.defaultSince(path) === "accepted";
  }

  /** `reject_hunks` (§17): refusals are `result{ok:false}` only; a git failure also emits `error{scope:"git"}`. */
  private async rejectHunks(path: string, hunks: number[], expectedEndTree: string | null, expectedBaseTree: string | null, force: boolean): Promise<void> {
    const run = this.gate.rejectHunks(path, hunks, expectedEndTree, expectedBaseTree, force);
    this.touch();
    try {
      await run;
    } catch (e) {
      if (!(e instanceof CommandRefused)) this.fail(errorMessage(e), false, "git", { code: "revert_failed" });
      throw e instanceof CommandRefused ? e : new CommandRefused(errorMessage(e), { code: "revert_failed" });
    } finally {
      this.listingChanged(); // §84
    }
  }

  /**
   * §83 `save_file`: on the main lane, so no revert, commit or branch switch runs meanwhile; the reverts at a turn's end (§34.2)
   * and their collection are waited for.
   */
  private async saveFile(cmd: Extract<EngineCommand, { type: "save_file" }>): Promise<FileSavedEvent> {
    const cp = this.requireProject();
    const path = await this.savedPath(cp, cmd.path);
    const hidden = !isModsPath(path, cp.root) && (matchesIgnore(path, this.settings.ignorePatterns) || (await cp.ignored([path])).length > 0);
    const saved = await saveProjectFile(cp.root, this.projectGitDir && saveTempDir(this.projectGitDir), cmd, {
      mustWait: () => {
        // The engine stops: the review file may be written for the last time already, and the save would not be in it.
        if (this.disposing) throw new CommandRefused("engine disposed", { code: "engine_disposed" });
        return this.gate.collecting || this.gate.reverting;
      },
      folderChanged: (dir, before, after, names) => this.gate.userSaves.noteFolder(dir, before, after, names),
    });
    if (saved.was) {
      this.gate.userSaves.note(cp.fsPath(saved.path), saved, saved.was);
      this.gate.noteUserSave(path, hidden ? null : saved);
      const record = this.checkpoints.records.at(-1);
      if (record && !record.saved?.includes(path)) {
        record.saved = [...(record.saved ?? []), path];
        this.saveCheckpointFile();
      }
      await this.persistChain; // it holds after a crash from the reply on
      await this.followSave(path);
    }
    return { type: "file_saved", path, version: saved.version, size: saved.size };
  }

  /**
   * §83.4: git's spelling of the file a save names: the list, the trees and the checkpoint records hold that one, not the disk's
   * (a name macOS keeps decomposed, another case). A path git has no name for (not there, in a nested repository) comes back as it
   * is: the save refuses it.
   */
  private async savedPath(cp: GitCheckpoint, sent: unknown): Promise<string> {
    const onDisk = typeof sent === "string" ? repoRelativeInside(cp.root, sent) : null;
    if (onDisk === null) return String(sent);
    try {
      return await cp.gitSpelling(onDisk, [this.gate.turnEndTree, this.gate.heldEndTree, this.gate.turnStartTree]);
    } catch (e) {
      this.log("debug", `git's name of a saved file: ${errorMessage(e)}`);
      return onDisk;
    }
  }

  /** §83.5: what the app shows follows a save: the live changes of a running turn, else the review (a turn's end takes it in itself). */
  private async followSave(path: string): Promise<void> {
    this.live.onSave();
    this.symbolIndex?.refresh([path]);
    this.lsp?.filesChanged();
    this.buildCheck.invalidate(); // MARK: build-check (§85.3)
    this.lint.invalidate(); // MARK: lint (§85.9)
    if (this.gate.running) return;
    try {
      // With nothing left to review, a file of the user's own starts no review (as an edit outside the app does not).
      if (this.gate.hasPendingReview || this.gate.changedFiles.some((f) => f.path === path || f.oldPath === path)) await this.gate.refresh({ saved: path });
      await this.gate.recheckRejectUndo();
    } catch (e) {
      this.log("warn", `the review after a save: ${errorMessage(e)}`);
    }
    this.touch();
    void this.refreshBranches(); // git status: the reply does not wait for it
  }

  // ------------------------------------------------------------------ branches

  /** Reloads `branches`, `isWorktreeDirty` and `project.branch`. Failures only go to the log. */
  private async refreshBranches(): Promise<void> {
    const cp = this.gate.checkpoint;
    if (!cp || this.shadow) return; // §59: a folder tracked without git has no branches
    await this.gate.checkCarried().catch((e) => this.log("warn", `accepted files of ended rounds: ${errorMessage(e)}`)); // sweep2 b.7
    try {
      // MARK: wave3 engine-flow — §36.12: the remote-tracking branches ride along (bases for workbench_create).
      // MARK: a-gitflow — §61: one status for both the raw dirty flag and the switch guard (ignore patterns applied).
      // MARK: git-sync — §68: the remotes, the upstream and an unfinished operation (pull's guard) ride along.
      // §75.3: the remote's default branch (`origin/main`) rides along.
      const [list, status, name, remotes, remoteNames, operation, remoteDefault, leftChanges] = await Promise.all([listBranches(cp), worktreeStatus(cp, this.settings.ignorePatterns), cp.branchName(), remoteBranches(cp).catch(() => []),
        remoteList(cp.root), gitOperation(cp.root), remoteDefaultBranch(cp).catch(() => null), this.leftChangesHere(cp).catch(() => [])]);
      const base = await defaultBranch(cp, list, remotes).catch(() => null);
      const upstream = list.find((b) => b.isCurrent)?.upstream ?? null;
      if (this.gate.checkpoint !== cp) return;
      // §82: what a `leave` would stash (the ignore patterns' files stay) and what was left on this branch before.
      const uncommitted = status.entries.filter((e) => e.paths.some((p) => !matchesIgnore(p, this.settings.ignorePatterns))).length;
      this.branches = { list, isWorktreeDirty: status.dirty, remotes, blocksSwitch: status.blocksSwitch, defaultBranch: base, remoteDefault, remoteNames, upstream, operation, entries: status.entries, uncommitted, leftChanges };
      if (this.project) this.project = { ...this.project, branch: name };
    } catch (e) {
      this.log("warn", `refreshBranches: ${errorMessage(e)}`);
    }
    this.touch();
  }

  /** `before` runs once the guard passed, outside the `branch_failed` wrapping (its refusals go out as they are). */
  private async withBranchGuard(name: string, verb: string, guard: (s: EngineSlices) => BranchSwitchBlocker | null, op: (cp: GitCheckpoint) => Promise<void>, before?: (cp: GitCheckpoint) => Promise<unknown>): Promise<void> {
    const cp = this.gate.checkpoint;
    if (!cp) throw new CommandRefused("no_project");
    const blocker = guard(this.slices());
    if (blocker) throw new CommandRefused(`switch_blocked:${blocker.kind}`);
    await before?.(cp);
    try {
      await op(cp);
    } catch (e) {
      this.fail(`Failed to ${verb} branch ${name}: ${errorMessage(e)}`, false, "git", { code: "branch_failed" });
      this.listingChanged(); // §84: a checkout that failed half-way
      await this.refreshBranches();
      throw new CommandRefused(errorMessage(e), { code: "branch_failed" });
    }
    this.listingChanged();
    this.symbolIndex?.refresh(); // MARK: ide-nav (§65)
    await this.refreshBranches();
  }

  // ------------------------------------------------------------------ §82 uncommitted changes at a task start

  /**
   * §82: the ReviewGate stashes left on the checked-out branch (its name, else HEAD's short commit), newest first, with their
   * files — then (0.6.1) the ones left on a name no local branch has any more (renamed or deleted: `orphaned`), newest first,
   * so they stay reachable — the newest MAX_ORPHANED_LEFT of them. A branch checked out in another worktree is still a
   * branch: its entries are not listed here. Each entry's files cost a few git runs: never more than
   * LEFT_FILES_CONCURRENCY entries at once (this runs with every `branches` refresh).
   */
  private async leftChangesHere(cp: GitCheckpoint): Promise<LeftChanges[]> {
    const [on, stashes] = await Promise.all([leftOnName(cp), leftStashes(cp)]);
    if (stashes.length === 0) return [];
    // Not `refname:short`: a branch with a tag of the same name would read `heads/<name>`.
    const heads = await cp.git(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]);
    const local = new Set(heads.text.split("\n").map((n) => n.trim()).filter(Boolean));
    const here = stashes.filter((s) => s.on === on);
    const orphaned = stashes.filter((s) => s.on !== on && !local.has(s.on)).slice(0, MAX_ORPHANED_LEFT);
    const listed = [...here, ...orphaned];
    const out: LeftChanges[] = new Array(listed.length);
    await mapLimit(listed.map((s, i) => ({ s, i })), LEFT_FILES_CONCURRENCY, async ({ s, i }) => {
      const files = await stashFiles(cp, s.stash).catch(() => ({ tracked: [] as string[], untracked: [] as string[], ok: false }));
      const all = [...new Set([...files.tracked, ...files.untracked])].sort();
      // 0.6.1: left on a detached HEAD (named after its short commit) — there never was a branch to be gone.
      const detached = s.on !== on && (await isCommitName(cp, s.on));
      // 0.6.1: `fileCount` all of them (`paths` stops at MAX_LEFT_PATHS); absent when git could not read them.
      out[i] = {
        stash: s.stash, branch: s.on, at: s.at === null ? null : new Date(s.at * 1000).toISOString(), paths: all.slice(0, MAX_LEFT_PATHS),
        ...(files.ok ? { fileCount: all.length } : {}), ...(s.on !== on ? { orphaned: true as const } : {}), ...(detached ? { detached: true as const } : {}),
      };
    });
    return out;
  }

  /**
   * §82.2 (0.6.1) `drop_left_changes`: 버리기 — exactly the ReviewGate stash `stash` listed in `leftChanges` now is dropped
   * (found again by its commit, as a restore's drop). Nothing in the working tree changes, so no review guard applies.
   */
  private async dropLeftChanges(stash: string): Promise<void> {
    const cp = this.requireProject();
    const wanted = typeof stash === "string" ? stash.trim() : "";
    const left = /^[0-9a-f]{40,64}$/.test(wanted) ? await this.leftChangesHere(cp) : [];
    if (!left.some((l) => l.stash === wanted)) {
      await this.refreshBranches();
      throw new CommandRefused("stash_not_found");
    }
    const run = await dropLeftStash(cp, wanted);
    this.lostStashes("drop_left_changes", run.lost);
    await this.refreshBranches();
    this.log("info", `drop_left_changes: dropped stash ${wanted.slice(0, 12)}`);
  }

  /**
   * §82 `create_branch {changes}` and `switch_branch {changes}` (`create` false: an existing branch). `bring`: only the dirty
   * check goes (a turn in flight or a pending review still refuse); git carries the changes or refuses the switch, then
   * `changes_conflict` names the files and nothing changed. `leave`: the changes the ignore patterns do not hide go into a
   * stash on the current branch first ("ReviewGate: left on <branch> (rg-<token>)"); when anything after that fails they
   * are put back before the refusal, so a failed start never loses or hides them.
   */
  private async branchWithChanges(o: { name: string; from: string | null; create: boolean; fetch: boolean; requireFetch: boolean; changes: BranchChanges; id: string | undefined }): Promise<CreateBranchResultEvent | undefined> {
    const { name, from, create, changes, id } = o;
    const verb = create ? "create_branch" : "switch_branch";
    const cp = this.requireProject();
    const guard = () => {
      const blocker = changes === "bring" && create && from === null ? createBlocker(this.slices()) : changesBlocker(this.slices());
      if (blocker) throw new CommandRefused(`switch_blocked:${blocker.kind}`);
    };
    guard();
    if (!(await isValidBranchName(cp.root, name))) throw new CommandRefused(`invalid_branch_name:${name}`);
    if (from !== null && (from.length === 0 || from.startsWith("-"))) throw new CommandRefused(`invalid_branch_name:${from}`);
    // Switching to the branch that is checked out already changes nothing (and leaves nothing).
    if (!create && (await cp.branchName()) === name) return undefined;
    if (from !== null && o.fetch) await this.fetchRemoteBase(cp, from, true, undefined, o.requireFetch);
    // Again right before anything is set aside or switched: a turn may have started meanwhile (one the CLI started itself,
    // §52.1, or a prompt typed in a terminal chat, §57) — its files are never stashed or switched under it.
    guard();
    const changed = await changedPaths(cp, this.settings.ignorePatterns);
    const pending = changed.paths;
    let stash: string | null = null;
    if (changes === "leave" && pending.length > 0) {
      const on = (await leftOnName(cp)) ?? "HEAD";
      try {
        stash = await stashPaths(cp, pending, leftOnMessage(on), { everything: changed.everything });
      } catch (e) {
        await this.refreshBranches();
        const line = e instanceof StashError ? e.line : errorMessage(e);
        this.log("warn", `${verb}: the changes could not be left on ${on}: ${line}`);
        throw new CommandRefused(`stash_failed:${line}`, { code: "stash_failed" });
      }
      if (stash) this.log("info", `${verb}: ${pending.length} changed path(s) left on ${on} (stash ${stash.slice(0, 12)})`);
    }
    const run = await switchTo(cp, name, from, create, create && (await this.fromOtherRemote(cp, from)));
    if (!run.ok) {
      if (stash) {
        const back = await applyAndDrop(cp, stash);
        if (!back.ok) this.log("warn", `${verb}: the left changes could not be put back (${back.line}) — they stay in stash ${stash}`);
        else this.lostStashes(verb, back.lost);
      }
      this.listingChanged();
      await this.refreshBranches();
      if (run.overwritten.length > 0) {
        const shown = run.overwritten.slice(0, 5).join(", ") + (run.overwritten.length > 5 ? ", …" : "");
        throw new CommandRefused(`changes_conflict:${shown}`, { code: "changes_conflict", paths: run.overwritten.slice(0, MAX_CHANGE_PATHS) });
      }
      this.fail(`Failed to ${create ? "create" : "switch to"} branch ${name}: ${run.line}`, false, "git", { code: "branch_failed" });
      throw new CommandRefused(run.line, { code: "branch_failed" });
    }
    this.listingChanged();
    this.symbolIndex?.refresh(); // MARK: ide-nav (§65)
    if (stash) await this.changesMoved(verb);
    await this.refreshBranches();
    const outcome: "left" | "brought" | null = stash ? "left" : changes === "bring" && pending.length > 0 ? "brought" : null;
    return id && outcome ? { type: "result", id, ok: true, changes: outcome, ...(stash ? { stash } : {}) } : undefined;
  }

  /**
   * §82 `restore_left_changes`: exactly the ReviewGate stash `stash` left on this branch is applied (its staged part too when
   * git can) and dropped. Decided before anything is touched: changes here in its files, or the branch having changed them in
   * a way that does not merge, refuse `restore_conflict:<local|branch>` with the files, and the stash stays.
   */
  private async restoreLeftChanges(stash: string): Promise<void> {
    const cp = this.requireProject();
    const blocker = changesBlocker(this.slices());
    if (blocker) throw new CommandRefused(`switch_blocked:${blocker.kind}`);
    const wanted = typeof stash === "string" ? stash.trim() : "";
    const left = /^[0-9a-f]{40,64}$/.test(wanted) ? await this.leftChangesHere(cp) : [];
    if (!left.some((l) => l.stash === wanted)) {
      await this.refreshBranches();
      throw new CommandRefused("stash_not_found");
    }
    const check = await checkRestore(cp, wanted);
    if (!check.ok) throw new CommandRefused(`restore_conflict:${check.kind}`, { code: "restore_conflict", paths: check.paths });
    const run = await applyAndDrop(cp, wanted);
    this.listingChanged();
    if (run.ok) this.lostStashes("restore_left_changes", run.lost);
    if (run.ok) await this.changesMoved("restore_left_changes");
    await this.refreshBranches();
    if (!run.ok) {
      this.log("warn", `restore_left_changes: ${run.line} — the stash stays`);
      throw new CommandRefused(`restore_failed:${run.line}`, { code: "restore_failed" });
    }
    this.log("info", `restore_left_changes: put back stash ${wanted.slice(0, 12)}`);
  }

  /**
   * §82.2: another session's stash entries a drop took by mistake (the shared stack moved between the lookup and the drop)
   * and `git stash store` could not put back — said with their commits, so `git stash store <commit>` brings each back.
   */
  private lostStashes(verb: string, lost: readonly string[] | undefined): void {
    for (const commit of lost ?? []) {
      this.fail(`${verb}: another stash entry was dropped by mistake and could not be stored back — \`git stash store ${commit}\` puts it back`, false, "git", { code: "stash_lost" });
    }
  }

  /**
   * §82: the user's changes were set aside or put back by ReviewGate — the review's trees (a carried base, a review standing
   * with nothing pending) are taken again, so the next turn never lists them as Claude's (`ReviewGate.changesMoved`).
   */
  private async changesMoved(verb: string): Promise<void> {
    await this.gate.changesMoved(this.bgCarry || (this.sessionState.backgroundTasks ?? []).length > 0)
      .catch((e) => this.log("warn", `${verb}: the review's base could not be taken again: ${errorMessage(e)}`));
  }

  /**
   * §82.3 `task_start_check`: what a task start would meet in the base project at `path` — read-only, for any folder (the
   * window's own engine answers it with or without a project). The default workbench folder is `workbenchPath`'s, with the
   * client's `location` (a base project's own setting) or this engine's.
   */
  private async taskStartCheck(cmd: Extract<EngineCommand, { type: "task_start_check" }>): Promise<TaskStartCheckEvent> {
    const path = typeof cmd.path === "string" ? cmd.path.trim() : "";
    if (!path || !isAbsolute(path)) throw new CommandRefused("bad_task_start_check");
    const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
    const folder = text(cmd.folder);
    // A git that fails is this command's refusal with git's line — never the `error` event (it is asked at every pause in typing).
    const check = await taskStartCheck(path, { branch: text(cmd.branch), folder: folder ? resolve(folder) : null, id: text(cmd.taskId) },
      this.settings.ignorePatterns, (branch, common, worktrees) => this.workbenchPath(branch, null, cmd.location, common, worktrees))
      .catch((e: unknown) => {
        throw e instanceof CommandRefused ? e : new CommandRefused(`task_start_check_failed:${errorMessage(e)}`);
      });
    return { type: "task_start_check", ...check };
  }

  // ------------------------------------------------------------------ workbenches (docs/M10-WORKBENCHES.md)

  /** MARK: lsp — §73: the bundle, looked for once per engine. */
  private lspBundle(): LspBundle | null {
    if (this.lspBundleFound === undefined) this.lspBundleFound = findBundle(this.lspDir);
    return this.lspBundleFound;
  }

  /** MARK: lsp — §73: the open project's language server (`requireProject` first); nothing starts until it is asked. */
  private navLsp(): LspService {
    if (!this.lsp) {
      const cp = this.requireProject();
      this.lsp = new LspService({
        root: cp.root,
        bundle: () => this.lspBundle(),
        listFiles: () => gitFiles(cp.root),
        onChange: () => this.touch(),
        log: (msg) => this.log("info", msg),
        env: { ...this.childEnv(), ...(this.toolchainPath ? { PATH: this.toolchainPath } : {}) },
        ...(this.lspTiming ? { timing: this.lspTiming } : {}),
      });
      this.lsp.setEnabled(this.settings.languageServer !== false);
    }
    return this.lsp;
  }

  /**
   * MARK: diagnostics — §85.1: queues a check of a JS / TS / Vue file (the editor's `text`, else the disk's); the answer is
   * a `diagnostics` event. Refused when the setting is off, for another kind of file, a path outside the project.
   * MARK: lint — §85.9: the project's own ESLint lints it too, when allowed — also with the setting off (its own consent).
   */
  private fileDiagnostics(path: unknown, version: unknown, text: unknown): void {
    const root = this.requireProject().root;
    const ts = this.settings.languageServer !== false;
    if (!ts && !this.lint.active(root)) throw new CommandRefused("diagnostics_off");
    if (typeof version !== "string" || version === "" || version.length > 200) throw new CommandRefused("invalid_version");
    if (text !== undefined && typeof text !== "string") throw new CommandRefused("invalid_text");
    const rel = typeof path === "string" ? repoRelativeInside(root, path) : null;
    if (rel === null) throw new CommandRefused("invalid_path");
    if (!LSP_FILE.test(rel)) throw new CommandRefused("diagnostics_unsupported: not a JavaScript, TypeScript or Vue file");
    if (typeof text === "string" && text.length > LSP_FILE_MAX_BYTES) throw new CommandRefused("diagnostics_unsupported: larger than 4 MB");
    const lint = this.lint.active(root, rel); // §85.9: a legacy config without a TypeScript / Vue parser skips those files
    if (!ts && !lint) throw new CommandRefused("diagnostics_off");
    if (ts) {
      this.navLsp();
      this.diagnostics.request(rel, path as string, version, text ?? null);
    }
    if (lint) this.lint.request(rel, path as string, version, text ?? null);
  }

  /** MARK: lsp — §73.2: a project closes or switches: its server stops. */
  private stopLsp(): Promise<void> {
    this.diagnostics.clear(); // MARK: diagnostics — §85.1: another project's checks are never answered
    const lsp = this.lsp;
    this.lsp = null;
    return lsp ? lsp.stop().catch(() => undefined) : Promise.resolve();
  }

  /** MARK: ide-nav — §65: the open project's symbol index (`requireProject` first). */
  private navIndex(): SymbolIndex {
    if (!this.symbolIndex) {
      const cp = this.requireProject();
      this.symbolIndex = new SymbolIndex({ root: cp.root, onChange: () => this.touch() });
    }
    return this.symbolIndex;
  }

  private requireProject(): GitCheckpoint {
    const cp = this.gate.checkpoint;
    if (!cp) throw new CommandRefused("no_project");
    return cp;
  }

  /**
   * Rebuilds `state.workbenches` from `git worktree list` + our lock files. `withDirty` runs the
   * 2 s-bounded `status --porcelain` per worktree; otherwise the previous `dirty` is carried over
   * (the current worktree's from `branches.isWorktreeDirty`). Failures only go to the log.
   */
  private async refreshWorkbenches(withDirty: boolean, forceDirty = false): Promise<void> {
    const cp = this.gate.checkpoint;
    if (!cp || this.shadow) return; // §59: nor worktrees
    try {
      const [common, worktrees] = await Promise.all([commonDir(cp.root), listWorktrees(cp.root)]);
      if (this.gate.checkpoint !== cp) return;
      const previous = new Map(this.workbenches.list.map((w) => [w.path, w.dirty]));
      const list = await Promise.all(
        worktrees.filter((w) => !w.bare).map(async (w, i): Promise<WorkbenchInfo> => {
          const isMain = i === 0;
          const isCurrent = samePath(w.path, cp.root);
          const dir = await linkedGitDir(w, common, isMain);
          const lock = dir ? await readLock(dir) : null;
          const locked = lock && isPidAlive(lock.pid) ? { pid: lock.pid, since: lock.since, client: lock.client } : null;
          let dirty: boolean | null;
          // wave4 w4-install (daily-08): the last known value now; the scan below (≤4 at a time) brings the new one.
          if (withDirty) dirty = isCurrent ? this.branches.isWorktreeDirty : (this.dirtyScan.cached(w.path) ?? previous.get(w.path) ?? null);
          else if (isCurrent) dirty = this.branches.isWorktreeDirty;
          else dirty = previous.get(w.path) ?? null;
          return { path: w.path, branch: w.branch, head: w.head, isMain, isCurrent, locked, dirty };
        }),
      );
      if (this.gate.checkpoint !== cp) return;
      this.workbenches = { list, current: cp.root, managedRoot: managedWorktreeRoot(this.settings, common) };
      if (withDirty) {
        this.touch(); // wave4 w4-install: the list first, each worktree's answer as it comes
        await this.dirtyScan.scan(list.map((w) => w.path), (path, dirty) => this.setWorkbenchDirty(cp, path, dirty), { force: forceDirty });
      }
    } catch (e) {
      this.log("warn", `refreshWorkbenches: ${errorMessage(e)}`);
    }
    this.touch();
  }

  /** MARK: wave4 w4-install (daily-08): one scanned worktree's answer into the list (which may have been rebuilt meanwhile). */
  private setWorkbenchDirty(cp: GitCheckpoint, path: string, dirty: boolean | null): void {
    if (this.gate.checkpoint !== cp) return;
    const list = this.workbenches.list;
    const i = list.findIndex((w) => w.path === path);
    if (i === -1 || list[i]!.dirty === dirty) return;
    this.workbenches = { ...this.workbenches, list: list.map((w, j) => (j === i ? { ...w, dirty } : w)) };
    this.touch();
  }

  /**
   * `workbench_create` (M10; wave3 engine-flow §36.12 / §36.14): `fetch → create → copy → setup → done`, each a
   * `workbench_progress` keyed by the new worktree's path, the reply after `done`. A remote base is fetched first (unless
   * `fetch: false` / `fetchBase: false`) and the new branch gets no upstream; `fromPr` fetches `refs/pull/<n>/head` unless a
   * local branch of that name exists. A failed setup does not fail the create.
   */
  private async workbenchCreate(cmd: Extract<EngineCommand, { type: "workbench_create" }>): Promise<WorkbenchCreateResultEvent | undefined> {
    const cp = this.requireProject();
    const name = cmd.branch.trim();
    // §49: a task is checked before anything is created.
    const task = cmd.task === undefined ? null : { text: taskText(cmd.task?.text), mode: cmd.task?.mode, draft: cmd.task?.draft === true }; // §63 draft
    if (task && task.text === null) throw new CommandRefused("invalid_task");
    if (task && task.mode !== undefined && !isPermissionMode(task.mode)) throw new CommandRefused("invalid_mode");
    if (!(await isValidBranchName(cp.root, name))) throw new CommandRefused(`invalid_branch_name:${cmd.branch}`);
    const [common, worktrees] = await Promise.all([commonDir(cp.root), listWorktrees(cp.root)]);
    // §82: a worktree whose folder was deleted (`prunable`) has nothing to open: it never holds the branch or the folder.
    const inUse = worktrees.find((w) => w.branch === name && !w.prunable);
    // §75.3: the worktree's path in the refusal's data too (the client offers to open it).
    if (inUse) throw new CommandRefused(`branch_in_use:${inUse.path}`, { paths: [inUse.path] });
    const path = this.workbenchPath(name, cmd.path ?? null, cmd.location, common, worktrees);
    // §82: an empty folder is taken (git takes one too); anything else there is refused.
    if (existsSync(path) && !isEmptyDirectory(path)) throw new CommandRefused(`path_exists:${path}`);
    const replaceMissing = worktrees.some((w) => w.prunable && !w.locked && (w.branch === name || samePath(w.path, path)));
    const existing = await branchExists(cp.root, name);
    const ws = this.settings.workbenchSetup;
    const progress = (step: WorkbenchStep, extra: { logTail?: string; exitCode?: number | null } = {}): void => this.emit({ type: "workbench_progress", path, branch: name, step, ...extra });
    let from = existing ? null : cmd.from ?? null;
    let noTrack = false;
    let tempRef: string | null = null;
    if (!existing && cmd.fromPr && typeof cmd.fromPr === "object") {
      const n = cmd.fromPr.number;
      if (!Number.isInteger(n) || n <= 0) throw new CommandRefused("invalid_pr_number");
      const remote = await this.prRemote(cp.root, n);
      if (!remote) throw new CommandRefused("fetch_failed:no remote", { code: "fetch_failed" });
      tempRef = `refs/reviewgate/pr-fetch/${n}`;
      progress("fetch");
      const r = await fetchRef(cp.root, remote, `+refs/pull/${n}/head:${tempRef}`);
      progress("fetch", { logTail: r.logTail, exitCode: r.exitCode });
      if (!r.ok) throw new CommandRefused(`fetch_failed:${firstLogLine(r.logTail)}`, { code: "fetch_failed" });
      from = (await cp.git(["rev-parse", "--verify", `${tempRef}^{commit}`])).text.trim();
      noTrack = true;
    } else if (from) {
      noTrack = await this.fetchRemoteBase(cp, from, cmd.fetch ?? ws?.fetchBase ?? true, progress, cmd.requireFetch === true);
      // §82.3 (0.6.1): a branch made from the remote branch of its own name (`origin/<name>`) tracks it, as `git switch` would —
      // on origin only: ReviewGate pushes there, and a fork's `upstream` is rarely the user's to push to.
      const remoteRef = noTrack ? splitRemoteRef(from, await remoteNames(cp.root)) : null;
      if (remoteRef?.branch === name && remoteRef.remote === PUSH_REMOTE) noTrack = false;
    }
    progress("create");
    try {
      await addWorktree(cp.root, { path, branch: name, from, existingBranch: existing, noTrack, ...(replaceMissing ? { replaceMissing: true } : {}) });
    } catch (e) {
      this.fail(`Failed to create workbench ${name}: ${errorMessage(e)}`, false, "git", { code: "workbench_failed" });
      throw new CommandRefused(errorMessage(e), { code: "workbench_failed" });
    } finally {
      if (tempRef) await cp.git(["update-ref", "-d", tempRef], { allowFailure: true }).catch(() => undefined);
    }
    if (task?.text) await this.handTaskTo(path, cp.root, task.text, task.mode, task.draft);
    const setupExit = cmd.setup === false ? undefined : await this.prepareWorkbench(cp.root, path, ws, progress);
    progress("done", setupExit !== undefined ? { exitCode: setupExit } : {});
    await this.refreshBranches();
    await this.refreshWorkbenches(false);
    // §75.3: an existing branch was checked out (no new one).
    return existing && cmd.id ? { type: "result", id: cmd.id, ok: true, existingBranch: true } : undefined;
  }

  /**
   * §36.12 / §75.3: a remote-tracking `from` (`origin/develop`) is fetched first when `fetch`; a failed fetch goes on from
   * the local ref if there is one (not with `requireFetch`, §82), else it is refused `fetch_failed`. True when `from` is
   * remote-tracking (a new branch from it gets no upstream in a workbench).
   */
  /**
   * §82.3 (0.6.1): `from` is a remote-tracking branch of another remote than origin (a fork's `upstream`): a branch made from
   * it does not track it (`--no-track`) — ReviewGate pushes to origin, and `git push` would otherwise go to that remote.
   */
  private async fromOtherRemote(cp: GitCheckpoint, from: string | null): Promise<boolean> {
    if (!from) return false;
    const remoteRef = splitRemoteRef(from, await remoteNames(cp.root));
    return remoteRef !== null && remoteRef.remote !== PUSH_REMOTE;
  }

  private async fetchRemoteBase(cp: GitCheckpoint, from: string, fetch: boolean, progress?: (step: WorkbenchStep, extra?: { logTail?: string; exitCode?: number | null }) => void, requireFetch = false): Promise<boolean> {
    const remoteRef = splitRemoteRef(from, await remoteNames(cp.root));
    if (!remoteRef) return false;
    // The branch part goes into a refspec: a plain branch name only (no `:`, `*`, `^`, leading `-`, …).
    if (!(await isValidBranchName(cp.root, remoteRef.branch))) throw new CommandRefused(`invalid_branch_name:${from}`);
    if (fetch) {
      progress?.("fetch");
      const r = await fetchRef(cp.root, remoteRef.remote, `+refs/heads/${remoteRef.branch}:refs/remotes/${remoteRef.remote}/${remoteRef.branch}`);
      progress?.("fetch", { logTail: r.logTail, exitCode: r.exitCode });
      // §82 `requireFetch`: the client offers the local copy itself ("가지고 있는 <base>로 시작"), so no silent fallback.
      if (!r.ok && (requireFetch || !(await refExists(cp.root, `refs/remotes/${from}`)))) throw new CommandRefused(`fetch_failed:${firstLogLine(r.logTail)}`, { code: "fetch_failed" });
    }
    return true;
  }

  /**
   * §49: the task goes into the new worktree's git dir, where its window's engine takes it on `open_project`. A write that
   * fails refuses the create (`task_handoff_failed`) — the worktree is there, the task text stays with the client.
   */
  private async handTaskTo(path: string, fromRoot: string, text: string, mode: PermissionMode | undefined, draft = false): Promise<void> {
    try {
      const gitDir = await resolveGitDir(path);
      await writeTaskHandoff(gitDir, { version: 1, from: { path: fromRoot, name: basename(fromRoot) }, text, ...(mode ? { mode } : {}), ...(draft ? { draft: true as const } : {}), at: new Date().toISOString() });
      this.log("info", `task handed to ${path}${mode ? ` (${mode})` : ""}`);
    } catch (e) {
      await this.refreshWorkbenches(false).catch(() => undefined);
      this.log("warn", `workbench_create: handing the task to ${path} failed: ${errorMessage(e)}`);
      throw new CommandRefused(`task_handoff_failed:${errorMessage(e)}`, { code: "task_handoff_failed" });
    }
  }

  /** §75.3: branch → tip of the branches the last `workbench_done_scan` found with a merged PR. */
  private readonly prMergedTips = new Map<string, string>();

  /**
   * `workbench_remove`; §75.3 `deleteBranch`: then `git branch -d` (`-D` with `force`) of its branch — a refused delete
   * keeps the branch and does not fail the remove (`branchKept: <git's line>` in the reply). `head` / `branch`: the commit
   * and branch the client acted on — another HEAD or branch there now (a commit made since, `git switch -c` at the same
   * commit, even with force) is refused `worktree_head_changed` before anything goes. The -D of force, or of a merged PR's
   * branch (only when `head` names the tip that scan found), deletes the branch atomically at that tip (`deleteBranchAt`,
   * `git update-ref -d`).
   */
  private async workbenchRemove(path: string, force: boolean, deleteBranch: boolean, id: string | undefined, head: string | null = null, branch: string | null = null): Promise<WorkbenchRemoveResultEvent | undefined> {
    const cp = this.requireProject();
    const [common, worktrees] = await Promise.all([commonDir(cp.root), listWorktrees(cp.root)]);
    const wanted = canonicalPath(path);
    const index = worktrees.findIndex((w) => samePath(w.path, path) || samePath(canonicalPath(w.path), wanted));
    if (index === -1) throw new CommandRefused(`unknown_worktree:${path}`);
    const wt: GitWorktree = worktrees[index]!;
    if (index === 0) throw new CommandRefused("cannot_remove_main");
    if (samePath(canonicalPath(wt.path), canonicalPath(cp.root))) throw new CommandRefused("cannot_remove_current");
    // A later scan (hourly, another row's) may have renewed what it knows; the client's row is what the user gave up.
    if ((head !== null && head !== wt.head) || (branch !== null && branch !== wt.branch)) throw new CommandRefused("worktree_head_changed");
    if (!force) {
      const dir = await linkedGitDir(wt, common, false);
      const lock = dir ? await readLock(dir) : null;
      if (lock && isPidAlive(lock.pid)) throw new CommandRefused(`worktree_locked:${lock.pid}`);
      if ((await worktreeDirty(wt.path)) === true) throw new CommandRefused("worktree_dirty");
    }
    try {
      await removeWorktree(cp.root, wt.path, force);
    } catch (e) {
      this.fail(`Failed to remove workbench ${wt.path}: ${errorMessage(e)}`, false, "git", { code: "workbench_failed" });
      throw new CommandRefused(errorMessage(e), { code: "workbench_failed" });
    }
    let branchKept: string | null = null;
    if (deleteBranch && wt.branch) {
      const prTip = this.prMergedTips.get(wt.branch);
      const prMerged = prTip !== undefined && prTip === wt.head && head === wt.head;
      const out = await (force || prMerged ? this.deleteBranchAt(cp, wt.branch, head ?? wt.head) : cp.git(["branch", "-d", "--", wt.branch], { allowFailure: true }))
        .catch((e: unknown) => ({ status: 1, stderr: errorMessage(e), text: "" }));
      if (out.status !== 0) {
        branchKept = gitErrorLine(out);
        this.log("info", `workbench_remove: kept branch ${wt.branch}: ${branchKept}`);
      }
    }
    // Its admin dir went with it: drop its refs/reviewgate/wt-<name>/ pins (review + history).
    await this.pruneWorktreeNamespaces(cp);
    await this.refreshBranches();
    await this.refreshWorkbenches(false);
    return branchKept !== null && id ? { type: "result", id, ok: true, branchKept } : undefined;
  }

  /**
   * §75.3: `git branch -D` of `branch` only while it is still at `tip` — the remove can take seconds, and a commit made
   * there meanwhile (Claude Code in a terminal) must not go with it: `git update-ref -d refs/heads/<branch> <tip>` is
   * refused when the branch moved. As -D, a branch another worktree has checked out, or is rebasing or bisecting (its
   * HEAD is detached then: `rebase-merge/head-name`, `rebase-apply/head-name` or `BISECT_START` in its git dir names the
   * branch), stays; its config section goes.
   */
  private async deleteBranchAt(cp: GitCheckpoint, branch: string, tip: string): Promise<{ status: number | null; stderr: string; text: string }> {
    const [common, worktrees] = await Promise.all([commonDir(cp.root), listWorktrees(cp.root)]);
    const ref = `refs/heads/${branch}`;
    const busyOn = async (w: GitWorktree, main: boolean): Promise<boolean> => {
      const dir = await linkedGitDir(w, common, main);
      if (!dir) return false;
      const said = await Promise.all(["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"].map((f) => readFile(join(dir, f), "utf8").then((t) => t.trim(), () => null)));
      return said[0] === ref || said[1] === ref || said[2] === branch || said[2] === ref;
    };
    let holder: GitWorktree | undefined;
    for (const [i, w] of worktrees.entries()) if (w.branch === branch || (await busyOn(w, i === 0))) { holder = w; break; }
    if (holder) return { status: 1, stderr: `error: cannot delete branch '${branch}' used by worktree at '${holder.path}'`, text: "" };
    const out = await cp.git(["update-ref", "-d", `refs/heads/${branch}`, tip], { allowFailure: true });
    if (out.status === 0) await cp.git(["config", "--remove-section", `branch.${branch}`], { allowFailure: true }).catch(() => undefined);
    return out;
  }

  /**
   * §75.3 `workbench_done_scan`: `git fetch --prune --no-tags <remote>` first (`fetch`; a failure goes on with what is local),
   * then the done workbenches (`git/workbenchDone.ts`) — PRs through gh on the remote's host and repository when gh is there.
   * The remote is `origin`, else the only one.
   */
  private async workbenchDoneScan(fetch: boolean): Promise<WorkbenchDoneEvent> {
    const cp = this.requireProject();
    const [common, worktrees, remotes] = await Promise.all([commonDir(cp.root), listWorktrees(cp.root), remoteNames(cp.root)]);
    const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0]! : null;
    if (fetch && remote) {
      const run = await fetchRemotes(cp.root, { remote, prune: true, quiet: true, noTags: true });
      if (run.ok) await this.refreshBranches();
      else this.log("info", `workbench_done_scan: fetch ${remote} failed (${run.line}); going on with what is local`);
    }
    let prMerged: MergedPR | null = null;
    if (remote) {
      const url = await runGit(cp.root, ["remote", "get-url", "--", remote], { allowFailure: true, timeoutMs: 5000 }).catch(() => null);
      const repo = url && url.status === 0 ? parseRemoteURL(url.text.trim()) : null;
      const gh = repo ? await this.resolveGH().catch(() => null) : null;
      if (repo && gh) prMerged = (branch) => mergedPR(gh, repo, branch);
    }
    const items = await doneWorkbenches(cp, {
      worktrees,
      remote,
      prMerged,
      locked: async (wt) => {
        const dir = await linkedGitDir(wt, common, false);
        const lock = dir ? await readLock(dir) : null;
        return lock !== null && isPidAlive(lock.pid);
      },
    });
    // A squash-merged PR's branch is "not fully merged" to git: remember its tip so `workbench_remove {deleteBranch}` may
    // delete exactly that commit with -D (a commit added after the scan keeps -d's check).
    this.prMergedTips.clear();
    for (const item of items) {
      if (item.reason !== "pr_merged") continue;
      const tip = await runGit(cp.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${item.branch}`], { allowFailure: true, timeoutMs: 5000 }).catch(() => null);
      if (tip && tip.status === 0) this.prMergedTips.set(item.branch, tip.text.trim());
    }
    return { type: "workbench_done", items };
  }

  // MARK: wave3 engine-flow — §36.12 / §36.14 workbench setup

  /** Where a workbench of `branch` goes: `path` wins, else `location` (default `settings.workbenchSetup.location`, managed). */
  private workbenchPath(branch: string, explicitPath: string | null, location: unknown, common: string, worktrees: GitWorktree[]): string {
    if (explicitPath?.trim()) return resolve(explicitPath.trim());
    const loc = location === "sibling" || location === "managed" ? location : this.settings.workbenchSetup?.location;
    const main = worktrees[0];
    if (loc === "sibling" && main && !main.bare) return siblingPath(main.path, branch);
    return join(managedWorktreeRoot(this.settings, common), slugify(branch));
  }

  /** `workbench_preview`: the path `workbench_create` would use and the files it would copy (≤ 500 listed, every byte counted). */
  private async workbenchPreview(branch: string, location: unknown): Promise<WorkbenchPreviewEvent> {
    const cp = this.requireProject();
    const name = typeof branch === "string" ? branch.trim() : "";
    if (!(await isValidBranchName(cp.root, name))) throw new CommandRefused(`invalid_branch_name:${String(branch)}`);
    const [common, worktrees] = await Promise.all([commonDir(cp.root), listWorktrees(cp.root)]);
    const path = this.workbenchPath(name, null, location, common, worktrees);
    const items = await filesToCopy(cp.root, this.settings.workbenchSetup);
    const totalBytes = items.reduce((n, f) => n + f.bytes, 0);
    return { type: "workbench_preview", path, copy: items.slice(0, PREVIEW_MAX_ENTRIES), totalBytes, count: items.length, ...(items.length > PREVIEW_MAX_ENTRIES ? { truncated: true as const } : {}) };
  }

  /**
   * The copy and the setup of a new workbench (§36.12): the matched local files of this worktree, then the user's own
   * `setupCommand` in the new one. Returns the setup's exit code (null: killed), undefined when no setup ran.
   */
  private async prepareWorkbench(srcRoot: string, path: string, ws: WorkbenchSetup | undefined, progress: (step: WorkbenchStep, extra?: { logTail?: string; exitCode?: number | null }) => void): Promise<number | null | undefined> {
    const patterns = await copyPatternsFor(srcRoot, ws).catch(() => [] as string[]);
    if (patterns.length > 0) {
      progress("copy");
      try {
        const items = await matchingFiles(srcRoot, patterns);
        progress("copy", { logTail: copyLog(await copyFiles(srcRoot, path, items), items.length) });
      } catch (e) {
        progress("copy", { logTail: `Copy failed: ${errorMessage(e)}\n` });
      }
    }
    const command = typeof ws?.setupCommand === "string" ? ws.setupCommand.trim() : "";
    if (!command) return undefined;
    progress("setup");
    const tc = await this.locate().catch(() => null);
    let stop: (() => void) | null = null;
    const run = await runSetupCommand(command, path, { ...this.childEnv(), ...(tc?.path ? { PATH: tc.path } : {}) }, {
      platform: this.platform,
      onOutput: (logTail) => progress("setup", { logTail }),
      onStart: (s) => {
        stop = s;
        this.setupStops.add(s);
      },
    });
    if (stop) this.setupStops.delete(stop);
    if (run.exitCode !== 0) this.log("warn", `workbench setup in ${path} ended with ${run.exitCode === null ? "a kill (timeout)" : `exit ${run.exitCode}`}`);
    progress("setup", { logTail: run.logTail, exitCode: run.exitCode });
    return run.exitCode;
  }

  /** §36.14: the remote whose URL is the PR's repository (the PR tab's summary of PR `number`), else `origin`, else the only one. */
  private async prRemote(root: string, number: number): Promise<string | null> {
    const names = await remoteNames(root);
    if (names.length === 0) return null;
    const summary = (this.pr.selectedSummary?.number === number ? this.pr.selectedSummary : null) ?? [...this.pr.mine, ...this.pr.reviewRequested].find((s) => s.number === number) ?? null;
    if (summary) {
      const want = `${summary.host}/${summary.repo}`.toLowerCase();
      for (const name of names) {
        const out = await runGit(root, ["remote", "get-url", "--", name], { allowFailure: true, timeoutMs: 5000 }).catch(() => null);
        const parsed = out && out.status === 0 ? parseRemoteURL(out.text.trim()) : null;
        if (parsed && `${parsed.host}/${parsed.owner}/${parsed.repo}`.toLowerCase() === want) return name;
      }
    }
    return names.includes("origin") ? "origin" : names.length === 1 ? names[0]! : null;
  }

  // ------------------------------------------------------------------ MARK: task-start — §63 task_fetch

  /**
   * One GitHub issue for "Start from a task": an issue URL names its host and repository; a number (`123`, `#123`) is the
   * `origin` remote's repository, `owner/repo#123` on `origin`'s host (github.com without a remote). Every call names the
   * host (`--repo HOST/O/R`), as the PR browser's do.
   */
  private async taskFetch(rawRef: unknown): Promise<FetchedTask> {
    const ref = typeof rawRef === "string" ? parseTaskRef(rawRef) : null;
    if (!ref) throw new CommandRefused("bad_task_ref");
    let host = ref.host;
    let repo = ref.repo;
    if (host === null || repo === null) {
      const remoteURL = this.gate.checkpoint ? await this.gate.checkpoint.remoteURL() : null;
      const remote = remoteURL ? parseRemoteURL(remoteURL) : null;
      if (repo === null && !remote) throw new CommandRefused("no_remote");
      host ??= remote?.host ?? DEFAULT_GH_HOST;
      repo ??= `${remote!.owner}/${remote!.repo}`;
    }
    let gh: ResolvedGH;
    try {
      gh = await this.resolveGH();
    } catch {
      throw new CommandRefused("gh_missing");
    }
    try {
      return await fetchTask(gh, host, repo, ref.number);
    } catch (e) {
      const msg = errorMessage(e);
      if (msg === "not_found") throw new CommandRefused("not_found", { code: "not_found" });
      throw new CommandRefused(msg.startsWith("task_fetch_failed:") ? msg : `task_fetch_failed:${firstLineOf(msg)}`, { code: "task_fetch_failed" });
    }
  }

  // ------------------------------------------------------------------ §75.2 task_read

  /**
   * `task_read`: a fresh read-only query in the project's cwd (no fork of the chat, no session file) reads the task at
   * `ref` with the MCP server `server`'s tools only and answers one JSON object; side lane and limit, stopped after
   * `taskReadTimeoutMs`. A server this project does not have (or has turned off) is refused before anything starts.
   */
  private async taskRead(rawRef: unknown, rawServer: unknown, rawFields: unknown): Promise<TaskReadEvent> {
    if (!this.project) throw new CommandRefused("no_project");
    const req = taskReadRequest(rawRef, rawServer, rawFields);
    if (!req) throw new CommandRefused("bad_task_read");
    const fail = (why: string) => new CommandRefused(`task_read_failed:${why}`, { code: "task_read_failed" });
    const prefix = mcpToolName(req.server, "");
    if (!(await this.hasMcpServer(prefix))) throw fail(`mcp_server_missing:${req.server}`);
    const run = await this.side.startDetached({
      key: `task_read:${randomUUID()}`,
      prompt: taskReadPrompt(req, prefix),
      fresh: true,
      withMcp: true,
      options: { persistSession: false, allowWeb: false, system: TASK_READ_SYSTEM, onlyTools: [prefix] },
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), this.taskReadTimeoutMs)));
    const result = await Promise.race([run.done, timeout]);
    clearTimeout(timer);
    if (result === "timeout") {
      await run.cancel();
      throw fail("timeout");
    }
    if (result.stopReason === "interrupted") throw fail("cancelled");
    if (result.error) throw fail(firstLineOf(result.error));
    const answer = parseTaskRead(result.text, req.fields.map((f) => f.name));
    if (!answer) throw fail("no JSON in the answer");
    return { type: "task_read", ...answer };
  }

  /**
   * §75.2: whether this project has an MCP server whose tools start with `prefix` (`mcp__<cleaned name>__`) and that is not
   * turned off: the running session's list (or the last one cached), ReviewGate's session-scope and inherited servers, and
   * the CLI's own config (user and local scope of `.claude.json`, the `.mcp.json` files along the project's folders).
   */
  private async hasMcpServer(prefix: string): Promise<boolean> {
    const caps = this.sessionState.capabilities ?? this.cachedCapabilities;
    const names = new Set<string>([
      ...this.mcpLast.map((s) => s.name),
      ...(this.ext?.mcpServers ?? []).map((s) => s.name),
      ...(caps?.mcpServers ?? []).map((s) => s.name),
      ...this.mcpSessionServers.keys(),
      ...this.mcpInherited.keys(),
    ]);
    const cwd = this.project?.path;
    if (cwd) for (const n of await knownMcpNames({ cwd, claudeJson: claudeJsonPath(this.childEnv()) }).catch(() => new Set<string>())) names.add(n);
    const off = mcpOffNames(this.mcpToggles);
    return [...names].some((n) => !off.has(n) && mcpToolName(n, "") === prefix);
  }

  // ------------------------------------------------------------------ §69 start without a folder

  /** The parent folder of a new project (`~/ReviewGate` by default); refused `bad_parent` when it is not absolute. */
  private projectParent(raw: unknown): string {
    const parent = resolveProjectParent(typeof raw === "string" ? raw : null, homedir());
    if (!parent) throw new CommandRefused(`bad_parent:${String(raw)}`, { code: "bad_parent" });
    return parent;
  }

  /**
   * `project_create`: the folder (its name through the same rule as `project_name`, the first free `-n`), `git init` in it
   * — no commit, so no git identity is needed yet — and an open, as `open_project` of a repository. A failed `git init`
   * removes the folder it made (still empty).
   */
  private async projectCreate(rawName: unknown, rawParent: unknown): Promise<string> {
    const parent = this.projectParent(rawParent);
    const name = projectSlug(typeof rawName === "string" ? rawName : "");
    let path: string;
    try {
      path = await createProjectFolder(parent, name);
    } catch (e) {
      throw new CommandRefused(errorMessage(e), { code: "parent_not_writable" });
    }
    try {
      await initRepository(path);
    } catch (e) {
      await removeEmptyFolder(path);
      throw new CommandRefused(`git_init_failed:${firstLineOf(errorMessage(e))}`, { code: "git_init_failed" });
    }
    this.log("info", `new project ${path}`);
    await this.openProject(path, false);
    return path;
  }

  // ------------------------------------------------------------------ §74 clone from git

  /** What the user pasted, read as a repository; refused `bad_url:<why>` / `url_has_credentials`. */
  private cloneSource(raw: unknown): CloneSource {
    const source = parseCloneSource(typeof raw === "string" ? raw : "");
    if ("code" in source) throw new CommandRefused(source.detail ? `${source.code}:${source.detail}` : source.code, { code: source.code });
    return source;
  }

  /** `project_clone_preview`: the URL as git gets it, the folder it would clone into, the recent projects that have it. */
  private async projectClonePreview(rawURL: unknown, rawName: unknown, rawParent: unknown, rawPaths: unknown): Promise<ProjectClonePreviewEvent> {
    const source = this.cloneSource(rawURL);
    const parent = this.projectParent(rawParent);
    const name = typeof rawName === "string" && rawName.trim() ? cloneFolderName(rawName) : source.name;
    const paths = Array.isArray(rawPaths) ? rawPaths.filter((p): p is string => typeof p === "string") : [];
    return { type: "project_clone_preview", url: source.url, repo: source.repo, host: source.host, branch: source.branch, name, parent, path: freeProjectPath(parent, name), matches: await clonedAlready(source, paths) };
  }

  /**
   * `project_clone`: the folder (the first free `<parent>/<name>[-n]`, made empty first so two clones never share one), then
   * `git clone` into it with the user's own credentials (`project_clone_progress` as git reports), then an open as
   * `open_project` of a repository. Any failure or a cancel removes the folder; refused with §74.3's codes.
   */
  private async projectClone(rawURL: unknown, rawName: unknown, rawParent: unknown, rawBranch: unknown): Promise<string> {
    if (this.cloneRun) throw new CommandRefused("clone_busy", { code: "clone_busy" });
    const source = this.cloneSource(rawURL);
    const parent = this.projectParent(rawParent);
    const name = typeof rawName === "string" && rawName.trim() ? cloneFolderName(rawName) : source.name;
    const branch = typeof rawBranch === "string" && rawBranch.trim() ? rawBranch.trim() : source.branch;
    if (branch !== null && (branch.startsWith("-") || /\s/.test(branch))) throw new CommandRefused(`bad_branch:${branch}`, { code: "bad_branch" });
    let path: string;
    try {
      path = await createProjectFolder(parent, name);
    } catch (e) {
      const why = errorMessage(e);
      throw new CommandRefused(why.includes("all exist") ? `clone_folder_exists:${why.replace(/^parent_not_writable:/, "")}` : why, { code: why.includes("all exist") ? "clone_folder_exists" : "parent_not_writable" });
    }
    const run = startClone({
      git: getGitPath(),
      source,
      branch,
      path,
      killTree: (pid) => this.platform.killTree(pid),
      onProgress: (p) => this.emit({ type: "project_clone_progress", path, ...p }),
    });
    this.cloneRun = run;
    try {
      await run.done;
    } catch (e) {
      const code = e instanceof CloneError ? e.code : "clone_failed";
      this.log("info", `clone of ${redactCredentials(source.url)} stopped: ${redactCredentials(errorMessage(e))}`);
      throw new CommandRefused(redactCredentials(errorMessage(e)), { code });
    } finally {
      this.cloneRun = null;
    }
    this.log("info", `cloned ${redactCredentials(source.url)} into ${path}`);
    await this.openProject(path, false);
    return path;
  }

  // ------------------------------------------------------------------ pr_create

  /**
   * `gh pr create` for the current branch against `base` on the repository of the `origin` remote.
   * A branch without an upstream is pushed first (`git push -u origin <branch>`).
   */
  private async prCreate(base: string, title: string | null, body: string | null, draft: boolean, meta: PRCreateMeta = {}): Promise<PRCreatedEvent> {
    const cp = this.requireProject();
    const baseName = base.trim();
    if (!baseName) throw new CommandRefused("empty base", { code: "empty_base" });
    const [branch, remoteURL] = await Promise.all([cp.branchName(), cp.remoteURL()]);
    if (!branch) throw new CommandRefused("detached_head");
    if (!remoteURL) throw new CommandRefused("no_remote");
    const remote = parseRemoteURL(remoteURL);
    if (!remote) throw new CommandRefused(`unsupported_remote:${remoteURL}`);
    // MARK: a-gitflow — §61: a PR from the base itself (main → main), or with nothing on the branch since the base.
    if ((baseName.startsWith("origin/") ? baseName.slice("origin/".length) : baseName) === branch) throw new CommandRefused(`pr_same_branch:${branch}`);
    const { baseRef } = await this.branchCommits(cp, baseName);
    if (baseRef !== null) {
      const ahead = await cp.git(["rev-list", "--count", `${baseRef}..HEAD`, "--"], { allowFailure: true }).catch(() => null);
      if (ahead?.status === 0 && ahead.text.trim() === "0") throw new CommandRefused(`pr_no_commits:${baseRef}`);
    }
    // §41.1: no title — the one `pr_draft` gives (the branch's commits since the base), else the branch; no body then — the
    // commits' list. `gh --fill` is never used: it reads git where gh runs and fails outside the repository.
    let prTitle = title?.trim() ?? "";
    let prBody = body;
    if (!prTitle) {
      const draft = prDraftFrom((await this.branchCommits(cp, baseName)).commits);
      prTitle = draft.title || branch;
      prBody ??= draft.body;
    }
    const upstream = await cp.git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { allowFailure: true });
    if (upstream.status !== 0) await cp.git(["push", "-u", "origin", branch], { userHooks: true }); // user-initiated: pre-push runs
    const gh = await this.resolveGH();
    const url = await createPR(gh, remote, {
      branch, base: baseName, title: prTitle, body: prBody ?? "", draft,
      // MARK: wave4c w4c-commit — §41.1 (prCreateArgs keeps only well-formed values)
      assignees: prMetaValues(meta.assignees), labels: prMetaValues(meta.labels), reviewers: prMetaValues(meta.reviewers), projects: prMetaValues(meta.projects),
    }, cp.root);
    this.pr.lastCreatedPR = { url, branch };
    this.touch();
    return { type: "pr_created", url, branch };
  }

  // ------------------------------------------------------------------ commit / push (docs/M12-COMMIT.md)

  /**
   * Stages `paths` (default: every accepted file; renames stage both paths), commits with `message`
   * (+ `settings.commitTrailer`), drops the committed files from the review and optionally pushes.
   * A push failure keeps the commit (`state.commit.lastCommit.pushError`) and is a refusal. MARK: git-sync — §68.5
   * `extraPaths`: changed files outside the review (`commit_others`) go into the same commit; nothing is marked accepted.
   */
  private async commit(rawMessage: string, requested: string[] | null, push: boolean, extraPaths: unknown[] = []): Promise<CommittedEvent> {
    const cp = this.requireProject();
    if (this.gate.running || this.gate.collecting || this.gate.reverting) throw new CommandRefused("session_running");
    // MARK: wave3 check-engine — §37.1: a commit re-snapshots B too; the failed collection is retried first.
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
    await this.gate.checkCarried(); // sweep2 b.7: an accepted file of an ended round still holds what was accepted
    const accepted = acceptedPaths(this.gate);
    const paths = requested === null ? accepted : [...new Set(requested)];
    if (paths.some((p) => !accepted.includes(p))) throw new CommandRefused("nothing_to_commit");
    const carried = new Set(this.gate.carriedAcceptedPaths);
    const listed = paths.filter((p) => !carried.has(p));
    const extras = await this.commitExtras(cp, extraPaths); // §68.5
    if (paths.length === 0 && extras.length === 0) throw new CommandRefused("nothing_to_commit");
    let message = rawMessage.trim();
    if (!message) throw new CommandRefused("empty_message");
    const identity = await gitIdentity(cp.root);
    this.commitSlice.identity = identity;
    this.touch();
    const missing = [identity.name === null ? "user.name" : null, identity.email === null ? "user.email" : null].filter((k) => k !== null);
    if (missing.length > 0) throw new CommandRefused(`git_identity_missing:${missing.join(" and ")} not set (git config --global ${missing[0]} …)`);
    const trailer = (this.settings.commitTrailer ?? "").trim();
    if (trailer && !message.split(/\r?\n/).some((l) => l.trim() === trailer)) message += `\n\n${trailer}`;
    // §46: git refuses a partial commit during a merge, so this commit concludes it — the index as the merge left it plus the
    // accepted files. A file still unmerged, or a review file not accepted whose change is staged (Claude's `git add`), would
    // go in unresolved or unreviewed: it has to be accepted first.
    const merging = await cp.mergeInProgress().catch(() => null);
    if (merging) {
      const chosen = new Set(paths);
      const staged = new Set(await cp.indexPaths("staged"));
      const unreviewed = this.gate.changedFiles.filter((f) => !chosen.has(f.path) && f.state !== "accepted" && staged.has(f.path)).map((f) => f.path);
      const open = [...new Set([...(await cp.indexPaths("unmerged")).filter((p) => !chosen.has(p)), ...unreviewed])];
      if (open.length > 0) throw new CommandRefused(`merge_unresolved:${open.slice(0, 5).join(", ")}${open.length > 5 ? ", …" : ""}`, { code: "merge_unresolved", paths: open });
    }
    // MARK: r1-git — §46: a path with no change against HEAD (Claude's own commit holds it) is not staged again — `git commit
    // --only` of nothing fails; it leaves the review as committed in that commit. Nothing else left: no commit at all.
    const already = merging ? [] : await this.unchangedSinceHead(cp, paths);
    const rest = paths.filter((p) => !already.includes(p));
    let sha: string;
    try {
      if (rest.length === 0 && extras.length === 0) sha = (await cp.git(["rev-parse", "HEAD"])).text.trim();
      else {
        // `--only`: entries the user staged for other paths stay staged and out of this commit.
        // §68.5: an extra's rename is git's own (`git mv`): its old name is gone from the index already — committed, not added.
        const specs = await stagePaths(cp.root, [...rest, ...extras.map((f) => f.path)], [...this.gate.changedFiles, ...this.gate.carriedEntries()]);
        sha = await gitCommit(cp.root, message, merging ? null : [...new Set([...specs, ...otherSpecs(extras)])]);
      }
    } catch (e) {
      this.fail(`Failed to commit: ${errorMessage(e)}`, false, "git", { code: "commit_failed" });
      throw new CommandRefused(errorMessage(e), { code: "commit_failed" });
    }
    const branch = await cp.branchName();
    const made: HistoryCommit = { sha, subject: firstLineOf(message).slice(0, 200) };
    if (rest.length === 0 && extras.length === 0) message = (await cp.git(["log", "-1", "--format=%B", sha]).catch(() => null))?.text.trim() || message;
    const files = [...paths, ...extras.map((f) => f.path)];
    this.commitSlice.lastCommit = { sha, shortSha: sha.slice(0, 7), message, branch, pushed: false, pushError: null, files, at: new Date().toISOString() };
    this.touch();
    try {
      const by = already.length > 0 ? await this.commitsHolding(cp, already, rest.length > 0 || extras.length > 0 ? made : null) : null;
      // §68.5: files outside the review go into A too (not an ignored one: A never holds those), so they never come up in it.
      const others = otherSpecs(extras.filter((f) => f.hidden !== true));
      // MARK: wave4 w4-history (§38.3); with no review standing there is nothing to drop (an extras-only commit).
      // Sweep2 b.7: a carried accepted file is in A already — it only leaves the carried set.
      if (listed.length > 0 || this.gate.turnStartTree !== null) await this.gate.dropCommitted(listed, by ?? made, undefined, others);
      this.gate.dropCarried(paths.filter((p) => carried.has(p)));
    } catch (e) {
      this.fail(`Failed to refresh the review after the commit: ${errorMessage(e)}`, false, "git", { code: "refresh_failed" });
    }
    this.touch();
    await this.refreshBranches();
    await this.refreshWorkbenches(false);
    if (push) await this.pushLastCommit();
    return { ...this.committedEvent(), ...(already.length > 0 ? { alreadyCommitted: already } : {}) };
  }

  /**
   * MARK: git-sync — §68.5: `commit.extraPaths` as the changes outside the review they name (`commit_others` now); refused
   * `invalid_extra:<path>` for a path that is not one — a review file (accept it instead), an unmerged or unchanged one.
   */
  private async commitExtras(cp: GitCheckpoint, raw: readonly unknown[]): Promise<OtherChange[]> {
    if (raw.length === 0) return [];
    const others = await otherChanges(cp.root, [...this.gate.changedFiles, ...this.gate.carriedEntries()], this.settings.ignorePatterns);
    const byPath = new Map(others.map((f) => [f.path, f]));
    const out: OtherChange[] = [];
    for (const p of new Set(raw)) {
      const f = typeof p === "string" ? byPath.get(p) : undefined;
      if (!f) throw new CommandRefused(`invalid_extra:${String(p).slice(0, 300)}`, { code: "invalid_extra", paths: [String(p)] });
      out.push(f);
    }
    return out;
  }

  /** MARK: git-sync — §68.5 `commit_others`: the changed files outside the review (≤ `MAX_OTHER_CHANGES`). Reads only. */
  private async commitOthers(ticked?: unknown[]): Promise<CommitOthersEvent> {
    const cp = this.requireProject();
    // sweep2 b.7: accepted files of an ended round are no "other changes". One found changed (an edit by hand) leaves
    // `commit.acceptedPaths` in the state now — also when a branches refresh still under way found it first (the checks
    // run one at a time, so that one's `changed` is not ours) and would emit it only at its end.
    await this.gate.checkCarried();
    this.touch();
    const files = await otherChanges(cp.root, [...this.gate.changedFiles, ...this.gate.carriedEntries()], this.settings.ignorePatterns);
    // `paths` (the ticked files): the message names those; none of them listed (or none given): every listed file.
    const named = Array.isArray(ticked) ? files.filter((f) => ticked.includes(f.path)) : [];
    return {
      type: "commit_others",
      files: files.slice(0, MAX_OTHER_CHANGES),
      truncated: files.length > MAX_OTHER_CHANGES,
      suggestedMessage: suggestOthersMessage(named.length > 0 ? named : files),
    };
  }

  /** MARK: r1-git — §46: the review `paths` whose file (both names of a rename) has no change against HEAD — committed already. */
  private async unchangedSinceHead(cp: GitCheckpoint, paths: readonly string[]): Promise<string[]> {
    const files = paths.map((p) => this.gate.changedFiles.find((f) => f.path === p)).filter((f): f is ChangedFile => f !== undefined && f.ignored !== true);
    if (files.length === 0) return [];
    const specs = [...new Set(files.flatMap((f) => (f.oldPath !== null && f.oldPath !== f.path ? [f.path, f.oldPath] : [f.path])))];
    const out = await cp.git(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...specs], { allowFailure: true }).catch(() => null);
    if (!out || out.status !== 0) return [];
    const dirty = new Set(out.stdout.toString("utf8").split("\0").filter((e) => e.length > 3).map((e) => e.slice(3)));
    return files.filter((f) => !dirty.has(f.path) && (f.oldPath === null || !dirty.has(f.oldPath))).map((f) => f.path);
  }

  /** The commit each already-committed path is in (its `committedIn`, else HEAD's), `made` for the others; per path. */
  private async commitsHolding(cp: GitCheckpoint, already: readonly string[], made: HistoryCommit | null): Promise<Map<string, HistoryCommit>> {
    const by = new Map<string, HistoryCommit>();
    for (const f of this.gate.changedFiles) {
      if (!already.includes(f.path)) {
        if (made) by.set(f.path, made);
        continue;
      }
      const out = await cp.git(["log", "-1", "--format=%H%x00%s", f.committedIn ?? "HEAD"], { allowFailure: true }).catch(() => null);
      const [full, subject] = out && out.status === 0 ? out.text.trim().split("\0") : [];
      if (full) by.set(f.path, { sha: full, subject: (subject ?? "").slice(0, 200) });
    }
    return by;
  }

  // §53 commits in meaningful units

  /** `paths` as `commit` takes them (default every accepted file) as their review files; refused `nothing_to_commit`. */
  private async commitFiles(cp: GitCheckpoint, requested: readonly unknown[] | null): Promise<Pick<ChangedFile, "path" | "oldPath" | "status" | "isBinary">[]> {
    const accepted = acceptedPaths(this.gate);
    const paths = requested === null ? accepted : [...new Set(requested)];
    if (paths.length === 0 || paths.some((p) => typeof p !== "string" || !accepted.includes(p))) throw new CommandRefused("nothing_to_commit");
    const carried = new Map(this.gate.carriedEntries().map((e) => [e.path, e]));
    const out: Pick<ChangedFile, "path" | "oldPath" | "status" | "isBinary">[] = [];
    for (const p of paths as string[]) {
      const f = this.gate.changedFiles.find((x) => x.path === p);
      if (f) out.push(f);
      else if (carried.has(p)) {
        // Sweep2 b.7: an accepted file of an ended round — what HEAD → the worktree does to it.
        const oldPath = carried.get(p)!.oldPath;
        const [atHead, onDisk] = await Promise.all([cp.blobId("HEAD", p), cp.worktreeBlobId(p)]);
        out.push({ path: p, oldPath, status: oldPath !== null ? "R" : atHead === null ? "A" : onDisk === null ? "D" : "M", isBinary: false });
      }
    }
    return out;
  }

  /** §53 `commit_hunks`: the accepted files as hunks of `git diff HEAD` — what a commit takes from the worktree. Reads only. */
  private async commitHunks(requested: unknown[] | null): Promise<CommitHunksEvent> {
    const cp = this.requireProject();
    const files = await this.commitFiles(cp, requested);
    return { type: "commit_hunks", files: (await headHunks(cp, files)).map((f) => f.file) };
  }

  /**
   * §53 `commit_series`: the commits in order, each git's own `commit` on a temporary index from HEAD (the hooks run as for
   * `commit`): a whole file as the worktree holds it, a file split by hunks as HEAD's content with the hunks of this and the
   * earlier commits applied (from the one `git diff HEAD` taken before the first). Everything is checked first, so a refusal
   * before the first commit changes nothing. The worktree is never written; the user's index keeps everything but the
   * committed paths, which follow HEAD. A failure in the middle stops there (`commit_failed` + `partial`). One push at the end.
   */
  private async commitSeries(rawCommits: unknown, push: boolean): Promise<CommittedSeriesEvent> {
    const cp = this.requireProject();
    if (this.gate.running || this.gate.collecting || this.gate.reverting) throw new CommandRefused("session_running");
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
    const accepted = acceptedPaths(this.gate);
    const raw: unknown[] = Array.isArray(rawCommits) ? rawCommits : [];
    const shape = raw.map((c) => (c && typeof c === "object" ? (c as { message?: unknown; parts?: unknown }) : {}));
    if (accepted.length === 0 || shape.length === 0 || shape.some((c) => !Array.isArray(c.parts) || c.parts.length === 0)) throw new CommandRefused("nothing_to_commit");
    const trailer = (this.settings.commitTrailer ?? "").trim();
    const messages = shape.map((c) => {
      let message = typeof c.message === "string" ? c.message.trim() : "";
      if (!message) throw new CommandRefused("empty_message");
      if (trailer && !message.split(/\r?\n/).some((l) => l.trim() === trailer)) message += `\n\n${trailer}`;
      return message;
    });
    // Every part: an accepted path, whole (no `hunks`) or a non-empty list of hunk ids.
    const parts = shape.map((c) => (c.parts as unknown[]).map((p) => {
      const part = p && typeof p === "object" ? (p as { path?: unknown; hunks?: unknown }) : {};
      const path = typeof part.path === "string" ? part.path : String(part.path);
      if (!accepted.includes(path)) throw new CommandRefused(`invalid_part:${path}`, { code: "invalid_part" });
      if (part.hunks === undefined || part.hunks === null) return { path, hunks: null };
      if (!Array.isArray(part.hunks) || part.hunks.length === 0 || part.hunks.some((id) => !Number.isInteger(id))) throw new CommandRefused(`invalid_part:${path}`, { code: "invalid_part" });
      return { path, hunks: part.hunks as number[] };
    }));
    const files = await this.commitFiles(cp, [...new Set(parts.flat().map((p) => p.path))]);
    const head = new Map((await headHunks(cp, files)).map((f) => [f.file.path, f]));
    // Known hunk ids only, a whole-only file given whole, no hunk (or whole-only file) twice.
    const taken = new Map<string, Set<number>>();
    for (const part of parts.flat()) {
      const hf = head.get(part.path)!;
      const ids = hf.hunks.length === 0 ? [-1] : part.hunks ?? hf.hunks.map((h) => h.id);
      if (part.hunks !== null && (hf.hunks.length === 0 || part.hunks.some((id) => !hf.hunks.some((h) => h.id === id)))) throw new CommandRefused(`invalid_part:${part.path}`, { code: "invalid_part" });
      const used = taken.get(part.path) ?? new Set<number>();
      taken.set(part.path, used);
      for (const id of ids) {
        if (used.has(id)) throw new CommandRefused(id < 0 ? `hunk_twice:${part.path}` : `hunk_twice:${part.path}#${id}`, { code: "hunk_twice" });
        used.add(id);
      }
    }
    const identity = await gitIdentity(cp.root);
    this.commitSlice.identity = identity;
    this.touch();
    const missing = [identity.name === null ? "user.name" : null, identity.email === null ? "user.email" : null].filter((k) => k !== null);
    if (missing.length > 0) throw new CommandRefused(`git_identity_missing:${missing.join(" and ")} not set (git config --global ${missing[0]} …)`);
    // A series cannot conclude a merge (§46): its first commit would leave out what the merge brings in.
    if (await cp.mergeInProgress().catch(() => null)) throw new CommandRefused("merge_unresolved:a merge is in progress — conclude it with one commit (commit)", { code: "merge_unresolved" });
    // The content of each part split by hunks, computed now from the one diff above: nothing is committed if any fails.
    const planned = await this.planSeries(cp, messages, parts, head);
    const made: SeriesCommit[] = [];
    let failure: string | null = null;
    for (const c of planned) {
      try {
        const sha = await commitOnHead(cp, c.message, c.whole, c.blobs);
        made.push({ sha, shortSha: sha.slice(0, 7), message: c.message, files: c.files });
      } catch (e) {
        failure = e instanceof SeriesCommitError ? e.message : errorMessage(e);
        break;
      }
    }
    if (failure !== null) this.fail(`Failed to commit: ${failure}`, false, "git", { code: "commit_failed" });
    if (made.length === 0) throw new CommandRefused(`commit_failed:${failure}`, { code: "commit_failed" });
    const branch = await this.afterSeries(cp, planned.slice(0, made.length), made, head);
    if (failure !== null) throw new CommandRefused(`commit_failed:${failure}`, { code: "commit_failed", partial: { commits: made, branch, pushed: false } });
    if (push) await this.pushLastCommit();
    return { type: "committed_series", commits: made, branch, pushed: this.commitSlice.lastCommit?.pushed === true };
  }

  /** §53: each commit's message, its whole paths (a rename's both) and its blobs; refused `commit_failed` when a split file's diff no longer matches it. */
  private async planSeries(cp: GitCheckpoint, messages: string[], parts: { path: string; hunks: number[] | null }[][], head: ReadonlyMap<string, HeadFile>): Promise<PlannedCommit[]> {
    const sides = new Map<string, { head: Buffer; work: Buffer; mode: string }>();
    const applied = new Map<string, Set<number>>();
    const planned: PlannedCommit[] = [];
    for (const [k, list] of parts.entries()) {
      const c: PlannedCommit = { message: messages[k]!, whole: [], blobs: [], files: [], parts: list };
      for (const part of list) {
        if (!c.files.includes(part.path)) c.files.push(part.path);
        const hf = head.get(part.path)!;
        if (part.hunks === null) {
          c.whole.push(part.path);
          if (hf.file.oldPath) c.whole.push(hf.file.oldPath);
          continue;
        }
        let side = sides.get(part.path);
        if (!side) {
          const [h, w, mode] = await Promise.all([cp.fileContent(part.path, "HEAD"), worktreeBlob(cp, part.path), cp.treeMode("HEAD", part.path)]);
          side = { head: h, work: w.content, mode: mode ?? "100644" };
          sides.set(part.path, side);
        }
        const done = applied.get(part.path) ?? new Set<number>();
        applied.set(part.path, done);
        for (const id of part.hunks) done.add(id);
        let content: Buffer;
        try {
          content = splitContent(side.head, side.work, hf.hunks, done);
        } catch (e) {
          throw new CommandRefused(`commit_failed:${part.path} changed while the commits were prepared (${errorMessage(e)})`, { code: "commit_failed" });
        }
        const blob = { path: part.path, mode: side.mode, sha: await writeBlob(cp, content) };
        c.blobs = [...c.blobs.filter((b) => b.path !== part.path), blob];
      }
      planned.push(c);
    }
    return planned;
  }

  /**
   * §53 after the commits `made` (the first `planned`): the user's index entries of the committed paths follow HEAD, the last
   * commit is `state.commit.lastCommit`, every fully committed file leaves the review with the commit that took its last
   * part (§38.3) and a file committed partly stays, accepted, with the rest of its hunks. Returns the branch.
   */
  private async afterSeries(cp: GitCheckpoint, planned: readonly PlannedCommit[], made: readonly SeriesCommit[], head: ReadonlyMap<string, HeadFile>): Promise<string | null> {
    const touched = [...new Set(planned.flatMap((c) => [...c.whole, ...c.blobs.map((b) => b.path)]))];
    try {
      await indexToHead(cp, touched);
    } catch (e) {
      this.fail(`Failed to update the index after the commits: ${errorMessage(e)}`, false, "git", { code: "commit_failed" });
    }
    const branch = await cp.branchName();
    const last = made[made.length - 1]!;
    this.commitSlice.lastCommit = { sha: last.sha, shortSha: last.shortSha, message: last.message, branch, pushed: false, pushError: null, files: last.files, at: new Date().toISOString() };
    this.touch();
    const taken = new Map<string, Set<number>>();
    const tookLast = new Map<string, HistoryCommit>();
    for (const [k, c] of planned.entries()) {
      for (const part of c.parts) {
        const all = head.get(part.path)!.hunks.map((h) => h.id);
        const used = taken.get(part.path) ?? new Set<number>();
        taken.set(part.path, used);
        for (const id of part.hunks ?? all) used.add(id);
        tookLast.set(part.path, { sha: made[k]!.sha, subject: firstLineOf(made[k]!.message).slice(0, 200) });
      }
    }
    const full = [...taken.entries()].filter(([path, used]) => head.get(path)!.hunks.every((h) => used.has(h.id))).map(([path]) => path);
    const kept = [...taken.keys()].filter((path) => !full.includes(path));
    // Sweep2 b.7: an accepted file of an ended round is in A already; committed whole it leaves the carried set, in part it stays.
    const carried = new Set(this.gate.carriedAcceptedPaths);
    this.gate.dropCarried(full.filter((p) => carried.has(p)));
    try {
      const listed = full.filter((p) => !carried.has(p));
      if (listed.length > 0 || this.gate.turnStartTree !== null) await this.gate.dropCommitted(listed, tookLast, { commits: made.length, kept: kept.filter((p) => !carried.has(p)) });
    } catch (e) {
      this.fail(`Failed to refresh the review after the commit: ${errorMessage(e)}`, false, "git", { code: "refresh_failed" });
    }
    this.touch();
    await this.refreshBranches();
    await this.refreshWorkbenches(false);
    return branch;
  }

  /**
   * `push`: `git push` of the current branch (`push -u origin <branch>` without an upstream) — the last commit's, and
   * (sweep 2 a.9) whatever the branch is ahead by with no `lastCommit` of this engine (a restart, a commit made in a
   * terminal, a banner dismissed). A `lastCommit` on this branch takes the outcome (`pushed` / `pushError`) and is the
   * reply; else the reply is HEAD's `committed {pushed: true}`. Refused `nothing_to_push` (no `lastCommit` here and the
   * upstream already has HEAD), `no_remote`, `detached_head`, `push_behind:<line>` (the remote moved on — its remote is
   * then fetched quietly, so ahead / behind say it) or `push_failed:<line>`.
   */
  private async pushLastCommit(): Promise<CommittedEvent> {
    const cp = this.requireProject();
    const branch = await cp.branchName();
    const last = this.commitSlice.lastCommit;
    const mine = last && last.branch === branch ? last : null;
    if (!mine && branch) {
      const up = await upstreamOf(cp.root, branch);
      const counts = up ? await aheadBehind(cp.root, up.ref) : null;
      if (counts && counts.ahead === 0) throw new CommandRefused("nothing_to_push");
    }
    try {
      await gitPush(cp.root, branch);
    } catch (e) {
      const code = errorMessage(e);
      if (mine) this.commitSlice.lastCommit = { ...mine, pushed: false, pushError: code };
      this.touch();
      if (code.startsWith("push_behind:") && branch) await this.fetchAfterRejectedPush(cp, branch);
      await this.refreshBranches();
      throw new CommandRefused(code);
    }
    if (mine) this.commitSlice.lastCommit = { ...mine, pushed: true, pushError: null };
    this.touch();
    await this.refreshBranches();
    if (mine) return this.committedEvent();
    const sha = (await cp.head().catch(() => null))?.sha ?? "";
    return { type: "committed", sha, shortSha: sha.slice(0, 7), pushed: true, branch };
  }

  /** Sweep 2 d.1: after `push_behind`, the upstream's remote is fetched (quietly) so the branch's ↓behind shows what came. */
  private async fetchAfterRejectedPush(cp: GitCheckpoint, branch: string): Promise<void> {
    const up = await upstreamOf(cp.root, branch);
    if (!up?.remote) return;
    const run = await this.runFetch(cp, up.remote, false, true);
    if (!run.ok) this.log("warn", `fetch after a rejected push: ${run.line}`);
  }

  private committedEvent(): CommittedEvent {
    const last = this.commitSlice.lastCommit!;
    return { type: "committed", sha: last.sha, shortSha: last.shortSha, pushed: last.pushed, branch: last.branch };
  }

  // ------------------------------------------------------------------ MARK: git-sync — §68 fetch / pull

  /**
   * §68.1 `git_fetch`: `git fetch --prune` of the current branch's upstream remote (else `origin`, else the first), every
   * remote with `all`; then the branches (ahead / behind) again. `auto` (§68.4): skipped — `fetched {skipped}` — when
   * `settings.autoFetch` is false, there is no remote, a fetch or pull runs or the last attempt is under
   * `AUTO_FETCH_INTERVAL_MS` old; it never opens a credential window. Refused `no_remote`, `fetch_failed:<git's line>`.
   */
  private async gitFetch(all: boolean, prune: boolean, auto: boolean): Promise<FetchedEvent> {
    const cp = this.requireProject();
    const remotes = await remoteList(cp.root);
    if (auto && (this.settings.autoFetch === false || remotes.length === 0 || this.fetchInFlight !== null || this.syncFlags.pulling
      || this.now() - this.lastFetchAttemptMs < AUTO_FETCH_INTERVAL_MS)) return { type: "fetched", remotes: [], skipped: true, ...(await this.trackOfHead(cp)) };
    if (remotes.length === 0) throw new CommandRefused("no_remote");
    let remote: string | null = null;
    if (!all || remotes.length === 1) {
      const branch = await cp.branchName();
      const up = branch ? await upstreamOf(cp.root, branch) : null;
      remote = up?.remote && remotes.includes(up.remote) ? up.remote : remotes.includes("origin") ? "origin" : remotes[0]!;
    }
    const run = await this.runFetch(cp, remote, prune, auto);
    if (!run.ok) throw new CommandRefused(`fetch_failed:${run.line}`, { code: "fetch_failed" });
    return { type: "fetched", remotes: remote === null ? remotes : [remote], ...(await this.trackOfHead(cp)) };
  }

  /** The current branch against its upstream (`rev-list --left-right --count`); nulls without one. */
  private async trackOfHead(cp: GitCheckpoint): Promise<{ ahead: number | null; behind: number | null }> {
    const branch = await cp.branchName();
    const up = branch ? await upstreamOf(cp.root, branch) : null;
    const counts = up ? await aheadBehind(cp.root, up.ref) : null;
    return { ahead: counts?.ahead ?? null, behind: counts?.behind ?? null };
  }

  /** One fetch at a time: a second asks for the one in flight. Updates `state.branches.sync` and the branches after. */
  private runFetch(cp: GitCheckpoint, remote: string | null, prune: boolean, quiet: boolean): Promise<FetchRun> {
    if (this.fetchInFlight) return this.fetchInFlight;
    this.syncFlags = { ...this.syncFlags, fetching: true };
    this.lastFetchAttemptMs = this.now();
    this.touch();
    const run = (async () => {
      let r: FetchRun;
      try {
        r = await fetchRemotes(cp.root, { remote, prune, quiet });
      } finally {
        this.fetchInFlight = null;
      }
      if (this.gate.checkpoint === cp) {
        this.syncFlags = { ...this.syncFlags, fetching: false, ...(r.ok ? { lastFetchAt: new Date().toISOString(), lastFetchError: null } : { lastFetchError: `fetch_failed:${r.line}` }) };
        if (!r.ok) this.log("warn", `git fetch${quiet ? " (auto)" : ""}: ${r.line}`);
        await this.refreshBranches();
      }
      return r;
    })();
    this.fetchInFlight = run;
    return run;
  }

  /**
   * §68.2 `git_pull`: the current branch from its upstream — fetch its remote, then a fast-forward only (`rebase`: §68.3).
   * Refused before anything changes: `pull_blocked:<running|busy|detached>`, `pull_in_progress:<operation>`,
   * `pull_no_upstream:<branch>`, `fetch_failed:<line>`, `pull_diverged:<ahead>,<behind>`, `pull_would_overwrite:<paths>`
   * (`paths`: every changed file the pull would replace — never stashed or discarded), `pull_failed:<line>`. What came in
   * goes into the review's A (`ReviewGate.followPull`): pulled files never show up as Claude's changes. `merge` (sweep 2
   * d.2): a diverged branch gets a merge commit (`git pull --no-rebase`); a rebase or merge that stops on a conflict is
   * undone and refused `pull_conflict:<rebase|merge>` with the conflicted files as `paths`.
   */
  private async gitPull(rebase: boolean, merge = false): Promise<PulledEvent> {
    const cp = this.requireProject();
    const running = () => this.gate.running || this.sessionState.starting || this.gate.collecting || this.gate.reverting;
    if (running()) throw new CommandRefused("pull_blocked:running");
    if (this.syncFlags.pulling) throw new CommandRefused("pull_blocked:busy");
    const branch = await cp.branchName();
    if (!branch) throw new CommandRefused("pull_blocked:detached");
    const operation = await gitOperation(cp.root);
    if (operation) throw new CommandRefused(`pull_in_progress:${operation}`, { code: "pull_in_progress" });
    const up = await upstreamOf(cp.root, branch);
    if (!up) throw new CommandRefused(`pull_no_upstream:${branch}`, { code: "pull_no_upstream" });
    this.syncFlags = { ...this.syncFlags, pulling: true };
    this.touch();
    try {
      const pulled = await this.pullFrom(cp, branch, up, rebase ? "rebase" : merge ? "merge" : "fast_forward", running);
      // Sweep 2 d.3: "pull first" is done — the last commit's `push_behind` no longer says why it is not pushed.
      const last = this.commitSlice.lastCommit;
      if (last?.pushError?.startsWith("push_behind:") && last.branch === branch) {
        this.commitSlice.lastCommit = { ...last, pushError: null };
        this.touch();
      }
      return pulled;
    } finally {
      this.syncFlags = { ...this.syncFlags, pulling: false };
      this.listingChanged(); // §84: a conflicting merge / rebase wrote files before it was undone
      await this.refreshBranches();
    }
  }

  private async pullFrom(cp: GitCheckpoint, branch: string, up: Upstream, how: "fast_forward" | "rebase" | "merge", running: () => boolean): Promise<PulledEvent> {
    if (up.remote) {
      const run = await this.runFetch(cp, up.remote, true, false);
      if (!run.ok) throw new CommandRefused(`fetch_failed:${run.line}`, { code: "fetch_failed" });
    }
    if (running()) throw new CommandRefused("pull_blocked:running"); // a turn started while the fetch ran
    const from = (await cp.head().catch(() => null))?.sha ?? null;
    if (!from) throw new CommandRefused("pull_failed:the branch has no commit yet", { code: "pull_failed" });
    const counts = await aheadBehind(cp.root, up.ref);
    if (!counts) throw new CommandRefused(`pull_failed:cannot compare ${branch} with ${up.ref}`, { code: "pull_failed" });
    const done = (mode: PulledEvent["mode"], to: string, files: string[]): PulledEvent => ({
      type: "pulled", branch, upstream: up.ref, mode, from, to, commits: mode === "up_to_date" ? 0 : counts.behind, files: files.slice(0, 200), fileCount: files.length,
    });
    if (counts.behind === 0) return done("up_to_date", from, []);
    if (counts.ahead > 0 && how === "fast_forward") throw new CommandRefused(`pull_diverged:${counts.ahead},${counts.behind}`, { code: "pull_diverged" });
    // A HEAD move before this pull (a commit in a terminal) is carried first, so A's HEAD is `from` for `followPull`.
    await this.followHeadMove(false);
    let mode: PulledEvent["mode"];
    if (counts.ahead > 0 && how === "rebase") {
      // §68.3: a rebase rewrites the branch under the files — only with nothing to review and nothing uncommitted.
      if (this.gate.changedFiles.length > 0) throw new CommandRefused("pull_rebase_blocked:review", { code: "pull_rebase_blocked" });
      if ((await worktreeStatus(cp, [])).blocksSwitch) throw new CommandRefused("pull_rebase_blocked:dirty", { code: "pull_rebase_blocked" });
      const r = await rebaseOnto(cp.root, up.ref);
      if (!r.ok) throw r.conflicts.length > 0 ? pullConflictRefusal("rebase", r.conflicts)
        : new CommandRefused(`pull_rebase_failed:${r.line}`, { code: "pull_rebase_failed", ...(r.overwritten.length > 0 ? { paths: r.overwritten } : {}) });
      mode = "rebase";
    } else if (counts.ahead > 0) {
      // Sweep 2 d.2: a merge commit (`git pull --no-rebase`). It rewrites nothing, so — as a fast-forward — only the files
      // the upstream changed since the fork must be clean.
      const base = await mergeBase(cp.root, up.ref);
      const overlap = await pullOverlap(cp.root, up.ref, base ?? "HEAD");
      if (overlap.length > 0) throw pullOverwriteRefusal(overlap);
      const r = await mergeUpstream(cp.root, up.ref);
      if (!r.ok) {
        throw r.conflicts.length > 0 ? pullConflictRefusal("merge", r.conflicts)
          : r.overwritten.length > 0 ? pullOverwriteRefusal(r.overwritten) : new CommandRefused(`pull_failed:${r.line}`, { code: "pull_failed" });
      }
      mode = "merge";
    } else {
      const overlap = await pullOverlap(cp.root, up.ref);
      if (overlap.length > 0) throw pullOverwriteRefusal(overlap);
      const r = await fastForward(cp.root, up.ref);
      if (!r.ok) throw r.overwritten.length > 0 ? pullOverwriteRefusal(r.overwritten) : new CommandRefused(`pull_failed:${r.line}`, { code: "pull_failed" });
      mode = "fast_forward";
    }
    const to = (await cp.head().catch(() => null))?.sha ?? from;
    const changed = to === from ? [] : nulSplit((await cp.git(["diff", "--name-only", "--no-renames", "-z", from, to])).stdout);
    this.log("info", `pull (${mode}): ${branch} ${from.slice(0, 7)} → ${to.slice(0, 7)} from ${up.ref}, ${changed.length} file(s)`);
    this.symbolIndex?.refresh(); // MARK: ide-nav (§65)
    try {
      if (await this.gate.followPull(from, to)) this.log("info", "pull: its commits were carried into the review's start");
      // B follows the working tree the pull changed (also when the carry did not apply: `headMoved` says so).
      if (gatePhase(this.slices()) === "reviewing") await this.gate.refresh();
    } catch (e) {
      this.log("warn", `follow pull: ${errorMessage(e)}`);
    }
    this.touch();
    await this.refreshWorkbenches(false);
    return done(mode, to, changed);
  }

  // ------------------------------------------------------------------ §23 file mentions / §24 attachments

  /** Validates `send.mentions` / `send.attachments` before anything changes (refusals: invalid_mention, too_many_mentions, attachment_*). */
  private sendOptions(mentions: unknown, attachments: unknown): SendOptions {
    const out: SendOptions = {};
    if (mentions !== undefined && mentions !== null) {
      if (!Array.isArray(mentions)) throw new CommandRefused("invalid_mention:mentions must be an array", { code: "invalid_mention" });
      if (mentions.length > MAX_MENTIONS) throw new CommandRefused(`too_many_mentions:${mentions.length} > ${MAX_MENTIONS}`, { code: "too_many_mentions" });
      const root = this.gate.checkpoint?.root;
      if (!root) throw new CommandRefused("no_project");
      const list: { path: string; kind: "file" | "dir" }[] = [];
      for (const m of mentions) {
        const rel = typeof m === "string" ? repoRelativeInside(root, m) : null;
        if (rel === null) throw new CommandRefused(`invalid_mention:${String(m).slice(0, 200)}`, { code: "invalid_mention" });
        if (list.some((x) => x.path === rel)) continue;
        let kind: "file" | "dir" = "file";
        try {
          if (statSync(join(root, rel)).isDirectory()) kind = "dir";
        } catch {
          // a path that does not exist (yet / any more) is mentioned as a file
        }
        list.push({ path: rel, kind });
      }
      if (list.length > 0) out.mentions = list;
    }
    const images = prepareAttachments(attachments);
    if (images.length > 0) out.images = images;
    return out;
  }

  /**
   * `list_files {query, limit?}` → `files`: fuzzy matches over the repository's files + directories, review files first;
   * §65.9 `includeIgnored`: git-ignored files too.
   */
  private async listFiles(query: unknown, limit: unknown, filesOnly = false, includeIgnored = false): Promise<FilesEvent> {
    const cp = this.requireProject();
    const q = typeof query === "string" ? query.slice(0, 500) : "";
    this.fileIndex ??= new FileIndex(() => listRepoFiles(cp), () => listIgnoredFiles(cp));
    const changed = new Set(this.gate.changedFiles.filter((f) => f.status !== "D").map((f) => f.path));
    const n = typeof limit === "number" && limit > 0 ? limit : LIST_FILES_MAX;
    try {
      return { type: "files", query: q, items: await this.fileIndex.search(q, changed, n, filesOnly, includeIgnored) };
    } catch (e) {
      throw new CommandRefused(`list_files_failed:${firstLineOf(errorMessage(e))}`, { code: "list_files_failed" });
    }
  }

  /** MARK: file-tree — §84 `list_dir {path}` → `dir`: one folder's children for the folder tree (Go to File's files). */
  private async listDir(path: unknown): Promise<DirEvent> {
    const cp = this.requireProject();
    const dir = treeDirPath(cp.root, path);
    this.fileTree ??= new FileTree(() => listTreeFiles(cp), () => this.treeVersion, () => this.treeMoved());
    let listing;
    try {
      listing = await this.fileTree.list(dir);
    } catch (e) {
      throw new CommandRefused(`list_dir_failed:${firstLineOf(errorMessage(e))}`, { code: "list_dir_failed" });
    }
    if (!listing) throw new CommandRefused(`not_a_folder:${dir}`, { code: "not_a_folder" });
    return { type: "dir", ...listing };
  }

  /**
   * §23 / §84: what git lists may have changed — Go to File and the folder tree read it again, and `treeVersion` tells the
   * clients to ask again for the folders they show.
   */
  private listingChanged(): void {
    this.fileTree?.invalidate();
    this.treeMoved();
  }

  /** §84: the tree's listing changed (or may have); the one `fileTree` just read stays. */
  private treeMoved(): void {
    this.fileIndex?.invalidate();
    this.treeVersion += 1;
    this.touch();
  }

  /** `attachment_get {hash}` → `attachment` (the image a transcript row references). */
  private async attachmentGet(hash: unknown): Promise<AttachmentEvent> {
    const dir = this.projectGitDir;
    if (!dir) throw new CommandRefused("no_project");
    const found = await loadAttachment(dir, typeof hash === "string" ? hash : "");
    if (!found) throw new CommandRefused(`unknown_attachment:${String(hash).slice(0, 80)}`, { code: "unknown_attachment" });
    return { type: "attachment", hash: hash as string, mediaType: found.mediaType, dataBase64: found.data.toString("base64") };
  }

  // ------------------------------------------------------------------ §25 model / effort

  private effectiveModel(): string | null {
    return this.modelChoice.model !== undefined ? this.modelChoice.model : this.settings.model?.trim() || null;
  }

  // MARK: guide — §79.2

  /**
   * The guide fork's model: the main chat's — the live / chosen one, else the one the CLI reported. Its system text and
   * tools differ from the main session's, so the fork does not reuse the main chat's prompt cache (§79.2).
   */
  private guideModel(): string | null {
    const session = this.session;
    const chosen = session && this.liveModels.has(session) ? this.liveModels.get(session)! : this.effectiveModel();
    return chosen || this.sessionState.model || null;
  }

  /**
   * `gate.guide` changed: the state at once; the review file now for a run's start / end (`final`), else at most every
   * `GUIDE_PERSIST_MS`. Nothing is saved while the engine stops (a run it stopped is restored as closed).
   */
  private guideChanged(final: boolean): void {
    this.touch();
    if (this.disposing) return;
    if (final) {
      this.cancelGuidePersist();
      this.persistReview();
      return;
    }
    if (this.guidePersistTimer) return;
    this.guidePersistTimer = setTimeout(() => {
      this.guidePersistTimer = null;
      if (!this.disposing) this.persistReview();
    }, GUIDE_PERSIST_MS);
    this.guidePersistTimer.unref?.();
  }

  private cancelGuidePersist(): void {
    if (this.guidePersistTimer) clearTimeout(this.guidePersistTimer);
    this.guidePersistTimer = null;
  }

  private effectiveEffort(): EffortLevel | null {
    return this.modelChoice.effort !== undefined ? this.modelChoice.effort : this.settings.effort ?? null;
  }

  /** `model` / `effort` of a session start: the project's `set_model` choice, else the settings. */
  private startModel(): { model?: string; effort?: EffortLevel } {
    const model = this.effectiveModel();
    const effort = this.effectiveEffort();
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }

  /**
   * `set_model {model, effort?}`: switches the running session (`Query.setModel`, flag `effortLevel`) without a
   * restart — allowed while a turn runs, it applies from the CLI's next model request — and persists the choice per
   * project (`reviewgate-session.json`), so every later session of the project starts with it.
   */
  private async setModel(rawModel: unknown, rawEffort: unknown): Promise<void> {
    if (!this.project || !this.gate.checkpoint) throw new CommandRefused("no_project");
    const model = validateModel(rawModel);
    const effort = validateEffort(rawEffort);
    const session = this.session;
    if (session && !this.sessionState.starting) {
      try {
        if (typeof session.setModel === "function") await withTimeout(session.setModel(model), 15_000, "setModel");
        if (typeof session.setModel === "function") this.liveModels.set(session, model); // MARK: wave5 w5-model (§43.4)
        if (effort !== undefined && typeof session.setEffort === "function") await withTimeout(session.setEffort(effort), 15_000, "setEffort");
      } catch (e) {
        throw new CommandRefused(`set_model_failed:${firstLineOf(errorMessage(e))}`, { code: "set_model_failed" });
      }
    }
    this.modelChoice = { ...this.modelChoice, model, ...(effort !== undefined ? { effort } : {}) };
    this.persistSessions();
    this.touch();
  }

  // ------------------------------------------------------------------ MARK: wave5 w5-model — §43.4 auto model

  /**
   * The model a message goes out on, set on the live session before it is sent (the gate is closed meanwhile, so never
   * during a turn): this message's own pick (`send.model`), else auto's (`settings.modelMode: "auto"`), else — manual —
   * the chip's model again after a one-message pick. null when nothing was decided or set (manual as before, no session,
   * a starting CLI, a failed switch: the message goes out on the model the session has).
   */
  private async chooseTurnModel(input: Pick<AutoModelInput, "text" | "mentions" | "attachments" | "retry">, override?: string | null): Promise<AutoModelChoice | null> {
    const planImplementation = this.planImplementNext;
    const retry = input.retry ?? this.autoRetry;
    this.planImplementNext = false;
    this.autoRetry = null;
    const session = this.session;
    if (!session || typeof session.setModel !== "function" || this.sessionState.starting) return null;
    const policy = autoModelPolicy(this.settings.modelAutoPolicy);
    const live = this.liveModels.has(session) ? this.liveModels.get(session)! : undefined;
    const models = this.models ?? STATIC_MODELS;
    const resolvedOf = (value: string | null): string | null => (value === null ? null : models.find((m) => m.value === value)?.resolvedModel ?? value);
    let choice: AutoModelChoice;
    if (override !== undefined) {
      const family = modelFamily(resolvedOf(override));
      choice = { model: override, ...(family ? { family } : {}), reason: "user_choice", policy, by: "user" };
    } else if (this.settings.modelMode === "auto") {
      const previousFamily: ModelFamily | null = this.sessionState.autoModel?.family ?? modelFamily(resolvedOf(live ?? null) ?? this.sessionState.model);
      const decision = decideAutoModel({ ...input, policy, retry, planImplementation, planMode: this.sessionState.permissionMode === "plan", previousFamily });
      // A family the session does not offer falls back to sonnet; without sonnet the message keeps the session's model.
      const family = pickFamilyModel(decision.family, models) ? decision.family : "sonnet";
      const model = pickFamilyModel(family, models);
      if (!model) return null;
      choice = { model, family, reason: decision.reason, policy, by: "auto" };
    } else {
      const want = this.effectiveModel();
      if (live === undefined || live === want) return null;
      const family = modelFamily(resolvedOf(want));
      choice = { model: want, ...(family ? { family } : {}), reason: "manual", policy, by: "manual" };
    }
    if (live !== choice.model) {
      try {
        await withTimeout(session.setModel(choice.model), 15_000, "setModel");
      } catch (e) {
        this.log("warn", `auto model: switching to ${choice.model ?? "default"} failed, the message keeps the session's model: ${errorMessage(e)}`);
        return null;
      }
      this.liveModels.set(session, choice.model);
      choice = { ...choice, switched: true, from: live === undefined ? this.sessionState.model : live };
    }
    if (choice.by === "auto" && choice.family) this.hud.autoModelCounts = countAutoModel(this.hud.autoModelCounts ?? [], choice.family);
    this.sessionState.autoModel = { ...choice };
    return choice;
  }

  // ------------------------------------------------------------------ §27 context / §28 interrupt

  /** `context_warning` once when the context crosses 80 % of the window; re-armed when it drops below (compaction). */
  private checkContextWarning(): void {
    const window = this.hud.contextWindow;
    const tokens = this.hud.contextTokens;
    if (!window || window <= 0) return;
    const percent = Math.round((tokens / window) * 1000) / 10;
    if (percent < CONTEXT_WARNING_PERCENT) {
      this.contextWarned = false;
      return;
    }
    if (this.contextWarned) return;
    this.contextWarned = true;
    this.emit({ type: "context_warning", percent, contextTokens: tokens, contextWindow: window });
  }

  /** `compact {focus?}`: the CLI's `/compact [focus]` as a turn (gate rules of `send`; the review summary waits for the next message). */
  private async compact(focus: unknown): Promise<void> {
    const f = typeof focus === "string" ? focus.replace(/\s+/g, " ").trim() : "";
    if (f.length > MAX_COMPACT_FOCUS) throw new CommandRefused(`focus_too_long:${f.length} > ${MAX_COMPACT_FOCUS}`, { code: "focus_too_long" });
    const sent = await this.send(f ? `/compact ${f}` : "/compact", false, { command: true });
    if (!sent) throw new CommandRefused("send_failed");
  }

  /**
   * `interrupt`: `Query.interrupt()` (an open permission card is denied with it), then waits — at most
   * `interruptWaitMs` — until the turn ended (`turn_end{stopReason:"interrupted"}`) and its changes were collected,
   * so a `send` queued right behind it goes out ("중단하고 보내기"). A no-op without a running turn.
   *
   * §56.2 `takeBack` (Esc with unsent messages, as in the terminal): what waits in the turn (`state.session.steering`) is
   * taken back with it — in the interrupt itself (`interrupt {cancel_queued: true}`) when the CLI can, else one by one
   * (`steer_take_back`) before the interrupt. Replies `interrupted` with the messages taken back and the ids Claude has.
   */
  private async interruptTurn(takeBack: false): Promise<undefined>;
  private async interruptTurn(takeBack: true): Promise<InterruptedEvent>;
  private async interruptTurn(takeBack: boolean): Promise<InterruptedEvent | undefined> {
    const session = this.session;
    const waiting = takeBack ? [...this.steering] : [];
    const reply = (taken: Set<string>): InterruptedEvent | undefined => takeBack
      ? { type: "interrupted", takenBack: waiting.filter((m) => taken.has(m.id)).map((m) => ({ id: m.id, text: m.text, ...(m.mentions ? { mentions: m.mentions } : {}) })), read: waiting.filter((m) => !taken.has(m.id)).map((m) => m.id) }
      : undefined;
    if (!this.gate.running || !session) {
      if (this.shellRun) this.cancelShell(); // §67.2: Esc / Stop between turns stops the `!` command
      return reply(new Set());
    }
    this.turnStoppedByUser = true; // sweep2 c.1: the calls this stop ends are "stopped", not tool errors
    let taken = new Set<string>();
    if (waiting.length > 0) {
      taken = await this.interruptTakingBack(session, waiting.map((m) => m.id));
      for (const id of taken) this.dropSteering(id);
      this.log("info", `interrupt: ${taken.size} of ${waiting.length} waiting message(s) taken back`);
    } else {
      await session.interrupt();
    }
    const deadline = Date.now() + this.interruptWaitMs;
    while ((this.gate.running || this.gate.collecting) && Date.now() < deadline && !this.closed) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (this.gate.running) this.log("warn", `interrupt: the turn was still running after ${this.interruptWaitMs} ms`);
    return reply(taken);
  }

  /**
   * §56.2: interrupts `session` and takes back the messages `ids` waiting in its turn → the ones Claude will never read. One
   * request when the CLI can; else each is taken back (`takeBackSteer`), the interrupt goes out once they answered — or
   * after `TAKE_BACK_BEFORE_INTERRUPT_MS`: one being folded in waits for its next frame, which the interrupt brings — and
   * the outcomes are read once settled (the turn's end settles the rest; never longer than `interruptWaitMs`).
   */
  private async interruptTakingBack(session: ClaudeSessionLike, ids: string[]): Promise<Set<string>> {
    const viaCli = session.interruptTakingBack ? await session.interruptTakingBack() : null;
    if (viaCli !== null) {
      this.log("info", "interrupt: the CLI drops what waits with it (cancel_queued)");
      return new Set(viaCli.filter((id) => ids.includes(id)));
    }
    this.log("info", "interrupt: taking back what waits one by one (no cancel_queued)");
    const kept = (ms: number) => new Promise<"kept">((r) => setTimeout(() => r("kept"), ms).unref?.());
    const outcomes = ids.map((id) => (session.takeBackSteer ? session.takeBackSteer(id) : Promise.resolve<"kept">("kept")).catch(() => "kept" as const));
    await Promise.race([Promise.all(outcomes), kept(TAKE_BACK_BEFORE_INTERRUPT_MS)]);
    await session.interrupt();
    const settled = await Promise.all(outcomes.map((o) => Promise.race([o, kept(this.interruptWaitMs)])));
    return new Set(ids.filter((_, i) => settled[i] === "taken"));
  }

  // ------------------------------------------------------------------ §26 checkpoints / rewind

  /** Loads the chat's checkpoint timeline; the conversation's last known point is the latest listed turn's end. */
  private bindCheckpoints(chatId: string): void {
    const dir = this.projectGitDir;
    this.checkpoints = dir ? loadCheckpoints(dir, chatId) : { version: 1, records: [], pendingFork: null };
    this.turnRecord = null;
    const last = [...this.checkpoints.records].reverse().find((r) => r.kind === "turn" && !r.abandoned);
    this.lastForkPoint = last?.cliSessionId && last.lastUuid ? { sessionId: last.cliSessionId, uuid: last.lastUuid } : null;
  }

  private saveCheckpointFile(): void {
    const dir = this.projectGitDir;
    const chat = this.currentSessionId;
    if (!dir || !chat) return;
    try {
      saveCheckpoints(dir, chat, this.checkpoints);
      this.saveOk("checkpoints"); // MARK: wave4b w4b-bigturn (§39.1)
    } catch (e) {
      this.saveFailed("checkpoints", e, "persist checkpoints");
    }
  }

  private pinRecord(rec: CheckpointRecord, which: "start" | "end"): void {
    const cp = this.gate.checkpoint;
    const tree = which === "start" ? rec.startTree : rec.endTree;
    if (!cp || !tree) return;
    const ref = checkpointRefs(this.gate.refNs, rec.id)[which];
    this.persistChain = this.persistChain.then(() => cp.pinRef(ref, tree)).catch((e) => this.saveFailed("checkpoints", e, "pin checkpoint"));
  }

  /** Deletes `refs/reviewgate/<ns>/turns/<id>/…` no chat of the worktree references any more. */
  private pruneTurnRefs(): void {
    const cp = this.gate.checkpoint;
    const dir = this.projectGitDir;
    if (!cp || !dir) return;
    const prefix = `${refPrefix(this.gate.refNs)}turns/`;
    this.persistChain = this.persistChain
      .then(async () => {
        const keep = referencedRecordIds(dir);
        for (const r of this.checkpoints.records) keep.add(r.id);
        const ids = new Set((await cp.refsUnder(prefix)).map((r) => r.slice(prefix.length).split("/")[0]).filter((id): id is string => !!id));
        for (const id of ids) if (!keep.has(id)) await cp.deleteRefsUnder(`${prefix}${id}/`);
      })
      .catch((e) => this.log("warn", `prune checkpoint refs: ${errorMessage(e)}`));
  }

  /** A user turn starts (`beginTurn`): its record, with where the conversation stood right before it. */
  private openRecord(prompt: string): void {
    const chat = this.currentSessionId;
    if (!this.projectGitDir || !chat) {
      this.turnRecord = null;
      return;
    }
    const meta = this.sessions?.get(chat);
    // MARK: wave3 engine-session — §36.9: an imported chat's first turn follows a terminal conversation, never a fresh start.
    const before: ForkPoint | null = meta && meta.turns === 0 && !meta.imported ? { mode: "fresh" } : this.lastForkPoint ? { mode: "at", sessionId: this.lastForkPoint.sessionId, uuid: this.lastForkPoint.uuid } : null;
    const rec = newRecord("turn", { turn: this.turn, prompt: prompt.slice(0, 200), before, modsCaptured: true });
    this.turnRecord = rec;
    this.checkpoints.records.push(rec);
    this.checkpoints.records = this.checkpoints.records.slice(-MAX_CHECKPOINT_RECORDS_KEPT);
    this.saveCheckpointFile();
  }

  /** The turn's own start tree: snapshot A when it was fresh, else a snapshot of its own (A is the review's). Best effort. */
  private async startRecord(tree: string | null): Promise<void> {
    const rec = this.turnRecord;
    const cp = this.gate.checkpoint;
    if (!rec || !cp) return;
    try {
      rec.startTree = tree ?? (await cp.snapshot(this.settings.ignorePatterns));
    } catch (e) {
      this.log("warn", `checkpoint snapshot: ${errorMessage(e)}`);
      return;
    }
    this.saveCheckpointFile();
    this.pinRecord(rec, "start");
  }

  /** The send never reached Claude: the turn did not happen. */
  private dropRecord(): void {
    const rec = this.turnRecord;
    this.turnRecord = null;
    if (!rec) return;
    this.checkpoints.records = this.checkpoints.records.filter((r) => r !== rec);
    this.saveCheckpointFile();
  }

  /**
   * After the turn's collection: `rec`'s end tree (B, `end`) and the files it changed (its start tree → B). `rec` is the
   * collected turn's record — the current one is left alone when a send has opened the next turn's meanwhile.
   */
  private async closeRecord(rec: CheckpointRecord | null, end: string | null, listed: readonly ChangedFile[], toolFiles: ToolFileEntry[] = [], windows: ToolWindow[] = [], delta: TurnDelta | null = null): Promise<void> {
    const cp = this.gate.checkpoint;
    if (this.turnRecord === rec) this.turnRecord = null;
    if (!rec || !cp) return;
    rec.endedAt = new Date().toISOString();
    if (end && rec.startTree) {
      try {
        // MARK: wave3 check-engine — §37.3: the collection already diffed exactly these trees (its own delta of the turn).
        if (delta !== null && delta.base === rec.startTree && delta.end === end) rec.files = [...delta.paths];
        else {
          const changes = await cp.changes(rec.startTree, end);
          rec.files = [...new Set(changes.flatMap((f) => (f.oldPath !== null && f.oldPath !== f.path ? [f.path, f.oldPath] : [f.path])))].sort();
        }
        rec.endTree = end;
        // MARK: wave2 check-engine — §35.11: the files of this turn no call of it explains (§31) — a file rewind leaves them.
        const ids = new Set([...toolFiles.flatMap((tf) => tf.toolUseIds ?? []), ...windows.map((w) => w.toolUseId)]);
        const external = rec.files.filter((p) => {
          const f = listed.find((x) => x.path === p || x.oldPath === p);
          return f !== undefined && !f.toolUseIds.some((id) => ids.has(id));
        });
        if (external.length > 0) rec.external = external;
      } catch (e) {
        this.log("warn", `checkpoint diff: ${errorMessage(e)}`);
      }
    }
    this.saveCheckpointFile();
    this.pinRecord(rec, "end");
  }

  /**
   * `rewind {toTurn, mode, editText?, force?}` (§26). `files`: Claude's changes from turn `toTurn` on are restored to
   * that turn's start tree — only files the timeline says a turn (or an earlier rewind) changed, and only when they
   * still hold what that turn left (else `file_changed_since_review` unless `force`). `conversation`: the chat is
   * forked right before the turn (`resumeSessionAt` + `forkSession`) into a new current chat; the old one stays in
   * the list as "… (되돌리기 전)". `editText` is then sent as the new turn. Refused while anything is in flight.
   */
  private async rewind(toTurn: unknown, mode: unknown, cmd: { editText?: unknown; mentions?: unknown; attachments?: unknown; force?: unknown }): Promise<RewoundKeptEvent> {
    const cp = this.requireProject();
    if (mode !== "conversation" && mode !== "files" && mode !== "both") throw new CommandRefused(`invalid_rewind_mode:${String(mode)}`, { code: "invalid_rewind_mode" });
    if (typeof toTurn !== "number" || !Number.isInteger(toTurn)) throw new CommandRefused(`unknown_turn:${String(toTurn)}`, { code: "unknown_turn" });
    if (this.sessionState.starting || this.gate.running || this.gate.collecting || this.gate.reverting || this.session?.isTurnActive) throw new CommandRefused("session_busy");
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
    const records = this.checkpoints.records;
    const index = indexOfTurn(records, toTurn);
    if (index < 0) throw new CommandRefused(`unknown_turn:${toTurn}`, { code: "unknown_turn" });
    const rec = records[index]!;
    const conversation = mode !== "files";
    const files = mode !== "conversation";
    if (conversation) {
      this.guardSessionSwitch();
      if (rec.before === null) throw new CommandRefused("rewind_unavailable:conversation", { code: "rewind_unavailable" });
      // MARK: wave3 check-engine — §37.4: a record's conversation is gone from the CLI — nothing inside it can be forked.
      if (rec.before.mode === "at" && this.openChatIsRecord()) throw new CommandRefused("rewind_unavailable:conversation", { code: "rewind_unavailable" });
    }
    const plan = files ? filesPlan(records, index) : null;
    if (files && !plan) throw new CommandRefused("rewind_unavailable:files", { code: "rewind_unavailable" });
    const editText = typeof cmd.editText === "string" ? cmd.editText.trim() : "";
    const sendOpts = editText ? this.sendOptions(cmd.mentions, cmd.attachments) : {};
    let restored: string[] = [];
    let kept: string[] = []; // MARK: wave2 check-engine (§35.11)
    if (plan) ({ restored, kept } = await this.rewindFiles(cp, plan, toTurn, cmd.force === true, rec.modsCaptured === true));
    if (conversation) await this.rewindConversation(rec, index);
    if (editText) {
      const sent = await this.send(editText, false, sendOpts);
      if (!sent) throw new CommandRefused("send_failed");
    }
    return { type: "rewound", toTurn, mode, restoredFiles: restored, sessionId: this.currentSessionId, ...(kept.length > 0 ? { keptFiles: kept } : {}) };
  }

  private async rewindFiles(cp: GitCheckpoint, plan: NonNullable<ReturnType<typeof filesPlan>>, toTurn: number, force: boolean, modsCaptured: boolean): Promise<{ restored: string[]; kept: string[] }> {
    // §32: a start tree an older engine took has no mods entries — absent there does not mean "added since".
    if (!modsCaptured) plan = { ...plan, paths: plan.paths.filter((p) => !isModsPath(p, cp.root)) };
    // MARK: wave2 check-engine — §35.11: what nothing of Claude's changed in those turns (the user's save meanwhile) stays.
    const kept: string[] = [];
    for (const p of plan.paths) if (plan.external.has(p) && !(await cp.worktreeMatches(plan.startTree, p))) kept.push(p);
    plan = { ...plan, paths: plan.paths.filter((p) => !plan.external.has(p)) };
    const edited: string[] = [];
    // §83.4: a file the user saved is gone: whatever Claude changed since may hold its text.
    const moved = (await Promise.all([...plan.saved].map((p) => diskVersion(cp.fsPath(p))))).includes(null);
    const held = (p: string) => moved || plan.saved.has(p) || (plan.saved.size > 0 && this.gate.mayHoldSave(p));
    for (const p of plan.paths) {
      if ((!held(p) && (await cp.worktreeMatches(plan.lastEnd.get(p)!, p))) || (await cp.worktreeMatches(plan.startTree, p))) continue;
      edited.push(p);
    }
    if (edited.length > 0 && !force) {
      throw new CommandRefused(`file_changed_since_review:${edited.join(", ")}`, { code: "file_changed_since_review", paths: edited });
    }
    this.gate.reverting = true;
    this.touch();
    const restored: string[] = [];
    try {
      for (const p of plan.paths) {
        if (await cp.worktreeMatches(plan.startTree, p)) continue;
        const mode = await cp.treeMode(plan.startTree, p);
        if (mode === "160000") continue; // a submodule's commit is not ours to move
        await cp.revert({ path: p, oldPath: null, status: mode === null ? "A" : "M" }, plan.startTree);
        restored.push(p);
      }
    } catch (e) {
      this.fail(`Failed to rewind files: ${errorMessage(e)}`, false, "git", { code: "revert_failed" });
      throw new CommandRefused(errorMessage(e), { code: "revert_failed" });
    } finally {
      this.gate.reverting = false;
      this.listingChanged();
      this.symbolIndex?.refresh(); // MARK: ide-nav (§65)
    }
    try {
      const end = await cp.snapshot(this.settings.ignorePatterns);
      const rec = newRecord("rewind", { prompt: `rewind to turn ${toTurn}`, endedAt: new Date().toISOString(), endTree: end, files: [...restored] });
      this.checkpoints.records.push(rec);
      this.checkpoints.records = this.checkpoints.records.slice(-MAX_CHECKPOINT_RECORDS_KEPT);
      this.saveCheckpointFile();
      this.pinRecord(rec, "end");
      // The review follows the worktree like `refresh`: reverted files drop out, an accepted file whose content
      // the rewind replaced is reviewed again. Without a standing review nothing becomes one (the gate is turn-based).
      if (this.gate.changedFiles.length > 0) await this.gate.refresh({ repend: new Set(restored) });
    } catch (e) {
      this.fail(`Failed to refresh the review after the rewind: ${errorMessage(e)}`, false, "git", { code: "refresh_failed" });
    }
    this.touch();
    await this.refreshBranches();
    return { restored, kept };
  }

  /** Forks the chat right before `rec` into a new current chat (transcript + checkpoints up to there copied). */
  private async rewindConversation(rec: CheckpointRecord, index: number): Promise<void> {
    const idx = this.sessions!;
    const dir = this.projectGitDir!;
    const old = idx.get(this.currentSessionId!)!;
    const turn = rec.turn!;
    const kept = (this.transcript?.tail(Number.MAX_SAFE_INTEGER) ?? []).filter((r) => r.turn < turn);
    const meta = idx.create();
    meta.title = old.title.endsWith(REWOUND_TITLE_SUFFIX) ? old.title.slice(0, -REWOUND_TITLE_SUFFIX.length) : old.title;
    meta.forkedFrom = { sessionId: old.id, turn };
    if (old.addedDirs?.length) meta.addedDirs = [...old.addedDirs]; // §67.1: the fork works where its chat did
    if (old.thinkingOff) meta.thinkingOff = true; // §70.4: and thinks as it did
    meta.turns = Math.max(0, turn - 1);
    meta.costUSD = kept.reduce((n, r) => n + (r.kind === "turn_end" ? r.usage.costUsd ?? 0 : 0), 0);
    const lastUser = [...kept].reverse().find((r) => r.kind === "user_message");
    meta.lastUserText = lastUser?.kind === "user_message" ? lastUser.text : null;
    if (!old.title.endsWith(REWOUND_TITLE_SUFFIX)) old.title += REWOUND_TITLE_SUFFIX;
    const store = idx.transcript(meta.id);
    for (const row of kept) store.append(row);
    const before = rec.before!;
    saveCheckpoints(dir, meta.id, {
      version: 1,
      // Later turns stay in the file timeline (their changes may still be on disk) but are not listed.
      records: this.checkpoints.records.map((r, i) => (i >= index && r.kind === "turn" ? { ...r, abandoned: true as const } : { ...r })),
      pendingFork: before.mode === "at" ? { sessionId: before.sessionId, uuid: before.uuid } : null,
    });
    this.openTabIds = this.openTabIds.map((id) => (id === old.id ? meta.id : id));
    this.log("info", `rewind: chat ${old.id} → ${meta.id} before turn ${turn} (${before.mode})`);
    // MARK: wave4b w4b-side — §40.3: the side threads go on with the conversation (the rewound record keeps none).
    await this.stopSideQueries();
    await this.side.moveTo(meta.id).catch((e: unknown) => this.log("warn", `side threads: ${errorMessage(e)}`));
    await this.switchSession(meta, before.mode === "at");
  }

  // ------------------------------------------------------------------ side questions (docs/PROTOCOL.md §21)

  /**
   * Where a new side thread starts: no main conversation yet → fresh; main idle → a fork of the whole main session
   * (its latest point is a completed turn); main running → a fork at the last completed turn's chain uuid, or the
   * whole session when that uuid is unknown (engine restarted mid-session; the partial turn may then be included).
   */
  private sideForkSource(): ForkSource {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    // MARK: wave3 engine-flow — §36.10: the running turn is summarized in the first prompt of a fork_at / fresh start.
    const running = this.gate.running || this.session?.isTurnActive === true;
    // Only a turn of ours (an unprompted CLI turn, §18, has no request to summarize).
    const runningTurn = this.gate.running ? this.turn : null;
    // MARK: wave2 check-engine — §35.4: an open record has no conversation to fork (the CLI lost it).
    const mainId = this.sessionState.sessionId ?? (meta && this.recordOnlyNext === null && this.isResumable(meta) ? meta.id : null);
    if (!mainId) return { mode: "fresh", atTurn: null, runningTurn };
    if (!running) return { mode: "fork_full", sessionId: mainId, atTurn: this.turn, runningTurn: null };
    if (this.lastForkPoint && this.lastForkPoint.sessionId === mainId) return { mode: "fork_at", sessionId: mainId, at: this.lastForkPoint.uuid, atTurn: this.forkPointTurn(this.lastForkPoint.uuid), runningTurn };
    // The first turn of a brand-new chat is still running: nothing completed to fork from.
    if (!meta || meta.turns === 0) return { mode: "fresh", atTurn: null, runningTurn };
    // §36.10: the whole session may hold part of the running turn — no block (it would only repeat a part of it).
    return { mode: "fork_full", sessionId: mainId, atTurn: this.turn, runningTurn: null };
  }

  // MARK: wave3 engine-flow — §36.10

  /** The turn whose end left the chain uuid `uuid` (its §26 record), else the turn before the current one. */
  private forkPointTurn(uuid: string): number {
    const record = [...this.checkpoints.records].reverse().find((r) => r.kind === "turn" && r.lastUuid === uuid && typeof r.turn === "number");
    return record?.turn ?? Math.max(0, this.turn - 1);
  }

  /** §36.10: the block of the running turn a fork_at / fresh first question summarizes (`source.runningTurn`); else nothing. */
  private sideRunningTurn(source: ForkSource): Pick<AnchorData, "running"> {
    const turn = source.runningTurn;
    if (typeof turn !== "number") return {};
    const root = this.gate.checkpoint?.root;
    const ctx = runningTurnFromRows(this.transcript?.tail(RUNNING_TURN_ROWS) ?? [], turn, (abs) => (root ? toRepoRelative(abs, root) : null));
    // The turn's text so far is held until its end (`flushTurnText`).
    if (turn === this.turn && this.gate.running && !this.turnTextUnprompted) ctx.assistantText = this.turnText;
    return { running: runningTurnBlock(ctx) };
  }

  // MARK: wave3 engine-flow — §36.11

  /**
   * `commit_draft`: a read-only fork of the main session (no thread) writes the commit message for the accepted `paths`
   * (default every accepted file) from their A → B diff, the last 20 commit subjects, the branch and the rendered
   * `settings.commitTemplate`. Nothing is committed; the main conversation and the review are untouched.
   */
  private async commitDraft(requested: string[] | null): Promise<CommitDraftEvent> {
    const cp = this.requireProject();
    const accepted = acceptedPaths(this.gate);
    const paths = requested === null ? accepted : [...new Set(requested)];
    if (paths.length === 0 || paths.some((p) => !accepted.includes(p))) throw new CommandRefused("nothing_to_commit");
    const start = this.gate.turnStartTree;
    const end = this.gate.reviewEndTree;
    if (start === null || end === null) throw new CommandRefused("nothing_to_commit");
    const files = paths.map((p) => this.gate.changedFiles.find((f) => f.path === p)).filter((f): f is ChangedFile => f !== undefined);
    // MARK: wave4c w4c-commit — §41.1: the last 50 subjects teach the team's format; the prompt keeps the newest 20.
    const [format, patch] = await Promise.all([this.teamFormat(cp), roundPatch(cp, start, end, files, COMMIT_DRAFT_DIFF_LINES)]);
    const { branch } = format;
    const subjects = format.subjects.slice(0, COMMIT_DRAFT_SUBJECTS);
    const template = format.effective;
    const run = await this.side.startDetached({
      key: `commit_draft:${randomUUID()}`,
      prompt: commitDraftPrompt({ branch, template, subjects, patch, files, ...(format.source ? { templateSource: format.source } : {}), examples: format.learned?.examples ?? [] }),
      options: { persistSession: false, allowWeb: false, system: COMMIT_DRAFT_SYSTEM },
    });
    const result = await run.done;
    if (result.stopReason === "interrupted") throw new CommandRefused("commit_draft_failed:cancelled", { code: "commit_draft_failed" });
    if (result.error) throw new CommandRefused(`commit_draft_failed:${firstLineOf(result.error)}`, { code: "commit_draft_failed" });
    const message = cleanCommitDraft(result.text);
    if (!message) throw new CommandRefused("commit_draft_failed:empty answer", { code: "commit_draft_failed" });
    return { type: "commit_draft", message };
  }

  /**
   * §53 `commit_split_draft`: a read-only fork of the main session (no thread) proposes the smallest meaningful commits of
   * the accepted `paths` (default every accepted file) from their hunks of `git diff HEAD`, the whole-only files' review
   * diff, the last 20 subjects, the branch and the rendered `settings.commitTemplate`. Only valid parts are kept; what no
   * commit took is `unassigned`. Nothing is committed.
   */
  private async commitSplitDraft(requested: unknown[] | null): Promise<CommitSplitDraftEvent> {
    const cp = this.requireProject();
    const fail = (why: string) => new CommandRefused(`commit_split_failed:${why}`, { code: "commit_split_failed" });
    const files = await this.commitFiles(cp, requested);
    const [format, head] = await Promise.all([this.teamFormat(cp), headHunks(cp, files)]);
    const listed = head.map((f) => f.file);
    // The review diff of a whole-only file; an accepted file of an ended round (sweep2 b.7) has none in this review.
    const whole = this.gate.changedFiles.filter((f) => files.includes(f) && !f.isBinary && listed.find((l) => l.path === f.path)!.hunks.length === 0);
    const left = COMMIT_SPLIT_LINES - hunkLines(listed);
    const start = this.gate.turnStartTree;
    const end = this.gate.reviewEndTree;
    const wholePatch = left > 0 && whole.length > 0 && start !== null && end !== null ? await roundPatch(cp, start, end, whole, left).catch(() => null) : null;
    const run = await this.side.startDetached({
      key: `commit_split_draft:${randomUUID()}`,
      prompt: commitSplitPrompt({
        branch: format.branch, template: format.effective, subjects: format.subjects.slice(0, COMMIT_DRAFT_SUBJECTS), files: listed, wholePatch,
        ...(format.source ? { templateSource: format.source } : {}), examples: format.learned?.examples ?? [],
      }),
      options: { persistSession: false, allowWeb: false, system: COMMIT_SPLIT_SYSTEM },
    });
    const result = await run.done;
    if (result.stopReason === "interrupted") throw fail("cancelled");
    if (result.error) throw fail(firstLineOf(result.error));
    if (!result.text.trim()) throw fail("empty answer");
    const raw = parseCommitSplit(result.text);
    if (raw === null) throw fail("no JSON plan in the answer");
    const plan = validateSplit(raw, listed);
    if (plan.commits.length === 0) throw fail("no valid commit in the answer");
    return { type: "commit_split_draft", ...plan };
  }

  /**
   * §51 `pr_ai_draft`: a read-only fork of the main session (no thread) writes the PR sheet's title and description from
   * the branch's commits and diff since `base`, the repository's PR template and what the sheet holds. Nothing is pushed.
   */
  private async prAiDraft(base: string, title: string, body: string): Promise<PRAiDraftEvent> {
    const cp = this.requireProject();
    const name = base.trim();
    if (!name) throw new CommandRefused("empty base", { code: "empty_base" });
    const fail = (why: string) => new CommandRefused(`pr_ai_draft_failed:${why}`, { code: "pr_ai_draft_failed" });
    const { baseRef, commits } = await this.branchCommits(cp, name);
    if (baseRef === null) throw fail(`no ${name} to compare with`);
    if (commits.length === 0) throw fail(`no commits since ${baseRef}`);
    const range = `${baseRef}...HEAD`;
    const [branch, log, stat, diff, template] = await Promise.all([
      cp.branchName(),
      cp.git(["log", `-${PR_DRAFT_COMMITS}`, "--no-merges", "--reverse", "--format=%B%x1e", `${baseRef}..HEAD`, "--"], { allowFailure: true }).catch(() => null),
      cp.git(["diff", "--no-color", "--no-ext-diff", "-M", "--stat=200,150", range, "--"], { allowFailure: true }).catch(() => null),
      cp.git(["diff", "--no-color", "--no-ext-diff", "-M", range, "--"], { allowFailure: true }).catch(() => null),
      findPRTemplate(cp.root),
    ]);
    const messages = log && log.status === 0 ? log.text.split("\x1e").map((m) => m.trim()).filter((m) => m.length > 0) : commits;
    const run = await this.side.startDetached({
      key: `pr_ai_draft:${randomUUID()}`,
      prompt: prAiDraftPrompt({
        branch: branch ?? "HEAD", baseRef, commits: messages, stat: stat?.status === 0 ? stat.text : "",
        patch: cutPatch(diff?.status === 0 ? diff.text : "", PR_AI_DIFF_LINES), template, title, body,
      }),
      options: { persistSession: false, allowWeb: false, system: PR_AI_DRAFT_SYSTEM },
    });
    const result = await run.done;
    if (result.stopReason === "interrupted") throw fail("cancelled");
    if (result.error) throw fail(firstLineOf(result.error));
    const draft = parsePRAiDraft(result.text);
    if (!draft.title && !draft.body) throw fail("empty answer");
    return { type: "pr_ai_draft", ...draft };
  }

  // MARK: wave4c w4c-commit — §41.1 commits and PRs in the team's format

  /**
   * The repository's last 50 subjects (merges left out), the format most of them follow, the branch and its issue number,
   * and what a draft asks for: `settings.commitTemplate` when set, else the learned format — `{issue}` / `{branch}` filled in.
   */
  private async teamFormat(cp: GitCheckpoint): Promise<{
    branch: string | null; subjects: string[]; learned: LearnedCommitFormat | null; issue: string;
    effective: string | null; source: "settings" | "learned" | null;
  }> {
    const [branch, log] = await Promise.all([
      cp.branchName(),
      cp.git(["log", `-${COMMIT_FORMAT_SUBJECTS}`, "--no-merges", "--format=%s"], { allowFailure: true }).catch(() => null),
    ]);
    const subjects = log && log.status === 0 ? log.text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0) : [];
    const learned = learnCommitFormat(subjects);
    const used = learned?.issues ?? [];
    const own = this.settings.commitTemplate?.trim() ? this.settings.commitTemplate : null;
    const raw = own ?? learned?.template ?? null;
    return {
      branch, subjects, learned, issue: branchIssue(branch, used),
      effective: raw === null ? null : renderCommitTemplate(raw, branch, used),
      source: own !== null ? "settings" : learned ? "learned" : null,
    };
  }

  /** §41.1: `/clear` or one of the aliases the session lists for it (`/reset`, `/new` in CLI 2.1.30x) as the first word — unless a command has that very name (the user's own `/new`): the CLI runs it first. */
  private isClearCommand(text: unknown): boolean {
    const m = typeof text === "string" ? /^\/([^\s/]+)(?:\s|$)/.exec(text.trim()) : null;
    if (!m) return false;
    if (m[1] === "clear") return true;
    const commands = (this.sessionState.capabilities ?? this.cachedCapabilities)?.commands ?? [];
    return !commands.some((c) => c.name === m[1]) && commands.some((c) => c.name === "clear" && (c.aliases ?? []).includes(m[1]!));
  }

  /** `commit_format`: what the commit sheet shows as "팀 형식" and offers for the project's setting. Reads only. */
  private async commitFormat(): Promise<CommitFormatEvent> {
    const f = await this.teamFormat(this.requireProject());
    return {
      type: "commit_format", learned: f.learned?.template ?? null, kind: f.learned?.kind ?? null, examples: f.learned?.examples ?? [],
      issue: f.issue, branch: f.branch, effective: f.effective, source: f.source,
    };
  }

  /**
   * `pr_draft {base}`: the PR sheet's title / body from the branch's commits since `origin/<base>` (else `<base>`), whether
   * `pr_create` would push first, and whether `gh` can create it (installed, an account for the remote's host). Pushes nothing.
   */
  /** The ref a PR against `base` is compared with (`origin/<base>`, else `<base>`; null: neither) and the branch's commit subjects since it (oldest first, ≤ 50, merges left out). */
  private async branchCommits(cp: GitCheckpoint, base: string): Promise<{ baseRef: string | null; commits: string[] }> {
    const exists = async (ref: string) => (await cp.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFailure: true }).catch(() => null))?.status === 0;
    const baseRef = !base.startsWith("-") && (await exists(`refs/remotes/origin/${base}`)) ? `origin/${base}` : !base.startsWith("-") && (await exists(base)) ? base : null;
    const log = baseRef === null ? null : await cp.git(["log", `-${PR_DRAFT_COMMITS}`, "--no-merges", "--reverse", "--format=%s", `${baseRef}..HEAD`, "--"], { allowFailure: true }).catch(() => null);
    const commits = log && log.status === 0 ? log.text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0) : [];
    return { baseRef, commits };
  }

  private async prDraft(base: string): Promise<PRDraftEvent> {
    const cp = this.requireProject();
    const name = base.trim();
    if (!name) throw new CommandRefused("empty base", { code: "empty_base" });
    const [{ baseRef, commits }, upstream, remoteURL] = await Promise.all([
      this.branchCommits(cp, name),
      cp.git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { allowFailure: true }).catch(() => null),
      cp.remoteURL(),
    ]);
    const host = remoteURL ? (parseRemoteURL(remoteURL)?.host ?? null) : null;
    let gh: GHReadiness = "ok";
    if (!(await this.locate()).gh) gh = "not_found";
    else {
      await this.pr.refreshAccounts();
      // The remote's host decides when gh knows it; a host gh does not list (an ssh alias such as `github-work`) only needs
      // some working account — `gh pr create` then says itself what is wrong.
      const own = host === null ? undefined : this.pr.accounts.find((a) => a.host.toLowerCase() === host.toLowerCase());
      gh = (own ? own.ok : this.pr.accounts.some((a) => a.ok)) ? "ok" : "not_logged_in";
    }
    return { type: "pr_draft", ...prDraftFrom(commits), commits, baseRef, hasUpstream: upstream?.status === 0, gh, host };
  }

  // MARK: wave3 engine-flow — §36.13

  /**
   * The text starts with one of the session's slash commands or skills (`/code-review low`, the client's
   * `prRespondCommand`) — by its full name or by an alias the CLI lists for it (`capabilities.commands[].aliases`: a plugin
   * skill typed by its short name, `/release-notes 12` for `acme-plugin:release-notes`): `send` then keeps the
   * review-summary prefix for the next real message — a prefixed text no longer starts with "/" and the CLI would never
   * run the command. While no list is known yet (a fresh worktree before the CLI answered, no cache) any `/word` counts:
   * the summary waits a message rather than break a command. A path like `/Users/x` is no command.
   */
  private isSessionSlashCommand(text: unknown): boolean {
    const m = typeof text === "string" ? /^\/([^\s/]+)(?:\s|$)/.exec(text.trim()) : null;
    if (!m) return false;
    const word = m[1]!;
    const caps = this.sessionState.capabilities ?? this.cachedCapabilities;
    const commands = caps?.commands ?? [];
    if (!caps || (caps.slashCommands.length === 0 && caps.skills.length === 0 && commands.length === 0)) return true;
    return caps.slashCommands.includes(word) || caps.skills.includes(word) || commands.some((c) => c.name === word || (c.aliases ?? []).includes(word));
  }

  /**
   * MARK: r2-skills-side — §21 (M18): the command `text` starts with when it is one the session lists (its name, a skill, an
   * alias — as `isSessionSlashCommand`, but never "any /word" while no list is known: `/tmp 지워도 돼?` is a question), else null.
   */
  private knownSlashCommand(text: unknown): string | null {
    const m = typeof text === "string" ? /^\/([^\s/]+)(?:\s|$)/.exec(text.trim()) : null;
    if (!m) return null;
    const word = m[1]!;
    const caps = this.sessionState.capabilities ?? this.cachedCapabilities;
    if (!caps) return null;
    const known = caps.slashCommands.includes(word) || caps.skills.includes(word) || (caps.commands ?? []).some((c) => c.name === word || (c.aliases ?? []).includes(word));
    return known ? word : null;
  }

  /** A ReportFindings `file` as the review names it: repo-relative (`./x`, `x\\y` normalized), an outside path as given. */
  private findingPath(file: string): string {
    const root = this.gate.checkpoint?.root;
    if (!root) return file;
    if (isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file)) return toRepoRelative(file, root) ?? file;
    return file.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  }

  private async sideLaunch(): Promise<Omit<SideQueryOptions, "prompt" | "emit" | "log" | "forkFrom" | "forkAt" | "resume" | "sessionId">> {
    const project = this.project;
    if (!project) throw new CommandRefused("no_project");
    const tc = await this.locate();
    if (!tc.claude) throw new CommandRefused("cli_not_found");
    if (claudeLaunchProblem(tc.claude, this.platform.isWindows)) throw new CommandRefused("cli_not_executable");
    const s = this.settings;
    const loadUser = s.loadUserSettings !== false && this.extensionsFallback === null;
    const { ids } = resolveDisabledPlugins(s.disabledPlugins ?? [], this.knownPlugins());
    const flag: Record<string, unknown> = { disableAllHooks: true };
    if (ids.length > 0) flag.enabledPlugins = Object.fromEntries(ids.map((id) => [id, false]));
    return {
      // The main session's cwd: the CLI keys its session files by it, so the fork must run there too.
      cwd: project.path,
      claudePath: tc.claude,
      env: { ...this.baseEnv, ...this.clientEnv, PATH: tc.path },
      platform: this.platform,
      ...(s.sideModel || s.model ? { model: s.sideModel || s.model } : {}),
      settingSources: loadUser ? ["user", "project"] : ["project"],
      ...(loadUser ? { skills: "all" as const } : {}),
      // User / plugin hooks off in side sessions: they may write (e.g. state dirs) and a side question changes nothing.
      flagSettings: flag,
      // MARK: wave4b w4b-side — §40.3 (audit SME-08): no web unless chosen; `rules` = what the user allows without a card.
      allowWeb: sideWebMode(s) === "on",
      ...(sideWebMode(s) === "rules" ? { webAllowed: (tool: string, input: Record<string, unknown>) => sideWebRuleAllows(tool, input, this.userRules, this.settings.bashAllowPatterns ?? []) } : {}),
      // MARK: r2-skills-side — §21 (M18): the user's MCP servers as in the main session (the session-added ones too, the ones
      // turned off stay off); the side policy lets their read tools run (the main session's annotations tell reads apart).
      mcp: {
        servers: this.sdkSessionServers(),
        denied: [...mcpOffNames(this.mcpToggles)],
        ...(this.session?.mcpToolHints ? { hints: this.session.mcpToolHints } : {}),
        // Release-2 review: a tool the server does not mark read-only runs only when the user allows it without a card.
        allowed: (tool: string, input: Record<string, unknown>) =>
          userRuleAllows(tool, input, this.userRules, this.session?.mcpToolHints) || (this.settings.bashAllowPatterns ?? []).some((p) => matchesToolPattern(p, tool, input)),
      },
    };
  }

  /** The anchor's file, diff and producing tool calls (§12 data) for the first question's prompt. */
  private async sideAnchorData(anchor: SideAnchor | null): Promise<AnchorData> {
    const data: AnchorData = { anchor, calls: [] };
    if (!anchor || anchor.pr) return data; // MARK: wave3 engine-flow — §36.14: a PR anchor carries its own hunk
    let ids: string[] = [];
    if (anchor.entryId && anchor.path) {
      const entry = this.history.find((e) => e.id === anchor.entryId);
      const file = entry?.files.find((f) => f.path === anchor.path);
      if (entry && file) {
        data.historyPrompt = entry.prompt;
        ids = [...file.toolUseIds];
        try {
          data.diff = (await this.historyDiff(entry.id, file.path)).diff;
        } catch (e) {
          this.log("debug", `side anchor: history diff: ${errorMessage(e)}`);
        }
      }
    } else if (anchor.path) {
      const file = this.gate.changedFiles.find((f) => f.path === anchor.path);
      if (file) {
        data.file = { ...file, tools: [...file.tools], toolUseIds: [...file.toolUseIds] };
        ids = [...file.toolUseIds];
        try {
          data.diff = (await this.gate.diffFor(file.path)).diff;
        } catch (e) {
          this.log("debug", `side anchor: diff: ${errorMessage(e)}`);
        }
      }
    }
    if (anchor.toolUseId) ids = [anchor.toolUseId];
    let rows: TranscriptItem[] | null = null;
    for (const id of ids) {
      const known = this.toolCalls.get(id);
      if (known) {
        data.calls.push({ ...known, id });
        continue;
      }
      // Calls from before an engine restart: the transcript keeps the tool_use row.
      rows ??= this.transcript?.tail(5000) ?? [];
      const row = rows.find((r): r is Extract<TranscriptItem, { kind: "tool_use" }> => r.kind === "tool_use" && r.id === id);
      if (row) {
        data.calls.push({
          id,
          name: row.name,
          ...optional("rationale", row.rationale),
          ...(row.name === "Bash" ? { command: typeof row.input.command === "string" ? row.input.command : "" } : optional("inputPreview", summarizeInput(row.input))),
        });
      }
    }
    return data;
  }

  /**
   * `side_promote {as, text}`: `message` sends the text to the main session through the normal `send` (same gate
   * rules: a question while files await review, refused `gate_closed:<reason>` while a turn runs); `note` adds a
   * review note on the thread's anchor (path + line) for the request-changes flow. Both carry `(side question에서 정리됨)`.
   */
  private async sidePromote(threadId: string, as: "message" | "note", rawText: string, acceptPending: boolean): Promise<void> {
    const thread = this.side.get(threadId);
    const text = rawText.trim();
    if (as === "message") {
      const sent = await this.send(`${text}\n\n${PROMOTE_PROVENANCE}`, acceptPending);
      if (!sent) throw new CommandRefused("send_failed");
      this.side.notePromotion(threadId, "message");
      return;
    }
    if (as !== "note") throw new CommandRefused("invalid_promote");
    const a = thread.anchor;
    if (!a?.path) throw new CommandRefused("side_no_anchor");
    this.guardNoteMutation();
    if (!this.gate.changedFiles.some((f) => f.path === a.path)) throw new CommandRefused(`not_a_changed_file:${a.path}`);
    let excerpt = "";
    try {
      excerpt = anchorLineText((await this.gate.diffFor(a.path)).diff, a);
    } catch {
      // the note still goes on without an excerpt
    }
    const note = this.gate.addNote({ path: a.path, line: typeof a.line === "number" ? a.line : null, side: a.side === "old" ? "old" : "new", excerpt, body: `${text}\n${PROMOTE_PROVENANCE}` });
    if (!note) throw new CommandRefused("empty note", { code: "empty_note" });
    this.side.notePromotion(threadId, "note");
    this.touch();
  }

  // ------------------------------------------------------------------ MCP servers (docs/PROTOCOL.md §22)

  private startMcpPolling(session: ClaudeSessionLike): void {
    this.stopMcpPolling();
    if (typeof session.mcpServerStatus !== "function") return;
    const tick = () => {
      if (this.session !== session || this.closed) return;
      void this.pollMcp().then((ev) => {
        if (ev) this.emit(ev);
      });
    };
    // On init (the first call answers once the CLI initialized), then every mcpPollMs.
    tick();
    if (this.mcpPollMs > 0) {
      this.mcpTimer = setInterval(tick, this.mcpPollMs);
      this.mcpTimer.unref?.();
    }
  }

  private stopMcpPolling(): void {
    if (this.mcpTimer) clearInterval(this.mcpTimer);
    this.mcpTimer = null;
    if (this.pluginTimer) clearInterval(this.pluginTimer);
    this.pluginTimer = null;
    this.pluginStamp = null;
  }

  /**
   * MARK: composer — §36.5: the CLI picks up a new skill or command by itself (`commands_changed`), never a plugin
   * installed, removed or switched on or off after it started — `/plugin` in the terminal changed nothing in the palette
   * until the next session. While a session of ours is alive the plugin files are looked at; when they changed and no turn
   * runs, the CLI reloads its plugins (`reloadPlugins`, held when it would change the tool list mid-conversation) and the
   * palette gets the new list. Only with the user's settings loaded: the project's own settings are read at the start.
   */
  private startPluginSync(session: ClaudeSessionLike): void {
    if (this.pluginSyncMs <= 0 || typeof session.reloadPlugins !== "function") return;
    this.pluginStamp = this.pluginFilesStamp();
    this.pluginTimer = setInterval(() => void this.syncPlugins(session), this.pluginSyncMs);
    this.pluginTimer.unref?.();
  }

  /** Size and time of each file that says which plugins load (absent files count too). */
  private pluginFilesStamp(): string {
    const cfg = claudeConfigDir(this.childEnv());
    const root = this.project?.path ?? this.project?.root;
    const files = [join(cfg, "plugins", "installed_plugins.json"), join(cfg, "settings.json"),
      ...(root ? [join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json")] : [])];
    return files.map((f) => {
      try {
        const st = statSync(f);
        return `${st.size}:${st.mtimeMs}`;
      } catch {
        return "-";
      }
    }).join("|");
  }

  /**
   * §72.3 `plugins_list`: `claude plugin list --json --available` and `claude plugin marketplace list --json` in the project
   * folder (its project and local installs). A CLI that cannot list answers `error` with empty lists, never a refusal.
   */
  private async pluginsList(): Promise<PluginsListEvent> {
    const cwd = this.project?.path ?? homedir();
    const empty = (error: string): PluginsListEvent => ({ type: "plugins_list", installed: [], available: [], marketplaces: [], error });
    let list: { status: number | null; stdout: string; stderr: string };
    try {
      list = await this.execClaude(["plugin", "list", "--json", "--available"], cwd);
    } catch (e) {
      return empty(e instanceof CommandRefused ? e.message : firstLineOf(errorMessage(e)));
    }
    const parsed = list.status === 0 ? parsePluginList(list.stdout, this.settings.disabledPlugins ?? []) : null;
    if (!parsed) return empty(firstLineOf(list.stderr) || firstLineOf(list.stdout) || `exit ${list.status}`);
    let marketplaces: PluginsListEvent["marketplaces"] = [];
    try {
      const m = await this.execClaude(["plugin", "marketplace", "list", "--json"], cwd);
      if (m.status === 0) marketplaces = parseMarketplaces(m.stdout);
    } catch (e) {
      this.log("debug", `claude plugin marketplace list: ${errorMessage(e)}`);
    }
    return { type: "plugins_list", ...parsed, marketplaces };
  }

  /**
   * §72.3 `plugin_run`: one of the CLI's own plugin commands with `--json`, its words and output as the reply. It changes
   * the user's Claude Code settings and plugin folder as the terminal's `/plugin` does; the plugin sync (§36.5) then has the
   * running session reload once no turn runs. Project and local scope need a project.
   */
  private async pluginRun(action: PluginAction, target: string, scope?: "user" | "project" | "local"): Promise<PluginResultEvent> {
    const args = pluginRunArgs(action, target, scope);
    if (scope === "project" || scope === "local") this.requireProject();
    const out = await this.execClaude(args, this.project?.path ?? homedir(), pluginActionTimeoutMs(action));
    const r = pluginRunOutcome(out);
    this.log("info", `claude plugin ${action.replace("_", " ")}: ${r.ok ? "ok" : "failed"} (exit ${out.status})`);
    return { type: "plugin_result", action, target: target.trim(), ...r };
  }

  /**
   * §72.3 `plugins_reload {force}`: the terminal's `/reload-plugins [--force]` — the CLI reloads its plugins now (held when
   * it would change the conversation's tools, unless `force`), and the palette, plugins and hooks follow.
   */
  private async pluginsReload(force: boolean): Promise<PluginsReloadedEvent> {
    const session = this.session;
    if (!session || this.terminal) throw new CommandRefused("no_session");
    if (typeof session.reloadPluginsNow !== "function") throw new CommandRefused("plugins_reload_unsupported");
    if (this.gate.running || this.gate.collecting || session.isTurnActive) throw new CommandRefused("plugins_turn_running");
    if (this.pluginReloading) throw new CommandRefused("plugins_reloading");
    this.pluginReloading = true;
    try {
      const r = await withTimeout(session.reloadPluginsNow(force), MCP_CALL_TIMEOUT_MS, "reloadPlugins");
      if (!r.held && this.session === session) this.applyPluginReload(r);
      this.pluginStamp = this.pluginFilesStamp(); // the files as reloaded: the sync does not reload them again
      const hooks = r.plugins.reduce((n, p) => {
        const text = safeReadOrNull(join(p.path, "hooks", "hooks.json"));
        if (text === null) return n;
        try {
          return n + hookEntriesOf((JSON.parse(text) as { hooks?: unknown } | null)?.hooks, { source: "plugin", path: "", plugin: p.name }).length;
        } catch {
          return n;
        }
      }, 0);
      this.log("info", `reload-plugins${force ? " --force" : ""}: ${r.held ? "held (it would change this conversation's tools)" : `${r.plugins.length} plugins`}`);
      return { type: "plugins_reloaded", applied: !r.held, held: r.held, ...(r.cacheImpact ? { cacheImpact: r.cacheImpact } : {}), ...reloadCounts(r, hooks) };
    } catch (e) {
      if (e instanceof CommandRefused) throw e;
      const why = firstLineOf(errorMessage(e));
      throw new CommandRefused(why === "plugins_reload_unsupported" ? why : `plugins_reload_failed:${why}`, { code: why === "plugins_reload_unsupported" ? why : "plugins_reload_failed" });
    } finally {
      this.pluginReloading = false;
    }
  }

  /** A reload the CLI applied: its plugins and commands replace the session's (§36.5). */
  private applyPluginReload(r: { commands: unknown; plugins: { name: string; path: string; version?: string }[] }): void {
    const caps = this.sessionState.capabilities ?? emptyCapabilities();
    this.sessionState.capabilities = {
      ...caps,
      plugins: r.plugins.map((p) => p.name),
      pluginDetails: r.plugins.map((p) => ({ name: p.name, path: p.path, id: pluginIdFromPath(p.name, p.path), ...(p.version ? { version: p.version } : {}) })),
    };
    if (this.ext) this.ext.plugins = r.plugins.map((p) => ({ ...p }));
    this.refreshExtensions();
    this.applyCommands(r.commands);
  }

  private async syncPlugins(session: ClaudeSessionLike): Promise<void> {
    if (this.session !== session || this.closed || this.pluginReloading || !session.reloadPlugins) return;
    if (!(this.ext?.loadUser ?? false)) return;
    // A turn runs (or its review is collected): the next look, once it is over.
    if (this.gate.running || this.gate.collecting || session.isTurnActive) return;
    const stamp = this.pluginFilesStamp();
    if (stamp === this.pluginStamp) return;
    this.pluginStamp = stamp;
    this.pluginReloading = true;
    try {
      const r = await withTimeout(session.reloadPlugins(), MCP_CALL_TIMEOUT_MS, "reloadPlugins");
      if (this.session !== session) return;
      if (!r) {
        this.log("info", "plugins changed on disk; the CLI held the reload (it would change this conversation's tools) — they load with the next session");
        return;
      }
      this.log("info", `plugins reloaded: ${r.plugins.map((p) => p.name).join(", ") || "none"}`);
      this.applyPluginReload(r);
    } catch (e) {
      this.log("debug", `reloadPlugins: ${errorMessage(e)}`);
    } finally {
      this.pluginReloading = false;
    }
  }

  /** §36.5: the CLI's commands (initialize, `commands_changed`, a plugin reload) as the palette's list; cached with the lists. */
  private applyCommands(raw: unknown): void {
    const commands = toCommandInfos(raw);
    if (!commands) return;
    this.sessionState.capabilities = { ...(this.sessionState.capabilities ?? emptyCapabilities()), commands, state: "ready" };
    this.cachedCapabilities = this.sessionState.capabilities;
    this.persistCapabilities(this.sessionState.capabilities);
    this.touch();
  }

  /**
   * One `mcpServerStatus()` round: the redacted list, `ext.mcpServers` updated, `mcp_auth_required` raised once per
   * server and session, the persisted toggles applied on the first answer. Resolves the `mcp_status` event when the
   * list changed (or `always`), else null. Concurrent callers share one round.
   */
  private pollMcp(always = false): Promise<McpStatusEvent | null> {
    const session = this.session;
    if (!session || typeof session.mcpServerStatus !== "function") return Promise.resolve(null);
    if (this.mcpPolling) return this.mcpPolling.then((ev) => (ev ?? (always ? this.mcpEvent() : null)));
    const run = (async (): Promise<McpStatusEvent | null> => {
      let raw: RawMcpStatus[];
      try {
        raw = (await withTimeout(session.mcpServerStatus!(), MCP_CALL_TIMEOUT_MS, "mcpServerStatus")) as RawMcpStatus[];
      } catch (e) {
        this.log("debug", `mcp status: ${errorMessage(e)}`);
        return always ? this.mcpEvent() : null;
      }
      if (this.session !== session) return null;
      if (!this.mcpApplied) {
        this.mcpApplied = true;
        if (await this.applyMcpPrefs(session, raw)) {
          try {
            raw = (await withTimeout(session.mcpServerStatus!(), MCP_CALL_TIMEOUT_MS, "mcpServerStatus")) as RawMcpStatus[];
          } catch {
            // keep the first answer
          }
        }
      }
      // MARK: wave4d w4d-config — §42.3: another worktree's repository choice; a login finished in the terminal.
      const synced = await this.syncRepoMcpChoices(session, raw);
      const relogged = await this.reconnectAfterLogin(session, raw);
      if ((synced || relogged) && this.session === session) {
        try {
          raw = (await withTimeout(session.mcpServerStatus!(), MCP_CALL_TIMEOUT_MS, "mcpServerStatus")) as RawMcpStatus[];
        } catch {
          // keep the answer before
        }
      }
      if (this.session !== session) return null;
      const off = mcpOffNames(this.mcpToggles);
      const servers = await this.describeMcpServers((Array.isArray(raw) ? raw : []).map((r) => toServerInfo(r, { disabled: off, sessionAdded: new Set(this.mcpSessionServers.keys()) })));
      for (const sv of servers) {
        if (sv.status === "needs-auth" && !this.mcpAuthNotified.has(sv.name)) {
          this.mcpAuthNotified.add(sv.name);
          this.emit({ type: "error", message: `MCP server "${sv.name}" needs authentication (mcp_auth opens a terminal with claude /mcp).`, fatal: false, scope: "session", code: "mcp_auth_required", server: sv.name });
        }
      }
      const json = JSON.stringify(servers);
      const changed = json !== this.mcpLastJson;
      this.mcpLast = servers;
      this.mcpLastJson = json;
      if (changed && this.ext) {
        this.ext.mcpServers = servers.map((sv) => ({ name: sv.name, status: sv.status }));
        this.refreshExtensions();
        this.touch();
      }
      return changed || always ? this.mcpEvent() : null;
    })();
    this.mcpPolling = run;
    void run.finally(() => {
      if (this.mcpPolling === run) this.mcpPolling = null;
    });
    return run;
  }

  /** Re-applies the project's disabled servers and the session-scope servers to a new session; true when anything changed. */
  private async applyMcpPrefs(session: ClaudeSessionLike, raw: RawMcpStatus[]): Promise<boolean> {
    let changed = false;
    // Only a worktree outside its main checkout reads anything (no await otherwise: a toggle made meanwhile is not raced).
    const main = this.outsideMainCheckout();
    this.mcpInherited = main
      ? await this.inheritedMcp(raw, main).catch((e) => {
          this.log("warn", `mcp: reading the .mcp.json files above the main checkout failed: ${errorMessage(e)}`);
          return new Map<string, InheritedMcpServer>();
        })
      : new Map();
    if ((this.mcpSessionServers.size > 0 || this.mcpInherited.size > 0) && typeof session.setMcpServers === "function") {
      try {
        await withTimeout(session.setMcpServers(this.sdkSessionServers()), MCP_CALL_TIMEOUT_MS, "setMcpServers");
        changed = true;
      } catch (e) {
        this.log("warn", `mcp: re-adding session servers failed: ${errorMessage(e)}`);
      }
    }
    if (typeof session.toggleMcpServer === "function") {
      for (const r of raw) {
        if (!mcpOffNames(this.mcpToggles).has(r.name) || r.status === "disabled") continue; // MARK: wave4d w4d-config (§42.3: either choice)
        try {
          await withTimeout(session.toggleMcpServer(r.name, false), MCP_CALL_TIMEOUT_MS, "toggleMcpServer");
          changed = true;
        } catch (e) {
          this.log("warn", `mcp: disabling ${r.name} failed: ${errorMessage(e)}`);
        }
      }
    }
    return changed;
  }

  private sdkSessionServers(): Record<string, never> {
    return this.sdkServersWith(this.mcpSessionServers);
  }

  /** The SDK's server set (`setMcpServers` replaces it whole): the inherited `.mcp.json` servers, then the session-scope `servers`. */
  private sdkServersWith(servers: ReadonlyMap<string, McpAddConfig>): Record<string, never> {
    const out: Record<string, unknown> = {};
    for (const [n, sv] of this.mcpInherited) out[n] = sv.config;
    for (const [n, c] of servers) out[n] = sdkMcpConfig(c);
    return out as Record<string, never>;
  }

  /**
   * §42.3: in a worktree outside the main checkout (a managed workbench) the `.mcp.json` servers of the folders above the
   * main checkout, as the terminal there has them — not the names the session already has, nor ones settings reject.
   */
  private async inheritedMcp(raw: RawMcpStatus[], main: string): Promise<Map<string, InheritedMcpServer>> {
    const cwd = this.project!.path;
    const env = this.childEnv();
    const settings = [
      ...(this.ext?.loadUser ? [join(claudeConfigDir(env), "settings.json")] : []),
      join(cwd, ".claude", "settings.json"),
      ...(this.ext?.loadLocal ? [join(cwd, ".claude", "settings.local.json")] : []),
    ];
    const skip = await rejectedMcpjsonServers(settings);
    // The CLI's own servers stay; `dynamic` ones are what an earlier `setMcpServers` set (plugins are `plugin:…`).
    for (const r of raw) if (r.scope !== "dynamic" || r.name.startsWith("plugin:")) skip.add(r.name);
    for (const n of this.mcpSessionServers.keys()) skip.add(n);
    const found = await inheritedMcpServers(cwd, main, { skip, env });
    if (found.size > 0) this.log("info", `mcp: ${found.size} server(s) from .mcp.json files above ${main}`);
    return found;
  }

  /** The main checkout when the project is a worktree outside it with `.mcp.json` folders the CLI does not walk; else null. */
  private outsideMainCheckout(): string | null {
    const cwd = this.project?.path;
    const main = this.projectCommonDir ? mainCheckoutOf(this.projectCommonDir) : null;
    return cwd && main && inheritedMcpFiles(cwd, main).length > 0 ? main : null;
  }

  private mcpEvent(): McpStatusEvent {
    return { type: "mcp_status", servers: this.mcpLast.map((sv) => ({ ...sv })), restartRequired: this.mcpRestartRequired, ...(this.projectCommonDir ? { repositoryToggle: true as const } : {}) }; // MARK: wave4d w4d-config (§42.3)
  }

  private async mcpStatusReply(): Promise<McpStatusEvent> {
    const session = this.session;
    if (!session) {
      if (this.mcpLast.length > 0 || this.mcpRestartRequired) return this.mcpEvent();
      throw new CommandRefused("no_session");
    }
    if (typeof session.mcpServerStatus !== "function") throw new CommandRefused("mcp_unsupported");
    // MARK: wave4d w4d-config — §42.3: a poll already under way may predate the change just made: answer from a new one.
    if (this.mcpPolling) await this.mcpPolling.catch(() => null);
    return (await this.pollMcp(true)) ?? this.mcpEvent();
  }

  /** Runs one MCP control call on the live session; a failure is `mcp_failed:<message>` (+ `server`). */
  private async mcpCall(method: "reconnectMcpServer" | "toggleMcpServer" | "setMcpServers", call: (s: ClaudeSessionLike) => Promise<unknown>, name: string): Promise<void> {
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (typeof session[method] !== "function") throw new CommandRefused("mcp_unsupported");
    try {
      await withTimeout(call(session), 30_000, method);
    } catch (e) {
      throw new CommandRefused(`mcp_failed:${firstLineOf(errorMessage(e))}`, { code: "mcp_failed" });
    } finally {
      this.log("info", `mcp ${method} ${name}`);
    }
  }

  /** MARK: wave4d w4d-config — §42.3: `scope` keeps the choice for this worktree (§22) or for every worktree of the repository. */
  private async mcpToggle(name: string, enabled: boolean, scope: McpToggleScope = "worktree"): Promise<McpStatusEvent> {
    const common = this.projectCommonDir;
    if (scope === "repository" && !common) throw new CommandRefused("no_project");
    await this.mcpCall("toggleMcpServer", (s) => s.toggleMcpServer!(name, enabled), name);
    applyMcpToggle(this.mcpToggles, name, enabled, scope);
    const dir = this.projectGitDir;
    if (dir) {
      const toggles = { worktreeOff: new Set(this.mcpToggles.worktreeOff), worktreeOn: new Set(this.mcpToggles.worktreeOn), repoOff: new Set<string>() };
      this.persistChain = this.persistChain.then(() => saveWorktreeToggles(dir, toggles)).catch((e) => this.log("warn", `persist mcp: ${errorMessage(e)}`));
    }
    if (scope === "repository" && common) {
      // The file is read again just before writing: another worktree's window may have changed another name meanwhile.
      this.persistChain = this.persistChain
        .then(async () => {
          const list = await saveRepoToggle(common, name, !enabled);
          this.mcpToggles.repoOff = new Set(list);
          this.mcpRepoStamp = await repoTogglesStamp(common);
        })
        .catch((e) => this.log("warn", `persist mcp (repository): ${errorMessage(e)}`));
      await this.persistChain;
    }
    return this.mcpStatusReply();
  }

  private async mcpAdd(name: string, scope: McpScope, config: McpAddConfig): Promise<McpStatusEvent> {
    if (scope === "session") {
      const next = new Map(this.mcpSessionServers).set(name, config);
      const servers = this.sdkServersWith(next);
      let errors: Record<string, string> = {};
      await this.mcpCall("setMcpServers", async (s) => {
        errors = (await s.setMcpServers!(servers)).errors ?? {};
      }, name);
      this.mcpSessionServers.set(name, config);
      if (errors[name]) this.emit({ type: "error", message: `MCP server "${name}" failed to connect: ${firstLineOf(errors[name]!)}`, fatal: false, scope: "session", code: "mcp_failed", server: name });
      return this.mcpStatusReply();
    }
    if (scope === "project" || scope === "local") this.requireProject(); // MARK: wave3 engine-session (§36.6: local is this project's)
    await this.runClaudeMcp(mcpAddArgs(name, scope, config), name);
    return this.afterPersistentMcpChange(scope);
  }

  private async mcpRemove(name: string, scope: McpScope, file?: string): Promise<McpStatusEvent> {
    if (scope === "session") {
      if (!this.mcpSessionServers.has(name)) throw new CommandRefused(`unknown_mcp_server:${name}`);
      const next = new Map(this.mcpSessionServers);
      next.delete(name);
      const servers = this.sdkServersWith(next);
      await this.mcpCall("setMcpServers", (s) => s.setMcpServers!(servers), name);
      this.mcpSessionServers.delete(name);
      return this.mcpStatusReply();
    }
    if (scope === "project" || scope === "local") this.requireProject(); // MARK: wave3 engine-session (§36.6: local is this project's)
    // MARK: wave4d w4d-config — §42.3: a parent folder's .mcp.json, by the CLI run in that folder (only the file the user confirmed).
    const cwd = scope === "project" && file !== undefined ? await this.mcpRemoveFolder(name, file) : undefined;
    await this.runClaudeMcp(mcpRemoveArgs(name, scope), name, cwd);
    return this.afterPersistentMcpChange(scope);
  }

  /** A project / user server takes effect at the next session start (`restartRequired`); `.mcp.json` shows as a worktree change. */
  private async afterPersistentMcpChange(scope: McpScope): Promise<McpStatusEvent> {
    this.mcpRestartRequired = true;
    if (scope === "project" && this.gate.checkpoint) await this.refreshBranches();
    this.touch();
    return this.session && typeof this.session.mcpServerStatus === "function" ? this.mcpStatusReply() : this.mcpEvent();
  }

  /** `claude <args>` without a shell in `cwd` (test seam `runClaude`); refused `cli_not_found` without a CLI. */
  private async execClaude(args: string[], cwd: string, timeoutMs = 30_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
    if (this.runClaudeFn) return this.runClaudeFn(args, cwd);
    const tc = await this.locate();
    if (!tc.claude) throw new CommandRefused("cli_not_found");
    const exe = resolveClaudeExecutable(tc.claude, this.platform.isWindows);
    const file = exe.executable ?? exe.path;
    const argv = exe.executable ? [exe.path, ...args] : args;
    const r = await exec(file, argv, { cwd, env: { ...this.childEnv(), PATH: tc.path, ...(exe.env ?? {}) }, timeoutMs });
    return { status: r.status, stdout: r.stdout.toString("utf8"), stderr: r.timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s\n${r.stderr}` : r.stderr };
  }

  /** `claude <args>` without a shell, in the project (project scope writes its `.mcp.json`); argv is never logged (env / header values). */
  private async runClaudeMcp(args: string[], name: string, cwdOverride?: string): Promise<void> {
    const cwd = cwdOverride ?? this.project?.path ?? homedir(); // MARK: wave4d w4d-config (§42.3: the folder of the server's .mcp.json)
    const out = await this.execClaude(args, cwd);
    this.log("info", `claude mcp ${args[1]} ${name}: exit ${out.status}`);
    if (out.status !== 0) {
      const why = firstLineOf(out.stderr) || firstLineOf(out.stdout) || `exit ${out.status}`;
      throw new CommandRefused(`mcp_cli_failed:${why}`, { code: "mcp_cli_failed" });
    }
  }

  /**
   * `mcp_auth`: the SDK has no OAuth flow for MCP servers, so a terminal runs `claude /mcp` (the CLI's own server
   * dialog, where "Authenticate" signs in) — in the project directory on macOS / Linux.
   */
  private async mcpAuth(name: string): Promise<void> {
    const root = this.project?.path;
    const command = root && !this.platform.isWindows ? `cd '${root.replace(/'/g, `'\\''`)}' && claude /mcp` : "claude /mcp";
    try {
      // MARK: wave4d w4d-config — §42.3: on Windows the console starts in the project (its project / local servers).
      await this.platform.openTerminal(command, root ?? undefined);
    } catch (e) {
      throw new CommandRefused(`terminal_failed:${firstLineOf(errorMessage(e))}`, { code: "terminal_failed" });
    }
    this.log("info", `mcp_auth ${name}: opened a terminal with claude /mcp`);
    // MARK: wave4d w4d-config — §42.3: the polls reconnect it until the login in the terminal took (at most 10 minutes).
    this.mcpAuthWaiting.set(name, { until: Date.now() + MCP_AUTH_WAIT_MS, lastTry: Date.now() });
    if (this.mcpLast.some((sv) => sv.name === name)) {
      this.mcpLast = this.mcpLast.map((sv) => (sv.name === name ? { ...sv, authWaiting: true as const } : sv));
      this.mcpLastJson = JSON.stringify(this.mcpLast);
      this.emit(this.mcpEvent());
    }
  }

  // ------------------------------------------------------------------ MARK: wave4d w4d-config — §42.3 MCP choices, origins, logins; instructions

  /** At open: this worktree's `enabled` exceptions and the repository's choices. */
  private async loadMcpScopes(gitDir: string): Promise<void> {
    const own = await loadWorktreeToggles(gitDir);
    for (const n of own.enabled) this.mcpToggles.worktreeOn.add(n);
    const common = this.projectCommonDir;
    if (!common) return;
    this.mcpRepoStamp = await repoTogglesStamp(common);
    this.mcpToggles.repoOff = new Set(await loadRepoToggles(common));
  }

  /**
   * The repository's file changed (another worktree's window chose): the servers it newly turns off are turned off in this
   * session, the ones it no longer turns off are turned on again (only those it had turned off). True when anything changed.
   */
  private async syncRepoMcpChoices(session: ClaudeSessionLike, raw: RawMcpStatus[]): Promise<boolean> {
    const common = this.projectCommonDir;
    if (!common || typeof session.toggleMcpServer !== "function") return false;
    const stamp = await repoTogglesStamp(common);
    if (stamp === this.mcpRepoStamp) return false;
    const before = mcpOffNames(this.mcpToggles);
    this.mcpRepoStamp = stamp;
    this.mcpToggles.repoOff = new Set(await loadRepoToggles(common));
    const after = mcpOffNames(this.mcpToggles);
    let changed = false;
    for (const r of Array.isArray(raw) ? raw : []) {
      const want = after.has(r.name) && !before.has(r.name) ? false : before.has(r.name) && !after.has(r.name) ? true : null;
      if (want === null || (want === false && r.status === "disabled") || (want === true && r.status !== "disabled")) continue;
      try {
        await withTimeout(session.toggleMcpServer(r.name, want), MCP_CALL_TIMEOUT_MS, "toggleMcpServer");
        changed = true;
      } catch (e) {
        this.log("warn", `mcp: repository choice for ${r.name} failed: ${errorMessage(e)}`);
      }
    }
    return changed;
  }

  /** After `mcp_auth`: a server that still needs a login is reconnected every other poll (≥ 20 s apart) until it connects. */
  private async reconnectAfterLogin(session: ClaudeSessionLike, raw: RawMcpStatus[]): Promise<boolean> {
    if (this.mcpAuthWaiting.size === 0 || typeof session.reconnectMcpServer !== "function") return false;
    const now = Date.now();
    // Every other poll: 20 s with the default 10 s poll (a test's fast poll keeps the same rhythm).
    const retryMs = this.mcpPollMs > 0 ? Math.min(MCP_AUTH_RETRY_MS, 2 * this.mcpPollMs) : MCP_AUTH_RETRY_MS;
    let tried = false;
    for (const [name, wait] of [...this.mcpAuthWaiting]) {
      const r = (Array.isArray(raw) ? raw : []).find((x) => x.name === name);
      if (!r || now > wait.until || (r.status !== "needs-auth" && r.status !== "pending")) {
        this.mcpAuthWaiting.delete(name);
        continue;
      }
      if (r.status !== "needs-auth" || now - wait.lastTry < retryMs) continue;
      wait.lastTry = now;
      tried = true;
      try {
        await withTimeout(session.reconnectMcpServer(name), MCP_CALL_TIMEOUT_MS, "reconnectMcpServer");
        this.log("info", `mcp: reconnected ${name} after a login`);
      } catch (e) {
        this.log("debug", `mcp: reconnect ${name} after a login: ${errorMessage(e)}`);
      }
    }
    return tried;
  }

  /** `origin`, `disabledIn` and `authWaiting` of the wire list (§42.3). */
  private async describeMcpServers(servers: McpServerInfo[]): Promise<McpServerInfo[]> {
    const root = this.project?.path;
    const claudeJson = claudeJsonPath(this.childEnv());
    const out: McpServerInfo[] = [];
    for (const sv of servers) {
      const offBy = sv.disabledByUser ? mcpOffBy(this.mcpToggles, sv.name) : null;
      // §42.3: a server from a `.mcp.json` above the main checkout reaches the CLI as an SDK server — it is a project one.
      const inherited = !sv.sessionAdded && this.mcpInherited.has(sv.name) ? { scope: "project", source: "project" as const } : {};
      const origin = root ? await mcpOriginOf({ ...sv, ...inherited }, { root, claudeJson, index: this.mcpFiles, windows: this.platform.isWindows, inherited: this.mcpInherited }).catch(() => undefined) : undefined;
      out.push({ ...sv, ...inherited, ...(origin ? { origin } : {}), ...(offBy ? { disabledIn: offBy } : {}), ...(this.mcpAuthWaiting.has(sv.name) && sv.status === "needs-auth" ? { authWaiting: true as const } : {}) });
    }
    return out;
  }

  /** The folder `claude mcp remove --scope project` runs in for `file` — the server's own `.mcp.json`, as found now. */
  private async mcpRemoveFolder(name: string, file: string): Promise<string> {
    const root = this.project?.path;
    const found = root ? (await this.mcpFiles.projectFileOf(name, root)) ?? (await this.inheritedFileOf(name)) : null;
    if (!found || !samePath(found, file)) throw new CommandRefused(`mcp_origin_changed:${name}`, { code: "mcp_origin_changed" });
    return dirname(found);
  }

  /** §42.3: the inherited server's `.mcp.json` when it still names `name` (re-read: removing goes by the file as it is now). */
  private async inheritedFileOf(name: string): Promise<string | null> {
    const file = this.mcpInherited.get(name)?.file;
    return file && (await this.mcpFiles.names(file))?.has(name) ? file : null;
  }

  private applyInstructionExtensions(root: string, configDir: string): void {
    const ext = this.sessionState.extensions;
    if (!ext) return;
    if (ext.memoryFiles) ext.memoryFiles = ext.memoryFiles.map((m) => describeMemoryFile(m, { root, configDir }));
    ext.projectInstructions = projectInstructionFiles(root);
    if (this.cliAgents) ext.agents = this.cliAgents.map((a) => ({ ...a }));
  }

  private instructionFile(raw: unknown) {
    this.requireProject();
    const root = this.project?.path;
    const target = root ? instructionTarget(root, raw) : null;
    if (!target) throw new CommandRefused("invalid_path", { code: "invalid_path" });
    return target;
  }

  private async claudeMdRead(raw: unknown): Promise<ClaudeMdEvent> {
    const t = this.instructionFile(raw);
    const c = await readInstruction(t.abs);
    return { type: "claude_md", path: t.abs, relPath: t.relPath, kind: t.kind, text: c.text, sha: c.sha, exists: c.exists };
  }

  /**
   * The user's own edit of an instruction file: never while Claude works (it would land in the turn) nor over a file in the
   * open review (its verdict must stay about Claude's change); only over the content the user started from.
   */
  private async claudeMdWrite(raw: unknown, text: unknown, baseSha: unknown): Promise<ClaudeMdEvent> {
    const t = this.instructionFile(raw);
    if (this.sessionState.starting || this.gate.running || this.gate.collecting || this.gate.reverting) throw new CommandRefused("session_busy", { code: "session_busy" });
    // A failed collection is retried over the working tree as it is: the user's save would land in that turn.
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed", { code: "collect_failed" });
    const cp = this.requireProject();
    const repoRel = toRepoRelative(t.abs, cp.root);
    if (repoRel !== null && this.gate.pendingFiles.some((f) => f.path === repoRel)) throw new CommandRefused("in_review", { code: "in_review" });
    const c = await writeInstruction(t.abs, text, baseSha);
    this.log("info", `claude_md_write ${t.relPath}`);
    this.refreshExtensions();
    if (this.gate.checkpoint) await this.refreshBranches();
    this.touch();
    return { type: "claude_md", path: t.abs, relPath: t.relPath, kind: t.kind, text: c.text, sha: c.sha, exists: true, saved: true };
  }

  // ------------------------------------------------------------------ peer messages (docs/PROTOCOL.md §29)

  /**
   * MARK: r2-peers — §33.2 "이 세션으로 보내는 메시지는 세션 동안 허용": `remember: true` on a SendMessage card whose
   * `toSession` names its conversation stores `SendMessage:<session id>` (the hooks allow later messages to that session
   * in any mode) and answers the other queued SendMessage cards to it. Anything else stores nothing here.
   */
  private rememberPeerSend(pending: PermissionRequest): void {
    if (pending.toolName !== "SendMessage" || pending.reason) return;
    const key = sendMessageKey(pending.toSession);
    if (!key || this.rememberedAllows.has(key)) return;
    this.addRememberedKey(key);
    this.sessionState.rememberedAllows = [...this.rememberedAllows];
    this.saveAllows();
    const session = this.session;
    if (!session) return;
    for (const p of [...this.sessionState.pendingPermissions]) {
      if (p.toolName !== "SendMessage" || p.reason || sendMessageKey(p.toSession) !== key) continue;
      this.dequeuePermission(p.requestId);
      this.autoAnswered.add(p.requestId);
      this.record({ kind: "permission", requestId: p.requestId, toolName: p.toolName, allow: true });
      session.respondPermission(p.requestId, true);
    }
  }

  /** The project's peer mode: its `peer_set`, else `settings.peerInbound`, else `auto` (r2-peers; `ask` before). */
  private peerMode(): PeerInboundMode {
    return this.peerChoice ?? this.settings.peerInbound ?? "auto";
  }

  /** `--name` of the session, so the user's other sessions see it is ReviewGate's (audit peer-05): `ReviewGate · <project>[/<branch>]`. */
  private peerSessionName(): string {
    const p = this.project;
    const name = p?.name ?? "project";
    const branch = this.gate.refNs !== "main" && p?.branch && p.branch !== name ? `/${p.branch}` : "";
    // MARK: wave4d w4d-peers — §42.2: `· <chat title>` once the chat has one (the CLI takes the name at start only), so
    // the other sessions — and the terminal's /resume — can tell which chat it is; ≤ 64 characters, none split.
    const base = [...`ReviewGate · ${name}${branch}`];
    const title = this.currentSessionId ? this.sessions?.get(this.currentSessionId)?.title : undefined;
    const room = PEER_NAME_MAX - base.length - 3;
    if (!title || title === NEW_CHAT_TITLE || room < PEER_NAME_TOPIC_MIN) return base.slice(0, PEER_NAME_MAX).join("");
    const topic = [...title];
    const cut = topic.length > room ? `${topic.slice(0, room - 1).join("").trimEnd()}…` : title;
    return `${base.join("")} · ${cut}`;
  }

  /** The live session follows the mode (hold / refuse); best effort — the next start applies it anyway. */
  private async applyPeerFlag(): Promise<void> {
    const session = this.session;
    if (!session || typeof session.setPeerInbound !== "function") return;
    try {
      await session.setPeerInbound(peerFlag(this.peerMode()));
    } catch (e) {
      this.log("warn", `crossSessionInbound: ${errorMessage(e)}`);
    }
  }

  private heldPeers(): PeerMessage[] {
    return [...this.peerInbox.values()].filter((m) => m.state === "held");
  }

  /** `ids` (optional) must name exactly the held messages: the user decides on what the card showed. */
  private checkPeerIds(ids: unknown, held: PeerMessage[]): void {
    if (ids === undefined || ids === null) return;
    const want = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
    const have = held.map((m) => m.id);
    if (want.length !== have.length || have.some((id) => !want.includes(id))) {
      throw new CommandRefused(`peer_inbox_changed:${have.join(", ")}`, { code: "peer_inbox_changed" });
    }
  }

  /** Updates (or adds) a peer message, announces it, keeps only held / delivering ones in the inbox. */
  private updatePeer(m: PeerMessage): void {
    if (m.state === "held" || m.state === "delivering") this.peerInbox.set(m.id, m);
    else this.peerInbox.delete(m.id);
    this.emit({ type: "peer_message", message: { ...m } });
    this.touch();
  }

  /** The transcript row of a delivered / dropped peer message (its turn's first row when it runs one). */
  private recordPeer(m: PeerMessage): void {
    if (m.state !== "delivered" && m.state !== "dropped") return;
    this.record({
      kind: "peer_message",
      id: m.id,
      from: m.from,
      ...(m.fromName !== null ? { fromName: m.fromName } : {}),
      ...(m.verifiedPeerPid !== null ? { verifiedPeerPid: m.verifiedPeerPid } : {}),
      state: m.state,
      ...(m.outcome !== undefined ? { outcome: m.outcome } : {}),
      ...(m.body !== undefined ? { body: m.body } : {}),
      ...(m.unprompted ? { unprompted: true as const } : {}),
    });
  }

  private onPeerHold(ev: Extract<SessionEvent, { type: "peer_hold" }>): void {
    const known = this.peerInbox.get(ev.messageUuid);
    if (ev.state === "held") {
      const sender = (known?.from === ev.from ? known.sender : undefined) ?? this.peerSender(ev.from); // MARK: r2-peers
      this.updatePeer({
        id: ev.messageUuid,
        from: ev.from,
        fromName: ev.fromName ?? null,
        verifiedPeerPid: null,
        cause: ev.cause ?? null,
        receivedAt: known?.receivedAt ?? new Date().toISOString(),
        state: "held",
        ...(sender ? { sender } : {}),
      });
      this.log("info", `peer message ${ev.messageUuid} from ${ev.fromName ?? ev.from} held (${ev.cause ?? "?"})${sender ? ` — sender pid ${sender.pid}` : ""}`);
      return;
    }
    if (ev.state === "released") {
      if (known && known.state === "held") this.updatePeer({ ...known, state: "delivering", ...(this.peerTurn ? { turn: this.turn } : {}) });
      return;
    }
    // dropped: refused (peer_dismiss / off), expired, …
    const m: PeerMessage = {
      ...(known ?? { id: ev.messageUuid, from: ev.from, fromName: ev.fromName ?? null, verifiedPeerPid: null, cause: null, receivedAt: new Date().toISOString() }),
      state: "dropped",
      ...(ev.outcome ? { outcome: ev.outcome } : {}),
    };
    this.recordPeer(m);
    this.updatePeer(m);
  }

  private onPeerDelivered(ev: Extract<SessionEvent, { type: "peer_delivered" }>): void {
    const o = ev.origin;
    const known = ev.messageUuid ? this.peerInbox.get(ev.messageUuid) : undefined;
    const m: PeerMessage = {
      id: ev.messageUuid ?? o.msgId ?? randomUUID(),
      from: o.from,
      fromName: o.name ?? known?.fromName ?? null,
      verifiedPeerPid: o.verifiedPeerPid ?? null,
      cause: known?.cause ?? null,
      receivedAt: known?.receivedAt ?? new Date().toISOString(),
      state: "delivered",
      ...(o.body !== undefined ? { body: o.body } : {}),
      ...(ev.owned && known?.turn !== undefined ? { turn: known.turn } : ev.owned && this.peerTurn ? { turn: this.turn } : {}),
      ...(ev.owned ? {} : { unprompted: true as const }),
      ...(known?.sender ? { sender: known.sender } : {}), // MARK: r2-peers
    };
    if (!ev.owned) {
      // An older CLI (or a policy that accepts) ran it by itself: §18 blocks its changes; its card offers to send it.
      this.externalPeerEpisode = true;
      if (this.externalTurn) this.externalTurn = { ...this.externalTurn, peer: { from: m.from, fromName: m.fromName, verifiedPeerPid: m.verifiedPeerPid } };
      this.log("warn", `peer message from ${m.fromName ?? m.from} delivered without being held; its turn runs outside the review (changes blocked)`);
    }
    this.recordPeer(m);
    this.updatePeer(m);
  }

  /**
   * `peer_accept {ids?}`: every held message runs as one review turn — the `send` gate (`gate_closed:<reason>`), snapshot A
   * (kept for an answer to a standing review), a checkpoint, the turn's collection; the CLI lets them through
   * (`releasePeers`). Refused `peer_none`, `peer_inbox_changed` (also when a message was held while snapshot A was taken,
   * §35.8), `peer_unsupported`, `peer_release_failed` (snapshot A failed, or nothing released within 3 s: the messages are
   * held again).
   */
  private async peerAccept(ids: unknown): Promise<void> {
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (typeof session.releasePeers !== "function") throw new CommandRefused("peer_unsupported");
    const held = this.heldPeers();
    if (held.length === 0) throw new CommandRefused("peer_none");
    this.checkPeerIds(ids, held);
    const slices = this.slices();
    if (!canSend(slices)) throw new CommandRefused(`gate_closed:${this.closedReason(slices)}`);
    this.turnPreparing += 1; // §52.1: a turn Claude starts meanwhile joins this one
    try {
      await this.followHeadMove();
      await this.gate.prepareAnswer(this.takeBgCarry());
    } finally {
      this.turnPreparing -= 1;
    }
    // MARK: wave2 check-engine — §35.8: snapshot A first, the gate closed meanwhile (like `send`, §35.1): a failure, or a
    // message held while it was taken, leaves nothing of the turn behind (turn counter, notes, round, per-turn banners).
    const keptA = this.gate.keepsTurnStart;
    this.gate.running = true;
    let tree: string;
    try {
      tree = await this.gate.snapshotStart();
    } catch (e) {
      this.gate.abortTurn();
      for (const m of held) this.peerReleaseFailed.add(m.id);
      const why = firstLineOf(errorMessage(e));
      // §32: snapshot A failing for want of git-lfs says so (the refusal stays `peer_release_failed`: the card is held again).
      this.fail(`The held message could not be handed to Claude (${why}); it is still waiting.`, false, "session", { code: e instanceof LfsMissingError ? "lfs_missing" : "peer_release_failed" });
      throw new CommandRefused(`peer_release_failed:${why}`, { code: "peer_release_failed" });
    }
    // The CLI's release lets through every message held at that moment, so one held meanwhile would run unseen: the
    // user's ids refuse it (the card shows the inbox as it is now); without ids (auto, an older client) it comes along.
    const late = this.heldPeers().filter((m) => !held.some((x) => x.id === m.id));
    if (late.length > 0) {
      if (ids !== undefined && ids !== null) {
        this.gate.abortTurn();
        this.touch();
        throw new CommandRefused(`peer_inbox_changed:${[...held, ...late].map((m) => m.id).join(", ")}`, { code: "peer_inbox_changed" });
      }
      held.push(...late);
    }
    const skippedAtStart = this.gate.snapshotSkipped;
    const names = [...new Set(held.map((m) => m.fromName ?? m.from))];
    // The turn's prompt in the review history / rewind list (the body is only known once the CLI delivers it).
    const display = `[peer message] ${names.join(", ")}`;
    this.sessionState.pendingPlan = null;
    this.proposedPlanKeys.clear();
    // The review summary waits for the user's next real message: nothing of ours goes out with a peer turn.
    this.gate.beginSend(display, true);
    await this.adoptRecordOnly(); // MARK: wave2 check-engine (§35.4)
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (meta) {
      meta.updatedAt = new Date().toISOString();
      this.persistSessions();
    }
    this.beginTurn(display, {}, true);
    // `beginTurn` clears the per-turn signals; what snapshot A had to leave out (§32) is this turn's.
    this.gate.snapshotSkipped = skippedAtStart;
    this.peerTurn = { messageIds: held.map((m) => m.id), fromNames: names };
    for (const m of held) this.updatePeer({ ...m, state: "delivering", turn: this.turn });
    try {
      // §31 / §32: a peer turn is a review turn — HEAD, settings.local.json and nested HEADs are compared at its end too.
      await this.noteTurnStartState();
      await this.startRecord(keptA ? null : tree);
      this.gate.noteTurnStart(this.turnRecord?.startTree ?? null); // §34.1: "this turn" starts here
      this.turnSent = null;
      const released = await session.releasePeers(held.map((m) => m.id), this.turnHookTree(tree));
      for (const m of held) {
        const cur = this.peerInbox.get(m.id);
        if (cur && cur.state === "delivering" && !released.includes(m.id)) this.updatePeer({ ...cur, state: "held" });
      }
      this.log("info", `peer message(s) ${released.join(", ")} released into turn ${this.turn}`);
    } catch (e) {
      this.gate.abortTurn();
      this.dropRecord();
      this.hud.turnStartedAt = null;
      this.peerTurn = null;
      this.setIdle();
      for (const m of held) {
        this.peerReleaseFailed.add(m.id);
        const cur = this.peerInbox.get(m.id);
        if (cur && cur.state === "delivering") this.updatePeer({ ...cur, state: "held" });
      }
      const why = firstLineOf(errorMessage(e));
      this.fail(`The held message could not be handed to Claude (${why}); it is still waiting.`, false, "session", { code: "peer_release_failed" });
      throw new CommandRefused(`peer_release_failed:${why}`, { code: "peer_release_failed" });
    }
    this.touch();
  }

  /** `peer_dismiss {ids?}`: refuses every held message (the senders get a "not delivered" receipt; dropped rows). */
  private async peerDismiss(ids: unknown): Promise<void> {
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (typeof session.dismissPeers !== "function") throw new CommandRefused("peer_unsupported");
    const held = this.heldPeers();
    if (held.length === 0) throw new CommandRefused("peer_none");
    this.checkPeerIds(ids, held);
    let dropped: string[];
    try {
      dropped = await session.dismissPeers(held.map((m) => m.id));
    } catch (e) {
      throw new CommandRefused(`peer_dismiss_failed:${firstLineOf(errorMessage(e))}`, { code: "peer_dismiss_failed" });
    }
    if (dropped.length === 0) throw new CommandRefused("peer_dismiss_failed:no message was dropped", { code: "peer_dismiss_failed" });
  }

  /** `peer_set {mode}`: this project's mode, live (hold / refuse) and persisted; `off` drops what is held (refused). */
  private async peerSet(mode: unknown): Promise<void> {
    if (!isPeerInboundMode(mode)) throw new CommandRefused("invalid_peer_mode");
    if (!this.project) throw new CommandRefused("no_project");
    const before = peerFlag(this.peerMode());
    this.peerChoice = mode;
    this.persistSessions();
    if (peerFlag(mode) !== before) await this.applyPeerFlag();
    this.touch();
  }

  /**
   * §29 `auto`: held messages run by themselves once Claude can take a message (`canSend`) and nothing waits for the user
   * (no card, no plan) — r2-peers: a review waiting is no reason to wait any more (the turn keeps its A, like an answer).
   * Only when every held message comes from a live session of the user's registry (`sender`) and none failed to release
   * before: the CLI releases all of them at once, so one the user has to look at holds the rest too. The ids go along —
   * one held while snapshot A is taken refuses this attempt (`peer_inbox_changed`) and the next state decides again.
   */
  private maybeAutoAcceptPeers(state: ReviewState): void {
    if (this.peerAutoQueued || this.peerMode() !== "auto" || this.peerInbox.size === 0 || !this.session) return;
    if (!state.gate.canSend || state.session.pendingPermission || state.session.pendingPlan) return;
    const held = this.heldPeers();
    if (held.length === 0 || held.some((m) => !m.sender || this.peerReleaseFailed.has(m.id))) return;
    this.peerAutoQueued = true;
    void this.handle({ type: "peer_accept", ids: held.map((m) => m.id) }).finally(() => {
      this.peerAutoQueued = false;
    });
  }

  /**
   * MARK: r2-peers — whom a held message's `from` names in the user's registry (§42.2's lookup: a `uds:` address whose
   * socket a live session lists), read in the same tick the message is listed: no client sees it unnamed first.
   */
  private peerSender(from: string): PeerSessionInfo | undefined {
    try {
      return peerAtAddressSync({ configDir: claudeConfigDir(this.childEnv()), address: from }) ?? undefined;
    } catch (e) {
      this.log("debug", `peer sender lookup (${from}): ${errorMessage(e)}`);
      return undefined;
    }
  }

  /** The peer turn ended: a released message whose body never came (no echo, no `result.origin`) still was delivered. */
  private settlePeerTurn(): void {
    const t = this.peerTurn;
    this.peerTurn = null;
    if (!t) return;
    for (const id of t.messageIds) {
      const m = this.peerInbox.get(id);
      if (m?.state !== "delivering") continue;
      const done: PeerMessage = { ...m, state: "delivered" };
      this.recordPeer(done);
      this.updatePeer(done);
    }
  }

  /** The session (and what its CLI held) is gone: held / running messages are discarded (rows), the external turn ends. */
  private endPeerState(): void {
    this.endBackgroundState(); // §52: the CLI's tasks end with its process
    for (const m of [...this.peerInbox.values()]) {
      const gone: PeerMessage = { ...m, state: "dropped", outcome: "discarded" };
      this.recordPeer(gone);
      this.updatePeer(gone);
    }
    this.externalTurn = null;
    this.peerTurn = null;
    this.externalPeerEpisode = false;
  }

  /** The `gate_closed:<reason>` of a refused send: `external_turn` when only a turn of someone else's holds the input (§29). */
  private closedReason(slices: EngineSlices): string {
    const reason = blockedReason(slices);
    return reason === "running" && !this.gate.running && slices.session.externalTurn ? "external_turn" : reason ?? "unknown";
  }

  // ------------------------------------------------------------------ §33 permission requests

  /** The open requests, oldest first; `pendingPermission` (older clients) is always the first of them. */
  private setPendingPermissions(list: PermissionRequest[]): void {
    this.sessionState.pendingPermissions = list;
    this.sessionState.pendingPermission = list[0] ?? null;
  }

  private dequeuePermission(requestId: string): void {
    const rest = this.sessionState.pendingPermissions.filter((p) => p.requestId !== requestId);
    if (rest.length === this.sessionState.pendingPermissions.length) return;
    const waited = this.awaitsAnswer();
    this.setPendingPermissions(rest);
    if (waited && !this.awaitsAnswer() && this.hud.activity.kind !== "idle") this.hud.activity = { kind: "working" }; // the call announced meanwhile never ran
  }

  /**
   * §50: Claude's own question is open, so the main agent does nothing until the answer — the calls announced next to it
   * are not run. Not a subagent's question, nor while a foreground subagent the turn waits for really works.
   */
  private awaitsAnswer(): boolean {
    return this.sessionState.pendingPermissions.some((p) => p.toolName === "AskUserQuestion" && p.agent === undefined)
      && !(this.hud.activity.kind === "subagent" && this.agents.foregroundStarted);
  }

  /** §50: `hud.activity` (and what the turn waits on) as the snapshot shows it. */
  private shownActivity(): Pick<ReviewState["hud"], "activity" | "waitingOnAgents"> {
    if (!this.awaitsAnswer()) return { activity: this.hud.activity, waitingOnAgents: this.hud.waitingOnAgents };
    return { activity: { kind: "working", waitingFor: "answer" }, waitingOnAgents: this.agents.foregroundStarted ? this.hud.waitingOnAgents : null };
  }

  /** Fills `agent` from `state.hud.agents` (by the SDK's agent id, else the asking call's parent); main-agent requests stay as they are. */
  private attributePermission(raw: PermissionRequest): PermissionRequest {
    if (!raw.agent) return raw;
    const node = this.agents.ownerOf(raw.agent.agentId, raw.toolUseId);
    if (!node) return raw;
    return {
      ...raw,
      agent: {
        agentId: raw.agent.agentId,
        agentToolUseId: node.toolUseId,
        ...(node.type ? { subagentType: node.type } : {}),
        ...(node.description ? { description: node.description } : {}),
      },
    };
  }

  /**
   * After a remembered allow: queued requests the session would now allow without asking (the same rules as its
   * hooks: read-only Bash, allow patterns, remembered keys) are answered too. Never edit tools — those only reach a
   * card for a path outside the review — nor a request whose `reason` says it works outside the review (§33.3).
   */
  private resolveCoveredPermissions(): void {
    const session = this.session;
    if (!session) return;
    const ctx = {
      autoAllowReadOnlyBash: this.settings.autoAllowReadOnlyBash !== false,
      bashAllowPatterns: this.settings.bashAllowPatterns ?? [],
      rememberedAllows: this.rememberedAllows,
      userRules: this.userRules,
      // MARK: wave2 check-engine — §35.7: the servers' readOnly / destructive annotations, as the hooks judge them.
      ...(session.mcpToolHints ? { mcpToolHints: session.mcpToolHints } : {}),
    };
    const ro = this.allowContext(); // §19.3 (M21): a leading `cd` into the project needs no key of its own here either
    for (const p of [...this.sessionState.pendingPermissions]) {
      if (p.reason || EDIT_TOOL_NAME_RE.test(p.toolName) || !autoAllowReason(p.toolName, p.input, ctx, ro)) continue;
      this.dequeuePermission(p.requestId);
      this.autoAnswered.add(p.requestId);
      this.record({ kind: "permission", requestId: p.requestId, toolName: p.toolName, allow: true, ...(p.file !== undefined ? { file: p.file } : {}) });
      session.respondPermission(p.requestId, true);
    }
    this.touch();
  }

  /**
   * MARK: r2-skills-side — §33.5 (M20): the `allowed-tools` of a skill / slash command the session can run — the project's
   * `.claude` (the session's folder and the checkpoint root), the user's (while user settings load) and the session's
   * plugins'. [] when none of them has one or it says nothing. Release-2 review: nor from a file changed since `since` (the
   * turn's start; a slash command: now) or one of this project's files still under review.
   */
  private async skillAllowedTools(name: string, since: number = Date.now()): Promise<string[]> {
    const project = this.project;
    if (!project) return [];
    const loadUser = this.ext?.loadUser ?? (this.settings.loadUserSettings !== false && this.extensionsFallback === null);
    const caps = this.sessionState.capabilities ?? this.cachedCapabilities;
    const plugins = loadUser ? (caps?.pluginDetails ?? []).map((p) => ({ name: p.name, path: p.path })) : [];
    const root = this.gate.checkpoint?.root ?? project.root;
    const review = this.pathsUnderReview();
    const underReview = (file: string): boolean => {
      const rel = toRepoRelative(file, root);
      return rel !== null && review.has(rel);
    };
    try {
      return await skillAllowedTools(name, { projectDirs: [project.path, project.root], configDir: loadUser ? claudeConfigDir(this.childEnv()) : null, plugins, unchangedSince: since, underReview });
    } catch (e) {
      this.log("debug", `skill ${name}: allowed-tools not read: ${errorMessage(e)}`);
      return [];
    }
  }

  /**
   * MARK: r2-skills-side — §19.3 (M21): where the engine judges a queued or remembered Bash line — the project's folder (the
   * session's cwd) and its checkpoint root, no other worktree; undefined without a project.
   */
  private allowContext(): ReadOnlyContext | undefined {
    const root = this.gate.checkpoint?.root ?? this.project?.root;
    return root ? readOnlyContext(this.project?.path ?? root, root, []) : undefined;
  }

  /** §33.5: the user's Claude Code settings files (user ones only when user settings load). */
  private readUserRules(loadUser: boolean, cwd?: string): LoadedRules {
    const loadLocal = this.ext?.loadLocal ?? (this.settings.loadLocalSettings !== false && this.extensionsFallback === null); // MARK: wave3 engine-session (§36.6)
    return loadPermissionRules({ configDir: claudeConfigDir(this.childEnv()), root: this.project?.root ?? cwd ?? "", loadUser, loadLocal });
  }

  /**
   * §72.1 `hooks_list`: the hooks of the files this session loads (user settings only when they load, local settings only
   * when they do, the plugins the CLI loaded), each with whether it runs — as the terminal's read-only `/hooks`.
   */
  private hooksList(): HooksListEvent {
    const configDir = claudeConfigDir(this.childEnv());
    const loadUser = this.ext?.loadUser ?? (this.settings.loadUserSettings !== false && this.extensionsFallback === null);
    const loadLocal = this.ext?.loadLocal ?? (this.settings.loadLocalSettings !== false && this.extensionsFallback === null);
    const policy = this.managedPolicyOverride ? this.managedPolicyOverride() : readManagedPolicy({ platform: this.platform.name, configDir });
    const plugins = loadUser ? this.knownPlugins().filter((p) => p.enabled).map((p) => ({ name: p.name, path: p.path })) : [];
    return {
      type: "hooks_list",
      ...listHooks({
        configDir,
        cwd: this.project?.path ?? this.project?.root ?? null,
        loadUser,
        loadLocal,
        plugins,
        appHooksOff: this.settings.disableUserHooks === true,
        managed: { settings: policy.settings, path: policy.sources[0]?.path ?? null },
      }),
    };
  }

  /** §72.2: what `initializationResult()` said (raw): the current style and the names it offers. */
  private noteOutputStyle(source: ClaudeSessionLike, current: unknown, available: unknown): void {
    const names = Array.isArray(available) ? available.filter((n): n is string => typeof n === "string" && n.trim() !== "") : [];
    const now = typeof current === "string" && current.trim() ? current : "default";
    this.outputStyleOf.set(source, { current: now, available: names });
    if (source === this.session) this.touch();
  }

  /** §72.2 `output_styles`: the styles the session offers with their sources, the current one and where it is set. */
  private outputStyles(): OutputStylesEvent {
    const configDir = claudeConfigDir(this.childEnv());
    const loadUser = this.ext?.loadUser ?? (this.settings.loadUserSettings !== false && this.extensionsFallback === null);
    const loadLocal = this.ext?.loadLocal ?? (this.settings.loadLocalSettings !== false && this.extensionsFallback === null);
    const cwd = this.project?.path ?? this.project?.root ?? null;
    const live = this.session && !this.terminal ? this.outputStyleOf.get(this.session) ?? null : null;
    const policy = this.managedPolicyOverride ? this.managedPolicyOverride() : readManagedPolicy({ platform: this.platform.name, configDir });
    const styles = listOutputStyles({
      available: live && live.available.length > 0 ? live.available : null,
      configDir,
      cwd,
      root: this.project?.root ?? cwd,
      plugins: loadUser ? this.knownPlugins().filter((p) => p.enabled).map((p) => ({ name: p.name, path: p.path })) : [],
      managedDir: this.managedPolicyOverride ? null : managedSettingsDir(this.platform.name),
    });
    const setIn = outputStyleSetIn({ configDir, cwd, loadUser, loadLocal, managed: policy.settings, managedPath: policy.sources[0]?.path ?? null });
    const session = this.session && !this.terminal ? this.session : null;
    const why: OutputStylesEvent["why"] = !session || !live ? "no_session" : !loadLocal ? "local_settings_off" : typeof session.setOutputStyle !== "function" ? "unsupported" : undefined;
    return { type: "output_styles", styles, current: live?.current ?? null, setIn, canSet: why === undefined, ...(why ? { why } : {}) };
  }

  /**
   * §72.2 `output_style_set {name}`: as the terminal's `/output-style <name>` — the name without case, written by the CLI's
   * own settings writer to `.claude/settings.local.json` and live from the next message.
   */
  private async setOutputStyle(name: string): Promise<OutputStylesEvent> {
    if (typeof name !== "string" || !name.trim()) throw new CommandRefused("invalid_output_style");
    const before = this.outputStyles();
    if (!before.canSet) throw new CommandRefused(before.why === "no_session" ? "no_session" : before.why === "local_settings_off" ? "local_settings_off" : "output_style_unsupported");
    const session = this.session!;
    const live = this.outputStyleOf.get(session)!;
    const target = canonicalStyle(name, live.available);
    if (target === null) throw new CommandRefused(`unknown_output_style:${name.trim().slice(0, 80)}`, { code: "unknown_output_style" });
    try {
      await withTimeout(session.setOutputStyle!(target), MCP_CALL_TIMEOUT_MS, "updateSettings");
    } catch (e) {
      const why = firstLineOf(errorMessage(e));
      if (why === "output_style_unsupported") throw new CommandRefused("output_style_unsupported");
      throw new CommandRefused(`output_style_failed:${why}`, { code: "output_style_failed" });
    }
    if (this.session === session) this.outputStyleOf.set(session, { ...live, current: target });
    this.log("info", `output style: ${target} (written to the local settings by the CLI)`);
    this.touch();
    return this.outputStyles();
  }

  /** §33.8: `permission_rules` — every allow rule of the user's settings, what ReviewGate does with it, the terminal's default mode. */
  private permissionRules(): PermissionRulesEvent {
    if (!this.project) throw new CommandRefused("no_project");
    const loadUser = this.ext?.loadUser ?? this.settings.loadUserSettings !== false;
    const apply = this.settings.applyUserAllowRules !== false;
    const loaded = this.readUserRules(loadUser);
    return {
      type: "permission_rules",
      sources: loaded.sources.map((s) => ({ ...s })),
      rules: classifyRules(loaded, { applyUserRules: apply, applyUserBashRules: this.settings.applyUserBashRules !== false }),
      defaultMode: loaded.defaultMode,
      defaultModeSupported: loaded.defaultMode !== null && isPermissionMode(loaded.defaultMode),
      applyUserAllowRules: apply,
      applyUserBashRules: this.settings.applyUserBashRules !== false, // MARK: r2-skills-side (§33.5, M20)
      loadUserSettings: loadUser,
    };
  }

  /**
   * §33.7: `persistSessionAllows` (MARK: r2-skills-side — on unless set false, M21) — the repository's stored remembered
   * allows (shared by its worktrees) come back on `open_project`.
   */
  private async restoreRememberedAllows(): Promise<void> {
    const dir = this.projectGitDir;
    if (!dir || this.settings.persistSessionAllows === false) return;
    const common = this.projectCommonDir ?? dir;
    const cleared = (await readAllowsFile(common).catch(() => null))?.clearedAt ?? 0;
    this.allowsClearSeen = Math.max(this.allowsClearSeen, cleared);
    for (const key of await loadRememberedAllows(common, dir)) this.addRememberedKey(key);
    this.sessionState.rememberedAllows = [...this.rememberedAllows];
  }

  /** §33.7: a key joins the set — with when (release-2 review: a clear another window makes later drops the older ones). */
  private addRememberedKey(key: string): void {
    this.rememberedAllows.add(key);
    if (!this.allowsKeyAt.has(key)) this.allowsKeyAt.set(key, Date.now());
  }

  /**
   * Release-2 review (§33.7): the repository's file says another worktree's window ran `forget_allows` (`clearedAt`) after
   * this one learned some of its keys — those go here too (the hooks share the set), instead of being written back at the
   * next save. Keys remembered since stay.
   */
  private applyForgottenAllows(clearedAt: number | null): void {
    if (clearedAt === null || clearedAt <= this.allowsClearSeen) return;
    this.allowsClearSeen = clearedAt;
    let dropped = 0;
    for (const key of [...this.rememberedAllows]) {
      if ((this.allowsKeyAt.get(key) ?? 0) >= clearedAt) continue;
      this.rememberedAllows.delete(key);
      this.allowsKeyAt.delete(key);
      dropped++;
    }
    if (dropped === 0) return;
    this.sessionState.rememberedAllows = [...this.rememberedAllows];
    this.log("info", `remembered allows: ${dropped} forgotten in another window of this repository`);
    this.touch();
  }

  /** Release-2 review (§33.7): reads the repository's file for a clear made in another window (before a turn starts). */
  private async syncForgottenAllows(): Promise<void> {
    const dir = this.projectGitDir;
    if (!dir || this.settings.persistSessionAllows === false || this.rememberedAllows.size === 0) return;
    const file = await readAllowsFile(this.projectCommonDir ?? dir).catch(() => null);
    if (file) this.applyForgottenAllows(file.clearedAt);
  }

  private saveAllows(): void {
    const dir = this.projectGitDir;
    if (!dir || this.settings.persistSessionAllows === false) return;
    const common = this.projectCommonDir ?? dir;
    this.persistChain = this.persistChain
      .then(async () => {
        // Another window's clear first: what it forgot is not written back.
        this.applyForgottenAllows((await readAllowsFile(common)).clearedAt);
        await saveRememberedAllows(common, [...this.rememberedAllows], dir);
      })
      .catch((e) => this.log("warn", `persist allows: ${errorMessage(e)}`));
  }

  /** `forget_allows`: the repository's set emptied for every worktree (`clearedAt` in its file, release-2 review). */
  private forgetPersistedAllows(): void {
    const dir = this.projectGitDir;
    if (!dir) return;
    const common = this.projectCommonDir ?? dir;
    const at = Date.now();
    this.allowsClearSeen = Math.max(this.allowsClearSeen, at);
    if (this.settings.persistSessionAllows === false) {
      this.clearPersistedAllows();
      return;
    }
    this.persistChain = this.persistChain.then(() => forgetRememberedAllows(common, dir, at)).catch((e) => this.log("warn", `forget allows: ${errorMessage(e)}`));
  }

  private clearPersistedAllows(): void {
    const dir = this.projectGitDir;
    if (!dir) return;
    const common = this.projectCommonDir ?? dir;
    this.persistChain = this.persistChain.then(() => clearRememberedAllows(common, dir)).catch((e) => this.log("warn", `clear allows: ${errorMessage(e)}`));
  }

  // ------------------------------------------------------------------ session events

  private onSessionEvent(source: ClaudeSessionLike, ev: SessionEvent): void {
    // MARK: terminal-chat — §57.10: a background terminal only reports its ids, its waits and its state.
    if (source instanceof TerminalSession && source.isBackground && this.backgroundTerminals.get(source.chatId) === source) {
      return this.onBackgroundTerminalEvent(source, ev);
    }
    // §72.2: kept with the CLI that reported it (a parked one too: it is its style when it is taken back).
    if (ev.type === "output_style_info") this.noteOutputStyle(source, ev.current, ev.available);
    // r2-chats-cards M33 (§9.1): a parked CLI that starts to work (a task's result, a message, a turn of its own) or dies
    // is not taken back — nothing it would do may escape the review.
    if (this.parked?.session === source && !this.closed) {
      if (!PARKED_QUIET_EVENTS.has(ev.type)) void this.disposeParked(this.parked, `it reported ${ev.type}`);
      return;
    }
    if (this.session !== source || this.closed) {
      if (ev.type === "error" || ev.type === "closed") this.log("debug", `stale session ${ev.type} ignored`);
      return;
    }
    // §52.1: while a turn Claude started is being taken, its events wait (in order) for the turn's start.
    if (this.adoptQueue !== null && ev.type !== "closed" && !(ev.type === "error" && ev.fatal)) {
      this.adoptQueue.push({ source, ev });
      return;
    }
    if (TURN_OUTPUT_EVENTS.has(ev.type)) {
      this.turnSawOutput = true;
      this.sessionStart.ready = true; // output means the CLI initialized
    }
    if (pokesStatusLine(ev)) this.statusLine.poke(); // MARK: wave6 w6-statusline — §44.2 (it runs 300 ms after, with this applied)
    switch (ev.type) {
      case "session_ready":
        // §30: the CLI answered initialize — a resume found its conversation; a death from now on is a crash.
        this.sessionStart.ready = true;
        this.setCapabilitiesState("ready"); // MARK: wave3 engine-session (§36.5)
        this.noteStartAnswered(); // MARK: wave3 engine-session (§36.7)
        if (this.inUseResumed !== null && this.inUseResumed === this.currentSessionId) this.log("info", `resumed session ${this.inUseResumed}`);
        this.touch();
        return;
      case "session_info":
        this.sessionStart.gotInfo = true;
        this.sessionState.sessionId = ev.sessionId;
        this.rememberSession(ev.sessionId);
        if (this.checkpoints.pendingFork) {
          // §26: the CLI materialized the rewind fork; from now on the chat resumes like any other.
          this.checkpoints.pendingFork = null;
          this.saveCheckpointFile();
        }
        this.sessionState.model = ev.model;
        const prevCommands = this.sessionState.capabilities?.commands; // MARK: wave3 engine-session (§36.5)
        this.sessionState.capabilities = {
          slashCommands: ev.slashCommands,
          skills: ev.skills,
          plugins: ev.plugins.map((p) => p.name),
          mcpServers: ev.mcpServers,
          pluginDetails: ev.plugins.map((p) => ({ name: p.name, path: p.path, id: pluginIdFromPath(p.name, p.path), ...(p.version ? { version: p.version } : {}) })),
        };
        // MARK: wave3 engine-session — §36.5: session_info has no commands: the ones initialize gave stay; it came after initialize.
        this.sessionState.capabilities = { ...this.sessionState.capabilities, ...(prevCommands ? { commands: prevCommands } : {}), state: "ready" };
        if (this.ext) {
          this.ext.plugins = ev.plugins.map((p) => ({ ...p }));
          this.ext.mcpServers = ev.mcpServers.map((m) => ({ ...m }));
        }
        this.refreshExtensions();
        this.sessionState.capabilitiesCached = false;
        this.cachedCapabilities = this.sessionState.capabilities;
        this.persistCapabilities(this.sessionState.capabilities);
        if (ev.contextWindow !== undefined) this.hud.contextWindow = ev.contextWindow;
        if (ev.cliVersion) this.noteCliVersionOf(parseCliVersion(ev.cliVersion, { plain: true })); // MARK: wave3 engine-session (§36.8)
        this.touch();
        return;
      case "init_timeout":
        this.onInitTimeout(ev.afterMs);
        return;
      case "models_info":
        this.models = toModelOptions(ev.models) ?? this.models;
        this.touch();
        return;
      case "extensions_info":
        if (this.ext) {
          if (ev.memoryFiles) this.ext.memoryFiles = ev.memoryFiles.map((m) => ({ ...m }));
          if (ev.mcpServers) this.ext.mcpServers = ev.mcpServers.map((m) => ({ ...m }));
        }
        this.refreshExtensions();
        // MARK: wave5 w5-brain — §43.2: the MEMORY.md the CLI loaded says where its memory is.
        if (ev.memoryFiles) {
          const before = this.subBrain.dir;
          this.refreshBrainDir();
          if (this.subBrain.dir !== before) void this.subBrain.scan().catch(() => undefined);
        }
        this.touch();
        return;
      // MARK: wave4d w4d-config — §42.3
      case "agents_info": {
        const root = this.project?.path ?? this.project?.root;
        if (!root) return;
        const plugins = this.knownPlugins().map((p) => ({ name: p.name, path: p.path }));
        const agents = subagentList(ev.agents, { root, configDir: claudeConfigDir(this.childEnv()), plugins });
        if (!agents) return;
        this.cliAgents = agents;
        this.refreshExtensions();
        this.touch();
        return;
      }
      // MARK: wave3 engine-session
      case "steer_read": // MARK: composer — §50.2
        this.flushSteering(ev.uuid);
        return;
      case "steer_withdrawn": { // §50.3
        // §28: nobody took it back — its CLI is ended for not answering a plain Stop. Its row comes now, as with any stopped
        // turn's unread messages, and the resumed CLI gets it with the next message: never lost, never twice.
        const resend = ev.resend ? this.steering.find((m) => m.id === ev.uuid) : undefined;
        if (resend) {
          this.steerResend.push(resend.sent);
          this.flushSteering(ev.uuid);
          this.log("info", "a message put into the stopped turn goes to the resumed CLI with the next message");
          return;
        }
        this.dropSteering(ev.uuid);
        return;
      }
      case "commands_info":
        // §36.5: initialize's commands (no message needed), then each commands_changed; cached with the lists.
        this.applyCommands(ev.commands);
        return;
      case "start_progress": {
        // §36.7: the session restarted its stall watchdog; the client shows what the start waits on.
        const { type: _type, ...progress } = ev;
        this.waitingOn.note(progress);
        if (this.sessionStart.ready) return;
        this.sessionState.extensionsWaitingOn = this.waitingOn.current;
        this.touch();
        return;
      }
      case "text_delta":
        if (!this.gate.running) {
          // No request of ours is running: the CLI continued on its own (§18). Its text is its own row.
          if (!this.turnTextUnprompted) this.flushTurnText();
          this.turnTextUnprompted = true;
          this.turnText += ev.text;
          this.emit({ type: "text_delta", text: ev.text, unprompted: true });
          return;
        }
        if (this.turnTextUnprompted) this.flushTurnText();
        this.turnText += ev.text;
        this.turnReport += ev.text;
        this.emit(ev);
        return;
      case "tool_use": {
        // MARK: wave3 engine-agents — §36.3: a SendMessage that continues a known subagent names it (event and row).
        const continues = this.agents.continuationOf(ev.name, ev.input);
        if (continues) ev.continues = continues;
        if (isExploreCall(ev.name, ev.input)) ev.explore = true; // MARK: wave4b w4b-tabs — §39.2 an exploration call (event and row)
        // MARK: wave4d w4d-plan — §42.1: Claude's own to-do list (read before this row is written, so it is not counted twice)
        if (ev.parentToolUseId === undefined && PLAN_TOOLS.has(ev.name)) {
          notePlanTool(this.chatPlanMemory(), ev.id, ev.name, ev.input);
          this.touch(); // §71.2: the checklist follows it live
        }
        const { type: _type, ...row } = ev;
        this.record({ kind: "tool_use", ...row });
        this.emit(ev);
        if (ev.name === "ReportFindings") this.prereviews.onMainReport(ev.id, ev.input); // MARK: wave3 engine-flow (§36.13)
        this.rememberCall(ev.id, {
          name: ev.name,
          ...(ev.rationale !== undefined ? { rationale: ev.rationale } : {}),
          ...(ev.parentToolUseId !== undefined ? { parentToolUseId: ev.parentToolUseId } : {}),
          ...(ev.name === "Bash" ? { command: typeof ev.input.command === "string" ? ev.input.command : "" } : {}),
          ...(ev.name !== "Bash" ? optional("inputPreview", summarizeInput(ev.input)) : {}),
        });
        if (ev.name === "Bash") this.turnCommandIds.push(ev.id);
        if (ev.file !== undefined && EDIT_TOOL_RE.test(ev.name) && this.gate.running) {
          this.turnOpenEdits.add(ev.id);
          this.noteTurnFiles([ev.file], ev.name, ev.id);
          this.turnEditCalls.set(ev.id, ev.file);
        }
        this.noteCallWhy(ev);
        if (this.agents.onToolUse(ev)) this.agentsChanged();
        this.subBrain.onToolUse(ev.id, ev.name, ev.input, this.brainCaller(ev.parentToolUseId)); // MARK: wave5 w5-brain (§43.2)
        return;
      }
      case "tool_result": {
        // `output` stays in the engine (`tool_output`); the wire event and the transcript carry the preview. So does an
        // Agent call's `agentReport` (§34.8: the subagent's report, for `why`).
        const { type: _type, output, agentReport, keptReport, ...row } = ev;
        // MARK: wave3 engine-agents — §36.2: the result of an agent the user stopped says so (event and row).
        // Sweep2 c.1: so is any call the user's Stop ended (an error result once the stop went out in this turn).
        // §50: not one the CLI never ran.
        if (!ev.skipped && (this.agents.stoppedByUser(ev.toolUseId, ev.isError) || (ev.isError && this.turnStoppedByUser && ev.hookDenied === undefined))) row.stoppedBy = "user";
        if (output !== undefined) this.toolOutputs.set(ev.toolUseId, output.text, output.truncated);
        const call = this.toolCalls.get(ev.toolUseId);
        if (call) {
          call.isError = ev.isError;
          if (ev.testOutcome !== undefined) call.testOutcome = ev.testOutcome;
          if (agentReport !== undefined) call.report = agentReport;
        }
        // MARK: wave3 engine-agents — §36.1: the row keeps the cleaned report (never on the wire, never in transcript_restore).
        this.record({ kind: "tool_result", ...row, ...reportRowFields(keptReport) });
        this.emit({ type: "tool_result", ...row });
        const edited = this.turnEditCalls.get(ev.toolUseId);
        if (ev.isError && edited !== undefined) {
          const entry = this.turnFiles.get(edited);
          if (entry) entry.toolUseIds = (entry.toolUseIds ?? []).filter((id) => id !== ev.toolUseId);
        }
        if (ev.skipped) this.forgetSkippedCall(ev.toolUseId); // §50
        // Sweep2 f.1: an edit is the saved turn's once it succeeded (`turnToolFiles`).
        if (this.turnOpenEdits.delete(ev.toolUseId) && !ev.isError && this.gate.running) this.persistReview();
        this.noteResultWhy(ev.toolUseId, ev.isError);
        this.subBrain.onToolResult(ev.toolUseId, ev.isError); // MARK: wave5 w5-brain (§43.2)
        if (this.agents.onToolResult(ev.toolUseId, ev.isError, ev.agentLaunched === true)) this.agentsChanged();
        // MARK: wave3 engine-agents — §36.1: the report, its <usage> and the CLI's agent id on the node; kept for agent_report.
        if (this.agents.onAgentResult({ toolUseId: ev.toolUseId, isError: ev.isError, ...optional("report", keptReport), ...optional("usage", ev.agentUsage), ...optional("cliAgentId", ev.cliAgentId) })) this.agentsChanged();
        return;
      }
      case "tool_files":
        if (this.gate.running) this.noteTurnFiles(ev.files, "Bash", ev.toolUseId);
        this.noteBashFilesWhy(ev.toolUseId);
        if (this.agents.onToolFiles(ev.toolUseId, ev.files)) this.agentsChanged();
        return;
      // MARK: wave2 engine-why — §34.6
      case "bash_snapshot":
        if (this.gate.running && this.gate.checkpoint && samePath(ev.root, this.gate.checkpoint.root)) this.live.onBashSnapshot(ev.toolUseId, ev.tree);
        return;
      // MARK: wave4 w4-longwork — §38.2
      case "rate_limit_info": {
        // MARK: wave7 w7-state — §45.2: a window that comes again unchanged (its receipt time and the order aside) sends no
        // snapshot; a changed one is HUD churn.
        const now = this.now();
        if (!rateLimitChanges(this.rateLimits, ev.window, now)) return;
        this.rateLimits = upsertRateLimit(this.rateLimits, ev.window, now);
        this.touchChurn();
        return;
      }
      case "agent_signal":
        if (this.agents.onSignal(ev.signal)) this.agentsChanged(ev.signal.kind === "task_progress" || ev.signal.kind === "tool_progress");
        return;
      case "permission_request": {
        const { type: _type, ...raw } = ev;
        const request = this.attributePermission(raw);
        this.noteWorktreeBeforeCommand(request); // MARK: wave4b w4b-follow — §39.4
        this.setPendingPermissions([...this.sessionState.pendingPermissions, request]);
        this.emit({ type: "permission_request", ...request });
        this.touch();
        return;
      }
      case "permission_cancelled":
        this.dequeuePermission(ev.requestId);
        this.touch();
        return;
      case "scope_notice": {
        // M05b — §39.4: ExitWorktree took the CLI back to the folder it entered from: the chat follows it there.
        if (ev.code === "worktree_exited") {
          this.afterWorktreeExit(ev.path ?? null, ev.toolUseId ?? null);
          return;
        }
        // MARK: wave4b w4b-agents — §39.3: the isolated agent's card says where it worked.
        if (ev.code === "worktree_outside_review" && ev.toolUseId && this.agents.noteWorktree(ev.toolUseId, ev.path, ev.branch)) this.agentsChanged();
        // MARK: wave4b w4b-follow — §39.4: a worktree command that ran: the chat made that worktree; a followed card moves it.
        if (ev.code === "worktree_outside_review" && ev.reasonCode === "worktree_command") {
          // M05b: EnterWorktree moved the CLI into that worktree — in auto mode the chat follows at once, as "허용하고 따라가기".
          const entered = ev.toolName === "EnterWorktree";
          // §57.15: "Allow and follow" answered in the app for this chat's EnterWorktree.
          const arm = this.terminalFollowArm;
          if (entered && ev.toolUseId && arm && this.terminal?.chatId === arm.chatId && Date.now() <= arm.until && this.canMoveChat()) {
            this.terminalFollowArm = null;
            this.followAfterTool.set(ev.toolUseId, { path: ev.path ?? null, followUp: this.chatMoveFollowUp(ev.path ?? null) });
          }
          // §57.12: a terminal chat follows by the TUI's own mode, and only for a client that moves terminal chats.
          if (entered && ev.toolUseId && !this.followAfterTool.has(ev.toolUseId) && this.chatPermissionMode() === "auto" && this.canMoveChat()) {
            this.followAfterTool.set(ev.toolUseId, { path: ev.path ?? null, followUp: this.chatMoveFollowUp(ev.path ?? null) });
          }
          const followed = ev.toolUseId !== undefined && this.followAfterTool.has(ev.toolUseId);
          // §39.5: one the CLI ran in auto mode had no card — the worktrees before it came with the notice.
          if (ev.worktreesBefore && ev.toolUseId) this.noteWorktreesBefore(ev.toolUseId, ev.path ?? null, ev.worktreesBefore);
          const made = this.afterWorktreeCommand(ev.path ?? null, ev.toolUseId ?? null);
          if (followed) return; // the chat follows: no "outside the review" warning for it
          // §57.12: the terminal's strip offers the move.
          const ts = this.terminal;
          if (entered && ts) void made.then((root) => this.noteTerminalElsewhere(ts, root ?? ev.path ?? null, "EnterWorktree"));
          if (ev.worktreesBefore) {
            // Said once it is there and listed (its row offers to move this chat into it); nothing when it was not made —
            // except for EnterWorktree, which entered it either way (an existing worktree too).
            void made.then((root) => {
              if ((root !== null || (entered && ev.path)) && !this.closed) this.scopeNotice({ ...ev, ...(root !== null ? { path: root } : {}) });
            });
            return;
          }
        }
        this.scopeNotice(ev);
        return;
      }
      case "budget_event":
        this.budgetUsage = { files: ev.files, lines: ev.lines, denied: ev.kind === "deny" || this.budgetUsage.denied };
        this.settings.budget = ev.budget;
        this.record({ kind: "budget_event", event: ev.kind, toolName: ev.toolName, ...(ev.file !== undefined ? { file: ev.file } : {}), files: ev.files, lines: ev.lines });
        this.emit(ev);
        this.touch();
        return;
      case "plan_exit":
        // The session already denied the tool; the plan is the turn's result, offered right away.
        this.proposePlan(ev.planFiles, ev.plan);
        this.touch();
        return;
      // MARK: wave6 w6-terminal — §44.1: Claude entered plan mode itself — the chip shows it and the plan card works; the
      // project's stored mode stays the user's (`userMode`).
      case "permission_mode":
        if (ev.mode !== "plan" || this.sessionState.permissionMode === "plan") return;
        this.sessionState.prePlanMode = ev.prePlanMode;
        this.sessionState.permissionMode = "plan";
        this.planByClaude = true;
        this.log("info", `Claude entered plan mode (was ${ev.prePlanMode ?? "unknown"})`);
        this.touch();
        return;
      case "turn_end": {
        this.flushSteering(); // MARK: composer (§50.2): what Claude had not started went in with this turn
        if (!this.gate.running) {
          // No turn of ours is running (closed abnormally already, or the CLI ran one on its own):
          // nothing to collect, and turnCount / cost / the gate stay as they are (§18).
          this.log("warn", `turn_end (${ev.stopReason}) without a running turn ignored`);
          if (ev.sessionId) this.rememberSession(ev.sessionId);
          return;
        }
        this.gate.running = false;
        this.endTurnWhy();
        if (ev.report !== undefined) this.turnReport = ev.report; // §81.5: a terminal chat's report (from its Stop)
        // §52.2: a subagent working in the background can still wait on its card — the session holds that request until it
        // is answered or withdrawn (permission_cancelled); every other request ended with the turn.
        this.setPendingPermissions(this.sessionState.pendingPermissions.filter((p) => p.agent?.agentToolUseId !== undefined && this.agents.isLive(p.agent.agentToolUseId)));
        this.settlePeerTurn();
        if (ev.sessionId) {
          this.sessionState.sessionId = ev.sessionId;
          this.rememberSession(ev.sessionId);
          if (ev.lastUuid) this.lastForkPoint = { sessionId: ev.sessionId, uuid: ev.lastUuid };
        }
        if (this.turnRecord) {
          this.turnRecord.cliSessionId = ev.sessionId || null;
          this.turnRecord.lastUuid = ev.lastUuid ?? null;
        }
        this.gate.changedOutside = [...ev.changedOutside];
        this.flushTurnText();
        // §58.1: the reply asks the user something — the Changes list's primary answers instead of sending "Continue.".
        const asked = ev.stopReason === "interrupted" || /^error/i.test(ev.stopReason) ? null : replyQuestion(this.turnReport);
        this.setReplyQuestion(asked ?? this.autoTurnQuestion);
        this.autoTurnQuestion = null;
        this.budgetUsage = { ...ev.budget };
        this.hud.turnCount += 1;
        this.hud.lastTurnMs = ev.usage.durationMs;
        this.hud.sessionCostUSD += ev.usage.costUsd;
        this.noteTurnModels(ev.usage.models); // MARK: wave4d w4d-agents2 (§42.4)
        this.hud.contextTokens = ev.usage.contextTokens;
        if (ev.usage.contextWindow !== undefined) {
          this.hud.contextWindow = ev.usage.contextWindow;
          this.contextWindows.set(this.statusModelId(this.models ?? STATIC_MODELS, this.session?.statusUsage?.model ?? null), ev.usage.contextWindow);
        }
        this.checkContextWarning();
        this.hud.turnStartedAt = null;
        this.agents.endTurn();
        this.setIdle();
        this.noteTurnEnd(ev.usage);
        this.proposePlan(ev.planFiles);
        this.proposedPlanKeys.clear();
        this.touch();
        // §52: B is taken now — a background task still live may write after it (the next turn keeps A).
        if ((this.sessionState.backgroundTasks ?? []).length > 0) this.bgCarry = true;
        const collection = this.finishTurn(ev.toolFiles, ev.stopReason, ev.usage, ev.toolWindows ?? []);
        this.collection = collection;
        void collection.finally(() => {
          if (this.collection === collection) this.collection = null;
        });
        return;
      }
      case "activity": {
        // MARK: wave7 w7-state — §45.2: the same activity again (the assistant message repeats the streamed tool_start)
        // sends no snapshot; a new one is HUD churn (an idle one touches through `agentsChanged` as well).
        const before = this.shownActivity().activity;
        this.applyActivity(ev.kind, ev.toolName, ev.detail);
        this.emit(ev);
        if (!sameActivity(before, this.shownActivity().activity)) this.touchChurn();
        return;
      }
      case "peer_hold":
        this.onPeerHold(ev);
        return;
      case "peer_delivered":
        this.onPeerDelivered(ev);
        return;
      case "external_turn":
        // §29: a command that is not ours runs (or ended): the input waits for it (`gate_closed:external_turn`).
        if (ev.running) this.externalTurn = { commandUuid: ev.commandUuid ?? null, since: new Date().toISOString(), peer: this.externalTurn?.peer ?? null };
        else {
          this.externalTurn = null;
          this.externalPeerEpisode = false;
        }
        this.touch();
        return;
      case "background_tasks": // §52
        this.onBackgroundTasks(ev.tasks);
        return;
      case "auto_turn_start": // §52.1
        this.onAutoTurnStart(source, ev);
        return;
      case "git_result": // MARK: r1-git (§46)
        this.onGitResult(ev);
        return;
      // MARK: terminal-chat (§57)
      case "terminal_prompt":
        if (source instanceof TerminalSession) this.queueTerminalPrompt(source, ev);
        return;
      case "terminal_session_id":
        if (source instanceof TerminalSession) this.onTerminalSessionId(source.chatId, ev.sessionId);
        return;
      case "terminal_attention":
        // §57.1: `state.session.terminal.waiting` (the session's) — the app badges the Dock and notifies from it.
        this.log("info", `terminal waits for the user (${ev.notificationType}): ${ev.message}`);
        this.touch();
        return;
      case "terminal_state":
        this.touch();
        return;
      case "terminal_config_dir": // §57.16
        if (source instanceof TerminalSession) this.onTerminalConfigDir(source.chatId, ev.dir);
        return;
      case "terminal_cwd": // §57.12: a `cd` of the TUI's shell — offered as a move, never followed
        if (source instanceof TerminalSession) void this.noteTerminalElsewhere(source, ev.cwd, "CwdChanged");
        return;
      case "terminal_status": // §57.13: the strip's cost / context; the session's cost comes with turn_end
        if (ev.status.contextTokens !== null) this.hud.contextTokens = ev.status.contextTokens;
        if (ev.status.contextWindow !== null) this.hud.contextWindow = ev.status.contextWindow;
        if (ev.status.model) this.sessionState.model = ev.status.model;
        this.touchChurn();
        return;
      case "review_first_denied": // §64
        this.onReviewFirstDenied(ev.toolName);
        return;
      case "unprompted_denied":
        this.log("warn", `blocked ${ev.toolName}: Claude Code tried it without a request (unprompted turn)`);
        // §29 (audit peer-04): a peer message the CLI delivered by itself has its card — no banner, no paused queue.
        if (this.externalPeerEpisode) return;
        if (!this.unpromptedNoticed) {
          this.unpromptedNoticed = true;
          this.fail(UNPROMPTED_NOTICE, false, "session", { code: "unprompted_blocked" });
        }
        return;
      case "unprompted_turn_end":
        this.log("warn", "Claude Code ended a turn it ran without a request; not collected or counted");
        this.unpromptedNoticed = false;
        this.externalPeerEpisode = false;
        // The turn wrote the CLI's record of the conversation (§30): resume it from now on.
        if (ev.sessionId) this.rememberSession(ev.sessionId);
        if (!this.gate.running) {
          // Keep what Claude said in the transcript; the turn itself is not a review turn.
          this.flushTurnText();
          this.setIdle();
          this.touch();
        }
        return;
      case "error": {
        const { type: _t, message, fatal, ...details } = ev;
        if (fatal && this.onStartRefused(message, details)) return;
        // Hints (a retry in progress, a slow start) are not the session's last error: no state.lastError.
        if (!fatal && (details.code === "api_retrying" || details.code === "cli_start_slow")) this.emit({ type: "error", message, fatal, scope: "session", ...details });
        else if (!fatal && isLongWorkNotice(details.code)) this.notice(message, "session", details); // MARK: wave4 w4-longwork (§38.2)
        else if (!fatal && isAutoModeNotice(details.code)) this.notice(message, "session", details); // MARK: wave4b w4b-auto (§39.5)
        else this.fail(message, fatal, "session", details);
        if (fatal) this.endTurnAbnormally("error");
        return;
      }
      case "closed":
        this.flushSteering(); // MARK: composer (§50.2)
        this.stopMcpPolling();
        this.session = null;
        this.sessionState.open = false;
        this.sessionState.extensionsWaitingOn = null; // MARK: wave3 engine-session (§36.7)
        this.endCapabilitiesStart(); // MARK: wave3 engine-session (§36.5)
        void source.dispose().catch(() => undefined);
        // §30: a message the refused CLI never took goes to the resumed one (restart_session re-sends it).
        if (this.resendAfterRestart === null) this.endTurnAbnormally("session closed");
        this.endPeerState();
        this.onSessionDied(ev.reason);
        return;
    }
  }

  /**
   * §30: a fatal error that says the CLI refused the start. "Session ID … is already in use" (`--session-id` of a
   * conversation it has) is no failure: the chat is marked `cliKnown` and resumed right away (`onSessionDied`), a message
   * the CLI never took is re-sent — no error row. A resume the CLI cannot find / load becomes the new chat's notice. True
   * when handled (nothing is shown now); a second "already in use" for the same chat is shown like any error.
   */
  private onStartRefused(message: string, details: ErrorDetails): boolean {
    const code = details.code === "session_id_in_use" || details.code === "resume_not_found" || details.code === "resume_failed" ? details.code : codeOfStartFailure(message);
    if (code === null) return false;
    const id = this.currentSessionId;
    if (code === "session_id_in_use") {
      if (!id || this.inUseResumed === id) return false;
      this.log("info", `Claude Code already has session ${id} (${details.detail ?? message}); resuming it`);
      const meta = this.sessions?.get(id);
      if (meta) meta.cliKnown = true;
      this.persistSessions();
      if (this.gate.running && !this.turnSawOutput && this.turnSent !== null) this.resendAfterRestart = { ...this.turnSent };
    } else if (!this.sessionStart.resume) {
      return false;
    }
    this.sessionStart.failure = code;
    if (details.detail) this.sessionStart.failureDetail = details.detail;
    return true;
  }

  /** §31: the files one call of the running turn changed (see `turnFiles`). */
  private noteTurnFiles(files: readonly string[], tool: string, toolUseId: string): void {
    let fresh = false;
    for (const file of files) {
      const entry = this.turnFiles.get(file) ?? { path: file, tools: [], count: 0, toolUseIds: [] };
      if (!entry.tools.includes(tool)) entry.tools.push(tool);
      entry.count += 1;
      if (!entry.toolUseIds!.includes(toolUseId)) {
        entry.toolUseIds!.push(toolUseId);
        fresh = true;
      }
      this.turnFiles.set(file, entry);
    }
    // Sweep2 f.1: saved with the review, so a restart before the turn ends still knows these changes are Claude's. Once for
    // all of them: each save copies the whole review, and a command can change thousands of files.
    if (fresh && this.gate.running && !this.turnOpenEdits.has(toolUseId)) this.persistReview();
  }

  /**
   * §50: a call the CLI never ran is no command of the turn, no agent, no change of the to-do list and no edit (its id
   * already left the file's): the tool name goes from the file unless another call of that tool changed it, the file itself
   * when nothing else did.
   */
  private forgetSkippedCall(toolUseId: string): void {
    if (this.chatPlan && forgetPlanCall(this.chatPlan, toolUseId)) this.touch(); // §71.2
    this.turnCommandIds = this.turnCommandIds.filter((id) => id !== toolUseId);
    const file = this.turnEditCalls.get(toolUseId);
    const entry = file !== undefined ? this.turnFiles.get(file) : undefined;
    if (file !== undefined && entry) {
      const ids = entry.toolUseIds ?? [];
      const name = this.toolCalls.get(toolUseId)?.name;
      if (ids.length === 0) this.turnFiles.delete(file);
      else if (!ids.some((id) => this.toolCalls.get(id)?.name === name)) entry.tools = entry.tools.filter((t) => t !== name);
    }
    if (this.agents.forgetSkipped(toolUseId)) this.agentsChanged();
  }

  /**
   * The running turn's attribution when no `turn_end` of the session gives it (`turnFiles`, a restart), named by §12's rule.
   * An edit without a result is no cause: it may still wait on its card, and what changed the file is then the user's save.
   */
  private turnToolFiles(): (ToolFileEntry & { toolUseIds: string[] })[] {
    return [...this.turnFiles.values()].map((f) => {
      const toolUseIds = (f.toolUseIds ?? []).filter((id) => !this.turnOpenEdits.has(id));
      return { ...f, tools: namedTools(f.tools, toolUseIds.map((id) => this.toolCalls.get(id)?.name)), toolUseIds };
    });
  }

  /**
   * Sweep2 f.1: the attribution of the turn not collected yet (running, or ended without its collection: the engine stopping
   * mid-turn) as the review file keeps it (`runningTurn`); nothing once its B is taken.
   */
  private runningTurnFiles(): Pick<PersistedReview, "runningTurn"> {
    if (this.gate.turnStartTree === null || this.gate.turnEndTree !== null || this.turnFiles.size === 0) return {};
    const toolFiles = this.turnToolFiles().filter((f) => f.toolUseIds.length > 0).map((f) => ({ path: f.path, tools: f.tools, toolUseIds: f.toolUseIds }));
    return toolFiles.length > 0 ? { runningTurn: { toolFiles } } : {};
  }

  /** Keeps the newest `MAX_TOOL_CALLS` calls (a review spans a few turns; older ids lose their `why`). */
  private rememberCall(id: string, info: ToolCallInfo): void {
    this.toolCalls.delete(id);
    this.toolCalls.set(id, info);
    while (this.toolCalls.size > MAX_TOOL_CALLS) this.toolCalls.delete(this.toolCalls.keys().next().value!);
  }

  // MARK: wave2 engine-why — §34.6 live changes, §34.8 why, §34.9 test runs

  /** A turn starts: nothing live, no report and no turn files of the last one. */
  private resetTurnWhy(): void {
    this.live.reset();
    this.turnReport = "";
    this.hud.turnFiles = 0;
  }

  /** The turn ended (normally or not): nothing is live any more (the report stays for its collection). */
  private endTurnWhy(): void {
    // What the reuse rules left of the live view's cost (§34.6), for the log of a slow repository.
    if (this.live.snapshotsTaken > 0) this.log("debug", `live_changes took ${this.live.snapshotsTaken} snapshot(s) this turn`);
    this.live.reset();
    this.hud.turnFiles = 0;
  }

  /** §34.9: the live `settings.testCommandPatterns` (strings only). */
  private testCommandPatterns(): string[] {
    const p = this.settings.testCommandPatterns;
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  }

  /** tool_use: the call's turn, order, rationale source / age and subagent type (§34.8); the live tree and the report. */
  private noteCallWhy(ev: Extract<SessionEvent, { type: "tool_use" }>): void {
    const call = this.toolCalls.get(ev.id);
    if (call) {
      call.turn = this.turn;
      call.seq = ++this.callSeq;
      if (ev.rationaleSource !== undefined) call.rationaleSource = ev.rationaleSource;
      if (ev.rationaleAge !== undefined) call.rationaleAge = ev.rationaleAge;
      const type = ev.input.subagent_type;
      if (/^(Agent|Task)$/.test(ev.name) && typeof type === "string" && type) call.subagentType = type;
    }
    if (!this.gate.running) return;
    this.live.onToolUse(ev.id, ev.name);
    // The report is what the main agent says after its last tool call.
    if (ev.parentToolUseId === undefined) this.turnReport = "";
    this.syncTurnFiles();
  }

  /** tool_result: its order and time (§34.9 lastTest); a successful edit inside the repository changed a file. */
  private noteResultWhy(toolUseId: string, isError: boolean): void {
    const call = this.toolCalls.get(toolUseId);
    const cp = this.gate.checkpoint;
    if (call) {
      call.resultSeq = ++this.resultSeq;
      call.resultAt = new Date(this.now()).toISOString();
      const file = this.turnEditCalls.get(toolUseId);
      if (!isError && file !== undefined && cp && toRepoRelative(file, cp.root) !== null) call.fileChanging = true;
    }
    this.live.onToolResult(toolUseId);
    if (this.gate.running) this.syncTurnFiles();
  }

  /** tool_files: the post-Bash snapshot attributed files to the call — it changed files (§34.9). */
  private noteBashFilesWhy(toolUseId: string): void {
    const call = this.toolCalls.get(toolUseId);
    if (call) call.fileChanging = true;
    if (this.gate.running) this.syncTurnFiles();
  }

  /** §34.6 `hud.turnFiles` from the running turn's own attribution (`turnFiles`); a new count goes out with the next state. */
  private syncTurnFiles(): void {
    const cp = this.gate.checkpoint;
    const n = cp ? this.live.turnFileCount(this.turnFiles.values(), cp.root, this.settings.ignorePatterns) : 0;
    if (n === this.hud.turnFiles) return;
    this.hud.turnFiles = n;
    this.touch();
  }

  /** §34.6: the running turn's own start tree — its checkpoint record's (null while that is still being taken), else A. */
  private liveBase(): string | null {
    const rec = this.turnRecord;
    if (rec) return rec.startTree ?? null;
    return this.gate.turnStartTree;
  }

  /** §34.6 `live_changes`: the running turn's changes so far (`running: false`, no files, between turns). */
  private async liveChanges(): Promise<LiveChangesEvent> {
    const cp = this.gate.checkpoint;
    if (!cp) throw new CommandRefused("no_project");
    const idle = () => liveChangesEvent({ running: false, turn: null, base: null, live: null, list: null, reviewPaths: new Set(), now: this.now() });
    if (!this.gate.running) return idle();
    const turn = this.turn;
    const base = this.liveBase();
    const reviewPaths = new Set(this.gate.changedFiles.map((f) => f.path));
    if (base === null) return liveChangesEvent({ running: true, turn, base: null, live: null, list: null, reviewPaths, now: this.now() });
    const ignore = [...this.settings.ignorePatterns];
    const live = await this.live.liveTree(() => cp.snapshot(ignore));
    const list = await this.live.files(liveKey(base, live.tree, ignore), () => liveFileList(cp, base, live.tree, ignore));
    // The turn ended (or another began) while git ran: its changes are the review's now.
    if (!this.gate.running || this.turn !== turn || this.gate.checkpoint !== cp) return idle();
    return liveChangesEvent({ running: true, turn, base, live, list, reviewPaths, now: this.now() });
  }

  /** §34.6 `live_diff {path}`: one file of the latest live tree (one is taken if none) against the turn's start tree. */
  private async liveDiff(path: unknown): Promise<FileDiffEvent> {
    const cp = this.gate.checkpoint;
    if (!cp) throw new CommandRefused("no_project");
    const base = this.gate.running ? this.liveBase() : null;
    if (base === null) throw new CommandRefused("no_live_turn");
    const ignore = [...this.settings.ignorePatterns];
    const live = this.live.latestTree ?? (await this.live.liveTree(() => cp.snapshot(ignore)));
    const list = await this.live.files(liveKey(base, live.tree, ignore), () => liveFileList(cp, base, live.tree, ignore));
    const file = typeof path === "string" ? list.all.find((f) => f.path === path) : undefined;
    if (!file) throw new CommandRefused(`not_a_live_file:${String(path)}`);
    const diff = file.isBinary ? { oldPath: file.oldPath ?? file.path, newPath: file.path, isBinary: true, hunks: [] } : parseUnifiedDiff(await cp.patch(base, live.tree, file.path, file.oldPath));
    const cut = truncateDiff(diff);
    return { type: "file_diff", scope: "live", path: file.path, diff: cut.diff, truncated: cut.truncated, baseTree: base, endTree: live.tree };
  }

  /**
   * `gate.annotateFiles` (§34.7 / §34.8): `generated` / `whitespaceOnly` on every rebuilt list, and `why` — at a
   * collection recomputed for the files the turn changed (its own start tree → B; every file of a fresh turn), kept
   * otherwise (a refresh, a restore, a file a question turn left alone), else computed from the review's calls.
   */
  private async annotateReviewFiles(a: AnnotateArgs): Promise<void> {
    await annotateDetail(a.cp, a.files, a.start, a.end);
    try {
      const previous = new Map(a.previous.map((f) => [f.path, (f as { why?: unknown }).why]));
      // MARK: wave3 check-engine — §37.3: at a collection the gate's own delta of the turn (its start tree → B, the one
      // `changedThisTurn` reads; every file of a fresh turn) says what it changed — no second diff of the same trees.
      const changed: ReadonlySet<string> | null = a.reason === "collect" ? (a.turnPaths ?? new Set(a.files.map((f) => f.path))) : null;
      // A refresh / restore collects no turn: every call the engine remembers (the last turn's too) is an earlier one.
      const ctx = a.reason === "collect" ? { calls: this.toolCalls, turn: this.turn, mainReport: this.turnReport.trim() } : { calls: this.toolCalls, turn: this.turn, mainReport: "", noTurn: true };
      for (const f of a.files as (ChangedFile & { why?: FileWhy })[]) {
        const old = previous.get(f.path);
        if (changed?.has(f.path)) f.why = fileWhy(f, ctx, true);
        else if (isFileWhy(old)) f.why = old;
        else f.why = fileWhy(f, ctx, false);
      }
    } catch (e) {
      this.log("warn", `why: ${errorMessage(e)}`);
    }
  }

  /**
   * The CLI did not initialize within `extensionsInitTimeoutMs` with user settings loaded (§16): a
   * hanging plugin / MCP server / hook must not leave the project without a session. The project's
   * sessions start without user settings from now on (until it is reopened); the running one is
   * restarted — resumed when it had a conversation — and the client gets a banner.
   */
  private onInitTimeout(timeoutMs: number): void {
    // MARK: wave3 engine-session — §36.7: also a start that loads only the local settings (their hooks / MCP servers).
    if (this.extensionsFallback !== null || !(this.ext?.loadUser || this.ext?.loadLocal) || !this.project) return;
    this.extensionsFallback = { reason: "init_timeout", timeoutMs, at: new Date().toISOString() };
    // §36.7: a timeout of a retry falls back for good; any other fallback gets the one automatic retry once idle.
    this.extRetry.auto = this.extRetry.running ? "done" : "pending";
    this.extRetry.running = false;
    const waited = this.waitingOn.current;
    // A message sent while the CLI hung in its initialize handshake never ran: send it again after the restart.
    const resend = this.gate.running && !this.turnSawOutput && this.turnSent !== null;
    this.resendAfterRestart = resend ? { ...this.turnSent! } : null;
    const message =
      `Claude Code did not start within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`} of its last progress with your ${this.ext?.loadUser ? "user" : "local"} settings (plugins, MCP servers, hooks)` +
      `${waited?.name ? ` — it was waiting for ${waited.name}` : ""}; restarted without them.` +
      (resend ? " Your message was sent again." : "");
    this.log("warn", message);
    this.fail(message, false, "session", { code: "extensions_init_timeout" });
    this.emit({ type: "extensions_fallback", reason: "init_timeout", timeoutMs, message, ...(resend ? { resent: true as const } : {}) });
    this.refreshExtensions();
    void this.handle({ type: "restart_session" }); // main lane, after whatever is running there
  }

  /** Plugins seen before (this session or the capabilities cache): resolves bare `disabledPlugins` names. */
  private knownPlugins(): ExtensionPlugin[] {
    const fromState = this.sessionState.extensions?.plugins ?? [];
    const fromCache = (this.cachedCapabilities?.pluginDetails ?? []).map((p): ExtensionPlugin => ({ name: p.name, id: p.id, path: p.path, ...(p.version ? { version: p.version } : {}), enabled: true }));
    return [...fromState, ...fromCache.filter((c) => !fromState.some((p) => p.name === c.name))];
  }

  /** Rebuilds `state.session.extensions` from what the session start applied and what the CLI reported. */
  private refreshExtensions(): void {
    const ext = this.ext;
    const root = this.project?.root ?? this.gate.checkpoint?.root;
    if (!ext || !root) {
      this.sessionState.extensions = null;
      return;
    }
    const caps = this.sessionState.capabilities ?? this.cachedCapabilities;
    // What the CLI reported wins; before that, the cached list (only meaningful when user settings load).
    const expected = ext.loadUser ? (caps?.pluginDetails ?? []).filter((p) => !ext.disabledIds.includes(p.id ?? "")).map((p) => ({ name: p.name, path: p.path, ...(p.version ? { version: p.version } : {}) })) : [];
    const plugins = pluginList(ext.plugins ?? expected, ext.disabledIds, this.knownPlugins());
    const configDir = claudeConfigDir(this.childEnv());
    this.sessionState.extensions = {
      settingSources: ext.loadUser ? ["user", "project"] : ["project"],
      fallback: this.extensionsFallback ? { ...this.extensionsFallback } : null,
      plugins,
      disabledPlugins: [...ext.disabledIds],
      unresolvedDisabledPlugins: [...ext.unresolved],
      userHooksDisabled: ext.hooksDisabled,
      skills: [...(caps?.skills ?? [])],
      slashCommands: [...(caps?.slashCommands ?? [])],
      mcpServers: (ext.mcpServers ?? caps?.mcpServers ?? []).map((m) => ({ ...m })),
      memoryFiles: ext.memoryFiles ? ext.memoryFiles.map((m) => ({ ...m })) : null,
      claudeMd: claudeMdStatus({ configDir, cwd: root, memoryFiles: ext.memoryFiles }),
      hooks: discoverHooks({ configDir, cwd: root, loadUser: ext.loadUser, plugins: plugins.filter((p) => p.enabled), disabled: ext.hooksDisabled }),
    };
    this.applyLocalExtensions(root); // MARK: wave3 engine-session (§36.6)
    this.applyInstructionExtensions(this.project?.path ?? root, configDir); // MARK: wave4d w4d-config (§42.3)
    // MARK: wave5 w5-graph — §43.3: the user's mods (absent when there are none)
    const mods = this.userMods(configDir, plugins.map((p) => p.path).filter((p): p is string => typeof p === "string"));
    if (mods.length > 0) this.sessionState.extensions.mods = mods;
  }

  // MARK: wave5 w5-graph — §43.3

  /** The user's mods: `CLAUDE_CODE_PLUGIN_DIRS` of the session's env (else settings.json's) and `<config>/dev-mods`, ≤ every 10 s. */
  private userMods(configDir: string, loadedPaths: string[]): NonNullable<SessionExtensions["mods"]> {
    const env = this.childEnv();
    const pluginDirs = env.CLAUDE_CODE_PLUGIN_DIRS?.trim() ? env.CLAUDE_CODE_PLUGIN_DIRS : settingsPluginDirs(configDir);
    const key = `${configDir}\0${pluginDirs ?? ""}\0${loadedPaths.join("\0")}`;
    const now = Date.now();
    if (this.modsCache && this.modsCache.key === key && now - this.modsCache.at < 10_000) return this.modsCache.mods.map((m) => ({ ...m }));
    let mods: NonNullable<SessionExtensions["mods"]> = [];
    try {
      mods = listUserMods({ configDir, pluginDirs, loadedPaths });
    } catch (e) {
      this.log("debug", `mods: ${errorMessage(e)}`);
    }
    this.modsCache = { at: now, key, mods };
    return mods.map((m) => ({ ...m }));
  }

  /** graphify: the option's, else `~/.local/bin/graphify`, else PATH (the login shell's); looked for again after a minute. */
  private async graphifyPath(): Promise<string | null> {
    if (this.graphifyOverride !== undefined) return this.graphifyOverride;
    const now = Date.now();
    if (this.graphifyFound && now - this.graphifyFound.at < 60_000) return this.graphifyFound.path;
    const tc = await this.locate().catch(() => null);
    const env = { ...this.childEnv(), ...(tc?.path ? { PATH: tc.path } : {}) };
    const path = await findGraphify({ isWindows: this.platform.isWindows, which: (name) => this.platform.which(name, env) });
    this.graphifyFound = { at: now, path };
    return path;
  }

  // ------------------------------------------------------------------ MARK: wave6 w6-statusline — §44.2

  /** Which `statusLine` runs for the open project (re-read before every run, as the CLI follows its settings files). */
  private statusLineResolution(): StatusLineResolution {
    const configDir = claudeConfigDir(this.childEnv());
    return resolveStatusLine({
      configDir,
      cwd: this.project?.path ?? null,
      // Every managed source the CLI reads (server-managed, MDM, the managed folder), cached; unreadable → nothing runs.
      managed: this.managedPolicyOverride ? this.managedPolicyOverride() : readManagedPolicy({ platform: this.platform.name, configDir }),
      allowedProjectSha: this.settings.allowedProjectStatusLine || null,
      // §36.6: no settings.local.json when this project's local settings are off (the session does not load them either).
      loadLocal: this.ext?.loadLocal ?? this.settings.loadLocalSettings !== false,
      // §16: "my hooks off" is the flag layer's disableAllHooks — which the CLI says turns off the status line too.
      disableAllHooks: this.settings.disableUserHooks === true,
    });
  }

  /** What the status line's stdin says about this chat (null without a project or chat: nothing runs). */
  private statusLineSnapshot(): Omit<StatusLineSnapshot, "outputStyle"> | null {
    const project = this.project;
    const sessionId = this.currentSessionId ?? this.sessionState.sessionId;
    if (!project || !sessionId) return null;
    const cwd = project.path;
    const transcriptPath = statusTranscriptPath(cwd, sessionId, this.childEnv());
    const live = this.session?.statusUsage;
    let usage = live?.usage ?? null;
    let apiModel = live?.model ?? null;
    if (!usage) {
      // A chat the engine resumed: the CLI's line reads the conversation it loaded; so does this one.
      const fromTranscript = lastTranscriptUsage(transcriptPath);
      if (fromTranscript) {
        usage = fromTranscript.usage;
        apiModel ??= fromTranscript.model;
      }
    }
    const models = this.models ?? STATIC_MODELS;
    const id = this.statusModelId(models, apiModel);
    return {
      sessionId,
      sessionName: this.sessionStartName,
      transcriptPath,
      cwd,
      projectDir: cwd,
      gitWorktree: gitWorktreeName(project.root),
      repo: repoOfRemote(project.remoteURL),
      model: { id, displayName: id ? modelDisplayName(id, models) : "" },
      version: /\d+\.\d+\.\d+/.exec(this.sessionState.cli?.version ?? this.toolchain.claudeVersion ?? "")?.[0] ?? "",
      costUsd: this.hud.sessionCostUSD,
      durationMs: this.sessionStartedAt === null ? 0 : this.now() - this.sessionStartedAt,
      apiDurationMs: live?.apiDurationMs ?? 0,
      linesAdded: this.chatLines.added,
      linesRemoved: this.chatLines.removed,
      usage,
      contextWindowSize: this.hud.contextWindow ?? this.contextWindows.get(id) ?? (/\[1m\]$/i.test(id) ? 1_000_000 : 200_000),
      effort: id && modelTakesEffort(id, models) ? this.effectiveEffort() ?? "high" : null,
      thinkingEnabled: this.currentThinking() || (id !== "" && thinkingAlwaysOn(id)), // §70.4
      fastMode: false,
      rateLimits: this.rateLimits,
      nowMs: this.now(),
    };
  }

  /** `model.id`: the model the next answer comes from — the live / chosen one resolved, else the last answer's, else the CLI's. */
  private statusModelId(models: readonly ModelOption[], apiModel: string | null): string {
    const session = this.session;
    const chosen = session && this.liveModels.has(session) ? this.liveModels.get(session)! : this.effectiveModel();
    const resolved = chosen ? models.find((m) => m.value === chosen)?.resolvedModel ?? chosen : null;
    if (resolved && /^claude-/i.test(resolved)) return resolved;
    return apiModel ?? this.sessionState.model ?? resolved ?? "";
  }

  /** `<gitdir>/reviewgate/capabilities.json`, behind the persist chain (best effort). */
  private persistCapabilities(capabilities: NonNullable<EngineSlices["session"]["capabilities"]>): void {
    const dir = this.projectGitDir;
    if (!dir) return;
    this.persistChain = this.persistChain
      .then(() => saveCapabilities(dir, capabilities))
      .catch((e) => this.log("warn", `persist capabilities: ${errorMessage(e)}`));
    // MARK: wave3 engine-session — §36.5: also the repository's copy, which a worktree without its own replays.
    const common = this.projectCommonDir;
    if (common && !samePath(common, dir)) {
      this.persistChain = this.persistChain
        .then(() => saveCapabilities(common, capabilities))
        .catch((e) => this.log("warn", `persist capabilities (common): ${errorMessage(e)}`));
    }
  }

  // MARK: wave3 engine-session

  /** §36.5: `capabilities.state` — never null while a session starts (the cache, else empty lists). */
  private setCapabilitiesState(state: "starting" | "ready"): void {
    const caps = this.sessionState.capabilities;
    if (caps?.state === state) return;
    this.sessionState.capabilities = { ...(caps ?? emptyCapabilities()), state };
  }

  /** §36.5: a start that ended without initialize (it failed, the CLI died, the session was stopped) is not "starting" any more. */
  private endCapabilitiesStart(): void {
    const caps = this.sessionState.capabilities;
    if (caps?.state !== "starting") return;
    const { state: _state, ...rest } = caps;
    this.sessionState.capabilities = rest;
  }

  /**
   * §36.7: the CLI answered initialize — a start with user settings joins the repository's history (the adaptive limit);
   * the waiting-on line goes; a `retry_extensions` restart succeeded (the fallback episode is over).
   */
  private noteStartAnswered(): void {
    const clock = this.startClock;
    this.startClock = null;
    this.waitingOn.reset();
    this.sessionState.extensionsWaitingOn = null;
    if (this.extRetry.running) {
      this.extRetry.running = false;
      this.extRetry.auto = "none";
      this.log("info", "the session started with the user's extensions again");
    }
    if (!clock?.loadUser) return;
    this.startHistory = noteStartDuration(this.startHistory, Date.now() - clock.at);
    const dir = this.projectCommonDir;
    if (!dir) return;
    const history = [...this.startHistory];
    this.persistChain = this.persistChain.then(() => saveStartHistory(dir, history)).catch((e) => this.log("warn", `persist start history: ${errorMessage(e)}`));
  }

  /**
   * §36.7 `retry_extensions`: after an init-timeout fallback, the session restarts with the user's extensions (resumed, as
   * `restart_session`); a timeout of that start falls back again (no automatic retry after it).
   */
  private async retryExtensions(): Promise<void> {
    if (!this.project || this.gitInit !== null) throw new CommandRefused("no_session");
    if (this.extensionsFallback === null) throw new CommandRefused("extensions_on");
    if (this.sessionState.starting || this.gate.running || this.gate.collecting || this.gate.reverting || this.session?.isTurnActive || this.externalTurn !== null) {
      throw new CommandRefused("session_busy");
    }
    this.cancelExtensionsRetry();
    this.extensionsFallback = null;
    this.extRetry.running = true;
    this.extRetry.auto = "done";
    this.log("info", "retrying the session start with the user's extensions");
    try {
      await this.restartSession(true);
    } finally {
      // The restart could not even begin (no session start happened): the fallback stays the truth.
      if (!this.session && this.extRetry.running && this.extensionsFallback === null && !this.sessionState.starting) this.extRetry.running = false;
    }
  }

  /**
   * §36.8: the version the session's CLI reports (`claude --version` at the start, then `system/init`): `session.cli`, and the
   * app-wide record — a version other than the last one seen sends the `cli_version_changed` notice once (a chat row).
   */
  private noteCliVersionOf(version: string | null): void {
    if (!version || this.sessionState.cli?.version === version) return;
    const { change, previous } = noteCliVersion(this.dataDir, version);
    this.sessionState.cli = cliInfo(version, previous, this.cliVersionsDir, verifiedCliVersions(this.dataDir));
    if (change) {
      const message = `Claude Code changed from ${change.from ?? "an unknown version"} to ${change.to} (${change.verified ? "verified" : "not verified yet"}).`;
      this.log("info", message);
      this.notice(message, "session", { code: "cli_version_changed", cli: { ...change } });
    }
    this.touch();
  }

  /** §36.8 `cli_versions`: the installed versions (by name), newest first; never refused. */
  private cliVersions(): CliVersionsEvent {
    return {
      type: "cli_versions",
      versions: listCliVersions(this.cliVersionsDir, verifiedCliVersions(this.dataDir)),
      current: this.sessionState.cli?.version ?? parseCliVersion(this.toolchain.claudeVersion),
      pinnedPath: this.settings.claudePath?.trim() || null,
    };
  }

  /**
   * §36.9 `cli_sessions` (lane `query`): the user's other Claude processes in this repository's worktrees (the registry,
   * only read; this engine's own CLIs left out) and the terminal / IDE conversations of the repository that can be resumed
   * here (without the running ones and the chats this window already has).
   */
  private async cliSessions(): Promise<CliSessionsEvent> {
    const cp = this.gate.checkpoint;
    if (!this.project || !cp || this.gitInit !== null) throw new CommandRefused("no_project");
    const worktrees = await listWorktrees(cp.root).catch((e) => {
      this.log("warn", `cli_sessions: worktree list: ${errorMessage(e)}`);
      return [] as GitWorktree[];
    });
    const roots = worktrees.filter((w) => !w.bare).map((w) => w.path);
    if (!roots.some((r) => samePath(r, cp.root))) roots.push(cp.root);
    const own = this.session?.pid;
    const mine = this.ownCliPids(); // r2-chats-cards M33: a parked CLI is this window's too (§9.1)
    const running = await runningCliSessions({
      configDir: claudeConfigDir(this.childEnv()),
      worktreeRoots: roots,
      currentRoot: cp.root,
      selfPid: process.pid,
      ...(mine ? { excludePids: mine } : {}),
    });
    const exclude = new Set<string>([...running.flatMap((r) => (r.sessionId ? [r.sessionId] : [])), ...(this.sessions?.list().map((m) => m.id) ?? [])]);
    const resumable = await resumableCliSessions({ mainRoot: roots[0] ?? cp.root, exclude, list: this.listCliSessionsFn });
    // MARK: wave4d w4d-peers — §42.2: how the user's other sessions see this window (its CLI's registry entry).
    const self = own !== undefined ? await selfPeer({ configDir: claudeConfigDir(this.childEnv()), pid: own }) : null;
    return { type: "cli_sessions", running, resumable, ...(self ? { self } : {}) };
  }

  /**
   * §36.9 `cli_session_import`: a new chat of this window that resumes a terminal conversation (`imported`, `cliKnown`),
   * made current like `session_open` with an empty transcript (the conversation stays in the CLI's file). From then on
   * everything goes through the gate: the next send's snapshot A takes what the terminal changed as the baseline.
   */
  private async cliSessionImport(sessionId: unknown): Promise<void> {
    this.guardSessionSwitch();
    if (typeof sessionId !== "string" || !CLI_SESSION_ID_RE.test(sessionId)) throw new CommandRefused("unknown_session");
    if (this.sessions!.get(sessionId)) throw new CommandRefused(`unknown_session:${sessionId}`);
    if (await registryHasSession({ configDir: claudeConfigDir(this.childEnv()), sessionId })) throw new CommandRefused(`cli_session_running:${sessionId}`);
    const found = (await this.cliSessions()).resumable.find((s) => s.sessionId === sessionId);
    if (!found) throw new CommandRefused(`unknown_session:${sessionId}`);
    this.guardSessionSwitch(); // nothing started while the lists were read
    const idx = this.sessions!;
    const meta = idx.create(sessionId);
    meta.title = sessionTitle(found.title);
    meta.cliKnown = true;
    meta.imported = { at: new Date().toISOString(), cwd: found.cwd };
    this.log("info", `importing the CLI conversation ${sessionId} as a new chat`);
    await this.switchSession(meta, true);
  }

  // ------------------------------------------------------------------ MARK: wave4b w4b-follow — §39.4 following Claude into another worktree

  /** A turn, a start, a collection / revert, an open card or a turn the CLI runs on its own: the chat is working. */
  private chatBusy(): boolean {
    return this.gate.running || this.gate.collecting || this.gate.reverting || this.sessionState.starting
      || this.sessionState.pendingPermissions.length > 0 || this.externalTurn !== null;
  }

  /** As for a chat switch (r2-chats-cards M31): only a failed collection holds the chat — its retry belongs here. */
  private guardMoveReview(): void {
    if (this.gate.collectError !== null) throw new CommandRefused("collect_failed");
  }

  /** Stops the running turn (an open card is denied with it) and waits until it ended and its changes were collected. */
  private async settleForMove(): Promise<void> {
    if (this.gate.running && this.session) await this.interruptTurn(false);
    if (this.gate.running) this.endTurnAbnormally("chat moved");
    // The stopped turn's changes are collected here first (a big worktree takes a while; every git call is capped).
    const deadline = Date.now() + Math.max(this.interruptWaitMs, CHAT_MOVE_COLLECT_WAIT_MS);
    while ((this.gate.collecting || this.gate.reverting || this.sessionState.starting) && Date.now() < deadline && !this.closed) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (this.gate.collecting || this.gate.reverting || this.sessionState.starting) throw new CommandRefused("session_busy");
  }

  /**
   * `chat_move {path, interrupt?, followUp?}`: hands the current chat to another worktree of this repository. Its CLI is
   * stopped and has exited first (two processes on one conversation would corrupt it); then its meta and rows go to the
   * target's `incoming/` (taken by that worktree's engine on `open_project` / `chat_receive`), this window keeps the chat
   * as a record (`movedTo`) and `chat_moved` tells the client to open the target's window. The review stays here.
   */
  private async chatMove(path: unknown, interrupt: boolean, followUp: unknown): Promise<void> {
    const ts = this.terminal; // MARK: terminal-chat — §57.12: the app ends its PTY; the engine waits for that
    if (ts) return this.terminalChatMove(ts, path, interrupt, followUp);
    const project = this.project;
    const cp = this.gate.checkpoint;
    const idx = this.sessions;
    const dir = this.projectGitDir;
    const chatId = this.currentSessionId;
    if (!project || !cp || this.gitInit !== null || !idx || !dir || !chatId) throw new CommandRefused("no_project");
    const meta = idx.get(chatId);
    if (!meta) throw new CommandRefused("no_project");
    // A record has no conversation of its own here (the CLI lost it, or it moved already).
    if (meta.movedTo !== undefined || meta.resumeFailed === true || this.recordOnlyNext !== null) throw new CommandRefused("chat_is_record");
    const target = moveTarget(path, cp.root, await listWorktrees(cp.root));
    if ("refused" in target) throw new CommandRefused(await moveRefusal(target.refused, path, cp.root));
    const targetGitDir = await resolveGitDir(target.root).catch(() => null);
    if (!targetGitDir) throw new CommandRefused("not_a_worktree");
    this.guardMoveReview();
    let interrupted = false;
    if (this.chatBusy()) {
      if (!interrupt) throw new CommandRefused("session_busy");
      interrupted = this.gate.running || this.externalTurn !== null;
      this.cancelAutoRestart();
      await this.settleForMove();
      this.guardMoveReview();
    }
    const pid = this.session?.pid ?? null;
    this.cancelAutoRestart();
    await this.stopSideQueries();
    await this.stopSession();
    if (pid !== null && !(await waitForExit(pid, CHAT_MOVE_EXIT_WAIT_MS))) {
      this.log("warn", `chat_move: claude (pid ${pid}) has not exited; the chat stays here`);
      await this.startSession(project.path, meta.id);
      throw new CommandRefused("cli_still_running");
    }
    await this.persistChain.catch(() => undefined); // the rows and the index are on disk before they are copied
    const at = new Date().toISOString();
    const from = { path: project.root, name: basename(project.root), at };
    const baseline: ChatMoveBaseline = this.createdWorktrees.get(meta.id)?.has(canonicalPath(target.root)) ? "head" : "disk";
    const { movedFrom: _was, movedTo: _never, ...rest } = meta;
    const handoff: ChatHandoff = {
      version: 1,
      meta: { ...structuredClone(rest), ...(this.isResumable(meta) ? { cliKnown: true as const } : {}), movedFrom: from },
      from,
      to: target.root,
      baseline,
      followUp: interrupted && typeof followUp === "string" && followUp.trim() ? followUp.trim() : null,
      permissionMode: this.userMode(), // MARK: wave6 w6-terminal — §44.1: never Claude's own plan mode
      at,
    };
    try {
      await writeHandoff(targetGitDir, handoff, sessionTranscriptPath(dir, meta.id));
    } catch (e) {
      this.log("warn", `chat_move: the handoff could not be written (${errorMessage(e)}); the chat stays here`);
      await this.startSession(project.path, meta.id);
      throw e;
    }
    meta.movedTo = { path: target.root, name: target.name, at };
    this.persistSessions();
    this.log("info", `chat ${meta.id} moved to ${target.root} (review from ${baseline}${interrupted ? ", turn stopped" : ""})`);
    // This window keeps the chat as a record: a fresh CLI under its next chat's id for whatever comes next.
    this.sessionState = this.freshSessionState(); // MARK: wave6 w6-terminal — §44.1 (the user's mode; was: the same mode)
    this.sessionState.rememberedAllows = [...this.rememberedAllows];
    this.applyCachedCapabilities();
    this.hud = initialHud();
    this.chatLines = { added: 0, removed: 0 }; // MARK: wave6 w6-statusline (§44.2)
    this.contextWarned = false;
    this.agents.reset();
    this.budgetUsage = { ...ZERO_USAGE };
    this.autoRestartsThisTurn = 0;
    this.approvedPlan = null;
    this.emit({ type: "chat_moved", sessionId: meta.id, path: target.root, name: target.name, baseline, interrupted });
    this.touch();
    await this.startSession(project.path, null, this.recordOnlyId());
  }

  /** §57.12: the mode that decides whether a worktree move is followed at once — a terminal chat's is its TUI's. */
  private chatPermissionMode(): PermissionMode {
    return this.terminal?.permissionMode ?? this.sessionState.permissionMode;
  }

  /** §57.12: the current chat can move between worktrees (a terminal chat only for a client that ends its PTY for it). */
  private canMoveChat(): boolean {
    return this.terminal === null || this.terminalFeature("worktreeMove");
  }

  private elsewhereOf(target: { root: string; name: string }, toolName: TerminalElsewhere["toolName"]): TerminalElsewhere {
    return { path: target.root, name: target.name, toolName, canMove: this.canMoveChat() };
  }

  /**
   * §57.12: the terminal's TUI works in `path` now (EnterWorktree, a `cd`): another worktree of this repository is offered as
   * a move (`terminal.elsewhere`); this window's own folder, or anything else, clears the offer. A `cd` never moves the chat.
   */
  private async noteTerminalElsewhere(ts: TerminalSession, path: string | null, toolName: TerminalElsewhere["toolName"]): Promise<void> {
    const cp = this.gate.checkpoint;
    if (!cp || !path) return;
    let target: ReturnType<typeof moveTarget> = { refused: "path_not_found" };
    try {
      target = moveTarget(path, cp.root, await listWorktrees(cp.root));
    } catch (e) {
      this.log("debug", `terminal: worktree list: ${errorMessage(e)}`);
    }
    if (this.closed || this.session !== ts) return;
    ts.setElsewhere("refused" in target ? null : this.elsewhereOf(target, toolName));
  }

  /**
   * §57.12 `chat_move` of a terminal chat: refused as a chat's is (`chat_is_record`, the target's, `collect_failed`,
   * `session_busy` without `interrupt`). The chat is marked `moving` (its hooks fail closed), the app ends its PTY (that ends
   * an open turn: collected and reviewed here), the engine waits for the exit (`cli_still_running` after
   * CHAT_MOVE_EXIT_WAIT_MS: the chat stays), then hands the chat over as a chat move does — kind, `cliSessionId` and
   * `cliKnown` with it, and the follow-up as `terminalFollowUp` (never typed). This window keeps it as a terminal record.
   */
  private async terminalChatMove(ts: TerminalSession, path: unknown, interrupt: boolean, followUp: unknown): Promise<void> {
    const project = this.project;
    const cp = this.gate.checkpoint;
    const idx = this.sessions;
    const dir = this.projectGitDir;
    const chatId = this.currentSessionId;
    if (!project || !cp || this.gitInit !== null || !idx || !dir || !chatId) throw new CommandRefused("no_project");
    if (!this.terminalFeature("worktreeMove")) throw new CommandRefused("terminal_chat:chat_move", { code: "terminal_chat" });
    const meta = idx.get(chatId);
    if (!meta) throw new CommandRefused("no_project");
    if (meta.movedTo !== undefined || meta.continuedIn !== undefined || meta.resumeFailed === true) throw new CommandRefused(`chat_is_record:${meta.id}`, { code: "chat_is_record" });
    const target = moveTarget(path, cp.root, await listWorktrees(cp.root));
    if ("refused" in target) throw new CommandRefused(await moveRefusal(target.refused, path, cp.root));
    const targetGitDir = await resolveGitDir(target.root).catch(() => null);
    if (!targetGitDir) throw new CommandRefused("not_a_worktree");
    this.guardMoveReview();
    if (this.gate.collecting || this.gate.reverting) await this.settleForMove();
    const interrupted = ts.isTurnActive || this.gate.running;
    if (interrupted && !interrupt) throw new CommandRefused("session_busy");
    this.cancelAutoRestart();
    // The app sees `moving`, ends the PTY (no restart) and sends terminal_exited; the pid's exit is enough here (that
    // command waits behind this one on the main lane).
    ts.beginMove({ path: target.root, name: target.name });
    this.touch();
    const pid = ts.pid;
    const exited = !ts.state.running || (await Promise.race([
      ts.waitExit(CHAT_MOVE_EXIT_WAIT_MS),
      pid !== undefined ? waitForExit(pid, CHAT_MOVE_EXIT_WAIT_MS) : new Promise<boolean>(() => undefined),
    ]));
    if (!exited || this.session !== ts) {
      ts.endMove();
      this.touch();
      this.log("warn", `chat_move: the terminal of chat ${meta.id} has not ended; the chat stays here`);
      throw new CommandRefused("cli_still_running");
    }
    if (ts.state.running) ts.ptyExited(); // its open turn ends: collected (and reviewed) here
    await this.settleForMove();
    this.guardMoveReview();
    await this.stopSideQueries();
    await this.stopSession();
    await this.persistChain.catch(() => undefined);
    const at = new Date().toISOString();
    const from = { path: project.root, name: basename(project.root), at };
    const baseline: ChatMoveBaseline = this.createdWorktrees.get(meta.id)?.has(canonicalPath(target.root)) ? "head" : "disk";
    const { movedFrom: _was, movedTo: _never, ...rest } = meta;
    const handoff: ChatHandoff = {
      version: 1,
      meta: { ...structuredClone(rest), ...(this.isResumable(meta) || meta.cliSessionId !== undefined ? { cliKnown: true as const } : {}), movedFrom: from },
      from,
      to: target.root,
      baseline,
      followUp: null,
      terminalFollowUp: interrupted && typeof followUp === "string" && followUp.trim() ? followUp.trim() : null,
      permissionMode: this.userMode(),
      at,
    };
    try {
      await writeHandoff(targetGitDir, handoff, sessionTranscriptPath(dir, meta.id));
    } catch (e) {
      this.log("warn", `chat_move: the handoff could not be written (${errorMessage(e)}); the chat stays here`);
      await this.startSession(project.path, meta.id);
      throw e;
    }
    meta.movedTo = { path: target.root, name: target.name, at };
    this.persistSessions();
    this.log("info", `terminal chat ${meta.id} moved to ${target.root} (review from ${baseline}${interrupted ? ", turn stopped" : ""})`);
    this.sessionState = this.freshSessionState();
    this.sessionState.rememberedAllows = [...this.rememberedAllows];
    this.applyCachedCapabilities();
    this.hud = initialHud();
    this.chatLines = { added: 0, removed: 0 };
    this.contextWarned = false;
    this.agents.reset();
    this.budgetUsage = { ...ZERO_USAGE };
    this.autoRestartsThisTurn = 0;
    this.approvedPlan = null;
    this.emit({ type: "chat_moved", sessionId: meta.id, path: target.root, name: target.name, baseline, interrupted });
    this.touch();
    // A terminal record: its session waits for hooks as any terminal chat's, but terminal_spec refuses it (chat_is_record).
    await this.startSession(project.path, null, this.recordOnlyId());
  }

  /** `chat_receive`: the chats handed to this worktree become its own; the newest is opened (resumed) like `session_open`. */
  private async chatReceive(): Promise<void> {
    const dir = this.projectGitDir;
    if (!this.project || !this.sessions || !dir || this.gitInit !== null) throw new CommandRefused("no_project");
    this.guardSessionSwitch();
    const meta = await this.takeIncoming(this.sessions, dir);
    if (!meta) throw new CommandRefused("nothing_to_receive");
    await this.switchSession(meta, this.isResumable(meta));
    await this.applyReceivedBaseline();
    this.afterReceived();
  }

  /** Takes every chat waiting in `<gitdir>/reviewgate/incoming/` into the index (rows moved in); returns the newest (null: none). */
  private async takeIncoming(idx: SessionIndex, dir: string): Promise<SessionMeta | null> {
    const incoming = await readIncoming(dir).catch((e: unknown) => {
      this.log("warn", `incoming chats: ${errorMessage(e)}`);
      return [];
    });
    let last: { meta: SessionMeta; handoff: ChatHandoff } | null = null;
    for (const chat of incoming) {
      const { movedTo: _gone, ...rest } = chat.handoff.meta;
      const meta = idx.adopt({ ...rest, movedFrom: chat.handoff.from }, chat.rowsPath);
      dropIncoming(chat);
      if (!meta) continue;
      // MARK: wave4b w4b-side — §40.3: the chat's side threads come along from the source worktree (its record keeps them);
      // copied once the chat is in this index, so the open's prune of chat-less side files cannot take them.
      await resolveGitDir(chat.handoff.from.path)
        .then((from) => copySideThreads(from, dir, meta.id))
        .catch((e: unknown) => this.log("warn", `incoming chat ${meta.id}: side threads: ${errorMessage(e)}`));
      last = { meta, handoff: chat.handoff };
      this.log("info", `chat ${meta.id} moved in from ${chat.handoff.from.path}`);
    }
    if (!last) return null;
    await idx.save();
    this.receivedMove = last;
    // §11: the permission mode follows the chat ('세션 동안 허용' does not: §33.7, this worktree's own).
    if (last.handoff.permissionMode) this.restoreMode(last.handoff.permissionMode);
    return last.meta;
  }

  /**
   * The moved chat created this worktree (`baseline: "head"`): the first review starts at HEAD's commit tree, so what it did
   * here before the move (copied files, edits) is in it — as files changed outside the app's turns (`external`). A worktree
   * that already has a review, or a HEAD that cannot be read, starts from the disk as it is (`disk`), like every other.
   */
  private async applyReceivedBaseline(): Promise<void> {
    const got = this.receivedMove;
    const cp = this.gate.checkpoint;
    if (!got || !cp || got.handoff.baseline !== "head") return;
    if (this.gate.changedFiles.length > 0 || this.gate.turnStartTree !== null || this.gate.running) {
      got.handoff.baseline = "disk";
      return;
    }
    const startRef = turnRefs(this.gate.refNs).start;
    try {
      const head = (await runGit(cp.root, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], { allowFailure: true })).text.trim();
      if (!/^[0-9a-f]{40,64}$/.test(head)) {
        got.handoff.baseline = "disk";
        return;
      }
      await cp.pinRef(startRef, head);
      const saved: PersistedReview = {
        version: 1, turnStartTree: head, turnEndTree: null, changedFiles: [], reviewNotes: [], acceptedPatchHashes: {}, acceptedPaths: [],
        rejectedPaths: [], lastReviewSummary: null, isRequestingChanges: false, isAnsweringReview: false, lastUserText: got.meta.lastUserText,
        sessionId: got.meta.id, savedAt: new Date().toISOString(),
      };
      if (await this.gate.restore(saved)) {
        this.gate.restored = false; // not a review brought back from an earlier run
        this.log("info", `moved chat: the review starts at HEAD (${this.gate.changedFiles.length} file(s) changed before the move)`);
      } else {
        await cp.pinRef(startRef, null);
      }
    } catch (e) {
      this.log("warn", `moved chat: the review could not start at HEAD (${errorMessage(e)})`);
      got.handoff.baseline = "disk";
      await cp.pinRef(startRef, null).catch(() => undefined);
    }
    this.touch();
  }

  /** Says in the moved chat where it came from (after its rows) and sends the follow-up once — a normal send, through the gate. */
  private afterReceived(): void {
    const got = this.receivedMove;
    this.receivedMove = null;
    if (!got) return;
    const head = got.handoff.baseline === "head";
    const from = got.handoff.from.path;
    this.notice(
      head
        ? `This chat moved here from ${from}. It is reviewed from here on, with what it changed here before the move.`
        : `This chat moved here from ${from}. It is reviewed from here on; changes made here before the move are not in the review.`,
      "session",
      { code: head ? "chat_moved_in" : "chat_moved_in_disk", path: from, sessionId: got.meta.id },
    );
    this.touch();
    // §57.12: a terminal chat's follow-up is never sent or typed — its first prompt here carries it.
    if (got.meta.kind === "terminal") {
      const ts = this.terminal;
      if (ts && ts.chatId === got.meta.id) ts.setFirstPromptContext(got.handoff.terminalFollowUp ?? null);
      return;
    }
    const text = got.handoff.followUp;
    if (text) void this.handle({ type: "send", text });
  }

  /**
   * §33.4: a scope notice as the clients get it — once per turn and kind; a command's changes in another worktree / nested
   * repository: a row per call that changed something there, naming only the files no row of this turn named yet. What
   * already ran outside the review is a chat row (no `state.lastError`, never a stopped queue); a blocked call keeps its
   * banner ("open a workbench").
   */
  private scopeNotice(ev: Extract<SessionEvent, { type: "scope_notice" }>): void {
    const key = `${ev.code}|${ev.toolName}|${ev.path ?? ""}|${ev.branch ?? ""}`;
    let files = ev.files;
    if (files) {
      files = files.filter((f) => !this.scopeNoticed.has(`${key}|${f}`));
      if (files.length === 0) return;
      for (const f of files) this.scopeNoticed.add(`${key}|${f}`);
    } else {
      if (this.scopeNoticed.has(key)) return;
      this.scopeNoticed.add(key);
    }
    const { type: _type, toolUseId: _id, reasonCode: _why, files: _files, worktreesBefore: _before, ...rest } = ev;
    const notice = { ...rest, ...(files ? { files } : {}) };
    this.log("warn", `${ev.code}: ${ev.toolName}${ev.path ? ` ${ev.path}` : ""}${files ? ` (${files.length} files)` : ""}`);
    if (ev.code === "worktree_outside_review") this.notice(scopeNoticeMessage(notice), "session", notice);
    else this.fail(scopeNoticeMessage(notice), false, "session", notice);
  }

  /**
   * §39.5: a worktree command the CLI ran in auto mode had no card, so `noteWorktreeBeforeCommand` never read the worktrees;
   * the hook did, before it ran. `path` was a worktree already when one of those holds it (`moveTarget` against them).
   */
  private noteWorktreesBefore(toolUseId: string, path: string | null, before: readonly GitWorktree[]): void {
    const cp = this.gate.checkpoint;
    if (!cp || this.worktreeBeforeCommand.has(toolUseId)) return;
    const was = path !== null && !("refused" in moveTarget(path, cp.root, before));
    this.worktreeBeforeCommand.set(toolUseId, Promise.resolve({ was, roots: before.map((w) => canonicalPath(w.path)) }));
  }

  /** A worktree command's card: whether its path is a worktree already, read now (before the command can run). */
  private noteWorktreeBeforeCommand(request: PermissionRequest): void {
    const cp = this.gate.checkpoint;
    const path = request.reason?.code === "worktree_command" ? request.reason.path : undefined;
    if (!cp || !path || !request.toolUseId) return;
    this.worktreeBeforeCommand.set(
      request.toolUseId,
      listWorktrees(cp.root).then(
        (list) => ({ was: !("refused" in moveTarget(path, cp.root, list)), roots: list.map((w) => canonicalPath(w.path)) }),
        () => ({ was: false, roots: [] }),
      ),
    );
  }

  /**
   * A worktree command of this chat ran: when its path is now a worktree of this repository, the chat created it (its move
   * there reviews from HEAD). A card answered "허용하고 따라가기" moves the chat there now (the running turn is stopped).
   * Resolves with the root of the worktree it created (listed in `state.workbenches` by then), null for none.
   */
  private async afterWorktreeCommand(path: string | null, toolUseId: string | null): Promise<string | null> {
    const cp = this.gate.checkpoint;
    const chat = this.currentSessionId;
    const follow = toolUseId ? this.followAfterTool.get(toolUseId) : undefined;
    if (toolUseId) this.followAfterTool.delete(toolUseId);
    let where = path ?? follow?.path ?? null;
    const beforeP = toolUseId ? this.worktreeBeforeCommand.get(toolUseId) : undefined;
    if (toolUseId) this.worktreeBeforeCommand.delete(toolUseId);
    if (!cp || !chat) return null;
    const before = beforeP ? await beforeP : undefined;
    let isWorktree = false;
    let made: string | null = null;
    let refusal = "not_a_worktree";
    try {
      const list = await listWorktrees(cp.root);
      let target = where ? moveTarget(where, cp.root, list) : ({ refused: "path_not_found" } as const);
      // The command's words did not name the worktree it made (`"$WT"`, `$(…)`, a script): the one that appeared is it.
      if ("refused" in target && before) {
        const known = new Set(before.roots);
        const added = list.filter((w) => !w.bare && !w.prunable && w.path && !known.has(canonicalPath(w.path)));
        if (added.length === 1) {
          this.log("info", `worktree command: ${where ?? "(no path)"} is no worktree; the one it added is ${added[0]!.path}`);
          where = added[0]!.path;
          target = moveTarget(where, cp.root, list);
        }
      }
      if ("refused" in target) refusal = await moveRefusal(target.refused, where, cp.root);
      else {
        isWorktree = true;
        // A worktree that was there before the card (`git worktree add` refused, hidden by `| tail`) was not created by it:
        // the user's own changes there must not land in the review (its move reviews from the disk).
        if (before?.was && path !== null && samePath(canonicalPath(where!), canonicalPath(path))) this.log("info", `worktree command: ${target.root} was a worktree already (its review starts from the disk)`);
        else {
          let roots = this.createdWorktrees.get(chat);
          if (!roots) this.createdWorktrees.set(chat, (roots = new Set()));
          roots.add(canonicalPath(target.root));
          made = target.root;
        }
      }
    } catch (e) {
      this.log("warn", `worktree check: ${errorMessage(e)}`);
    }
    if (!follow) {
      // Not followed: list the new worktree now (not at the turn's end), so the warning offers "이 채팅을 거기로 옮기기" at once.
      if (isWorktree && !this.closed) {
        await this.refreshWorkbenches(false);
        this.touch();
      }
      return made;
    }
    const failed = (code: string) =>
      this.fail(`This chat could not move to ${where ?? "the new worktree"} (${code}); it stays here.`, false, "session", { code: "chat_move_failed", ...(where ? { path: where } : {}), detail: code });
    if (!isWorktree || !where) {
      failed(refusal);
      return null;
    }
    const to = where;
    // On the main lane like a client's command; a refusal is said in the chat instead of a reply nobody waits for.
    const run = this.lanes.main.then(() => (this.closed ? undefined : this.chatMove(to, true, follow.followUp)));
    this.lanes.main = run.catch((e: unknown) => {
      if (!this.closed) failed(errorMessage(e));
    });
    return made;
  }

  /** M05b — §39.4: what is sent once the engine moved the chat by itself (`settings.chatMoveFollowUp`, `{name}` filled in). */
  private chatMoveFollowUp(path: string | null): string {
    const own = typeof this.settings.chatMoveFollowUp === "string" && this.settings.chatMoveFollowUp.trim() ? this.settings.chatMoveFollowUp.trim() : null;
    const name = path ? basename(path) || path : "";
    return (own ?? "The working folder moved to {name}. Please continue what you were doing.").replaceAll("{name}", name);
  }

  /**
   * M05b — §39.4: ExitWorktree took the CLI back to `path` (its `originalCwd`). When that is another worktree of this
   * repository (the chat followed Claude into this one), the chat follows it back — at once in auto mode (the running turn
   * stops, its review stays here, the follow-up goes there), else the row offers the move. Nothing when it is this window's own
   * folder. A worktree it goes back to is no worktree it made: that window reviews from the disk as it is.
   */
  private afterWorktreeExit(path: string | null, toolUseId: string | null): void {
    const cp = this.gate.checkpoint;
    if (!cp || !path) return;
    const ts = this.terminal;
    void listWorktrees(cp.root)
      .then((list) => {
        const target = moveTarget(path, cp.root, list);
        if (ts && !this.closed) ts.setElsewhere("refused" in target ? null : this.elsewhereOf(target, "ExitWorktree")); // §57.12
        if ("refused" in target || this.closed) return;
        if (this.chatPermissionMode() !== "auto" || !this.canMoveChat()) {
          this.scopeNotice({ type: "scope_notice", code: "worktree_outside_review", toolName: "ExitWorktree", ...(toolUseId ? { toolUseId } : {}), path: target.root });
          return;
        }
        const followUp = this.chatMoveFollowUp(target.root);
        const run = this.lanes.main.then(() => (this.closed ? undefined : this.chatMove(target.root, true, followUp)));
        this.lanes.main = run.catch((e: unknown) => {
          if (this.closed) return;
          const code = errorMessage(e);
          this.fail(`This chat could not move back to ${target.root} (${code}); it stays here.`, false, "session", { code: "chat_move_failed", path: target.root, detail: code });
        });
      })
      .catch((e: unknown) => this.log("warn", `worktree exit: ${errorMessage(e)}`));
  }

  /** §36.7: idle = a ready session, no turn / start / collection / revert, no open card, no turn the CLI runs on its own. */
  private extensionsRetryIdle(): boolean {
    const s = this.session;
    return this.extensionsFallback !== null && this.project !== null && s !== null && this.sessionState.open && !this.sessionState.starting
      && (this.sessionStart.ready === true || this.sessionStart.gotInfo) && !this.gate.running && !this.gate.collecting && !this.gate.reverting
      && !s.isTurnActive && this.sessionState.pendingPermissions.length === 0 && this.externalTurn === null
      && (this.settings.loadUserSettings !== false || this.settings.loadLocalSettings !== false);
  }

  /** §36.7: after a fallback, the first time the session is idle (for `extensionsAutoRetryMs`), the engine retries once. */
  private maybeAutoRetryExtensions(): void {
    if (this.extRetry.auto !== "pending" || this.extRetry.timer || this.extensionsAutoRetryMs <= 0 || !this.extensionsRetryIdle()) return;
    this.extRetry.timer = setTimeout(() => {
      this.extRetry.timer = null;
      if (this.closed || this.extRetry.auto !== "pending") return;
      if (!this.extensionsRetryIdle()) return; // busy again: the next idle snapshot schedules it anew
      this.log("info", "extensions fallback: retrying with the user's extensions once, now that the session is idle");
      void this.handle({ type: "retry_extensions" });
    }, this.extensionsAutoRetryMs);
    this.extRetry.timer.unref?.();
  }

  private cancelExtensionsRetry(): void {
    if (this.extRetry.timer) clearTimeout(this.extRetry.timer);
    this.extRetry.timer = null;
  }

  /**
   * §36.6: `extensions.settingSources` with "local" when the local settings load (their hooks listed with the project's),
   * else `notApplied` — what `.claude/settings.local.json` and the local-scope MCP servers hold that this session leaves out.
   */
  private applyLocalExtensions(root: string): void {
    const ext = this.ext;
    const out = this.sessionState.extensions;
    if (!ext || !out) return;
    const loadLocal = ext.loadLocal === true;
    out.settingSources = settingSourcesOf(ext.loadUser, loadLocal);
    if (loadLocal) {
      out.hooks = [...out.hooks, ...localHookSources(root, ext.hooksDisabled)];
      out.notApplied = null;
    } else {
      out.notApplied = notAppliedLocalSettings({ root, projectPath: this.project?.path ?? root, env: this.childEnv() });
    }
  }

  /** §58.1: the question the current chat's last finished reply ends with (kept on its `SessionMeta`). */
  private currentReplyQuestion(): string | null {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    return meta?.lastReplyQuestion ?? null;
  }

  /** §58.1: sets (or clears) the current chat's question; persisted with the chat when it changed. */
  private setReplyQuestion(question: string | null): void {
    const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
    if (!meta || (meta.lastReplyQuestion ?? null) === question) return;
    if (question) meta.lastReplyQuestion = question;
    else delete meta.lastReplyQuestion;
    this.persistSessions();
  }

  /** Stores the assistant text of the turn as one transcript row (`unprompted` when the CLI ran the turn on its own, §18). */
  private flushTurnText(): void {
    const text = this.turnText.trim();
    const unprompted = this.turnTextUnprompted;
    this.turnText = "";
    this.turnTextUnprompted = false;
    if (text) this.record({ kind: "assistant_text", text, ...(unprompted ? { unprompted: true as const } : {}) });
  }

  /** `<gitdir>/reviewgate-session.json` keeps the session id for `resume` on the next open / restart (+ the sessions index). */
  private rememberSession(sessionId: string): void {
    this.adoptReportedSessionId(sessionId);
    // §30: the CLI now has a record of it — from here on the chat is resumed, whatever its turn count says.
    const meta = this.sessions?.get(sessionId);
    if (meta && meta.cliKnown !== true) meta.cliKnown = true;
    this.persistSessions();
  }

  /** Fatal session error / session gone while a turn was running: close the turn and collect what is on disk. */
  private endTurnAbnormally(stopReason: string): void {
    const wasRunning = this.gate.running;
    this.gate.running = false;
    if (wasRunning) {
      this.setReplyQuestion(this.autoTurnQuestion); // §58.1: a broken reply asks nothing; an unanswered one stands
      this.autoTurnQuestion = null;
    }
    this.endTurnWhy();
    this.setPendingPermissions([]);
    this.settlePeerTurn();
    this.hud.turnStartedAt = null;
    this.agents.endTurn();
    this.setIdle();
    this.touch();
    if (wasRunning) {
      // The turn's last chain entry is unknown: the next turn cannot be rewound to (nor a side question fork at it).
      this.lastForkPoint = null;
      this.flushTurnText();
      this.noteTurnEnd(null);
      // No toolFiles from the session: the turn's own tool events attribute its files (§31).
      void this.finishTurn(this.turnToolFiles(), stopReason, null);
    }
  }

  private setIdle(): void {
    this.hud.activity = { kind: "idle" };
    this.agentsChanged(false);
  }

  /**
   * Mirrors the tracker into the HUD (`agents`, `subagentDepth`) and schedules a snapshot: at once for
   * lifecycle changes, at most every `AGENT_PROGRESS_MS` for progress (the trailing update is never lost).
   */
  private agentsChanged(progress = false): void {
    this.hud.agents = this.agents.list as AgentNode[];
    this.hud.subagentDepth = this.agents.foregroundRunning;
    // MARK: wave3 engine-agents — §36.4: the main turn blocked on foreground subagents; null between turns.
    this.hud.waitingOnAgents = this.gate.running ? this.agents.waitingOn() : null;
    // MARK: wave4b w4b-agents — §39.3: finished agents of this chat's earlier turns.
    this.hud.agentHistory = this.agents.history as AgentNode[];
    // MARK: wave7 w7-state — §45.2: nothing the snapshot shows changed (every idle activity lands here): no snapshot.
    const key = JSON.stringify([this.hud.agents, this.hud.subagentDepth, this.hud.waitingOnAgents, this.hud.agentHistory]);
    if (key === this.agentsKey) return;
    this.agentsKey = key;
    const wait = progress ? this.lastAgentEmit + AGENT_PROGRESS_MS - Date.now() : 0;
    if (wait <= 0) {
      if (this.agentTimer) {
        clearTimeout(this.agentTimer);
        this.agentTimer = null;
      }
      this.lastAgentEmit = Date.now();
      this.touchChurn(); // MARK: wave7 w7-state (§45.2): a subagent's step is HUD churn
    } else if (!this.agentTimer) {
      this.agentTimer = setTimeout(() => {
        this.agentTimer = null;
        this.lastAgentEmit = Date.now();
        this.touchChurn();
      }, wait);
      this.agentTimer.unref?.();
    }
  }

  /** Repo-relative path for `AgentNode.files` when inside the open repository, else the absolute path. */
  private repoRelative(abs: string): string {
    const root = this.gate.checkpoint?.root;
    if (!root) return abs;
    return toRepoRelative(abs, root) ?? abs;
  }

  // MARK: wave3 engine-agents
  /** §36.1 `agent_report`: from memory, else from the current chat's transcript rows (also after a restart). */
  private agentReport(toolUseId: string): AgentReportEvent {
    if (typeof toolUseId !== "string" || !toolUseId) throw new CommandRefused("unknown_agent");
    const found = this.agents.report(toolUseId) ?? agentReportFromRows(toolUseId, this.transcript?.tail(Number.MAX_SAFE_INTEGER) ?? []);
    if (typeof found === "string") throw new CommandRefused(found);
    return found;
  }

  // ------------------------------------------------------------------ §52 background work

  /** `task_stop {taskId}`: `Query.stopTask` for a live background task (its `task_notification` says `stopped`). */
  private async taskStop(taskId: unknown): Promise<void> {
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (typeof taskId !== "string" || !(this.sessionState.backgroundTasks ?? []).some((t) => t.taskId === taskId)) throw new CommandRefused("task_unknown");
    if (!session.stopTask) throw new CommandRefused("task_stop_failed:this Claude session cannot stop a task", { code: "task_stop_failed" });
    // §52.2: a subagent stopped from the list is stopped by the user, as with its own ■ (`stop_agent`): its result says so.
    const agent = this.agents.callOfTask(taskId);
    if (agent) this.agents.requestStop(agent);
    try {
      await withTimeout(session.stopTask(taskId), STOP_AGENT_TIMEOUT_MS, "stopTask");
    } catch (e) {
      if (agent && this.agents.node(agent)?.stoppedBy !== "user") this.agents.cancelStop(agent);
      throw new CommandRefused(`task_stop_failed:${firstLineOf(errorMessage(e))}`, { code: "task_stop_failed" });
    }
    if (agent && this.agents.confirmStop(agent)) this.agentsChanged();
    this.log("info", `task_stop: background task ${taskId} stopped`);
  }

  /** `task_background {toolUseId?}`: Ctrl+B — the running call (all foreground tasks without an id) goes on in the background. */
  private async taskBackground(toolUseId: unknown): Promise<TaskBackgroundEvent> {
    const session = this.session;
    if (!session) throw new CommandRefused("no_session");
    if (!session.backgroundTasks || session.backgroundWorkOn === false) throw new CommandRefused("background_off");
    const id = typeof toolUseId === "string" && toolUseId ? toolUseId : undefined;
    let moved: boolean;
    try {
      moved = await withTimeout(session.backgroundTasks(id), STOP_AGENT_TIMEOUT_MS, "backgroundTasks");
    } catch (e) {
      throw new CommandRefused(`task_background_failed:${firstLineOf(errorMessage(e))}`, { code: "task_background_failed" });
    }
    this.log("info", `task_background${id ? ` ${id}` : ""}: ${moved ? "moved" : "nothing to move"}`);
    return { type: "task_background", moved };
  }

  /** `task_output {taskId}`: the last 64 KiB of the file the CLI named for that task (only that file is read). */
  private async taskOutput(taskId: unknown): Promise<TaskOutputEvent> {
    const session = this.session;
    if (typeof taskId !== "string" || !taskId || !session) throw new CommandRefused("task_unknown");
    const path = session.taskOutputFile?.(taskId) ?? null;
    if (!path) throw new CommandRefused(session.taskOutputFile ? "no_output" : "task_unknown");
    let tail: { text: string; truncated: boolean };
    try {
      tail = await readTail(path);
    } catch (e) {
      throw new CommandRefused(`no_output:${firstLineOf(errorMessage(e))}`, { code: "no_output" });
    }
    return { type: "task_output", taskId, text: tail.text, truncated: tail.truncated, running: session.isTaskLive?.(taskId) === true };
  }

  /** The session's live background tasks: each named with the transcript turn of the call that started it. */
  private onBackgroundTasks(tasks: BackgroundTask[]): void {
    const turnOf = (id: string | null) => (id === null ? null : this.toolCalls.get(id)?.turn ?? null);
    const before = this.sessionState.backgroundTasks ?? [];
    this.sessionState.backgroundTasks = tasks.map((t) => ({ ...t, turn: t.turn ?? before.find((b) => b.taskId === t.taskId)?.turn ?? turnOf(t.toolUseId) }));
    // §52.1: work in the background while no turn of ours runs reaches the next review (A is kept).
    if (tasks.length > 0 && !this.gate.running) this.bgCarry = true;
    this.touch();
  }

  /** §52.1: whether the next turn keeps A (consumed: the turn's own collection sets it again while tasks still run). */
  private takeBgCarry(): boolean {
    const carry = this.bgCarry || (this.sessionState.backgroundTasks ?? []).length > 0;
    this.bgCarry = false;
    return carry;
  }

  /**
   * §52.1: the CLI started a turn itself. Its events wait (`adoptQueue`) while the engine takes it as `peer_accept` takes a
   * peer message (§29): the collection in flight first, then A (kept with a standing review or work in the background),
   * the turn's start and its `auto_turn` row — then the session lets its calls run. When the gate cannot take it, §18
   * applies as before (its changes are denied).
   */
  private onAutoTurnStart(source: ClaudeSessionLike, ev: Extract<SessionEvent, { type: "auto_turn_start" }>): void {
    this.adoptQueue = [];
    // Clients hold their messages meanwhile (`gate_closed:external_turn`), as for any turn that is not ours.
    this.externalTurn = { commandUuid: ev.commandUuid ?? null, since: new Date().toISOString(), peer: null };
    this.touch();
    void this.adoptAutoTurn(source, ev);
  }

  private async adoptAutoTurn(source: ClaudeSessionLike, ev: Extract<SessionEvent, { type: "auto_turn_start" }>): Promise<void> {
    let ok = false;
    let busy = false;
    let tree: string | undefined;
    // §57.4: a terminal chat's write tool waits 55 s in its session (the hook gives up at 60 s): the engine answers first.
    const deadline = Date.now() + (source instanceof TerminalSession ? Math.min(this.autoTurnWaitMs, TERMINAL_AUTO_TURN_WAIT_MS) : this.autoTurnWaitMs);
    try {
      if (this.collection) await this.collection.catch(() => undefined);
      // MARK: r2-peers — §52.1: a collection that failed holds the turn too (its calls wait) while its automatic retry is
      // still to run (M30, §3), within the same bound. With no retry left the turn takes the failed one in (`prepareAnswer`).
      while ((this.gate.collecting || this.gate.reverting || this.collectRetryPending()) && this.session === source && Date.now() < deadline) await pause(50);
      if (this.session !== source || this.closed) return;
      busy = this.gate.collecting || this.gate.reverting || this.collectRetryPending();
      if (this.gate.running || this.turnPreparing > 0) {
        // A send slipped in before the input closed (running, or still preparing its turn; or a request_changes /
        // peer_accept): the CLI's turn joins it — and the session waits for that message too. A send still preparing (a
        // slow rediff) is waited for up to the turn's own bound; then its message, a short while.
        while (this.turnPreparing > 0 && this.session === source && Date.now() < deadline) await pause(20);
        const joinBy = Math.min(deadline, Date.now() + AUTO_TURN_JOIN_MS);
        while (this.gate.running && this.turnSent === null && this.session === source && Date.now() < joinBy) await pause(20);
        if (this.session !== source || this.closed) return;
        if (this.gate.running || this.turnPreparing > 0) {
          this.log("info", "a turn Claude started joins the turn of a message sent meanwhile");
          ok = this.gate.running;
          // Joined, the turn is ours: no turn that is not ours holds the input any more (left set, nothing would clear
          // it in a terminal chat — every later prompt was blocked as "still has a turn running").
          this.externalTurn = null;
          return;
        }
        // The send was refused (its preparation or snapshot A failed): nothing runs to join, so the turn is taken itself.
        this.log("info", "a turn Claude started: the message sent meanwhile was refused, so the turn is taken itself");
      }
      // Its own `externalTurn` is no reason to refuse it: that one keeps the input closed until the turn runs, so a send
      // arriving while A is taken is refused (`gate_closed:external_turn`) instead of starting a second turn over it.
      const slices = this.slices();
      const own = { ...slices, session: { ...slices.session, externalTurn: null } };
      if (!this.gate.checkpoint || !canSend(own)) {
        this.log("warn", `a turn Claude started cannot be reviewed now (${this.closedReason(own)}): its changes are denied`);
        return;
      }
      await this.followHeadMove();
      await this.gate.prepareAnswer(this.takeBgCarry());
      const keptA = this.gate.keepsTurnStart;
      this.gate.running = true;
      this.externalTurn = null;
      try {
        tree = await this.gate.snapshotStart();
      } catch (e) {
        this.gate.abortTurn();
        tree = undefined;
        this.log("warn", `a turn Claude started: snapshot A failed (${errorMessage(e)}); its changes are denied`);
        return;
      }
      const skippedAtStart = this.gate.snapshotSkipped;
      const info: AutoTurnInfo = { trigger: ev.trigger, ...(ev.task ? { task: { ...ev.task } } : {}), ...(ev.wakeupSource ? { wakeupSource: ev.wakeupSource } : {}) };
      const display = autoTurnPrompt(info);
      this.sessionState.pendingPlan = null;
      this.proposedPlanKeys.clear();
      // Nothing of ours goes out: the review summary waits for the user's next real message.
      this.gate.beginSend(display, true);
      await this.adoptRecordOnly();
      const meta = this.currentSessionId ? this.sessions?.get(this.currentSessionId) : undefined;
      if (meta) {
        meta.updatedAt = new Date().toISOString();
        this.persistSessions();
      }
      const unanswered = this.currentReplyQuestion();
      this.beginTurn(display, {}, true);
      // §58.1: the user did not answer — the question stands through this turn unless it asks anew.
      this.autoTurnQuestion = unanswered;
      this.setReplyQuestion(unanswered);
      this.gate.snapshotSkipped = skippedAtStart;
      this.record({ kind: "auto_turn", ...info });
      this.emit({ type: "auto_turn", turn: this.turn, ...info });
      // §31 / §32: a review turn — HEAD, settings.local.json and nested HEADs are compared at its end too.
      await this.noteTurnStartState();
      await this.startRecord(keptA ? null : tree);
      this.gate.noteTurnStart(this.turnRecord?.startTree ?? null); // §34.1: "this turn" starts here
      this.turnSent = null;
      ok = true;
      this.log("info", `turn ${this.turn}: Claude started it itself (${ev.trigger}); reviewed like any other`);
    } catch (e) {
      this.log("warn", `a turn Claude started could not be taken: ${errorMessage(e)}`);
      if (this.gate.running && !ok) {
        this.gate.abortTurn();
        this.dropRecord();
        this.hud.turnStartedAt = null;
        this.setIdle();
      }
    } finally {
      if (!ok) this.externalTurn = null;
      if (this.session === source) source.autoTurnReady?.(ok, ok && tree !== undefined ? this.turnHookTree(tree) : undefined, !ok && busy);
      this.drainAdoptQueue();
      this.touch();
    }
  }

  /** The events held while a turn Claude started was being taken, in order (one may start the next such turn: it holds the rest). */
  private drainAdoptQueue(): void {
    const queued = this.adoptQueue;
    this.adoptQueue = null;
    for (const { source, ev } of queued ?? []) this.onSessionEvent(source, ev);
  }

  private endBackgroundState(): void {
    this.sessionState.backgroundTasks = [];
    const queued = this.adoptQueue;
    this.adoptQueue = null;
    if (queued && queued.length > 0) this.log("debug", `dropped ${queued.length} session event(s) of a turn being taken when the session ended`);
  }

  /** §36.2 `stop_agent`: `query.stopTask` for that one subagent; the main turn and the other agents go on. */
  private async stopAgent(toolUseId: string): Promise<void> {
    const target = typeof toolUseId === "string" && toolUseId ? this.agents.stopTarget(toolUseId) : "unknown_agent";
    if (typeof target === "string") throw new CommandRefused(target);
    const session = this.session;
    if (!session?.stopTask) throw new CommandRefused("not_supported: this Claude session cannot stop one task");
    this.agents.requestStop(toolUseId);
    try {
      await withTimeout(session.stopTask(target.taskId), STOP_AGENT_TIMEOUT_MS, "stopTask");
    } catch (e) {
      // The CLI may have stopped it all the same (its notification arrived first).
      if (this.agents.node(toolUseId)?.stoppedBy === "user") return;
      this.agents.cancelStop(toolUseId);
      throw new CommandRefused(`${this.agents.stopTarget(toolUseId) === "not_running" ? "not_running" : "not_supported"}: ${errorMessage(e)}`);
    }
    this.log("info", `stop_agent: ${toolUseId} (task ${target.taskId}) stopped`);
    if (this.agents.confirmStop(toolUseId)) this.agentsChanged();
  }

  private applyActivity(kind: ActivityKind, toolName?: string, detail?: string): void {
    const h = this.hud;
    switch (kind) {
      case "tool_start":
        h.activity = { kind: "tool", toolName: toolName ?? "?", ...(detail !== undefined ? { detail } : {}) };
        break;
      case "tool_end":
        h.activity = h.subagentDepth > 0 ? { kind: "subagent" } : { kind: "working" };
        break;
      case "subagent_start":
        h.activity = { kind: "subagent", ...(toolName !== undefined ? { toolName } : {}), ...(detail !== undefined ? { detail } : {}) };
        break;
      case "subagent_end":
        h.activity = h.subagentDepth > 0 ? { kind: "subagent" } : { kind: "working" };
        break;
      case "thinking":
        h.activity = { kind: "thinking", ...(detail !== undefined ? { detail } : {}) };
        break;
      case "idle":
        this.setIdle();
        break;
    }
  }

  // ------------------------------------------------------------------ emission

  private slices(): EngineSlices {
    return {
      seq: this.seq,
      project: this.project,
      gitInit: this.gitInit,
      session: {
        ...this.sessionState,
        prePlanMode: this.prePlanModeNow(), // MARK: wave6 w6-terminal (§44.1)
        effort: this.effectiveEffort(),
        selectedModel: this.effectiveModel(),
        availableModels: (this.models ?? STATIC_MODELS).map((m) => ({ ...m, ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}) })),
        checkpoints: checkpointViews(this.checkpoints.records, { conversationLost: this.openChatIsRecord() }),
        ready: this.sessionState.open && !this.sessionState.starting && (this.sessionStart.ready === true || this.sessionStart.gotInfo),
        peerInbound: this.peerMode(),
        peerInbox: [...this.peerInbox.values()].map((m) => ({ ...m })),
        steering: this.steering.map(({ id, text, mentions }) => ({ id, text, ...(mentions ? { mentions: [...mentions] } : {}) })), // MARK: composer (§50.2)
        externalTurn: this.externalTurn ? { ...this.externalTurn, peer: this.externalTurn.peer ? { ...this.externalTurn.peer } : null } : null,
        backgroundTasks: (this.sessionState.backgroundTasks ?? []).map((t) => ({ ...t })), // §52
        peerTurn: this.peerTurn ? { messageIds: [...this.peerTurn.messageIds], fromNames: [...this.peerTurn.fromNames] } : null,
        ...this.planSourceSlice(), // MARK: wave4d w4d-plan (§42.1)
        ...(this.terminal ? { terminal: this.terminal.state } : {}), // MARK: terminal-chat (§57)
        addedDirs: this.currentAddedDirs(), // §67.1
        shell: this.shellRun ? { ...this.shellRun.info } : null, // §67.2
        shellPending: this.shellPending.length,
        thinking: this.thinkingSlice(), // §70.4
        todos: this.currentSessionId ? checklistOf(this.chatPlanMemory()) : [], // §71.2
        outputStyle: (this.session ? this.outputStyleOf.get(this.session)?.current : undefined) ?? null, // §72.2
        lastReplyQuestion: this.currentReplyQuestion(), // §58.1: the chat's own, persisted with it
      },
      toolchain: this.toolchain,
      gate: this.gate,
      budget: this.settings.budget,
      budgetUsage: this.budgetUsage,
      reviewFirst: this.reviewFirstSlice(), // §64
      hud: {
        ...this.hud,
        ...this.shownActivity(), // §50
        ...(this.rateLimits.length > 0 ? { rateLimits: this.rateLimits.map((w) => ({ ...w })) } : {}), // MARK: wave4 w4-longwork (§38.2)
        sessionTotals: { // §71.1: the terminal's /usage Session block
          startedAt: this.sessionStartedAt,
          apiDurationMs: this.session?.statusUsage?.apiDurationMs ?? 0,
          linesAdded: this.chatLines.added,
          linesRemoved: this.chatLines.removed,
        },
      },
      branches: this.branches,
      sync: { ...this.syncFlags, autoFetch: this.settings.autoFetch !== false }, // MARK: git-sync (§68)
      pr: this.pr,
      lastError: this.lastError,
      workbenches: this.workbenches,
      lockConflict: this.lockConflict,
      commit: this.commitSlice,
      sessions: {
        list: this.sessions?.list() ?? [], currentId: this.currentSessionId, openTabIds: this.openTabIds,
        // §57.10: absent when none.
        ...(this.backgroundTerminals.size > 0 ? { backgroundTerminals: [...this.backgroundTerminals.values()].map((t) => {
          const st = t.state;
          return { chatId: t.chatId, running: st.running, hooksSeen: st.hooksSeen, waiting: st.waiting };
        }) } : {}),
      },
      storage: { saveFailed: this.saveHealth.view, disk: this.disk ? { ...this.disk } : null }, // MARK: wave4b w4b-bigturn (§39.1)
      autoAcceptRules: this.autoAcceptRules, // MARK: wave4c w4c-trust (§41.2)
      ...(this.project && this.symbolIndex ? { nav: { index: this.symbolIndex.state, ...(this.lsp?.state ? { lsp: this.lsp.state } : {}) } } : {}), // MARK: ide-nav (§65); lsp (§73.2)
      ...(this.project ? { files: { treeVersion: this.treeVersion } } : {}), // MARK: file-tree (§84)
      ...(this.project ? { buildCheck: this.buildCheck.stateFor(this.project.root) } : {}), // MARK: build-check (§85.3)
      ...(this.project ? { lint: this.lint.stateFor(this.project.root) } : {}), // MARK: lint (§85.9)
      guideMissing: this.guide.missing(), // MARK: guide (§79.1)
    };
  }

  /** Schedules one `state` emission on the next macrotask (bursts coalesce). */
  private touch(): void {
    if (this.stateTimer || this.closed) return;
    this.stateTimer = setImmediate(() => {
      this.stateTimer = null;
      this.emitState();
    });
  }

  /**
   * MARK: wave7 w7-state — §45.2: a HUD-only change (the activity line, a subagent's step, the usage windows): a snapshot
   * at once when none carried churn in the last `STATE_CHURN_GAP_MS`, else one at the end of that window. Any other
   * snapshot before then carries it as well.
   */
  private touchChurn(): void {
    if (this.closed || this.churnTimer) return;
    const wait = this.lastChurnAt + STATE_CHURN_GAP_MS - Date.now();
    if (wait <= 0) {
      this.lastChurnAt = Date.now();
      this.touch();
      return;
    }
    this.churnTimer = setTimeout(() => {
      this.churnTimer = null;
      this.lastChurnAt = Date.now();
      this.touch();
    }, wait);
    this.churnTimer.unref?.();
  }

  private emitState(): void {
    if (this.closed) return;
    if (this.churnTimer) {
      // MARK: wave7 w7-state (§45.2): this snapshot carries the churn that waited; the window starts again from here.
      clearTimeout(this.churnTimer);
      this.churnTimer = null;
      this.lastChurnAt = Date.now();
    }
    this.seq += 1;
    this.lastState = buildState({ ...this.slices(), seq: this.seq });
    this.emit({ type: "state", state: this.lastState });
    this.maybeAutoAcceptPeers(this.lastState);
    this.maybeAutoRetryExtensions(); // MARK: wave3 engine-session (§36.7)
  }

  // ---------------------------------------------------------------- MARK: wave5 w5-brain — §43.2 the sub-brain

  /** The memory folder for the open project (the CLI's loaded MEMORY.md first); a different folder starts a new baseline. */
  private refreshBrainDir(): void {
    const path = this.project?.path;
    if (!path) return;
    const env = this.childEnv();
    this.subBrain.setDir(autoMemoryDir({ projectPath: path, configDir: claudeConfigDir(env), env, cliMemoryFiles: this.ext?.memoryFiles ?? null }));
  }

  /** Who makes a tool call: the main agent, or the subagent whose Agent / Task call it runs under. */
  private brainCaller(parentToolUseId: string | undefined): BrainCaller {
    if (parentToolUseId === undefined) return { by: "main" };
    const node = this.agents.list.find((n) => n.toolUseId === parentToolUseId);
    return node ? { by: "agent", agentType: node.type } : { by: "agent" };
  }

  /** `brain {watch?}`: reads the folder now; `watch` starts / stops the 4 s re-read that sends each change. */
  private async brainSnapshot(watch: boolean | undefined): Promise<BrainEvent> {
    if (!this.project) {
      this.subBrain.setWatching(false);
      return this.subBrain.snapshot();
    }
    this.refreshBrainDir();
    if (watch !== false) await this.subBrain.scan();
    if (typeof watch === "boolean") this.subBrain.setWatching(watch);
    return this.subBrain.snapshot();
  }

  /** `brain_read {name}`: one memory's text, read only. */
  private async brainRead(name: string): Promise<BrainMemoryEvent> {
    if (!this.project) throw new CommandRefused("no_project");
    this.refreshBrainDir();
    if (!this.subBrain.hasBaseline) await this.subBrain.scan();
    return this.subBrain.read(name);
  }

  private emit(ev: EngineEvent): void {
    if (this.closed) return;
    // MARK: wave3 engine-agents — §36.1: restores stay small; `agent_report` reads the kept reports from the rows.
    if (ev.type === "transcript_restore") ev = withoutReports(ev);
    for (const l of [...this.listeners]) {
      try {
        l(ev);
      } catch (e) {
        this.logFn("error", `listener threw: ${errorMessage(e)}`);
      }
    }
  }

  private reply(id: string | undefined, ev: ReplyEvent): void {
    const p = id !== undefined ? this.pending.get(id) : undefined;
    if (p && id !== undefined) {
      this.pending.delete(id);
      if (ev.type === "result" && !ev.ok) p.reject(new Error(ev.error));
      else p.resolve(ev);
      // §57.17: an in-process `terminal_spec` (the Electron main asked) goes to its caller only — its hook token and argv
      // never reach the listeners, which forward events to the renderer.
      if (ev.type === "terminal_spec") return;
    }
    this.emit(ev);
  }

  /** Emits `error`; `extra.code` (and its detail fields) let clients localize it (docs/PROTOCOL.md §19.6). */
  private fail(message: string, fatal: boolean, scope: ErrorScope, extra: ErrorDetails = {}): void {
    this.lastError = message;
    this.failCount += 1;
    this.recordError(message, fatal, scope, extra);
    this.emit({ type: "error", message, fatal, scope, ...extra });
    this.touch();
  }

  /** §30: a non-fatal `error` that informs about something already handled (`resume_not_found`): no `state.lastError`. */
  private notice(message: string, scope: ErrorScope, extra: ErrorDetails): void {
    this.recordError(message, false, scope, extra);
    this.emit({ type: "error", message, fatal: false, scope, ...extra });
  }

  /**
   * §30 (audit robustness-03): what the user saw stays in the chat's transcript; PR-browser errors are not the chat's. Never
   * into a git dir that is gone (a git failure's usual cause): the transcript store would create `.git/reviewgate/` anew.
   */
  private recordError(message: string, fatal: boolean, scope: ErrorScope, extra: ErrorDetails): void {
    if (scope === "pr" || (this.projectGitDir && !existsSync(this.projectGitDir))) return;
    // MARK: wave2 check-engine — §35.3: the row keeps the details its banner needs (tool / folder / branch, exit, chat, …).
    this.record(errorRow(message, fatal, scope, extra));
  }

  private log(level: LogLevel, message: string): void {
    this.logFn(level, message);
    this.emit({ type: "log", level, message });
  }
}

/** Records kept in memory per chat (the file keeps the same number). */
const MAX_CHECKPOINT_RECORDS_KEPT = 60;
/** MARK: r1-git — §46: files a `git_stashed` row names (the rest as "(+N)"). */
const STASHED_SHOWN = 10;
/** M32 (§34.2): a row's paths, the first `STASHED_SHOWN` of them and "(+N)". */
const shownPaths = (paths: readonly string[]): string =>
  paths.slice(0, STASHED_SHOWN).join(", ") + (paths.length > STASHED_SHOWN ? ` (+${paths.length - STASHED_SHOWN})` : "");

/** M32 (§34.2): what Claude is told, into the running turn, when the user rejects its change while it works. */
export function rejectSteerText(paths: readonly string[]): string {
  const these = paths.length === 1 ? "this file" : "these files";
  return `[Review gate] The user rejected your changes to ${paths.join(", ")}. They will be reverted on disk when this turn ends — do not build on them, and do not edit ${these} again unless the user asks.`;
}
/** MARK: r1-git — the same commit and branch. */
const sameHead = (a: HeadInfo, b: HeadInfo): boolean => a.sha === b.sha && a.branch === b.branch;
/** MARK: wave4b w4b-follow — §39.4: how long `chat_move` waits for the stopped CLI's process to be gone before it gives up. */
const CHAT_MOVE_EXIT_WAIT_MS = 5000;
/** MARK: wave4b w4b-follow — §39.4: how long `chat_move` waits for the stopped turn's collection. */
const CHAT_MOVE_COLLECT_WAIT_MS = 120_000;

/** `git ls-files --cached --others --exclude-standard` (repo-relative, POSIX) for `list_files` (§23). */
async function listRepoFiles(cp: GitCheckpoint): Promise<string[]> {
  const out = await cp.git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  return out.stdout.toString("utf8").split("\0").filter(Boolean);
}

/**
 * §65.9: the git-ignored files for `list_files {includeIgnored}` — `git ls-files --others --ignored --exclude-standard
 * --directory` (ignored folders as one entry each), the folders walked within `walkIgnored`'s caps; git and the walk share
 * `IGNORED_LIST_BUDGET_MS` (a git that takes it all fails, and `FileIndex` answers without ignored files).
 */
async function listIgnoredFiles(cp: GitCheckpoint): Promise<string[]> {
  const deadline = Date.now() + IGNORED_LIST_BUDGET_MS;
  const out = await cp.git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], { timeoutMs: IGNORED_LIST_BUDGET_MS });
  return walkIgnored(cp.root, out.stdout.toString("utf8").split("\0").filter(Boolean), deadline - Date.now());
}

/** MARK: file-tree — §84: the folder tree's files (`parseTreeListing`): one `git ls-files`, tagged (`-t`) and with modes (`--stage`). */
async function listTreeFiles(cp: GitCheckpoint): Promise<string[]> {
  const out = await cp.git(["ls-files", "--cached", "--others", "--exclude-standard", "--deleted", "-t", "--stage", "-z"], { timeoutMs: LIST_DIR_GIT_TIMEOUT_MS });
  return parseTreeListing(out.stdout.toString("utf8"));
}

/** §82: a directory with nothing in it (git makes a worktree in one); false for a file, a missing path or one it cannot read. */
function isEmptyDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory() && readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

/** §59: the folder a hidden repository is kept for — its real path, native form (as git's toplevel would name it). */
function shadowFolder(path: string): string {
  return toNativeAbs(realpathLenient(path));
}

function emptyWorkbenches(): EngineSlices["workbenches"] {
  return { list: [], current: "", managedRoot: "" };
}

/** Session events that prove the CLI took the turn's message (no init-timeout resend after one of them). */
const TURN_OUTPUT_EVENTS = new Set<SessionEvent["type"]>(["session_info", "text_delta", "tool_use", "tool_result", "permission_request", "budget_event", "plan_exit", "agent_signal", "turn_end"]);

/** §29: the CLI's `crossSessionInbound` for a peer mode. */
function peerFlag(mode: PeerInboundMode): "hold" | "refuse" {
  return mode === "off" ? "refuse" : "hold";
}

// MARK: wave6 w6-statusline — §44.2
/** Commands after which the status line's stdin may say something else (it runs 300 ms after the last change). */
const STATUS_LINE_COMMANDS: ReadonlySet<EngineCommand["type"]> = new Set<EngineCommand["type"]>([
  "open_project", "switch_project", "close_project", "restart_session", "session_new", "session_open", "send", "set_model",
  "set_permission_mode", "plan_response", "rewind", "compact", "chat_move", "chat_receive", "cli_session_import",
  "session_continue_terminal",
]);

/** MARK: wave7 w7-state — §45.2: two HUD activity lines say the same. */
function sameActivity(a: HudActivity, b: HudActivity): boolean {
  return a.kind === b.kind && a.toolName === b.toolName && a.detail === b.detail && a.waitingFor === b.waitingFor;
}

/** Session events the CLI's own status line follows: a start, every main-agent answer, the usage windows, the models. */
function pokesStatusLine(ev: SessionEvent): boolean {
  switch (ev.type) {
    case "session_info":
    case "session_ready":
    case "turn_end":
    case "rate_limit_info":
    case "models_info":
      return true;
    case "tool_use":
      return ev.parentToolUseId === undefined;
    default:
      return false;
  }
}

/** `transcript_path`: the CLI's record of the chat under its real (symlink-resolved) cwd, else as spelled when only that exists. */
function statusTranscriptPath(cwd: string, sessionId: string, env: Record<string, string | undefined>): string {
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    // a cwd that does not resolve is taken as given
  }
  const own = cliSessionFile(real, sessionId, env);
  if (real === cwd || existsSync(own)) return own;
  const given = cliSessionFile(cwd, sessionId, env);
  return existsSync(given) ? given : own;
}

function emptyCommit(): EngineSlices["commit"] {
  return { lastCommit: null, identity: { name: null, email: null }, lastUserText: null };
}

/** MARK: wave3 engine-session — §36.5: the capabilities of a session start without a cache. */
function emptyCapabilities(): NonNullable<EngineSlices["session"]["capabilities"]> {
  return { slashCommands: [], skills: [], plugins: [], mcpServers: [] };
}

/**
 * r2-chats-cards M33 — §9.1: the chat switched away from, its Claude Code process idle; switching back takes it again
 * instead of starting one (2–9 s with plugins and MCP servers).
 */
type ParkedSession = {
  chatId: string;
  session: ClaudeSessionLike;
  /** `launchKey()` when it was parked: a different one at switch-back time starts a fresh CLI. */
  key: string;
  /** Its session slice when it was parked (id, model, capabilities…). */
  slice: EngineSlices["session"];
  startedAt: number | null;
  startName: string | null;
  timer: ReturnType<typeof setTimeout> | null;
};

function emptySession(permissionMode: PermissionMode = "default", prePlanMode: PermissionMode | null = null): EngineSlices["session"] {
  // §36.7 / §36.8: null, never absent — a client tells a §36 engine apart before its first session starts.
  return { open: false, starting: false, sessionId: null, model: null, capabilities: null, capabilitiesCached: false, pendingPermission: null, pendingPermissions: [], rememberedAllows: [], permissionMode, pendingPlan: null, prePlanMode: permissionMode === "plan" ? prePlanMode : null, extensions: null, extensionsWaitingOn: null, cli: null, lastReplyQuestion: null };
}

function isPrCommand(type: EngineCommand["type"]): boolean {
  return type.startsWith("pr_") || type === "accounts" || type === "login_in_terminal" || type === "task_fetch"; // §63: gh too
}

/** `live` (§34.6, wave2 engine-why): `live_changes` / `live_diff` snapshot the worktree; never behind — or holding up — another lane. */
type Lane = "main" | "pr" | "side" | "sidectl" | "mcp" | "query" | "live" | "workbench" | "search" | "tree" | "nav" | "diag" | "build" | "lint" | "steer" | "btw" | "remote" | "plugin"; // §85 diag // §85.9 lint // §72.3 plugin // MARK: git-sync — remote (§68.1) // wave3 engine-flow: workbench (§36.12); code-browser: search (§47); code-nav: nav (§62); §56.1 btw

/**
 * PR commands run on their own lane (slow `gh`), side questions too (§21: `side_ask` / drafts must never wait behind
 * — or hold up — the main conversation; `side_cancel` / `side_close` / `side_list` on a lane of their own so they are
 * not stuck behind a draft), MCP commands on theirs (`claude mcp add` / status calls). `side_promote` with text
 * changes the main conversation / review: main lane.
 */
export function laneOf(cmd: EngineCommand): Lane {
  if (cmd.type === "pr_ai_draft") return "side"; // §51: a read-only fork, never behind (or holding up) the PR lane
  if (isPrCommand(cmd.type)) return "pr";
  switch (cmd.type) {
    case "side_ask":
    case "side_promote_draft":
    case "commit_draft": // MARK: wave3 engine-flow — §36.11 / §36.13: read-only forks, never behind the main lane
    case "commit_split_draft": // §53
    case "prereview_start":
    case "task_read": // §75.2: a read-only query, counted with the side ones
    case "guide_start": // MARK: guide — §79: a read-only fork too
      return "side";
    case "prereview_cancel": // MARK: wave3 engine-flow — never stuck behind a start
    case "prereview_dismiss":
    case "guide_cancel": // §79
      return "sidectl";
    case "side_promote":
      return typeof cmd.text === "string" && cmd.text.trim() ? "main" : "side";
    case "side_list":
    case "side_close":
    case "side_cancel":
      return "sidectl";
    // Pure reads for the composer (§23, §24): never behind a running command of the main lane. §65.9: a search with the
    // git-ignored files (their listing ≤ IGNORED_LIST_BUDGET_MS) goes with the tree's reads, never holding up the composer's.
    case "list_files":
      return cmd.includeIgnored === true ? "tree" : "query";
    case "attachment_get":
    case "permission_rules":
    // MARK: wave3 engine-agents — §36.1 a pure read too; §36.2 stop_agent never waits behind a send / interrupt (one quick
    // call, ≤ STOP_AGENT_TIMEOUT_MS).
    case "agent_report":
    case "stop_agent":
    case "task_stop": // §52: one quick call each, never behind a send
    case "task_background":
    case "task_output":
    case "cli_versions": // MARK: wave3 engine-session (§36.8, §36.9)
    case "cli_sessions":
    case "transcript_page": // MARK: wave4 w4-history — §38.3 pure reads of the session files
    case "transcript_search":
    case "commit_format": // MARK: wave4c w4c-commit — §41.1 a `git log` read for the commit sheet (pr_draft: the PR lane)
    case "history_file_lines": // MARK: wave4c w4c-review — §41.3 pure reads of pinned trees (pr_file_lines: the pr lane)
    case "file_image":
    case "brain": // MARK: wave5 w5-brain — §43.2 reads of the memory folder, never behind a turn
    case "brain_read":
    case "code_graph": // MARK: wave5 w5-graph — §43.3 a read; the build starts in the background and replies at once
    case "code_graph_build":
    case "status_line": // MARK: wave6 w6-statusline — §44.2 replies with what it shows; the command runs in the background
    case "project_file": // MARK: code-browser — §47 a read of one worktree file
      return "query";
    // MARK: file-tree — §84: the tree's `git ls-files` (≤ 15 s) never holds up the composer's reads on the query lane.
    case "list_dir":
      return "tree";
    // MARK: diagnostics — §85.1: queued at once, never behind a click's definition on lane "nav" (nor holding it up).
    case "file_diagnostics":
      return "diag";
    // MARK: build-check — §85.3: a check replies at once (the build runs in the background); a stop never waits behind a start.
    case "build_check":
    case "build_check_consent":
      return "build";
    case "build_check_cancel":
      return "steer";
    // MARK: lint — §85.9: a consent writes the engine's file and may kill a run; ESLint itself runs off-lane (its queue).
    case "lint_consent":
      return "lint";
    // MARK: code-browser — §47: a `git grep` (≤ 20 s) never holds up the composer's reads on the query lane.
    case "project_search":
      return "search";
    // MARK: code-nav — §62: a click on a name never waits behind a turn, a commit or a Find in Project.
    case "find_definition":
    case "find_references":
    case "document_symbols": // MARK: ide-nav — §65
    case "workspace_symbols":
    case "definition_preview":
    case "nav_index_build":
      return "nav";
    case "live_changes":
    case "live_diff":
      return "live";
    // MARK: wave3 engine-flow — §36.12: a create (fetch, copy, a setup of up to 10 minutes) never holds up the main lane;
    // the preview is a read for the sheet.
    case "workbench_create":
    case "workbench_done_scan": // §75.3: a fetch and gh calls, never behind (or holding up) the main lane
      return "workbench";
    // §50.3: a take-back can wait for the CLI's next frame on that message — never behind (or holding up) the turn's lane.
    case "steer_take_back":
      return "steer";
    // §56.1: /btw is answered while the turn runs — never behind (or holding up) the turn's lane or the side forks.
    case "btw_ask":
      return "btw";
    // §67.2: stopping a `!` command never waits behind the main lane.
    case "shell_cancel":
      return "steer";
    case "workbench_preview":
      return "query";
    // MARK: git-sync — §68.1: a fetch waits on the network and only moves remote-tracking refs: never behind (or holding up)
    // a turn. A pull moves the working tree: the main lane. The list outside the review is a `git status` read.
    case "git_fetch":
      return "remote";
    case "commit_others":
      return "query";
    // §69: a name preview and `git remote -v` reads for the no-project window, never behind an open.
    case "project_name":
    case "project_match":
    case "project_clone_preview": // §74
    case "task_start_check": // §82.3: git reads of a folder, never behind a turn or an open
      return "query";
    // §74: a cancel never waits behind the clone it stops (that one runs on the main lane).
    case "project_clone_cancel":
      return "steer";
    // §70.3: a read of the chat's rows (and one file written), never behind a turn.
    case "export_chat":
    case "copy_response":
    case "hooks_list": // §72.1: reads of the settings files
    case "output_styles": // §72.2: reads, and one quick call to the CLI's settings writer
    case "output_style_set":
      return "query";
    // §72.3: `claude plugin …` can clone for minutes — never behind (or holding up) a turn; a reload waits for the install before it.
    case "plugins_list":
    case "plugin_run":
    case "plugins_reload":
      return "plugin";
    default:
      return cmd.type.startsWith("mcp_") ? "mcp" : "main";
  }
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function firstLineOf(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 300);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    t.unref?.();
    p.then((v) => {
      clearTimeout(t);
      resolve(v);
    }, (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

function scopeOf(type: EngineCommand["type"]): ErrorScope {
  if (type.startsWith("pr_") || type === "accounts" || type === "login_in_terminal" || type === "task_fetch") return "pr"; // §63
  switch (type) {
    case "send":
    case "steer":
    case "steer_take_back":
    case "request_changes":
    case "interrupt":
    case "set_model":
    case "compact":
    case "attachment_get":
    case "permission_response":
    case "forget_allows":
    case "permission_rules":
    case "set_permission_mode":
    case "plan_response":
    case "plan_follow": // MARK: wave4d w4d-plan (§42.1)
    case "restart_session":
    case "session_new":
    case "session_continue_terminal": // §57.9
    case "session_open":
    case "peer_accept":
    case "peer_dismiss":
    case "peer_set":
    // MARK: wave3 engine-agents
    case "agent_report":
    case "stop_agent":
    case "task_stop": // §52
    case "task_background":
    case "task_output":
    case "retry_extensions": // MARK: wave3 engine-session
    case "cli_sessions":
    case "cli_session_import":
    case "transcript_page": // MARK: wave4 w4-history (§38.3)
    case "transcript_search":
    case "chat_move": // MARK: wave4b w4b-follow (§39.4)
    case "chat_receive":
    case "brain": // MARK: wave5 w5-brain (§43.2)
    case "brain_read":
    case "status_line": // MARK: wave6 w6-statusline (§44.2)
    case "terminal_spec": // §57
    case "terminal_started":
    case "terminal_exited":
    case "terminal_end_turn":
    case "terminal_request_cancel": // §57.14
    case "terminal_permission_response": // §57.15
    case "review_first_allow_turn": // §64
    case "add_dir": // §67
    case "remove_dir":
    case "shell_run":
    case "shell_cancel":
    case "set_thinking": // §70.4
    case "export_chat": // §70.3
    case "copy_response":
    case "hooks_list": // §72.1
    case "output_styles": // §72.2
    case "output_style_set":
    case "plugins_list": // §72.3
    case "plugin_run":
    case "plugins_reload":
      return "session";
    case "side_ask":
    case "side_list":
    case "side_close":
    case "side_cancel":
    case "side_promote":
    case "side_promote_draft":
    case "commit_draft": // MARK: wave3 engine-flow
    case "commit_split_draft": // §53
    case "pr_ai_draft": // §51
    case "task_read": // §75.2
    case "btw_ask": // §56.1
    case "prereview_start":
    case "prereview_cancel":
    case "prereview_dismiss":
    case "guide_start": // §79
    case "guide_cancel":
    case "mcp_status":
    case "mcp_reconnect":
    case "mcp_toggle":
    case "mcp_add":
    case "mcp_remove":
    case "mcp_auth":
      return "session";
    case "open_project":
    case "switch_project":
    case "init_repo":
    case "track_without_git": // §59
    case "project_create": // §69
    case "project_clone": // §74
    case "reject":
    case "reject_all":
    case "reject_hunks":
    case "retry_collect":
    case "select_file":
    case "full_file":
    case "history_diff":
    case "branches":
    case "switch_branch":
    case "create_branch":
    case "restore_left_changes": // §82: it writes the working tree
    case "drop_left_changes": // §82.2: it writes the stash ref
    case "workbench_list":
    case "workbench_create":
    case "workbench_remove":
    case "workbench_prune":
    case "workbench_done_scan": // §75.3
    case "commit":
    case "commit_hunks": // §53
    case "commit_series":
    case "push":
    case "git_fetch": // MARK: git-sync (§68)
    case "git_pull":
    case "commit_others":
    case "refresh":
    case "rewind":
    case "list_files":
    case "live_changes":
    case "live_diff":
    case "retry_save": // MARK: wave4b w4b-bigturn (§39.1; both on the main lane: they wait for the persist chain)
    case "history_cleanup":
    case "reject_undo": // MARK: wave4c w4c-trust (§41.2: it writes the file back)
    case "commit_format": // MARK: wave4c w4c-commit (§41.1)
    case "history_file_lines": // MARK: wave4c w4c-review (§41.3)
    case "file_image":
    case "project_file": // MARK: code-browser (§47)
    case "save_file": // §83
    case "project_search":
    case "list_dir": // MARK: file-tree (§84)
    case "file_diagnostics": // MARK: diagnostics (§85)
    case "build_check": // MARK: build-check (§85.3)
    case "build_check_cancel":
    case "build_check_consent":
    case "lint_consent": // MARK: lint (§85.9)
    case "find_definition": // MARK: code-nav (§62)
    case "find_references":
    case "document_symbols": // MARK: ide-nav (§65)
    case "workspace_symbols":
    case "definition_preview":
    case "nav_index_build":
      return "git";
    default:
      return "engine";
  }
}

/** §53: one commit of a series as it will be made. */
type PlannedCommit = { message: string; whole: string[]; blobs: SeriesBlob[]; files: string[]; parts: { path: string; hunks: number[] | null }[] };

/** §52.1: how long a turn Claude started waits for the collection / revert in flight before it is taken. */
/** §56.2: how long Esc's take-back one by one (a CLI without `cancel_queued`) waits for the CLI before it interrupts. */
const TAKE_BACK_BEFORE_INTERRUPT_MS = 1500;
const AUTO_TURN_WAIT_MS = 60_000;
/** §57.4: the same wait for a terminal chat — under its session's 55 s (and the PreToolUse hook's 60 s). */
const TERMINAL_AUTO_TURN_WAIT_MS = 45_000;
/** §52.1: how long it waits for a message sent meanwhile to go out (its turn is the one it joins). */
const AUTO_TURN_JOIN_MS = 5_000;
/** §83.2: where a save writes the new file. */
const saveTempDir = (gitDir: string) => join(gitDir, "reviewgate", "tmp");

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `p` settled (either way) within `ms`; the timer never outlives the wait. */
async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), Math.max(0, ms));
  });
  try {
    return await Promise.race([p.then(() => true, () => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** MARK: wave4c w4c-trust — §41.2: a file rejected in one of the last this-many review rounds is never auto-accepted. */
const HISTORY_REJECT_ROUNDS = 20;

// ---------------------------------------------------------------- MARK: wave4d w4d-plan — §42.1

/** What the open chat said about its plan: its first request, the plan files its messages named (oldest first), Claude's list. */
type ChatPlanMemory = {
  /** `listed`: it has a numbered / checklist list (`messageSteps`), read once — the state asks on every emission. */
  first: { text: string; mentions: string[]; listed: boolean } | null;
  named: string[];
  /** The latest TodoWrite list. */
  todos: PlanStep[] | null;
  /** The Task tools' list (TaskCreate / TaskUpdate). */
  tasks: TaskItem[];
  /** §71.2: the latest TodoWrite list with each item's status (the checklist); null before one. */
  todoItems: TodoItem[] | null;
  /** §71.2: which of the two Claude used last — the checklist shows that one. */
  lastTool: "todo" | "tasks" | null;
  /** §50: this turn's calls that changed the list, each with the list as it was before it (`forgetPlanCall`). */
  turnCalls: { id: string; name: string; input: unknown; before: PlanLists }[];
};
type PlanLists = Pick<ChatPlanMemory, "todos" | "tasks" | "todoItems" | "lastTool">;

/** Rows of a chat read back for its plan sources. */
const PLAN_ROWS_SCAN = 5000;
/** Claude's to-do tools whose calls make its list. */
const PLAN_TOOLS: ReadonlySet<string> = new Set(["TodoWrite", "TaskCreate", "TaskUpdate"]);

function notePlanMessage(mem: ChatPlanMemory, text: string, mentions: readonly string[]): void {
  if (!mem.first && text.trim()) mem.first = { text: text.slice(0, 8000), mentions: [...mentions], listed: messageSteps(text.slice(0, 8000)) !== null };
  for (const f of planFilesNamed(text, mentions)) {
    const i = mem.named.indexOf(f);
    if (i >= 0) mem.named.splice(i, 1);
    mem.named.push(f);
  }
}

function notePlanTool(mem: ChatPlanMemory, id: string, name: string, input: unknown): void {
  if (!PLAN_TOOLS.has(name)) return;
  mem.turnCalls.push({ id, name, input, before: { todos: mem.todos, tasks: mem.tasks, todoItems: mem.todoItems, lastTool: mem.lastTool } });
  if (name === "TodoWrite") {
    const steps = todoWriteSteps(input);
    if (steps) mem.todos = steps;
    const items = todoWriteItems(input);
    if (items) {
      mem.todoItems = items;
      mem.lastTool = "todo";
    }
    return;
  }
  const tasks = applyTaskTool(mem.tasks, name, input);
  if (tasks) {
    mem.tasks = tasks;
    mem.lastTool = "tasks";
  }
}

/** §50: undoes a call of this turn the CLI never ran — the list before it, then the calls after it again. False when it is none. */
function forgetPlanCall(mem: ChatPlanMemory, id: string): boolean {
  const i = mem.turnCalls.findIndex((c) => c.id === id);
  if (i < 0) return false;
  const [skipped, ...later] = mem.turnCalls.splice(i);
  Object.assign(mem, skipped!.before);
  for (const c of later) notePlanTool(mem, c.id, c.name, c.input);
  return true;
}

/** §71.2: `state.session.todos` — the list Claude used last, [] without one. */
function checklistOf(mem: ChatPlanMemory): TodoItem[] {
  if (mem.lastTool === "todo") return (mem.todoItems ?? []).map((t) => ({ ...t }));
  if (mem.lastTool === "tasks") return taskItemsAsTodos(mem.tasks);
  return [];
}

// MARK: wave5 w5-model — §43.4
const FAMILY_ORDER = ["opus", "sonnet", "haiku"];

/** `hud.autoModelCounts` with one more message for `family`: most first, then opus / sonnet / haiku. */
function countAutoModel(counts: readonly AutoModelCount[], family: string): AutoModelCount[] {
  const next = counts.map((c) => (c.family === family ? { family, count: c.count + 1 } : { ...c }));
  if (!next.some((c) => c.family === family)) next.push({ family, count: 1 });
  return next.sort((a, b) => b.count - a.count || FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family));
}
