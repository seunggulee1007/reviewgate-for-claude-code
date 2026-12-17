import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { openCheckpoint } from "../src/git/checkpoint.js";
import type { EngineEvent, ReviewState } from "../src/protocol.js";
import { BudgetState } from "../src/session/budget.js";
import type { ToolFileEntry } from "../src/session/events.js";
import { buildHooks, type HookContext } from "../src/session/hooks.js";
import { WINDOW_MARGIN_MS, type ToolWindow } from "../src/session/provenance.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §83.3–83.5: whose change a file saved in the app is. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BODY = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n";

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-saves"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  for (const f of ["mine.txt", "claude.txt", "both.txt", "src/메모.txt"]) write(dir, f, BODY);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

async function opened(dir = makeRepo()): Promise<{ h: Harness; dir: string }> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}

const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");
/** The user's edit of `path` in the app: what is on disk, `change`d. */
async function save(h: Harness, path: string, change: (text: string) => string): Promise<void> {
  const { edit } = await h.engine.request({ type: "project_file", path, text: true });
  if (!edit || !("version" in edit)) throw new Error(`${path} cannot be edited`);
  await h.engine.request({ type: "save_file", path, text: change(edit.text!), version: edit.version });
}
async function refused(h: Harness, request: Promise<unknown>): Promise<Extract<EngineEvent, { type: "result" }>> {
  await expect(request).rejects.toThrow();
  return h.ofType("result").filter((r) => !r.ok).at(-1)!;
}
const file = (s: ReviewState, path: string) => s.changedFiles.find((f) => f.path === path);
const reviewing = (h: Harness) => h.waitFor((s) => s.gate.phase === "reviewing" || s.gate.phase === "idle", "the collection");

/** A turn whose Bash calls run through the session's real hooks; `end` reports what they attributed. */
async function turn(h: Harness, dir: string) {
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

describe("§83.3 a save in the app is the user's change", () => {
  it("a save during a long command is external, and \"Reject all\" leaves it; the command's own file goes back", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      write(dir, "claude.txt", "made\n");
      await save(h, "mine.txt", (s) => s.replace("2\n", "two\n"));
      await save(h, "src/메모.txt", (s) => `${s}끝\n`);
    });
    const s = await t.end();
    expect(file(s, "claude.txt")?.origin).toBe("bash");
    expect(file(s, "mine.txt")?.origin).toBe("external");
    expect(file(s, "src/메모.txt")?.origin).toBe("external");
    await h.engine.request({ type: "reject_all" });
    expect(read(dir, "claude.txt")).toBe(BODY);
    expect(read(dir, "mine.txt")).toBe(BODY.replace("2\n", "two\n"));
    expect(read(dir, "src/메모.txt")).toBe(`${BODY}끝\n`);
  });

  it("nor is it a later command's; saving twice changes nothing", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", () => save(h, "mine.txt", (s) => `${s}a\n`));
    await save(h, "mine.txt", (s) => `${s}b\n`);
    await t.bash("b2", () => save(h, "mine.txt", (s) => `${s}c\n`));
    await t.bash("b3", () => write(dir, "claude.txt", "made\n"));
    const s = await t.end();
    expect(file(s, "mine.txt")?.origin).toBe("external");
    expect(file(s, "claude.txt")?.origin).toBe("bash");
  });

  it("a file the command changed too is the command's, whichever wrote first", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      write(dir, "both.txt", `claude\n${BODY}`);
      await save(h, "both.txt", (s) => `${s}mine\n`);
      await save(h, "claude.txt", (s) => `${s}mine\n`);
      await sleep(20);
      write(dir, "claude.txt", `claude\n${read(dir, "claude.txt")}`);
    });
    const s = await t.end();
    expect(file(s, "both.txt")?.origin).toBe("bash");
    expect(file(s, "claude.txt")?.origin).toBe("bash");
  });

  it("nor an MCP call's or a skill's", async () => {
    const { h, dir } = await opened();
    await sleep(WINDOW_MARGIN_MS + 100); // the repository was just written: not inside the calls' margin
    const t = await turn(h, dir);
    const start = Date.now();
    write(dir, "claude.txt", "made\n");
    await save(h, "mine.txt", (s) => `${s}mine\n`);
    const s = await t.end([{ toolUseId: "m1", name: "mcp__acme__write", start, end: Date.now() }]);
    expect(file(s, "claude.txt")?.origin).toBe("tool");
    expect(file(s, "mine.txt")?.origin).toBe("external");
    const t2 = await turn(h, dir);
    const skill = Date.now();
    await save(h, "src/메모.txt", (x) => `${x}mine\n`);
    expect(file(await t2.end([{ toolUseId: "s1", name: "Skill", start: skill, end: Date.now() }]), "src/메모.txt")?.origin).toBe("external");
  });
});
