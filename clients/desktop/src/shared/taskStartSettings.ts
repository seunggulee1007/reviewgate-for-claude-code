/**
 * MARK: task-start — docs/PROTOCOL.md §63.3: Settings › Tasks, as Core `TaskStart.swift` keeps them on the Mac — the task
 * platform, the branch prefix, where a task starts, the MCP server Claude reads it with and the first prompt's template —
 * per repository (the hash of its main worktree's folder, `flowRepoRoot`) with a default every project without its own
 * uses. Shared by main (settingsGuard) and the renderer; pure. Read leniently field by field: a value an older or newer
 * app wrote that this one does not know falls back to its default.
 */
import { projectRootHash } from "./hash.js";

/** Where a project's tasks live: none, GitHub Issues (read with `gh`), or a tracker Claude reads through an MCP server. */
export type TaskPlatform = "none" | "github" | "jira" | "linear" | "mcp";
export const TASK_PLATFORMS: readonly TaskPlatform[] = ["none", "github", "jira", "linear", "mcp"];

/** Where "Start from a task" starts: a new branch in this window, or a new workbench. */
export type TaskStartLocation = "branch" | "workbench";

export type TaskStartSettings = {
  platform: TaskPlatform;
  /** What the branch starts with (`feature/`; `{type}` becomes `fix` / `docs` / `chore` / `feature` from the labels). */
  branchPrefix: string;
  location: TaskStartLocation;
  /** The MCP server Claude reads Jira / Linear / other tasks with ("" = none chosen). */
  mcpServer: string;
  /** The first prompt; absent = the built-in one. */
  promptTemplate?: string;
};

export const DEFAULT_TASK_PREFIX = "feature/";
export const DEFAULT_TASK_START: TaskStartSettings = { platform: "none", branchPrefix: DEFAULT_TASK_PREFIX, location: "branch", mcpServer: "" };

/** The English key of a platform's name (the Mac's). */
export function taskPlatformTitle(p: TaskPlatform): string {
  switch (p) {
    case "none":
      return "None";
    case "github":
      return "GitHub Issues";
    case "jira":
      return "Jira";
    case "linear":
      return "Linear";
    case "mcp":
      return "Other (MCP server)";
  }
}

/** Claude reads the task through an MCP server (the app does not). */
export const readsThroughMcp = (p: TaskPlatform): boolean => p === "jira" || p === "linear" || p === "mcp";

const plainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** A stored entry with every field filled (field by field: an odd value gets its default). */
export function taskStartSettingsOf(raw: unknown): TaskStartSettings {
  const v = plainObject(raw) ? raw : {};
  const platform = TASK_PLATFORMS.includes(v.platform as TaskPlatform) ? (v.platform as TaskPlatform) : "none";
  const out: TaskStartSettings = {
    platform,
    branchPrefix: typeof v.branchPrefix === "string" ? v.branchPrefix : DEFAULT_TASK_PREFIX,
    location: v.location === "workbench" ? "workbench" : "branch",
    mcpServer: typeof v.mcpServer === "string" ? v.mcpServer : "",
  };
  if (typeof v.promptTemplate === "string") out.promptTemplate = v.promptTemplate;
  return out;
}

/** What `AppSettings` keeps (src/shared/ipc.ts). */
export type TaskStartMaps = {
  taskStartSettings?: TaskStartSettings;
  projectTaskStartSettings?: Record<string, TaskStartSettings>;
};

const ownEntry = (s: TaskStartMaps | null | undefined, root: string | null): unknown => {
  const map = s?.projectTaskStartSettings;
  return root && plainObject(map) ? map[projectRootHash(root)] : undefined;
};

/** The default every project without its own uses. */
export const globalTaskStartSettings = (s: TaskStartMaps | null | undefined): TaskStartSettings => taskStartSettingsOf(s?.taskStartSettings);

/** The repository's own settings, else the default. */
export function taskStartSettingsFor(s: TaskStartMaps | null | undefined, root: string | null): TaskStartSettings {
  const own = ownEntry(s, root);
  return own !== undefined ? taskStartSettingsOf(own) : globalTaskStartSettings(s);
}

/** The repository has settings of its own. */
export const hasProjectTaskStartSettings = (s: TaskStartMaps | null | undefined, root: string | null): boolean => ownEntry(s, root) !== undefined;

/** The settings patch that stores `value` as the repository's own (`root`) or as the default (`root` null); null clears the repository's. */
export function taskStartPatch(s: TaskStartMaps | null | undefined, root: string | null, value: TaskStartSettings | null): TaskStartMaps {
  if (!root) return value ? { taskStartSettings: value } : {};
  const next = { ...(plainObject(s?.projectTaskStartSettings) ? s!.projectTaskStartSettings : {}) };
  const key = projectRootHash(root);
  if (value) next[key] = value;
  else delete next[key];
  return { projectTaskStartSettings: next };
}

// ---------------------------------------------------------------- renderer → main checks (src/main/settingsGuard.ts)

const KEYS = new Set(["platform", "branchPrefix", "location", "mcpServer", "promptTemplate"]);
const line = (v: unknown, max: number) => typeof v === "string" && v.length <= max && !v.includes("\0") && !/[\r\n]/.test(v);

// ---------------------------------------------------------------- §82 the sheet's remembered choices

/** §82: how the task sheet starts a task — a new branch in this window, a new workbench, or the current branch as it is. */
export type TaskStartWay = "branch" | "workbench" | "current";
export const TASK_START_WAYS: readonly TaskStartWay[] = ["branch", "workbench", "current"];
/** §82: what a new branch in this window does with uncommitted changes — left on the current branch, or brought along. */
export type TaskStartChanges = "leave" | "bring";

/** What `AppSettings` keeps of them, per repository (`projectRootHash` of its main worktree). */
export type TaskStartChoiceMaps = {
  projectTaskStartMode?: Record<string, TaskStartWay>;
  projectTaskStartChanges?: Record<string, TaskStartChanges>;
};

const mapEntry = (map: unknown, root: string | null): unknown => (root && plainObject(map) ? map[projectRootHash(root)] : undefined);

/** The way the sheet last started a task on `root` (null: never, or a value this app does not know). */
export function lastTaskStartWay(s: TaskStartChoiceMaps | null | undefined, root: string | null): TaskStartWay | null {
  const v = mapEntry(s?.projectTaskStartMode, root);
  return TASK_START_WAYS.includes(v as TaskStartWay) ? (v as TaskStartWay) : null;
}

/** The project's last answer about uncommitted changes (default: leave them on the current branch). */
export function lastTaskStartChanges(s: TaskStartChoiceMaps | null | undefined, root: string | null): TaskStartChanges {
  return mapEntry(s?.projectTaskStartChanges, root) === "bring" ? "bring" : "leave";
}

/** The settings patch that remembers `way` / `changes` for `root` (null: nothing to store). */
export function taskStartChoicePatch(s: TaskStartChoiceMaps | null | undefined, root: string | null, choice: { way?: TaskStartWay; changes?: TaskStartChanges }): TaskStartChoiceMaps | null {
  if (!root) return null;
  const key = projectRootHash(root);
  const patch: TaskStartChoiceMaps = {};
  if (choice.way && lastTaskStartWay(s, root) !== choice.way) patch.projectTaskStartMode = { ...(plainObject(s?.projectTaskStartMode) ? s!.projectTaskStartMode : {}), [key]: choice.way };
  if (choice.changes && (mapEntry(s?.projectTaskStartChanges, root) ?? "") !== choice.changes) {
    patch.projectTaskStartChanges = { ...(plainObject(s?.projectTaskStartChanges) ? s!.projectTaskStartChanges : {}), [key]: choice.changes };
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export const isTaskStartWay = (v: unknown): v is TaskStartWay => TASK_START_WAYS.includes(v as TaskStartWay);
export const isTaskStartChanges = (v: unknown): v is TaskStartChanges => v === "leave" || v === "bring";

/** A `TaskStartSettings` as the renderer may store it: known keys and values, single-line prefix and server, a template ≤ 20 000. */
export function isTaskStartSettings(v: unknown): v is TaskStartSettings {
  if (!plainObject(v) || !Object.keys(v).every((k) => KEYS.has(k))) return false;
  if (!TASK_PLATFORMS.includes(v.platform as TaskPlatform)) return false;
  if (!line(v.branchPrefix, 200) || !line(v.mcpServer, 200)) return false;
  if (v.location !== "branch" && v.location !== "workbench") return false;
  if (v.promptTemplate !== undefined && !(typeof v.promptTemplate === "string" && v.promptTemplate.length <= 20_000 && !v.promptTemplate.includes("\0"))) return false;
  return true;
}

// ---------------------------------------------------------------- §75.1 task rules

/** How a rule's task is read: not at all, with `gh` (`task_fetch`), or by Claude through an MCP server (`task_read`). */
export type TaskRuleRead = "none" | "github" | "mcp";
/** Where a rule's task starts: a new workbench (the default), or a new branch in the window. */
export type TaskRuleWhere = "workbench" | "branch";

/**
 * docs/PROTOCOL.md §75.1 — one rule of `taskRules` (the same JSON on the Mac): a link pattern → how the task is read → the
 * branch and folder names → where it starts. Ordered; the first match wins.
 */
export type TaskRule = {
  id: string;
  name: string;
  /** Patterns, one per line (`https://tasks.example.com/task/{projectId}/{taskId}`, `{project}-{number}`). */
  match: string;
  read: TaskRuleRead;
  /** `read == "mcp"`: the MCP server Claude reads the task with. */
  mcpServer?: string;
  /** What a field means, for Claude (`{project: "the task's project code"}`). */
  fieldHints?: Record<string, string>;
  /** The base project (its main worktree); "" / absent = picked in the sheet. */
  project?: string;
  /** The base branch (`develop`); "" = the remote's default branch. */
  base?: string;
  /** Branch template, `feature/{project}/{number}`. */
  branch: string;
  /** Folder template; "" = the workbench location setting (§36.12). */
  folder?: string;
  where: TaskRuleWhere;
  /** The first prompt is sent once the chat opens (default true for a new rule). */
  autoSend: boolean;
  /** First-prompt template; absent = the built-in one. */
  prompt?: string;
};

export const MAX_TASK_RULES = 100;
const RULE_KEYS = new Set(["id", "name", "match", "read", "mcpServer", "fieldHints", "project", "base", "branch", "folder", "where", "autoSend", "prompt"]);
const RULE_READS: readonly TaskRuleRead[] = ["none", "github", "mcp"];
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const hintsOf = (v: unknown): Record<string, string> | undefined => {
  if (!plainObject(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, h] of Object.entries(v)) if (typeof h === "string" && VARIABLE_NAME.test(k)) out[k] = h;
  return Object.keys(out).length > 0 ? out : undefined;
};

/** One stored rule, field by field (an odd value gets its default); null when it has no id, pattern or branch template. */
export function taskRuleOf(raw: unknown): TaskRule | null {
  if (!plainObject(raw)) return null;
  const v = raw;
  if (typeof v.id !== "string" || !v.id || typeof v.match !== "string" || typeof v.branch !== "string") return null;
  const rule: TaskRule = {
    id: v.id,
    name: typeof v.name === "string" ? v.name : "",
    match: v.match,
    read: RULE_READS.includes(v.read as TaskRuleRead) ? (v.read as TaskRuleRead) : "none",
    branch: v.branch,
    where: v.where === "branch" ? "branch" : "workbench",
    autoSend: typeof v.autoSend === "boolean" ? v.autoSend : true,
  };
  if (typeof v.mcpServer === "string") rule.mcpServer = v.mcpServer;
  const hints = hintsOf(v.fieldHints);
  if (hints) rule.fieldHints = hints;
  if (typeof v.project === "string") rule.project = v.project;
  if (typeof v.base === "string") rule.base = v.base;
  if (typeof v.folder === "string") rule.folder = v.folder;
  if (typeof v.prompt === "string") rule.prompt = v.prompt;
  return rule;
}

/** `taskRules` as stored, leniently: a bad rule is dropped, the others kept (in order). */
export function taskRulesOf(raw: unknown): TaskRule[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_TASK_RULES).map(taskRuleOf).filter((r): r is TaskRule => r !== null);
}

const ruleText = (v: unknown, max: number) => typeof v === "string" && v.length <= max && !v.includes("\0");

/** A rule as the renderer may store it (main's settingsGuard): known keys, the right types, bounded text. */
export function isTaskRule(v: unknown): v is TaskRule {
  if (!plainObject(v) || !Object.keys(v).every((k) => RULE_KEYS.has(k))) return false;
  if (!line(v.id, 100) || (v.id as string).length === 0 || !line(v.name, 200)) return false;
  if (!ruleText(v.match, 4000) || !line(v.branch, 400)) return false;
  if (!RULE_READS.includes(v.read as TaskRuleRead) || (v.where !== "workbench" && v.where !== "branch") || typeof v.autoSend !== "boolean") return false;
  if (v.mcpServer !== undefined && !line(v.mcpServer, 200)) return false;
  if (v.project !== undefined && !line(v.project, 4096)) return false;
  if (v.base !== undefined && !line(v.base, 200)) return false;
  if (v.folder !== undefined && !line(v.folder, 4096)) return false;
  if (v.prompt !== undefined && !ruleText(v.prompt, 20_000)) return false;
  if (v.fieldHints !== undefined) {
    if (!plainObject(v.fieldHints)) return false;
    const hints = Object.entries(v.fieldHints);
    if (hints.length > 50 || !hints.every(([k, h]) => VARIABLE_NAME.test(k) && line(h, 500))) return false;
  }
  return true;
}

/** `taskRules` as the renderer may store it: at most 100 well-formed rules with distinct ids. */
export function isTaskRules(v: unknown): v is TaskRule[] {
  return Array.isArray(v) && v.length <= MAX_TASK_RULES && v.every(isTaskRule) && new Set(v.map((r) => r.id)).size === v.length;
}
