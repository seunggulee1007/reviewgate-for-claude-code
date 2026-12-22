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

  it("a turn Claude starts itself (a background task's end) keeps an unanswered question unless it asks anew", async () => {
    const { h } = await setup();
    await h.engine.handle({ type: "send", text: "go" });
    const s = h.session();
    s.emit({ type: "text_delta", text: "A 묶음으로 진행해도 될까요?" });
    s.emitTurnEnd({});
    await h.waitFor((st) => st.session.lastReplyQuestion === "A 묶음으로 진행해도 될까요?", "asked");
    s.emitAutoTurnStart({ trigger: "background" } as never);
    await h.waitFor(() => s.autoTurnAnswers.length === 1, "auto turn taken");
    expect(h.engine.state.gate.phase).toBe("running");
    expect(h.engine.state.session.lastReplyQuestion).toBe("A 묶음으로 진행해도 될까요?");
    s.emit({ type: "text_delta", text: "The background build finished." });
    s.emitTurnEnd({});
    await h.waitFor((st) => st.gate.phase !== "running" && st.gate.phase !== "collecting", "auto turn ends");
    expect(h.engine.state.session.lastReplyQuestion).toBe("A 묶음으로 진행해도 될까요?");
    // One that asks anew replaces it.
    s.emitAutoTurnStart({ trigger: "background" } as never);
    await h.waitFor(() => s.autoTurnAnswers.length === 2, "second auto turn");
    s.emit({ type: "text_delta", text: "The tests failed. Should I fix them first?" });
    s.emitTurnEnd({});
    await h.waitFor((st) => st.session.lastReplyQuestion === "Should I fix them first?", "asked anew");
  });

  it("stays with its chat: gone in another chat, back with it, and after a restart", async () => {
    const { h, dir } = await setup();
    await h.engine.handle({ type: "send", text: "go" });
    h.session().emit({ type: "text_delta", text: "Shall I split it?" });
    h.session().emitTurnEnd({});
    await h.waitFor((st) => st.session.lastReplyQuestion === "Shall I split it?" && st.gate.phase === "idle", "asked");
    await h.settle();
    const first = h.engine.state.sessions.currentId!; // the id the CLI reported
    await h.engine.request({ type: "session_new" });
    await h.waitFor((x) => x.session.open && !x.session.starting && x.sessions.currentId !== first, "second chat");
    expect(h.engine.state.session.lastReplyQuestion).toBeNull();
    await h.engine.request({ type: "session_open", sessionId: first });
    await h.waitFor((x) => x.sessions.currentId === first && x.session.open && !x.session.starting, "first chat again");
    expect(h.engine.state.session.lastReplyQuestion).toBe("Shall I split it?");
    await h.engine.dispose();
    const again = makeHarness();
    harnesses.push(again);
    await again.hello();
    await again.open(dir);
    if (again.engine.state.sessions.currentId !== first) {
      await again.engine.request({ type: "session_open", sessionId: first });
      await again.waitFor((x) => x.sessions.currentId === first, "first chat after a restart");
    }
    expect(again.engine.state.session.lastReplyQuestion).toBe("Shall I split it?");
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
