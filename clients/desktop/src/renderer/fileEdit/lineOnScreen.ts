/** §83 — the line the user is looking at in a pane (a DOM diff, a Monaco diff or file view): where Edit puts the caret. */
import { monaco } from "../monaco";
import { useNav } from "../nav/navStore";
import { startLine, type ShownRow } from "./editModel";

export function lineOnScreen(pane: Element | null, path: string, fallback: number): number {
  const nav = useNav.getState().here;
  const here = nav?.path === path ? nav.line : null;
  if (!pane) return here ?? fallback;
  const scroller = pane.querySelector(".unified.scroll");
  if (scroller) {
    const rows = [...scroller.querySelectorAll<HTMLElement>(".line[data-id]")].map((el): ShownRow => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, line: el.dataset["side"] === "new" ? Number(el.dataset["line"]) : null, changed: el.classList.contains("add") };
    });
    return startLine(rows, scroller.getBoundingClientRect(), here, fallback);
  }
  const diff = monaco.editor.getDiffEditors().find((d) => pane.contains(d.getContainerDomNode()));
  const ed = diff?.getModifiedEditor() ?? monaco.editor.getEditors().find((e) => pane.contains(e.getDomNode()));
  if (!ed) return here ?? fallback;
  const added = diff?.getLineChanges() ?? [];
  const rows = ed.getVisibleRanges().flatMap((r) =>
    Array.from({ length: r.endLineNumber - r.startLineNumber + 1 }, (_, i): ShownRow => {
      const line = r.startLineNumber + i;
      return { top: 0, bottom: 10, line, changed: added.some((c) => c.modifiedEndLineNumber > 0 && line >= c.modifiedStartLineNumber && line <= c.modifiedEndLineNumber) };
    }),
  );
  return startLine(rows, { top: 0, bottom: 10 }, here, fallback);
}
