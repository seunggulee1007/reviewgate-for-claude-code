/**
 * §83.7 — every route that would replace or close the editor asks first. This module imports nothing, so the store's
 * actions can use it without a cycle; editStore.ts registers itself.
 *
 *   revealFile(path) {
 *     if (heldByEdit(() => get().revealFile(path))) return; // asks; the action runs again once the text is saved or dropped
 *
 * What changes the selection by itself (a turn's end, a refresh) does not ask: the editor stays in front of it.
 */
export type EditGate = {
  /** A file is being edited. */
  open(): boolean;
  /** Closes the editor at once when nothing would be lost; false: it has to ask. */
  closeClean(): boolean;
  /** Asks (save, discard, cancel) when there is unsaved text. True: the editor is closed, go on. */
  leave(keep?: boolean): Promise<boolean>;
  /** The caret moves to `line` when `path` is the file being edited. */
  goTo(path: string, line: number): boolean;
};

let gate: EditGate | null = null;

export function registerEditGate(g: EditGate | null): void {
  gate = g;
}

/** True while the editor holds the action back: `again` runs it once the user saved or discarded, never on Cancel. */
export function heldByEdit(again: () => void): boolean {
  if (!gate?.open() || gate.closeClean()) return false;
  void gate.leave().then((ok) => {
    if (ok) again();
  });
  return true;
}

/** Runs `go` now, or once the user saved or discarded. */
export function afterEdit(go: () => void): void {
  if (!heldByEdit(go)) go();
}

/** The same for an action that can wait: false — the user keeps editing, do nothing. */
export async function leaveEdit(): Promise<boolean> {
  return !gate?.open() || gate.closeClean() || gate.leave();
}

/** Main asks before the window goes (a close, a quit, an update): true — go on. `keep`: editStore.ts `leave`. */
export async function leaveEditForMain(keep: boolean): Promise<boolean> {
  return !gate?.open() || gate.leave(keep);
}

/** A link into the file being edited moves the caret there; the editor stays. */
export function goToInEdit(path: string, line: number): boolean {
  return gate?.goTo(path, line) ?? false;
}
