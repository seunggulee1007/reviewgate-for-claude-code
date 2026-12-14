import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeRepo, removeDir } from "./helpers/repo.js";

// docs/PROTOCOL.md §50 / §3: while Claude's question waits for the user, `hud.activity` says so — not that the call planned
// next to it (which the CLI does not run) is running.

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

async function running(): Promise<Harness> {
  const dir = realpathSync(makeRepo());
  dirs.push(dir);
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  await h.engine.handle({ type: "send", text: "go" });
  return h;
}

const WAITING = { kind: "working", waitingFor: "answer" };
const input = { questions: [{ question: "Which color?", header: "Color", options: [{ label: "red" }, { label: "blue" }] }] };

function ask(h: Harness): void {
  const s = h.session();
  s.emit({ type: "activity", kind: "tool_start", toolName: "AskUserQuestion" });
  s.emit({ type: "tool_use", id: "q1", name: "AskUserQuestion", input });
  s.emit({ type: "permission_request", requestId: "r1", toolName: "AskUserQuestion", input, toolUseId: "q1" });
}

describe("hud.activity while Claude's question waits (§50)", () => {
  it("waits for the answer, whatever call was announced next to it, until the question is answered", async () => {
    const h = await running();
    const s = h.session();
    ask(h);
    await h.settle();
    expect(h.engine.state.hud.activity).toEqual(WAITING);
    s.emit({ type: "tool_use", id: "w1", name: "Write", input: { file_path: "note.txt" } });
    s.emit({ type: "activity", kind: "tool_start", toolName: "Write", detail: "note.txt" });
    await h.settle();
    expect(h.states.at(-1)!.hud.activity).toEqual(WAITING);

    await h.engine.handle({ type: "permission_response", requestId: "r1", allow: true, updatedInput: { ...input, answers: { "Which color?": "blue" } } });
    await h.settle();
    expect(h.states.at(-1)!.hud.activity).toEqual({ kind: "working" }); // never "Write note.txt": that call did not run
    s.emit({ type: "activity", kind: "tool_end", toolName: "AskUserQuestion" });
    s.emit({ type: "activity", kind: "tool_end", toolName: "Write" });
    s.emit({ type: "activity", kind: "tool_start", toolName: "Write", detail: "color.txt" });
    expect(h.engine.state.hud.activity).toEqual({ kind: "tool", toolName: "Write", detail: "color.txt" });
  });

  it("a question the CLI withdrew no longer waits", async () => {
    const h = await running();
    ask(h);
    h.session().emit({ type: "permission_cancelled", requestId: "r1" });
    expect(h.engine.state.hud.activity).toEqual({ kind: "working" });
  });

  it("a question withdrawn after the turn went idle leaves it idle", async () => {
    const h = await running();
    ask(h);
    h.session().emit({ type: "activity", kind: "idle" });
    h.session().emit({ type: "permission_cancelled", requestId: "r1" });
    expect(h.engine.state.hud.activity).toEqual({ kind: "idle" });
  });

  it("an ordinary permission card keeps the activity of its call", async () => {
    const h = await running();
    const s = h.session();
    s.emit({ type: "activity", kind: "tool_start", toolName: "Bash", detail: "npm publish" });
    s.emit({ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm publish" } });
    s.emit({ type: "permission_request", requestId: "r2", toolName: "Bash", input: { command: "npm publish" }, toolUseId: "b1" });
    const bash = { kind: "tool", toolName: "Bash", detail: "npm publish" };
    expect(h.engine.state.hud.activity).toEqual(bash);
    await h.engine.handle({ type: "permission_response", requestId: "r2", allow: true });
    expect(h.engine.state.hud.activity).toEqual(bash);
  });

  it("an Agent call planned next to the question is not worked on or waited for", async () => {
    const h = await running();
    const s = h.session();
    ask(h);
    s.emit({ type: "tool_use", id: "ag1", name: "Agent", input: { description: "look", prompt: "p" } });
    s.emit({ type: "activity", kind: "subagent_start", toolName: "Agent", detail: "look" });
    expect(h.engine.state.hud.activity).toEqual(WAITING);
    expect(h.engine.state.hud.waitingOnAgents).toBeNull();
  });

  it("agents that really run keep their activity: a subagent's own question, and a foreground agent at work", async () => {
    const h = await running();
    const s = h.session();
    s.emit({ type: "tool_use", id: "ag1", name: "Agent", input: { description: "look", prompt: "p" } });
    s.emit({ type: "activity", kind: "subagent_start", toolName: "Agent", detail: "look" });
    s.emit({ type: "agent_signal", signal: { kind: "task_started", taskId: "task-1", toolUseId: "ag1", description: "look", taskType: "local_agent", isBackground: false } });
    const working = { kind: "subagent", toolName: "Agent", detail: "look" };
    s.emit({ type: "permission_request", requestId: "r3", toolName: "AskUserQuestion", input, toolUseId: "q9", agent: { agentId: "task-1" } });
    expect(h.engine.state.hud.activity).toEqual(working);
    s.emit({ type: "permission_request", requestId: "r1", toolName: "AskUserQuestion", input, toolUseId: "q1" });
    expect(h.engine.state.hud.activity).toEqual(working);
    expect(h.engine.state.hud.waitingOnAgents).toMatchObject({ count: 1 });
    await h.engine.handle({ type: "permission_response", requestId: "r1", allow: true, updatedInput: input });
    expect(h.engine.state.hud.activity).toEqual(working);
  });

  it("a background agent stays listed as running while the main question waits", async () => {
    const h = await running();
    const s = h.session();
    s.emit({ type: "tool_use", id: "ag1", name: "Agent", input: { description: "look", prompt: "p", run_in_background: true } });
    s.emit({ type: "agent_signal", signal: { kind: "task_started", taskId: "task-1", toolUseId: "ag1", description: "look", taskType: "local_agent", isBackground: true } });
    ask(h);
    expect(h.engine.state.hud.activity).toEqual(WAITING);
    expect(h.engine.state.hud.agents.map((a) => [a.toolUseId, a.status])).toEqual([["ag1", "running"]]);
  });
});
