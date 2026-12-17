/**
 * §83.7 — every route that would replace or close the editor asks first. This module imports nothing, so the store's
 * actions can use it without a cycle; editStore.ts registers itself.
 *
 *   revealFile(path) {
 *     if (heldByEdit(() => get().revealFile(path))) return; // asks; the action runs again once the text is saved or dropped
 *
 * What changes the selection by itself (a turn's end, a refresh) does not ask: the editor stays in front of it.
 */
/** `"saved"`: left, and text was saved because of the question, or a save nobody waited for may still land — whoever is about to delete the folder stops. */
export type Left = boolean | "saved";

export type EditGate = {
  /** A file is being edited. */
  open(): boolean;
  /** Nothing would be lost if the editor went. */
  clean(): boolean;
  /** Closes the editor at once when nothing would be lost; false: it has to ask. */
  closeClean(): boolean;
  /** Asks (save, discard, cancel) when there is unsaved text. True: the editor is closed, go on. */
  leave(keep?: boolean): Promise<Left>;
  /**
   * The caret moves to `line` when `path` is the file being edited. Two names that differ only in case may be one file or
   * two: the engine is asked then, and `otherwise` runs if it is another one.
   */
  goTo(path: string, line: number, otherwise: () => void): boolean;
  /** The project, branch or chat is switched: an Edit still loading does not open into what comes next. */
  dropLoading(): void;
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

/** The same for a place the user comes back from to the editor (the PRs tab): a saved file stays open behind it. */
export function heldByUnsaved(again: () => void): boolean {
  return gate?.open() === true && !gate.clean() && heldByEdit(again);
}

/** Runs `go` now, or once the user saved or discarded. */
export function afterEdit(go: () => void): void {
  if (!heldByEdit(go)) go();
}

/** The same for an action that can wait: false — the user keeps editing, do nothing. */
export async function leaveEdit(): Promise<boolean> {
  gate?.dropLoading();
  return !gate?.open() || gate.closeClean() || (await gate.leave()) !== false;
}

/** A project opens where none is: unsaved text stays and can be saved once its own project is there; a clean editor goes. */
export function leaveCleanEdit(): void {
  gate?.dropLoading();
  gate?.closeClean();
}

/** Main asks before the window goes (a close, a quit, an update): true — go on. `keep`: editStore.ts `leave`. */
export async function leaveEditForMain(keep: boolean): Promise<Left> {
  return !gate?.open() || gate.leave(keep);
}

/** A link into the file being edited moves the caret there; the editor stays. */
export function goToInEdit(path: string, line: number, otherwise: () => void): boolean {
  return gate?.goTo(path, line, otherwise) ?? false;
}
