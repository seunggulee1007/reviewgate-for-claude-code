import { afterEach, describe, expect, it } from "vitest";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

async function setup(): Promise<{ h: Harness; dir: string }> {
  const dir = realpathSync(makeTempDir("rg-ask"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  write(dir, "a.txt", "a\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}

describe("session.lastReplyQuestion (§58.1)", () => {
  it("is the question the turn's last reply ends with — the text after its last tool call — and clears with the next send", async () => {
    const { h, dir } = await setup();
    expect(h.engine.state.session.lastReplyQuestion).toBeNull();
    await h.engine.handle({ type: "send", text: "split the change" });
    const s = h.session();
    s.emit({ type: "text_delta", text: "Shall I edit a.txt first?" });
    s.emit({ type: "tool_use", id: "e1", name: "Edit", input: { file_path: join(dir, "a.txt") }, file: join(dir, "a.txt") });
    write(dir, "a.txt", "b\n");
    s.emit({ type: "tool_result", toolUseId: "e1", isError: false, preview: "ok" });
    s.emit({ type: "text_delta", text: "a.txt를 고쳤어요.\n\nA 묶음으로 묶어서 진행해도 될까요?" });
    s.emitTurnEnd({ toolFiles: [{ path: join(dir, "a.txt"), tools: ["Edit"], count: 1, toolUseIds: ["e1"] }] });
    await h.waitFor((st) => st.gate.phase === "reviewing", "reviewing");
    expect(h.engine.state.session.lastReplyQuestion).toBe("A 묶음으로 묶어서 진행해도 될까요?");
    await h.engine.handle({ type: "send", text: "네", acceptPending: true });
    expect(h.engine.state.session.lastReplyQuestion).toBeNull();
    s.emit({ type: "text_delta", text: "Shall I go on? Done — everything is in." });
    s.emitTurnEnd({});
    await h.waitFor((st) => st.gate.phase !== "running" && st.gate.phase !== "collecting", "idle");
    expect(h.engine.state.session.lastReplyQuestion).toBeNull();
  });

  it("an interrupted turn asks nothing", async () => {
    const { h } = await setup();
    await h.engine.handle({ type: "send", text: "go" });
    h.session().emit({ type: "text_delta", text: "Should I" });
    h.session().emit({ type: "text_delta", text: " continue?" });
    h.session().emitTurnEnd({ stopReason: "interrupted" });
    await h.waitFor((st) => st.gate.phase !== "running" && st.gate.phase !== "collecting", "idle");
    expect(h.engine.state.session.lastReplyQuestion).toBeNull();
  });
});
