// §26 / §55.10: "이 시점으로 되돌리기" puts files and the chat back, so it opens on Cancel — Return cancels, Tab reaches the
// red Rewind button. (That the focus lands there, and Ctrl+Enter pressing nothing, are checked in a real Chromium by the
// rewind-dialog shot.)
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The dialog's module reads the store, which reads the page's theme and settings when it loads.
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32" } };
const { RewindDialog } = await import("./RewindDialog");

/** Each button's opening tag, by its test id. */
const button = (html: string, testId: string) => new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "";

describe("the rewind dialog's focused button", () => {
  it("Cancel; the red Rewind button does not ask for the focus", () => {
    const html = renderToStaticMarkup(createElement(RewindDialog, { turn: 1, onClose: () => undefined }));
    expect(button(html, "Cancel")).toContain("autofocus");
    expect(button(html, "Rewind confirm")).not.toContain("autofocus");
    expect(button(html, "Rewind confirm")).toContain('class="danger"');
  });
});
