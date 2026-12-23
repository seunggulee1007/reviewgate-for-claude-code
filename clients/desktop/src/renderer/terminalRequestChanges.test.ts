// §57.14 / §57.17 on Windows: a terminal chat stages no Request changes — the store says why instead of sending a
// request the engine would refuse (`terminal_chat`); a chat still sends it.
import { describe, expect, it } from "vitest";
import type { EngineCommand, ReviewState } from "@reviewgate/engine";

const sent: EngineCommand[] = [];

async function loadStore() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: (c: EngineCommand) => void sent.push(c), onEvent: () => () => undefined, platform: "win32", sep: "\\" },
  };
  return { store: await import("./store"), toast: await import("./toast") };
}

describe("Request changes in a Windows terminal chat", () => {
  it("is said, not sent; a chat sends it", async () => {
    const { store, toast } = await loadStore();
    const s = store.useStore.getState().state;
    const withKind = (kind: "terminal" | "chat") => store.useStore.setState({
      state: {
        ...s,
        gate: { ...s.gate, canRequestChanges: true },
        reviewNotes: [{ id: "n1", path: "a", line: 1, side: "new", excerpt: "", body: "x" }],
        sessions: { ...s.sessions, currentId: "c1", list: [{ id: "c1", title: "t", kind }] },
      } as unknown as ReviewState,
    });
    withKind("terminal");
    store.useStore.getState().requestChanges(null);
    expect(sent).toEqual([]);
    expect(toast.useToast.getState().text).toMatch(/Mac only for now — tell Claude Code in the terminal/);
    withKind("chat");
    store.useStore.getState().requestChanges(null);
    expect(sent).toEqual([{ type: "request_changes", extra: undefined }]);
  });
});
