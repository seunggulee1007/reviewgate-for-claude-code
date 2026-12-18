import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { isInsidePath } from "../platform/paths.js";
import type { UserSaves } from "./userSaves.js";

/**
 * Review provenance (docs/PROTOCOL.md §31): who changed a file of the review. `tool` — an edit tool
 * (`Edit` / `Write` / `MultiEdit` / `NotebookEdit`, by its `file_path`) or an MCP tool (its execution
 * window); `bash` — a Bash call (the post-Bash snapshot, narrowed to the call's execution window);
 * `external` — nothing of Claude's explains it (the IDE, another Claude session, `git pull`, …).
 */
export type FileOrigin = "tool" | "bash" | "skill" | "external";

// MARK: r2-skills-side — §31.1 (M35): a skill's own work.
/**
 * The name a skill's window and cause carry: a `Skill` call (its tool_use id), or a slash command's turn before its first tool
 * call (`commandWindowId`) — its !`command` lines run while the CLI expands it, where no hook sees them.
 */
export const SKILL_TOOL = "Skill";
const COMMAND_WINDOW_PREFIX = "skill:";
/** The cause id of a slash command's own work (`skill:acme-verify`). */
export function commandWindowId(name: string): string {
  return COMMAND_WINDOW_PREFIX + name;
}
/** The command a cause id names (`skill:acme-verify` → `acme-verify`), else null. */
export function commandOfWindowId(id: string): string | null {
  return id.startsWith(COMMAND_WINDOW_PREFIX) && id.length > COMMAND_WINDOW_PREFIX.length ? id.slice(COMMAND_WINDOW_PREFIX.length) : null;
}
/** A window whose writes are attributed after the collection (no `file_path`, no post-call snapshot): MCP calls and skills. */
export function isWriterWindow(name: string): boolean {
  return isMcpTool(name) || name === SKILL_TOOL;
}

/**
 * When a Bash or MCP call ran (epoch ms): recorded by the PreToolUse hook, finished by PostToolUse /
 * PostToolUseFailure (`start` is then moved up to `end - duration_ms`, so a permission card the user
 * thought about for a minute is not part of it). A window whose call never finished has `end: null`.
 */
export type ToolWindow = {
  toolUseId: string;
  name: string;
  start: number;
  end: number | null;
  /** The hook's `cwd` (it follows a `cd` in Bash). */
  cwd?: string;
  /** The PostToolUse hook's `cwd` when the call moved it (`cd x && …` in Bash). */
  cwdAfter?: string;
  /** Bash only. */
  command?: string;
  /** Bash only: when the snapshot before the command was taken; null while it is, absent when the call needed none. */
  baselineAt?: number | null;
  /** The subagent whose call it is (the hook's `agent_id`). */
  agentId?: string;
};

/**
 * How far before a window's start a change still counts as the call's: file timestamps vs the clock of
 * the hook, and `duration_ms` measured inside the CLI. The end gets `WINDOW_END_SLACK_MS`.
 */
export const WINDOW_MARGIN_MS = 1500;
export const WINDOW_END_SLACK_MS = 100;

const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** MCP tools (`mcp__<server>__<tool>`): their writes are attributed through their execution window. */
export function isMcpTool(name: string): boolean {
  return name.startsWith("mcp__");
}

/**
 * The origin a file's `tools` / `toolUseIds` describe. A tool name without a tool_use id (a `Read`, a
 * failed edit) is no cause. `toolUseIds` absent (reviews persisted before §12) trusts the tool names.
 */
export function originOf(f: { tools: readonly string[]; toolUseIds?: readonly string[] }): FileOrigin {
  if (f.toolUseIds !== undefined && f.toolUseIds.length === 0) return "external";
  if (f.tools.some((t) => EDIT_TOOL_NAMES.has(t) || isMcpTool(t))) return "tool";
  if (f.tools.includes("Bash")) return "bash";
  if (f.tools.includes(SKILL_TOOL)) return "skill"; // MARK: r2-skills-side (§31.1, M35)
  return "external";
}

/**
 * The tools a turn names for a file (§12): an edit tool whose calls all failed only when nothing else changed it — else its
 * origin would be the tool's (§31). `causes`: the tool of each call that changed it; one unknown (`undefined`) keeps every name.
 */
export function namedTools(tools: Iterable<string>, causes: readonly (string | undefined)[]): string[] {
  return [...tools].filter((t) => causes.length === 0 || causes.includes(undefined) || causes.includes(t) || !EDIT_TOOL_NAMES.has(t));
}

/**
 * Two attributions of one file as one (§12), e.g. the standing review's and the follow-up turn's. When one of them has a
 * cause, the other's edit tools are named only if they are one too: an edit that failed would make the file `tool` (§31).
 * `toolUseIds` absent: its causes are unknown, so its names stay.
 */
export function mergeCauses(a: { tools: readonly string[]; toolUseIds?: readonly string[] }, b: { tools: readonly string[]; toolUseIds?: readonly string[] }): { tools: string[]; toolUseIds: string[] } {
  const toolUseIds = [...new Set([...(a.toolUseIds ?? []), ...(b.toolUseIds ?? [])])];
  const named = [a, b].flatMap((f) => (toolUseIds.length > 0 && f.toolUseIds?.length === 0 ? f.tools.filter((t) => !EDIT_TOOL_NAMES.has(t)) : f.tools));
  return { tools: [...new Set(named)].sort(), toolUseIds };
}

/**
 * When a file last changed: its ctime, or when it was made, if that is later — on Windows `CopyFile` gives the copy the times of
 * the file it was copied from, and only its creation time says that it is new. A creation time later than now is no change: a
 * command can set it ahead (PowerShell `.CreationTime =`), a network share has its own clock — it put the file past every window.
 * Such a time counts once the clock reaches it, as it always did; until then the ctime stands alone, as before the copies.
 */
export function changeTimeMs(st: { ctimeMs: number; birthtimeMs: number }): number {
  return st.birthtimeMs <= Date.now() + BIRTH_AHEAD_SLACK_MS ? Math.max(st.ctimeMs, st.birthtimeMs) : st.ctimeMs;
}
/** How far ahead a creation time may be and still count: one made in this very ms (`Date.now()` has whole ms), a clock NTP set back. */
const BIRTH_AHEAD_SLACK_MS = 20;

/**
 * When `abs` last changed (`changeTimeMs`: unlike mtime, `touch -t` / `cp -p` cannot set it back). A path that
 * no longer exists counts its nearest existing parent directory below `root` (a delete or rename updates
 * the directory). null when nothing could be read.
 */
export async function changeTimeOf(abs: string, root: string): Promise<number | null> {
  return (await changeSource(abs, root))?.time ?? null;
}

/** `changeTimeOf` with the path it was read from: `abs`, or the folder that stands for a missing one. */
export async function changeSource(abs: string, root: string): Promise<{ path: string; time: number } | null> {
  let p = abs;
  for (;;) {
    const st = await lstat(p).catch(() => null);
    if (st) return { path: p, time: changeTimeMs(st) };
    const parent = dirname(p);
    if (parent === p || !isInsidePath(parent, root)) return null;
    p = parent;
  }
}

/** `changeTimeOf`, leaving out the changes `saves` knows as the user's. */
export async function changeTimesOf(abs: string, root: string, saves: UserSaves | undefined): Promise<number[]> {
  if (saves) return saves.changeTimes(abs, root);
  const t = await changeTimeOf(abs, root);
  return t === null ? [] : [t];
}

/** True when change time `t` falls inside the finished window `w` (start − `marginMs`, end + a slack). */
export function inWindow(t: number, w: Pick<ToolWindow, "start" | "end">, marginMs = WINDOW_MARGIN_MS): boolean {
  if (w.end === null) return false;
  return t >= w.start - marginMs && t <= w.end + WINDOW_END_SLACK_MS;
}

/** The files among `abs` whose change time falls inside `w`; what the user saved in the app (`saves`, §83.3) is not a change of `w`'s. */
export async function changedWithin(abs: readonly string[], w: Pick<ToolWindow, "start" | "end">, root: string, marginMs = WINDOW_MARGIN_MS, saves?: UserSaves): Promise<string[]> {
  const out: string[] = [];
  for (const f of abs) {
    if ((await changeTimesOf(f, root, saves)).some((t) => inWindow(t, w, marginMs))) out.push(f);
  }
  return out;
}
