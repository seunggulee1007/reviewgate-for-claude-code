// MARK: wave4d w4d-windows — audit polish-08: one set of keys on both apps (docs/SHORTCUTS.md). The Mac's View menu keys
// (⌥⌘A agent panel, ⌥⌘S side questions, ⌥⌘F find in diff) and its Stop (⌘.) work the same here (Ctrl on Windows).
import { describe, expect, it } from "vitest";
import { findStepKey, windowKey } from "./keymap";

const key = (k: string, over: Partial<{ code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe("window keys shared with the Mac (polish-08)", () => {
  it("⌥⌘A / Ctrl+Alt+A toggles the agent panel — the physical key decides (⌥A reads å, a Korean layout ㅁ)", () => {
    expect(windowKey(key("å", { code: "KeyA", metaKey: true, altKey: true }))).toBe("agentPanel");
    expect(windowKey(key("a", { code: "KeyA", ctrlKey: true, altKey: true }))).toBe("agentPanel");
    expect(windowKey(key("ㅁ", { code: "KeyA", ctrlKey: true, altKey: true }))).toBe("agentPanel");
  });

  it("⌥⌘S / Ctrl+Alt+S toggles the side questions, ⌥⌘F / Ctrl+Alt+F finds in the diff", () => {
    expect(windowKey(key("ß", { code: "KeyS", metaKey: true, altKey: true }))).toBe("sidePanel");
    expect(windowKey(key("s", { code: "KeyS", ctrlKey: true, altKey: true }))).toBe("sidePanel");
    expect(windowKey(key("ƒ", { code: "KeyF", metaKey: true, altKey: true }))).toBe("findInDiff");
    expect(windowKey(key("f", { code: "KeyF", ctrlKey: true, altKey: true }))).toBe("findInDiff");
  });

  // MARK: wave5 w5-board — §43.1
  it("⌥⌘B / Ctrl+Alt+B opens the agent board — the physical key decides (⌥B reads ∫, a Korean layout ㅠ)", () => {
    expect(windowKey(key("∫", { code: "KeyB", metaKey: true, altKey: true }))).toBe("board");
    expect(windowKey(key("b", { code: "KeyB", ctrlKey: true, altKey: true }))).toBe("board");
    expect(windowKey(key("ㅠ", { code: "KeyB", ctrlKey: true, altKey: true }))).toBe("board");
    expect(windowKey(key("b", { code: "KeyB", ctrlKey: true }))).toBeNull();
  });

  // §34.11
  it("⌥⌘L / Ctrl+Alt+L switches every diff between unified and split — the physical key decides (⌥L reads ¬, a Korean layout ㅣ)", () => {
    expect(windowKey(key("¬", { code: "KeyL", metaKey: true, altKey: true }))).toBe("diffLayout");
    expect(windowKey(key("l", { code: "KeyL", ctrlKey: true, altKey: true }))).toBe("diffLayout");
    expect(windowKey(key("ㅣ", { code: "KeyL", ctrlKey: true, altKey: true }))).toBe("diffLayout");
    expect(windowKey(key("l", { code: "KeyL", ctrlKey: true }))).toBeNull();
  });

  it("⌘. / Ctrl+. stops the turn", () => {
    expect(windowKey(key(".", { code: "Period", metaKey: true }))).toBe("stop");
    expect(windowKey(key(".", { code: "Period", ctrlKey: true }))).toBe("stop");
  });

  it("leaves every other combination alone — ⌘⇧E is no longer the agent panel, ⌘A selects all, ⌘S is not ours", () => {
    expect(windowKey(key("e", { code: "KeyE", metaKey: true, shiftKey: true }))).toBeNull();
    expect(windowKey(key("a", { code: "KeyA", metaKey: true }))).toBeNull();
    expect(windowKey(key("s", { code: "KeyS", ctrlKey: true }))).toBeNull();
    expect(windowKey(key("A", { code: "KeyA", metaKey: true, altKey: true, shiftKey: true }))).toBeNull();
    expect(windowKey(key(".", { code: "Period" }))).toBeNull();
    expect(windowKey(key(">", { code: "Period", metaKey: true, shiftKey: true }))).toBeNull();
    expect(windowKey(key("a", { code: "KeyA", altKey: true }))).toBeNull();
  });
});

describe("keys the Mac had alone, now on Windows too (docs/SHORTCUTS.md)", () => {
  it("⌥⌘1 / ⌥⌘2 / ⌥⌘3 → Ctrl+Alt+1 / 2 / 3: the Changes, History and PR tab — the physical key decides", () => {
    expect(windowKey(key("¡", { code: "Digit1", metaKey: true, altKey: true }))).toBe("tabChanges");
    expect(windowKey(key("1", { code: "Digit1", ctrlKey: true, altKey: true }))).toBe("tabChanges");
    expect(windowKey(key("2", { code: "Digit2", ctrlKey: true, altKey: true }))).toBe("tabHistory");
    expect(windowKey(key("3", { code: "Digit3", ctrlKey: true, altKey: true }))).toBe("tabPrs");
    expect(windowKey(key("1", { code: "Digit1", ctrlKey: true }))).toBeNull(); // Ctrl+1 is the first chat tab
    expect(windowKey(key("4", { code: "Digit4", ctrlKey: true, altKey: true }))).toBeNull(); // no Search tab here
  });

  it("⌥⌘K → Ctrl+Alt+K creates a PR, ⌘⇧E's Ctrl+Alt+E opens the file in the editor (Ctrl+Shift+E is the folder tree)", () => {
    expect(windowKey(key("k", { code: "KeyK", ctrlKey: true, altKey: true }))).toBe("createPR");
    expect(windowKey(key("ㅏ", { code: "KeyK", ctrlKey: true, altKey: true }))).toBe("createPR");
    expect(windowKey(key("e", { code: "KeyE", ctrlKey: true, altKey: true }))).toBe("openInEditor");
    expect(windowKey(key("E", { code: "KeyE", ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(windowKey(key("k", { code: "KeyK", ctrlKey: true, altKey: true, shiftKey: true }))).toBeNull(); // Ctrl+Alt+Shift+K is not ours
  });

  it("never takes AltGr: € on E, ¹ on 1 type as before", () => {
    const altGr = { getModifierState: (k: "AltGraph") => k === "AltGraph" };
    for (const [k, code] of [["€", "KeyE"], ["¹", "Digit1"], ["k", "KeyK"]] as const) {
      expect(windowKey({ ...key(k, { code, ctrlKey: true, altKey: true }), ...altGr })).toBeNull();
    }
  });

  it("Ctrl+G / Ctrl+Shift+G (⌘G / ⌘⇧G) step a find field to the next / previous match", () => {
    expect(findStepKey(key("g", { code: "KeyG", ctrlKey: true }))).toBe(1);
    expect(findStepKey(key("G", { code: "KeyG", metaKey: true, shiftKey: true }))).toBe(-1);
    expect(findStepKey(key("ㅎ", { code: "KeyG", ctrlKey: true }))).toBe(1);
    expect(findStepKey(key("g", { code: "KeyG" }))).toBeNull();
    expect(findStepKey(key("g", { code: "KeyG", ctrlKey: true, altKey: true }))).toBeNull();
  });
});
