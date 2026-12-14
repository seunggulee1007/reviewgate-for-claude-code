import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentNode, PermissionRequest, ReviewState } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import { hudPermissionText, requestWaitingFor, waitOf } from "./permissionQueue";

async function load() {
  (globalThis as unknown as { document: unknown }).document ??= { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window ??= {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: {} }), notify: async () => true, onEvent: () => () => undefined, platform: "win32" },
  };
  return {
    ...(await import("./store")),
    ...(await import("./components/chat/HUDStrip")),
    ...(await import("./components/chat/PermissionBits")),
    AgentBoard: (await import("./components/board/AgentBoard")).default as FunctionComponent,
    ...(await import("./components/agents/AgentPanel")),
    ...(await import("./components/agents/AgentGlanceBits")),
  };
}
type Loaded = Awaited<ReturnType<typeof load>>;

const question = (requestId = "q", agent?: PermissionRequest["agent"]): PermissionRequest => ({ requestId, toolName: "AskUserQuestion", input: { questions: [] }, ...(agent ? { agent } : {}) });
const bash = (requestId = "b", agent?: PermissionRequest["agent"]): PermissionRequest => ({ requestId, toolName: "Bash", input: { command: "npm test" }, ...(agent ? { agent } : {}) });
const te = { agentId: "te", agentToolUseId: "te" };

function scene(m: Loaded, pending: PermissionRequest[], activity: ReviewState["hud"]["activity"] = { kind: "working", waitingFor: "answer" }) {
  const init = m.useStore.getInitialState();
  const s = init.state;
  Object.assign(init, {
    state: {
      ...s,
      gate: { ...s.gate, phase: "running", canSend: false, blockedReason: pending.length > 0 ? "awaiting_permission" : "running" },
      hud: { ...s.hud, activity, agents: [], turnStartedAt: Date.now() - 5_000 },
      session: { ...s.session, open: true, pendingPermission: pending[0] ?? null, pendingPermissions: pending },
    },
  });
}

// docs/PROTOCOL.md §50: an open question waits for an answer, not for a permission — in every label that says what Claude waits for.
describe("labels while Claude's question is open", () => {
  let m: Loaded;
  beforeAll(async () => {
    initI18n("ko", "win32");
    m = await load();
  }, 60_000);
  const html = (c: unknown, props: object = {}) => renderToStaticMarkup(createElement(c as never, props as never));

  it("a permission wins over a question, and only permissions are counted", () => {
    expect(waitOf([question()], null)).toBe("answer");
    expect(waitOf([question(), bash()], null)).toBe("permission");
    expect(waitOf([question(), bash("b", te)], null)).toBe("answer");
    expect(waitOf([question("q", te)], "te")).toBe("answer");
    expect(waitOf([], null)).toBeNull();
    expect(requestWaitingFor([question("q", te), bash("b", te)], "te")?.requestId).toBe("b");
    expect([hudPermissionText([question()]), hudPermissionText([question(), bash()]), hudPermissionText([bash("a"), question(), bash("b")]), hudPermissionText([])]).toEqual(["답변 대기 중", "권한 대기 중", "권한 요청 2개 대기", null]);
  });

  it("the HUD says it once: the chip, without the activity that repeats it", () => {
    scene(m, [question()]);
    const asked = html(m.HUDStrip);
    expect(asked).toContain("답변 대기 중");
    expect(asked).not.toContain("권한 대기 중");
    expect(asked).not.toContain("질문에 답하길 기다리는 중");
    expect(asked).not.toContain('data-testid="HUD activity"');
    // An ordinary card: as before.
    scene(m, [bash()], { kind: "tool", toolName: "Bash", detail: "npm test" });
    const card = html(m.HUDStrip);
    expect(card).toContain("권한 대기 중");
    expect(card).not.toContain("답변 대기 중");
    expect(card).toContain('data-testid="HUD activity"');
    // Both: the permission has the chip, the activity still says the question waits.
    scene(m, [question(), bash("b", te)]);
    const both = html(m.HUDStrip);
    expect(both).toContain("권한 대기 중");
    expect(both).toContain("질문에 답하길 기다리는 중");
    // An agent at work keeps its activity beside the chip.
    scene(m, [question()], { kind: "subagent", toolName: "Agent", detail: "look" });
    expect(html(m.HUDStrip)).toContain('data-testid="HUD activity"');
  });

  it("the agent badge, the panel's and the board's main agent, and the closed gate say so too", () => {
    scene(m, [question()]);
    const badge = html(m.AwaitingPermissionBadge, { agentToolUseId: null });
    expect(badge).toContain("답변 대기 중");
    expect(badge).not.toContain("권한");
    expect(html(m.AwaitingPermissionBadge, { agentToolUseId: null, compact: true })).toContain('aria-label="답변 대기 중 — 카드로 이동"');
    const board = html(m.AgentBoard);
    expect(board).toContain("1명 답변 대기");
    expect(board).not.toContain("권한 대기");
    expect(m.cannotSendReason(m.useStore.getInitialState().state)).toBe("질문에 답하길 기다리는 중");
    scene(m, [question(), bash()]);
    expect(html(m.AwaitingPermissionBadge, { agentToolUseId: null })).toContain("권한 대기");
    expect(html(m.AgentBoard)).toContain("1명 권한 대기");
    expect(m.cannotSendReason(m.useStore.getInitialState().state)).toBe("권한 결정 대기 중");
  });

  it("a live agent's retry and no-response badges show unless a card of its own waits (§39.3)", () => {
    const agent: AgentNode = { id: "te", toolUseId: "te", type: "executor", description: "d", status: "running", isBackground: false, depth: 1, startedAt: 0, files: [], retry: { attempt: 3, max: 10, at: 1 }, activeAt: 0 };
    const badges = (pending: PermissionRequest[]) => {
      scene(m, pending);
      return html(m.GlanceBadges, { agent, now: 125_000 });
    };
    for (const pending of [[], [question()], [bash("b", { agentId: "x", agentToolUseId: "x" })]]) {
      expect(badges(pending)).toContain("재시도 3/10");
      expect(badges(pending)).toContain("응답 없음 2분");
    }
    expect(badges([bash("b", te)])).toBe("");
    expect(badges([question("q", te)])).toBe("");
  });
});
