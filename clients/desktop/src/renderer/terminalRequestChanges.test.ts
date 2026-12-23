// §57.14 / §57.17 on Windows: a terminal chat's Request changes goes to the engine as a request (it stages it) — while its
// turn runs too (staged for that turn's Stop); a refusal is a banner, never a press that does nothing. A chat still fires it.
import { describe, expect, it } from "vitest";
import type { EngineCommand, ReviewState } from "@reviewgate/engine";

const sent: EngineCommand[] = [];
const requested: EngineCommand[] = [];
let refuse: string | null = null;

async function loadStore() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: (c: EngineCommand) => void sent.push(c),
      requestDetailed: async (c: EngineCommand) => {
        requested.push(c);
        return refuse ? { ok: false, error: refuse, code: refuse.split(":")[0] } : { ok: true, reply: {} };
      },
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  };
  return { store: await import("./store") };
}

describe("Request changes in a Windows terminal chat", () => {
  it("is a request the engine stages (a running turn takes it too); a refusal is a banner; a chat fires it", async () => {
    const { store } = await loadStore();
    const s = store.useStore.getState().state;
    const withKind = (kind: "terminal" | "chat", gate: Partial<ReviewState["gate"]> = { canRequestChanges: true }, running = true) =>
      store.useStore.setState({
        state: {
          ...s,
          gate: { ...s.gate, ...gate },
          reviewNotes: [{ id: "n1", path: "a", line: 1, side: "new", excerpt: "", body: "x" }],
          session: { ...s.session, terminal: kind === "terminal" ? { running, hooksSeen: true, promptId: null, waiting: null, interruptSuspected: false } : null },
          sessions: { ...s.sessions, currentId: "c1", list: [{ id: "c1", title: "t", kind }] },
        } as unknown as ReviewState,
      });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    withKind("terminal");
    store.useStore.getState().requestChanges("keep it short");
    await settle();
    expect(requested).toEqual([{ type: "request_changes", extra: "keep it short" }]);
    expect(sent).toEqual([]);
    // Its turn runs: the gate says no, the terminal's Stop takes it.
    withKind("terminal", { canRequestChanges: false, phase: "running" });
    store.useStore.getState().requestChanges(null);
    await settle();
    expect(requested.at(-1)).toEqual({ type: "request_changes" });
    // Its Claude Code is not running: nothing to take it, nothing sent.
    withKind("terminal", { canRequestChanges: false, phase: "running" }, false);
    store.useStore.getState().requestChanges(null);
    await settle();
    expect(requested).toHaveLength(2);
    // The engine refuses (a turn the app thought open): the banner says why.
    refuse = "request_changes_unavailable:running";
    withKind("terminal");
    store.useStore.getState().requestChanges(null);
    await settle();
    expect(store.useStore.getState().errorBanner?.message).toBeTruthy();
    refuse = null;
    withKind("chat");
    store.useStore.getState().requestChanges(null);
    expect(sent).toEqual([{ type: "request_changes", extra: undefined }]);
  });
});
