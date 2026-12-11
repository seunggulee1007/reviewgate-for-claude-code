import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionTranscriptPath } from "../src/review/sessions.js";
import type { BackgroundTask } from "../src/protocol.js";
import type { ReviewGate } from "../src/review/gate.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md §52 — background work at the engine level: the live task list (`state.session.backgroundTasks`),
 * `task_stop` / `task_background` / `task_output`, a turn Claude starts itself taken as a review turn (its events held
 * until snapshot A), and A kept across turns while a background process may write (§52.1).
 */

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-bg"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, "README.md", "line1\n");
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

async function opened(opts: Parameters<typeof makeHarness>[0] = {}): Promise<{ h: Harness; dir: string; id: string }> {
  const dir = makeRepo();
  dirs.push(dir);
  const h = makeHarness(opts);
  harnesses.push(h);
  await h.hello();
  const id = (await h.open(dir)).sessions.currentId!;
  return { h, dir, id };
}

const rowsOf = (dir: string, id: string) =>
  readFileSync(sessionTranscriptPath(join(dir, ".git"), id), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

const task = (over: Partial<BackgroundTask> = {}): BackgroundTask => ({
  taskId: "b1", kind: "bash", description: "npm run build", toolUseId: "toolu_bg", turn: null, startedAt: "2026-11-05T04:00:00.000Z", hasOutput: true, ...over,
});

/** Turn 1: Claude starts `npm run build` in the background and edits a.txt; the build is still running at the end. */
async function turnWithBackgroundTask(h: Harness, dir: string, id: string): Promise<void> {
  await h.engine.handle({ type: "send", text: "빌드 돌려 놓고 a.txt 고쳐줘" });
  h.session().emitSessionInfo();
  h.session().emit({ type: "tool_use", id: "toolu_bg", name: "Bash", input: { command: "npm run build", run_in_background: true } });
  h.session().emit({ type: "background_tasks", tasks: [task()] });
  write(dir, "a.txt", "a\n");
  h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "a.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_w"] }] });
  await h.waitFor((s) => s.gate.phase === "reviewing", "turn 1 collected");
}

describe("§52 background tasks", () => {
  it("the live list carries the turn of the call that started it and empties with the session", async () => {
    const { h, dir, id } = await opened();
    await turnWithBackgroundTask(h, dir, id);
    expect(h.engine.state.session.backgroundTasks).toEqual([task({ turn: 1 })]);
    h.session().emit({ type: "background_tasks", tasks: [] });
    await h.settle();
    expect(h.engine.state.session.backgroundTasks).toEqual([]);
    h.session().emit({ type: "background_tasks", tasks: [task()] });
    await h.settle();
    expect(h.engine.state.session.backgroundTasks).toHaveLength(1);
    h.session().emit({ type: "closed", code: 0 });
    await h.settle();
    expect(h.engine.state.session.backgroundTasks).toEqual([]);
  });

  it("task_stop, task_background (Ctrl+B) and task_output, with their refusals", async () => {
    const { h, dir, id } = await opened();
    await turnWithBackgroundTask(h, dir, id);
    const fake = h.session();
    await expect(h.engine.request({ type: "task_stop", taskId: "nope" })).rejects.toThrow(/task_unknown/);
    await h.engine.request({ type: "task_stop", taskId: "b1" });
    expect(fake.stopTasks).toEqual(["b1"]);
    fake.stopTaskResult = new Error("no such task");
    await expect(h.engine.request({ type: "task_stop", taskId: "b1" })).rejects.toThrow(/^task_stop_failed:no such task$/);

    expect(await h.engine.request({ type: "task_background", toolUseId: "toolu_run" })).toMatchObject({ type: "task_background", moved: true });
    fake.backgroundResult = false;
    expect(await h.engine.request({ type: "task_background" })).toMatchObject({ moved: false });
    expect(fake.backgroundCalls).toEqual(["toolu_run", undefined]);
    fake.backgroundResult = new Error("background tasks are disabled");
    await expect(h.engine.request({ type: "task_background" })).rejects.toThrow(/^task_background_failed:background tasks are disabled$/);
    fake.backgroundWorkOn = false;
    await expect(h.engine.request({ type: "task_background" })).rejects.toThrow(/^background_off$/);

    await expect(h.engine.request({ type: "task_output", taskId: "b1" })).rejects.toThrow(/^no_output$/);
    const out = join(makeTempDir("rg-bg-out"), "b1.output");
    dirs.push(join(out, ".."));
    write(join(out, ".."), "b1.output", `${"x".repeat(70 * 1024)}\nbuild ok\n`);
    fake.taskFiles.set("b1", out);
    fake.liveTasks.add("b1");
    const reply = await h.engine.request({ type: "task_output", taskId: "b1" });
    expect(reply).toMatchObject({ type: "task_output", taskId: "b1", truncated: true, running: true });
    expect((reply as { text: string }).text.endsWith("build ok\n")).toBe(true);
    expect((reply as { text: string }).text.length).toBe(64 * 1024);
  });
});

describe("§52.1 a turn Claude starts itself", () => {
  it("is a review turn: its events wait for snapshot A, an auto_turn row opens it, and what the build wrote after B is in its review", async () => {
    const { h, dir, id } = await opened();
    await turnWithBackgroundTask(h, dir, id);
    await h.engine.request({ type: "accept", paths: ["a.txt"] });
    // The build ends after the review: it wrote b.txt; then Claude goes on by itself.
    write(dir, "b.txt", "built\n");
    h.session().emit({ type: "background_tasks", tasks: [] });
    const t = { taskId: "b1", description: "npm run build", status: "completed", summary: "Background command \"npm run build\" completed (exit code 0)" };
    h.session().emitAutoTurnStart({ trigger: "background", task: t });
    // The CLI's text before the engine is ready belongs to the turn it opens (never an unprompted row).
    h.session().emit({ type: "text_delta", text: "빌드가 끝났어요. " });
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "auto turn taken");
    const running = h.engine.state;
    expect(running.gate.phase).toBe("running");
    // §54: the session's hooks count the turn from its own start (the review keeps A: a.txt is still in it).
    const own = (h.engine as unknown as { gate: ReviewGate }).gate.runningTurnStart;
    expect(own).not.toBe(running.gate.turnStartTree);
    expect(h.session().autoTurnAnswers).toEqual([{ ok: true, tree: own }]);
    expect(h.ofType("auto_turn")).toEqual([{ type: "auto_turn", turn: 2, trigger: "background", task: t }]);
    expect(running.session.externalTurn).toBeNull();
    write(dir, "c.txt", "fix\n");
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "c.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_c"] }] });
    const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.some((f) => f.path === "c.txt"), "auto turn collected");
    // A was kept (a background task ran since the last B): b.txt is in the review (nothing of Claude's explains it), a.txt
    // stays accepted, c.txt is the turn's own edit.
    expect(s.changedFiles.map((f) => [f.path, f.state, f.origin])).toEqual([["a.txt", "accepted", "tool"], ["b.txt", "pending", "external"], ["c.txt", "pending", "tool"]]);
    const rows = rowsOf(dir, id).map((r) => [r.kind, r.turn]);
    expect(rows).toContainEqual(["auto_turn", 2]);
    expect(rowsOf(dir, id).find((r) => r.kind === "assistant_text" && r.turn === 2)).toMatchObject({ text: "빌드가 끝났어요." });
    expect(rowsOf(dir, id).some((r) => r.unprompted === true)).toBe(false);
    expect(h.engine.state.session.checkpoints!.map((c) => [c.turn, c.prompt])).toContainEqual([2, "[auto] background task ended: npm run build"]);
  });

  it("a scheduled run (/loop) waits for the collection in flight; the input is closed meanwhile", async () => {
    const { h, dir, id } = await opened();
    await h.engine.handle({ type: "send", text: "/loop 1m 상태 확인" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ sessionId: id });
    h.session().emitAutoTurnStart({ trigger: "schedule", commandUuid: "cron-1", wakeupSource: "schedule_wakeup" });
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "scheduled turn taken");
    const s = h.engine.state;
    expect(h.session().autoTurnAnswers[0]!.ok).toBe(true);
    expect(h.ofType("auto_turn").at(-1)).toEqual({ type: "auto_turn", turn: 2, trigger: "schedule", wakeupSource: "schedule_wakeup" });
    expect(s.gate.canSend).toBe(false);
    write(dir, "status.md", "ok\n");
    h.session().emitTurnEnd({ sessionId: id });
    const done = await h.waitFor((x) => x.gate.phase === "reviewing", "scheduled turn collected");
    expect(done.changedFiles.map((f) => f.path)).toEqual(["status.md"]);
    expect(h.ofType("turn_end")).toHaveLength(2);
  });

  it("a send while it is being taken is refused (gate_closed): one turn starts, never two", async () => {
    const { h, id } = await opened();
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.canSend, "turn 1 done");
    // The engine is still preparing the turn (in `followHeadMove`, before snapshot A) when the user's message arrives.
    const engine = h.engine as unknown as { followHeadMove: () => Promise<void> };
    const follow = engine.followHeadMove.bind(h.engine);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let calls = 0;
    engine.followHeadMove = async () => {
      calls += 1;
      if (calls === 1) await held;
      await follow();
    };
    h.session().emitAutoTurnStart({ trigger: "continue" });
    await h.waitFor(() => calls === 1, "the turn being taken");
    const sent = h.engine.request({ type: "send", text: "2+2는?" }).then(() => "sent", (e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 200));
    release();
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "taken");
    await h.settle();
    // Before the fix: the send went out ("sent", 2 sends) and the auto turn began a second turn (turn 3) over it.
    expect({
      send: await sent,
      sends: h.session().sends.map((s) => s.text),
      answers: h.session().autoTurnAnswers.map((a) => a.ok),
      autoTurns: h.ofType("auto_turn").map((e) => e.turn),
      turn: (h.engine as unknown as { turn: number }).turn,
    }).toEqual({ send: expect.stringMatching(/^gate_closed:external_turn/), sends: ["hi"], answers: [true], autoTurns: [2], turn: 2 });
    expect(h.engine.state.session.externalTurn).toBeNull();
    expect(h.engine.state.gate.phase).toBe("running");
  });

  it("an automatic turn while a send is being prepared joins that send's turn: one turn starts, never two", async () => {
    const { h, id } = await opened();
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.canSend, "turn 1 done");
    // The CLI starts a turn itself while the send is between its check and snapshot A (in `followHeadMove`).
    const engine = h.engine as unknown as { followHeadMove: () => Promise<void> };
    const follow = engine.followHeadMove.bind(h.engine);
    let fired = false;
    engine.followHeadMove = async () => {
      if (!fired) {
        fired = true;
        h.session().emitAutoTurnStart({ trigger: "continue" });
        // Give the engine time to take it (it answers at once when nothing holds it; it waits for the send when fixed).
        await h.waitFor(() => h.session().autoTurnAnswers.length > 0, "taken first", 1_500).catch(() => undefined);
      }
      await follow();
    };
    await h.engine.request({ type: "send", text: "2+2는?" });
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "answered");
    await h.settle();
    // Before the fix: the auto turn began turn 2 while the send was prepared, then the send began turn 3 over it.
    expect({
      fired,
      sends: h.session().sends.map((s) => s.text),
      answers: h.session().autoTurnAnswers.map((a) => a.ok),
      autoTurns: h.ofType("auto_turn").map((e) => e.turn),
      turn: (h.engine as unknown as { turn: number }).turn,
    }).toEqual({ fired: true, sends: ["hi", "2+2는?"], answers: [true], autoTurns: [], turn: 2 });
    expect(h.engine.state.session.externalTurn).toBeNull();
    expect(h.engine.state.gate.phase).toBe("running");
  });

  it("an automatic turn waits for a send whose preparation outlasts the 5 s join window (a slow rediff): joined, not refused", async () => {
    const { h, id } = await opened();
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.canSend, "turn 1 done");
    // The CLI starts a turn itself while the send is in `followHeadMove`, which takes longer than the join window.
    const engine = h.engine as unknown as { followHeadMove: () => Promise<void> };
    const follow = engine.followHeadMove.bind(h.engine);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let calls = 0;
    engine.followHeadMove = async () => {
      calls += 1;
      if (calls === 1) {
        h.session().emitAutoTurnStart({ trigger: "continue" });
        await held;
      }
      await follow();
    };
    // The rediff is slow: the engine's clock runs 20 times faster while it lasts (1 s here is 20 s to the engine, past
    // the 5 s join window and well within the auto turn's own 60 s bound).
    const real = Date.now.bind(Date);
    const from = real();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => from + (real() - from) * 20);
    const sent = h.engine.request({ type: "send", text: "2+2는?" }).then(() => "sent", (e: Error) => e.message);
    try {
      for (let i = 0; i < 50 && h.session().autoTurnAnswers.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    } finally {
      clock.mockRestore();
    }
    release();
    expect(await sent).toBe("sent");
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "answered");
    await h.settle();
    // Before: the join gave up after 5 s with the send still preparing, and the auto turn was refused (§18).
    expect({
      sends: h.session().sends.map((s) => s.text),
      answers: h.session().autoTurnAnswers.map((a) => a.ok),
      autoTurns: h.ofType("auto_turn").map((e) => e.turn),
      turn: (h.engine as unknown as { turn: number }).turn,
    }).toEqual({ sends: ["hi", "2+2는?"], answers: [true], autoTurns: [], turn: 2 });
    expect(h.engine.state.session.externalTurn).toBeNull();
  });

  it("an automatic turn that waited for a send whose preparation failed is taken itself, not denied", async () => {
    const { h, id } = await opened();
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.canSend, "turn 1 done");
    // The CLI starts a turn itself while the send is in `followHeadMove`, which then fails: the send is refused.
    const engine = h.engine as unknown as { followHeadMove: () => Promise<void> };
    const follow = engine.followHeadMove.bind(h.engine);
    let calls = 0;
    engine.followHeadMove = async () => {
      calls += 1;
      if (calls === 1) {
        h.session().emitAutoTurnStart({ trigger: "continue" });
        await new Promise((r) => setTimeout(r, 500));
        throw new Error("rediff failed");
      }
      await follow();
    };
    const sent = await h.engine.request({ type: "send", text: "2+2는?" }).then(() => "sent", (e: Error) => e.message);
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "answered");
    await h.settle();
    // Before: nothing was left to join, and the auto turn was denied (§18) all the same.
    expect({
      send: sent,
      sends: h.session().sends.map((s) => s.text),
      answers: h.session().autoTurnAnswers.map((a) => a.ok),
      autoTurns: h.ofType("auto_turn").map((e) => e.turn),
      turn: (h.engine as unknown as { turn: number }).turn,
    }).toEqual({ send: expect.stringContaining("rediff failed"), sends: ["hi"], answers: [true], autoTurns: [2], turn: 2 });
    expect(h.engine.state.session.externalTurn).toBeNull();
    expect(h.engine.state.gate.phase).toBe("running");
  });

  /** Makes the first `followHeadMove` start a turn of the CLI's and give the engine time to take it before going on. */
  function autoTurnDuringFirstFollow(h: Harness): () => boolean {
    const engine = h.engine as unknown as { followHeadMove: () => Promise<void> };
    const follow = engine.followHeadMove.bind(h.engine);
    let fired = false;
    engine.followHeadMove = async () => {
      if (!fired) {
        fired = true;
        h.session().emitAutoTurnStart({ trigger: "continue" });
        await h.waitFor(() => h.session().autoTurnAnswers.length > 0, "taken first", 1_500).catch(() => undefined);
      }
      await follow();
    };
    return () => fired;
  }

  it("an automatic turn while request_changes is being prepared joins that turn: one turn starts, never two", async () => {
    const { h, dir, id } = await opened();
    await h.engine.handle({ type: "send", text: "a.txt 만들어줘" });
    h.session().emitSessionInfo();
    write(dir, "a.txt", "a\n");
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "a.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_a"] }] });
    await h.waitFor((x) => x.gate.phase === "reviewing", "turn 1 collected");
    await h.engine.request({ type: "add_note", path: "a.txt", line: 1, side: "new", excerpt: "a", body: "call it b" });
    const fired = autoTurnDuringFirstFollow(h);
    const requested = await h.engine.request({ type: "request_changes" }).then(() => "ok", (e: Error) => e.message);
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "answered");
    await h.settle();
    // Before: the auto turn began turn 2 while request_changes rediffed (taking the review into it); request_changes then
    // found no review to ask about and was refused.
    expect({
      requested,
      fired: fired(),
      sends: h.session().sends.length,
      answers: h.session().autoTurnAnswers.map((a) => a.ok),
      autoTurns: h.ofType("auto_turn").map((e) => e.turn),
      turn: (h.engine as unknown as { turn: number }).turn,
    }).toEqual({ requested: "ok", fired: true, sends: 2, answers: [true], autoTurns: [], turn: 2 });
    expect(h.engine.state.session.externalTurn).toBeNull();
    expect(h.engine.state.gate.phase).toBe("running");
  });

  it("an automatic turn while peer_accept is being prepared joins that turn: one turn starts, never two", async () => {
    const { h, id } = await opened({ autoTurnWaitMs: 4_000 });
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.canSend, "turn 1 done");
    h.session().emit({ type: "peer_hold", state: "held", messageUuid: "P1", from: "uds:/tmp/cc-socks/1.sock", fromName: "acme-b4", cause: "explicit-setting" });
    await h.waitFor((s) => (s.session.peerInbox ?? []).length > 0, "the held message listed");
    const fired = autoTurnDuringFirstFollow(h);
    await h.engine.request({ type: "peer_accept", ids: ["P1"] });
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "answered");
    await h.settle();
    // Before: the auto turn began turn 2 while peer_accept rediffed, then peer_accept began turn 3 over it.
    expect({
      fired: fired(),
      released: h.session().peerCalls.map((c) => c.op),
      answers: h.session().autoTurnAnswers.map((a) => a.ok),
      autoTurns: h.ofType("auto_turn").map((e) => e.turn),
      turn: (h.engine as unknown as { turn: number }).turn,
    }).toEqual({ fired: true, released: ["release"], answers: [true], autoTurns: [], turn: 2 });
    expect(h.engine.state.session.externalTurn).toBeNull();
    expect(h.engine.state.session.peerTurn).toEqual({ messageIds: ["P1"], fromNames: ["acme-b4"] });
  });

  it("after a failed collection it is taken all the same (M30): A is kept and its collection holds the failed turn's files too", async () => {
    const { h, dir, id } = await opened();
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    // A start tree git cannot read: this turn's collection fails (the gate's §34.1 running-turn base, a test seam).
    (h.engine as unknown as { gate: { runningTurnBase: string | null } }).gate.runningTurnBase = "0123456789012345678901234567890123456789";
    write(dir, "x.txt", "x\n");
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "x.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_x"] }] });
    const failed = await h.waitFor((x) => x.gate.phase === "collect_failed", "collection failed");
    expect(failed.gate.canSend).toBe(true);
    h.session().emitAutoTurnStart({ trigger: "continue" });
    h.session().emit({ type: "text_delta", text: "계속할게요" });
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "answered");
    expect(h.session().autoTurnAnswers[0]!.ok).toBe(true);
    expect(h.ofType("auto_turn")).toEqual([{ type: "auto_turn", turn: 2, trigger: "continue" }]);
    expect(h.engine.state.gate.collectError).toBeNull();
    write(dir, "y.txt", "y\n");
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "y.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_y"] }] });
    const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.some((f) => f.path === "y.txt"), "auto turn collected");
    // The failed turn's x.txt keeps its cause (carried into this collection).
    expect(s.changedFiles.map((f) => [f.path, f.state, f.origin])).toEqual([["x.txt", "pending", "tool"], ["y.txt", "pending", "tool"]]);
    expect(h.ofType("text_delta").some((d) => d.unprompted === true)).toBe(false);
  });

  // MARK: r2-peers — after a restart or a chat switch of a chat with turns, a turn Claude starts at once is taken.
  it("a chat that had turns resumes with resumedWithTurns; a fresh chat does not", async () => {
    const { h, dir, id } = await opened();
    expect(h.session().opts.settings).not.toHaveProperty("resumedWithTurns");
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    write(dir, "x.txt", "x\n");
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.phase === "reviewing", "collected");
    const before = h.sessions.length;
    await h.engine.handle({ type: "restart_session" });
    await h.waitFor((x) => h.sessions.length > before && x.session.open && !x.session.starting, "restarted");
    expect(h.session().opts.settings).toMatchObject({ resumeSessionId: id, resumedWithTurns: true });
  });

  // MARK: r2-peers — a failed collection holds the turn while its automatic retry (M30) is to run, instead of denying its
  // calls at once; the retry's collection is the failed turn's, and the turn Claude started is reviewed after it.
  it("a failed collection retried while the turn waits: the turn is taken after the retry, its calls never denied", async () => {
    const { h, dir, id } = await opened({ autoTurnWaitMs: 30_000, collectRetryMs: 2_000 });
    await h.engine.handle({ type: "send", text: "hi" });
    h.session().emitSessionInfo();
    const gate = (h.engine as unknown as { gate: { runningTurnBase: string | null } }).gate;
    const base = gate.runningTurnBase;
    gate.runningTurnBase = "0123456789012345678901234567890123456789"; // a start tree git cannot read: the collection fails
    write(dir, "x.txt", "x\n");
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "x.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_x"] }] });
    await h.waitFor((x) => x.gate.phase === "collect_failed", "collection failed");
    gate.runningTurnBase = base; // the retry will go through
    h.session().emitAutoTurnStart({ trigger: "continue" });
    await new Promise((r) => setTimeout(r, 150));
    expect(h.session().autoTurnAnswers).toEqual([]); // still waiting for the retry: its calls wait in the hooks
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "taken", 20_000);
    expect(h.session().autoTurnAnswers[0]!.ok).toBe(true);
    expect(h.ofType("turn_end")).toHaveLength(1); // the retry collected the failed turn by itself
    expect(h.ofType("auto_turn").at(-1)).toMatchObject({ trigger: "continue" });
    expect(h.ofType("text_delta").some((d) => d.unprompted === true)).toBe(false);
  });

  it("without background work since the last B, a send takes a fresh A (an edit made between turns is not reviewed)", async () => {
    const { h, dir, id } = await opened();
    await h.engine.handle({ type: "send", text: "a" });
    h.session().emitSessionInfo();
    write(dir, "a.txt", "a\n");
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.phase === "reviewing", "collected");
    await h.engine.request({ type: "accept", paths: ["a.txt"] });
    write(dir, "ide.txt", "saved in the IDE\n");
    await h.engine.handle({ type: "send", text: "b" });
    write(dir, "b.txt", "b\n");
    h.session().emitTurnEnd({ sessionId: id });
    const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.some((f) => f.path === "b.txt"), "collected 2");
    expect(s.changedFiles.map((f) => f.path)).toEqual(["b.txt"]);
  });
});

describe("§52.2 a subagent working in the background", () => {
  const agentTask = task({ taskId: "a1", kind: "agent", description: "Make sub.txt", toolUseId: "toolu_agent", hasOutput: false });

  /** Turn 1: Claude starts a subagent in the background (its call answered at once) and edits a.txt; the agent works on. */
  async function turnWithAgent(h: Harness, dir: string, id: string): Promise<void> {
    await h.engine.handle({ type: "send", text: "서브에이전트로 sub.txt 만들고 a.txt 고쳐줘" });
    h.session().emitSessionInfo();
    h.session().emit({ type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "Make sub.txt", subagent_type: "general-purpose", prompt: "…", run_in_background: true } });
    h.session().emit({ type: "agent_signal", signal: { kind: "task_started", taskId: "a1", toolUseId: "toolu_agent", description: "Make sub.txt", subagentType: "general-purpose", taskType: "local_agent", isBackground: true, depth: 1 } });
    h.session().emit({ type: "tool_result", toolUseId: "toolu_agent", isError: false, preview: "Async agent launched successfully.", agentLaunched: true });
    h.session().emit({ type: "background_tasks", tasks: [agentTask] });
    write(dir, "a.txt", "a\n");
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "a.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_w"] }] });
    await h.waitFor((s) => s.gate.phase === "reviewing", "turn 1 collected");
  }

  it("a review finished while it works: the next turn starts from that B, so what it wrote after B is reviewed (with its call as the cause)", async () => {
    const { h, dir, id } = await opened();
    await turnWithAgent(h, dir, id);
    // The subagent writes sub.txt after B; the user finishes the review meanwhile.
    h.session().emit({ type: "tool_use", id: "toolu_sub", name: "Write", input: { file_path: join(dir, "sub.txt"), content: "sub\n" }, file: join(dir, "sub.txt"), parentToolUseId: "toolu_agent" });
    write(dir, "sub.txt", "sub\n");
    await h.engine.request({ type: "finish_review" });
    expect(h.engine.state.changedFiles).toEqual([]);
    // The user asks something; the session says what the agent changed since (the idle calls are this turn's).
    await h.engine.handle({ type: "send", text: "2+2는?" });
    h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "sub.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_sub"] }] });
    const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.length > 0, "turn 2 collected");
    // a.txt stayed as the finished review left it (in A); sub.txt is new since B — the agent's.
    expect(s.changedFiles.map((f) => [f.path, f.state, f.origin])).toEqual([["sub.txt", "pending", "tool"]]);
  });

  it("a review finished while it works: a commit someone else makes before the next turn (a pull) goes into that B, not into the review (§46)", async () => {
    const { h, dir, id } = await opened();
    await turnWithAgent(h, dir, id);
    await h.engine.request({ type: "finish_review" });
    // The user pulls while the subagent still works: up.txt arrives in a commit of someone else's.
    write(dir, "up.txt", "upstream\n");
    sh(dir, "add", "up.txt");
    sh(dir, "-c", "user.email=dev@acme.example", "commit", "-qm", "upstream change");
    await h.engine.handle({ type: "send", text: "2+2는?" });
    write(dir, "b.txt", "b\n");
    h.session().emitTurnEnd({ sessionId: id });
    const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.some((f) => f.path === "b.txt"), "turn 2 collected");
    expect(s.changedFiles.map((f) => f.path)).toEqual(["b.txt"]);
    expect(s.gate.headMoved ?? null).toBeNull();
  });

  it("a commit it makes between turns is Claude's: it stays in the next review (committedIn), with the review standing or finished (§46)", async () => {
    for (const finish of [false, true]) {
      const { h, dir, id } = await opened();
      await turnWithAgent(h, dir, id);
      if (finish) await h.engine.request({ type: "finish_review" });
      // While no turn runs the subagent writes sub.txt and commits it; the hooks report its commit (git_result).
      const from = { sha: sh(dir, "rev-parse", "HEAD").trim(), branch: "main" };
      write(dir, "sub.txt", "sub\n");
      sh(dir, "add", "sub.txt");
      sh(dir, "commit", "-qm", "sub");
      const commit = sh(dir, "rev-parse", "HEAD").trim();
      h.session().emit({ type: "git_result", toolUseId: "toolu_c", from, to: { sha: commit, branch: "main" }, ownCommits: [commit] });
      await h.settle();
      await h.engine.handle({ type: "send", text: "2+2는?" });
      h.session().emitTurnEnd({ sessionId: id, toolFiles: [{ path: join(dir, "sub.txt"), tools: ["Write"], count: 1, toolUseIds: ["toolu_sub"] }] });
      const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.some((f) => f.path === "sub.txt"), `turn 2 collected (finish: ${finish})`);
      expect(s.changedFiles.find((f) => f.path === "sub.txt"), `finish: ${finish}`).toMatchObject({ state: "pending", committedIn: commit.slice(0, 7) });
      expect(s.changedFiles.map((f) => f.path), `finish: ${finish}`).toEqual(finish ? ["sub.txt"] : ["a.txt", "sub.txt"]);
    }
  });

  it("its card outlives the turn that started it: the request stays pending and the answer reaches the session; the main thread's goes with the turn", async () => {
    const { h, dir, id } = await opened();
    await h.engine.handle({ type: "send", text: "서브에이전트로 sub.txt 만들어줘" });
    h.session().emitSessionInfo();
    h.session().emit({ type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "Make sub.txt", subagent_type: "general-purpose", prompt: "…", run_in_background: true } });
    h.session().emit({ type: "agent_signal", signal: { kind: "task_started", taskId: "a1", toolUseId: "toolu_agent", description: "Make sub.txt", subagentType: "general-purpose", taskType: "local_agent", isBackground: true, depth: 1 } });
    h.session().emit({ type: "tool_result", toolUseId: "toolu_agent", isError: false, preview: "Async agent launched successfully.", agentLaunched: true });
    h.session().emit({ type: "background_tasks", tasks: [agentTask] });
    // The subagent asks for a command while the main agent is still answering; a main-thread request is open too.
    h.session().emit({ type: "permission_request", requestId: "r-agent", toolName: "Bash", input: { command: "touch sub.txt" }, toolUseId: "toolu_sub", agent: { agentId: "a1" } });
    h.session().emit({ type: "permission_request", requestId: "r-main", toolName: "Bash", input: { command: "npm test" }, toolUseId: "toolu_main" });
    await h.settle();
    expect((h.engine.state.session.pendingPermissions ?? []).map((p) => p.requestId)).toEqual(["r-agent", "r-main"]);
    write(dir, "a.txt", "a\n");
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((s) => s.gate.phase === "reviewing", "turn 1 collected");
    expect((h.engine.state.session.pendingPermissions ?? []).map((p) => [p.requestId, p.agent?.agentToolUseId])).toEqual([["r-agent", "toolu_agent"]]);
    await h.engine.request({ type: "permission_response", requestId: "r-agent", allow: true });
    expect(h.session().permissionResponses).toEqual([{ requestId: "r-agent", allow: true, message: undefined }]);
    expect(h.engine.state.session.pendingPermissions).toEqual([]);
  });

  it("without background work a finished review lets the next turn take a fresh A (as before)", async () => {
    const { h, dir, id } = await opened();
    await h.engine.handle({ type: "send", text: "a" });
    h.session().emitSessionInfo();
    write(dir, "a.txt", "a\n");
    h.session().emitTurnEnd({ sessionId: id });
    await h.waitFor((x) => x.gate.phase === "reviewing", "collected");
    await h.engine.request({ type: "finish_review" });
    write(dir, "ide.txt", "saved in the IDE\n");
    await h.engine.handle({ type: "send", text: "b" });
    write(dir, "b.txt", "b\n");
    h.session().emitTurnEnd({ sessionId: id });
    const s = await h.waitFor((x) => x.gate.phase === "reviewing" && x.changedFiles.some((f) => f.path === "b.txt"), "collected 2");
    expect(s.changedFiles.map((f) => f.path)).toEqual(["b.txt"]);
  });

  it("agents launched in parallel are all background in the HUD, whatever order their task frame and launch answer come in", async () => {
    const { h } = await opened();
    await h.engine.handle({ type: "send", text: "에이전트 셋을 동시에 돌려줘" });
    const s = h.session();
    s.emitSessionInfo();
    const agent = (n: number, input: Record<string, unknown> = {}) =>
      s.emit({ type: "tool_use", id: `toolu_a${n}`, name: "Agent", input: { description: `agent ${n}`, subagent_type: "general-purpose", prompt: "…", ...input } });
    const started = (n: number, isBackground: boolean) =>
      s.emit({ type: "agent_signal", signal: { kind: "task_started", taskId: `a${n}`, toolUseId: `toolu_a${n}`, description: `agent ${n}`, subagentType: "general-purpose", taskType: "local_agent", isBackground, depth: 1 } });
    const launched = (n: number) => s.emit({ type: "tool_result", toolUseId: `toolu_a${n}`, isError: false, preview: "Async agent launched successfully.", agentLaunched: true });
    // The first: its task frame says background before the launch answer (the order CLI 2.1.318 sent).
    agent(1);
    started(1, true);
    launched(1);
    // The second: the launch answer first, then a task frame that says it was registered in the foreground.
    agent(2, { run_in_background: true });
    launched(2);
    started(2, false);
    // The third: a foreground task frame, then the launch answer (the call returned: it was not waited on).
    agent(3);
    started(3, false);
    launched(3);
    await h.settle();
    const st = h.engine.state;
    expect(st.hud.agents.map((a) => [a.toolUseId, a.status, a.isBackground])).toEqual([
      ["toolu_a1", "running", true],
      ["toolu_a2", "running", true],
      ["toolu_a3", "running", true],
    ]);
    expect(st.hud.waitingOnAgents ?? null).toBeNull();
    expect(st.hud.subagentDepth).toBe(0);
  });

  it("stopped from the background list, it is stopped by the user (its result says so, as with its own ■)", async () => {
    const { h, dir, id } = await opened();
    await turnWithAgent(h, dir, id);
    await h.engine.request({ type: "task_stop", taskId: "a1" });
    expect(h.session().stopTasks).toEqual(["a1"]);
    expect(h.engine.state.hud.agents.find((a) => a.toolUseId === "toolu_agent")).toMatchObject({ status: "stopped", stoppedBy: "user" });
    h.session().emit({ type: "agent_signal", signal: { kind: "task_notification", taskId: "a1", toolUseId: "toolu_agent", status: "stopped", summary: "Task stopped" } });
    h.session().emit({ type: "tool_result", toolUseId: "toolu_agent", isError: true, preview: "Task stopped", agentEnded: true });
    await h.settle();
    expect(h.ofType("tool_result").at(-1)).toMatchObject({ toolUseId: "toolu_agent", agentEnded: true, stoppedBy: "user" });
  });

  it("its end is its call's result row (the report); the turn Claude runs after it names the agent; the agent comes back with the chat", async () => {
    const { h, dir, id } = await opened();
    await turnWithAgent(h, dir, id);
    h.session().emit({ type: "agent_signal", signal: { kind: "task_notification", taskId: "a1", toolUseId: "toolu_agent", status: "completed", summary: "sub.txt를 만들었어요." } });
    h.session().emit({ type: "tool_result", toolUseId: "toolu_agent", isError: false, preview: "sub.txt를 만들었어요.", agentEnded: true, agentReport: "sub.txt를 만들었어요.", keptReport: { text: "sub.txt를 만들었어요.", truncated: false } });
    h.session().emit({ type: "background_tasks", tasks: [] });
    const t = { taskId: "a1", description: "Make sub.txt", status: "completed", summary: "sub.txt를 만들었어요.", kind: "agent" as const, toolUseId: "toolu_agent" };
    h.session().emitAutoTurnStart({ trigger: "background", task: t });
    await h.waitFor(() => h.session().autoTurnAnswers.length === 1, "auto turn taken");
    expect(h.ofType("auto_turn")).toEqual([{ type: "auto_turn", turn: 2, trigger: "background", task: t }]);
    expect(h.ofType("tool_result").filter((e) => e.toolUseId === "toolu_agent").map((e) => [e.agentLaunched ?? false, e.agentEnded ?? false, e.preview])).toEqual([
      [true, false, "Async agent launched successfully."],
      [false, true, "sub.txt를 만들었어요."],
    ]);
    // The auto turn's start moved the finished agent to the history (§39.3).
    const node = [...h.engine.state.hud.agents, ...(h.engine.state.hud.agentHistory ?? [])].find((a) => a.toolUseId === "toolu_agent");
    expect(node).toMatchObject({ status: "completed", isBackground: true, reportPreview: "sub.txt를 만들었어요." });
    expect(await h.engine.request({ type: "agent_report", toolUseId: "toolu_agent" })).toMatchObject({ type: "agent_report", text: "sub.txt를 만들었어요." });
    const rows = rowsOf(dir, id).filter((r) => r.kind === "tool_result" && r.toolUseId === "toolu_agent");
    expect(rows.map((r) => [r.agentLaunched ?? false, r.agentEnded ?? false])).toEqual([[true, false], [false, true]]);
  });
});
