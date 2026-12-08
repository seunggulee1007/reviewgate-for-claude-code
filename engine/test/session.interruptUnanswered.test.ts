import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeSession, INTERRUPT_ANSWER_MS, type ClaudeSessionOptions } from "../src/session/claude.js";
import type { SessionEvent } from "../src/session/events.js";

/** §28: a Stop the CLI never answers ends the CLI (the SDK's interrupt waits for that answer with no limit). */

// No "still starting" hint (cli_start_slow, 8 s by default): a slow CI start would put an event after `closed`.
const settings: ClaudeSessionOptions["settings"] = { budget: { maxFiles: 5, maxLines: 200 }, ignorePatterns: [], autoAllowTools: [], loadUserSettings: false, systemPromptAppend: "", startSlowHintMs: 0 };

function session(cwd: string, claudePath: string, events: SessionEvent[], queryFn?: ClaudeSessionOptions["queryFn"]): ClaudeSession {
  return new ClaudeSession({
    cwd, settings, claudePath, env: {}, platform: { killTree: async () => undefined, isWindows: false },
    emit: (e) => events.push(e), log: () => {}, ...(queryFn ? { queryFn } : {}),
  });
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("a main session whose CLI never answers its interrupt (§28)", () => {
  it("interrupt() returns after INTERRUPT_ANSWER_MS: the turn ends interrupted, closed says why, the process is gone", async () => {
    // A stand-in that never speaks the stream-json protocol: it reads its input forever and answers nothing.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "rg-main-silent-")));
    try {
      const cli = join(dir, "cli.js");
      writeFileSync(cli, `require("node:fs").writeFileSync(${JSON.stringify(join(dir, "pid"))}, String(process.pid));\nprocess.stdin.on("data", () => {});\n`);
      const events: SessionEvent[] = [];
      const s = session(dir, cli, events);
      await s.start();
      s.sendUser("make the cart total include tax");
      let pid = 0;
      for (const deadline = Date.now() + 20_000; !pid && Date.now() < deadline; await new Promise((r) => setTimeout(r, 50))) {
        try {
          pid = Number(readFileSync(join(dir, "pid"), "utf8"));
        } catch {
          pid = 0;
        }
      }
      expect(pid).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 300));
      expect(s.isTurnActive).toBe(true);
      const t0 = Date.now();
      await s.interrupt();
      expect(Date.now() - t0).toBeLessThan(INTERRUPT_ANSWER_MS + 4000);
      for (const deadline = Date.now() + 5000; !events.some((e) => e.type === "closed") && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20));
      expect(events.filter((e) => e.type === "turn_end")).toMatchObject([{ stopReason: "interrupted" }]);
      expect(events.filter((e) => e.type === "error")).toEqual([]);
      expect(events.at(-1)).toEqual({ type: "closed", code: 0, reason: "interrupt_unanswered" });
      for (const deadline = Date.now() + 5000; alive(pid) && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 50));
      expect(alive(pid)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 40_000);

  it("interruptTakingBack(): the messages Claude never started come back (steer_withdrawn before the turn's end)", async () => {
    // A query that never yields until it is aborted, and whose interrupt is never answered.
    const queryFn = (args: { options?: Options }): Query => {
      const abort = args.options?.abortController;
      const q = {
        next: () => new Promise((r) => abort?.signal.addEventListener("abort", () => r({ done: true, value: undefined }), { once: true })),
        return: async () => ({ done: true, value: undefined }),
        [Symbol.asyncIterator]() {
          return this;
        },
        interrupt: () => new Promise(() => {}),
      };
      return q as unknown as Query;
    };
    const events: SessionEvent[] = [];
    const s = session("/tmp", "/nonexistent/claude", events, queryFn as never);
    await s.start();
    (s as unknown as { cliCapabilities: Set<string> }).cliCapabilities.add("interrupt_cancel_queued_v1");
    s.sendUser("rename the coupon field");
    const waiting = s.steerUser("and keep the old name as an alias");
    const t0 = Date.now();
    expect(await s.interruptTakingBack()).toEqual([waiting]);
    expect(Date.now() - t0).toBeLessThan(INTERRUPT_ANSWER_MS + 4000);
    for (const deadline = Date.now() + 5000; !events.some((e) => e.type === "closed") && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20));
    const types = events.map((e) => e.type);
    expect(events.filter((e) => e.type === "steer_withdrawn")).toEqual([{ type: "steer_withdrawn", uuid: waiting }]); // given back, not resent
    expect(types.indexOf("steer_withdrawn")).toBeLessThan(types.indexOf("turn_end"));
    expect(events.filter((e) => e.type === "turn_end")).toMatchObject([{ stopReason: "interrupted" }]);
    expect(events.at(-1)).toEqual({ type: "closed", code: 0, reason: "interrupt_unanswered" });
  }, 20_000);

  it("a plain interrupt(): what Claude never started leaves the turn for the resumed CLI (steer_withdrawn with resend)", async () => {
    const queryFn = (args: { options?: Options }): Query => {
      const abort = args.options?.abortController;
      const q = {
        next: () => new Promise((r) => abort?.signal.addEventListener("abort", () => r({ done: true, value: undefined }), { once: true })),
        return: async () => ({ done: true, value: undefined }),
        [Symbol.asyncIterator]() {
          return this;
        },
        interrupt: () => new Promise(() => {}),
      };
      return q as unknown as Query;
    };
    const events: SessionEvent[] = [];
    const s = session("/tmp", "/nonexistent/claude", events, queryFn as never);
    await s.start();
    s.sendUser("rename the coupon field");
    const waiting = s.steerUser("and keep the old name as an alias");
    await s.interrupt();
    for (const deadline = Date.now() + 5000; !events.some((e) => e.type === "closed") && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20));
    expect(events.filter((e) => e.type === "steer_withdrawn")).toEqual([{ type: "steer_withdrawn", uuid: waiting, resend: true }]);
    expect(events.at(-1)).toEqual({ type: "closed", code: 0, reason: "interrupt_unanswered" });
  }, 20_000);

  it("an answer that comes in right as the time runs out still counts: the CLI is not ended", async () => {
    let asked = 0;
    const queryFn = (args: { options?: Options }): Query => {
      const abort = args.options?.abortController;
      const q = {
        next: () => new Promise((r) => abort?.signal.addEventListener("abort", () => r({ done: true, value: undefined }), { once: true })),
        return: async () => ({ done: true, value: undefined }),
        [Symbol.asyncIterator]() {
          return this;
        },
        // Answered by a timer of the same length started just after the session's own: it fires in the same timers phase,
        // right after the session's ran out — an answer that arrives after the bound but before the CLI is ended.
        interrupt: () => {
          asked += 1;
          return new Promise<void>((r) => queueMicrotask(() => setTimeout(r, INTERRUPT_ANSWER_MS)));
        },
      };
      return q as unknown as Query;
    };
    const events: SessionEvent[] = [];
    const s = session("/tmp", "/nonexistent/claude", events, queryFn as never);
    await s.start();
    s.sendUser("hi");
    const waiting = s.steerUser("and the tests");
    await s.interrupt();
    expect(asked).toBe(1);
    expect(events.filter((e) => e.type === "steer_withdrawn" || e.type === "closed")).toEqual([]);
    expect(s.isTurnActive).toBe(true);
    expect(waiting).toBeTruthy();
    await s.dispose();
  }, 20_000);

  it("a CLI that answers keeps running: no reason on a later close", async () => {
    let answered = 0;
    const queryFn = (args: { options?: Options }): Query => {
      const abort = args.options?.abortController;
      const q = {
        next: () => new Promise((r) => abort?.signal.addEventListener("abort", () => r({ done: true, value: undefined }), { once: true })),
        return: async () => ({ done: true, value: undefined }),
        [Symbol.asyncIterator]() {
          return this;
        },
        interrupt: async () => {
          answered += 1;
        },
      };
      return q as unknown as Query;
    };
    const events: SessionEvent[] = [];
    const s = session("/tmp", "/nonexistent/claude", events, queryFn as never);
    await s.start();
    s.sendUser("hi");
    await s.interrupt();
    expect(answered).toBe(1);
    expect(events.some((e) => e.type === "closed")).toBe(false);
    await s.dispose();
    for (const deadline = Date.now() + 5000; !events.some((e) => e.type === "closed") && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20));
    expect(events.at(-1)).toEqual({ type: "closed", code: 0 });
  });
});
