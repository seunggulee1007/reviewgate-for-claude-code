/**
 * §85 on Windows — the Monaco side of the diagnostics: the file editor's text goes to the language server as it changes
 * (diagStore.ts), a save of a Java / Kotlin file runs the compile check again (buildStore.ts), and an editor showing a file
 * draws its problems (the language server's and ESLint's, or the last compile check's) — a wavy underline, a mark in the
 * gutter with the line's worst, the message on hover, F8 / Shift+F8 to the next / previous one.
 */
import { t } from "../i18n";
import { monaco } from "../monaco";
import { useStore } from "../store";
import { openDocument } from "../fileEdit/editDoc";
import { editText, useFileEdit } from "../fileEdit/editStore";
import { closeLive, editLive, followLint, markGroupsOf, marksOf, openLive, pauseLive, recheckDiagnostics, setProblemJumper, useDiagnostics, type DiagSlot } from "./diagStore";
import { buildOnSave, followEngineState, noteBuildEdit, useBuildCheck } from "./buildStore";
import { followLintRoot } from "./lintStore";
import { gutterOf, isBuildPath, isLivePath, nextProblem, sourceLabel, toMark, type Mark, type MarkSeverity } from "./diagModel";

/**
 * Monaco's own squiggles (the classes its markers use: red / yellow wavy, a hint's faint grey dots — §85.2), drawn as
 * decorations of our own so that each source's marks can be dimmed alone (§85.10) — a marker has no class of its own.
 */
const SQUIGGLE: Record<MarkSeverity, string> = { error: "squiggly-error", warning: "squiggly-warning", info: "squiggly-hint" };
const RULER: Record<MarkSeverity, string | null> = { error: "editorOverviewRuler.errorForeground", warning: "editorOverviewRuler.warningForeground", info: null };
const Z: Record<MarkSeverity, number> = { error: 30, warning: 20, info: 0 };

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
  // §85.10: revoked or gone — ESLint's marks go at once; allowed in this project — its shown files asked again (another
  // project's files were just opened afresh above).
  const sameProject = root === (prev.state.project?.root ?? "");
  if (!sameProject) followLintRoot(root); // the ESLint question was about the project before
  if (s.state.lint !== prev.state.lint) followLint(s.state.lint, sameProject ? prev.state.lint : s.state.lint);
  if (treeMoved) recheckDiagnostics();
});

// ---------------------------------------------------------------- an editor's marks

/** A mark's message on hover, with its source: `` `eslint(no-var)` Unexpected var… `` (§85.2). */
function hoverOf(m: Mark): monaco.IMarkdownString {
  return { value: `\`${sourceLabel(m)}\` ${m.message.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, "\\$&")}` };
}

const rangeOf = (m: Mark) => new monaco.Range(m.startLineNumber, m.startColumn, m.endLineNumber, m.endColumn);

function squiggle(m: Mark, range: monaco.IRange, dim: boolean): monaco.editor.IModelDeltaDecoration {
  const ruler = RULER[m.severity];
  return {
    range,
    options: {
      className: `${SQUIGGLE[m.severity]}${dim ? " rg-diag-faded" : ""}`,
      hoverMessage: hoverOf(m),
      showIfCollapsed: true,
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      zIndex: Z[m.severity],
      ...(ruler ? { overviewRuler: { color: { id: ruler }, position: monaco.editor.OverviewRulerLane.Right } } : {}),
    },
  };
}

/** One source's marks in an editor: the problems they were drawn from, whether they are dimmed, and where they are now. */
type Layer = { coll: monaco.editor.IEditorDecorationsCollection; list: readonly unknown[]; dim: boolean; marks: Mark[] };
const SOURCES = ["ts", "eslint", "build"] as const;

/**
 * Draws `path`'s problems in `ed` and keeps them drawn as they change, each source's dimmed while they may be out of date.
 * A file the diagnostics never cover gets nothing (not even the gutter).
 */
export function attachDiagnostics(ed: monaco.editor.IStandaloneCodeEditor, path: string, slot: DiagSlot = "edit"): monaco.IDisposable {
  if (!isLivePath(path) && !isBuildPath(path)) return { dispose: () => undefined };
  ed.updateOptions({ glyphMargin: true, hover: { enabled: "on", delay: 300, sticky: true } });
  const gutter = ed.createDecorationsCollection();
  const layer = (): Layer => ({ coll: ed.createDecorationsCollection(), list: [], dim: false, marks: [] });
  const layers = { ts: layer(), eslint: layer(), build: layer() };
  /** Where a layer's marks are now: Monaco moves them with the edits. */
  const where = (l: Layer) => {
    const at = l.coll.getRanges();
    return at.length === l.marks.length ? at : l.marks.map(rangeOf);
  };
  // A source's marks are drawn again only when its problems change: they move with the edits by themselves, and setting the
  // same list again would put them back where the answer's text had them. Dimmed or not, they are set again where they are now.
  const draw = () => {
    const model = ed.getModel();
    if (!model) return;
    const groups = markGroupsOf(path, slot);
    let changed = false;
    for (const key of SOURCES) {
      const { list, dim } = groups[key];
      const l = layers[key];
      if (list !== l.list && (list.length > 0 || l.list.length > 0)) {
        const lines = model.getLineCount();
        l.marks = list.map((d) => toMark(d, lines, (n) => model.getLineContent(n)));
        l.coll.set(l.marks.map((m) => squiggle(m, rangeOf(m), dim)));
        changed = true;
      } else if (dim !== l.dim && l.marks.length > 0) {
        const at = where(l);
        l.coll.set(l.marks.map((m, i) => squiggle(m, at[i]!, dim)));
        changed = true;
      }
      l.list = list;
      l.dim = dim;
    }
    if (changed) drawGutter();
  };
  /** The gutter's dot per line, from where the marks are now, with each message of the line on hover. */
  const drawGutter = () => {
    const placed = SOURCES.flatMap((key) => {
      const l = layers[key];
      const at = where(l);
      return l.marks.map((m, i) => ({ line: at[i]!.startLineNumber, severity: m.severity, dim: l.dim, hover: hoverOf(m) }));
    });
    gutter.set(
      [...gutterOf(placed)].map(([line, { worst, dim }]) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `rg-diag-glyph ${worst}${dim ? " rg-diag-faded" : ""}`,
          glyphMarginHoverMessage: placed.filter((p) => p.line === line).map((p) => p.hover),
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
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
      for (const key of SOURCES) layers[key].coll.clear();
    },
  };
}
