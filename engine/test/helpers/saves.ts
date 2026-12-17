import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { EngineEvent, ReviewState } from "../../src/protocol.js";
import { BudgetState } from "../../src/session/budget.js";
import type { ToolFileEntry } from "../../src/session/events.js";
import { buildHooks, type HookContext } from "../../src/session/hooks.js";
import type { ToolWindow } from "../../src/session/provenance.js";
import type { Harness } from "./engine.js";
import { write } from "./repo.js";

/** docs/PROTOCOL.md §83: what the user and Claude do to the same files, for the tests of it. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The user's edit of `path` in the app: what is on disk, `change`d. */
export async function save(h: Harness, path: string, change: (text: string) => string): Promise<void> {
  const { edit } = await h.engine.request({ type: "project_file", path, text: true });
  if (!edit || !("version" in edit)) throw new Error(`${path} cannot be edited`);
  await h.engine.request({ type: "save_file", path, text: change(edit.text!), version: edit.version });
}
export async function refused(h: Harness, request: Promise<unknown>, what = "the command"): Promise<Extract<EngineEvent, { type: "result"; ok: false }>> {
  const before = known(h);
  const ok = await request.then(() => true, () => false);
  if (ok) throw new Error(`${what} went through unasked; before it: ${before}; after it: ${known(h)}`);
  return h.ofType("result").filter((r): r is Extract<EngineEvent, { type: "result"; ok: false }> => !r.ok).at(-1)!;
}
/** What the engine goes by: the list with each file's times, and its marks of the user's saves — for a failure only CI shows. */
function known(h: Harness): string {
  const { gate } = h.engine as unknown as { gate: { savedByUser: Map<string, object>; checkpoint: { root: string } | null } };
  const files = h.engine.state.changedFiles.map((f) => {
    const st = gate.checkpoint ? lstatSync(join(gate.checkpoint.root, f.path), { throwIfNoEntry: false }) : undefined;
    return { path: f.path, status: f.status, state: f.state, origin: f.origin, savedInApp: f.savedInApp, ctime: st?.ctimeMs, birthtime: st?.birthtimeMs, mtime: st?.mtimeMs };
  });
  return JSON.stringify({ files, marks: [...gate.savedByUser] });
}
const reviewing = (h: Harness) => h.waitFor((s) => s.gate.phase === "reviewing" || s.gate.phase === "idle", "the collection");

/** A turn whose Bash calls run through the session's real hooks; `end` reports what they attributed. */
export async function turn(h: Harness, dir: string) {
  await h.engine.request({ type: "send", text: "go" });
  const session = h.session();
  const files = new Map<string, ToolFileEntry>();
  const note = (path: string, tool: string, id: string) => {
    const e = files.get(path) ?? { path, tools: [], count: 0, toolUseIds: [] };
    files.set(path, { ...e, tools: [...new Set([...e.tools, tool])], count: e.count + 1, toolUseIds: [...(e.toolUseIds ?? []), id] });
  };
  const ctx: HookContext = {
    budget: new BudgetState({ maxFiles: 50, maxLines: 5000 }), cwd: dir, root: dir, ignorePatterns: [], autoAllowTools: new Set(), toolWindows: new Map(), windowMarginMs: 0,
    checkpointTree: session.sends.at(-1)!.checkpointTree!,
    ...(session.opts.userSaves ? { userSaves: session.opts.userSaves } : {}),
    onBashFiles: (id, changed) => {
      for (const f of changed) note(f, "Bash", id);
      session.emit({ type: "tool_files", toolUseId: id, files: changed });
    },
    emit: () => undefined, log: () => undefined,
  };
  const hooks = buildHooks(ctx);
  const fire = async (event: "PreToolUse" | "PostToolUse", id: string, command: string) => {
    const matchers = hooks[event] ?? [];
    const m = matchers.find((x) => x.matcher !== undefined && new RegExp(`^(${x.matcher})$`).test("Bash"))!;
    const input = { hook_event_name: event, tool_name: "Bash", tool_input: { command }, tool_response: {}, session_id: "s", transcript_path: "", cwd: dir, tool_use_id: id };
    await m.hooks[0]!(input as unknown as HookInput, id, { signal: new AbortController().signal });
  };
  return {
    /** A command that runs while `during` happens. */
    bash: async (id: string, during: () => Promise<void> | void) => {
      await sleep(30);
      await fire("PreToolUse", id, "make");
      await sleep(30);
      await during();
      await fire("PostToolUse", id, "make");
    },
    /** A successful edit tool call. */
    edit: (path: string, content: string, id = "e1") => {
      write(dir, path, content);
      note(join(dir, path), "Edit", id);
      session.emit({ type: "tool_use", id, name: "Edit", input: { file_path: join(dir, path) }, file: join(dir, path) });
      session.emit({ type: "tool_result", toolUseId: id, isError: false, preview: "updated" });
    },
    end: async (windows: ToolWindow[] = []): Promise<ReviewState> => {
      session.turnActive = false;
      session.emit({
        type: "turn_end", stopReason: "end_turn", sessionId: "sess-1", toolFiles: [...files.values()], budget: { files: 0, lines: 0, denied: false }, changedOutside: [], planFiles: [],
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 1 }, toolWindows: windows,
      });
      session.emit({ type: "activity", kind: "idle" });
      return reviewing(h);
    },
  };
}
