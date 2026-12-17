import { afterEach, describe, expect, it } from "vitest";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { openCheckpoint, type GitCheckpoint } from "../src/git/checkpoint.js";
import { ClaudeSession } from "../src/session/claude.js";
import type { SessionEvent } from "../src/session/events.js";
import { buildHooks, openWindow, type HookContext } from "../src/session/hooks.js";
import { originOf } from "../src/session/provenance.js";
import { holdNextDiff, holdNextSnapshot } from "./helpers/holdDiff.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** A session whose SDK → event translation is driven directly (nothing is spawned by the constructor). */
function fakeSession(cwd = "/tmp"): {
  feed: (m: SDKMessage) => void;
  events: SessionEvent[];
  text: () => string;
  /** What the post-Bash hook reports (hooks.ts onBashFiles). */
  onBashFiles: (toolUseId: string, files: string[]) => void;
  /** What the hook reports after every post-Bash snapshot, files changed or not (hooks.ts onBashSnapshot). */
  onBashSnapshot: (toolUseId: string) => void;
  hookCtx: HookContext;
  /** The next turn of ours starts (a result ended the one before). */
  nextTurn: () => void;
} {
  const events: SessionEvent[] = [];
  const s = new ClaudeSession({
    cwd,
    settings: { budget: { maxFiles: 5, maxLines: 200 }, ignorePatterns: [], autoAllowTools: [], loadUserSettings: false, systemPromptAppend: "" },
    claudePath: "/nonexistent/claude",
    env: {},
    platform: { killTree: async () => undefined, isWindows: false },
    emit: (e) => events.push(e),
    log: () => {},
  });
  // As if the engine had sent a message (sendUser needs a started query): a result ends this turn.
  const nextTurn = () => (s as unknown as { setTurnActive(a: boolean): void }).setTurnActive(true);
  nextTurn();
  const feed = (m: SDKMessage) => (s as unknown as { handleSdkMessage(m: SDKMessage): void }).handleSdkMessage(m);
  const text = () => events.filter((e) => e.type === "text_delta").map((e) => (e as { text: string }).text).join("");
  const hookCtx = (s as unknown as { hookCtx: HookContext }).hookCtx;
  const onBashFiles = (toolUseId: string, files: string[]) => hookCtx.onBashFiles!(toolUseId, files);
  // The snapshot starts and is reported with nothing in between (the hook's own order is tested on a repository below).
  const onBashSnapshot = (toolUseId: string) => {
    hookCtx.onBashSnapshotStart?.()();
    hookCtx.onBashSnapshot!(toolUseId, "tree", "/tmp");
  };
  return { feed, events, text, onBashFiles, onBashSnapshot, hookCtx, nextTurn };
}

const SID = "s1";

function assistant(id: string, text: string, model = "claude-x"): SDKMessage {
  return {
    type: "assistant",
    parent_tool_use_id: null,
    uuid: "u",
    session_id: SID,
    message: { id, model, type: "message", role: "assistant", content: [{ type: "text", text }], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
  } as unknown as SDKMessage;
}

function stream(event: Record<string, unknown>): SDKMessage {
  return { type: "stream_event", parent_tool_use_id: null, uuid: "u", session_id: SID, event } as unknown as SDKMessage;
}

const messageStart = (id: string) => stream({ type: "message_start", message: { id, type: "message", role: "assistant", content: [] } });
const textStart = () => stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
const textDelta = (text: string) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const blockStop = () => stream({ type: "content_block_stop", index: 0 });

describe("ClaudeSession SDK → events: non-streamed assistant text", () => {
  it("emits a synthetic (non-streamed) assistant text block as one text_delta", () => {
    const s = fakeSession();
    s.feed(assistant("523d492c", "/help isn't available in this environment.", "<synthetic>"));
    const deltas = s.events.filter((e) => e.type === "text_delta");
    expect(deltas).toHaveLength(1);
    expect(s.text()).toBe("/help isn't available in this environment.");
  });

  it("does not duplicate text that was fully streamed", () => {
    const s = fakeSession();
    s.feed(messageStart("msg_1"));
    s.feed(textStart());
    s.feed(textDelta("p"));
    s.feed(textDelta("ong"));
    s.feed(assistant("msg_1", "pong")); // the CLI sends the full block before content_block_stop
    s.feed(blockStop());
    expect(s.events.filter((e) => e.type === "text_delta")).toHaveLength(2);
    expect(s.text()).toBe("pong");
  });

  it("emits only the remainder when the full message carries more than was streamed", () => {
    const s = fakeSession();
    s.feed(messageStart("msg_2"));
    s.feed(textStart());
    s.feed(textDelta("pong"));
    s.feed(assistant("msg_2", "pong and more"));
    s.feed(blockStop());
    const deltas = s.events.filter((e) => e.type === "text_delta").map((e) => (e as { text: string }).text);
    expect(deltas).toEqual(["pong", " and more"]);
  });

  it("ignores subagent text and tracks several text blocks of one message in order", () => {
    const s = fakeSession();
    s.feed(messageStart("msg_3"));
    s.feed(textStart());
    s.feed(textDelta("one"));
    s.feed(assistant("msg_3", "one"));
    s.feed(blockStop());
    s.feed(stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }));
    s.feed(textDelta("two"));
    s.feed(assistant("msg_3", "two"));
    s.feed({ ...(assistant("msg_sub", "hidden") as object), parent_tool_use_id: "toolu_1" } as SDKMessage);
    expect(s.text()).toBe("onetwo");
  });

  it("forwards compaction status as thinking activity", () => {
    const s = fakeSession();
    s.feed({ type: "system", subtype: "status", status: "compacting", uuid: "u", session_id: SID } as unknown as SDKMessage);
    s.feed({ type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "Not enough messages to compact.", uuid: "u", session_id: SID } as unknown as SDKMessage);
    s.feed(assistant("c0739a45", "Not enough messages to compact.", "<synthetic>"));
    expect(s.events).toEqual([
      { type: "activity", kind: "thinking", detail: "compacting" },
      { type: "text_delta", text: "Not enough messages to compact." },
    ]);
  });
});

// ------------------------------------------------------------------ change → cause linkage

type Block = Record<string, unknown>;

function assistantBlocks(id: string, content: Block[], parent: string | null = null): SDKMessage {
  return {
    type: "assistant",
    parent_tool_use_id: parent,
    uuid: "u",
    session_id: SID,
    message: { id, model: "claude-x", type: "message", role: "assistant", content, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
  } as unknown as SDKMessage;
}

function toolResult(toolUseId: string, content: unknown, isError = false, parent: string | null = null): SDKMessage {
  return {
    type: "user",
    parent_tool_use_id: parent,
    uuid: "u",
    session_id: SID,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }] },
  } as unknown as SDKMessage;
}

const toolUse = (id: string, name: string, input: Record<string, unknown>): Block => ({ type: "tool_use", id, name, input });
const result = { type: "result", subtype: "success", session_id: SID, usage: { input_tokens: 1, output_tokens: 1 }, duration_ms: 5, total_cost_usd: 0 } as unknown as SDKMessage;


describe("ClaudeSession SDK → events: change → cause linkage", () => {
  it("emits subagent inner tool calls with parentToolUseId on tool_use and tool_result; top-level calls carry none", () => {
    const s = fakeSession();
    s.feed(assistantBlocks("m1", [toolUse("agent1", "Agent", { description: "explore", subagent_type: "Explore", prompt: "x" })]));
    s.feed(assistantBlocks("m2", [toolUse("inner1", "Edit", { file_path: "/tmp/a.ts", old_string: "a", new_string: "b" })], "agent1"));
    s.feed(toolResult("inner1", "ok", false, "agent1"));
    s.feed(toolResult("agent1", [{ type: "text", text: "done" }]));
    const uses = s.events.filter((e) => e.type === "tool_use");
    const results = s.events.filter((e) => e.type === "tool_result");
    expect(uses.map((e) => [e.id, e.parentToolUseId])).toEqual([["agent1", undefined], ["inner1", "agent1"]]);
    expect(uses[0]).not.toHaveProperty("parentToolUseId");
    expect(results.map((e) => [e.toolUseId, e.parentToolUseId])).toEqual([["inner1", "agent1"], ["agent1", undefined]]);
  });

  it("records the preceding text block of the same API message as rationale (last 400 chars), else the agent's latest text this turn", () => {
    const s = fakeSession();
    s.feed(assistantBlocks("m1", [{ type: "text", text: "  I'll fix the null check in a.ts.  " }]));
    s.feed(assistantBlocks("m1", [toolUse("t1", "Edit", { file_path: "/tmp/a.ts" })]));
    s.feed(assistantBlocks("m1", [toolUse("t2", "Read", { file_path: "/tmp/b.ts" })]));
    s.feed(assistantBlocks("m2", [toolUse("t3", "Read", { file_path: "/tmp/c.ts" })]));
    const long = "x".repeat(1000) + " Let me run the tests.";
    s.feed(assistantBlocks("m3", [{ type: "text", text: long }, toolUse("t4", "Bash", { command: "npm test" })]));
    const by = (id: string) => s.events.find((e) => e.type === "tool_use" && e.id === id) as Extract<SessionEvent, { type: "tool_use" }>;
    expect(by("t1").rationale).toBe("I'll fix the null check in a.ts.");
    expect(by("t2").rationale).toBe("I'll fix the null check in a.ts.");
    // m2 has no text: the main agent's latest explanation (m1) still applies (text → Read → Edit, real CLI shape).
    expect(by("t3").rationale).toBe("I'll fix the null check in a.ts.");
    expect(by("t4").rationale!.length).toBeLessThanOrEqual(400);
    expect(by("t4").rationale!.startsWith("…")).toBe(true);
    expect(by("t4").rationale!.endsWith("Let me run the tests.")).toBe(true);
    // A subagent never inherits the main agent's text; it gets its own.
    s.feed(assistantBlocks("m4", [toolUse("s1", "Write", { file_path: "/tmp/d.ts" })], "agentX"));
    s.feed(assistantBlocks("m5", [{ type: "text", text: "Creating e.ts." }], "agentX"));
    s.feed(assistantBlocks("m6", [toolUse("s2", "Write", { file_path: "/tmp/e.ts" })], "agentX"));
    s.feed(assistantBlocks("m7", [toolUse("t5", "Edit", { file_path: "/tmp/a.ts" })]));
    expect(by("s1")).not.toHaveProperty("rationale");
    expect(by("s2").rationale).toBe("Creating e.ts.");
    expect(by("t5").rationale!.endsWith("Let me run the tests.")).toBe(true);
  });

  it("turn_end.toolFiles carries the tool_use ids per file; post-Bash files get the Bash id unless an edit explains them", () => {
    const s = fakeSession();
    // Absolute for the host (`D:\\tmp\\a.ts` on Windows): the edit tools' paths are resolved, the post-Bash ones arrive resolved.
    const [a, b] = [resolve("/tmp/a.ts"), resolve("/tmp/b.ts")];
    // Real CLI shape (2.1.303, Haiku): the text explaining the edit precedes a Read of the file, the Edit follows without text.
    s.feed(assistantBlocks("m0", [{ type: "text", text: "Now I'll update a.ts." }, toolUse("r0", "Read", { file_path: "/tmp/a.ts" })]));
    s.feed(assistantBlocks("m1", [toolUse("e1", "Edit", { file_path: "/tmp/a.ts" }), toolUse("e2", "Write", { file_path: "/tmp/a.ts" })]));
    s.feed(toolResult("e1", "ok"));
    s.feed(toolResult("e2", "ok"));
    s.feed(assistantBlocks("m1", [toolUse("b1", "Bash", { command: "sed -i '' s/x/y/ b.ts a.ts" })]));
    s.onBashFiles("b1", [a, b]);
    s.onBashSnapshot("b1");
    s.feed(assistantBlocks("m1", [toolUse("b2", "Bash", { command: "touch a.ts" })]));
    s.onBashFiles("b2", [a]);
    s.onBashSnapshot("b2");
    s.feed(result);
    const end = s.events.find((e) => e.type === "turn_end") as Extract<SessionEvent, { type: "turn_end" }>;
    const byPath = Object.fromEntries(end.toolFiles.map((f) => [f.path, f]));
    expect(byPath[a]).toEqual({ path: a, tools: ["Read", "Edit", "Write", "Bash"], count: 4, toolUseIds: ["e1", "e2", "b2"] });
    expect(byPath[b]).toEqual({ path: b, tools: ["Bash"], count: 1, toolUseIds: ["b1"] });
  });

  it("tool_result: 500-char preview + truncated; Bash keeps up to ~20k chars (never on the wire) and a test outcome", () => {
    const s = fakeSession();
    s.feed(assistantBlocks("m1", [toolUse("r1", "Read", { file_path: "/tmp/a.ts" }), toolUse("b1", "Bash", { command: "cd engine && npx vitest run" })]));
    s.feed(toolResult("r1", "y".repeat(800)));
    const out = "z".repeat(30_000) + "\n Test Files  1 failed | 3 passed (4)\n";
    s.feed(toolResult("b1", [{ type: "text", text: out }]));
    const [read, bash] = s.events.filter((e) => e.type === "tool_result") as Extract<SessionEvent, { type: "tool_result" }>[];
    expect(read!.preview).toHaveLength(500);
    expect(read!.truncated).toBe(true);
    expect(read).not.toHaveProperty("output");
    expect(read).not.toHaveProperty("testOutcome");
    expect(bash!.preview).toHaveLength(500);
    expect(bash!.output!.truncated).toBe(true);
    expect(bash!.output!.text.length).toBeLessThanOrEqual(20_100);
    expect(bash!.output!.text.endsWith("1 failed | 3 passed (4)\n")).toBe(true);
    expect(bash!.testOutcome).toBe("fail");

    s.feed(assistantBlocks("m2", [toolUse("b2", "Bash", { command: "ls" }), toolUse("b3", "Bash", { command: "swift test --package-path Core" })]));
    s.feed(toolResult("b2", "a\nb"));
    s.feed(toolResult("b3", "Exit code 1\nerror: build failed", true));
    const [ls, swift] = (s.events.filter((e) => e.type === "tool_result") as Extract<SessionEvent, { type: "tool_result" }>[]).slice(2);
    expect(ls).toEqual({ type: "tool_result", toolUseId: "b2", isError: false, preview: "a\nb" });
    expect(swift!.testOutcome).toBe("fail");
    expect(swift).not.toHaveProperty("output");
  });
});

// ------------------------------------------------------------------ calls the CLI skipped (§50)

describe("ClaudeSession SDK → events: a call the CLI skipped (2.1.345)", () => {
  const MARKER = "[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]";
  const results = (s: ReturnType<typeof fakeSession>) => s.events.filter((e) => e.type === "tool_result");

  it("marks only an error result that starts with the CLI's words", () => {
    const s = fakeSession();
    s.feed(assistantBlocks("m1", ["a", "b", "c", "d"].map((id) => toolUse(id, "Read", { file_path: "/tmp/x" }))));
    s.feed(toolResult("a", MARKER, true));
    s.feed(toolResult("b", [{ type: "text", text: MARKER }], true));
    s.feed(toolResult("c", `Exit code 1\n${MARKER}`, true));
    s.feed(toolResult("d", MARKER, false));
    expect(results(s).map((e) => [e.toolUseId, e.isError, e.skipped ?? null])).toEqual([["a", true, true], ["b", true, true], ["c", true, null], ["d", false, null]]);
  });

  it("a skipped test command has no test outcome", () => {
    const s = fakeSession();
    s.feed(assistantBlocks("m1", [toolUse("t1", "Bash", { command: "npm test" })]));
    s.feed(toolResult("t1", MARKER, true));
    expect(results(s)[0]).not.toHaveProperty("testOutcome");
  });

  it("a skipped edit is no edit: the file is the Bash call's that changed it, with the edit tool nowhere", () => {
    const s = fakeSession();
    const file = resolve("/tmp/note.txt");
    s.feed(assistantBlocks("m1", [toolUse("w1", "Write", { file_path: file, content: "x" }), toolUse("w2", "Write", { file_path: resolve("/tmp/other.txt"), content: "x" })]));
    s.feed(toolResult("w1", MARKER, true));
    s.feed(toolResult("w2", MARKER, true));
    s.feed(assistantBlocks("m2", [toolUse("b1", "Bash", { command: "echo x > note.txt" })]));
    s.onBashFiles("b1", [file]);
    s.onBashSnapshot("b1");
    s.feed(toolResult("b1", ""));
    s.feed(result);
    const end = s.events.find((e) => e.type === "turn_end")!;
    expect(end.toolFiles.map((f) => [f.path, f.tools, f.toolUseIds])).toEqual([[file, ["Bash"], ["b1"]]]);
  });

  it("a skipped second edit leaves the file to the command that changes it next, as the first edit came before an earlier command", () => {
    const s = fakeSession();
    const [a, b, c] = [resolve("/tmp/a.ts"), resolve("/tmp/b.ts"), resolve("/tmp/c.ts")];
    const edit = (id: string, file: string) => s.feed(assistantBlocks(`m-${id}`, [toolUse(id, "Edit", { file_path: file })]));
    const bash = (id: string, files: string[]) => {
      s.feed(assistantBlocks(`m-${id}`, [toolUse(id, "Bash", { command: "make" })]));
      s.onBashFiles(id, files);
      s.onBashSnapshot(id);
      s.feed(toolResult(id, ""));
    };
    edit("e1", a);
    s.feed(toolResult("e1", "ok"));
    bash("b1", [c]);
    edit("e2", a);
    s.feed(toolResult("e2", MARKER, true));
    // b.ts: an edit that ran since the last command still explains the file.
    edit("e3", b);
    s.feed(toolResult("e3", "ok"));
    edit("e4", b);
    s.feed(toolResult("e4", MARKER, true));
    bash("b2", [a, b]);
    s.feed(result);
    const end = s.events.find((e) => e.type === "turn_end")!;
    expect(end.toolFiles.map((f) => [f.path, f.tools, f.toolUseIds])).toEqual([[a, ["Edit", "Bash"], ["e1", "b2"]], [c, ["Bash"], ["b1"]], [b, ["Edit"], ["e3"]]]);
  });

  it("a command that changed nothing is a snapshot too: the next one that changes the edited file is its cause, unless the edit still ran then", () => {
    const s = fakeSession();
    const [a, b] = [resolve("/tmp/a.ts"), resolve("/tmp/b.ts")];
    s.feed(assistantBlocks("m1", [toolUse("e1", "Edit", { file_path: a })]));
    s.feed(toolResult("e1", "ok"));
    // The edit of b.ts is announced with the command and runs after it.
    s.feed(assistantBlocks("m2", [toolUse("b1", "Bash", { command: "make check" }), toolUse("e2", "Edit", { file_path: b })]));
    s.onBashSnapshot("b1");
    s.feed(toolResult("b1", ""));
    s.feed(toolResult("e2", "ok"));
    s.feed(assistantBlocks("m3", [toolUse("e3", "Edit", { file_path: a })]));
    s.feed(toolResult("e3", MARKER, true));
    s.feed(assistantBlocks("m4", [toolUse("b2", "Bash", { command: "make format" })]));
    s.onBashFiles("b2", [a, b]);
    s.onBashSnapshot("b2");
    s.feed(toolResult("b2", ""));
    s.feed(result);
    const end = s.events.find((e) => e.type === "turn_end")!;
    expect(end.toolFiles.map((f) => [f.path, f.tools, f.toolUseIds])).toEqual([[a, ["Edit", "Bash"], ["e1", "b2"]], [b, ["Edit"], ["e2"]]]);
  });

  it("an edit still running when a command changed files stays the cause of its file: one message with a command, an edit and a command", () => {
    const s = fakeSession();
    const [b, c] = [resolve("/tmp/b.ts"), resolve("/tmp/c.ts")];
    s.feed(assistantBlocks("m1", [toolUse("b1", "Bash", { command: "echo x > c.ts" }), toolUse("e1", "Edit", { file_path: b }), toolUse("b2", "Bash", { command: "true" })]));
    // The hooks as the CLI runs them: the first command wrote c.ts (files, then the snapshot), the edit changed b.ts while the second command ran.
    s.onBashFiles("b1", [c]);
    s.onBashSnapshot("b1");
    s.feed(toolResult("b1", ""));
    s.onBashFiles("b2", [b]);
    s.onBashSnapshot("b2");
    s.feed(toolResult("b2", ""));
    s.feed(toolResult("e1", "ok"));
    s.feed(result);
    const end = s.events.find((e) => e.type === "turn_end")!;
    expect(end.toolFiles.map((f) => [f.path, f.tools, f.toolUseIds])).toEqual([[b, ["Edit"], ["e1"]], [c, ["Bash"], ["b1"]]]);
  });
});

// ------------------------------------------------------------------ edits made while a command's files are worked out (§12)

describe("ClaudeSession: an edit made while the post-Bash hook compares its snapshots", () => {
  const SKIPPED = "[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]";
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach(removeDir));

  /** A session on a repository: `bash` announces a command, which writes `files`; `after` is its PostToolUse hook. */
  async function repoSession() {
    const dir = realpathSync(makeTempDir("rg-claude"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    const s = fakeSession(dir);
    const cp: GitCheckpoint = await openCheckpoint(dir);
    s.hookCtx.checkpoint = cp;
    s.hookCtx.checkpointTree = await cp.snapshot();
    s.hookCtx.windowMarginMs = 60_000;
    const hooks = buildHooks(s.hookCtx);
    const postBash = hooks.PostToolUse![1]!.hooks[0]!;
    const pre = (id: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "make" }, session_id: SID, transcript_path: "", cwd: dir, tool_use_id: id }) as unknown as HookInput;
    const before = (id: string) => hooks.PreToolUse![1]!.hooks[0]!(pre(id), id, { signal: new AbortController().signal });
    const after = (id: string) =>
      postBash({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "make" }, tool_response: {}, session_id: SID, transcript_path: "", cwd: dir, tool_use_id: id } as unknown as HookInput, id, { signal: new AbortController().signal });
    const bash = (id: string, ...files: string[]) => {
      s.feed(assistantBlocks(`m-${id}`, [toolUse(id, "Bash", { command: "make" })]));
      if (!s.hookCtx.toolWindows!.has(id)) openWindow(s.hookCtx, pre(id), "make"); // its start was seen (§31); `before` takes a baseline too
      for (const f of files) write(dir, f, `${id}\n`);
    };
    /** The edit of a subagent: announced, then (`ends`) written and answered. */
    const edit = (id: string, file: string) => s.feed(assistantBlocks(`m-${id}`, [toolUse(id, "Edit", { file_path: join(dir, file) })], "agentX"));
    const ends = (id: string, file: string) => {
      write(dir, file, `${id}\n`);
      s.feed(toolResult(id, "ok", false, "agentX"));
    };
    const causes = () => {
      s.feed(result);
      const end = s.events.filter((e) => e.type === "turn_end").at(-1)!;
      return Object.fromEntries(end.toolFiles.map((f) => [f.path.slice(dir.length + 1), f.toolUseIds]));
    };
    return { s, cp, dir, before, after, bash, edit, ends, causes };
  }

  it("stays the cause of its file for the next command; the command after that one is the cause of what it changes itself", async () => {
    const r = await repoSession();
    // before.ts: finished before the snapshot; running.ts: started before it, finished during the diff; during.ts: all of it during the diff.
    r.edit("e1", "before.ts");
    r.ends("e1", "before.ts");
    r.edit("e2", "running.ts");
    r.bash("b1", "made.ts");
    const diff = holdNextDiff(r.cp);
    const hook = r.after("b1");
    await diff.reached;
    r.ends("e2", "running.ts");
    r.edit("e3", "during.ts");
    r.ends("e3", "during.ts");
    diff.release();
    await hook;
    r.bash("b2", "before.ts");
    await r.after("b2");
    r.bash("b3", "running.ts", "during.ts");
    await r.after("b3");
    expect(r.causes()).toEqual({ "before.ts": ["e1", "b2"], "running.ts": ["e2", "b3"], "made.ts": ["b1"], "during.ts": ["e3", "b3"] });
  });

  it("an edit that starts and ends while the snapshot is taken stays the cause too: what had ended is read before it", async () => {
    const r = await repoSession();
    r.bash("b1", "made.ts");
    const snapshot = holdNextSnapshot(r.cp);
    const hook = r.after("b1");
    await snapshot.reached;
    r.edit("e1", "late.ts");
    r.ends("e1", "late.ts");
    snapshot.release();
    await hook;
    r.bash("b2");
    await r.after("b2");
    expect(r.causes()).toEqual({ "made.ts": ["b1"], "late.ts": ["e1"] });
  });

  it("an edit skipped during the diff leaves no mark: the next command is the cause of the file", async () => {
    const r = await repoSession();
    r.edit("e1", "a.ts");
    r.ends("e1", "a.ts");
    r.edit("e2", "a.ts");
    r.bash("b1", "made.ts");
    const diff = holdNextDiff(r.cp);
    const hook = r.after("b1");
    await diff.reached;
    r.s.feed(toolResult("e2", SKIPPED, true, "agentX"));
    diff.release();
    await hook;
    r.bash("b2", "a.ts");
    await r.after("b2");
    expect(r.causes()).toEqual({ "a.ts": ["e1", "b2"], "made.ts": ["b1"] });
  });

  it("a failed edit explains nothing: the command that changes the file after it is its cause, so it is not external; an edit that succeeded still explains it", async () => {
    const r = await repoSession();
    r.edit("e1", "a.ts");
    r.s.feed(toolResult("e1", "String to replace not found in file.", true, "agentX"));
    r.edit("e2", "b.ts");
    r.ends("e2", "b.ts");
    r.edit("e3", "b.ts");
    r.s.feed(toolResult("e3", "String to replace not found in file.", true, "agentX"));
    r.bash("b1", "a.ts");
    await r.after("b1");
    expect(r.causes()).toEqual({ "a.ts": ["b1"], "b.ts": ["e2"] });
    const end = r.s.events.find((e) => e.type === "turn_end")!;
    const a = end.toolFiles.find((f) => f.path.endsWith("a.ts"))!;
    expect(a.tools).toEqual(["Bash"]); // the edit that failed is no tool of it: its origin is the command's (§31)
    expect(originOf(a)).toBe("bash");
  });

  it("a snapshot that fails forgets no edit: the next one, compared with the tree before it, still finds the cause", async () => {
    const r = await repoSession();
    r.edit("e1", "a.ts");
    r.ends("e1", "a.ts");
    r.bash("b1");
    const snapshot = r.cp.snapshot;
    r.cp.snapshot = async () => {
      throw new Error("index.lock");
    };
    await r.after("b1");
    r.cp.snapshot = snapshot;
    r.bash("b2", "made.ts");
    await r.after("b2");
    r.bash("b3", "a.ts");
    await r.after("b3");
    expect(r.causes()).toEqual({ "a.ts": ["e1", "b3"], "made.ts": ["b2"] });
  });

  /** Waits for `p`, or until it had ample time to end: a hook that waits its turn does not. */
  const given = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);

  it("post-Bash hooks of parallel calls take turns: one that ends first takes no edit away from the one still comparing", async () => {
    const r = await repoSession();
    r.edit("e1", "edited.ts");
    r.ends("e1", "edited.ts");
    r.bash("b1", "one.ts");
    const diff = holdNextDiff(r.cp);
    const first = r.after("b1");
    await diff.reached;
    r.bash("b2", "two.ts");
    const second = r.after("b2");
    await given(second);
    diff.release();
    await Promise.all([first, second]);
    expect(r.causes()).toEqual({ "edited.ts": ["e1"], "one.ts": ["b1"], "two.ts": ["b2"] });
  });

  it("a snapshot that returns late never takes the place of a newer one", async () => {
    const r = await repoSession();
    r.bash("b1", "one.ts");
    const snapshot = holdNextSnapshot(r.cp);
    const first = r.after("b1");
    await snapshot.reached;
    r.edit("e1", "edited.ts");
    r.ends("e1", "edited.ts");
    r.bash("b2", "two.ts");
    const second = r.after("b2");
    await given(second);
    snapshot.release();
    await Promise.all([first, second]);
    r.bash("b3");
    await r.after("b3");
    expect(r.causes()).toEqual({ "one.ts": ["b1"], "edited.ts": ["e1"], "two.ts": ["b2"] });
  });

  it("a baseline that returns late never takes the place of a newer tree", async () => {
    const r = await repoSession();
    r.s.feed(assistantBlocks("m-b1", [toolUse("b1", "Bash", { command: "make" })]));
    const slow = holdNextSnapshot(r.cp);
    const baseline = r.before("b1");
    await slow.reached;
    await r.before("b2");
    r.bash("b2", "two.ts");
    await r.after("b2");
    slow.release();
    await baseline;
    await r.before("b3");
    r.bash("b3");
    await r.after("b3");
    expect(r.causes()).toEqual({ "two.ts": ["b2"] });
  });

  it("a baseline that returns after its turn does not reach the next one", async () => {
    const r = await repoSession();
    const late = holdNextSnapshot(r.cp);
    const old = r.before("b1");
    await late.reached;
    r.s.feed(result); // the turn is over: the next one takes its own baseline
    late.release();
    await old;
    expect(r.s.hookCtx.bashBaseTree).toBeUndefined();
  });

  it("a post-Bash hook that fails neither stops nor fails the one waiting for it; one that hangs holds up its own turn only", async () => {
    const r = await repoSession();
    const snapshot = r.cp.snapshot;
    let fail!: () => void;
    r.cp.snapshot = () => {
      r.cp.snapshot = snapshot;
      return new Promise((_, reject) => (fail = () => reject(new Error("index.lock"))));
    };
    r.bash("b1");
    const first = r.after("b1");
    await given(Promise.resolve());
    r.bash("b2", "two.ts");
    const second = r.after("b2");
    fail();
    expect(await Promise.all([first, second])).toEqual([{}, {}]);

    r.bash("b3", "three.ts");
    const diff = holdNextDiff(r.cp);
    const hung = r.after("b3");
    await diff.reached;
    expect(r.causes()).toEqual({ "two.ts": ["b2"] });
    (r.s.hookCtx as { checkpointTree?: string }).checkpointTree = await r.cp.snapshot();
    r.bash("b4", "four.ts");
    await r.after("b4"); // not behind b3
    expect(r.s.events.filter((e) => e.type === "tool_files").map((e) => e.toolUseId)).toContain("b4");
    diff.release();
    await hung;
  });

  it("a hook that waited past its turn's end forgets no edit of the next turn: that turn's next command is not the edited file's cause", async () => {
    const r = await repoSession();
    r.bash("b1");
    r.bash("b2");
    const diff = holdNextDiff(r.cp);
    write(r.dir, "one.ts", "1\n");
    const first = r.after("b1");
    await diff.reached;
    const queue = r.s.hookCtx.bashTurn!.queue;
    const queued = r.after("b2"); // a background subagent's: its turn ends while it waits
    while (r.s.hookCtx.bashTurn!.queue === queue) await new Promise((res) => setTimeout(res, 5));
    r.s.feed(result);
    r.s.nextTurn();
    await r.before("b3"); // the new turn's baseline
    r.edit("e1", "edited.ts");
    r.ends("e1", "edited.ts");
    diff.release();
    await Promise.all([first, queued]);
    r.bash("b3");
    await r.after("b3");
    expect(r.causes()["edited.ts"]).toEqual(["e1"]);
  });
});
