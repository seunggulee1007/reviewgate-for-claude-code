/**
 * §80: the code a diff selection holds (diffSelection.ts) — the code lines it reaches, cut at its ends; the guide rows,
 * cards and hunk headers between them left out; in split, the side it starts on. The DOM's shapes are test-only fakes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyDiffCode, diffSelectionCode, selectionCode } from "./diffSelection";

describe("the selected code (pure)", () => {
  it("joins the lines' code one per line — blank lines kept; in split only the side asked", () => {
    expect(selectionCode([{ split: null, code: "a = 1" }, { split: null, code: "" }, { split: null, code: "b = 2" }])).toBe("a = 1\n\nb = 2");
    expect(selectionCode([{ split: "old", code: "x" }, { split: "new", code: "A" }, { split: "old", code: "y" }, { split: "new", code: "B" }], "new")).toBe("A\nB");
    expect(selectionCode([{ split: "old", code: "x" }, { split: "new", code: "A" }, { split: "old", code: "y" }])).toBe("x\ny"); // the first line's side
  });

  it("a line it starts at the end of, or ends at the start of, is none of it; nothing left is null", () => {
    expect(selectionCode([{ split: null, code: "", starts: true }, { split: null, code: "b" }, { split: null, code: "", ends: true }])).toBe("b");
    // a blank line it runs over whole stays (it starts before it)
    expect(selectionCode([{ split: null, code: "" }, { split: null, code: "b", ends: true }])).toBe("\nb");
    expect(selectionCode([{ split: null, code: "", starts: true, ends: true }])).toBeNull();
    expect(selectionCode([])).toBeNull();
  });

  it("as a copy, a line break after the last line when the selection runs past its end (a whole line pastes as a line)", () => {
    expect(selectionCode([{ split: null, code: "a" }, { split: null, code: "", ends: true }], null, true)).toBe("a\n");
    expect(selectionCode([{ split: null, code: "a" }, { split: null, code: "b" }], null, true)).toBe("a\nb\n"); // it ends in a card below
    expect(selectionCode([{ split: null, code: "a" }, { split: null, code: "b", ends: true }], null, true)).toBe("a\nb");
  });
});

describe("the selected code in a DOM diff", () => {
  const saved = (globalThis as { document?: unknown }).document;
  afterEach(() => {
    (globalThis as { document?: unknown }).document = saved;
  });

  /**
   * Rows of a diff, in document order: code lines (`code`; a split side; a hunk header), and between them other rows (a guide
   * row, a card — `between`) that are no `.line`. A point is a number in the rows' order: row i's gutter i*1000+0.25, the
   * place before its `.text` i*1000+0.5, offset o in its text i*1000+1+o, the place after it i*1000+1+len+0.5.
   */
  const diff = (spec: { code: string; split?: "old" | "new"; hunk?: boolean; between?: boolean }[]) => {
    type Line = { el: unknown; textNode: unknown; gutter: unknown };
    const lines: Line[] = [];
    const rows = { querySelectorAll: () => lines.map((l) => l.el).filter((el) => el !== null) };
    spec.forEach((s, i) => {
      const side = s.split ? { classList: { contains: (c: string) => c === s.split } } : null;
      // a code row is row i+1 of its side (`data-line`), as selectionSpot reads it
      const el = s.between
        ? null
        : {
            nodeType: 1,
            dataset: { side: s.split === "old" ? "old" : "new", line: String(i + 1) },
            classList: { contains: (c: string) => (c === "hunk" ? s.hunk === true : c === "line") },
            querySelector: (q: string) => (q === ".text" ? textEl : null),
            closest: (q: string) => closest(q),
          };
      const closest = (q: string) => (q === ".unified-rows" ? rows : q === ".split-side" ? side : q.includes(".line") ? el : null);
      const textNode = { nodeType: 3, parentElement: null as unknown };
      const textEl = { nodeType: 1, at: i, code: s.code, contains: (n: unknown) => n === textEl || n === textNode, closest };
      textNode.parentElement = textEl;
      const gutter = { nodeType: 1, closest };
      lines.push({ el, textNode, gutter });
    });
    (globalThis as { document?: unknown }).document = {
      createRange: () => {
        let text = "";
        let start = 0;
        let end = 0;
        return {
          selectNodeContents: (t: { code: string }) => {
            text = t.code;
            start = 0;
            end = text.length;
          },
          setStart: (_n: unknown, o: number) => void (start = o),
          setEnd: (_n: unknown, o: number) => void (end = o),
          toString: () => text.slice(start, end),
        };
      },
    };
    /** A point: in row `i`'s text at offset `o`, or (o: "gutter") in its gutter, before its text. */
    const point = (i: number, o: number | "gutter") =>
      o === "gutter" ? { node: lines[i]!.gutter, offset: 0, at: i * 1000 + 0.25 } : { node: lines[i]!.textNode, offset: o, at: i * 1000 + 1 + o };
    /** The selection from `a` to `b` (each [row, offset | "gutter"]); its toString is everything, the rows between too. */
    const select = (a: [number, number | "gutter"], b: [number, number | "gutter"]) => {
      const from = point(...a);
      const to = point(...b);
      return {
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => ({
          startContainer: from.node,
          startOffset: from.offset,
          endContainer: to.node,
          endOffset: to.offset,
          intersectsNode: (t: { at: number; code: string }) => t.at * 1000 + 0.5 < to.at && t.at * 1000 + 1 + t.code.length + 0.5 > from.at,
        }),
        toString: () => "everything, the guide row and the card too",
      } as unknown as Selection;
    };
    return { select };
  };

  it("unified: the code of the lines reached, cut at both ends — the guide row, the card and the hunk header between left out", () => {
    const d = diff([
      { code: "const a = 1;" },
      { code: "A guide row's sentence", between: true },
      { code: "@@ -3 +3 @@", hunk: true },
      { code: "old();" },
      { code: "An answer card's sentence", between: true },
      { code: "neu();" },
      { code: "const c = 3;" },
    ]);
    expect(diffSelectionCode(d.select([0, 6], [6, 7]))).toBe("a = 1;\nold();\nneu();\nconst c");
    expect(diffSelectionCode(d.select([3, 0], [3, 3]))).toBe("old"); // within one line
    // to the very start of a line's text, or into its gutter: that line is none of it (a copy keeps the line break)
    expect(diffSelectionCode(d.select([3, 0], [6, 0]))).toBe("old();\nneu();");
    expect(diffSelectionCode(d.select([3, 0], [6, "gutter"]))).toBe("old();\nneu();");
    expect(diffSelectionCode(d.select([3, 0], [6, "gutter"]), true)).toBe("old();\nneu();\n");
    expect(diffSelectionCode(d.select([3, 0], [6, 7]), true)).toBe("old();\nneu();\nconst c");
    // from the gutter (the line numbers): the whole first line
    expect(diffSelectionCode(d.select([3, "gutter"], [5, 3]))).toBe("old();\nneu");
    // inside a card only: none (its own text)
    expect(diffSelectionCode(d.select([4, 2], [4, 9]))).toBeNull();
  });

  it("split: the side it starts on (the other side sits between in the DOM); from a full-width row, the side it ends on", () => {
    const d = diff([
      { code: "x1", split: "old" },
      { code: "N1", split: "new" },
      { code: "A guide row", between: true },
      { code: "x2", split: "old" },
      { code: "N2", split: "new" },
    ]);
    expect(diffSelectionCode(d.select([1, 0], [4, 2]))).toBe("N1\nN2");
    expect(diffSelectionCode(d.select([0, 0], [3, 2]))).toBe("x1\nx2");
    expect(diffSelectionCode(d.select([2, 0], [3, 1]))).toBe("x");
    // from one full-width row to another: the new side
    const e = diff([
      { code: "A guide row", between: true },
      { code: "x1", split: "old" },
      { code: "N1", split: "new" },
      { code: "A card", between: true },
    ]);
    expect(diffSelectionCode(e.select([0, 0], [3, 2]))).toBe("N1");
  });

  it("여기에 묻기 at a selection quotes its code only — its first and last line as before (inlineAsk.selectionSpot)", async () => {
    const d = diff([{ code: "old();" }, { code: "A guide row's sentence", between: true }, { code: "neu();" }, { code: "next();" }]);
    vi.stubGlobal("Node", { ELEMENT_NODE: 1 });
    vi.stubGlobal("window", { getSelection: () => d.select([0, 0], [2, 6]) });
    try {
      const { selectionSpot } = await import("./inlineAsk");
      expect(selectionSpot("src/app.ts", true)).toEqual({ kind: "line", path: "src/app.ts", side: "new", line: 1, last: 3, code: "old();\nneu();" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Ctrl+C copies the code of the lines (a whole line with its line break); in a field or inside a card, the system's copy", () => {
    const d = diff([{ code: "old();" }, { code: "An answer card's sentence", between: true }, { code: "neu();" }, { code: "next();" }]);
    const copy = (target: unknown, sel: Selection | null) => {
      const e = { target, clipboardData: { setData: vi.fn() }, preventDefault: vi.fn() };
      copyDiffCode(e, sel);
      return { set: e.clipboardData.setData.mock.calls, prevented: e.preventDefault.mock.calls.length > 0 };
    };
    const inDiff = { closest: () => null };
    expect(copy(inDiff, d.select([0, 0], [3, 0]))).toEqual({ set: [["text/plain", "old();\nneu();\n"]], prevented: true });
    expect(copy(inDiff, d.select([0, 1], [2, 3]))).toEqual({ set: [["text/plain", "ld();\nneu"]], prevented: true });
    expect(copy(inDiff, d.select([1, 0], [1, 6]))).toEqual({ set: [], prevented: false }); // inside the card
    const field = { closest: (q: string) => (q.includes("textarea") ? {} : null) };
    expect(copy(field, d.select([0, 0], [3, 0]))).toEqual({ set: [], prevented: false }); // the composer's own text
    expect(copy(inDiff, null)).toEqual({ set: [], prevented: false });
  });

  it("not in a diff's rows, or collapsed: null (the caller keeps the plain text)", () => {
    (globalThis as { document?: unknown }).document = {};
    const away = { nodeType: 1, closest: () => null };
    const outside = { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ startContainer: away, endContainer: away }) } as unknown as Selection;
    expect(diffSelectionCode(outside)).toBeNull();
    expect(diffSelectionCode({ isCollapsed: true, rangeCount: 0 } as unknown as Selection)).toBeNull();
  });
});
