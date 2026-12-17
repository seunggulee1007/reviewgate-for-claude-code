/** The plan card's refusal line stands over its answers, outside the part that scrolls (a short chat hid it there). */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewState } from "@reviewgate/engine";
import { initI18n } from "./i18n";

vi.mock("./components/chat/Markdown", () => ({ Markdown: () => null })); // its sanitizer needs a page

describe("the plan card's refusal line", () => {
  it("is right above the answers, after the scrolling content", async () => {
    initI18n("en", "win32");
    Object.assign(globalThis, {
      document: { documentElement: { dataset: {} }, hasFocus: () => true },
      window: {
        matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
        rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: { type: "result", ok: true } }), setUI: async () => undefined, onEvent: () => () => undefined, platform: "win32", sep: "\\" },
      },
    });
    const { useStore } = await import("./store");
    const { PlanCard } = await import("./components/chat/PlanCard");
    const s = useStore.getState().state;
    useStore.setState({ planNotice: "Claude is not running", state: { ...s, session: { ...s.session, permissionMode: "plan", pendingPlan: { path: null, plan: "1. One", at: "2026-01-15T09:30:00.000Z", steps: [] } } } as unknown as ReviewState });
    Object.assign(useStore.getInitialState(), useStore.getState()); // what server rendering reads
    const html = renderToStaticMarkup(createElement(PlanCard));
    expect(html).toContain("Claude is not running");
    expect(html).toMatch(/<\/span><\/div><div[^>]*data-testid="Plan notice"[^>]*>[^<]*<\/div><div class="actions">/);
  });
});
