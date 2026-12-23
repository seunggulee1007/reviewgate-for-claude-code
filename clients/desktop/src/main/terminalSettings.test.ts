// §57.17 "Terminal chat (preview)": off by default; a terminal chat by default only while the preview is on and chosen.
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "0.5.17", getPath: () => "/tmp/rg-user-data" },
  nativeTheme: { themeSource: "system" },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
}));

import { DEFAULTS, engineSettings, newChatKindOf } from "./settings";

describe("terminal chat (preview) settings (§57.17)", () => {
  it("defaults: preview off, chats, auto GPU, PowerShell, full repaint, 13 pt", () => {
    expect(DEFAULTS).toMatchObject({ terminalChatPreview: false, newChatKind: "chat", terminalGpu: "auto", terminalShell: "powershell", terminalFullRepaint: true, terminalFontSize: 13 });
  });

  it("newChatKind goes to the engine as terminal only while the preview is on", () => {
    expect(engineSettings({ ...DEFAULTS }, null).newChatKind).toBe("chat");
    expect(engineSettings({ ...DEFAULTS, newChatKind: "terminal" }, null).newChatKind).toBe("chat"); // preview off
    expect(engineSettings({ ...DEFAULTS, terminalChatPreview: true }, null).newChatKind).toBe("chat");
    expect(engineSettings({ ...DEFAULTS, terminalChatPreview: true, newChatKind: "terminal" }, null).newChatKind).toBe("terminal");
    expect(newChatKindOf({})).toBe("chat"); // an older settings file
  });

  it("§57.15: the permission cards go to the engine on unless turned off (an older settings file: on)", () => {
    expect(DEFAULTS.terminalPermissionBridge).toBe(true);
    expect(engineSettings({ ...DEFAULTS }, null).terminalPermissionBridge).toBe(true);
    expect(engineSettings({ ...DEFAULTS, terminalPermissionBridge: undefined }, null).terminalPermissionBridge).toBe(true);
    expect(engineSettings({ ...DEFAULTS, terminalPermissionBridge: false }, null).terminalPermissionBridge).toBe(false);
  });

  it("§57.13: the status line tee goes to the engine on unless turned off (an older settings file: on)", () => {
    expect(DEFAULTS.terminalStatusLine).toBe(true);
    expect(engineSettings({ ...DEFAULTS }, null).terminalStatusLine).toBe(true);
    expect(engineSettings({ ...DEFAULTS, terminalStatusLine: undefined }, null).terminalStatusLine).toBe(true);
    expect(engineSettings({ ...DEFAULTS, terminalStatusLine: false }, null).terminalStatusLine).toBe(false);
  });
});
