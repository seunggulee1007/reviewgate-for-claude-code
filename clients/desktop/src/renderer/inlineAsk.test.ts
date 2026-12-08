/**
 * MARK: guide — docs/PROTOCOL.md §80.1: what a spot asks (its anchor and its chips' questions) and `askInline` — a thread
 * asked at the code reaches the side store without moving the side panel; a refusal comes back in words for the composer.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { EngineCommand, SideThread } from "@reviewgate/engine";
import { chipQuestion } from "./explainQuestions";
import { sameSpot, spotAnchor, spotQuestion, useInlineAsk, type AskSpot } from "./inlineAsk";

const path = "src/acme/OrderService.java";

describe("a spot's anchor and questions (§80.1)", () => {
  it("anchors a line on its side, a hunk by id, a block at its start line (new side) — inline, with the blob", () => {
    expect(spotAnchor({ kind: "line", path, side: "old", line: 12 }, "b1")).toEqual({ path, inline: true, blob: "b1", line: 12, side: "old" });
    expect(spotAnchor({ kind: "hunk", path, hunkId: 3 }, "b1")).toEqual({ path, inline: true, blob: "b1", hunkId: 3 });
    expect(spotAnchor({ kind: "block", path, start: 40, end: 52 }, undefined)).toEqual({ path, inline: true, line: 40, side: "new" });
  });

  it("asks a line without its code, a selection and a block with theirs, a hunk by the file's name", () => {
    const line: AskSpot = { kind: "line", path, side: "new", line: 42, lineText: "total += p;" };
    expect(spotQuestion("does", line)).toBe(chipQuestion("does", path, { line: 42 }));
    expect(spotQuestion("syntax", line)).toBe(chipQuestion("syntax", path, { line: 42, code: "total += p;" }));
    const selection: AskSpot = { kind: "line", path, side: "new", line: 40, last: 52, code: "a\nb" };
    expect(spotQuestion("risky", selection)).toBe(chipQuestion("risky", path, { line: 40, last: 52, code: "a\nb" }));
    expect(spotQuestion("why", { kind: "block", path, start: 40, end: 52, code: "a\nb" })).toBe(chipQuestion("why", path, { line: 40, last: 52, code: "a\nb" }));
    expect(spotQuestion("does", { kind: "hunk", path, hunkId: 0 })).toBe(chipQuestion("does", path, {}));
  });

  it("knows the same place", () => {
    const a: AskSpot = { kind: "line", path, side: "new", line: 4 };
    expect(sameSpot(a, { ...a, lineText: "x" })).toBe(true);
    expect(sameSpot(a, { ...a, side: "old" })).toBe(false);
    expect(sameSpot({ kind: "hunk", path, hunkId: 1 }, { kind: "hunk", path, hunkId: 1 })).toBe(true);
    expect(sameSpot(null, a)).toBe(false);
    useInlineAsk.getState().open(a);
    expect(useInlineAsk.getState().spot).toEqual(a);
    useInlineAsk.getState().close();
    expect(useInlineAsk.getState().spot).toBeNull();
  });
});

describe("askInline (§80)", () => {
  let sent: EngineCommand[] = [];
  let answer: (c: EngineCommand) => unknown = () => ({ ok: true, reply: {} });

  async function loadStore() {
    (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
    (globalThis as unknown as { window: unknown }).window = {
      matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
      rg: {
        send: () => undefined,
        request: async () => ({}),
        requestDetailed: async (c: EngineCommand) => {
          sent.push(c);
          return answer(c);
        },
        setSettings: async (p: Record<string, unknown>) => p,
        getSettings: async () => ({}),
        setUI: async () => undefined,
        notify: async () => true,
        onEvent: () => () => undefined,
        platform: "win32",
        sep: "\\",
      },
    };
    return (await import("./store")).useStore;
  }

  const thread = (id: string, over: Partial<SideThread> = {}): SideThread => ({
    id,
    mainSessionId: "s1",
    anchor: { path, line: 42, side: "new", inline: true, blob: "b1" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    title: "What does this do? OrderService.java:42",
    messages: [{ role: "user", text: "What does this do? OrderService.java:42", at: "2026-01-01T00:00:00Z" }],
    status: "running",
    error: null,
    sessionId: null,
    fork: null,
    costUSD: 0,
    ...over,
  });

  beforeEach(() => {
    sent = [];
  });

  it("a new question goes out with its inline anchor; its thread lands in the store; the side panel stays as it was", async () => {
    const useStore = await loadStore();
    useStore.setState({ sideView: { kind: "list" }, sideNotice: "earlier notice", sideAsking: false });
    answer = () => ({ ok: true, reply: { type: "side_thread", thread: thread("t-1") } });
    const anchor = spotAnchor({ kind: "line", path, side: "new", line: 42 }, "b1");
    expect(await useStore.getState().askInline("  What does this do? OrderService.java:42  ", { anchor })).toBeNull();
    expect(sent).toEqual([{ type: "side_ask", question: "What does this do? OrderService.java:42", anchor }]);
    expect(useStore.getState().side.threads["t-1"]?.anchor?.inline).toBe(true);
    expect(useStore.getState().sideView).toEqual({ kind: "list" });
    expect(useStore.getState().sideNotice).toBe("earlier notice");
    expect(useStore.getState().sideAsking).toBe(false);
  });

  it("a follow-up names its thread only; a refusal comes back in words and the panel's notice is untouched", async () => {
    const useStore = await loadStore();
    useStore.setState({ sideNotice: null });
    answer = () => ({ ok: true, reply: { type: "side_thread", thread: thread("t-1", { status: "idle" }) } });
    expect(await useStore.getState().askInline("And the else?", { threadId: "t-1" })).toBeNull();
    expect(sent.at(-1)).toEqual({ type: "side_ask", question: "And the else?", threadId: "t-1" });
    answer = () => ({ ok: false, error: "side_limit", code: "side_limit" });
    const refusal = await useStore.getState().askInline("Why?", { anchor: { path, hunkId: 0, inline: true } });
    expect(refusal).toEqual(expect.any(String));
    expect(refusal!.length).toBeGreaterThan(0);
    expect(useStore.getState().sideNotice).toBeNull();
    expect(await useStore.getState().askInline("   ", { threadId: "t-1" })).toBe("Type a question first.");
  });
});

describe("the composer's state (§80.1)", () => {
  const spot: AskSpot = { kind: "line", path: "app/sync.py", side: "new", line: 12 };

  it("takes the keyboard once, as it opens — not when drawn again", () => {
    const s = () => useInlineAsk.getState();
    s().open(spot, "b1");
    expect(s().takesFocus).toBe(true);
    s().tookFocus();
    expect(s().takesFocus).toBe(false);
    s().close();
  });

  it("closes when a snapshot moves its file to another blob, keeping the text for the next composer on that file", () => {
    const s = () => useInlineAsk.getState();
    s().open(spot, "b1");
    s().setDraft("why three?");
    expect(s().closeIfStale("b1")).toBe(false); // the same blob
    expect(s().closeIfStale(undefined)).toBe(false); // unknown: it stays
    expect(s().closeIfStale("b2")).toBe(true);
    expect(s().spot).toBeNull();
    s().open({ kind: "hunk", path: "other.py", hunkId: 1 }, "x");
    expect(s().draft).toBe(""); // another file: not its text
    s().close();
    s().open({ ...spot, line: 14 }, "b2");
    expect(s().draft).toBe(""); // the other file's open took the leftover away
    s().close();
    // opened without a blob (unknown), it never closes as stale
    s().open(spot);
    expect(s().closeIfStale("b9")).toBe(false);
    s().close();
  });

  it("a stale close's text comes back on that file", () => {
    const s = () => useInlineAsk.getState();
    s().open(spot, "b1");
    s().setDraft("why three?");
    s().closeIfStale("b2");
    s().open({ ...spot, line: 20 }, "b2");
    expect(s().draft).toBe("why three?");
    expect(s().leftover).toBeNull();
    s().close();
    expect(s().draft).toBe("");
  });
});
