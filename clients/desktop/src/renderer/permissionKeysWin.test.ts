// Flow sweep 2.5: a permission card's keycaps on Windows read as the rest of the app writes them — "Ctrl+Enter" and
// "Ctrl+Alt+Enter" (Ctrl before Alt), never "Ctrl+↩" / "Alt+Ctrl+↩".
import { describe, expect, it } from "vitest";

describe("permission card keys on Windows (flow sweep 2.5)", () => {
  it("Allow once is Ctrl+Enter, Allow for session Ctrl+Alt+Enter — the shortcut table's own words", async () => {
    (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
    (globalThis as unknown as { window: unknown }).window = {
      matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
      rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: {} }), notify: async () => true, onEvent: () => () => undefined, platform: "win32" },
    };
    const bits = await import("./components/chat/PermissionBits");
    const { SHORTCUT_SECTIONS } = await import("./shortcutTable");
    const win = (action: string) => SHORTCUT_SECTIONS.flatMap((s) => s.rows).find((r) => r.action === action)?.win;
    expect(bits.ONCE_KEY).toBe("Ctrl+Enter");
    expect(bits.SESSION_KEY).toBe("Ctrl+Alt+Enter");
    expect(bits.ONCE_KEY).toBe(win("Allow once"));
    expect(bits.SESSION_KEY).toBe(win("Allow for session"));
  });
});
