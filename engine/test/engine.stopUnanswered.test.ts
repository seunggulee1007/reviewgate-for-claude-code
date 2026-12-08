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
});
