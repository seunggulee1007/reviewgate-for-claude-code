import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type FakeClaudeSession, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** §28: a Stop the CLI never answered ended that CLI (`closed {reason: "interrupt_unanswered"}`): the chat goes on. */

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-stop-unanswered"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, "README.md", "# acme\n");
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

/** What ClaudeSession does when its interrupt is never answered: the turn ends interrupted, then the CLI is gone. */
function neverAnswers(s: FakeClaudeSession): void {
  s.interrupt = async () => {
    s.interrupts += 1;
    s.emitTurnEnd({ stopReason: "interrupted" });
    s.emit({ type: "closed", code: 0, reason: "interrupt_unanswered" });
  };
}

describe("a Stop the CLI never answered (§28)", () => {
  it("the turn ends stopped, the conversation is resumed at once (auto restart off too) and the next message goes to it", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const h = makeHarness({ autoRestartDelayMs: 60_000 });
    harnesses.push(h);
    await h.hello({ autoRestartSession: false });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "make the cart total include tax" });
    h.session().emitSessionInfo({ sessionId: "sess-1" });
    write(dir, "README.md", "# acme\n\nTotals include tax.\n");
    h.session().emit({ type: "tool_use", id: "toolu_1", name: "Edit", input: { file_path: join(dir, "README.md") }, file: join(dir, "README.md") });
    h.session().emit({ type: "tool_result", toolUseId: "toolu_1", isError: false, preview: "updated" });
    neverAnswers(h.session());
    await h.engine.handle({ type: "interrupt" });
    const s = await h.waitFor((x) => x.session.open && !x.session.starting && h.sessions.length === 2 && x.gate.phase === "reviewing", "resumed");
    expect(h.sessions[0]!.interrupts).toBe(1);
    expect(h.sessions[1]!.opts.settings.resumeSessionId).toBe("sess-1");
    expect(h.ofType("turn_end").map((e) => e.stopReason)).toEqual(["interrupted"]);
    expect(s.changedFiles.map((f) => f.path)).toEqual(["README.md"]); // collected like any stopped turn
    expect(h.ofType("error")).toEqual([]);
    expect(s.lastError).toBeNull();
    await h.engine.handle({ type: "send", text: "now round to cents" });
    expect(h.sessions[1]!.sends).toHaveLength(1);
    expect(h.sessions[1]!.sends[0]!.text).toContain("now round to cents");
    expect(h.sessions[0]!.sends).toHaveLength(1);
  });

  it("a message put into the turn (Stop and send right behind it) reaches the resumed CLI once, before the new one", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const h = makeHarness({ autoRestartDelayMs: 60_000 });
    harnesses.push(h);
    await h.hello({ autoRestartSession: false });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "make the cart total include tax" });
    h.session().emitSessionInfo({ sessionId: "sess-1" });
    const first = h.session();
    // What ClaudeSession does for a plain Stop it got no answer to: what still waits leaves the turn for the resumed CLI.
    first.interrupt = async () => {
      first.interrupts += 1;
      first.emit({ type: "steer_withdrawn", uuid: "steer-1", resend: true });
      first.emitTurnEnd({ stopReason: "interrupted" });
      first.emit({ type: "closed", code: 0, reason: "interrupt_unanswered" });
    };
    // "중단하고 보내기" right after the steer: all three on the main lane, none awaited before the next is handed in.
    const steered = h.engine.handle({ type: "steer", text: "and round to cents", mentions: ["README.md"] });
    const stopped = h.engine.handle({ type: "interrupt" });
    await Promise.all([steered, stopped]);
    expect(first.steers).toHaveLength(1);
    await h.waitFor((x) => x.session.open && !x.session.starting && h.sessions.length === 2 && (x.gate.phase === "idle" || x.gate.phase === "reviewing"), "resumed");
    expect(h.states.at(-1)!.session.steering).toEqual([]);
    // Its row came with the stopped turn, once, as a message Claude did not read before the stop would.
    const rows = h.ofType("user_message").filter((e) => e.text === "and round to cents");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.steered).toBe(true);
    await h.engine.request({ type: "send", text: "show the total with two decimals" });
    const sent = h.sessions[1]!.sends;
    expect(sent).toHaveLength(1);
    const text = sent[0]!.text;
    expect(text.split("and round to cents")).toHaveLength(2); // once
    expect(text).toContain("Referenced files: @README.md");
    expect(text.indexOf("and round to cents")).toBeLessThan(text.indexOf("show the total with two decimals"));
    expect(h.ofType("user_message").filter((e) => e.text === "and round to cents")).toHaveLength(1);
    // Given once: the message after it goes alone.
    h.sessions[1]!.emitTurnEnd({ stopReason: "end_turn" });
    await h.waitFor((x) => x.gate.phase === "idle", "collected");
    await h.engine.request({ type: "send", text: "thanks" });
    expect(h.sessions[1]!.sends).toHaveLength(2);
    expect(h.sessions[1]!.sends[1]!.text).not.toContain("and round to cents");
  });

  it("a Stop that takes messages back (takeBack) returns them to the client and does not also resend them", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const h = makeHarness({ autoRestartDelayMs: 60_000 });
    harnesses.push(h);
    await h.hello({ autoRestartSession: false });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "make the cart total include tax" });
    h.session().emitSessionInfo({ sessionId: "sess-1" });
    const first = h.session();
    first.cancelQueued = true;
    first.interruptTakingBack = async () => {
      first.interruptsTakingBack += 1;
      first.emit({ type: "steer_withdrawn", uuid: "steer-1" });
      first.emitTurnEnd({ stopReason: "interrupted" });
      first.emit({ type: "closed", code: 0, reason: "interrupt_unanswered" });
      return ["steer-1"];
    };
    await h.engine.handle({ type: "steer", text: "and round to cents" });
    const reply = await h.engine.request({ type: "interrupt", takeBack: true });
    expect(reply).toMatchObject({ type: "interrupted", takenBack: [{ id: "steer-1", text: "and round to cents" }] });
    await h.waitFor((x) => x.session.open && !x.session.starting && h.sessions.length === 2 && (x.gate.phase === "idle" || x.gate.phase === "reviewing"), "resumed");
    expect(h.ofType("user_message").filter((e) => e.text === "and round to cents")).toEqual([]);
    await h.engine.request({ type: "send", text: "show the total with two decimals" });
    expect(h.sessions[1]!.sends[0]!.text).not.toContain("and round to cents");
  });
});
