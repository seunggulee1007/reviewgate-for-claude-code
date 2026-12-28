/**
 * wave4 w4-input — the window's keyboard map that the Mac's menus share (polish-05, polish-06). ⌘ is Ctrl and ⌥ is Alt
 * on Windows / Linux, as everywhere in this client.
 *
 * - ⌥⌘/ (Ctrl+Alt+/) asks a side question about the selection. It was ⌘⇧/, which macOS keeps for its Help menu search.
 * - ⌘T (Ctrl+T) starts a new chat; ⌘1…⌘9 (Ctrl+1…9) opens the chat tab at that place (polish-06); ⌘⇧W (Ctrl+Shift+W)
 *   closes the chat tab on screen — ⌘W stays the window's.
 * - In a side thread's follow-up field: ⌘↩ (Ctrl+Enter) sends the conclusion to the main conversation, ⌥⌘↩
 *   (Ctrl+Alt+Enter) adds it as a review note (polish-06) — the composer keeps its own ⌘↩.
 */
import { isEnter, type ImeKeyLike } from "./ime";
import { layoutChar } from "./keyboardLayout"; // §81.4

/** `isTrusted`: the keyboard's (a key the menu sends is not). */
export type ShortcutKey = {
  key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isTrusted?: boolean;
  /** "AltGraph": AltGr held (Windows reports it as Ctrl+Alt) — it types a character, it is no shortcut. */
  getModifierState?: (key: "AltGraph") => boolean;
};

const mod = (e: ShortcutKey) => e.metaKey || e.ctrlKey;

/** ⌥⌘/ — the key is "÷" with ⌥ held on a Mac, so the physical key decides. */
export function isAskAboutKey(e: ShortcutKey): boolean {
  return mod(e) && e.altKey && !e.shiftKey && (e.code === "Slash" || e.key === "/");
}

export type ChatTabKey = { kind: "new" } | { kind: "tab"; index: number } | { kind: "close" };

/** ⌘T / ⌘1…⌘9 / ⌘⇧W — the physical key decides (a Korean input source reads ⌘T as "ㅅ", ⌘⇧W as "ㅉ"). */
export function chatTabKey(e: ShortcutKey): ChatTabKey | null {
  if (!mod(e) || e.altKey) return null;
  if (e.shiftKey) return e.code === "KeyW" || e.key.toLowerCase() === "w" ? { kind: "close" } : null;
  if (e.code === "KeyT" || e.key.toLowerCase() === "t") return { kind: "new" };
  const digit = /^Digit([1-9])$/.exec(e.code ?? "")?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : undefined);
  return digit ? { kind: "tab", index: Number(digit) - 1 } : null;
}

/**
 * §57.5 / §57.17: Ctrl+Alt+T a new terminal chat, Ctrl+Alt+Shift+T a classic one (the Mac's ⌃⌘T / ⌃⌥⌘T). The physical
 * key decides (a Korean input source reads T as "ㅅ").
 */
export function terminalChatKey(e: ShortcutKey): "terminal" | "classic" | null {
  if (!mod(e) || !e.altKey || !(e.code === "KeyT" || e.key.toLowerCase() === "t")) return null;
  return e.shiftKey ? "classic" : "terminal";
}

/** §9 New Chat in a Workbench: Ctrl+Alt+W (the Mac's ⌥⌘T — Ctrl+Alt+T is New Terminal Chat here). The physical key decides. */
export function isWorkbenchChatKey(e: ShortcutKey): boolean {
  return mod(e) && e.altKey && !e.shiftKey && (e.code === "KeyW" || e.key.toLowerCase() === "w");
}

/** ⌘↩ = "message" (to the main conversation), ⌥⌘↩ = "note" in a side thread's follow-up field; never the IME's Enter. */
export function sideThreadKey(e: ShortcutKey & ImeKeyLike): "message" | "note" | null {
  if (!mod(e) || e.shiftKey || !isEnter(e)) return null;
  return e.altKey ? "note" : "message";
}

// MARK: wave4d w4d-windows — audit polish-08: the Mac's View menu keys and its Stop, the same here (docs/SHORTCUTS.md).
export type WindowKey = "agentPanel" | "sidePanel" | "findInDiff" | "stop" | "board" | "diffLayout" | "createPR" | "openInEditor" | "tabChanges" | "tabHistory" | "tabPrs"; // MARK: wave5 w5-board: ⌥⌘B the agent board; §34.11 ⌥⌘L unified / split; ⌥⌘K / ⌥⌘E / ⌥⌘1…3 as on the Mac

/**
 * ⌥⌘A agent panel (was ⌘⇧E here), ⌥⌘S side questions, ⌥⌘F find in the diff, ⌘. stop — Ctrl+Alt+… / Ctrl+. on Windows.
 * The physical key decides: ⌥ turns A into "å" on a Mac and a Korean input source reads it as "ㅁ".
 */
export function windowKey(e: ShortcutKey): WindowKey | null {
  if (!mod(e) || e.shiftKey) return null;
  const is = (code: string, letter: string) => e.code === code || e.key.toLowerCase() === letter;
  if (e.altKey) {
    // AltGr arrives as Ctrl+Alt: it types a character on many layouts (€ on E, ¹ on 1 …), never the keys below.
    if (e.getModifierState?.("AltGraph") === true && e.ctrlKey) return null;
    if (is("KeyK", "k")) return "createPR"; // ⌥⌘K
    if (is("KeyE", "e")) return "openInEditor"; // ⌥⌘E (the Mac's is ⌘⇧E — Ctrl+Shift+E is the folder tree here)
    if (e.code === "Digit1") return "tabChanges"; // ⌥⌘1…3 — the physical key (⌥1 reads ¡ on a Mac)
    if (e.code === "Digit2") return "tabHistory";
    if (e.code === "Digit3") return "tabPrs";
    if (is("KeyA", "a")) return "agentPanel";
    if (is("KeyS", "s")) return "sidePanel";
    if (is("KeyF", "f")) return "findInDiff";
    if (is("KeyB", "b")) return "board"; // MARK: wave5 w5-board (§43.1)
    if (is("KeyL", "l")) return "diffLayout"; // §34.11
    return null;
  }
  return is("Period", ".") ? "stop" : null;
}

/** ⌘G / ⌘⇧G (Ctrl+G / Ctrl+Shift+G) in a find field: the next / previous match. */
export function findStepKey(e: ShortcutKey): 1 | -1 | null {
  if (!mod(e) || e.altKey || !(e.code === "KeyG" || e.key.toLowerCase() === "g")) return null;
  return e.shiftKey ? -1 : 1;
}

/**
 * §81.4: Ctrl+Alt+] / Ctrl+Alt+[ (⌥⌘] / ⌥⌘[) — the next / previous change of the diff on screen (changeNavCommand.ts). The
 * physical key decides — and on Windows only while Ctrl+Alt types nothing on it: AltGr arrives as Ctrl+Alt, and Ctrl+Alt
 * types what AltGr types. A key from the keyboard is the shortcut when the character it reports is that key's own on the
 * layout (`own`, keyboardLayout.ts — "]" on a US key: Ctrl+Alt added nothing); "]" / "[" typed with AltGr on a Spanish,
 * Italian, Swiss or Belgian layout (keys whose own characters are "+" / "è" / "¨" / "$" …) and "~" on a German one type as
 * before; so does an AltGr dead key (`Dead`: "~" on a Nordic layout, "¨" on a Portuguese one). Where a key's own character
 * is a bracket, that bracket decides, wherever the key is (JIS: "[" on BracketRight, "]" on Backslash), as on the Mac.
 * With the layout unknown, and for the menu's Review › Next Change (a key it sends), the bracket itself counts.
 */
export function changeKey(e: ShortcutKey, own: string | undefined = e.isTrusted ? layoutChar(e.code) : undefined): "next" | "previous" | null {
  if (!mod(e) || !e.altKey || e.shiftKey) return null;
  const dir = e.code === "BracketRight" ? "next" : e.code === "BracketLeft" ? "previous" : null;
  if (e.metaKey) return dir;
  // AltGr's dead key (a Nordic "~", a Portuguese "¨"): Ctrl+Alt starts a character on that key — it types.
  if (e.key === "Dead") return null;
  // A key whose own character is a bracket: the bracket decides, not the place (JIS has "[" where US has "]").
  if (own === "]" || own === "[") return e.key === own ? (own === "]" ? "next" : "previous") : null;
  if (!dir || e.key.length !== 1) return dir;
  return e.key === (own ?? (dir === "next" ? "]" : "[")) ? dir : null;
}

/**
 * §62 code navigation: F12, Shift+F12, Alt+← / Alt+→ (Back / Forward), Ctrl+Alt+O (Open in IDE — the physical O);
 * §65.8 Alt+F12 (Peek Definition), F4 / Shift+F4 (next / previous reference), and the palettes: Ctrl+P (Go to File),
 * Ctrl+F12 (Symbols in This File — Ctrl+Shift+O is Switch Project), Ctrl+Alt+Shift+N (Symbols in Project — Ctrl+T is New
 * chat); IntelliJ IDEA's keys for the last two. The physical P / N decide (a Korean layout reads ㅔ / ㅜ). §47 Ctrl+Shift+F:
 * Find in project (the physical F — ㄹ on a Korean layout).
 */
export type NavKey = "definition" | "references" | "back" | "forward" | "openInIde" | "peek" | "nextReference" | "previousReference" | "goToFile" | "fileSymbols" | "projectSymbols" | "goToClass" | "findInProject";

export function navKey(e: ShortcutKey): NavKey | null {
  // §65.9: AltGr (+Shift) + C / N / O types a character on many keyboard layouts — never Ctrl+Alt(+Shift)'s shortcuts.
  if (e.getModifierState?.("AltGraph") === true && e.ctrlKey && e.altKey) return null;
  if (e.key === "F12" && !mod(e) && !e.altKey) return e.shiftKey ? "references" : "definition";
  if (e.key === "F12" && !mod(e) && e.altKey && !e.shiftKey) return "peek";
  if (e.key === "F12" && mod(e) && !e.altKey && !e.shiftKey) return "fileSymbols";
  if (mod(e) && !e.altKey && !e.shiftKey && (e.code === "KeyP" || e.key.toLowerCase() === "p")) return "goToFile";
  if (mod(e) && !e.altKey && e.shiftKey && (e.code === "KeyF" || e.key.toLowerCase() === "f")) return "findInProject";
  if (mod(e) && e.altKey && e.shiftKey && (e.code === "KeyN" || e.key.toLowerCase() === "n")) return "projectSymbols";
  // §65.9: Search Everywhere's Classes tab — IntelliJ's Ctrl+N is New Window here, so the third modifier as for symbols.
  if (mod(e) && e.altKey && e.shiftKey && (e.code === "KeyC" || e.key.toLowerCase() === "c")) return "goToClass";
  // §65.8: F4 / Shift+F4 step through the References tab (Alt+F4 stays Windows' own).
  if (e.key === "F4" && !mod(e) && !e.altKey) return e.shiftKey ? "previousReference" : "nextReference";
  if (e.altKey && !mod(e) && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return e.key === "ArrowLeft" ? "back" : "forward";
  if (mod(e) && e.altKey && !e.shiftKey && (e.code === "KeyO" || e.key.toLowerCase() === "o")) return "openInIde";
  return null;
}
