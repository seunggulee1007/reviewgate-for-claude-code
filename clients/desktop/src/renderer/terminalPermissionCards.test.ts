// §57.15 / §57.17 on Windows: a terminal chat's bridged permission dialogs are cards over the terminal with the Mac's
// words —
// [거부] / [한 번 허용] answer by `terminal_permission_response`; answered in the terminal first (`permission_gone`) is only
// logged, any other refusal is a banner. No "Allow and follow" here (this client moves no terminal chats).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EngineCommand, TerminalPermission } from "@reviewgate/engine";
import { initI18n } from "./i18n";

const requested: EngineCommand[] = [];
let refuse: string | null = null;

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => {
        requested.push(c);
        return refuse ? { ok: false, error: refuse, code: refuse.split(":")[0] } : { ok: true, reply: {} };
      },
      notify: async () => true,
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  };
  const { useStore } = await import("./store");
  const cards = await import("./components/terminal/TerminalPermissionCards");
  return { useStore, ...cards };
}
type Loaded = Awaited<ReturnType<typeof load>>;

const perm = (requestId: string, extra: Partial<TerminalPermission> = {}): TerminalPermission => ({
  requestId,
  toolName: "Bash",
  summary: "Bash: npm test",
  reason: null,
  since: "2026-12-23T10:00:00.000Z",
  ...extra,
});

function scene(m: Loaded, permissions: TerminalPermission[] | undefined) {
  const init = m.useStore.getInitialState();
  const terminal = { running: true, hooksSeen: true, promptId: null, waiting: null, interruptSuspected: false, ...(permissions ? { permissions } : {}) };
  Object.assign(init, {
    errorBanner: null,
    lastError: null,
    logs: [],
    state: {
      ...init.state,
      sessions: { ...init.state.sessions, currentId: "c1", list: [{ id: "c1", title: "t", kind: "terminal" }] },
      session: { ...init.state.session, terminal },
    },
  });
  m.useStore.setState(init);
}

describe("permission cards in a Windows terminal chat (§57.15)", () => {
  let m: Loaded;
  beforeAll(async () => {
    initI18n("ko", "win32");
    m = await load();
  });
  afterAll(() => initI18n("en", "win32"));
  beforeEach(() => {
    requested.length = 0;
    refuse = null;
  });

  it("shows nothing without a bridged dialog; each one oldest first with the Mac's words, the guard's reason, no follow", () => {
    scene(m, undefined);
    expect(renderToStaticMarkup(createElement(m.TerminalPermissionCards, { chatId: "c1" }))).toBe("");
    scene(m, []);
    expect(renderToStaticMarkup(createElement(m.TerminalPermissionCards, { chatId: "c1" }))).toBe("");
    scene(m, [perm("r1"), perm("r2", { toolName: "EnterWorktree", summary: "EnterWorktree: feat", reason: "ReviewGate: 리뷰 중인 파일을 덮어써요", canFollow: true })]);
    const out = renderToStaticMarkup(createElement(m.TerminalPermissionCards, { chatId: "c1" }));
    expect(out.indexOf("Terminal permission r1")).toBeLessThan(out.indexOf("Terminal permission r2"));
    expect(out).toContain("Claude Code가 Bash 사용을 요청해요");
    expect(out).toContain('aria-label="Claude Code의 허용 요청: Bash"');
    expect(out).toContain("또는 터미널에서 답하기");
    expect(out).toContain("“항상 허용”은 터미널에서만 할 수 있어요.");
    expect(out).toMatch(/data-testid="Terminal permission summary">Bash: npm test</);
    expect(out).toContain("ReviewGate: 리뷰 중인 파일을 덮어써요");
    expect(out.match(/data-testid="Terminal permission reason"/g)).toHaveLength(1);
    expect(out).toMatch(/title="거부해요[^"]*"[^>]*data-testid="Terminal permission deny">거부</);
    expect(out).toMatch(/title="이번 호출만 허용해요[^"]*"[^>]*data-testid="Terminal permission allow">한 번 허용</);
    expect(out).not.toContain("follow");
  });

  it("answers by terminal_permission_response; permission_gone is only logged, another refusal is a banner", async () => {
    scene(m, [perm("r1")]);
    await m.answerTerminalPermission("c1", "r1", true);
    await m.answerTerminalPermission("c1", "r1", false);
    expect(requested).toEqual([
      { type: "terminal_permission_response", sessionId: "c1", requestId: "r1", allow: true },
      { type: "terminal_permission_response", sessionId: "c1", requestId: "r1", allow: false },
    ]);
    // Answered in the terminal first: the card goes with the next state; nothing to say.
    refuse = "permission_gone:r1";
    await m.answerTerminalPermission("c1", "r1", true);
    expect(m.useStore.getState().errorBanner).toBeNull();
    expect(m.useStore.getState().logs.at(-1)).toContain("terminal_permission_response: permission_gone:r1");
    // The chat is no longer the live terminal chat: the banner says why.
    refuse = "terminal_not_current:c1";
    await m.answerTerminalPermission("c1", "r1", true);
    expect(m.useStore.getState().errorBanner?.message).toBeTruthy();
  });
});
