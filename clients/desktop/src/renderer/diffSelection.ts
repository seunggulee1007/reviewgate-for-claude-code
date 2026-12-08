/**
 * §80 (docs/PROTOCOL.md): the code a selection in a DOM diff holds. A drag over the diff also selects what sits between its
 * lines — a §79.7 guide row, a §80 composer or answer card, a note — and, in split, the other side of every row;
 * `Selection.toString()` gives all of it. "여기에 묻기" and the side question about the selection, "선택 영역 복사" and
 * Ctrl+C take the code only: the code of each code line the selection reaches, cut where it starts and ends inside a line,
 * one line per line; in split, the side it starts on (else the side it ends on).
 */

/**
 * A code line the selection reaches: its split side (null in unified), its code as the selection cuts it, whether the
 * selection starts / ends inside that code.
 */
export type TouchedLine = { split: "old" | "new" | null; code: string; starts?: boolean; ends?: boolean };

/**
 * The lines as code: those of `side` (null: all), one per line. A first line the selection starts at the very end of, a
 * last line it ends at the very start of, are none of it. `copy`: a line break after the last line when the selection runs
 * past its end, as the system's copy has it (a whole line copied pastes as a line). Null: no code line.
 */
export function selectionCode(lines: readonly TouchedLine[], side: "old" | "new" | null = lines[0]?.split ?? null, copy = false): string | null {
  const own = side === null ? [...lines] : lines.filter((l) => l.split === side);
  if (own[0]?.starts === true && own[0].code === "") own.shift();
  const end = own[own.length - 1];
  if (end?.ends === true && end.code === "") own.pop();
  if (own.length === 0) return null;
  const code = own.map((l) => l.code).join("\n");
  return copy && own[own.length - 1]!.ends !== true ? `${code}\n` : code;
}

const elementOf = (n: Node | null): Element | null => (n ? (n.nodeType === 1 ? (n as Element) : n.parentElement) : null);
const splitSide = (n: Node | null): "old" | "new" | null => {
  const side = elementOf(n)?.closest(".split-side");
  return side ? (side.classList.contains("old") ? "old" : "new") : null;
};

/**
 * The code the window's selection holds in a diff's rows (`.unified-rows`, where it starts or ends); null when it reaches
 * no code line there (a selection inside a guide row or a card is its own text). `copy`: as `selectionCode`.
 */
export function diffSelectionCode(sel: Selection, copy = false): string | null {
  if (sel.isCollapsed || sel.rangeCount === 0 || typeof document === "undefined") return null;
  const range = sel.getRangeAt(0);
  const rows = elementOf(range.startContainer)?.closest(".unified-rows") ?? elementOf(range.endContainer)?.closest(".unified-rows");
  if (!rows) return null;
  const touched: TouchedLine[] = [];
  for (const el of Array.from(rows.querySelectorAll(".line[data-id]"))) {
    const text = el.classList.contains("hunk") ? null : el.querySelector(".text");
    if (!text || !range.intersectsNode(text)) continue;
    const cut = document.createRange();
    cut.selectNodeContents(text);
    const starts = text.contains(range.startContainer);
    const ends = text.contains(range.endContainer);
    if (starts) cut.setStart(range.startContainer, range.startOffset);
    if (ends) cut.setEnd(range.endContainer, range.endOffset);
    touched.push({ split: splitSide(el), code: cut.toString(), starts, ends });
  }
  // split: the side it starts on, else ends on; from a full-width row (a guide row, a card) to another, the new side
  const side = splitSide(range.startContainer) ?? splitSide(range.endContainer) ?? (touched.some((l) => l.split !== null) ? "new" : null);
  return selectionCode(touched, side, copy);
}

/**
 * Ctrl+C in a diff: the code of the lines selected, as "선택 영역 복사" copies it. A copy in a field (the composer's) or of
 * a selection that reaches no code line (inside a guide row or a card) is the system's own.
 */
export function copyDiffCode(e: { target: unknown; clipboardData: Pick<DataTransfer, "setData">; preventDefault(): void }, sel: Selection | null): void {
  const target = e.target as { closest?: (q: string) => unknown } | null;
  if (typeof target?.closest === "function" && target.closest("textarea, input, [contenteditable]")) return;
  const code = sel ? diffSelectionCode(sel, true) : null;
  if (code === null) return;
  e.clipboardData.setData("text/plain", code);
  e.preventDefault();
}
