import { describe, expect, it, afterEach } from "vitest";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { parseTaskRead, taskReadRequest, TASK_READ_SYSTEM } from "../src/side/taskRead.js";
import { ONLY_TOOLS_REASON, SideQuery } from "../src/side/sideQuery.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { FakeSide, makeSideRepo, type SideScript } from "./helpers/fakeSide.js";
import { removeDir, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §75.2: `task_read` — Claude reads a task with one MCP server's tools (the fake side CLI only). */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const REF = "https://tasks.example.com/task/123/456";
const FIELDS = [{ name: "project", hint: "the task's project code" }, { name: "number" }];

/** A repository whose `.mcp.json` has the `tracker` server; the side CLI follows `script`. */
async function setup(script: SideScript, opts: { taskReadTimeoutMs?: number } = {}) {
  const dir = makeSideRepo("rg-taskread");
  dirs.push(dir);
  write(dir, ".mcp.json", JSON.stringify({ mcpServers: { tracker: { command: "tracker-mcp" } } }));
  const sides: FakeSide[] = [];
  const h = makeHarness({
    ...opts,
    sideQueryFactory: (o) => {
      const f = new FakeSide(o, script);
      sides.push(f);
      return f;
    },
  });
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, sides, dir };
}

async function decision(o: FakeSide["opts"], tool: string, input: Record<string, unknown> = {}): Promise<string | undefined> {
  const hook = new SideQuery(o).queryOptions().hooks!.PreToolUse![0]!.hooks[0] as HookCallback;
  const out = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, session_id: "s", transcript_path: "", cwd: o.cwd, tool_use_id: "t" } as unknown as HookInput, "t", { signal: new AbortController().signal });
  return (out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision;
}

describe("§75.2 parseTaskRead", () => {
  it("the first JSON object (one code fence stripped, a preamble allowed); strings only; a missing field is \"\"; limits", () => {
    expect(parseTaskRead('Here it is:\n```json\n{"title":" Fix the cart ","fields":{"project":"acme","number":7},"summary":"Do X"}\n```', ["project", "number", "other"])).toEqual({
      title: "Fix the cart",
      fields: { project: "acme", number: "", other: "" },
      summary: "Do X",
    });
    expect(parseTaskRead('I read it. {"title":"a {b}","fields":{}} and then {"title":"second"}', [])).toEqual({ title: "a {b}", fields: {}, summary: "" });
    expect(parseTaskRead('{"title": "x", "fields": {"constructor": 1}}', ["constructor"])!.fields).toEqual({ constructor: "" });
    const long = parseTaskRead(JSON.stringify({ title: "t".repeat(400), fields: { p: "p".repeat(300) }, summary: "s".repeat(5000) }), ["p"])!;
    expect([long.title.length, long.fields.p!.length, long.summary.length]).toEqual([300, 200, 4000]);
    expect(parseTaskRead("I could not find the task.", ["p"])).toBeNull();
    expect(parseTaskRead("{not json} [1, 2]", [])).toBeNull();
  });

  it("taskReadRequest: a ref, a server and a field list (names trimmed, kept once); anything else is bad", () => {
    expect(taskReadRequest(" #acme/7 ", " tracker ", [{ name: " project ", hint: "the\ncode" }, { name: "project" }, { name: "number" }])).toEqual({
      ref: "#acme/7",
      server: "tracker",
      fields: [{ name: "project", hint: "the code" }, { name: "number" }],
    });
    expect(taskReadRequest("x", "tracker", [])).toEqual({ ref: "x", server: "tracker", fields: [] });
    for (const [ref, server, fields] of [["", "tracker", []], ["x", " ", []], ["x", "tracker", undefined], ["x", "tracker", [{ name: "" }]], ["x", "tracker", [{ name: "a", hint: 3 }]], [7, "tracker", []]] as const) {
      expect(taskReadRequest(ref, server, fields)).toBeNull();
    }
  });
});

describe("§75.2 task_read", () => {
  it("a fresh read-only query with only the server's read tools answers the title, the fields and the summary", async () => {
    const { h, sides, dir } = await setup(() => ({ text: 'Done.\n```json\n{"title":"Cart total is wrong","fields":{"project":"acme"},"summary":"Fix the total."}\n```', cost: 0.003 }));
    const reply = await h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: FIELDS });
    expect(reply).toEqual({ type: "task_read", id: expect.any(String), title: "Cart total is wrong", fields: { project: "acme", number: "" }, summary: "Fix the total." });
    const o = sides[0]!.opts;
    // Not a fork of the chat: a fresh session in the project, no session file, no web, the user's MCP servers on.
    expect(o.forkFrom).toBeUndefined();
    expect(o.resume).toBeUndefined();
    expect(o.cwd).toBe(dir);
    expect(o.persistSession).toBe(false);
    expect(o.allowWeb).toBe(false);
    expect(o.mcp).toBeDefined();
    expect(o.system).toBe(TASK_READ_SYSTEM);
    expect(o.onlyTools).toEqual(["mcp__tracker__"]);
    expect(o.prompt).toContain(`Read this task: ${REF}`);
    expect(o.prompt).toContain('MCP server "tracker" (mcp__tracker__…)');
    expect(o.prompt).toContain("- project: the task's project code");
    expect(o.prompt).toContain("- number\n");
    // Only the tracker's reads run; no other tool, no write, no other server.
    expect(await decision(o, "mcp__tracker__get_task", { id: "456" })).toBe("allow");
    expect(await decision(o, "mcp__tracker__task")).toBe("allow");
    expect(await decision(o, "ToolSearch", { query: "select:mcp__tracker__get_task" })).toBe("allow");
    for (const tool of ["mcp__tracker__update_task", "mcp__tracker__add_comment", "mcp__other__get_task", "Read", "Bash", "Edit", "WebFetch", "Skill", "Agent"]) {
      expect(await decision(o, tool, { command: "ls", file_path: "x" }), tool).toBe("deny");
    }
    expect(await new SideQuery(o).queryOptions().canUseTool!("Read", { file_path: "x" }, { signal: new AbortController().signal, toolUseID: "t" } as never)).toEqual({ behavior: "deny", message: ONLY_TOOLS_REASON });
    // Nothing of the chat changed: no side thread; the cost on the side meter.
    expect((await h.engine.request({ type: "side_list" })).threads).toEqual([]);
    await h.settle();
    expect(h.engine.state.hud.sideCostUSD).toBeCloseTo(0.003);
  });

  it("refusals: bad_task_read, a server the project does not have, no JSON, the query's error, the timeout, side_limit", async () => {
    let script: ReturnType<SideScript> = { text: "I could not open the task." };
    const { h, sides, dir } = await setup(() => script, { taskReadTimeoutMs: 80 });
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "", fields: [] })).rejects.toThrow(/^bad_task_read$/);
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: "project" as never })).rejects.toThrow(/^bad_task_read$/);
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "jira", fields: FIELDS })).rejects.toThrow(/^task_read_failed:mcp_server_missing:jira$/);
    expect(sides).toHaveLength(0);
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: FIELDS })).rejects.toThrow(/^task_read_failed:no JSON in the answer$/);
    script = { text: "", error: "MCP server tracker failed to start\nmore" };
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: FIELDS })).rejects.toThrow(/^task_read_failed:MCP server tracker failed to start$/);
    // Held past the limit: stopped, refused `timeout`.
    script = { text: "{}", hold: true };
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: FIELDS })).rejects.toThrow(/^task_read_failed:timeout$/);
    expect(sides.at(-1)!.interrupted).toBe(true);
    // Three side questions running: the read is refused side_limit.
    for (let i = 0; i < 3; i++) await h.engine.request({ type: "side_ask", question: `q${i}` });
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: FIELDS })).rejects.toThrow(/^side_limit$/);
    // The `.mcp.json` server gone: refused before a query starts.
    write(dir, ".mcp.json", JSON.stringify({ mcpServers: {} }));
    const before = sides.length;
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: [] })).rejects.toThrow(/^task_read_failed:mcp_server_missing:tracker$/);
    expect(sides).toHaveLength(before);
  });

  it("no_project without a project", async () => {
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    await expect(h.engine.request({ type: "task_read", ref: REF, server: "tracker", fields: [] })).rejects.toThrow(/^no_project$/);
  });
});
