import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

// Sweep2 c.1: a tool call the user's Stop ended is `stoppedBy: "user"` (clients say "Stopped", not "Tool error").

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-stopped"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  write(dir, "README.md", "x\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

async function running(): Promise<Harness> {
  const dir = makeRepo();
  dirs.push(dir);
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  await h.engine.handle({ type: "send", text: "build it" });
  return h;
}

describe("calls ended by the user's Stop (sweep2 c.1)", () => {
  it("an error result after Stop is stoppedBy user; one before it and in the next turn is a plain error", async () => {
    const h = await running();
    h.session().emit({ type: "tool_use", id: "t-fail", name: "Bash", input: { command: "false" } });
    h.session().emit({ type: "tool_result", toolUseId: "t-fail", isError: true, preview: "exit 1" });
    h.session().emit({ type: "tool_use", id: "t-held", name: "Bash", input: { command: "npm run build" } });
    const stop = h.engine.handle({ type: "interrupt" });
    await h.settle();
    h.session().emit({ type: "tool_result", toolUseId: "t-held", isError: true, preview: "[Request interrupted by user for tool use]" });
    h.session().emitTurnEnd({ stopReason: "interrupted" });
    await stop;
    await h.waitFor((s) => s.gate.phase !== "running" && s.gate.phase !== "collecting", "turn ended");
    const results = h.ofType("tool_result");
    expect(results.map((r) => [r.toolUseId, r.stoppedBy ?? null])).toEqual([["t-fail", null], ["t-held", "user"]]);

    await h.engine.handle({ type: "send", text: "again" });
    h.session().emit({ type: "tool_use", id: "t-next", name: "Bash", input: { command: "false" } });
    h.session().emit({ type: "tool_result", toolUseId: "t-next", isError: true, preview: "exit 1" });
    expect(h.ofType("tool_result").find((r) => r.toolUseId === "t-next")?.stoppedBy).toBeUndefined();
  });

  it("deny & stop on a permission card marks the denied call stopped", async () => {
    const h = await running();
    h.session().emit({ type: "tool_use", id: "t-ask", name: "Bash", input: { command: "rm -rf build" } });
    h.session().emit({ type: "permission_request", requestId: "r1", toolName: "Bash", input: { command: "rm -rf build" }, toolUseId: "t-ask" });
    await h.waitFor((s) => (s.session.pendingPermissions ?? []).length === 1, "card");
    await h.engine.handle({ type: "permission_response", requestId: "r1", allow: false, interrupt: true });
    h.session().emit({ type: "tool_result", toolUseId: "t-ask", isError: true, preview: "The user doesn't want to proceed with this tool use." });
    expect(h.ofType("tool_result").find((r) => r.toolUseId === "t-ask")?.stoppedBy).toBe("user");
  });
});
