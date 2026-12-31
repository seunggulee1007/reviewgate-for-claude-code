/**
 * §57.5 / §57.17 (plan §4.2): a terminal chat's column rendered to static HTML (as the card tests do) — the strip, its
 * buttons' names and tooltips, the start problem, the read-only placeholder, the tab's glyph — and the pure rules of
 * terminalChat.ts (which chat is a terminal chat, the attention a wait raises).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewState, TerminalSessionState } from "@reviewgate/engine";
import { initI18n } from "./i18n";

async function load() {
  (globalThis as unknown as { document: unknown }).document = {
    documentElement: { dataset: {} },
    hasFocus: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    createElement: () => ({ className: "", isConnected: false, remove: () => undefined, contains: () => false }),
    querySelector: () => null,
  };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: {} }), notify: async () => true, onEvent: () => () => undefined, platform: "win32" },
  };
  (globalThis as unknown as { localStorage: unknown }).localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  const { useStore } = await import("./store");
  const ChatPane = (await import("./components/chat/ChatPane")).default;
  const chat = await import("./terminal/terminalChat");
  const host = await import("./terminal/termHost");
  const viewed = await import("./viewedChat");
  const tab = await import("./tabAttention");
  return { useStore, ChatPane, chat, host, viewed, tab };
}

/** Server rendering reads a store's initial state (zustand's getServerSnapshot): set both. */
function put<T extends object>(store: { getInitialState(): T; setState(p: Partial<T>): void }, patch: Partial<T>): void {
  Object.assign(store.getInitialState(), patch);
  store.setState(patch);
}

const term = (over: Partial<TerminalSessionState> = {}): TerminalSessionState => ({ running: true, hooksSeen: false, promptId: null, waiting: null, interruptSuspected: false, ...over });

describe("terminal chat column (§57.5)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  const setState = (session: Partial<ReviewState["session"]>, currentId = "t1", backgroundTerminals?: NonNullable<ReviewState["sessions"]>["backgroundTerminals"]) => {
    const init = m.useStore.getInitialState();
    put(m.useStore, {
      state: {
        ...init.state,
        project: { path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: null },
        sessions: {
          list: [
            { id: "t1", title: "Terminal one", kind: "terminal" },
            { id: "c1", title: "Classic one" },
          ],
          currentId,
          openTabIds: ["t1", "c1"],
          ...(backgroundTerminals ? { backgroundTerminals } : {}),
        },
        session: { ...init.state.session, ...session },
      } as unknown as ReviewState,
    });
  };
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
    m.host.setTerminalLoader(() => new Promise(() => undefined)); // never loads: the markup only
  });

  it("shows the strip over the terminal: the trust hint first, Find and Restart named", () => {
    setState({ terminal: term() });
    m.host.adoptTerminal("p1", "chat", { sessionId: "t1" });
    put(m.chat.useTerminalChats, { bySession: { t1: { ptyId: "p1", opening: false, failed: null, startedAt: Date.now() } } });
    const out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain('data-testid="Terminal chat"');
    expect(out).toContain("If Claude Code asks whether to trust this folder, choose Yes");
    expect(out).toContain("Trust this folder? Choose Yes");
    expect(out).toContain("Ctrl+L redraws it");
    expect(out).toContain('aria-label="Restart Claude Code"');
    expect(out).toContain('title="Restart Claude Code in this terminal — the conversation is resumed; text typed and not sent is lost"');
    expect(out).toContain('aria-label="Find in terminal"');
    expect(out).toContain('aria-label="Terminal chat — Claude Code itself runs in this chat"');
    // No composer, no transcript in a terminal chat.
    expect(out).not.toContain('data-testid="Composer"');
    expect(out).not.toContain("Review now");
    expect(out).not.toContain('data-testid="Terminal chat overlay"');
  });

  it("Review now after Esc; the waits in words", () => {
    setState({ terminal: term({ hooksSeen: true, interruptSuspected: true }) });
    const s0 = m.useStore.getInitialState();
    put(m.useStore, { state: { ...s0.state, gate: { ...s0.state.gate, phase: "running" } } });
    const out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain("Review now");
    expect(out).toContain("End this turn and review its changes now");
    setState({ terminal: term({ hooksSeen: true, waiting: { kind: "question", message: "Which file?", since: "2026-11-20T01:00:00Z" } }) });
    expect(renderToStaticMarkup(createElement(m.ChatPane))).toContain("Claude Code asked you a question in the terminal");
  });

  it("the tab carries the terminal glyph", () => {
    setState({ terminal: term() });
    const out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain('data-testid="Chat tab terminal"');
    expect(out).toContain('title="Terminal chat — Claude Code itself runs in this chat"');
    expect((out.match(/data-testid="Chat tab terminal"/g) ?? []).length).toBe(1);
  });

  it("an engine refusal: why, and Try Again with its tooltip", () => {
    setState({ terminal: null });
    put(m.chat.useTerminalChats, { bySession: { t1: { ptyId: null, opening: false, failed: "Terminal chats need Claude Code 2.1.295 or later — update it with `claude update`", startedAt: 0 } } });
    const out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain("Claude Code could not start here");
    expect(out).toContain("2.1.295");
    expect(out).toContain("Try Again");
    expect(out).toContain("Ask ReviewGate&#x27;s engine again how to start Claude Code for this chat");
    expect(out).toContain('data-testid="Chat tab terminal stopped"');
  });

  it("starting: a spinner and words", () => {
    setState({ terminal: null });
    put(m.chat.useTerminalChats, { bySession: { t1: { ptyId: null, opening: true, failed: null, startedAt: 0 } } });
    expect(renderToStaticMarkup(createElement(m.ChatPane))).toContain("Starting Claude Code…");
  });

  it("a terminal chat shown read-only: no terminal, continue in it", () => {
    setState({}, "c1");
    put(m.viewed.useViewedChat, { chat: { id: "t1", liveId: "c1", items: [], start: null, oldestAt: null, loading: false, error: null } });
    const out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain('data-testid="Viewed terminal chat"');
    expect(out).toContain("This chat runs Claude Code in a terminal");
    expect(out).toContain("Continue in this chat");
    expect(out).not.toContain('data-testid="Terminal chat terminal"');
    put(m.viewed.useViewedChat, { chat: null });
  });

  it("§57.10 a terminal chat running in the background: its tab's dot and close tooltip, and the read-only words", () => {
    put(m.viewed.useViewedChat, { chat: { id: "t1", liveId: "c1", items: [], start: null, oldestAt: null, loading: false, error: null } });
    setState({}, "c1", [{ chatId: "t1", running: true, hooksSeen: true, waiting: null }]);
    let out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain('data-testid="Chat tab terminal background"');
    expect(out).toContain('title="Claude Code keeps running in the background — continue in this chat to type in it"');
    expect(out).toContain('aria-label="Claude Code running in the background"');
    expect(out).toContain('title="Close tab (Ctrl+Shift+W) — its Claude Code running in the background stops; the chat stays in History"');
    expect(out).toContain('data-testid="Viewed terminal chat background"');
    expect(out).toContain("What you typed and did not send is still there.");
    expect(out).toContain("Continue in this chat");
    // It waits in its TUI: an orange bell, and the read-only view says what for.
    setState({}, "c1", [{ chatId: "t1", running: true, hooksSeen: true, waiting: { kind: "permission", message: "Bash", since: "2026-12-01T00:00:00Z" } }]);
    out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).toContain('data-testid="Chat tab terminal waiting"');
    expect(out).toContain('title="Claude Code waits for you in this terminal — continue in this chat to answer it"');
    expect(out).toContain("Its Claude Code waits for your permission — continue in this chat to answer it in the terminal.");
    setState({}, "c1", [{ chatId: "t1", running: true, hooksSeen: true, waiting: { kind: "question", message: "?", since: "2026-12-01T00:00:00Z" } }]);
    expect(renderToStaticMarkup(createElement(m.ChatPane))).toContain("Its Claude Code asked you a question — continue in this chat to answer it in the terminal.");
    // Not in the background (the engine ended it): the plain words, the plain tab.
    setState({}, "c1");
    out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).not.toContain('data-testid="Chat tab terminal background"');
    expect(out).toContain('title="Close tab (Ctrl+Shift+W) — the chat stays in History"');
    expect(out).toContain("Its terminal runs while it is the live chat.");
    put(m.viewed.useViewedChat, { chat: null });
  });

  it("a classic chat keeps its transcript and composer", () => {
    setState({}, "c1");
    const out = renderToStaticMarkup(createElement(m.ChatPane));
    expect(out).not.toContain('data-testid="Terminal chat"');
  });
});

describe("terminalChat rules", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  const state = (currentId: string, terminal: TerminalSessionState | null = null) =>
    ({
      sessions: { list: [{ id: "t1", title: "T", kind: "terminal" }, { id: "c1", title: "C" }], currentId, openTabIds: [] },
      session: { terminal },
      gate: { phase: "idle", pendingCount: 0 },
    }) as unknown as ReviewState;

  it("which chat is a terminal chat", () => {
    expect(m.chat.chatKindOf(state("t1"), "t1")).toBe("terminal");
    expect(m.chat.chatKindOf(state("t1"), "c1")).toBe("chat");
    expect(m.chat.chatKindOf(state("t1"), "gone")).toBe("chat");
    expect(m.chat.liveTerminalChatId(state("t1"))).toBe("t1");
    expect(m.chat.liveTerminalChatId(state("c1"))).toBeNull();
  });

  it("a wait raises one attention per wait, in the Mac's words", () => {
    const waiting = { kind: "permission" as const, message: "Bash: npm run build", since: "2026-11-20T01:02:03Z" };
    const a = m.chat.terminalWaitingAttention(waiting, "t1");
    expect(a).toEqual({ kind: "permission", headline: "Permission needed in the terminal", body: "Permission needed in the terminal — Bash: npm run build", key: "term:t1:2026-11-20T01:02:03Z" });
    expect(m.chat.terminalWaitingAttention({ ...waiting, kind: "question", message: "x".repeat(300) }, "t1").body.length).toBeLessThan(220);
    expect(m.chat.terminalWaitingOf(state("t1", term({ waiting })))).toEqual(waiting);
    expect(m.chat.terminalWaitingOf(state("c1", term({ waiting })))).toBeNull();
  });

  it("§57.15 a bridged dialog raises its own attention, with [한 번 허용] only when it shows whole; its wait is not raised too", () => {
    const p = { requestId: "r1", toolName: "Bash", summary: "Bash: npm run build", reason: null, since: "2026-12-01T00:00:00Z" };
    // The headline goes in the toast's title: the body starts with what is asked.
    expect(m.chat.terminalPermissionAttention(p, "t1")).toEqual({ kind: "permission", headline: "Permission needed in the terminal", body: "Bash: npm run build", key: "termperm:t1:r1", answers: "allowDeny" });
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "", reason: "touches .env" }, "t1").body).toBe("Bash — touches .env");
    // Not shown whole: a second line, clipped by the engine, or a body over what a toast shows in 4 lines — [거부] alone.
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "Bash: a\nb" }, "t1").answers).toBe("deny");
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "Bash: long…" }, "t1").answers).toBe("deny");
    expect(m.chat.TOAST_WHOLE_BODY_MAX).toBe(80);
    expect(m.chat.terminalAttentionTitle("Permission needed in the terminal", "acme")).toBe("Permission needed in the terminal — acme");
    expect(m.chat.terminalAttentionTitle("Permission needed in the terminal", null)).toBe("Permission needed in the terminal");
    expect(m.chat.terminalAttentionTitle(undefined, "acme")).toBe("ReviewGate — acme");
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "x".repeat(80) }, "t1").answers).toBe("allowDeny");
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "x".repeat(81) }, "t1").answers).toBe("deny");
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "x".repeat(140) }, "t1").answers).toBe("deny"); // the Mac would offer it
    // The reason counts: a short command with a long warning would hide the warning.
    expect(m.chat.terminalPermissionAttention({ ...p, summary: "Bash: rm -rf build", reason: "y".repeat(70) }, "t1").answers).toBe("deny");
    const waiting = { kind: "permission" as const, message: "Bash: npm run build", since: "2026-12-01T00:00:01Z" };
    const live = m.chat.terminalAttentions(state("t1", term({ waiting, permissions: [p] })));
    expect([...live.keys()]).toEqual(["termperm:t1:r1"]);
    expect(live.get("termperm:t1:r1")).toMatchObject({ kind: "permission", headline: "Permission needed in the terminal", body: "Bash: npm run build", target: { chatId: "t1", requestId: "r1" }, answers: "allowDeny" });
    // No dialog to answer (the bridge off, answered): the plain wait, without buttons.
    const plain = m.chat.terminalAttentions(state("t1", term({ waiting, permissions: [] })));
    expect([...plain.entries()]).toEqual([["term:t1:2026-12-01T00:00:01Z", { kind: "permission", body: "Permission needed in the terminal — Bash: npm run build", target: { chatId: "t1" } }]]);
    // A question is its own wait, raised beside the dialog.
    expect([...m.chat.terminalAttentions(state("t1", term({ waiting: { ...waiting, kind: "question" }, permissions: [p] }))).keys()]).toEqual(["termperm:t1:r1", "term:t1:2026-12-01T00:00:01Z"]);
    // Not the live chat: its dialogs are not the app's to answer.
    expect(m.chat.terminalAttentions(state("c1", term({ permissions: [p] }))).size).toBe(0);
  });

  it("§57.10 a background terminal: whose it is, and its wait raises attention with the key it has when live", () => {
    const waiting = { kind: "question" as const, message: "Which file?", since: "2026-12-01T00:00:00Z" };
    const bg = (currentId: string, w: typeof waiting | null, running = true) =>
      ({ ...state(currentId), sessions: { ...state(currentId).sessions, backgroundTerminals: [{ chatId: "t1", running, hooksSeen: true, waiting: w }] } }) as unknown as ReviewState;
    expect(m.chat.backgroundTerminalOf(bg("c1", null), "t1")).toMatchObject({ chatId: "t1" });
    expect(m.chat.backgroundTerminalOf(bg("c1", null, false), "t1")).toBeNull();
    expect(m.chat.backgroundTerminalOf(bg("t1", null), "t1")).toBeNull(); // the live chat is not in the background
    expect(m.chat.backgroundTerminalOf(state("c1"), "t1")).toBeNull();
    expect([...m.chat.terminalWaits(bg("c1", waiting))]).toEqual([["term:t1:2026-12-01T00:00:00Z", { chatId: "t1", waiting }]]);
    expect(m.chat.terminalWaits(bg("c1", null)).size).toBe(0);
    // Back as the live chat with the same wait: the same key — nothing new is raised.
    expect([...m.chat.terminalWaits(state("t1", term({ waiting }))).keys()]).toEqual(["term:t1:2026-12-01T00:00:00Z"]);
  });

  it("the sweep: a non-live chat's ended or refused terminal is forgotten, a background one stays; the live one opens once", () => {
    const pty = (ptyId: string | null, over: Partial<{ opening: boolean; failed: string | null }> = {}) => ({ ptyId, opening: false, failed: null, startedAt: 0, ...over });
    const chats = {
      live: pty(null),
      bg: pty("p-bg"),
      ended: pty("p-ended"),
      refused: pty(null, { failed: "cli_not_found" }),
      starting: pty(null, { opening: true }),
    };
    const runs = (id: string) => id === "p-bg";
    expect(m.chat.sweepPlan("live", true, chats, runs)).toEqual({
      forget: [{ sessionId: "ended", ptyId: "p-ended" }, { sessionId: "refused", ptyId: null }],
      open: "live",
    });
    // The live chat with a PTY, starting, or refused: nothing opens; no project: nothing opens; no live terminal chat: all go but the runs.
    expect(m.chat.sweepPlan("bg", true, chats, runs).open).toBeNull();
    expect(m.chat.sweepPlan("starting", true, chats, runs).open).toBeNull();
    expect(m.chat.sweepPlan("refused", true, chats, runs).open).toBeNull();
    expect(m.chat.sweepPlan("live", false, chats, runs).open).toBeNull();
    expect(m.chat.sweepPlan(null, true, chats, runs).forget.map((f) => f.sessionId)).toEqual(["live", "ended", "refused"]);
  });

  it("a wait notifies once: remembered a while after it left the state, at most so many", () => {
    const seen = new Map<string, number>();
    expect(m.chat.newWaitKeys(seen, ["a", "b"], 0)).toEqual(["a", "b"]);
    expect(m.chat.newWaitKeys(seen, ["a", "b"], 1000)).toEqual([]);
    // A snapshot during a switch drops "a" for a moment: back within the minute it is not new.
    expect(m.chat.newWaitKeys(seen, ["b"], 2000)).toEqual([]);
    expect(m.chat.newWaitKeys(seen, ["a", "b"], 3000)).toEqual([]);
    // Gone for longer than that: forgotten (a new wait has a new key anyway).
    m.chat.newWaitKeys(seen, [], 3000 + m.chat.WAIT_KEY_KEEP_MS + 1);
    expect(seen.size).toBe(0);
    // Bounded: the least recently seen go first.
    const many = new Map<string, number>();
    m.chat.newWaitKeys(many, Array.from({ length: 10 }, (_, i) => `k${i}`), 0, 60_000, 4);
    expect([...many.keys()]).toEqual(["k6", "k7", "k8", "k9"]);
  });

  it("the Changes tab's dot says Claude Code waits", () => {
    const s = state("t1", term({ waiting: { kind: "question", message: "?", since: "x" } }));
    expect(m.tab.changesStatus(s)).toEqual({ kind: "waiting", reason: "question" });
  });
});
