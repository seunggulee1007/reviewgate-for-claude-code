/**
 * §85 on Windows — the Monaco side of the diagnostics: the file editor's text goes to the language server as it changes
 * (diagStore.ts), a save of a Java / Kotlin file runs the compile check again (buildStore.ts), and an editor showing a file
 * draws its problems (the language server's or the last compile check's) — a wavy underline, a mark in the gutter with the line's
 * worst, the message on hover, F8 / Shift+F8 to the next / previous one.
 */
import type { Diagnostic } from "@reviewgate/engine";
import { t } from "../i18n";
import { monaco } from "../monaco";
import { useStore } from "../store";
import { openDocument } from "../fileEdit/editDoc";
import { editText, useFileEdit } from "../fileEdit/editStore";
import { closeLive, editLive, marksOf, openLive, pauseLive, recheckDiagnostics, setProblemJumper, useDiagnostics, type DiagSlot } from "./diagStore";
import { buildOnSave, followEngineState, noteBuildEdit, useBuildCheck } from "./buildStore";
import { isBuildPath, isLivePath, nextProblem, sourceLabel, toMark, worstByLine, type MarkSeverity } from "./diagModel";

const OWNER = "reviewgate.diagnostics";

const SEVERITY: Record<MarkSeverity, monaco.MarkerSeverity> = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Hint, // §85.2: a faint grey dotted one
};

// ---------------------------------------------------------------- the editor's text → the language server

let bound: { id: number; path: string; root: string; saved: number; sub: monaco.IDisposable } | null = null;

useFileEdit.subscribe(({ session }) => {
  if (bound && bound.id !== session?.id) {
    bound.sub.dispose();
    closeLive(bound.path, bound.root); // closed, or the text given up
    bound = null;
  }
  if (!session) return;
  if (bound) {
    // §85.1: after a save too (the text is now the disk's).
    if (session.saved !== bound.saved) {
      bound.saved = session.saved;
      editLive(bound.path, editText());
      buildOnSave(bound.path); // §85.5
    }
    return;
  }
  const doc = openDocument();
  if (!doc) return;
  const path = session.path;
  const changed = () => {
    editLive(path, editText());
    noteBuildEdit(path);
  };
  bound = { id: session.id, path, root: session.root, saved: session.saved, sub: doc.model.onDidChangeContent(changed) };
  openLive(path, editText(), session.root);
});

let treeSeen: number | null = null;

// The setting turned on (or off) while a file is open: checked again (or its marks go).
useStore.subscribe((s, prev) => {
  if (bound && s.settings?.languageServer !== prev.settings?.languageServer) openLive(bound.path, editText(), bound.root);
  // §85.1: an editor that outlives a project or workbench switch sends its unsaved text to its own project's server only.
  const root = s.state.project?.root ?? "";
  if (bound && root !== (prev.state.project?.root ?? "")) {
    if (root === bound.root) openLive(bound.path, editText(), bound.root);
    else pauseLive();
  }
  // §85.1: the project's files moved, or a restarted engine counts again (§84's treeVersion): the shown files are checked again.
  const tree = s.state.files?.treeVersion ?? null;
  const treeMoved = tree !== null && treeSeen !== null && tree !== treeSeen && root === (prev.state.project?.root ?? "");
  if (tree !== null) treeSeen = tree;
  if (s.state !== prev.state) followEngineState(s.state.buildCheck, treeMoved); // §85.3: another project, a run that ended unsaid
  if (treeMoved) recheckDiagnostics();
});

// ---------------------------------------------------------------- an editor's marks

/** What the gutter's mark says on hover: each message of its line with its source. */
function lineHover(list: readonly Diagnostic[], line: number): monaco.IMarkdownString[] {
  return list.filter((d) => d.line === line).map((d) => ({ value: `\`${sourceLabel(d)}\` ${d.message.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, "\\$&")}` }));
}

/**
 * Draws `path`'s problems in `ed` and keeps them drawn as they change; `host` is dimmed while they may be out of date.
 * A file the diagnostics never cover gets nothing (not even the gutter).
 */
export function attachDiagnostics(ed: monaco.editor.IStandaloneCodeEditor, path: string, host: HTMLElement | null, slot: DiagSlot = "edit"): monaco.IDisposable {
  if (!isLivePath(path) && !isBuildPath(path)) return { dispose: () => undefined };
  ed.updateOptions({ glyphMargin: true, hover: { enabled: "on", delay: 300, sticky: true } });
  const gutter = ed.createDecorationsCollection();
  // Drawn again only when the problems or their dimming change: the markers move with the edits by themselves, and setting
  // the same list again would put them back where the answer's text had them.
  let drawn: readonly Diagnostic[] | null = null;
  let dimmed: boolean | null = null;
  const draw = () => {
    const model = ed.getModel();
    if (!model) return;
    const { list, dim } = marksOf(path, slot);
    if (dim !== dimmed) {
      dimmed = dim;
      host?.classList.toggle("rg-diag-dim", dim);
    }
    if (list === drawn || (list.length === 0 && drawn?.length === 0)) return;
    drawn = list;
    const lines = model.getLineCount();
    const marks = list.map((d) => {
      const m = toMark(d, lines, (n) => model.getLineContent(n));
      return { ...m, severity: SEVERITY[m.severity] };
    });
    monaco.editor.setModelMarkers(model, OWNER, marks);
    gutter.set(
      [...worstByLine(list)].filter(([line]) => line <= lines).map(([line, worst]) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { glyphMarginClassName: `rg-diag-glyph ${worst}`, glyphMarginHoverMessage: lineHover(list, line), stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      })),
    );
  };
  draw();
  const unsubscribe = [useDiagnostics.subscribe(draw), useBuildCheck.subscribe(draw)];
  const go = (line: number, column: number) => {
    const model = ed.getModel();
    if (!model) return;
    const lineNumber = Math.min(Math.max(1, line), model.getLineCount());
    ed.setPosition({ lineNumber, column: Math.max(1, column) });
    ed.revealPositionInCenterIfOutsideViewport({ lineNumber, column });
    ed.focus();
  };
  const step = (back: boolean) => {
    const pos = ed.getPosition();
    const next = nextProblem(marksOf(path, slot).list, { line: pos?.lineNumber ?? 1, column: pos?.column ?? 1 }, back);
    if (next) go(next.line, next.column);
  };
  const actions = [
    ed.addAction({ id: "rg.diagnostics.next", label: t("Next problem"), keybindings: [monaco.KeyCode.F8], run: () => step(false) }),
    ed.addAction({ id: "rg.diagnostics.previous", label: t("Previous problem"), keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F8], run: () => step(true) }),
  ];
  const dropJumper = setProblemJumper(go);
  return {
    dispose: () => {
      for (const u of unsubscribe) u();
      dropJumper();
      for (const a of actions) a.dispose();
      gutter.clear();
      host?.classList.remove("rg-diag-dim");
      const model = ed.getModel();
      if (model && !model.isDisposed()) monaco.editor.setModelMarkers(model, OWNER, []);
    },
  };
}
