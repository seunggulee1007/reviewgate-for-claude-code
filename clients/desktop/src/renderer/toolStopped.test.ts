import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

/** ToolRows imports the store, which reads `window` / `document` when it loads. */
async function loadToolRows() {
  (globalThis as unknown as { document: unknown }).document ??= { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window ??= {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), onEvent: () => () => undefined, getSettings: async () => ({}), setSettings: async (p: unknown) => p, setUI: async () => undefined, platform: "darwin", sep: "/" },
  };
  return import("./components/chat/ToolRows");
}

// Sweep2 c.1: the Bash call the user's Stop ended reads "Stopped" in the neutral tone, not a red "Tool error".
describe("a tool call the user stopped", () => {
  it("is '■ Stopped' (no error class) with stoppedBy user, and a plain error stays '✕ Tool error'", async () => {
    const { ToolResultRow } = await loadToolRows();
    const base = { kind: "toolResult" as const, id: 1, toolUseId: "t1", isError: true, preview: "[Request interrupted by user for tool use]" };
    const stopped = renderToStaticMarkup(createElement(ToolResultRow, { item: { ...base, stoppedBy: "user" }, toolName: "Bash" }));
    expect(stopped).toContain("■ Stopped");
    expect(stopped).toContain('data-testid="Tool stopped"');
    expect(stopped).not.toContain('class="error"');
    const failed = renderToStaticMarkup(createElement(ToolResultRow, { item: { ...base, preview: "exit 1" }, toolName: "Bash" }));
    expect(failed).toContain("✕ Tool error");
    expect(failed).toContain('class="error"');
  }, 60_000); // loading the store and the chat components is slow on a busy machine
});
