/**
 * §81.4: Next / Previous Change on Windows — the Mac's blocks (Core DiffChangeNavigationTests), the rows of a DOM diff
 * (UnifiedDiff's `.unified-rows`), and a file entered past the ends of the one before it landing once its rows show.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  blockStarts,
  changeEntry,
  changeNavigators,
  changeRowOf,
  changeRowsShown,
  changeTarget,
  domChangeNavigator,
  landOnChange,
  neighbourOf,
  registerChangeNavigator,
  type ChangeNavigator,
  type ChangeRow,
  type RowElement,
} from "./changeNav";

const rows = (shape: string): ChangeRow[] => [...shape].map((c, i) => ({ key: `r${i}`, isChange: c === "x" }));

describe("change blocks (the Mac's DiffChangeNavigation)", () => {
  it("a block is a run of changed rows; another row between two runs makes two", () => {
    expect(blockStarts(rows("..xx.x..xxx"))).toEqual([2, 5, 8]);
    expect(blockStarts(rows("xx"))).toEqual([0]);
    expect(blockStarts(rows("...."))).toEqual([]);
  });

  it("next / previous from the block last gone to; none past the ends", () => {
    const r = rows("..xx.x..xxx");
    expect(changeTarget("next", "r2", r)).toBe("r5");
    expect(changeTarget("next", "r5", r)).toBe("r8");
    expect(changeTarget("next", "r8", r)).toBeNull();
    expect(changeTarget("previous", "r8", r)).toBe("r5");
    expect(changeTarget("previous", "r2", r)).toBeNull();
  });

  it("no cursor (or one of another diff) stands before the first row: next is the first block, no previous", () => {
    const r = rows("..xx.x");
    expect(changeTarget("next", null, r)).toBe("r2");
    expect(changeTarget("next", "gone", r)).toBe("r2");
    expect(changeTarget("previous", null, r)).toBeNull();
  });

  it("a file is entered at its first block from the one before, at its last from the one after", () => {
    expect(changeEntry("next", rows(".x..xx."))).toBe("r1");
    expect(changeEntry("previous", rows(".x..xx."))).toBe("r4");
    expect(changeEntry("next", rows("..."))).toBeNull();
  });

  it("the file after / before in the list's order — no wrap; one not in the list starts at its end", () => {
    const ids = ["a", "b", "c"];
    expect(neighbourOf("next", "a", ids)).toBe("b");
    expect(neighbourOf("previous", "b", ids)).toBe("a");
    expect(neighbourOf("next", "c", ids)).toBeNull();
    expect(neighbourOf("previous", "a", ids)).toBeNull();
    expect(neighbourOf("next", "x", ids)).toBe("a");
    expect(neighbourOf("previous", null, ids)).toBe("c");
  });
});

/** A DOM-like row: its classes, attributes and the lines inside (a split row's two sides). */
type Fake = RowElement & { classes: Set<string>; attrs: Record<string, string>; inner: Fake[]; scrolled: number; scrollIntoView(): void; classList: RowElement["classList"] & { add(c: string): void; remove(c: string): void }; querySelectorAll(sel: string): Fake[] };
function fake(classes: string, attrs: Record<string, string> = {}, inner: Fake[] = []): Fake {
  const set = new Set(classes.split(" ").filter(Boolean));
  const matches = (sel: string, f: Fake) =>
    sel.split(",").some((one) => {
      const s = one.trim();
      if (s === ".line[data-id]") return f.classes.has("line") && "data-id" in f.attrs;
      if (s === ".line.add") return f.classes.has("line") && f.classes.has("add");
      if (s === ".line.del") return f.classes.has("line") && f.classes.has("del");
      return false;
    });
  const el: Fake = {
    classes: set,
    attrs,
    inner,
    scrolled: 0,
    classList: { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => void set.delete(c) },
    getAttribute: (n) => attrs[n] ?? null,
    querySelector: (sel) => inner.find((f) => matches(sel, f)) ?? null,
    querySelectorAll: (sel) => inner.filter((f) => matches(sel, f)),
    scrollIntoView() {
      el.scrolled++;
    },
  };
  return el;
}
const line = (id: number, kind = "") => fake(`line ${kind}`, { "data-id": String(id) });

describe("the rows of a DOM diff", () => {
  it("code lines, split rows, folds and expanders are rows; what sits under a row is not", () => {
    expect(changeRowOf(line(3, "add"))).toEqual({ key: "line 3", isChange: true });
    expect(changeRowOf(line(4))).toEqual({ key: "line 4", isChange: false });
    expect(changeRowOf(fake("line hunk"))).toEqual({ key: "line ", isChange: false });
    expect(changeRowOf(fake("split-row", {}, [line(7, "del"), line(8, "add")]))).toEqual({ key: "split 7", isChange: true });
    expect(changeRowOf(fake("split-row", {}, [line(9), line(9)]))).toEqual({ key: "split 9", isChange: false });
    expect(changeRowOf(fake("diff-fold", { "data-testid": "Large fold 2" }))).toEqual({ key: "fold Large fold 2", isChange: true });
    expect(changeRowOf(fake("diff-fold", { "data-testid": "Generated fold" }))).toEqual({ key: "fold Generated fold", isChange: true });
    // §81.2: a folded mechanical hunk (only imports / only whitespace) is skipped by a reader — no change to stop at
    expect(changeRowOf(fake("diff-fold mechanical", { "data-testid": "Mechanical fold 2" }))).toEqual({ key: "fold Mechanical fold 2", isChange: false });
    expect(changeRowOf(fake("diff-expander", { "data-testid": "Expand context 1" }))).toEqual({ key: "gap Expand context 1", isChange: false });
    expect(changeRowOf(fake("note-bubble"))).toBeNull();
  });

  it("a navigator steps its blocks, remembers the last per file, and enters at the first / last", () => {
    (globalThis as unknown as { window: unknown }).window = { setTimeout: () => 0 };
    const els = [line(0), line(1, "del"), line(2, "add"), fake("note-bubble"), line(3, "add"), line(4), line(5, "add")];
    const list = { children: els } as unknown as Element;
    let path = "src/A.kt";
    const nav = domChangeNavigator(() => path, () => null, () => list);
    expect(nav.step("previous")).toBe(false);
    expect(nav.step("next")).toBe(true);
    expect(els[1]!.scrolled).toBe(1);
    expect(els[1]!.classes.has("rg-nav-target")).toBe(true);
    // the note under a line is no row: lines 1–3 are one block
    expect(nav.step("next")).toBe(true);
    expect(els[6]!.scrolled).toBe(1);
    expect(nav.step("next")).toBe(false);
    expect(nav.step("previous")).toBe(true);
    expect(els[1]!.scrolled).toBe(2);
    // another file: the cursor is none again
    path = "src/B.kt";
    expect(nav.step("previous")).toBe(false);
    expect(nav.enter("previous")).toBe(true);
    expect(els[6]!.scrolled).toBe(2);
  });

  it("§81.2: a folded mechanical hunk is no stop — Next Change goes from the file's start to the first real change; opened, its lines are", () => {
    (globalThis as unknown as { window: unknown }).window = { setTimeout: () => 0 };
    const imports = fake("diff-fold mechanical", { "data-testid": "Mechanical fold 0" });
    const els = [fake("line hunk", { "data-id": "0" }), imports, fake("line hunk", { "data-id": "4" }), line(5, "del"), line(6, "add"), line(7), fake("diff-fold", { "data-testid": "Large fold 1" })];
    const nav = domChangeNavigator(() => "src/A.kt", () => null, () => ({ children: els }) as unknown as Element);
    expect(nav.enter("next")).toBe(true);
    expect(imports.scrolled).toBe(0);
    expect(els[3]!.scrolled).toBe(1);
    // a large diff's fold holds changes: a stop
    expect(nav.step("next")).toBe(true);
    expect(els[6]!.scrolled).toBe(1);
    expect(nav.step("previous")).toBe(true);
    expect(nav.step("previous")).toBe(false);
    expect(imports.scrolled).toBe(0);
    // opened, the hunk's lines are drawn instead of the fold: changes as any
    const opened = [fake("line hunk", { "data-id": "0" }), line(1, "add"), fake("line hunk", { "data-id": "4" }), line(5, "del")];
    const nav2 = domChangeNavigator(() => "src/A.kt", () => null, () => ({ children: opened }) as unknown as Element);
    expect(nav2.enter("next")).toBe(true);
    expect(opened[1]!.scrolled).toBe(1);
  });
});

describe("a file entered past the ends of the one before it", () => {
  const navigator = (path: string, entered: string[], ready = true): ChangeNavigator => ({ path: () => path, root: () => null, step: () => false, enter: (dir) => (entered.push(`${path} ${dir}`), ready) });
  const offs: (() => void)[] = [];
  afterEach(() => {
    while (offs.length) offs.pop()!();
  });

  it("lands on its block when its view registers or its rows change, once", () => {
    const entered: string[] = [];
    const t0 = Date.now();
    landOnChange("src/B.kt", "previous", t0);
    offs.push(registerChangeNavigator(navigator("src/A.kt", entered)));
    expect(entered).toEqual([]);
    offs.push(registerChangeNavigator(navigator("src/B.kt", entered, false))); // its rows are not there yet
    expect(entered).toEqual(["src/B.kt previous"]);
    const ready = navigator("src/B.kt", entered);
    changeRowsShown(ready, t0 + 500);
    expect(entered).toEqual(["src/B.kt previous", "src/B.kt previous"]);
    changeRowsShown(ready, t0 + 600);
    expect(entered).toHaveLength(2);
    expect(changeNavigators()).toHaveLength(2);
  });

  it("a diff that never comes drops the landing", () => {
    const entered: string[] = [];
    landOnChange("src/C.kt", "next", 0);
    changeRowsShown(navigator("src/C.kt", entered), 60_000);
    changeRowsShown(navigator("src/C.kt", entered), 60_001);
    expect(entered).toEqual([]);
  });
});
