/**
 * MARK: wave2 desktop-diff — the unified rows as they render (react-dom/server, no window): audit comp-18's DOM cost of a
 * 20 000-line diff, generated-file folds, §34.7 segments / wsOnly, and the context expander rows.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiffHunk, DiffLine, FileDiff } from "@reviewgate/engine";
import { LARGE_DIFF_LINES } from "../diffFold";
import { useDiffPrefs } from "../diffPrefs";
import { UnifiedDiff, type DiffContextSource } from "./UnifiedDiff";

/** `sizes[i]` added lines per hunk (each hunk with its header row, as the engine's parser emits it). */
function bigDiff(sizes: number[]): FileDiff {
  let id = 0;
  let no = 1;
  const hunks: DiffHunk[] = sizes.map((n, h) => {
    const header = `@@ -${no},0 +${no},${n} @@`;
    const lines: DiffLine[] = [{ id: id++, kind: "hunkHeader", oldNo: null, newNo: null, text: header }];
    for (let i = 0; i < n; i++) lines.push({ id: id++, kind: "add", oldNo: null, newNo: no, text: `    "dependency-${no++}": "1.0.0",` });
    return { id: h, header, lines };
  });
  return { oldPath: "package-lock.json", newPath: "package-lock.json", isBinary: false, hunks };
}

const render = (props: Parameters<typeof UnifiedDiff>[0]) => renderToStaticMarkup(createElement(UnifiedDiff, props));
/** Code rows (`.line`) and fold rows in the markup. */
const count = (html: string) => ({ lines: (html.match(/class="line /g) ?? []).length, folds: (html.match(/class="diff-fold"/g) ?? []).length });

describe("DOM cost of a 20 000-line diff (audit comp-18)", () => {
  it("a new 20 000-line file draws its first rows and one fold — not 20 001 rows", () => {
    const html = render({ diff: bigDiff([20_000]) });
    const c = count(html);
    expect(c.lines).toBe(LARGE_DIFF_LINES);
    expect(c.folds).toBe(1);
    expect(html).toContain("Large diff · 17001 lines · Expand");
    // what the browser has to build stays bounded (the whole diff used to be ~20k rows / several MB of markup)
    expect(html.length).toBeLessThan(1_200_000);
  });

  it("20 000 lines over 100 hunks: whole hunks up to the limit, then one header row + one fold per hunk", () => {
    const c = count(render({ diff: bigDiff(Array.from({ length: 100 }, () => 200)) }));
    // 14 hunks of 201 rows fit (2814); the 15th shows its first 186 rows; 85 hunks stay as header + fold
    expect(c.lines).toBe(14 * 201 + 186 + 85);
    expect(c.folds).toBe(86);
    expect(c.lines + c.folds).toBeLessThan(LARGE_DIFF_LINES + 2 * 100);
  });

  it("a lockfile (§34.7 generated) is one fold row whatever its size", () => {
    const html = render({ diff: bigDiff([20_000]), generated: "lockfile" });
    expect(count(html)).toEqual({ lines: 0, folds: 1 });
    expect(html).toContain("Generated file · +20000 lines · Expand");
  });

  it("a diff under the limit is drawn whole, as before (an engine without `generated` included)", () => {
    expect(count(render({ diff: bigDiff([1000, 999]) }))).toEqual({ lines: 2001, folds: 0 });
  });

  it("a line with a note or a side thread is never folded away", () => {
    // the note sits on new line 3 of a lockfile: the generated fold opens
    expect(count(render({ diff: bigDiff([5]), generated: "lockfile", highlighted: new Set(["new:3"]) })).folds).toBe(0);
    // a side thread on the 40th line of the 90th hunk of a large diff: that hunk is drawn down to it
    const diff = bigDiff(Array.from({ length: 100 }, () => 200));
    const line = diff.hunks[89]!.lines[40]!;
    const html = render({ diff, anchoredLines: new Set([`new:${line.newNo}`]) });
    expect(html).toContain(`data-id="${line.id}"`);
    expect(count(html).folds).toBe(86);
  });
});

describe("line detail (§34.7)", () => {
  const pair: FileDiff = {
    oldPath: "Svc.java",
    newPath: "Svc.java",
    isBinary: false,
    hunks: [
      {
        id: 0,
        header: "@@ -12,2 +12,2 @@",
        lines: [
          { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -12,2 +12,2 @@" },
          { id: 1, kind: "del", oldNo: 12, newNo: null, text: "return repo.find(id).orElseThrow();", segments: [[21, 34]] },
          { id: 2, kind: "add", oldNo: null, newNo: 12, text: "return repo.find(id).orElseThrow(NotFound::new);", segments: [[21, 47]] },
          { id: 3, kind: "del", oldNo: 13, newNo: null, text: "  int  b = 2;", wsOnly: true, segments: [[0, 2]] },
          { id: 4, kind: "add", oldNo: null, newNo: 13, text: "\tint b = 2;", wsOnly: true, segments: [[0, 1]] },
        ],
      },
    ],
  };

  it("changed parts are marked inside the line; the rest of the line is plain text", () => {
    const html = render({ diff: pair });
    expect(html).toContain('<span class="text">return repo.find(id).<span class="seg">orElseThrow()</span>;</span>');
    expect(html).toContain('<span class="seg">orElseThrow(NotFound::new)</span>');
  });

  it("a whitespace-only pair is dimmed and says so; without segments a line renders exactly as before", () => {
    const html = render({ diff: pair });
    expect(html).toMatch(/class="line del ws-only"[^>]*title="Only whitespace changed"/);
    const plain = render({ diff: { ...pair, hunks: [{ ...pair.hunks[0]!, lines: pair.hunks[0]!.lines.map(({ segments: _s, wsOnly: _w, ...l }) => l) }] } });
    expect(plain).toContain('<span class="text">return repo.find(id).orElseThrow();</span>');
    expect(plain).not.toContain("seg");
  });

  it("wraps long lines by default (the preference, no window)", () => {
    expect(render({ diff: pair })).toContain('class="unified scroll wrap"');
  });
});

describe("20줄 더 보기", () => {
  const diff: FileDiff = {
    oldPath: "A.java",
    newPath: "A.java",
    isBinary: false,
    hunks: [
      {
        id: 0,
        header: "@@ -40,7 +40,7 @@",
        lines: [
          { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -40,7 +40,7 @@" },
          ...[40, 41, 42].map((n, i): DiffLine => ({ id: 1 + i, kind: "context", oldNo: n, newNo: n, text: `l${n}` })),
          { id: 4, kind: "del", oldNo: 43, newNo: null, text: "old" },
          { id: 5, kind: "add", oldNo: null, newNo: 43, text: "l43" },
          ...[44, 45, 46].map((n, i): DiffLine => ({ id: 6 + i, kind: "context", oldNo: n, newNo: n, text: `l${n}` })),
        ],
      },
    ],
  };
  const source = (lines: string[] | null): DiffContextSource => ({ lines, loading: false, unavailable: null, load: () => undefined });

  it("offers more lines above the first hunk and below the last one; nothing without a context source", () => {
    const html = render({ diff, context: source(null) });
    expect(html).toContain('data-testid="Expand context 0 up"');
    expect(html).toContain('data-testid="Expand context 1 down"');
    expect(render({ diff })).not.toContain("Expand context");
  });

  it("a file that is not the diff's new side (edited on disk since) disables the expanders with the reason, once", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `l${i + 1}`);
    lines[41] = "edited in the IDE";
    const html = render({ diff, context: source(lines) });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="Expand context 0 up"/);
    expect((html.match(/The file changed on disk after this diff/g) ?? []).length).toBe(3); // 2 tooltips + 1 visible line
  });
});

describe("mechanical hunks (§81.2)", () => {
  // an import hunk at the top, a real change further down
  const diff: FileDiff = {
    oldPath: "src/Cart.ts",
    newPath: "src/Cart.ts",
    isBinary: false,
    hunks: [
      {
        id: 0,
        header: "@@ -1,2 +1,3 @@",
        mechanical: "import",
        lines: [
          { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -1,2 +1,3 @@" },
          { id: 1, kind: "context", oldNo: 1, newNo: 1, text: 'import { a } from "./a";' },
          { id: 2, kind: "add", oldNo: null, newNo: 2, text: 'import { stockOf } from "./stock";' },
          { id: 3, kind: "context", oldNo: 2, newNo: 3, text: 'import { b } from "./b";' },
        ],
      },
      {
        id: 1,
        header: "@@ -40,2 +41,2 @@",
        lines: [
          { id: 4, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -40,2 +41,2 @@" },
          { id: 5, kind: "del", oldNo: 40, newNo: null, text: "  return total;" },
          { id: 6, kind: "add", oldNo: null, newNo: 41, text: "  return total - stockOf(id);" },
        ],
      },
    ],
  };
  const source: DiffContextSource = { lines: Array.from({ length: 60 }, (_, i) => `l${i + 1}`), loading: false, unavailable: null, load: () => undefined };

  it("folds an import hunk under its header with a label that says why; the other hunk is drawn", () => {
    const html = render({ diff });
    // `.mechanical`: Next Change / Previous Change pass it by (changeNav.ts)
    expect(html).toContain('<div class="diff-fold mechanical" data-testid="Mechanical fold 0">');
    expect(html).toContain("Imports only · Expand");
    expect(html).toContain('title="Only import lines changed in this part — click to show them"');
    expect(html).not.toContain("./stock");
    expect(html).toContain("return total - stockOf(id);");
    // the header row stays (its controls with it)
    expect(html).toContain("@@ -1,2 +1,3 @@");
  });

  it("names whitespace-only hunks too", () => {
    const ws: FileDiff = { ...diff, hunks: [{ ...diff.hunks[0]!, mechanical: "whitespace" }, diff.hunks[1]!] };
    expect(render({ diff: ws })).toContain("Whitespace only · Expand");
  });

  it("still offers the lines above the next hunk — not those under the fold", () => {
    const html = render({ diff, context: source });
    expect(html).toContain('data-testid="Expand context 1 up"');
    expect(html).not.toContain('data-testid="Expand context 1 down"');
    // without a class the gap opens both ways, as before
    const plain = render({ diff: { ...diff, hunks: [{ ...diff.hunks[0]!, mechanical: undefined }, diff.hunks[1]!] }, context: source });
    expect(plain).toContain('data-testid="Expand context 1 down"');
    expect(plain).not.toContain("Mechanical fold");
  });
});

describe("split (§34.11)", () => {
  const diff: FileDiff = {
    oldPath: "B.java",
    newPath: "B.java",
    isBinary: false,
    hunks: [
      {
        id: 0,
        header: "@@ -10,4 +10,4 @@",
        lines: [
          { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -10,4 +10,4 @@" },
          { id: 1, kind: "context", oldNo: 10, newNo: 10, text: "keep" },
          { id: 2, kind: "del", oldNo: 11, newNo: null, text: "gone1", segments: [[0, 5]] },
          { id: 3, kind: "del", oldNo: 12, newNo: null, text: "gone2" },
          { id: 4, kind: "add", oldNo: null, newNo: 11, text: "came1", segments: [[0, 5]] },
          { id: 5, kind: "context", oldNo: 13, newNo: 12, text: "tail" },
        ],
      },
    ],
  };
  /** Each split row's two sides' line ids ("_" = padded). */
  const pairs = (html: string) =>
    html
      .split('<div class="split-row">')
      .slice(1)
      .map((row) => [...row.matchAll(/<div class="split-side (?:old|new)"[^>]*>(?:<div class="split-pad">|<div class="line[^"]*" data-id="(\d+)")/g)].map((s) => s[1] ?? "_").join("|"));

  it("is unified until chosen and wide enough — never before the pane is measured", () => {
    expect(render({ diff })).not.toContain("split-row");
    expect(render({ diff })).toContain('data-layout="unified"');
  });

  it("puts removed lines left of the added ones, pads the shorter side and keeps the hunk header full width", () => {
    const html = render({ diff, forceLayout: "split" });
    expect(html).toContain('class="unified scroll wrap split"');
    expect(pairs(html)).toEqual(["1|1", "2|4", "3|_", "5|5"]);
    // The header row is no split row; the changed parts stay marked on both sides.
    expect(html).toMatch(/<div class="line hunk"[^>]*data-id="0"/);
    expect(html).toContain('<span class="seg">gone1</span>');
    expect(html).toContain('<span class="seg">came1</span>');
  });

  it("shows one line number per side: old on the left, new on the right", () => {
    const html = render({ diff, forceLayout: "split" });
    expect(html).toMatch(/<div class="split-side old"><div class="line del[^"]*" data-id="2"[^>]*><span class="sr-only">[^<]*<\/span><span class="no" aria-hidden="true">11<\/span><span class="gutter-add"/);
    expect(html).toMatch(/<div class="split-side new"><div class="line add[^"]*" data-id="4"[^>]*><span class="sr-only">[^<]*<\/span><span class="no" aria-hidden="true">11<\/span><span class="gutter-add"/);
    // An unchanged line's left copy is not read twice.
    expect(html).toContain('<div class="split-side old" aria-hidden="true"><div class="line " data-id="1"');
  });

  it("puts notes under a line's anchor side — a removed line's on the left, an unchanged line's once, on the right", () => {
    const extra = (line: DiffLine) => (line.kind === "hunkHeader" ? null : createElement("div", { className: "note-bubble" }, `note-${line.id}`));
    const html = render({ diff, forceLayout: "split", extra });
    expect((html.match(/note-1</g) ?? []).length).toBe(1);
    expect(html).toMatch(/<div class="split-side old">(?:(?!split-side new).)*note-2</);
    expect(html).toMatch(/<div class="split-side new">(?:(?!split-row).)*note-4</);
    expect(html).toMatch(/<div class="split-side new">(?:(?!split-row).)*note-1</);
  });

  it("offers the toggle in the tools row — while the pane is too narrow Split stays a choice with the reason (sweep 3.2)", () => {
    const narrow = render({ diff });
    expect(narrow).toMatch(/data-testid="Diff layout"/);
    expect(narrow).toContain("Too narrow for split — widen the pane or hide the sidebar");
    expect(narrow).toMatch(/<button[^>]*aria-checked="true"[^>]*data-testid="Diff layout unified"/);
    expect(narrow).not.toContain('disabled=""');
    expect(narrow).toMatch(/<button[^>]*title="Too narrow for split[^"]*"[^>]*data-testid="Diff layout split"/);
    // Split not chosen: no reason on the row (only on the button)
    expect(narrow).not.toContain('data-testid="Split too narrow"');
    // Split chosen, too narrow: unified with the reason on the row (server rendering reads the store's initial state)
    const initial = useDiffPrefs.getInitialState();
    const before = initial.layout;
    initial.layout = "split";
    try {
      const waiting = render({ diff });
      expect(waiting).toContain('data-testid="Split too narrow">Too narrow for split — showing unified');
      expect(waiting).toMatch(/<button[^>]*aria-checked="true"[^>]*data-testid="Diff layout unified"/);
    } finally {
      initial.layout = before;
    }
    const wide = render({ diff, forceLayout: "split" });
    expect(wide).toMatch(/<button[^>]*aria-checked="true"[^>]*data-testid="Diff layout split"/);
  });
});

// MARK: guide — §79.7 / §80: rows above and under lines, the file's rows on top, the risk mark in the gutter
describe("rows around the lines (§79.7, §80)", () => {
  const diff: FileDiff = {
    oldPath: "a.py",
    newPath: "a.py",
    isBinary: false,
    hunks: [
      {
        id: 0,
        header: "@@ -10,3 +10,3 @@",
        lines: [
          { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -10,3 +10,3 @@" },
          { id: 1, kind: "context", oldNo: 10, newNo: 10, text: "keep" },
          { id: 2, kind: "del", oldNo: 11, newNo: null, text: "gone" },
          { id: 3, kind: "add", oldNo: null, newNo: 11, text: "came" },
          { id: 4, kind: "context", oldNo: 12, newNo: 12, text: "tail" },
        ],
      },
    ],
  };
  const row = (text: string) => createElement("div", { className: "probe" }, text);
  const order = (html: string) => [...html.matchAll(/data-id="(\d+)"|class="probe">([^<]+)</g)].map((m) => m[1] ?? m[2]);

  it("draws a row above a shown line and gives the shown lines in order, each hunk from its header", () => {
    let seen: number[] = [];
    const above = (shown: readonly DiffLine[]) => {
      seen = shown.map((l) => l.id);
      return new Map([[2, row("guide")]]);
    };
    expect(order(render({ diff, above }))).toEqual(["0", "1", "guide", "2", "3", "4"]);
    expect(seen).toEqual([0, 1, 2, 3, 4]);
    // split: the row is full width, before the removed line's row
    const split = render({ diff, above, forceLayout: "split" });
    expect(split).toMatch(/class="probe">guide<\/div><div class="split-row">/);
  });

  it("split: a row above the second added line of a change sits before its pair — the second removed line stays beside it", () => {
    const two: FileDiff = {
      ...diff,
      hunks: [
        {
          id: 0,
          header: "@@ -10,2 +10,2 @@",
          lines: [
            { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -10,2 +10,2 @@" },
            { id: 1, kind: "del", oldNo: 10, newNo: null, text: "old1" },
            { id: 2, kind: "del", oldNo: 11, newNo: null, text: "old2" },
            { id: 3, kind: "add", oldNo: null, newNo: 10, text: "new1" },
            { id: 4, kind: "add", oldNo: null, newNo: 11, text: "new2" },
          ],
        },
      ],
    };
    const split = render({ diff: two, above: () => new Map([[4, row("second block")]]), forceLayout: "split" });
    // pairs: old1|new1, then the row, then old2|new2 (not old2|_ and _|new2)
    expect(order(split)).toEqual(["0", "1", "3", "second block", "2", "4"]);
    expect((split.match(/class="split-pad"/g) ?? []).length).toBe(0);
  });

  it("draws a row under a line — under the whole split row, on the anchor side only — and under a hunk header", () => {
    const below = (line: DiffLine) => (line.kind === "context" && line.id !== 4 ? null : row(`under-${line.id}`));
    expect(order(render({ diff, below }))).toEqual(["0", "under-0", "1", "2", "under-2", "3", "under-3", "4", "under-4"]);
    const split = render({ diff, below, forceLayout: "split" });
    expect((split.match(/under-4</g) ?? []).length).toBe(1);
    // not inside a side: right after the split row closes (its two sides and the row)
    expect(split).toContain('</span></div></div></div><div class="probe">under-2</div><div class="probe">under-3</div><div class="split-row">');
    expect(order(split)).toEqual(["0", "under-0", "1", "1", "2", "3", "under-2", "under-3", "4", "4", "under-4"]);
  });

  it("puts the file's rows on top, and a ▲ with the risk's text on a marked line", () => {
    const html = render({ diff, top: row("file card"), lineMarks: new Map([["new:11", "may return null"]]) });
    expect(order(html)[0]).toBe("file card");
    expect(html).toMatch(/<div class="line add guide-risk-line" data-id="3"[^>]*><span class="sr-only">[^<]*<\/span><span class="guide-line-mark" title="may return null" aria-label="Risk: may return null"/);
    expect((html.match(/guide-line-mark/g) ?? []).length).toBe(1);
  });
});
