/**
 * §83 — the Monaco side of the editor. The model (text, undo history) outlives the pane: one at a time, made and dropped by
 * editStore.ts. Monaco turns every line ending into one kind while it edits; the engine gives each line its own back
 * (§83.2), so the text goes out with `\n`. Everything else leaves as it came: unusual line terminators (U+2028 …) are not
 * touched (`unusualLineTerminators: "off"`), a U+FEFF at its start is text (the engine keeps the file's mark to itself).
 */
import { languageFor, monaco } from "../monaco";
import { setDocFactory, type EditDoc } from "./editStore";

type Open = { model: monaco.editor.ITextModel; view: monaco.editor.ICodeEditorViewState | null };
let open: Open | null = null;

setDocFactory((path, text): EditDoc => {
  // A new model takes a leading U+FEFF out of its text, which would shift every offset by one; an edit does not.
  const mark = text.startsWith("\uFEFF");
  const mine: Open = { model: monaco.editor.createModel(mark ? text.slice(1) : text, languageFor(path)), view: null };
  open = mine;
  const { model } = mine;
  if (mark) model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "\uFEFF" }]);
  return {
    text: () => model.getValue(monaco.editor.EndOfLinePreference.LF),
    version: () => model.getAlternativeVersionId(),
    // Only the part that differs, so the caret and the scroll stay where they are.
    replace: (next) => {
      const was = model.getValue();
      const now = next.replace(/\r\n|\r|\n/g, model.getEOL());
      let head = 0;
      while (head < was.length && head < now.length && was[head] === now[head]) head++;
      let tail = 0;
      while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
      const range = monaco.Range.fromPositions(model.getPositionAt(head), model.getPositionAt(was.length - tail));
      model.pushStackElement();
      model.pushEditOperations([], [{ range, text: now.slice(head, now.length - tail) }], () => null);
      model.pushStackElement();
    },
    onChange: (cb) => void model.onDidChangeContent(cb),
    dispose: () => {
      if (open === mine) open = null;
      model.dispose();
    },
  };
});

/** The model being edited and where its editor was (a pane drawn again goes on there). */
export function openDocument(): Open | null {
  return open;
}

/** Plain editing: line numbers, colours, find, undo — nothing that writes or suggests by itself. */
export const EDIT_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  fontSize: 12,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  overviewRulerLanes: 0,
  glyphMargin: false,
  // A textarea takes the keys: the app's own shortcuts know one as "the user is typing".
  editContext: false,
  unusualLineTerminators: "off",
  // Return keeps the line's indent; nothing is closed, wrapped, formatted or moved for the user.
  autoIndent: "keep",
  autoClosingBrackets: "never",
  autoClosingQuotes: "never",
  autoClosingComments: "never",
  autoClosingDelete: "never",
  autoClosingOvertype: "never",
  autoSurround: "never",
  formatOnPaste: false,
  formatOnType: false,
  dragAndDrop: false,
  dropIntoEditor: { enabled: false },
  pasteAs: { enabled: false },
  // What needs a language service.
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  wordBasedSuggestions: "off",
  parameterHints: { enabled: false },
  inlineSuggest: { enabled: false },
  inlayHints: { enabled: "off" },
  codeLens: false,
  hover: { enabled: "off" },
  links: false,
  lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
  unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
};
