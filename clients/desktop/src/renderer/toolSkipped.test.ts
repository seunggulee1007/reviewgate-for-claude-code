import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { EngineEvent, TranscriptItem } from "@reviewgate/engine";
import { initI18n } from "./i18n";

/** The store and the chat components read `window` / `document` when they load. */
async function load() {
  (globalThis as unknown as { document: unknown }).document ??= { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window ??= {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), onEvent: () => () => undefined, getSettings: async () => ({}), setSettings: async (p: unknown) => p, setUI: async () => undefined, platform: "darwin", sep: "/" },
  };
  return { ...(await import("./components/chat/ToolRows")), ...(await import("./store")), ...(await import("./agentDetails")) };
}

const MARKER = "[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]";
const base = { kind: "toolResult" as const, id: 1, toolUseId: "t1", isError: true, preview: MARKER };

// docs/PROTOCOL.md §50: a call the CLI never ran (planned next to a question) is a quiet "Skipped" row, no red "Tool error".
describe("a tool call the CLI skipped", () => {
  beforeAll(() => initI18n("ko", "darwin"));

  it("is '건너뜀' with what it means, and an error without the mark stays an error", async () => {
    const { ToolResultRow } = await load();
    const skipped = renderToStaticMarkup(createElement(ToolResultRow, { item: { ...base, skipped: true }, toolName: "Write" }));
    expect(skipped).toContain('data-testid="Tool skipped"');
    expect(skipped).toContain("건너뜀");
    expect(skipped).toContain("이 호출은 실행되지 않았고 아무것도 바꾸지 않았어요");
    expect(skipped).toContain("아직 필요하면 Claude가 다시 실행해요");
    expect(skipped).not.toContain("도구 오류");
    expect(skipped).not.toContain('class="error"');
    const plain = renderToStaticMarkup(createElement(ToolResultRow, { item: base, toolName: "Write" }));
    expect(plain).toContain("✕ 도구 오류");
  }, 60_000);

  it("the store keeps the mark, live and restored", async () => {
    const { useStore } = await load();
    const ev = (skipped?: unknown) => ({ type: "tool_result", toolUseId: "t1", isError: true, preview: MARKER, ...(skipped !== undefined ? { skipped } : {}) }) as EngineEvent;
    useStore.setState({ transcript: [] });
    for (const e of [ev(true), ev(), ev("yes")]) useStore.getState().handleEvent(e);
    expect(useStore.getState().transcript.map((i) => i.kind === "toolResult" && i.skipped === true)).toEqual([true, false, false]);
    useStore.setState({ transcriptRestored: false, transcript: [] });
    const row: TranscriptItem = { at: "2026-12-14T03:00:00.000Z", turn: 1, kind: "tool_result", toolUseId: "t1", isError: true, preview: MARKER, skipped: true };
    useStore.getState().handleEvent({ type: "transcript_restore", items: [row] });
    expect(useStore.getState().transcript.find((i) => i.kind === "toolResult")).toMatchObject({ skipped: true });
  }, 60_000);

  it("a skipped Agent call did not fail and has no report", async () => {
    const { agentViewOf, statusText } = await load();
    const use = { kind: "toolUse" as const, id: 1, toolUseId: "t1", name: "Agent", input: { description: "look" } };
    const view = agentViewOf({ use, result: { ...base, skipped: true }, running: true, continuations: 0 });
    expect([view.status, view.skipped, view.reportPreview, statusText(view)]).toEqual(["stopped", true, "", "건너뜀"]);
    expect(agentViewOf({ use, result: base, running: true, continuations: 0 }).status).toBe("failed");
  }, 60_000);
});
