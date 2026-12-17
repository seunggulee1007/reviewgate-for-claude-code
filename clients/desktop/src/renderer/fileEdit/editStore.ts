/**
 * §83 — the file being edited: one per window. The text and its undo history live in a document outside React (editDoc.ts),
 * so a pane that is drawn again finds both; this store holds the rest — the version the text was opened with, whether it is
 * saved, what is in the way — and is the only place that replaces or drops the text.
 */
import { create } from "zustand";
import type { ProjectFileEdit, ProjectFileEvent } from "@reviewgate/engine";
import { engineRequest, EngineRefusal, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { t } from "../i18n";
import { useNav } from "../nav/navStore";
import { isRunning, useStore } from "../store";
import { showToast } from "../toast";
import { heldByEdit, registerEditGate, type Left } from "./editGuard";
import { editOffReason, isReadOnly, pathKey, problemOfLook, problemOfSave, savedAfterAll, type EditOrigin, type EditProblem, type EditSession } from "./editModel";

/** The text being edited (a Monaco model in the app). */
export type EditDoc = {
  text(): string;
  /** Names the text's state: undo back to a state gives its number again. */
  version(): number;
  /** Replaces the whole text as one step the user can undo. */
  replace(text: string): void;
  onChange(cb: () => void): void;
  dispose(): void;
};

export type LeaveAnswer = "save" | "discard" | "cancel";

type EditState = {
  session: EditSession | null;
  /** "Save your changes?" is open; `saving`: a save is on its way, and the question goes by itself once it is done. */
  asking: { answer(a: LeaveAnswer): void; saving: boolean } | null;
  /** The text on disk next to the user's ("See the version on disk"). */
  compare: { version: string; text: string } | null;
  /** The `edit` of the review's selected file, by `key` (its content then); null while it is asked. */
  known: { key: string; edit: ProjectFileEdit | undefined | null } | null;
};

export const useFileEdit = create<EditState>(() => ({ session: null, asking: null, compare: null, known: null }));
const get = useFileEdit.getState;
const set = useFileEdit.setState;

let makeDoc: ((path: string, text: string) => EditDoc) | null = null;
let doc: EditDoc | null = null;
/** The document's state that is on disk, and its text. */
let onDisk = { version: 0, text: "" };
/** The names that are known to be the file's (`pathKey`: as asked for, the disk's, git's), and ones that turned out not to be. */
let names = new Set<string>();
let others = new Set<string>();
let ids = 0;
let opening = 0;
let inFlight: Promise<boolean> | null = null;
let again = false;
/** The save whose answer never came: the document's state and text it sent, and the version it went with. */
let unsure: { doc: number; text: string; version: string } | null = null;
/** The user gave the text up for a window that is still open: main hears of it again once more is typed. */
let givenUp = false;
let tellMain: () => void = () => undefined;
/** The caret's line, for Done. */
let caret = 1;

/** How documents are made (editDoc.ts; a test's own). */
export function setDocFactory(make: (path: string, text: string) => EditDoc): void {
  makeDoc = make;
}

const patch = (id: number, p: Partial<EditSession>) => {
  const s = get().session;
  if (s?.id === id) set({ session: { ...s, ...p } });
};

/** What is in the way now. A comparison of another version than the one it names goes: Overwrite never replaces text nobody saw. */
function setProblem(id: number, problem: EditProblem | null): void {
  patch(id, { problem });
  const { session, compare } = get();
  if (session?.id === id && compare && !(problem?.kind === "disk" && problem.version === compare.version)) set({ compare: null });
}

/** Whether the text differs from what is on disk — exactly: typed and taken back by hand, or composed again, is the same. */
function settle(): void {
  const s = get().session;
  if (!s || !doc) return;
  if (doc.version() !== onDisk.version && doc.text() === onDisk.text) onDisk = { ...onDisk, version: doc.version() };
  const dirty = unsure !== null || doc.version() !== onDisk.version;
  if (dirty !== s.dirty) patch(s.id, { dirty });
}

export const settleEdit = settle;

function changed(): void {
  const s = get().session;
  const dirty = unsure !== null || (!!doc && doc.version() !== onDisk.version);
  if (s && s.dirty !== dirty) patch(s.id, { dirty });
  if (givenUp) {
    givenUp = false;
    tellMain();
  }
}

function end(): void {
  doc?.dispose();
  doc = null;
  again = false;
  givenUp = false;
  unsure = null;
  inFlight = null; // left without waiting: the next file's saves are its own
  set({ session: null, compare: null });
}

const rootNow = () => useStore.getState().state.project?.root ?? "";
const messageOf = (e: unknown) => refusalMessage(refusalOf(e));
const read = (path: string): Promise<ProjectFileEvent> => engineRequest({ type: "project_file", path, text: true });

/** Edit: the whole file, the caret at `line`. A file that cannot be edited says why (a toast). */
export function beginEdit(q: { path: string; line: number; origin: EditOrigin }): void {
  if (goTo(q.path, q.line, () => beginEdit(q)) || heldByEdit(() => beginEdit(q))) return;
  const seq = ++opening;
  const root = rootNow();
  read(q.path)
    .then((reply) => {
      if (seq !== opening || get().session || rootNow() !== root || useStore.getState().openingPath !== null || !makeDoc) return;
      const why = editOffReason({ edit: reply.edit });
      if (why || !reply.edit || !("version" in reply.edit) || reply.edit.text === undefined) return showToast(why ?? t("This file can't be edited here"));
      doc = makeDoc(q.path, reply.edit.text);
      onDisk = { version: doc.version(), text: doc.text() };
      doc.onChange(changed);
      caret = q.line;
      names = new Set([pathKey(q.path), pathKey(reply.path)]);
      others = new Set();
      set({ session: { id: ++ids, path: q.path, root, origin: q.origin, line: q.line, version: reply.edit.version, dirty: false, saving: false, saved: 0, problem: null }, compare: null });
    })
    .catch((e: unknown) => {
      if (seq === opening) showToast(messageOf(e));
    });
}

/** The file's project is not the one open (`root`, "": none): nothing is saved, the text stays. */
export function elsewhere(s: EditSession, root: string): EditProblem | null {
  if (s.root === root) return null;
  const name = s.root.split(/[\\/]/).pop() ?? "";
  return { kind: "failed", message: root ? t("Another project is open in this window now — open {0} again to save here", name) : t("No project is open — open {0} again to save here", name) };
}

/** Writes the text. One save at a time: one asked meanwhile runs right after, with what was typed since. */
export function saveEdit(overwrite?: string): Promise<boolean> {
  if (inFlight) {
    again = true;
    return inFlight;
  }
  const mine = write(overwrite).finally(() => {
    if (inFlight === mine) inFlight = null;
  });
  return (inFlight = mine);
}

async function write(overwrite?: string): Promise<boolean> {
  for (;;) {
    // Never sent again without looking: the save before may be on disk.
    if (unsure) await lookAtDisk();
    settle();
    const s = get().session;
    if (!s || !doc || unsure) return false;
    again = false;
    if (!s.dirty && !overwrite) return true;
    if (elsewhere(s, rootNow())) return false;
    const sent = { version: doc.version(), text: doc.text() };
    patch(s.id, { saving: true });
    try {
      const reply = await engineRequest({ type: "save_file", path: s.path, text: sent.text, version: s.version, ...(overwrite ? { overwrite } : {}) });
      if (get().session?.id !== s.id) return true;
      onDisk = sent;
      names.add(pathKey(reply.path));
      patch(s.id, { path: reply.path, version: reply.version, saving: false, saved: get().session!.saved + 1, problem: null });
      set({ compare: null });
      settle();
      afterSave();
    } catch (e) {
      const r = refusalOf(e);
      const refused = e instanceof EngineRefusal && !e.unanswered;
      if (get().session?.id !== s.id) {
        // Left without waiting: there is no bar to say it. Without an answer it stays what the question said, "may or may not".
        if (refused) showToast(t("Your changes to {0} were not saved", s.path.split("/").pop() ?? s.path));
        return false;
      }
      patch(s.id, { saving: false });
      if (!refused) {
        unsure = { doc: sent.version, text: sent.text, version: s.version };
        settle();
        setProblem(s.id, { kind: "unknown" });
        return false;
      }
      setProblem(s.id, problemOfSave(r, refusalMessage(r), get().session?.problem));
      return false;
    }
    overwrite = undefined;
    if (!again) return true;
  }
}

/** §83.5: between turns the next `state` carries the list and the diff; the running turn's own changes are asked for. */
function afterSave(): void {
  const s = useStore.getState();
  if (isRunning(s.state)) void s.refreshLive();
}

/** Asks `project_file` again (§83.7): another version on disk is told, never loaded by itself. */
export async function lookAtDisk(): Promise<void> {
  const s = get().session;
  if (!s || s.saving || rootNow() !== s.root) return;
  const went = unsure;
  let found: Parameters<typeof problemOfLook>[1];
  try {
    found = { edit: (await engineRequest({ type: "project_file", path: s.path, ...(went ? { text: true } : {}) })).edit };
  } catch (e) {
    const code = refusalOf(e).code;
    if (code !== "file_not_found" && code !== "not_a_file") return;
    found = { gone: true };
  }
  const now = get().session;
  // A save went through meanwhile: what was read may be from before it.
  if (now?.id !== s.id || now.saving || now.version !== s.version) return;
  if (went) return unsure === went ? settleUnsure(s.id, went, found) : undefined;
  const problem = problemOfLook(now, found);
  if (problem !== now.problem) setProblem(s.id, problem);
}

/** "Check the file" after a save without an answer: the look the editor takes by itself, which says when it cannot. */
export async function checkSave(): Promise<void> {
  await lookAtDisk();
  if (unsure) showToast(t("The file can't be read right now — your text is still here"));
}

/** An engine is there again and read the file a save without an answer went to. */
function settleUnsure(id: number, went: NonNullable<typeof unsure>, found: Parameters<typeof problemOfLook>[1]): void {
  unsure = null;
  const edit = "edit" in found ? found.edit : undefined;
  const version = edit && "version" in edit ? edit.version : null;
  const was = edit && "version" in edit ? savedAfterAll(went, edit) : "neither";
  if (was === "saved" && version) {
    onDisk = { version: went.doc, text: went.text };
    patch(id, { version, saved: get().session!.saved + 1 });
    setProblem(id, null);
    settle();
    return afterSave();
  }
  settle();
  const told = was === "neither" && version ? problemOfSave({ code: "file_changed_on_disk", version }, "") : problemOfLook({ version: went.version, problem: null }, found);
  setProblem(id, told ?? { kind: "failed", message: version ? t("the engine stopped before it was written") : t("the engine stopped before it answered") });
}

/** "See the version on disk" — and back to editing. What is shown is what Overwrite would replace. */
export async function toggleCompare(): Promise<void> {
  if (get().compare) return set({ compare: null });
  const s = get().session;
  if (!s) return;
  try {
    const { edit } = await read(s.path);
    if (get().session?.id !== s.id) return;
    if (!edit || !("version" in edit) || edit.text === undefined) return showToast(editOffReason({ edit }) ?? t("This file can't be edited here"));
    const problem = problemOfLook(get().session!, { edit });
    patch(s.id, { problem: problem?.kind === "disk" ? { ...problem, again: false } : problem });
    if (problem?.kind === "disk") set({ compare: { version: edit.version, text: edit.text } }); // else the disk is back at what was opened
  } catch (e) {
    showToast(messageOf(e));
  }
}

/** The version on disk in place of the user's text — one step, so undo brings the text back. */
export async function reloadEdit(): Promise<void> {
  const s = get().session;
  if (!s || s.saving) return;
  try {
    const { edit } = await read(s.path);
    if (get().session?.id !== s.id || !doc) return;
    if (!edit || !("version" in edit) || edit.text === undefined) return showToast(editOffReason({ edit }) ?? t("This file can't be edited here"));
    doc.replace(edit.text);
    onDisk = { version: doc.version(), text: doc.text() };
    patch(s.id, { version: edit.version, problem: null, dirty: false });
    set({ compare: null });
  } catch (e) {
    const r = refusalOf(e);
    if (get().session?.id === s.id) setProblem(s.id, problemOfSave(r, refusalMessage(r), get().session!.problem));
  }
}

/**
 * True: nothing unsaved is left, go on (the editor is closed). `keep`: the window is closing — the text stays until it is
 * gone, so a close that is called off after "Discard" loses nothing.
 */
export async function leave(keep = false): Promise<Left> {
  settle();
  const left = inFlight || get().session?.dirty ? await askToLeave() : true;
  if (left === false) return false;
  if (keep) givenUp = true;
  else end();
  return left;
}

/**
 * The question. A save can wait in the engine without a limit (a commit's or a push's hook runs): that is said at once, the
 * answers keep working, and the window is never held by a question nobody sees.
 */
async function askToLeave(): Promise<Left> {
  get().asking?.answer("cancel"); // a newer question takes the older one's place
  let chosen = false;
  for (;;) {
    const save = inFlight;
    let mine: EditState["asking"] = null;
    const answer = await new Promise<LeaveAnswer | "saved">((resolve) => {
      set({ asking: (mine = { answer: resolve, saving: save !== null }) });
      void save?.then(() => resolve("saved"));
    });
    if (get().asking === mine) set({ asking: null });
    if (answer === "cancel") return false;
    if (answer === "discard") return save ? "saved" : true; // not waited for: it may still be written
    if (answer === "save") {
      chosen = true;
      void saveEdit();
      continue;
    }
    settle();
    if (!get().session?.dirty) return "saved";
    if (chosen) return false; // refused: the editor says why
  }
}

/** Done: back to the diff or the file, at the caret's line (asks first while something is unsaved). */
export async function doneEdit(): Promise<void> {
  const s = get().session;
  if (!s || !(await leave())) return;
  if (!elsewhere(s, rootNow())) useNav.getState().returnFromEdit(s.origin, s.path, caret);
}

export function setEditCaret(line: number): void {
  caret = line;
}

function goTo(path: string, line: number, otherwise: () => void): boolean {
  const s = get().session;
  if (!s || s.root !== rootNow()) return false;
  const key = pathKey(path);
  if (names.has(key)) {
    caret = line;
    set({ session: { ...s, line }, compare: null });
    return true;
  }
  if (others.has(key) || ![...names].some((n) => n.toLowerCase() === key.toLowerCase())) return false;
  // Another case: one file on a disk that ignores it, two on one that does not. The reply has the disk's name.
  const settled = (same: boolean) => {
    if (get().session?.id === s.id) (same ? names : others).add(key);
    if (!goTo(path, line, otherwise)) otherwise();
  };
  engineRequest({ type: "project_file", path }).then((r) => settled(names.has(pathKey(r.path))), () => settled(false));
  return true;
}

/** Whether the review's selected file can be edited (its Edit button, the line menu's reason); `key` names its content. A read-only file is asked about again. */
export function askEditable(path: string, key: string): void {
  const { known } = get();
  if (known?.key === key && !isReadOnly(known.edit)) return;
  if (known?.key !== key) set({ known: { key, edit: null } });
  const done = (edit: ProjectFileEdit | undefined | null) => {
    if (get().known?.key === key) set({ known: { key, edit } });
  };
  engineRequest({ type: "project_file", path }).then((r) => done(r.edit)).catch(() => done(null)); // Edit says the refusal
}

function clean(): boolean {
  if (inFlight) return false;
  settle();
  return !get().session?.dirty;
}

registerEditGate({
  open: () => get().session !== null,
  clean,
  closeClean: () => {
    if (!clean()) return false;
    end();
    return true;
  },
  leave,
  goTo,
  dropLoading: () => void opening++,
});

/** Tells main which file has unsaved text, whenever that changes (lifecyclePage.ts). */
export function reportUnsaved(send: (name: string | null) => void): () => void {
  const nameOf = (s: EditSession | null) => (s?.dirty || s?.saving ? (s.path.split("/").pop() ?? s.path) : null);
  tellMain = () => send(nameOf(get().session));
  return useFileEdit.subscribe((s, prev) => {
    const now = nameOf(s.session);
    if (now !== nameOf(prev.session)) send(now);
  });
}

/** The text as it is in the editor now. */
export const editText = (): string => doc?.text() ?? "";
