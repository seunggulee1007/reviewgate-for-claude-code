import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/parse.js";
import type { ChangedFile } from "../src/git/checkpoint.js";
import type { GuideFile } from "../src/protocol.js";
import {
  GUIDE_CLOSED,
  GUIDE_LINE_MAX,
  GUIDE_PATCH_LINES,
  GuideReader,
  emptyGuideStore,
  guideCheckObject,
  guideEligible,
  guideHunkSpans,
  guideHunkTitle,
  guideImportance,
  guideLanguageOf,
  guideNumberedLines,
  guidePath,
  guidePlan,
  guidePrompt,
  guideSettings,
  guideStateOf,
  guideText,
  guideWholeAnswer,
  pruneGuide,
  restoreGuide,
  type GuideCheck,
} from "../src/review/guide.js";

/** docs/PROTOCOL.md §79: the guide (코드 해설) — the side-query seam only, never the real CLI. */

const ndjson = (...lines: unknown[]): string => `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;

const cf = (path: string, o: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  oldPath: null,
  status: "M",
  added: 1,
  deleted: 1,
  isBinary: false,
  tools: ["Edit"],
  toolUseIds: ["t1"],
  state: "pending",
  blob: `b-${path}`,
  ...o,
});

// ---------------------------------------------------------------- pure parts

const JAVA_PATCH = [
  "diff --git a/api/OrderService.java b/api/OrderService.java",
  "--- a/api/OrderService.java",
  "+++ b/api/OrderService.java",
  "@@ -38,4 +38,5 @@ public class OrderService {",
  " public void cancel(Long id) {",
  "-    repo.delete(id);",
  "+    Order o = repo.find(id);",
  "+    o.cancel();",
  " }",
  " ",
  "@@ -60,3 +61,0 @@ class Old",
  "-a",
  "-b",
  "-c",
  "@@ -80,2 +80,3 @@",
  " x",
  "+y",
  " z",
  "",
].join("\n");

describe("§79.6 languages and settings", () => {
  it("a file's language is its extension's (case-insensitive); none without one in the table", () => {
    expect(guideLanguageOf("api/OrderService.JAVA")).toBe("java");
    expect(guideLanguageOf("tools/sync.py")).toBe("python");
    expect(guideLanguageOf("build.gradle")).toBe("groovy");
    expect(guideLanguageOf("web/App.tsx")).toBe("typescript");
    expect(guideLanguageOf("Makefile")).toBeUndefined();
    expect(guideLanguageOf(".env")).toBeUndefined();
    expect(guideLanguageOf("dir.java/file")).toBeUndefined();
    expect(guideLanguageOf("notes.")).toBeUndefined();
  });

  it("settings: auto on, no known language, risks, en by default; unknown ids and values ignored; ko for a ko* UI", () => {
    expect(guideSettings({})).toEqual({ auto: true, known: [], detail: "risks", ui: "en" });
    expect(guideSettings({ guideAuto: false, guideKnownLanguages: ["java", "klingon", "java", 3], guideKnownDetail: "off", uiLanguage: "ko" })).toEqual({ auto: false, known: ["java"], detail: "off", ui: "ko" });
    expect(guideSettings({ guideKnownLanguages: "java", guideKnownDetail: "everything", uiLanguage: "de" })).toEqual({ auto: true, known: [], detail: "risks", ui: "en" });
  });
});

describe("§79.1 which files", () => {
  it("eligible: a pending / changes-requested text file with a B blob — not binary, deleted, generated, whitespace only, mechanical, a pure rename, a stub, nor a known language with detail off", () => {
    const s = { known: ["java" as const], detail: "risks" as const };
    expect(guideEligible(cf("a.ts"), s)).toBe(true);
    expect(guideEligible(cf("a.ts", { state: "changesRequested" }), s)).toBe(true);
    expect(guideEligible(cf("a.ts", { status: "R", oldPath: "b.ts", similarity: 90 }), s)).toBe(true);
    const out: Partial<ChangedFile>[] = [
      { state: "accepted" },
      { state: "rejected" },
      { isBinary: true },
      { status: "D", blob: undefined },
      { generated: "lockfile" },
      { whitespaceOnly: true },
      { mechanical: "import" },
      { status: "R", oldPath: "b.ts", similarity: 100 },
      { uncaptured: true },
      { blob: undefined },
    ];
    for (const o of out) expect(guideEligible(cf("a.ts", o), s), JSON.stringify(o)).toBe(false);
    expect(guideEligible(cf("A.java"), s)).toBe(true);
    expect(guideEligible(cf("A.java"), { known: ["java"], detail: "off" })).toBe(false);
    expect(guideEligible(cf("a.py"), { known: ["java"], detail: "off" })).toBe(true);
  });

  it("importance: riskScore high first, then the list order", () => {
    const files = [cf("a.ts"), cf("src/test/x.ts"), cf(".github/workflows/ci.yml"), cf("b.ts"), cf("db/migrations/1.sql")];
    // sensitive + ci 120, schema 35, 0, 0, test −1.
    expect(guideImportance(files).map((f) => f.path)).toEqual([".github/workflows/ci.yml", "db/migrations/1.sql", "a.ts", "b.ts", "src/test/x.ts"]);
  });

  it("freshness: a changed blob or a file that left the list drops its guide; the others stay (state heads in list order)", () => {
    const store = emptyGuideStore();
    const g = (path: string, blob: string): GuideFile => ({ path, blob, level: "check", summary: `${path} s`, blockCount: 1, riskCount: 0, syntaxCount: 0, guideId: "gd-00000001", blocks: [{ start: 1, end: 1, level: "check", does: "d" }] });
    store.files.set("b.ts", g("b.ts", "b-b.ts"));
    store.files.set("a.ts", g("a.ts", "b-a.ts"));
    store.files.set("gone.ts", g("gone.ts", "b-gone.ts"));
    store.order = ["gone.ts", "b.ts", "a.ts"];
    store.queued = ["gone.ts", "a.ts"];
    const files = [cf("a.ts", { blob: "new" }), cf("b.ts")];
    const st = guideStateOf(store, files, ["a.ts"]);
    expect(st.files.map((f) => f.path)).toEqual(["b.ts"]); // stale never sent, even before the prune
    expect(st.files[0]).not.toHaveProperty("blocks");
    expect(st.order).toEqual(["b.ts", "a.ts"]);
    expect(st.queued).toEqual(["a.ts"]);
    expect(st.missing).toEqual(["a.ts"]);
    expect(pruneGuide(store, files)).toBe(true);
    expect([...store.files.keys()]).toEqual(["b.ts"]);
    expect(pruneGuide(store, files)).toBe(false);
  });
});

describe("§79.3 the numbered patch and the prompt", () => {
  const diff = parseUnifiedDiff(JAVA_PATCH);

  it("context / added lines carry their new number, deleted ones their old number; the hunk line keeps git's context", () => {
    expect(guideNumberedLines(diff)).toEqual([
      "@@ -38,4 +38,5 @@ public class OrderService {",
      " 38| public void cancel(Long id) {",
      "-39|     repo.delete(id);",
      "+39|     Order o = repo.find(id);",
      "+40|     o.cancel();",
      " 41| }",
      " 42| ",
      "@@ -60,3 +61,0 @@ class Old",
      "-60| a",
      "-61| b",
      "-62| c",
      "@@ -80,2 +80,3 @@",
      " 80| x",
      "+81| y",
      " 82| z",
    ]);
    // `+c,0` spans nothing; `+80,3` is 80 … 82.
    expect(guideHunkSpans(diff)).toEqual([{ start: 38, end: 42 }, { start: 80, end: 82 }]);
  });

  it("a §81.1 label replaces git's context; the §81.2 class follows", () => {
    const h = { ...diff.hunks[0]!, label: { name: "cancel", kind: "method" as const, container: "OrderService", line: 38 } };
    expect(guideHunkTitle(h)).toBe("@@ -38,4 +38,5 @@ OrderService › cancel()");
    expect(guideHunkTitle({ ...diff.hunks[2]!, mechanical: "import" })).toBe("@@ -80,2 +80,3 @@ [imports only]");
    expect(guideHunkTitle({ ...h, label: { name: "Order", kind: "class" as const, line: 1, change: "added" as const, more: 2 } })).toBe("@@ -38,4 +38,5 @@ Order (new) (+2 more)");
  });

  it("plan: files in the order given while they fit; one alone over the cap is cut; the rest wait unread", async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `+${i + 1}| x`);
    const sizes: Record<string, number> = { a: 1200, b: 1500, c: 400, huge: 5000, small: 10 };
    const read: string[] = [];
    const r = (f: string) => {
      read.push(f);
      return Promise.resolve(f === "gone" ? null : { lines: lines(sizes[f]!), spans: [{ start: 1, end: sizes[f]! }] });
    };
    const p1 = await guidePlan(["a", "gone", "b", "c", "small"], r);
    expect(p1.take.map((t) => [t.file, t.lines.length, t.truncated])).toEqual([["a", 1200, false], ["b", 1500, false]]);
    expect(p1.rest).toEqual(["c", "small"]);
    expect(read).toEqual(["a", "gone", "b", "c"]);
    const p2 = await guidePlan(["huge", "small"], r);
    expect(p2.take.map((t) => [t.file, t.lines.length, t.truncated])).toEqual([["huge", GUIDE_PATCH_LINES, true]]);
    expect(p2.rest).toEqual(["small"]);
  });

  it("the prompt: who and why, the language, the known languages, every review file (fresh summaries), the numbered patches, the output format", async () => {
    const java = cf("api/OrderService.java", { added: 2, deleted: 1 });
    const py = cf("tools/sync.py", { status: "A", added: 9, deleted: 0 });
    const plan = await guidePlan([java], async () => ({ lines: guideNumberedLines(diff), spans: guideHunkSpans(diff) }));
    const ko = guidePrompt({ settings: { known: ["java", "kotlin"], ui: "ko" }, files: [java, py, cf("db/schema.sql", { state: "accepted" })], guides: new Map([["tools/sync.py", { summary: "캐시를 더했어요." }]]), run: plan.take });
    expect(ko).toContain("[ReviewGate reading guide — read-only]");
    expect(ko).toContain("this turn's reasons only");
    expect(ko).toContain('("add tests" is not a risk)');
    expect(ko).toContain("Never review advice");
    expect(ko).toContain("in Korean, in the polite 해요체");
    expect(ko).toContain("the user reads Java and Kotlin fluently.");
    expect(ko).toContain("- tools/sync.py (added, Python, +9 −0) — guide: 캐시를 더했어요.");
    expect(ko).toMatch(/- db\/schema\.sql \(modified, SQL, \+1 −1, badges: schema(, [a-z]+)*, accepted\)/);
    expect(ko).toContain("### api/OrderService.java (modified, Java, +2 −1)\n@@ -38,4 +38,5 @@ public class OrderService {\n");
    expect(ko).toContain(" 38| public void cancel(Long id) {\n-39|     repo.delete(id);\n+39|     Order o = repo.find(id);");
    expect(ko).toContain('{"type":"overview","lines":["…","…"]}');
    expect(ko).not.toContain("tools/sync.py (added, Python, +9 −0)\n@@"); // not in this run's patches
    const en = guidePrompt({ settings: { known: [], ui: "en" }, files: [py], guides: new Map(), run: [{ file: py, lines: [], spans: [], truncated: true }] });
    expect(en).toContain("in plain English");
    expect(en).toContain("the user has not named languages");
    expect(en).toContain("(no line changed)\n(cut here: the rest of this file's patch is not shown)");
  });
});

describe("§79.5 reading the answer", () => {
  const read = (chunks: string[], fallback = "") => {
    const got: unknown[] = [];
    const r = new GuideReader((o) => {
      got.push(o);
      return o.type !== "bad";
    });
    for (const c of chunks) r.push(c);
    r.end(fallback);
    return { got, valid: r.valid };
  };

  it("streams lines (split anywhere), skips prose / fences / non-JSON, reads arrays, skips a line over 64 KB", () => {
    const big = JSON.stringify({ type: "overview", lines: ["x".repeat(GUIDE_LINE_MAX)] });
    const { got, valid } = read(["Here you go:\n```json\n{\"type\":\"over", "view\",\"lines\":[\"a\"]}\n", "[{\"type\":\"order\",\"paths\":[]},{\"type\":\"bad\"}]\n", `${big}\nnot json {\n{broken\n`, "```\n{\"type\":\"file\",\"path\":\"x\"}"]);
    expect(got).toEqual([{ type: "overview", lines: ["a"] }, { type: "order", paths: [] }, { type: "bad" }, { type: "file", path: "x" }]);
    expect(valid).toBe(3);
  });

  it("no valid line: the whole answer once more — a fenced array, or pretty-printed objects one after another; else nothing", () => {
    const pretty = "Sure.\n```json\n{\n  \"type\": \"overview\",\n  \"lines\": [\"a } b\"]\n}\n{\n  \"path\": \"x.ts\"\n}\n```\n";
    expect(read([pretty]).got).toEqual([{ type: "overview", lines: ["a } b"] }, { path: "x.ts" }]);
    expect(guideWholeAnswer("```\n[\n {\"type\":\"order\",\"paths\":[\"a\"]}\n]\n```")).toEqual([{ type: "order", paths: ["a"] }]);
    // Nothing streamed: the result's text is read instead.
    expect(read([], ndjson({ type: "overview", lines: ["z"] })).got).toEqual([{ type: "overview", lines: ["z"] }]);
    expect(read(["I could not do it."]).valid).toBe(0);
  });
});

describe("§79.5 checking the lines", () => {
  const spans = [{ start: 10, end: 20 }, { start: 40, end: 44 }];
  const ctx = (o: Partial<GuideCheck> = {}): GuideCheck => ({
    guideId: "gd-0000abcd",
    files: new Map([
      ["src/app.py", { blob: "bp", spans, language: "python" as const, known: false }],
      ["src/A.java", { blob: "bj", spans, language: "java" as const, known: true }],
    ]),
    listed: new Set(["src/app.py", "src/A.java", "README.md"]),
    rel: (p) => guidePath(p, "/work/acme"),
    ...o,
  });
  const file = (o: Record<string, unknown>) => guideCheckObject({ type: "file", path: "src/app.py", summary: "s", ...o }, ctx());

  it("text: trimmed, whitespace runs one space, cut at the limit with …", () => {
    expect(guideText("  a \n\t b  ", 10)).toBe("a b");
    expect(guideText("abcdefghij", 10)).toBe("abcdefghij");
    expect(guideText("abcdefghijk", 10)).toBe("abcdefghi…");
    expect(guideText(5, 10)).toBe("");
    const long = file({ summary: "가".repeat(300), blocks: [{ start: 10, does: "d".repeat(500), risks: [{ text: "r".repeat(500) }], syntax: [{ term: "t".repeat(90), text: "x".repeat(900) }] }] });
    if (long?.kind !== "file") throw new Error("file");
    expect(Array.from(long.file.summary)).toHaveLength(200);
    expect(long.file.summary.endsWith("…")).toBe(true);
    const b = long.file.blocks[0]!;
    expect([b.does!.length, b.risks![0]!.text.length, b.syntax![0]!.term.length, b.syntax![0]!.text.length]).toEqual([120, 200, 40, 240]);
  });

  it("type inferred from the fields; unknown types and other files dropped; paths normalised (./, \\, absolute in the repo)", () => {
    expect(guideCheckObject({ lines: ["a"] }, ctx())).toEqual({ kind: "overview", lines: ["a"] });
    expect(guideCheckObject({ text: "a\nb\n\nc\nd" }, ctx())).toEqual({ kind: "overview", lines: ["a", "b", "c"] });
    expect(guideCheckObject({ paths: ["README.md"] }, ctx())).toEqual({ kind: "order", paths: ["README.md"] });
    expect(guideCheckObject({ type: "summary", path: "src/app.py" }, ctx())).toBeNull();
    expect(guideCheckObject({ type: "overview", lines: ["  ", ""] }, ctx())).toBeNull();
    expect(guideCheckObject({ path: "./src/app.py", summary: "s" }, ctx())?.kind).toBe("file");
    expect(guideCheckObject({ path: "src\\app.py", summary: "s" }, ctx())?.kind).toBe("file");
    expect(guidePath("./src/app.py", null)).toBe("src/app.py");
    expect(guideCheckObject({ type: "file", path: "README.md", summary: "s" }, ctx())).toBeNull(); // listed, not this run's
    expect(guideCheckObject({ type: "order", paths: ["src/app.py", "nope", "./src/app.py", "README.md"] }, ctx())).toEqual({ kind: "order", paths: ["src/app.py", "README.md"] });
    expect(guideCheckObject({ type: "order", paths: ["nope"] }, ctx())).toBeNull();
  });

  it("file: summary falls back to the first block's does (neither: dropped); level falls back to the highest block level", () => {
    const f = file({ summary: " ", blocks: [{ start: 12, does: "first" }, { start: 41, end: 42, risks: [{ text: "boom" }] }] });
    if (f?.kind !== "file") throw new Error("file");
    expect(f.file).toMatchObject({ path: "src/app.py", blob: "bp", language: "python", summary: "first", level: "risk", blockCount: 2, riskCount: 1, syntaxCount: 0, guideId: "gd-0000abcd" });
    expect(f.file.known).toBeUndefined();
    expect(file({ summary: "", blocks: [{ start: 12, risks: [{ text: "r" }] }] })).toBeNull();
    expect(file({ level: "CHECK" })).toMatchObject({ file: { level: "check", blocks: [] } });
    expect(file({ level: "severe" })).toMatchObject({ file: { level: "routine" } });
  });

  it("blocks: positive (digit strings too), end defaults / swaps, cut to the overlapping hunks, sorted, overlaps dropped, ≤ 40, each saying something", () => {
    const f = file({
      blocks: [
        { start: "41", end: "43", does: "c" },
        { start: 25, end: 5, does: "cut to 10…20" },
        { start: 30, end: 35, does: "between hunks: dropped" },
        { start: 15, end: 18, does: "inside an earlier block: dropped" },
        { start: 0, does: "zero: dropped" },
        { start: 44, does: "" },
        { start: 44, level: "nope", risks: [{ line: 44, text: "r" }, { line: 9, text: "outside: no line" }, { text: "" }, { text: "3" }, { text: "4" }] },
        { start: 15, end: 41, does: "spans both" },
      ],
    });
    if (f?.kind !== "file") throw new Error("file");
    expect(f.file.blocks).toEqual([
      { start: 10, end: 20, level: "routine", does: "cut to 10…20" },
      { start: 41, end: 43, level: "routine", does: "c" },
      { start: 44, end: 44, level: "risk", risks: [{ line: 44, text: "r" }, { text: "outside: no line" }, { text: "3" }] },
    ]);
    const many = file({ blocks: Array.from({ length: 60 }, (_, i) => ({ start: i < 11 ? 10 + i : 40, does: `b${i}` })) });
    if (many?.kind !== "file") throw new Error("file");
    expect(many.file.blocks.map((b) => b.start)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 40]);
    const wide = file({ blocks: [{ start: 15, end: 41, does: "w" }] });
    if (wide?.kind !== "file") throw new Error("file");
    expect(wide.file.blocks.map((b) => [b.start, b.end])).toEqual([[15, 41]]);
    const capped = guideCheckObject({ type: "file", path: "src/app.py", summary: "s", blocks: Array.from({ length: 50 }, (_, i) => ({ start: i + 1, does: "x" })) }, ctx({ files: new Map([["src/app.py", { blob: "bp", spans: [{ start: 1, end: 100 }], known: false }]]) }));
    if (capped?.kind !== "file") throw new Error("file");
    expect(capped.file.blockCount).toBe(40);
    expect(capped.file.language).toBeUndefined();
  });

  it("known languages: does and syntax removed, blocks without risks dropped, known: true; syntax ≤ 3 elsewhere", () => {
    const j = guideCheckObject({ type: "file", path: "src/A.java", summary: "s", blocks: [{ start: 12, does: "d", syntax: [{ term: "t", text: "x" }] }, { start: 41, does: "d", risks: [{ text: "r" }], syntax: [{ term: "t", text: "x" }] }] }, ctx());
    if (j?.kind !== "file") throw new Error("file");
    expect(j.file).toMatchObject({ known: true, language: "java", blockCount: 1, riskCount: 1, syntaxCount: 0 });
    expect(j.file.blocks).toEqual([{ start: 41, end: 41, level: "risk", risks: [{ text: "r" }] }]);
    const p = file({ blocks: [{ start: 12, syntax: [{ term: "a", text: "1" }, { term: "", text: "2" }, { term: "b", text: "3" }, { term: "c", text: "4" }, { term: "d", text: "5" }] }] });
    if (p?.kind !== "file") throw new Error("file");
    expect(p.file.blocks[0]!.syntax).toEqual([{ term: "a", text: "1" }, { term: "b", text: "3" }, { term: "c", text: "4" }]);
    expect(p.file.syntaxCount).toBe(3);
  });

  it("restore: malformed entries dropped, counts recomputed, a running run has failed (ReviewGate was closed)", () => {
    const store = restoreGuide({
      run: { guideId: "gd-1", status: "running", trigger: "auto", paths: ["a.ts", 3], endTree: "t", startedAt: "2026-01-01T00:00:00.000Z" },
      overview: ["o", 1],
      order: ["a.ts", "a.ts", 2],
      queued: ["a.ts"],
      files: [
        { path: "a.ts", blob: "b", level: "check", summary: "s", guideId: "gd-1", blockCount: 9, blocks: [{ start: 1, end: 2, level: "risk", risks: [{ line: 1, text: "r" }, { text: 3 }] }, { start: 0, end: 1, level: "check" }] },
        { path: "b.ts", blob: "b", level: "huge", summary: "s", guideId: "gd-1", blocks: [] },
        "junk",
      ],
    });
    expect(store.run).toMatchObject({ status: "failed", error: GUIDE_CLOSED, paths: ["a.ts"] });
    expect(store.run!.endedAt).toBeDefined();
    expect(store.overview).toEqual(["o"]);
    expect(store.order).toEqual(["a.ts"]);
    expect(store.queued).toEqual([]);
    expect([...store.files.keys()]).toEqual(["a.ts"]);
    expect(store.files.get("a.ts")).toMatchObject({ blockCount: 1, riskCount: 1, blocks: [{ start: 1, end: 2, level: "risk", risks: [{ line: 1, text: "r" }] }] });
    expect(restoreGuide(undefined)).toEqual(emptyGuideStore());
  });
});
