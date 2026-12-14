import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TranscriptItem } from "../src/protocol.js";
import { sessionTranscriptPath } from "../src/review/sessions.js";
import { agentHistoryFromRows } from "../src/session/agentHistoryRows.js";
import { chatExportText } from "../src/session/exportChat.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeRepo, removeDir, write } from "./helpers/repo.js";

// docs/PROTOCOL.md §50: a call planned next to an AskUserQuestion that the CLI (2.1.345) never ran is `skipped: true` —
// no tool error, no failed command, no edit, no failed agent.

const MARKER = "[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]";

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

async function opened(dir?: string): Promise<{ h: Harness; dir: string }> {
  const repo = dir ?? realpathSync(makeRepo());
  if (!dir) dirs.push(repo);
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(repo);
  return { h, dir: repo };
}

async function running(): Promise<{ h: Harness; dir: string }> {
  const o = await opened();
  await o.h.engine.handle({ type: "send", text: "go" });
  return o;
}

const rows = (dir: string) => readFileSync(sessionTranscriptPath(join(dir, ".git"), "sess-1"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

describe("calls the CLI skipped (§50)", () => {
  it("the event, the kept row and the restored row say `skipped`; a plain error does not", async () => {
    const { h, dir } = await running();
    const s = h.session();
    s.emit({ type: "tool_use", id: "t-skip", name: "Write", input: { file_path: join(dir, "note.txt") }, file: join(dir, "note.txt") });
    s.emit({ type: "tool_result", toolUseId: "t-skip", isError: true, preview: MARKER, skipped: true });
    s.emit({ type: "tool_use", id: "t-fail", name: "Bash", input: { command: "false" } });
    s.emit({ type: "tool_result", toolUseId: "t-fail", isError: true, preview: "exit 1" });
    write(dir, "README.md", "changed\n");
    s.emitTurnEnd();
    await h.waitFor((x) => x.gate.phase === "reviewing", "reviewing");
    const expected = [["t-skip", true], ["t-fail", null]];
    expect(h.ofType("tool_result").map((r) => [r.toolUseId, r.skipped ?? null])).toEqual(expected);
    expect(rows(dir).filter((r) => r.kind === "tool_result").map((r) => [r.toolUseId, r.skipped ?? null])).toEqual(expected);
    await h.engine.dispose();

    const { h: b } = await opened(dir);
    const restored = b.ofType("transcript_restore")[0]!.items.filter((r): r is Extract<TranscriptItem, { kind: "tool_result" }> => r.kind === "tool_result");
    expect(restored.map((r) => [r.toolUseId, r.skipped ?? null])).toEqual(expected);
  });

  it("stopping the turn afterwards does not call a skipped call stopped by the user", async () => {
    const { h } = await running();
    h.session().emit({ type: "tool_use", id: "t-skip", name: "Bash", input: { command: "npm test" } });
    const stop = h.engine.handle({ type: "interrupt" });
    await h.settle();
    h.session().emit({ type: "tool_result", toolUseId: "t-skip", isError: true, preview: MARKER, skipped: true });
    h.session().emitTurnEnd({ stopReason: "interrupted" });
    await stop;
    const r = h.ofType("tool_result")[0]!;
    expect([r.skipped, r.stoppedBy]).toEqual([true, undefined]);
  });

  it("a skipped command is not in the turn summary; a failed one is", async () => {
    const { h, dir } = await running();
    const s = h.session();
    for (const [id, command, skipped] of [["b-skip", "npm test", true], ["b-fail", "npm run lint", false]] as const) {
      s.emit({ type: "tool_use", id, name: "Bash", input: { command } });
      s.emit({ type: "tool_result", toolUseId: id, isError: true, preview: skipped ? MARKER : "exit 1", ...(skipped ? { skipped: true as const } : {}) });
    }
    write(dir, "README.md", "changed\n");
    s.emitTurnEnd();
    await h.waitFor((x) => x.gate.phase === "reviewing", "reviewing");
    expect(h.ofType("turn_summary").at(-1)!.commands.map((c) => c.toolUseId)).toEqual(["b-fail"]);
  });

  it("a skipped edit is no edit: a command that then changes the file is its only cause", async () => {
    const { h, dir } = await running();
    const s = h.session();
    const file = join(dir, "README.md");
    s.emit({ type: "tool_use", id: "w-skip", name: "Write", input: { file_path: file }, file });
    await h.settle();
    expect(h.engine.state.hud.turnFiles).toBe(1);
    s.emit({ type: "tool_result", toolUseId: "w-skip", isError: true, preview: MARKER, skipped: true });
    await h.settle();
    expect(h.engine.state.hud.turnFiles).toBe(0);
    s.emit({ type: "tool_use", id: "b1", name: "Bash", input: { command: "echo changed > README.md" } });
    write(dir, "README.md", "changed\n");
    s.emit({ type: "tool_files", toolUseId: "b1", files: [file] });
    s.emit({ type: "tool_result", toolUseId: "b1", isError: false, preview: "" });
    await h.settle();
    // The session dying mid-turn leaves the engine's own attribution as the review's.
    s.emit({ type: "closed", code: 1 });
    await h.waitFor((x) => x.gate.phase === "reviewing", "reviewing");
    const changed = h.engine.state.changedFiles.find((f) => f.path === "README.md")!;
    expect([changed.tools, changed.toolUseIds, changed.origin]).toEqual([["Bash"], ["b1"], "bash"]);
  });

  it("a skipped Agent call leaves no agent behind, live or rebuilt from the rows", async () => {
    const { h } = await running();
    h.session().emit({ type: "tool_use", id: "ag-skip", name: "Agent", input: { description: "look", prompt: "p" } });
    h.session().emit({ type: "tool_result", toolUseId: "ag-skip", isError: true, preview: MARKER, skipped: true });
    await h.settle();
    expect(h.engine.state.hud.agents).toEqual([]);
    expect(h.engine.state.hud.subagentDepth).toBe(0);
    const at = "2026-12-14T00:00:00.000Z";
    const kept = (skipped: boolean): TranscriptItem[] => [
      { at, turn: 1, kind: "tool_use", id: "ag", name: "Agent", input: { description: "look" } },
      { at, turn: 1, kind: "tool_result", toolUseId: "ag", isError: true, preview: MARKER, ...(skipped ? { skipped: true as const } : {}) },
    ];
    expect(agentHistoryFromRows(kept(true), (p) => p)).toEqual([]);
    expect(agentHistoryFromRows(kept(false), (p) => p).map((n) => n.status)).toEqual(["failed"]);
  });

  it("/export writes the CLI's words without \"Error:\"", () => {
    const at = "2026-12-14T00:00:00.000Z";
    const text = chatExportText([
      { at, turn: 1, kind: "tool_use", id: "w", name: "Write", input: { file_path: "note.txt" } },
      { at, turn: 1, kind: "tool_result", toolUseId: "w", isError: true, preview: MARKER, skipped: true },
    ]);
    expect(text).toContain("⎿  [Tool call skipped:");
    expect(text).not.toContain("Error:");
  });
});
