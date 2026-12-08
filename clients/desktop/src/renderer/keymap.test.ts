/** wave4 w4-input: the window's shortcuts (src/renderer/keymap.ts) and their hints on each platform. */
import { afterAll, describe, expect, it, vi } from "vitest";
import { initI18n, t } from "./i18n";
import { changeKey, chatTabKey, isAskAboutKey, sideThreadKey } from "./keymap";

const key = (k: string, over: Partial<{ code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe("side question: ⌥⌘/ (Ctrl+Alt+/), not ⌘⇧/ (macOS's Help menu search)", () => {
  it("takes ⌥⌘/ on a Mac (the key reads ÷ with ⌥ held) and Ctrl+Alt+/ elsewhere", () => {
    expect(isAskAboutKey(key("÷", { code: "Slash", metaKey: true, altKey: true }))).toBe(true);
    expect(isAskAboutKey(key("/", { code: "Slash", ctrlKey: true, altKey: true }))).toBe(true);
  });

  it("leaves ⌘⇧/ to the system and ⌘/ to the slash palette", () => {
    expect(isAskAboutKey(key("?", { code: "Slash", metaKey: true, shiftKey: true }))).toBe(false);
    expect(isAskAboutKey(key("/", { code: "Slash", metaKey: true }))).toBe(false);
    expect(isAskAboutKey(key("÷", { code: "Slash", altKey: true }))).toBe(false);
  });

  afterAll(() => initI18n("en", "darwin"));
  it("hints read ⌥⌘/ on a Mac and Ctrl+Alt+/ on Windows", () => {
    initI18n("en", "darwin");
    expect(t("New side question (⌥⌘/)")).toBe("New side question (⌥⌘/)");
    initI18n("ko", "darwin");
    expect(t("New side question (⌥⌘/)")).toBe("새 side question (⌥⌘/)");
    expect(t("Ask a side question about this — the main conversation is not affected (⌥⌘/)")).toContain("(⌥⌘/)");
    initI18n("ko", "win32");
    expect(t("New side question (⌥⌘/)")).toBe("새 side question (Ctrl+Alt+/)");
  });
});

describe("chat tabs: ⌘T new chat, ⌘1…⌘9 a tab (Ctrl on Windows)", () => {
  it("reads the physical key", () => {
    expect(chatTabKey(key("t", { code: "KeyT", metaKey: true }))).toEqual({ kind: "new" });
    expect(chatTabKey(key("ㅅ", { code: "KeyT", metaKey: true }))).toEqual({ kind: "new" });
    expect(chatTabKey(key("t", { code: "KeyT", ctrlKey: true }))).toEqual({ kind: "new" });
    expect(chatTabKey(key("1", { code: "Digit1", metaKey: true }))).toEqual({ kind: "tab", index: 0 });
    expect(chatTabKey(key("9", { code: "Digit9", ctrlKey: true }))).toEqual({ kind: "tab", index: 8 });
  });

  it("⌘⇧W / Ctrl+Shift+W closes the tab on screen; ⌘W stays the window's", () => {
    expect(chatTabKey(key("W", { code: "KeyW", metaKey: true, shiftKey: true }))).toEqual({ kind: "close" });
    expect(chatTabKey(key("ㅉ", { code: "KeyW", ctrlKey: true, shiftKey: true }))).toEqual({ kind: "close" });
    expect(chatTabKey(key("w", { code: "KeyW", metaKey: true }))).toBeNull();
    expect(chatTabKey(key("W", { code: "KeyW", ctrlKey: true, shiftKey: true, altKey: true }))).toBeNull();
  });

  it("leaves other combinations alone", () => {
    expect(chatTabKey(key("t", { code: "KeyT" }))).toBeNull();
    expect(chatTabKey(key("T", { code: "KeyT", metaKey: true, shiftKey: true }))).toBeNull();
    expect(chatTabKey(key("0", { code: "Digit0", metaKey: true }))).toBeNull();
    expect(chatTabKey(key("1", { code: "Digit1", metaKey: true, altKey: true }))).toBeNull();
  });

  it("hints read ⌘T on a Mac and Ctrl+T on Windows", () => {
    initI18n("en", "win32");
    expect(t("{0} ({1})", t("New chat"), "⌘T")).toBe("New chat (Ctrl+T)");
    expect(t("{0} ({1})", "x", "⌘1")).toBe("x (Ctrl+1)");
    expect(t("{0} ({1})", "x", "⌥⌘↩")).toBe("x (Ctrl+Alt+Enter)");
    expect(t("{0} ({1})", t("Add note"), "⌥⌘N")).toBe("Add note (Ctrl+Alt+N)");
    initI18n("en", "darwin");
    expect(t("{0} ({1})", t("New chat"), "⌘T")).toBe("New chat (⌘T)");
  });
});

describe("side thread follow-up: ⌘↩ to the main conversation, ⌥⌘↩ as a review note", () => {
  it("maps the two keys", () => {
    expect(sideThreadKey(key("Enter", { metaKey: true }))).toBe("message");
    expect(sideThreadKey(key("Enter", { ctrlKey: true, altKey: true }))).toBe("note");
  });

  it("leaves plain Enter (ask), ⇧ and the IME's Enter alone", () => {
    expect(sideThreadKey(key("Enter"))).toBeNull();
    expect(sideThreadKey(key("Enter", { metaKey: true, shiftKey: true }))).toBeNull();
    expect(sideThreadKey({ ...key("Enter", { metaKey: true }), keyCode: 229 })).toBeNull();
  });
});

describe("§81.4 next / previous change: ⌥⌘] / ⌥⌘[ (Ctrl+Alt+] / Ctrl+Alt+[)", () => {
  it("the physical bracket keys with Ctrl+Alt (⌥⌘ on a Mac, where ⌥ turns ] into ‘)", () => {
    expect(changeKey(key("]", { code: "BracketRight", ctrlKey: true, altKey: true }))).toBe("next");
    expect(changeKey(key("[", { code: "BracketLeft", ctrlKey: true, altKey: true }))).toBe("previous");
    expect(changeKey(key("‘", { code: "BracketRight", metaKey: true, altKey: true }))).toBe("next");
    expect(changeKey(key("Unidentified", { code: "BracketLeft", ctrlKey: true, altKey: true }))).toBe("previous");
  });

  it("never a key that types: AltGr is Ctrl+Alt on Windows (a German ] is AltGr+9, AltGr on that key types ~)", () => {
    expect(changeKey(key("]", { code: "Digit9", ctrlKey: true, altKey: true }))).toBeNull();
    expect(changeKey(key("~", { code: "BracketRight", ctrlKey: true, altKey: true }))).toBeNull();
    expect(changeKey(key("]", { code: "BracketRight", ctrlKey: true }))).toBeNull(); // Ctrl+] is the next pending file
    expect(changeKey(key("}", { code: "BracketRight", ctrlKey: true, altKey: true, shiftKey: true }))).toBeNull();
  });

  // the keyboard's Ctrl+Alt (= AltGr on Windows) on the bracket keys, with the layout's own character of that key
  const altGr = (k: string, code: string) => ({ ...key(k, { code, ctrlKey: true, altKey: true }), isTrusted: true });

  it("where [ and ] are AltGr characters of those keys (Spanish, Italian, Swiss, Belgian), they type — not the shortcut", () => {
    const layouts: [string, string, string][] = [
      // [name, the own character of BracketLeft, of BracketRight]
      ["es", "`", "+"],
      ["it", "è", "+"],
      ["ch", "ü", "¨"],
      ["be", "^", "$"],
    ];
    for (const [name, left, right] of layouts) {
      expect(changeKey(altGr("[", "BracketLeft"), left), name).toBeNull();
      expect(changeKey(altGr("]", "BracketRight"), right), name).toBeNull();
    }
    // a German key: AltGr types ~ there
    expect(changeKey(altGr("~", "BracketRight"), "+")).toBeNull();
  });

  it("an AltGr dead key on a bracket key types (sv / fi / no / da '~', pt '¨'), layout known or not", () => {
    expect(changeKey(altGr("Dead", "BracketRight"), "¨")).toBeNull(); // sv
    expect(changeKey(altGr("Dead", "BracketLeft"), "+")).toBeNull(); // pt
    expect(changeKey(altGr("Dead", "BracketRight"))).toBeNull();
  });

  it("where a key's own character is a bracket, the bracket decides (JIS: '[' on BracketRight, ']' on Backslash)", () => {
    expect(changeKey(altGr("[", "BracketRight"), "[")).toBe("previous");
    expect(changeKey(altGr("]", "Backslash"), "]")).toBe("next");
    expect(changeKey(altGr("「", "BracketRight"), "[")).toBeNull(); // Ctrl+Alt typed something else there
  });

  it("where Ctrl+Alt adds nothing to the key (its own character comes back), it is the shortcut", () => {
    expect(changeKey(altGr("]", "BracketRight"), "]")).toBe("next"); // US, UK, Korean
    expect(changeKey(altGr("[", "BracketLeft"), "[")).toBe("previous");
    expect(changeKey(altGr("ъ", "BracketRight"), "ъ")).toBe("next"); // Russian: no AltGr, the key's own letter
    expect(changeKey(altGr("Unidentified", "BracketRight"), "+")).toBe("next");
  });

  it("reads the layout (keyboardLayout.ts) for the keyboard's keys only — the menu's Review › Next Change always goes", async () => {
    const { readKeyboardLayout, resetKeyboardLayoutForTests } = await import("./keyboardLayout");
    const es = new Map([
      ["BracketLeft", "`"],
      ["BracketRight", "+"],
    ]);
    vi.stubGlobal("navigator", { keyboard: { getLayoutMap: async () => es } });
    try {
      expect(changeKey(altGr("]", "BracketRight"))).toBe("next"); // not read yet: the bracket counts
      readKeyboardLayout();
      await new Promise((r) => setTimeout(r, 0));
      expect(changeKey(altGr("]", "BracketRight"))).toBeNull();
      expect(changeKey(altGr("[", "BracketLeft"))).toBeNull();
      // the menu sends Ctrl+Alt+] itself (menuActions.lifecycle.ts): not the keyboard's
      expect(changeKey({ ...altGr("]", "BracketRight"), isTrusted: false })).toBe("next");
      es.set("BracketRight", "]"); // switched to a US layout: known from the next read on
      readKeyboardLayout();
      await new Promise((r) => setTimeout(r, 0));
      expect(changeKey(altGr("]", "BracketRight"))).toBe("next");
    } finally {
      vi.unstubAllGlobals();
      resetKeyboardLayoutForTests();
    }
  });

  it("no Keyboard Map API: nothing read, the bracket counts", async () => {
    const { layoutChar, readKeyboardLayout, resetKeyboardLayoutForTests } = await import("./keyboardLayout");
    vi.stubGlobal("navigator", {});
    try {
      readKeyboardLayout();
      await new Promise((r) => setTimeout(r, 0));
      expect(layoutChar("BracketRight")).toBeUndefined();
      expect(changeKey(altGr("]", "BracketRight"))).toBe("next");
    } finally {
      vi.unstubAllGlobals();
      resetKeyboardLayoutForTests();
    }
  });
});
