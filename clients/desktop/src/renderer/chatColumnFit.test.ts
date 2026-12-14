import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chatFixedHeight, draggedPanelHeight } from "./chatColumnFit";

const part = (height: number, extra: Partial<{ marginTop: number; marginBottom: number; transcript: boolean }> = {}) => ({ height, marginTop: 0, marginBottom: 0, transcript: false, ...extra });

describe("the chat column's fixed height (the panes row's floor)", () => {
  it("adds every part but the transcript, margins included, rounded down (no sliver of transcript left)", () => {
    // tabs, transcript, HUD, a context banner with its 6 px top margin, the composer with a pending banner
    expect(chatFixedHeight([part(34), part(400, { transcript: true }), part(30.5), part(28, { marginTop: 6 }), part(271)])).toBe(369);
  });

  it("is 0 with only the transcript, and never counts a negative margin", () => {
    expect(chatFixedHeight([part(120, { transcript: true })])).toBe(0);
    expect(chatFixedHeight([part(20, { marginTop: -4 })])).toBe(20);
  });

  it("the CSS keeps the parts whole and lets the bottom panel give way", () => {
    const chat = readFileSync(new URL("./components/chat/chat.css", import.meta.url), "utf8");
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    const terminal = readFileSync(new URL("./components/terminal/terminal.css", import.meta.url), "utf8");
    expect(chat).toMatch(/\.pane\.chat > :not\(\.transcript-wrap\):not\(\.terminal-chat\)\s*\{\s*flex-shrink: 0;/);
    expect(styles).toMatch(/\.main > \.panes \{[^}]*min-height: min\(var\(--chat-fixed-height, 0px\)/);
    expect(terminal).toMatch(/\.shell-panel \{[^}]*flex: 0 1 auto;[^}]*min-height: 80px;/);
  });
});

describe("the agent panel in a short window", () => {
  it("the CSS lets it give way: down to its header, never past 3/4 of the window, its tree scrolling inside", () => {
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    const agents = readFileSync(new URL("./components/agents/agents.css", import.meta.url), "utf8");
    expect(agents).toMatch(/\.agent-panel \{ flex: 0 1 auto;[^}]*min-height: 36px;[^}]*max-height: 75vh;/);
    expect(agents).toMatch(/\.agent-panel-body \{[^}]*min-height: min\(150px, 100%\); overflow: auto;/);
    expect(styles).toMatch(/\.main:has\(> \.agent-panel\) > \.panes \{ min-height: min\(var\(--chat-fixed-height, 0px\)/);
    expect(styles).toMatch(/\.main:has\(> \.agent-panel\) > \.shell-panel \{ min-height: 30px; \}/); // both panels open
  });

  it("a drag starts from the height it shows and keeps the remembered one while the window has no room for it", () => {
    const drag = (over: Partial<Parameters<typeof draggedPanelHeight>[0]>) => draggedPanelHeight({ shown: 400, saved: 400, delta: 0, windowHeight: 841, min: 150, ...over });
    expect(drag({ delta: 50 })).toBe(450);
    expect(drag({ delta: -50 })).toBe(350);
    expect(drag({ delta: -900 })).toBe(150);
    expect(drag({ delta: 900 })).toBe(631);
    // A card holds it at 90 px: up, or down from below its floor, leaves the remembered 400.
    expect(drag({ shown: 90, windowHeight: 578, delta: 20 })).toBe(400);
    expect(drag({ shown: 90, windowHeight: 578, delta: -20 })).toBe(400);
    // Held at 300 px: down from what it shows, not from 400.
    expect(drag({ shown: 300, windowHeight: 578, delta: -20 })).toBe(280);
    // Remembered in a bigger window.
    expect(drag({ shown: 352, saved: 631, windowHeight: 578, delta: 5 })).toBe(631);
  });
});
