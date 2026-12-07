/**
 * §81.4: the hunk's "문법" button always shows its book icon — a narrow pane hides only the label (diff.css), so it is never
 * an empty pill — and its tooltip and accessible name say what it does. (react-dom/server; the store with the window mocked.)
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let ExplainHunkButton: FunctionComponent<{ path: string; hunkId: number }>;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: { type: "result", ok: true } }), onEvent: () => () => undefined, platform: "win32" },
  };
  ExplainHunkButton = (await import("./SideAsk")).ExplainHunkButton;
});

describe("the hunk's 문법 button (§81.4)", () => {
  it("has its icon before the label, the action as tooltip and name", () => {
    const html = renderToStaticMarkup(createElement(ExplainHunkButton, { path: "app/cart.py", hunkId: 2 }));
    expect(html).toMatch(/^<button type="button" class="side-ask" title="Ask Claude to explain the syntax here and how it works — the answer opens under the code; the main conversation is not affected" data-testid="Explain hunk 2" aria-label="Explain the Syntax of This Part"><svg class="rg-icon side-ask-icon"/);
    expect(html).toMatch(/<\/svg><span class="side-ask-label">Syntax<\/span><\/button>$/);
  });
});
