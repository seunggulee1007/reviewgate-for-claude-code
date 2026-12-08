/**
 * §81.4 (docs/PROTOCOL.md): the character each physical key types alone on the keyboard layout in use — Chromium's Keyboard
 * Map API (`navigator.keyboard.getLayoutMap()`). Windows needs it for a Ctrl+Alt shortcut: AltGr arrives there as Ctrl+Alt
 * and Ctrl+Alt types what AltGr types, so only the layout tells Ctrl+Alt+] the shortcut (a US key, "]" its own character)
 * from AltGr+] typing "]" (a Spanish key, "+" its own) — keymap.ts `changeKey`.
 *
 * Read at start and again on each focus of the window and after a key that asked (`readKeyboardLayout`): Chromium sends
 * no event when the layout is switched, so a switch is known from the next focus or the next such key on. Unknown (no
 * API, not read yet): undefined, and the shortcut keeps its rule without it.
 */

type KeyboardMapApi = { getLayoutMap?: () => Promise<Iterable<[string, string]>> };

let chars: ReadonlyMap<string, string> | null = null;
let reading = false;

/** Reads the layout again (once at a time); nothing without the API. */
export function readKeyboardLayout(): void {
  const keyboard = typeof navigator !== "undefined" ? (navigator as Navigator & { keyboard?: KeyboardMapApi }).keyboard : undefined;
  if (!keyboard?.getLayoutMap || reading) return;
  reading = true;
  keyboard
    .getLayoutMap()
    .then(
      (map) => {
        chars = new Map(map);
      },
      () => undefined,
    )
    .finally(() => {
      reading = false;
    });
}

/** The character key `code` types alone on the layout read last; undefined while unknown. */
export function layoutChar(code: string | undefined): string | undefined {
  return code ? chars?.get(code) : undefined;
}

/** Tests: forget the layout read. */
export function resetKeyboardLayoutForTests(): void {
  chars = null;
  reading = false;
}
