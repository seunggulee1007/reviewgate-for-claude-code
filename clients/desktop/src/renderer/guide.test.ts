// §79.7 / §80.2 the guide's shared rules — the same vectors as Core (a file's status, the row placement, the known-language
// rule, the detail cache, the card placement), in English.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GuideBlock, GuideFile, GuideFileHead, GuideRun, GuideState, SideAnchor, SideThread } from "@reviewgate/engine";
import {
  blockLine,
  freshGuideFile,
  guideFileStatus,
  guideLanguageOfPath,
  guidePrefsOf,
  guideRunError,
  isUnwrittenGuide,
  knownGuideLanguage,
  inlineThreads,
  overviewParts,
  placeCards,
  placeGuideRows,
  guideBusy,
  rewriteGuideBlocker,
  riskLines,
  shownBlocks,
  shownHead,
  unwrittenGuideFiles,
  writeGuideBlocker,
  type PlacedLine,
} from "./guide";

const run = (over: Partial<GuideRun> = {}): GuideRun => ({ guideId: "gd-00000001", status: "running", trigger: "auto", paths: [], endTree: "B1", startedAt: "2026-12-07T00:00:00Z", ...over });
const head = (path: string, over: Partial<GuideFileHead> = {}): GuideFileHead => ({ path, blob: "b1", level: "check", summary: "s", blockCount: 1, riskCount: 0, syntaxCount: 0, guideId: "gd-00000001", ...over });
const state = (over: Partial<GuideState> = {}): GuideState => ({ run: null, queued: [], missing: [], overview: [], order: [], files: [], ...over });

describe("a file's guide status (§79.7)", () => {
  it("writing: the run runs, the file is in its paths or queued and has no guide from this run", () => {
    expect(guideFileStatus("a.py", state({ run: run({ paths: ["a.py"] }), missing: ["a.py"] }), "B1")).toBe("writing");
    expect(guideFileStatus("b.py", state({ run: run({ paths: ["a.py"] }), queued: ["b.py"], missing: ["b.py"] }), "B1")).toBe("writing");
    // rewritten: an older run's guide does not count
    expect(guideFileStatus("a.py", state({ run: run({ paths: ["a.py"] }), files: [head("a.py", { guideId: "gd-00000000" })] }), "B1")).toBe("writing");
    // written by this run
    expect(guideFileStatus("a.py", state({ run: run({ paths: ["a.py"] }), files: [head("a.py")] }), "B1")).toBeNull();
    // not this run's file
    expect(guideFileStatus("c.py", state({ run: run({ paths: ["a.py"] }), missing: ["c.py"] }), "B1")).toBeNull();
  });

  it("failed: not writing, missing, in the latest run's paths, and that run described this B", () => {
    for (const status of ["done", "failed", "cancelled"] as const) {
      expect(guideFileStatus("a.py", state({ run: run({ status, paths: ["a.py"] }), missing: ["a.py"] }), "B1")).toBe("failed");
    }
    // superseded by a newer B
    expect(guideFileStatus("a.py", state({ run: run({ status: "failed", error: "superseded", paths: ["a.py"] }), missing: ["a.py"] }), "B2")).toBeNull();
    // missing but never in a run: nothing (the header's ⋯ offers "해설 쓰기")
    expect(guideFileStatus("a.py", state({ run: run({ status: "done", paths: ["b.py"] }), missing: ["a.py"] }), "B1")).toBeNull();
    // written
    expect(guideFileStatus("a.py", state({ run: run({ status: "done", paths: ["a.py"] }), files: [head("a.py")] }), "B1")).toBeNull();
  });

  it("none without a run or an engine before the guide", () => {
    expect(guideFileStatus("a.py", state({ missing: ["a.py"] }), "B1")).toBeNull();
    expect(guideFileStatus("a.py", null, "B1")).toBeNull();
    expect(guideFileStatus("a.py", undefined, "B1")).toBeNull();
  });

  it("failed when the run ended stale — it described an older B, its files are still to write", () => {
    expect(guideFileStatus("a.py", state({ run: run({ status: "failed", error: "stale", endTree: "B0", paths: ["a.py"] }), missing: ["a.py"] }), "B1")).toBe("failed");
    // …but only beside a review (no B: none, as on the Mac).
    expect(guideFileStatus("a.py", state({ run: run({ status: "failed", error: "stale", endTree: "B0", paths: ["a.py"] }), missing: ["a.py"] }), null)).toBeNull();
    expect(guideRunError("stale")).toBe("The files changed while it was writing");
    expect(guideRunError("superseded")).toBe("A newer change came in while it was writing");
    expect(guideRunError("spawn claude ENOENT")).toBe("spawn claude ENOENT");
    expect(guideRunError(undefined)).toBeNull();
  });
});

// 0.6.8: a review restored after a restart got no automatic guide and nothing on screen said so (Core
// `GuideStoreTests.filesWithoutAGuideAreSaidWhileNoRunIsLive`, the same vectors).
describe("files without a guide, said while no run is live (§79.7)", () => {
  const both = ["svc.java", "a.py"];
  it("names them all with no run, nothing while one runs, the rest beside a failed one", () => {
    const restored = state({ missing: both });
    expect(unwrittenGuideFiles(restored)).toEqual(both);
    expect(both.map((p) => isUnwrittenGuide(p, restored, "B1"))).toEqual([true, true]);
    const live = state({ run: run({ paths: ["svc.java"] }), missing: both });
    expect(unwrittenGuideFiles(live)).toEqual([]);
    expect(both.map((p) => isUnwrittenGuide(p, live, "B1"))).toEqual([false, false]);
    const failed = state({ run: run({ status: "failed", error: "no_guide", paths: ["svc.java"] }), missing: both });
    expect(unwrittenGuideFiles(failed)).toEqual(both);
    expect(both.map((p) => isUnwrittenGuide(p, failed, "B1"))).toEqual([false, true]);
    const written = state({ run: run({ status: "done", paths: both }), files: both.map((p) => head(p)) });
    expect(unwrittenGuideFiles(written)).toEqual([]);
    expect(unwrittenGuideFiles(null)).toEqual([]);
  });

  it("nothing while a start is on its way — the engine's starting, or this window's guide_start in flight (§79.2)", () => {
    const starting = state({ missing: both, starting: true });
    expect(guideBusy(starting)).toBe(true);
    expect(unwrittenGuideFiles(starting)).toEqual([]);
    expect(both.map((p) => isUnwrittenGuide(p, starting, "B1"))).toEqual([false, false]);
    const restored = state({ missing: both });
    expect(guideBusy(restored)).toBe(false);
    expect(guideBusy(restored, true)).toBe(true);
    expect(unwrittenGuideFiles(restored, true)).toEqual([]);
    expect(isUnwrittenGuide("a.py", restored, "B1", true)).toBe(false);
  });
});

describe("the block rows' placement (§79.7)", () => {
  // @@ -10,4 +10,5 @@ — ctx 10 · del 11 · del 12 · add 11 · add 12 · ctx 13 ; @@ -30 +31 @@ — del 30 · add 31
  const hunks: PlacedLine[] = [
    { id: 0, kind: "hunkHeader", newNo: null },
    { id: 1, kind: "context", newNo: 10 },
    { id: 2, kind: "del", newNo: null },
    { id: 3, kind: "del", newNo: null },
    { id: 4, kind: "add", newNo: 11 },
    { id: 5, kind: "add", newNo: 12 },
    { id: 6, kind: "context", newNo: 13 },
    { id: 7, kind: "hunkHeader", newNo: null },
    { id: 8, kind: "del", newNo: null },
    { id: 9, kind: "add", newNo: 31 },
  ];
  const block = (start: number, end: number): GuideBlock => ({ start, end, level: "check", does: `${start}-${end}` });
  const at = (shown: PlacedLine[], blocks: GuideBlock[]) => Object.fromEntries([...placeGuideRows(shown, blocks)].map(([id, rows]) => [id, rows.map((r) => `${r.block.start}-${r.block.end}`)]));

  it("goes above the first shown added or context line in the range, moved up above the removed lines right before it", () => {
    expect(at(hunks, [block(10, 10), block(11, 12), block(13, 13), block(31, 31)])).toEqual({ 1: ["10-10"], 2: ["11-12"], 6: ["13-13"], 8: ["31-31"] });
  });

  it("a range starting before the shown lines takes the first one inside it; never across a hunk header", () => {
    expect(at(hunks, [block(5, 10)])).toEqual({ 1: ["5-10"] });
    expect(at(hunks, [block(20, 31)])).toEqual({ 8: ["20-31"] });
  });

  it("nothing shown in the range (a fold, outside the diff): no row", () => {
    expect(at(hunks.slice(0, 4), [block(11, 12)])).toEqual({});
    expect(at(hunks, [block(40, 45)])).toEqual({});
    expect(at([], [block(10, 10)])).toEqual({});
  });

  it("a context line after removed lines moves up too", () => {
    const shown: PlacedLine[] = [
      { id: 0, kind: "hunkHeader", newNo: null },
      { id: 1, kind: "del", newNo: null },
      { id: 2, kind: "context", newNo: 4 },
    ];
    expect(at(shown, [block(4, 6)])).toEqual({ 1: ["4-6"] });
  });

  // The same vectors as Core's GuidePlacementTests ("aNote…"): @@ · 10 · −11 · +11 · +12 · −12 · 13 · (gap) · @@ · 20
  const noted: PlacedLine[] = [
    { id: 0, kind: "hunkHeader", newNo: null },
    { id: 1, kind: "context", newNo: 10 },
    { id: 2, kind: "del", newNo: null },
    { id: 3, kind: "add", newNo: 11 },
    { id: 4, kind: "add", newNo: 12 },
    { id: 5, kind: "del", newNo: null },
    { id: 6, kind: "context", newNo: 13 },
    { id: 7, kind: "hunkHeader", newNo: null },
    { id: 8, kind: "context", newNo: 20 },
  ];
  const rowsAt = (shown: PlacedLine[], blocks: GuideBlock[]) => Object.fromEntries(placeGuideRows(shown, blocks));

  it("a note naming another shown line of its block goes right above that line; the rest stay in the block's row", () => {
    const block: GuideBlock = {
      start: 10,
      end: 20,
      level: "risk",
      does: "computes the cart total",
      risks: [{ line: 10, text: "r10" }, { text: "whole" }, { line: 12, text: "r12" }],
      syntax: [
        { line: 11, term: "with", text: "s11" },
        { line: 12, term: "yield", text: "s12" },
        { line: 13, term: "lambda", text: "s13" },
        { line: 16, term: "*args", text: "s16" },
        { line: 20, term: "@property", text: "s20" },
      ],
    };
    expect(rowsAt(noted, [block])).toEqual({
      // The block's row: its own line's note, the one about the block, the one on a folded line.
      1: [{ block, risks: [{ line: 10, text: "r10" }, { text: "whole" }], syntax: [{ line: 16, term: "*args", text: "s16" }] }],
      2: [{ block, line: 11, risks: [], syntax: [{ line: 11, term: "with", text: "s11" }] }], // above −11
      4: [{ block, line: 12, risks: [{ line: 12, text: "r12" }], syntax: [{ line: 12, term: "yield", text: "s12" }] }], // after an added line: no move
      5: [{ block, line: 13, risks: [], syntax: [{ line: 13, term: "lambda", text: "s13" }] }], // above −12
      8: [{ block, line: 20, risks: [], syntax: [{ line: 20, term: "@property", text: "s20" }] }], // never above the header
    });
  });

  it("a note on the block row's line or a folded line stays; a revealed line takes it; notes without lines stay", () => {
    // 5–9 not in the diff: the block's row is at 10, so 10's note stays; 7 is not shown; 16 shows once its gap opens.
    const block: GuideBlock = { start: 5, end: 16, level: "check", syntax: [{ line: 7, term: "a", text: "7" }, { line: 10, term: "b", text: "10" }, { line: 16, term: "c", text: "16" }] };
    expect(rowsAt(noted, [block])).toEqual({ 1: [{ block, risks: [], syntax: block.syntax }] });
    const opened = [...noted.slice(0, 7), { id: -16, kind: "context" as const, newNo: 16 }, ...noted.slice(7)];
    expect(rowsAt(opened, [block])).toEqual({
      1: [{ block, risks: [], syntax: [{ line: 7, term: "a", text: "7" }, { line: 10, term: "b", text: "10" }] }],
      [-16]: [{ block, line: 16, risks: [], syntax: [{ line: 16, term: "c", text: "16" }] }],
    });
    const plain: GuideBlock = { start: 10, end: 13, level: "routine", risks: [{ text: "r" }], syntax: [{ term: "t", text: "x" }] };
    expect(rowsAt(noted, [plain])).toEqual({ 1: [{ block: plain, risks: plain.risks, syntax: plain.syntax }] });
  });

  it("marks each risk line in the gutter with its texts", () => {
    const marks = riskLines([
      { start: 1, end: 9, level: "risk", risks: [{ line: 3, text: "null" }, { text: "whole" }, { line: 3, text: "race" }] },
      { start: 10, end: 12, level: "check", risks: [{ line: 11, text: "slow" }] },
    ]);
    expect([...marks]).toEqual([
      [3, "null\nrace"],
      [11, "slow"],
    ]);
  });
});

describe("known languages, at once (§79.7)", () => {
  const file: GuideFile = {
    ...head("a.py", { language: "python", syntaxCount: 1, riskCount: 1 }),
    blocks: [
      { start: 1, end: 3, level: "routine", does: "imports" },
      { start: 5, end: 9, level: "risk", does: "retries", risks: [{ line: 6, text: "no backoff" }], syntax: [{ term: "with", text: "a context manager" }] },
    ],
  };

  it("a language the user does not know shows everything", () => {
    const prefs = guidePrefsOf({ guideKnownLanguages: ["java"] });
    expect(shownHead(file, prefs)).toBe(file);
    expect(shownBlocks(file, prefs)).toEqual(file.blocks);
  });

  it("a known language: summary, level and risks only (no does, no syntax, no block without a risk)", () => {
    const prefs = guidePrefsOf({ guideKnownLanguages: ["python"] });
    expect(shownHead(file, prefs)).toBe(file);
    const blocks = shownBlocks(file, prefs);
    expect(blocks).toEqual([{ start: 5, end: 9, level: "risk", risks: [{ line: 6, text: "no backoff" }] }]);
    expect(blockLine(blocks[0]!)).toBe("no backoff");
  });

  it("a known language with 해설 안 함: no guide at all; a file without a language is never known", () => {
    const off = guidePrefsOf({ guideKnownLanguages: ["python"], guideKnownDetail: "off" });
    expect(shownHead(file, off)).toBeNull();
    expect(shownBlocks(file, off)).toEqual([]);
    const plain: GuideFile = { ...file, language: undefined } as GuideFile;
    delete (plain as { language?: string }).language;
    expect(shownHead(plain, off)).toBe(plain);
  });

  it("unknown ids and details read as none and risks", () => {
    expect(guidePrefsOf({ guideKnownLanguages: ["klingon", "go"], guideKnownDetail: "all" })).toEqual({ known: ["go"], detail: "risks" });
    expect(guidePrefsOf(null)).toEqual({ known: [], detail: "risks" });
  });
});

describe("a known language, named by the guide or the extension (§79.6, §79.7)", () => {
  it("as the engine's guideLanguageOf, and only while known", () => {
    expect(guideLanguageOfPath("tools/sync.py")?.id).toBe("python");
    expect(guideLanguageOfPath("web/App.TSX")?.id).toBe("typescript");
    expect(guideLanguageOfPath("build.gradle")?.id).toBe("groovy");
    expect([".py", "Makefile", "notes.", "a.b/README"].map(guideLanguageOfPath)).toEqual([null, null, null, null]);
    const prefs = guidePrefsOf({ guideKnownLanguages: ["java", "python"] });
    expect(knownGuideLanguage("svc.java", { language: "java" }, prefs)?.name).toBe("Java");
    expect(knownGuideLanguage("tools/sync.py", null, prefs)?.name).toBe("Python"); // "해설 안 함": no guide, its extension
    expect(knownGuideLanguage("tools/sync.py", null, guidePrefsOf({ guideKnownLanguages: ["java"] }))).toBeNull();
    expect(knownGuideLanguage("README", null, prefs)).toBeNull();
  });
});

describe("the detail cache (§79.7)", () => {
  const file: GuideFile = { ...head("a.py"), blocks: [] };
  it("serves a file while the state lists it with the same blob and run", () => {
    expect(freshGuideFile({ "a.py": file }, state({ files: [head("a.py")] }), "a.py")).toBe(file);
    expect(freshGuideFile({ "a.py": file }, state({ files: [head("a.py", { blob: "b2" })] }), "a.py")).toBeNull();
    expect(freshGuideFile({ "a.py": file }, state({ files: [head("a.py", { guideId: "gd-00000002" })] }), "a.py")).toBeNull();
    expect(freshGuideFile({ "a.py": file }, state(), "a.py")).toBeNull();
    expect(freshGuideFile({}, state({ files: [head("a.py")] }), "a.py")).toBeNull();
  });
});

describe("해설 쓰기 and 해설 다시 쓰기, off with their reasons (§79.7)", () => {
  it("says why", () => {
    expect(writeGuideBlocker({ reviewEndTree: "B1" }, 2)).toBe("Update ReviewGate to write a guide");
    expect(writeGuideBlocker({ reviewEndTree: null, guide: state() }, 0)).toBe("There are no files to review");
    expect(writeGuideBlocker({ reviewEndTree: "B1", guide: state({ run: run(), missing: ["a.py"] }) }, 2)).toBe("The guide is being written");
    expect(writeGuideBlocker({ reviewEndTree: "B1", guide: state() }, 2)).toBe("Every file has a guide");
    expect(writeGuideBlocker({ reviewEndTree: "B1", guide: state({ missing: ["a.py"] }) }, 2)).toBeNull();
    expect(rewriteGuideBlocker({ guide: state({ run: run() }) })).toBe("The guide is being written");
    expect(rewriteGuideBlocker({ guide: state({ run: run({ status: "done" }) }) })).toBeNull();
    // A start on its way counts as a run (no second click's guide_running toast): the engine's, or this window's.
    expect(writeGuideBlocker({ reviewEndTree: "B1", guide: state({ missing: ["a.py"], starting: true }) }, 2)).toBe("The guide is being written");
    expect(writeGuideBlocker({ reviewEndTree: "B1", guide: state({ missing: ["a.py"] }) }, 2, true)).toBe("The guide is being written");
    expect(rewriteGuideBlocker({ guide: state({ starting: true }) })).toBe("The guide is being written");
    expect(rewriteGuideBlocker({ guide: state() }, true)).toBe("The guide is being written");
  });
});

describe("the overview's file names (§81.3)", () => {
  // The vectors the Mac's ReviewLinksTests reads too: one rule on both clients.
  const fixture = JSON.parse(readFileSync(new URL("../../../../engine/test/fixtures/overviewLinks.json", import.meta.url), "utf8")) as {
    paths: string[];
    cases: { line: string; parts: { text: string; path?: string }[] }[];
  };

  it("cuts each line of the shared vectors into its text and names, the text whole", () => {
    expect(fixture.cases.length).toBeGreaterThan(10);
    for (const c of fixture.cases) {
      expect(overviewParts(c.line, fixture.paths), c.line).toEqual(c.parts);
      expect(c.parts.map((p) => p.text).join("")).toBe(c.line);
    }
  });
});

describe("inline answer cards (§80.2)", () => {
  let n = 0;
  const thread = (anchor: SideAnchor | null, createdAt = `2026-12-07T00:00:0${n}Z`): SideThread => ({
    id: `t${++n}`,
    mainSessionId: "c1",
    anchor,
    createdAt,
    updatedAt: createdAt,
    title: "q",
    messages: [],
    status: "idle",
    error: null,
    sessionId: null,
    fork: null,
    costUSD: 0,
  });
  const diff = { blob: "b2", lines: new Set(["new:12", "old:11"]), hunks: new Set([0, 1]), wholeReview: true };

  it("takes the current chat's threads asked at the code of the shown file, oldest first, minus the hidden", () => {
    const late = thread({ path: "a.py", line: 12, inline: true }, "2026-12-07T00:00:09Z");
    const early = thread({ path: "a.py", hunkId: 0, inline: true }, "2026-12-07T00:00:01Z");
    const panel = thread({ path: "a.py", line: 12 });
    const other = thread({ path: "b.py", inline: true });
    const history = thread({ path: "a.py", inline: true, entryId: "r1" });
    const hidden = thread({ path: "a.py", inline: true });
    expect(inlineThreads([late, early, panel, other, history, hidden], "a.py", { [hidden.id]: true }).map((th) => th.id)).toEqual([early.id, late.id]);
  });

  it("sits under its line on its side, else its hunk's header, else the file header", () => {
    const line = thread({ path: "a.py", line: 12, side: "new", inline: true, blob: "b2" });
    const old = thread({ path: "a.py", line: 11, side: "old", inline: true, blob: "b2" });
    const hunk = thread({ path: "a.py", hunkId: 1, inline: true, blob: "b2" });
    const file = thread({ path: "a.py", inline: true, blob: "b2" });
    const gone = thread({ path: "a.py", line: 99, inline: true, blob: "b2" });
    const noHunk = thread({ path: "a.py", hunkId: 7, inline: true, blob: "b2" });
    const placed = placeCards([line, old, hunk, file, gone, noHunk], diff);
    expect([...placed.lines].map(([k, ths]) => [k, ths.map((th) => th.id)])).toEqual([
      ["new:12", [line.id]],
      ["old:11", [old.id]],
    ]);
    expect([...placed.hunks].map(([k, ths]) => [k, ths.map((th) => th.id)])).toEqual([[1, [hunk.id]]]);
    expect(placed.file.map((th) => th.id)).toEqual([file.id, gone.id, noHunk.id]);
    expect(placed.earlier.size).toBe(0);
  });

  it("asked about an earlier version: folded; under the file header when it was about a hunk", () => {
    const line = thread({ path: "a.py", line: 12, inline: true, blob: "b1" });
    const hunk = thread({ path: "a.py", hunkId: 1, inline: true, blob: "b1" });
    const unknown = thread({ path: "a.py", hunkId: 1, inline: true });
    const placed = placeCards([line, hunk, unknown], diff);
    expect([...placed.earlier]).toEqual([line.id, hunk.id]);
    expect(placed.lines.get("new:12")?.map((th) => th.id)).toEqual([line.id]);
    expect(placed.file.map((th) => th.id)).toEqual([hunk.id]);
    expect(placed.hunks.get(1)?.map((th) => th.id)).toEqual([unknown.id]);
  });

  it("another range than the whole review: old-side lines and hunks go under the file header", () => {
    const old = thread({ path: "a.py", line: 11, side: "old", inline: true, blob: "b2" });
    const hunk = thread({ path: "a.py", hunkId: 1, inline: true, blob: "b2" });
    const line = thread({ path: "a.py", line: 12, inline: true, blob: "b2" });
    const placed = placeCards([old, hunk, line], { ...diff, wholeReview: false });
    expect(placed.file.map((th) => th.id)).toEqual([old.id, hunk.id]);
    expect(placed.lines.get("new:12")?.map((th) => th.id)).toEqual([line.id]);
  });
});
