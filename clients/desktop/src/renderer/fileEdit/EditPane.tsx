/**
 * §83 — a project file edited in the diff pane's place: the whole file in Monaco, Ctrl+S, Done. Opened from the diff's or the
 * project file view's Edit button, a line's "Edit here" or Ctrl+E (EditButton.tsx). The state and every save are
 * editStore.ts'; the text and its undo history outlive this pane (editDoc.ts).
 */
import { useEffect, useRef, type ReactNode } from "react";
import { CopyButton } from "../components/common/CopyButton";
import { SavedTick } from "../components/common/SavedTick";
import { OpenInEditor } from "../components/diff/OpenInEditor";
import { t } from "../i18n";
import { monaco } from "../monaco";
import { splitPath } from "../nav/navModel";
import { isRunning, useStore } from "../store";
import { isTerminalTarget } from "../terminal/terminalKeys";
import { EDIT_OPTIONS, openDocument } from "./editDoc";
import { blockedText, isSaveKey, type EditSession } from "./editModel";
import { checkSave, doneEdit, editText, elsewhere, lookAtDisk, reloadEdit, saveEdit, setEditCaret, settleEdit, toggleCompare, useFileEdit } from "./editStore";
import { attachDiagnostics } from "../diagnostics/diagEditor"; // §85
import { BuildConsentDialog, BuildTail, DiagnosticsHeader, LintConsentDialog, ProblemList } from "../diagnostics/DiagnosticsBar";
import "../components/diff/diff.css";
import "../nav/nav.css";
import "./edit.css";

/** While Claude works, or a save had no answer (§83.2), the file is looked at again this often (§83.7); a window without the focus looks when it gets it back. */
const LOOK_MS = 5000;

export function EditPane() {
  const session = useFileEdit((s) => s.session);
  const compare = useFileEdit((s) => s.compare);
  const running = useStore((s) => isRunning(s.state));
  const root = useStore((s) => s.state.project?.root ?? "");
  useDiskLooks(running || session?.problem?.kind === "unknown");
  useSaveKey();
  if (!session) return null;
  const { name, folder } = splitPath(session.path);
  const status = session.saving ? t("Saving…") : session.dirty ? t("Not saved") : null;
  return (
    <div className="pane diff file-edit" data-testid="File editor">
      <div className="pane-header diff-header">
        <div className="row" style={{ gap: 8 }}>
          <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
            <span className="bold truncate" title={session.path} data-testid="Edited file">
              {name}
            </span>
            <span className="caption truncate folder" title={session.path}>
              {folder}
            </span>
          </div>
          <SavedTick value={session.saved} stale={session.dirty || session.saving} />
          {status && (
            <span className={`pill ${session.saving ? "gray" : "orange"}`} style={{ flex: "none" }} role="status" data-testid="Edit status">
              {session.saving ? status : `● ${status}`}
            </span>
          )}
        </div>
        <div className="row wrap" style={{ gap: 8, justifyContent: "flex-end" }}>
          {running && (
            <span className="caption muted" title={t("Claude may change this file too — you are told before a save writes over it")} data-testid="Edit while Claude works">
              {t("Claude is working…")}
            </span>
          )}
          <DiagnosticsHeader path={session.path} />
          <span className="grow" />
          <OpenInEditor absolutePath={session.root ? `${session.root}/${session.path}` : session.path} line={session.line} />
          <button type="button" className="small" disabled={!session.dirty || session.saving} onClick={() => void saveEdit()} title={session.dirty ? t("Save (⌘S)") : t("Nothing to save")} data-testid="Save file">
            {t("Save")}
          </button>
          <button type="button" className="small primary" onClick={() => void doneEdit()} title={session.origin === "review" ? t("Back to the diff") : t("Back to the file")} data-testid="Done editing">
            {t("Done")}
          </button>
        </div>
      </div>
      <ProblemBar session={{ ...session, problem: elsewhere(session, root) ?? session.problem }} comparing={compare !== null} />
      {!compare && <ProblemList path={session.path} />}
      {!compare && <BuildTail />}
      <BuildConsentDialog />
      <LintConsentDialog />
      {compare ? <CompareView key={session.id} disk={compare.text} /> : <Editor key={session.id} line={session.line} path={session.path} />}
    </div>
  );
}

/** What is in the way of a save, and the ways on. The text stays whatever it says. */
function ProblemBar({ session, comparing }: { session: EditSession; comparing: boolean }) {
  const p = session.problem;
  if (!p) return null;
  const copy = <CopyButton className="small" text={editText} title={t("Copy the whole text as it is here")} testId="Copy edited text" />;
  let tone = "orange";
  let text: string;
  let actions: ReactNode;
  switch (p.kind) {
    case "disk":
      tone = p.refused || p.again ? "orange" : "gray";
      if (p.again) text = p.refused ? t("Not saved — the file changed on disk again.") : t("The file changed on disk again. Your text here is as you left it.");
      else text = p.refused ? t("Not saved — the file changed on disk while you were editing.") : t("The file changed on disk. Your text here is as you left it.");
      actions = (
        <>
          <button type="button" className="small" aria-pressed={comparing} onClick={() => void toggleCompare()} data-testid="Compare with disk">
            {comparing ? t("Back to editing") : t("See the version on disk")}
          </button>
          <button type="button" className="small" disabled={session.saving} onClick={() => void reloadEdit()} title={t("⌘Z brings your text back")} data-testid="Reload from disk">
            {session.dirty ? t("Drop mine and reload") : t("Reload")}
          </button>
          {(p.refused || session.dirty) && (
            <button type="button" className="small danger" disabled={session.saving} onClick={() => void saveEdit(p.version)} title={t("Your text replaces what is on disk now")} data-testid="Overwrite file">
              {t("Overwrite")}
            </button>
          )}
        </>
      );
      break;
    case "unknown":
      text = t("The engine stopped before it answered, so this may or may not be saved. Your text is still here.");
      actions = (
        <>
          <button type="button" className="small" onClick={() => void checkSave()} data-testid="Check the save">
            {t("Check the file")}
          </button>
          {copy}
        </>
      );
      break;
    case "gone":
      text = t("The file is no longer on disk, so it can't be saved. Your text is still here.");
      actions = copy;
      break;
    case "blocked":
      text = `${blockedText(p.reason)}. ${t("Your text is still here.")}`;
      actions = copy;
      break;
    case "failed":
      tone = "red";
      text = t("Could not save: {0}", p.message);
      actions = (
        <>
          <button type="button" className="small" disabled={session.saving} onClick={() => void saveEdit()} data-testid="Save again">
            {t("Try again")}
          </button>
          {copy}
        </>
      );
      break;
  }
  return (
    <div className={`banner ${tone} edit-problem`} role={p.kind === "disk" && !p.refused ? "status" : "alert"} data-testid={`Edit problem ${p.kind}`}>
      <span className="grow">{text}</span>
      <span className="edit-problem-actions">{actions}</span>
    </div>
  );
}

/** The text: the document's own model, drawn where it was left. */
function Editor({ line, path }: { line: number; path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  useEffect(() => {
    const doc = openDocument();
    if (!host.current || !doc) return;
    const ed = monaco.editor.create(host.current, { ...EDIT_OPTIONS, model: doc.model, ariaLabel: t("Edit {0}", path) });
    editor.current = ed;
    const subs = [
      ed.onDidChangeCursorPosition((e) => setEditCaret(e.position.lineNumber)),
      // A composition that ends writes its syllable again: the same text is not a change.
      ed.onDidCompositionEnd(() => setTimeout(settleEdit, 0)),
      attachDiagnostics(ed, path), // §85
    ];
    if (doc.view) ed.restoreViewState(doc.view);
    else place(ed, line);
    ed.focus();
    return () => {
      doc.view = ed.saveViewState();
      for (const s of subs) s.dispose();
      editor.current = null;
      ed.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `line` only places a new text; a jump is the effect below
  }, []);
  const placed = useRef(line);
  useEffect(() => {
    if (placed.current === line || !editor.current) return;
    placed.current = line;
    place(editor.current, line);
    editor.current.focus();
  }, [line]);
  return (
    <div className="monaco-host" data-testid="File editor text">
      <div className="editor" ref={host} />
    </div>
  );
}

function place(ed: monaco.editor.IStandaloneCodeEditor, line: number): void {
  const model = ed.getModel();
  if (!model) return;
  const lineNumber = Math.min(Math.max(1, line), model.getLineCount());
  ed.setPosition({ lineNumber, column: model.getLineFirstNonWhitespaceColumn(lineNumber) || 1 });
  ed.revealLineInCenter(lineNumber);
}

/** The text on disk (left, or the removed lines) against the user's. */
function CompareView({ disk }: { disk: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const doc = openDocument();
    if (!host.current || !doc) return;
    const original = monaco.editor.createModel(disk, doc.model.getLanguageId());
    const ed = monaco.editor.createDiffEditor(host.current, { ...EDIT_OPTIONS, readOnly: true, originalEditable: false, useInlineViewWhenSpaceIsLimited: true, renderOverviewRuler: false });
    ed.setModel({ original, modified: doc.model });
    const first = ed.onDidUpdateDiff(() => {
      first.dispose();
      ed.revealFirstDiff();
    });
    return () => {
      first.dispose();
      ed.dispose();
      original.dispose();
    };
  }, [disk]);
  return (
    <>
      <div className="edit-compare-key caption">
        <span className="red">− {t("On disk")}</span>
        <span className="green">+ {t("Your text")}</span>
      </div>
      <div className="monaco-host" data-testid="Disk comparison">
        <div className="editor" ref={host} />
      </div>
    </>
  );
}

/** Ctrl+S anywhere in the window but a terminal (its own key there) — also while a syllable is being composed. */
function useSaveKey(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSaveKey(e) || useStore.getState().dialog || useFileEdit.getState().asking || isTerminalTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) void saveEdit();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** §83.7: the file is looked at again when the window gets the focus, the review or the branch moves on, and while Claude works. */
function useDiskLooks(often: boolean): void {
  const moved = useStore((s) => [s.state.gate.phase, s.state.gate.reviewEndTree, s.state.gate.turnEndTree, s.state.project?.branch, s.state.changedFiles.length].join("\u0000"));
  useEffect(() => void lookAtDisk(), [moved]);
  useEffect(() => {
    const look = () => void lookAtDisk();
    window.addEventListener("focus", look);
    const timer = often ? setInterval(look, LOOK_MS) : null;
    return () => {
      window.removeEventListener("focus", look);
      if (timer) clearInterval(timer);
    };
  }, [often]);
}
