import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chatFixedHeight } from "./chatColumnFit";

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
