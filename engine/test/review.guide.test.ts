import { readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseUnifiedDiff, type FileDiff } from "../src/diff/parse.js";
import type { ChangedFile } from "../src/git/checkpoint.js";
import type { GuideFile, GuideRun } from "../src/protocol.js";
import {
  GUIDE_AUTO_RUNS,
  GUIDE_CLOSED,
  GUIDE_INTERRUPTED,
  GUIDE_LINE_MAX,
  GUIDE_LIST_MAX,
  GUIDE_MAX_RISKS,
  GUIDE_MAX_SYNTAX,
  GUIDE_PATCH_LINES,
  GUIDE_STALE,
  GUIDE_SYSTEM,
  GuideReader,
  GuideRunner,
  emptyGuideStore,
  guideCheckObject,
  guideEligible,
  guideHunkSpans,
  guideHunkTitle,
  guideImportance,
  guideLanguageOf,
  guideLatestHunks,
  guideListed,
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
import type { ReviewGate } from "../src/review/gate.js";
import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { INTERRUPT_ANSWER_MS, SideQuery, type SideQueryOptions, type SideQueryResult } from "../src/side/sideQuery.js";
import { NO_MANAGED_POLICY } from "../src/statusline/managed.js";
import { fakePlatform, makeHarness, type Harness } from "./helpers/engine.js";
import { makeFakeClaude } from "./helpers/fakeClaude.js";
import { FakeSide, makeSideRepo, waitForEvent, type SideScript } from "./helpers/fakeSide.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { WAIT_MS } from "./helpers/wait.js";

/** docs/PROTOCOL.md §79: the guide (코드 해설) — the side-query seam only, never the real CLI. */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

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
  it("eligible: a pending / changes-requested text file with a B blob — not binary, deleted, generated, mechanical, a pure rename, a stub, nor a known language with detail off", () => {
    const s = { known: ["java" as const], detail: "risks" as const };
    expect(guideEligible(cf("a.ts"), s)).toBe(true);
    expect(guideEligible(cf("a.ts", { state: "changesRequested" }), s)).toBe(true);
    expect(guideEligible(cf("a.ts", { status: "R", oldPath: "b.ts", similarity: 90 }), s)).toBe(true);
    // `git -w` sees nothing in a Python dedent: whitespaceOnly without §81.2's mechanical is a change to explain.
    expect(guideEligible(cf("app.py", { whitespaceOnly: true }), s)).toBe(true);
    const out: Partial<ChangedFile>[] = [
      { state: "accepted" },
      { state: "rejected" },
      { isBinary: true },
      { status: "D", blob: undefined },
      { generated: "lockfile" },
      { whitespaceOnly: true, mechanical: "whitespace" },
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

  it("the prompt: a file not in a known language is explained for a reader who has never written it (every file when none is known)", () => {
    const java = cf("api/OrderService.java");
    const py = cf("tools/sync.py");
    const make = (file: ChangedFile) => [{ file, lines: [], spans: [], truncated: false }];
    const NEWCOMER = "assume the reader is a capable programmer who has never written this file's language — explain kindly, like a patient senior colleague, without talking down.";
    // Every file of the run in a known language: summary, level and risks only, as before — no newcomer instruction.
    const knownOnly = guidePrompt({ settings: { known: ["java"], ui: "en" }, files: [java, py], guides: new Map(), run: make(java) });
    expect(knownOnly).not.toContain("has never written");
    expect(knownOnly).not.toContain("closest equivalent");
    expect(knownOnly).toContain("For a file in it write only summary, level and risks — no does, no syntax.");
    // A Python file for a Java reader: the instruction, the everyday constructs, the once-per-file rule and the analogy.
    const other = guidePrompt({ settings: { known: ["java"], ui: "en" }, files: [java, py], guides: new Map(), run: make(py) });
    expect(other).toContain(`A language the user does not know: for a file not in a known language, ${NEWCOMER}`);
    expect(other).toContain("- does: 1–2 short sentences in plain words on what the block does — what goes in, what comes out or changes — not just a label of the edit.");
    expect(other).toContain("not only rare idioms but everyday ones too (in Python, say: decorators, comprehensions, with, slicing, *args / **kwargs, truthiness, self, f-strings;");
    expect(other).toContain('Each note: what it means in plain words, then how it behaves in this line, then the closest equivalent in Java (for example "like … in Java").');
    expect(other).toContain("Explain a term once per file — in the first block where it appears; later blocks of the file do not repeat it.");
    expect(other).toContain("A construct that reads and behaves just like its counterpart in that language gets no note (None for null, append for add, a docstring for a doc comment) — a note earns its place when the construct looks unfamiliar or behaves differently from what that reader would guess.");
    expect(other).toContain("When a construct is itself the cause of a risk in the block (a mutable default argument, an off-by-one slice end), the risk explains the behavior; the syntax note says only what the construct is, in one short sentence, or is left out.");
    // No language known (the default): every file, and no analogy to offer.
    const none = guidePrompt({ settings: { known: [], ui: "ko" }, files: [java], guides: new Map(), run: make(java) });
    expect(none).toContain(`A language the user does not know: for every file, ${NEWCOMER}`);
    expect(none).toContain("Each note: what it means in plain words, then how it behaves in this line. Explain a term once per file");
    expect(none).not.toContain("closest equivalent");
    expect(none).toContain("Skip a construct any programmer reads correctly at sight (None for null, append for add, a docstring for a doc comment) — a note earns its place when the construct looks unfamiliar or behaves differently from what a programmer would guess.");
    expect(none).toContain("the risk explains the behavior; the syntax note says only what the construct is, in one short sentence, or is left out.");
    // Two known languages: the equivalent in one of them, in the guide's language.
    const two = guidePrompt({ settings: { known: ["java", "kotlin"], ui: "ko" }, files: [py], guides: new Map(), run: make(py) });
    expect(two).toContain('then the closest equivalent in one of Java or Kotlin (for example "Java에서는 …와 비슷해요").');
  });

  it("the prompt: who and why, the language, the known languages, every review file (fresh summaries), the numbered patches, the output format", async () => {
    const java = cf("api/OrderService.java", { added: 2, deleted: 1 });
    const py = cf("tools/sync.py", { status: "A", added: 9, deleted: 0 });
    const plan = await guidePlan([java], async () => ({ lines: guideNumberedLines(diff), spans: guideHunkSpans(diff) }));
    const ko = guidePrompt({ settings: { known: ["java", "kotlin"], ui: "ko" }, files: [java, py, cf("db/schema.sql", { state: "accepted" })], guides: new Map([["tools/sync.py", { summary: "캐시를 더했어요." }]]), run: plan.take });
    expect(ko).toContain("[ReviewGate reading guide — read-only]");
    expect(ko).toContain("the request and the reasons of the turn that made that change, never another turn's: this round has one turn.");
    expect(ko).not.toContain("changed in the latest turn");
    expect(ko).toContain('("add tests" is not a risk)');
    // §79.7 puts a block's row above its first line, over the removed lines right before it: a deletion anchors below.
    expect(ko).toContain("a block that only deletes anchors to the new-side line just below the deletion, or the line just above it when the deletion ends the file");
    expect(ko).toContain("Never review advice");
    // A syntax note explains the idiom; the block's risk is said once, in risks (a real run restated a shared default's risk).
    expect(ko).toContain("- syntax: explains the language itself — what a construct means and how it behaves in this line (below).");
    expect(ko).toContain("never the block's risks again: a concern goes in risks, once, and the syntax note does not repeat it.");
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
    expect(en).toContain("the user has not named languages they read fluently — write does and syntax for every file.");
    expect(en).toContain("(no line changed)\n(cut here: the rest of this file's patch is not shown)");
    expect(en).toContain("does — 1–2 short sentences on what the block does (what goes in, what comes out or changes); risks — 0–3 {line, text}");
    expect(en).toContain("syntax — 0–5 {line, term, text}, line the new-side line inside the block where the term is used (the note is shown right above it), only in a language the user does not know, a term once per file.");
    // A round of two turns: the reasons go by the turn that made each change; the files and hunks say which.
    const latest = { ...java, changedThisTurn: true as const };
    const two = guidePrompt({ settings: { known: [], ui: "en" }, files: [latest, py], guides: new Map(), run: [{ file: latest, lines: guideNumberedLines(diff, [false, true, true]), spans: guideHunkSpans(diff), truncated: false }], turns: true });
    expect(two).toContain("this round has more than one turn, so the file list and each hunk line say which turn changed it ([latest turn] / [earlier turn]). When you cannot tell which turn made a change, say what it does without a reason.");
    expect(two).toContain("- api/OrderService.java (modified, Java, +2 −1, changed in the latest turn)\n- tools/sync.py (added, Python, +9 −0, changed in an earlier turn only)");
    expect(two).toContain("### api/OrderService.java (modified, Java, +2 −1, changed in the latest turn)\n@@ -38,4 +38,5 @@ public class OrderService { [earlier turn]\n");
  });

  it("a large round: the list holds the run's files and the most important others (200 in all, list order), the rest counted; a continuation asks for file lines only", () => {
    const many = Array.from({ length: 250 }, (_, i) => cf(`src/f${String(i).padStart(3, "0")}.ts`));
    many[120] = cf(".github/workflows/ci.yml");
    many[240] = cf("db/migrations/1.sql");
    const runFile = many[249]!;
    const { listed, more } = guideListed(many, new Set([runFile.path]));
    expect([listed.length, more]).toEqual([GUIDE_LIST_MAX, 50]);
    const paths = listed.map((f) => f.path);
    expect(paths.slice(0, 3)).toEqual(["src/f000.ts", "src/f001.ts", "src/f002.ts"]); // list order
    expect(paths).toEqual(expect.arrayContaining([".github/workflows/ci.yml", "db/migrations/1.sql", runFile.path]));
    expect(paths).not.toContain("src/f200.ts");
    expect(guideListed(many.slice(0, 10), new Set()).more).toBe(0);
    const plan = [{ file: runFile, lines: ["@@ -0,0 +1 @@", "+1| x"], spans: [{ start: 1, end: 1 }], truncated: false }];
    const first = guidePrompt({ settings: { known: [], ui: "en" }, files: many, guides: new Map(), run: plan });
    expect(first).toContain("Files in this review round (the most important, for the order):\n- src/f000.ts (");
    expect(first).toContain("- … and 50 more files, not listed");
    expect(first).not.toContain("- src/f200.ts (");
    expect(first).toContain('{"type":"order","paths":["…"]}');
    const next = guidePrompt({ settings: { known: [], ui: "en" }, files: many, guides: new Map(), run: plan, continued: true });
    expect(next).toContain("an earlier run of this guide wrote the overview and the order: write neither.");
    expect(next).not.toContain('{"type":"overview"');
    expect(next).not.toContain('{"type":"order"');
    expect(next).toContain('{"type":"file","path":"…"');
  });

  it("a round of more than one turn: a hunk is the latest turn's when that turn's own diff changes one of its places", () => {
    const patch = (...hunks: string[]) => parseUnifiedDiff(["diff --git a/api/OrderService.java b/api/OrderService.java", "--- a/api/OrderService.java", "+++ b/api/OrderService.java", ...hunks, ""].join("\n"));
    // The latest turn removed a b c (after new line 61) and added y (81): the first hunk is an earlier turn's.
    const turn = patch("@@ -58,3 +61,0 @@", "-a", "-b", "-c", "@@ -77,2 +80,3 @@", " x", "+y", " z");
    expect(guideLatestHunks(diff, turn)).toEqual([false, true, true]);
    expect(guideNumberedLines(diff, [false, true, true]).filter((l) => l.startsWith("@@"))).toEqual([
      "@@ -38,4 +38,5 @@ public class OrderService { [earlier turn]",
      "@@ -60,3 +61,0 @@ class Old [latest turn]",
      "@@ -80,2 +80,3 @@ [latest turn]",
    ]);
    // It rewrote line 40 only (an earlier turn's `o.close()`): the first hunk.
    expect(guideLatestHunks(diff, patch("@@ -40,1 +40,1 @@", "-    o.close();", "+    o.cancel();"))).toEqual([true, false, false]);
    // It changed a line the round shows as context only (put back as it was): no hunk.
    expect(guideLatestHunks(diff, patch("@@ -42,1 +42,1 @@", "-//", "+"))).toEqual([false, false, false]);
  });
});

describe("§79.2 stop: no fork outlives the side queries' stop", () => {
  const diff = parseUnifiedDiff(JAVA_PATCH);
  function runnerWith(diffFor: () => Promise<{ diff: FileDiff }>, forkReady: () => Promise<void>) {
    const gate = { checkpoint: {}, reviewEndTree: "tree-b", turnStartTree: "tree-a", turnBaseTree: "tree-a", changedFiles: [cf("api/OrderService.java")], guide: emptyGuideStore(), diffFor };
    const started: string[] = [];
    let cancelled = 0;
    const runner = new GuideRunner({
      gate: gate as unknown as ReviewGate,
      settings: () => guideSettings({}),
      startFork: async (run) => {
        started.push(run.key);
        await forkReady();
        return { source: { mode: "fresh" }, done: new Promise<SideQueryResult>(() => {}), cancel: async () => void cancelled++ };
      },
      model: () => null,
      root: () => "/work/acme",
      emit: () => {},
      changed: () => {},
      log: () => {},
      now: () => 0,
    });
    return { runner, gate, started, cancelled: () => cancelled };
  }

  it("a start reading its patches when stop() comes starts no fork; one whose fork was starting cancels it; a later start runs", async () => {
    let readDone!: () => void;
    const reading = new Promise<void>((r) => (readDone = r));
    const a = runnerWith(async () => {
      await reading;
      return { diff };
    }, async () => {});
    const p = a.runner.start(undefined, undefined);
    await new Promise((r) => setImmediate(r));
    a.runner.stop(); // the engine, before SideThreads.stopAll()
    readDone();
    await expect(p).rejects.toThrow(GUIDE_INTERRUPTED);
    expect(a.started).toEqual([]);
    expect(a.gate.guide.run).toBeNull();

    let forkGo!: () => void;
    const forking = new Promise<void>((r) => (forkGo = r));
    const b = runnerWith(async () => ({ diff }), () => forking);
    const q = b.runner.start(undefined, undefined);
    while (b.started.length === 0) await new Promise((r) => setImmediate(r));
    b.runner.stop();
    forkGo();
    await expect(q).rejects.toThrow(GUIDE_INTERRUPTED);
    expect(b.cancelled()).toBe(1);
    expect(b.gate.guide.run).toBeNull();
    // stop() is no lasting state: the next start runs.
    const next = await b.runner.start(undefined, undefined);
    expect(next.run).toMatchObject({ status: "running", trigger: "user", paths: ["api/OrderService.java"] });
  });

  it("§79.2 starting never sticks: an automatic start that launch refuses before it runs (no_project) clears it", async () => {
    const a = runnerWith(async () => ({ diff }), async () => {});
    a.gate.checkpoint = null as unknown as object; // the project went meanwhile: launch refuses before its try
    const after = a.runner.afterCollection(null);
    expect(a.gate.guide.starting).toBe(true); // decided in the collection's own tick
    await after;
    expect(a.gate.guide.starting).toBeUndefined();
    expect(a.started).toEqual([]);
    expect(a.gate.guide.run).toBeNull();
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
    expect([b.does!.length, b.risks![0]!.text.length, b.syntax![0]!.term.length, b.syntax![0]!.text.length]).toEqual([240, 200, 40, 360]);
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

  it("blocks: positive (digit strings too), end defaults / swaps, cut to the overlapping hunks, sorted, overlaps cut or joined, ≤ 40, each saying something", () => {
    const f = file({
      blocks: [
        { start: "41", end: "43", does: "c" },
        { start: 25, end: 5, does: "cut to 10…20" },
        { start: 30, end: 35, does: "between hunks: dropped" },
        { start: 15, end: 18, does: "inside an earlier block: nothing of it left" },
        { start: 0, does: "zero: dropped" },
        { start: 44, does: "" },
        { start: 44, level: "nope", risks: [{ line: 44, text: "r" }, { line: 9, text: "outside: no line" }, { text: "" }, { text: "3" }, { text: "4" }] },
        { start: 15, end: 41, does: "spans both", risks: [{ line: 18, text: "before its new start: no line" }, { line: 41, text: "kept" }] },
      ],
    });
    if (f?.kind !== "file") throw new Error("file");
    expect(f.file.blocks).toEqual([
      { start: 10, end: 20, level: "routine", does: "cut to 10…20" },
      // Starts after the block it overlapped — at the next hunk's first line, 21…39 being between hunks.
      { start: 40, end: 41, level: "risk", does: "spans both", risks: [{ text: "before its new start: no line" }, { line: 41, text: "kept" }] },
      { start: 42, end: 43, level: "routine", does: "c" },
      { start: 44, end: 44, level: "risk", risks: [{ line: 44, text: "r" }, { text: "outside: no line" }, { text: "3" }] },
    ]);
    // A deletion anchored to the last line of the block before it (the line above the deletion): its risk joins that block.
    const del = file({ blocks: [{ start: 10, end: 12, level: "check", does: "a", risks: [{ text: "r1" }] }, { start: 12, level: "risk", does: "checkPermission removed", risks: [{ line: 12, text: "no permission check" }] }] });
    if (del?.kind !== "file") throw new Error("file");
    expect(del.file.blocks).toEqual([{ start: 10, end: 12, level: "risk", does: "a", risks: [{ text: "r1" }, { line: 12, text: "no permission check" }] }]);
    expect(del.file).toMatchObject({ blockCount: 1, riskCount: 2 });
    // One wholly inside the kept blocks gives its notes to the block it starts in — not the last one kept.
    const inner = file({ blocks: [{ start: 10, end: 20, does: "a" }, { start: 15, end: 42, does: "b" }, { start: 18, end: 19, does: "c", risks: [{ line: 19, text: "r" }], syntax: [{ term: "t", text: "x" }] }] });
    if (inner?.kind !== "file") throw new Error("file");
    expect(inner.file.blocks).toEqual([
      { start: 10, end: 20, level: "risk", does: "a", risks: [{ line: 19, text: "r" }], syntax: [{ term: "t", text: "x" }] },
      { start: 40, end: 42, level: "routine", does: "b" },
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

  it("a syntax note's line: kept inside its block, removed outside it (the note stays); joined and moved blocks keep their own range's", () => {
    const f = file({
      blocks: [
        { start: 10, end: 20, does: "a", syntax: [{ line: 14, term: "with", text: "w" }, { line: "15", term: "yield", text: "y" }, { line: 30, term: "lambda", text: "l" }, { line: 0, term: "self", text: "s" }, { term: "*args", text: "x" }] },
        // Wholly inside the first: its notes join it, a line in the first block's range kept.
        { start: 12, end: 13, does: "b", syntax: [{ line: 13, term: "@property", text: "p" }] },
        // Starts inside the first: it starts after it (at the next hunk, 40), so its note on 18 loses the line.
        { start: 18, end: 42, does: "c", syntax: [{ line: 18, term: "async", text: "a" }, { line: 41, term: "await", text: "w" }] },
      ],
    });
    if (f?.kind !== "file") throw new Error("file");
    expect(f.file.blocks).toEqual([
      { start: 10, end: 20, level: "routine", does: "a", syntax: [{ line: 14, term: "with", text: "w" }, { line: 15, term: "yield", text: "y" }, { term: "lambda", text: "l" }, { term: "self", text: "s" }, { term: "*args", text: "x" }] },
      { start: 40, end: 42, level: "routine", does: "c", syntax: [{ term: "async", text: "a" }, { line: 41, term: "await", text: "w" }] },
    ]);
    // A guide without syntax lines (written before them) reads as before.
    const old = file({ blocks: [{ start: 10, end: 12, does: "a", syntax: [{ term: "with", text: "w" }] }, { start: 11, end: 11, does: "b", syntax: [{ line: 11, term: "yield", text: "y" }] }] });
    if (old?.kind !== "file") throw new Error("file");
    expect(old.file.blocks).toEqual([{ start: 10, end: 12, level: "routine", does: "a", syntax: [{ term: "with", text: "w" }, { line: 11, term: "yield", text: "y" }] }]);
  });

  it("known languages: does and syntax removed, blocks without risks dropped, known: true; elsewhere ≤ 5 syntax notes and ≤ 3 risks", () => {
    const j = guideCheckObject({ type: "file", path: "src/A.java", summary: "s", blocks: [{ start: 12, does: "d", syntax: [{ term: "t", text: "x" }] }, { start: 41, does: "d", risks: [{ text: "r" }], syntax: [{ term: "t", text: "x" }] }] }, ctx());
    if (j?.kind !== "file") throw new Error("file");
    expect(j.file).toMatchObject({ known: true, language: "java", blockCount: 1, riskCount: 1, syntaxCount: 0 });
    expect(j.file.blocks).toEqual([{ start: 41, end: 41, level: "risk", risks: [{ text: "r" }] }]);
    const syn = (terms: string) => Array.from(terms, (t) => ({ term: t, text: t }));
    const risk = (texts: string) => Array.from(texts, (t) => ({ text: t }));
    const p = file({ blocks: [{ start: 12, syntax: [{ term: "a", text: "1" }, { term: "", text: "2" }, ...syn("bcdefg")], risks: risk("pqrst") }] });
    if (p?.kind !== "file") throw new Error("file");
    expect(p.file.blocks[0]!.syntax).toEqual([{ term: "a", text: "1" }, ...syn("bcde")]);
    expect(p.file.blocks[0]!.risks).toEqual(risk("pqr"));
    expect(p.file).toMatchObject({ syntaxCount: GUIDE_MAX_SYNTAX, riskCount: GUIDE_MAX_RISKS });
    expect([GUIDE_MAX_SYNTAX, GUIDE_MAX_RISKS]).toEqual([5, 3]);
    // A block wholly inside a kept one joins its notes under the same caps.
    const joined = file({ blocks: [{ start: 10, end: 20, syntax: syn("abc"), risks: risk("pq") }, { start: 12, end: 14, syntax: syn("def"), risks: risk("rs") }] });
    if (joined?.kind !== "file") throw new Error("file");
    expect(joined.file.blocks).toEqual([{ start: 10, end: 20, level: "risk", syntax: syn("abcde"), risks: risk("pqr") }]);
  });

  it("restore: malformed entries dropped, counts recomputed, a running run has failed (ReviewGate was closed)", () => {
    const store = restoreGuide({
      run: { guideId: "gd-1", status: "running", trigger: "auto", paths: ["a.ts", 3], endTree: "t", startedAt: "2026-01-01T00:00:00.000Z" },
      overview: ["o", 1],
      order: ["a.ts", "a.ts", 2],
      queued: ["a.ts"],
      files: [
        { path: "a.ts", blob: "b", level: "check", summary: "s", guideId: "gd-1", blockCount: 9, blocks: [{ start: 1, end: 2, level: "risk", risks: [{ line: 1, text: "r" }, { text: 3 }], syntax: [{ line: 2, term: "t", text: "x" }, { term: "u", text: "y" }, { line: "2", term: "v", text: "z" }] }, { start: 0, end: 1, level: "check" }] },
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
    expect(store.files.get("a.ts")).toMatchObject({ blockCount: 1, riskCount: 1, syntaxCount: 2, blocks: [{ start: 1, end: 2, level: "risk", risks: [{ line: 1, text: "r" }], syntax: [{ line: 2, term: "t", text: "x" }, { term: "u", text: "y" }] }] });
    expect(restoreGuide(undefined)).toEqual(emptyGuideStore());
  });
});

// ---------------------------------------------------------------- through the engine

function setup(script: SideScript) {
  const sides: FakeSide[] = [];
  const h = makeHarness({ sideQueryFactory: (o) => {
    const f = new FakeSide(o, script);
    sides.push(f);
    return f;
  } });
  harnesses.push(h);
  return { h, sides };
}

const isGuide = (o: SideQueryOptions) => o.prompt.startsWith("[ReviewGate reading guide");
const promptPaths = (prompt: string) => [...prompt.matchAll(/^### (\S+) \(/gm)].map((m) => m[1]!);

/** A well-behaved fork: an overview, the order, then one file line per patch section (a block on its first new line). */
function answerFor(prompt: string): string {
  const paths = promptPaths(prompt);
  return ndjson(
    { type: "overview", lines: ["The change as a whole."] },
    { type: "order", paths: [...paths].reverse() },
    ...paths.map((p) => ({ type: "file", path: p, level: "check", summary: `${p} summary`, blocks: [{ start: 1, does: `${p} first line` }] })),
  );
}

/** A turn that changes README.md and adds util.js: two pending files. */
async function reviewedTurn(h: Harness, dir: string, first = true): Promise<void> {
  await h.engine.handle({ type: "send", text: "Change README and add util.js" });
  if (first) h.session().emitSessionInfo();
  write(dir, "README.md", "line1\nline2 changed\nline3\n");
  write(dir, "util.js", "function last(a) { return a[a.length]; }\n");
  h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
  await h.waitFor((s) => s.gate.phase === "reviewing" && s.changedFiles.length === 2, "review");
}

/** A follow-up turn over the standing review that changes `file`. */
async function laterTurn(h: Harness, dir: string, file: string, content: string, uuid: string): Promise<void> {
  const before = h.engine.state.gate.reviewEndTree;
  await h.engine.handle({ type: "send", text: `Change ${file}` });
  write(dir, file, content);
  h.session().emitTurnEnd({ toolFiles: [], lastUuid: uuid });
  await h.waitFor((s) => s.gate.reviewEndTree !== before && s.gate.turnEndTree !== null, "later turn collected");
}

/** The engine's §79 log lines (`log` events), in order. */
const guideLogs = (h: Harness) => h.ofType("log").filter((e) => e.message.startsWith("guide")).map((e) => [e.level, e.message]);
const guides = (h: Harness, id: string) => h.ofType("guide").filter((e) => e.run.guideId === id);
const runEnded = (h: Harness, id: string, status: GuideRun["status"]) => waitForEvent(h, "guide", (e) => e.run.guideId === id && e.run.status === status && !e.file);

type ReviewFile = { guide?: { run: GuideRun | null; files: GuideFile[]; overview: string[]; order: string[]; queued?: unknown } };
async function reviewFile(dir: string, pred: (f: ReviewFile) => boolean): Promise<ReviewFile> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    let f: ReviewFile = {};
    try {
      f = JSON.parse(readFileSync(join(dir, ".git", "reviewgate-review.json"), "utf8")) as ReviewFile;
    } catch {
      // not written yet
    }
    if (pred(f)) return f;
    if (Date.now() > deadline) throw new Error(`review file: ${JSON.stringify(f.guide)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("§79 the guide through the engine", () => {
  it("after a collection a read-only fork writes it: running → one event per file → done; heads in the state, blocks with file_diff, saved with the review", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    const ANSWER = ndjson(
      { type: "overview", lines: ["README의 둘째 줄을 바꾸고 util.js를 더했어요."] },
      { type: "order", paths: ["util.js", "README.md", "nope.md"] },
      { type: "file", path: "util.js", level: "risk", summary: "배열의 마지막 원소를 돌려주는 함수를 더했어요.", blocks: [{ start: 1, end: 1, level: "risk", does: "last 함수를 정의해요", risks: [{ line: 1, text: "a[a.length]는 항상 undefined예요" }] }] },
      { type: "file", path: `${dir}/README.md`, summary: "", blocks: [{ start: 2, does: "둘째 줄 문구를 바꿨어요" }] },
    );
    let hold = false;
    const { h, sides } = setup(() => ({ text: `Here is the guide.\n${ANSWER}`, cost: 0.004, hold }));
    await h.hello({ guideAuto: true, uiLanguage: "ko", guideKnownLanguages: ["java"] });
    await h.open(dir);
    await reviewedTurn(h, dir);
    const running = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    const id = running.run.guideId;
    expect(id).toMatch(/^gd-[0-9a-f]{8}$/);
    const b = h.engine.state.gate.reviewEndTree!;
    expect(running.run).toMatchObject({ trigger: "auto", paths: ["README.md", "util.js"], endTree: b });
    const done = await runEnded(h, id, "done");
    expect(done.run.costUSD).toBeCloseTo(0.004);
    // §79 log: a line at the start and one at the end — counts only, never a path or the answer.
    expect(guideLogs(h)).toEqual([
      ["info", `guide ${id} started: auto, 2 file(s) (+queued 0), truncated 0, chain 1/3`],
      ["info", `guide ${id} done — written 2/2, dropped 0 (stale), overview yes, order yes, $0.0040`],
    ]);
    expect(guideLogs(h).filter(([, m]) => m.includes(dir) || /README|util\.js|line2/.test(m))).toEqual([]);
    expect(guides(h, id).map((e) => [e.run.status, e.file?.path ?? null])).toEqual([["running", null], ["running", "util.js"], ["running", "README.md"], ["done", null]]);
    const util = guides(h, id).find((e) => e.file?.path === "util.js")!.file!;
    const blobs = Object.fromEntries(h.engine.state.changedFiles.map((f) => [f.path, f.blob]));
    expect(util).toEqual({ path: "util.js", blob: blobs["util.js"], language: "javascript", level: "risk", summary: "배열의 마지막 원소를 돌려주는 함수를 더했어요.", blockCount: 1, riskCount: 1, syntaxCount: 0, guideId: id, blocks: [{ start: 1, end: 1, level: "risk", does: "last 함수를 정의해요", risks: [{ line: 1, text: "a[a.length]는 항상 undefined예요" }] }] });

    // The fork: read-only, no web, no MCP, no session file, 12 turns, low effort, the main chat's model, its own system text.
    const o = sides[0]!.opts;
    expect(o).toMatchObject({ persistSession: false, allowWeb: false, maxTurns: 12, effort: "low", model: "claude-test", system: GUIDE_SYSTEM, forkFrom: "sess-1" });
    expect(o.mcp).toBeUndefined();
    expect(o.prompt).toContain("in Korean, in the polite 해요체");
    expect(o.prompt).toContain("the user reads Java fluently.");
    expect(o.prompt).toMatch(/### README\.md \(modified, Markdown, \+1 −1[^)]*\)\n@@ -1,3 \+1,3 @@\n 1\| line1\n-2\| line2\n\+2\| line2 changed\n 3\| line3/);
    expect(o.prompt).toContain("### util.js (added, JavaScript, +1 −0");

    await h.settle();
    const st = h.engine.state;
    expect(st.gate.guide).toEqual({
      run: done.run,
      queued: [],
      missing: [],
      overview: ["README의 둘째 줄을 바꾸고 util.js를 더했어요."],
      order: ["util.js", "README.md"],
      files: [
        { path: "README.md", blob: blobs["README.md"], language: "markdown", level: "routine", summary: "둘째 줄 문구를 바꿨어요", blockCount: 1, riskCount: 0, syntaxCount: 0, guideId: id },
        { path: "util.js", blob: blobs["util.js"], language: "javascript", level: "risk", summary: "배열의 마지막 원소를 돌려주는 함수를 더했어요.", blockCount: 1, riskCount: 1, syntaxCount: 0, guideId: id },
      ],
    });
    expect(st.hud.sideCostUSD).toBeCloseTo(0.004);
    // file_diff (any since, -w too) carries the whole guide while it is fresh.
    const fd = await h.engine.request({ type: "select_file", path: "util.js" });
    expect(fd.guide).toEqual(util);
    expect((await h.engine.request({ type: "select_file", path: "README.md", ignoreWhitespace: true })).guide?.blocks).toEqual([{ start: 2, end: 2, level: "routine", does: "둘째 줄 문구를 바꿨어요" }]);
    // Saved with the review: the files with their blocks, the overview, the order, the run — no queue.
    const saved = await reviewFile(dir, (f) => f.guide?.run?.status === "done" && f.guide.files.length === 2);
    expect(saved.guide!.files.map((f) => [f.path, f.blocks.length])).toEqual([["README.md", 1], ["util.js", 1]]);
    expect(saved.guide!.queued).toBeUndefined();

    // A later turn changes README.md: its guide goes (util.js keeps its own) and the automatic run writes it again.
    hold = true;
    await laterTurn(h, dir, "README.md", "line1\nline2 changed again\nline3\n", "uuid-2");
    const next = await waitForEvent(h, "guide", (e) => e.run.guideId !== id && e.run.status === "running" && !e.file);
    expect(next.run.paths).toEqual(["README.md"]);
    // A round of two turns now: the prompt says which turn changed each file and hunk (§79.3).
    expect(o.prompt).toContain("this round has one turn.");
    const p2 = sides.filter((s) => isGuide(s.opts)).at(-1)!.opts.prompt;
    expect(p2).toContain("this round has more than one turn");
    expect(p2).toMatch(/- util\.js \([^)]*changed in an earlier turn only\)/);
    expect(p2).toMatch(/### README\.md \([^)]*changed in the latest turn\)\n@@ -1,3 \+1,3 @@ \[latest turn\]\n 1\| line1\n-2\| line2\n\+2\| line2 changed again\n/);
    await h.settle();
    expect(h.engine.state.gate.guide!.files.map((f) => f.path)).toEqual(["util.js"]);
    expect(h.engine.state.gate.guide!.missing).toEqual(["README.md"]);
    expect((await h.engine.request({ type: "select_file", path: "README.md" })).guide).toBeUndefined();
    expect((await h.engine.request({ type: "select_file", path: "util.js" })).guide).toEqual(util);
    await h.engine.request({ type: "guide_cancel", guideId: next.run.guideId });
    await runEnded(h, next.run.guideId, "cancelled");
    // The round's end takes the guide with it.
    await h.engine.request({ type: "finish_review" });
    await h.settle();
    expect(h.engine.state.gate.guide).toEqual({ run: null, queued: [], missing: [], overview: [], order: [], files: [] });
  });

  it("guide_start: {} the missing files, {rewrite} every eligible one, {paths} those; refusals; cancel empties the queue", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let hold = false;
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt), hold: hold && isGuide(o) }));
    await h.hello();
    await h.open(dir);
    await expect(h.engine.request({ type: "guide_start" })).rejects.toThrow(/^no_review$/);
    await reviewedTurn(h, dir);
    await h.settle();
    expect(h.ofType("guide")).toEqual([]); // guideAuto off: nothing on its own
    expect(h.engine.state.gate.guide).toMatchObject({ run: null, missing: ["README.md", "util.js"] });
    for (const bad of [{ paths: [] }, { paths: "util.js" }, { paths: [1] }, { rewrite: "yes" }]) {
      await expect(h.engine.request({ type: "guide_start", ...(bad as object) })).rejects.toThrow(/^invalid_guide$/);
    }
    await expect(h.engine.request({ type: "guide_start", paths: ["nope.txt"] })).rejects.toThrow(/^not_a_changed_file:nope.txt$/);
    await h.engine.request({ type: "set_settings", settings: { guideKnownLanguages: ["javascript"], guideKnownDetail: "off" } });
    await h.settle();
    expect(h.engine.state.gate.guide!.missing).toEqual(["README.md"]);
    await expect(h.engine.request({ type: "guide_start", paths: ["util.js"] })).rejects.toThrow(/^guide_not_eligible:util.js$/);
    await h.engine.request({ type: "set_settings", settings: { guideKnownLanguages: [], guideKnownDetail: "risks" } });

    const all = await h.engine.request({ type: "guide_start" });
    expect(all).toMatchObject({ type: "guide", run: { status: "running", trigger: "user", paths: ["README.md", "util.js"] } });
    await runEnded(h, all.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide!.missing).toEqual([]);
    await expect(h.engine.request({ type: "guide_start" })).rejects.toThrow(/^guide_nothing$/);
    const one = await h.engine.request({ type: "guide_start", paths: ["util.js"] });
    expect(one.run.paths).toEqual(["util.js"]);
    expect(promptPaths(sides.at(-1)!.opts.prompt)).toEqual(["util.js"]);
    await runEnded(h, one.run.guideId, "done");

    hold = true;
    const again = await h.engine.request({ type: "guide_start", rewrite: true });
    expect(again.run.paths).toEqual(["README.md", "util.js"]);
    await expect(h.engine.request({ type: "guide_start", rewrite: true })).rejects.toThrow(/^guide_running$/);
    await expect(h.engine.request({ type: "guide_cancel", guideId: "gd-00000000" })).rejects.toThrow(/^unknown_guide/);
    await h.engine.request({ type: "guide_cancel", guideId: again.run.guideId });
    const cancelled = await runEnded(h, again.run.guideId, "cancelled");
    expect(cancelled.run.error).toBeUndefined();
    expect(cancelled.run.endedAt).toBeDefined();
    await expect(h.engine.request({ type: "guide_cancel", guideId: again.run.guideId })).rejects.toThrow(/^not_running$/);
    // The guides written before stay (fresh).
    await h.settle();
    expect(h.engine.state.gate.guide!.files.map((f) => f.guideId)).toEqual([all.run.guideId, one.run.guideId]);
  });

  it("a collection that moves B stops a running run (superseded) and the automatic start follows", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let n = 0;
    const { h } = setup((o) => (isGuide(o) && ++n === 1 ? { text: "", hold: true } : { text: answerFor(o.prompt) }));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await reviewedTurn(h, dir);
    const first = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    await laterTurn(h, dir, "util.js", "function last(a) { return a[a.length - 1]; }\n", "uuid-2");
    const failed = await runEnded(h, first.run.guideId, "failed");
    expect(failed.run.error).toBe("superseded");
    const second = await waitForEvent(h, "guide", (e) => e.run.guideId !== first.run.guideId && e.run.status === "running" && !e.file);
    expect(second.run.endTree).toBe(h.engine.state.gate.reviewEndTree);
    expect(second.run.paths).toEqual(["README.md", "util.js"]);
    await runEnded(h, second.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide!.files.map((f) => f.path)).toEqual(["README.md", "util.js"]);
  });

  it("§79.2 starting: from the collection's own snapshot until the run is running, a decided start says so — missing never shows alone; off once it runs or ends, and with auto off", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    const { h } = setup((o) => ({ text: answerFor(o.prompt), hold: true }));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await reviewedTurn(h, dir);
    const running = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    await h.settle();
    // Every snapshot that lists files without a guide also says a run comes (starting) or runs.
    const listed = h.states.filter((st) => (st.gate.guide?.missing.length ?? 0) > 0);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((st) => !st.gate.guide!.starting && st.gate.guide!.run?.status !== "running")).toEqual([]);
    expect(listed.some((st) => st.gate.guide!.starting === true)).toBe(true);
    // Running: no longer starting.
    expect(h.engine.state.gate.guide!.run?.status).toBe("running");
    expect(h.engine.state.gate.guide!.starting).toBeUndefined();
    await h.engine.request({ type: "guide_cancel", guideId: running.run.guideId });
    await runEnded(h, running.run.guideId, "cancelled");
    await h.settle();
    expect(h.engine.state.gate.guide!.starting).toBeUndefined();
    // auto off: a later turn's collection decides no start — nothing says one comes.
    await h.engine.handle({ type: "set_settings", settings: { guideAuto: false } });
    const before = h.states.length;
    await laterTurn(h, dir, "README.md", "line1\nline2 changed again\nline3\n", "uuid-2");
    await h.settle();
    expect(h.states.slice(before).filter((st) => st.gate.guide?.starting)).toEqual([]);
    expect(h.engine.state.gate.guide!.missing).toEqual(["README.md", "util.js"]); // the cancelled run wrote neither
  });

  it("a turn that changes nothing starts nothing; a fork with no valid line fails no_guide; a CLI error fails with its first line", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let mode: "prose" | "error" | "ok" = "prose";
    const { h } = setup((o) => (mode === "prose" ? { text: "I looked at the change and it is fine." } : mode === "error" ? { text: "", error: "Claude Code process exited with code 1\nmore detail" } : { text: answerFor(o.prompt) }));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await reviewedTurn(h, dir);
    const first = await waitForEvent(h, "guide", (e) => e.run.status === "failed");
    expect(first.run.error).toBe("no_guide");
    mode = "error";
    const again = await h.engine.request({ type: "guide_start" });
    const failed = await runEnded(h, again.run.guideId, "failed");
    expect(failed.run.error).toBe("Claude Code process exited with code 1");
    expect(h.engine.state.gate.guide!.queued).toEqual([]);
    // A follow-up turn that changes nothing: B does not move, no run starts.
    mode = "ok";
    const count = h.ofType("guide").length;
    await h.engine.handle({ type: "send", text: "Anything else?" });
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-3" });
    await h.waitFor((s) => s.gate.turnEndTree !== null && s.gate.canSend, "no-change turn collected");
    await h.settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.ofType("guide")).toHaveLength(count);
    expect(guideLogs(h).at(-1)).toEqual(["info", "guide: no run after the collection — B unchanged"]);
    expect(guideLogs(h).filter(([l]) => l === "warn").map(([, m]) => m.replace(/gd-[0-9a-f]+/, "gd-x"))).toEqual([
      "guide gd-x failed: no_guide — written 0/2, dropped 0 (stale), overview no, order no, $0.0020",
      "guide gd-x failed: Claude Code process exited with code 1 — written 0/2, dropped 0 (stale), overview no, order no",
    ]);
  });

  it("§79 log: a collection that starts no run says why — 0 eligible with each reason counted, auto off", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt) }));
    await h.hello({ guideAuto: true, guideKnownLanguages: ["javascript"], guideKnownDetail: "off" });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "Remove README and add util.js" });
    h.session().emitSessionInfo();
    rmSync(join(dir, "README.md"));
    write(dir, "util.js", "function last(a) { return a[a.length]; }\n");
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
    await h.waitFor((s) => s.gate.phase === "reviewing" && s.changedFiles.length === 2, "review");
    await h.settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(guideLogs(h)).toEqual([["info", "guide: no run after the collection — 0 eligible (pending 2, mechanical 0, generated 0, uncaptured 0, binary/deleted/renamed 1, no blob 0, known-off 1)"]]);
    await h.engine.request({ type: "set_settings", settings: { guideAuto: false, guideKnownLanguages: [] } });
    await laterTurn(h, dir, "util.js", "function last(a) { return a[a.length - 1]; }\n", "uuid-2");
    await h.settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(guideLogs(h).at(-1)).toEqual(["info", "guide: no run after the collection — auto off"]);
    expect(sides.filter((x) => isGuide(x.opts))).toHaveLength(0);
  });

  it("cap and continuation: a file over 3 000 lines is cut alone (truncated), the rest queued and written by the next run; cancel empties the queue", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let hold = false;
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt), hold: hold && isGuide(o) }));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "Add the data files" });
    h.session().emitSessionInfo();
    write(dir, "huge.txt", Array.from({ length: 3500 }, (_, i) => `row ${i}`).join("\n") + "\n");
    write(dir, "small.txt", "one\ntwo\n");
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
    const first = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    expect(first.run).toMatchObject({ paths: ["huge.txt"], truncated: ["huge.txt"] });
    expect(sides[0]!.opts.prompt).toContain("(cut here: the rest of this file's patch is not shown)");
    // The hunk line and 2 999 numbered lines: 3 000 in all.
    expect(sides[0]!.opts.prompt).toContain("+2999| row 2998\n(cut here");
    expect(sides[0]!.opts.prompt).not.toContain("+3000|");
    await runEnded(h, first.run.guideId, "done");
    const next = await waitForEvent(h, "guide", (e) => e.run.guideId !== first.run.guideId && e.run.status === "running" && !e.file);
    expect(next.run).toMatchObject({ trigger: "auto", paths: ["small.txt"] });
    expect(next.run.truncated).toBeUndefined();
    // The continuation asks for its file lines only; the first run wrote the overview and the order.
    expect(sides[0]!.opts.prompt).toContain('{"type":"order","paths":["…"]}');
    expect(sides[1]!.opts.prompt).toContain("write neither.");
    expect(sides[1]!.opts.prompt).not.toContain('{"type":"order"');
    await runEnded(h, next.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide).toMatchObject({ queued: [], missing: [] });

    hold = true;
    const held = await h.engine.request({ type: "guide_start", rewrite: true });
    expect(held.run.paths).toEqual(["huge.txt"]);
    await h.settle();
    expect(h.engine.state.gate.guide!.queued).toEqual(["small.txt"]);
    await h.engine.request({ type: "guide_cancel", guideId: held.run.guideId });
    await runEnded(h, held.run.guideId, "cancelled");
    await h.settle();
    expect(h.engine.state.gate.guide!.queued).toEqual([]);

    // {rewrite} writes every file again — the continuation's too, though small.txt's guide is still fresh.
    hold = false;
    const again = await h.engine.request({ type: "guide_start", rewrite: true });
    expect(again.run.paths).toEqual(["huge.txt"]);
    await runEnded(h, again.run.guideId, "done");
    const rest = await waitForEvent(h, "guide", (e) => e.run.trigger === "user" && e.run.status === "running" && !e.file && ![held.run.guideId, again.run.guideId].includes(e.run.guideId));
    expect(rest.run.paths).toEqual(["small.txt"]);
    await runEnded(h, rest.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide!.files.map((f) => f.guideId)).toEqual([again.run.guideId, rest.run.guideId]);
  });

  it("§79.2 a capped run whose file lines all came stale ends failed stale and keeps its queue: the next run writes the queued files", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt), hold: isGuide(o) }));
    const forks = () => sides.filter((s) => isGuide(s.opts));
    const release = async (i: number) => {
      const deadline = Date.now() + WAIT_MS;
      while (forks()[i]?.holding !== true) {
        if (Date.now() > deadline) throw new Error(`fork ${i} never held`);
        await new Promise((r) => setTimeout(r, 5));
      }
      forks()[i]!.releaseHold();
    };
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "Add the data files" });
    h.session().emitSessionInfo();
    write(dir, "huge.txt", Array.from({ length: 3500 }, (_, i) => `row ${i}`).join("\n") + "\n");
    write(dir, "small.txt", "one\ntwo\n");
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
    const first = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    expect(first.run).toMatchObject({ trigger: "auto", paths: ["huge.txt"] });
    await h.settle();
    expect(h.engine.state.gate.guide!.queued).toEqual(["small.txt"]);
    // A commit outside the app moves A while the run is out: its huge.txt line describes the old patch.
    write(dir, "other.txt", "outside\n");
    sh(dir, "add", "other.txt");
    sh(dir, "commit", "-qm", "outside");
    await h.engine.request({ type: "refresh", scope: ["review"] });
    await h.settle();
    await release(0);
    const stale = await runEnded(h, first.run.guideId, "failed");
    expect(stale.run.error).toBe(GUIDE_STALE);
    const next = await waitForEvent(h, "guide", (e) => e.run.guideId !== first.run.guideId && e.run.status === "running" && !e.file);
    expect(next.run).toMatchObject({ trigger: "auto", paths: ["small.txt"] });
    expect(guideLogs(h).find(([, m]) => m.startsWith(`guide ${next.run.guideId} started`))?.[1]).toBe(`guide ${next.run.guideId} started: auto, 1 file(s) (+queued 0), truncated 0, chain 2/3`);
    await release(1);
    await runEnded(h, next.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide!.files.map((f) => f.path)).toEqual(["small.txt"]);
    expect(h.engine.state.gate.guide).toMatchObject({ queued: [], missing: ["huge.txt"] });
  });

  it("guideAuto turned off stops an automatic chain (its files stay missing); a chain the user started goes on", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt), hold: isGuide(o) }));
    const forks = () => sides.filter((s) => isGuide(s.opts));
    const release = async (i: number) => {
      const deadline = Date.now() + WAIT_MS;
      while (forks()[i]?.holding !== true) {
        if (Date.now() > deadline) throw new Error(`fork ${i} never held`);
        await new Promise((r) => setTimeout(r, 5));
      }
      forks()[i]!.releaseHold();
    };
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "Add the data files" });
    h.session().emitSessionInfo();
    write(dir, "huge.txt", Array.from({ length: 3500 }, (_, i) => `row ${i}`).join("\n") + "\n");
    write(dir, "small.txt", "one\ntwo\n");
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
    const first = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    expect(first.run).toMatchObject({ trigger: "auto", paths: ["huge.txt"] });
    await h.settle();
    expect(h.engine.state.gate.guide!.queued).toEqual(["small.txt"]);
    await h.engine.request({ type: "set_settings", settings: { guideAuto: false } });
    await release(0);
    await runEnded(h, first.run.guideId, "done");
    await h.settle();
    expect(forks()).toHaveLength(1);
    expect(h.engine.state.gate.guide).toMatchObject({ run: { status: "done" }, queued: [], missing: ["small.txt"] });
    expect(guideLogs(h).find(([, m]) => m.startsWith(`guide ${first.run.guideId} started`))?.[1]).toBe(`guide ${first.run.guideId} started: auto, 1 file(s) (+queued 1), truncated 1, chain 1/3`);

    const user = await h.engine.request({ type: "guide_start", rewrite: true });
    expect(user.run).toMatchObject({ trigger: "user", paths: ["huge.txt"] });
    await release(1);
    await runEnded(h, user.run.guideId, "done");
    const next = await waitForEvent(h, "guide", (e) => e.run.guideId !== user.run.guideId && e.run.status === "running" && !e.file && e.run.trigger === "user");
    expect(next.run.paths).toEqual(["small.txt"]);
    await release(2);
    await runEnded(h, next.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide).toMatchObject({ queued: [], missing: [] });
  });

  it("A moves (part of a file committed outside, then a refresh): that file's guide goes though its B blob did not change; a run's line written meanwhile is dropped", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let hold = false;
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt), hold: hold && isGuide(o) }));
    const forks = () => sides.filter((s) => isGuide(s.opts));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    const UTIL = "function first(a) { return a[0]; }\nfunction last(a) { return a[a.length]; }\n";
    await h.engine.handle({ type: "send", text: "Change README and add util.js" });
    h.session().emitSessionInfo();
    write(dir, "README.md", "line1\nline2 changed\nline3\n");
    write(dir, "util.js", UTIL);
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
    await h.waitFor((s) => s.gate.guide?.run?.status === "done" && s.gate.guide.files.length === 2, "both written");
    const blob = h.engine.state.changedFiles.find((f) => f.path === "util.js")!.blob;

    // The user commits util.js's first function only (`git add -p`), outside the app; the worktree keeps both.
    const commitPart = (content: string, message: string) => {
      write(dir, "util.js", content);
      sh(dir, "add", "util.js");
      sh(dir, "commit", "-qm", message);
      write(dir, "util.js", UTIL);
    };
    commitPart("function first(a) { return a[0]; }\n", "first");
    await h.engine.request({ type: "refresh", scope: ["review"] });
    await h.settle();
    const util = h.engine.state.changedFiles.find((f) => f.path === "util.js")!;
    expect([util.status, util.blob]).toEqual(["M", blob]); // the same B, another round diff
    expect(h.engine.state.gate.guide).toMatchObject({ missing: ["util.js"] });
    expect(h.engine.state.gate.guide!.files.map((f) => f.path)).toEqual(["README.md"]);
    expect((await h.engine.request({ type: "select_file", path: "util.js" })).guide).toBeUndefined();

    // A run started now, and A moves again before it answers: its line describes the old patch — dropped.
    hold = true;
    const run = await h.engine.request({ type: "guide_start" });
    expect(run.run.paths).toEqual(["util.js"]);
    commitPart("function last(a) { return a[a.length]; }\n", "last instead");
    await h.engine.request({ type: "refresh", scope: ["review"] });
    const deadline = Date.now() + WAIT_MS;
    while (forks()[1]?.holding !== true) {
      if (Date.now() > deadline) throw new Error("the fork never held");
      await new Promise((r) => setTimeout(r, 5));
    }
    forks()[1]!.releaseHold();
    // §79.2: every file line it wrote came too late — the run failed "stale", so the clients offer "다시".
    const stale = await runEnded(h, run.run.guideId, "failed");
    expect(stale.run.error).toBe(GUIDE_STALE);
    expect(guideLogs(h).at(-1)).toEqual(["warn", `guide ${run.run.guideId} failed: stale — written 0/1, dropped 1 (stale), overview yes, order yes, $0.0020`]);
    await h.settle();
    expect(h.engine.state.gate.guide).toMatchObject({ missing: ["util.js"] });
    expect(h.engine.state.gate.guide!.files.map((f) => f.path)).toEqual(["README.md"]);
  });

  it("an automatic chain is at most 3 runs (the rest stay missing); one the user starts writes every file", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    const { h, sides } = setup((o) => ({ text: answerFor(o.prompt) }));
    const forks = () => sides.filter((s) => isGuide(s.opts));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "Add the data files" });
    h.session().emitSessionInfo();
    // 2 500 lines each: one file per run.
    const rows = Array.from({ length: 2500 }, (_, i) => `row ${i}`).join("\n") + "\n";
    const names = ["a", "b", "c", "d", "e", "f", "g"].map((n) => `${n}.txt`);
    for (const n of names) write(dir, n, rows);
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-1" });
    await h.waitFor((s) => s.gate.guide?.run?.status === "done" && s.gate.guide.files.length === GUIDE_AUTO_RUNS, "the chain ended");
    await h.settle();
    expect(forks()).toHaveLength(GUIDE_AUTO_RUNS);
    expect(h.engine.state.gate.guide).toMatchObject({ queued: [], missing: names.slice(GUIDE_AUTO_RUNS) });

    const user = await h.engine.request({ type: "guide_start" });
    expect(user.run).toMatchObject({ trigger: "user", paths: ["d.txt"] });
    await h.waitFor((s) => s.gate.guide?.run?.status === "done" && s.gate.guide.files.length === names.length, "the user's chain ended");
    await h.settle();
    expect(forks()).toHaveLength(names.length); // 4 runs: no cap
    expect(h.engine.state.gate.guide).toMatchObject({ queued: [], missing: [] });
  });

  it("the guide's fork runs beside the side questions: it starts while three run, and a third question is not refused for it", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let holdGuide = false;
    const { h, sides } = setup((o) => (isGuide(o) ? { text: answerFor(o.prompt), hold: holdGuide } : { text: "an answer", hold: true }));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "Change README and add util.js" });
    h.session().emitSessionInfo();
    h.session().emitTurnEnd({ toolFiles: [], lastUuid: "uuid-0" });
    await h.waitFor((s) => s.gate.canSend, "turn 0");
    const threads: string[] = [];
    for (const q of ["q1", "q2", "q3"]) threads.push((await h.engine.request({ type: "side_ask", question: q })).thread.id);
    await reviewedTurn(h, dir, false);
    const run = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    expect(run.run.trigger).toBe("auto");
    await runEnded(h, run.run.guideId, "done");

    // While the guide writes, the user asks three questions: none is refused side_limit; a fourth is.
    for (const t of threads) await h.engine.request({ type: "side_cancel", threadId: t });
    holdGuide = true;
    const held = await h.engine.request({ type: "guide_start", rewrite: true });
    for (const q of ["q4", "q5", "q6"]) await h.engine.request({ type: "side_ask", question: q });
    await expect(h.engine.request({ type: "side_ask", question: "q7" })).rejects.toThrow(/side_limit/);
    expect(sides.filter((s) => isGuide(s.opts))).toHaveLength(2);
    await h.engine.request({ type: "guide_cancel", guideId: held.run.guideId });
    await runEnded(h, held.run.guideId, "cancelled");
  });

  it("restore: a run that was running has failed (ReviewGate was closed); a file whose blob changed meanwhile is dropped; no automatic start", async () => {
    const dir = makeSideRepo("rg-guide");
    dirs.push(dir);
    let hold = false;
    const { h } = setup((o) => ({ text: answerFor(o.prompt), hold: hold && isGuide(o) }));
    await h.hello({ guideAuto: true });
    await h.open(dir);
    await reviewedTurn(h, dir);
    const first = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    await runEnded(h, first.run.guideId, "done");
    hold = true;
    const held = await h.engine.request({ type: "guide_start", rewrite: true });
    await reviewFile(dir, (f) => f.guide?.run?.guideId === held.run.guideId && f.guide.files.length === 2);
    await h.engine.dispose();
    harnesses.splice(harnesses.indexOf(h), 1);
    write(dir, "README.md", "line1\nline2 changed while closed\nline3\n");

    const { h: h2, sides: sides2 } = setup((o) => ({ text: answerFor(o.prompt) }));
    await h2.hello({ guideAuto: true });
    await h2.open(dir);
    const st = await h2.waitFor((s) => s.gate.guide?.run !== null && s.gate.guide?.run !== undefined, "restored guide");
    expect(st.gate.guide!.run).toMatchObject({ guideId: held.run.guideId, status: "failed", error: "interrupted (ReviewGate was closed)" });
    expect(st.gate.guide!.files.map((f) => f.path)).toEqual(["util.js"]);
    expect(st.gate.guide!.missing).toEqual(["README.md"]);
    expect(st.gate.guide!.overview).toEqual(["The change as a whole."]);
    await new Promise((r) => setTimeout(r, 50));
    expect(h2.ofType("guide")).toEqual([]);
    expect(sides2).toHaveLength(0);
    expect(guideLogs(h2)).toEqual([["info", "guide restored: fresh 1, missing 1 — no auto run"]]);
  });
});

// ---------------------------------------------------------------- a terminal chat's collection (§57)

describe("§79 after a terminal chat's collection", () => {
  it("the automatic run follows a terminal turn too", async () => {
    const dir = makeSideRepo("rg-guide-term");
    const config = realpathSync(makeTempDir("rg-guide-config"));
    const bin = realpathSync(makeTempDir("rg-guide-bin"));
    const data = realpathSync(makeTempDir("rg-guide-data"));
    dirs.push(dir, config, bin, data);
    const claude = makeFakeClaude(bin);
    const sides: FakeSide[] = [];
    const h = makeHarness({
      platform: { ...fakePlatform, isWindows: process.platform === "win32" },
      env: { CLAUDE_CONFIG_DIR: config },
      managedPolicy: () => NO_MANAGED_POLICY,
      dataDir: data,
      sideQueryFactory: (o) => {
        const f = new FakeSide(o, (q) => ({ text: answerFor(q.prompt) }));
        sides.push(f);
        return f;
      },
    });
    harnesses.push(h);
    await h.engine.handle({ type: "hello", protocolVersion: 2, client: "mac", settings: { budget: { maxFiles: 0, maxLines: 0 }, ignorePatterns: [], autoAllowTools: [], loadUserSettings: false, systemPromptAppend: "", claudePath: claude, ghHost: "github.com", guideAuto: true } });
    await h.settle();
    await h.open(dir);
    await h.engine.handle({ type: "session_new", kind: "terminal" });
    await h.waitFor((st) => st.session.terminal !== undefined && st.session.open, "terminal chat");
    const sessionId = h.engine.state.sessions.currentId!;
    const ev = await h.engine.request({ type: "terminal_spec", sessionId });
    const settings = JSON.parse(ev.argv[ev.argv.indexOf("--settings") + 1]!) as { hooks: { Stop: { hooks: { url: string }[] }[] } };
    const url = settings.hooks.Stop[0]!.hooks[0]!.url;
    const hook = async (body: Record<string, unknown>) => {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-ReviewGate-Token": ev.env.RG_HOOK_TOKEN! }, body: JSON.stringify({ session_id: ev.sessionId, cwd: ev.cwd, transcript_path: "/dev/null", permission_mode: "default", ...body }) });
      expect(res.status).toBe(200);
      return res.json();
    };
    const call = { tool_name: "Write", tool_input: { file_path: "notes.txt", content: "note\n" }, tool_use_id: "w-1", prompt_id: "p1" };
    await hook({ hook_event_name: "UserPromptSubmit", prompt: "add a note", prompt_id: "p1" });
    write(dir, "notes.txt", "note\n");
    await hook({ hook_event_name: "PreToolUse", ...call });
    await hook({ hook_event_name: "PostToolUse", ...call, tool_response: { type: "create", filePath: join(dir, "notes.txt") } });
    await hook({ hook_event_name: "Stop", stop_hook_active: false });
    await h.waitFor((st) => st.gate.phase === "reviewing" && st.changedFiles.some((f) => f.path === "notes.txt"), "terminal turn collected");
    const run = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    expect(run.run).toMatchObject({ trigger: "auto", paths: ["notes.txt"] });
    await runEnded(h, run.run.guideId, "done");
    await h.settle();
    expect(h.engine.state.gate.guide!.files.map((f) => [f.path, f.summary])).toEqual([["notes.txt", "notes.txt summary"]]);
    expect(sides[0]!.opts).toMatchObject({ effort: "low", allowWeb: false, persistSession: false });
  });

  it("a guide fork whose CLI never answers holds nothing: the next prompt, guide_cancel, a new chat and the engine's stop all go on", async () => {
    const dir = makeSideRepo("rg-guide-silent");
    const config = realpathSync(makeTempDir("rg-guide-config"));
    const bin = realpathSync(makeTempDir("rg-guide-bin"));
    const data = realpathSync(makeTempDir("rg-guide-data"));
    dirs.push(dir, config, bin, data);
    const claude = makeFakeClaude(bin);
    // The real SideQuery over an SDK query whose CLI never answers: no message, and its interrupt's control request is
    // never answered (the SDK waits for it with no limit); only the abort (SideQuery.dispose) ends it.
    const silent = (args: { options?: Options }): Query => {
      const signal = args.options!.abortController!.signal;
      const aborted = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
      aborted.catch(() => undefined);
      return { next: () => aborted, return: async () => ({ done: true, value: undefined }), [Symbol.asyncIterator]() { return this; }, interrupt: () => new Promise<never>(() => {}) } as unknown as Query;
    };
    let forks = 0;
    const h = makeHarness({
      platform: { ...fakePlatform, isWindows: process.platform === "win32" },
      env: { CLAUDE_CONFIG_DIR: config },
      managedPolicy: () => NO_MANAGED_POLICY,
      dataDir: data,
      sideQueryFactory: (o) => {
        forks++;
        return new SideQuery({ ...o, queryFn: silent as never });
      },
    });
    harnesses.push(h);
    await h.engine.handle({ type: "hello", protocolVersion: 2, client: "mac", settings: { budget: { maxFiles: 0, maxLines: 0 }, ignorePatterns: [], autoAllowTools: [], loadUserSettings: false, systemPromptAppend: "", claudePath: claude, ghHost: "github.com", guideAuto: true } });
    await h.settle();
    await h.open(dir);
    await h.engine.handle({ type: "session_new", kind: "terminal" });
    await h.waitFor((st) => st.session.terminal !== undefined && st.session.open, "terminal chat");
    const sessionId = h.engine.state.sessions.currentId!;
    const ev = await h.engine.request({ type: "terminal_spec", sessionId });
    const settings = JSON.parse(ev.argv[ev.argv.indexOf("--settings") + 1]!) as { hooks: { Stop: { hooks: { url: string }[] }[] } };
    const url = settings.hooks.Stop[0]!.hooks[0]!.url;
    const hook = async (body: Record<string, unknown>) => {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-ReviewGate-Token": ev.env.RG_HOOK_TOKEN! }, body: JSON.stringify({ session_id: ev.sessionId, cwd: ev.cwd, transcript_path: "/dev/null", permission_mode: "default", ...body }) });
      expect(res.status).toBe(200);
      return res.json() as Promise<{ hookSpecificOutput?: { additionalContext?: string } }>;
    };
    const call = { tool_name: "Write", tool_input: { file_path: "notes.txt", content: "note\n" }, tool_use_id: "w-1", prompt_id: "p1" };
    await hook({ hook_event_name: "UserPromptSubmit", prompt: "add a note", prompt_id: "p1" });
    write(dir, "notes.txt", "note\n");
    await hook({ hook_event_name: "PreToolUse", ...call });
    await hook({ hook_event_name: "PostToolUse", ...call, tool_response: { type: "create", filePath: join(dir, "notes.txt") } });
    await hook({ hook_event_name: "Stop", stop_hook_active: false });
    await h.waitFor((st) => st.gate.phase === "reviewing" && st.changedFiles.some((f) => f.path === "notes.txt"), "terminal turn collected");
    const run = await waitForEvent(h, "guide", (e) => e.run.status === "running" && !e.file);
    expect(forks).toBe(1);
    // The next prompt never waits for the guide.
    let t0 = Date.now();
    await hook({ hook_event_name: "UserPromptSubmit", prompt: "again", prompt_id: "p2" });
    await hook({ hook_event_name: "Stop", stop_hook_active: false });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(h.engine.state.gate.guide!.run).toMatchObject({ guideId: run.run.guideId, status: "running" });
    // "Stop the guide" ends it: the CLI's missing answer is waited for at most INTERRUPT_ANSWER_MS, then its process ends.
    t0 = Date.now();
    await h.engine.request({ type: "guide_cancel", guideId: run.run.guideId });
    expect(Date.now() - t0).toBeLessThan(INTERRUPT_ANSWER_MS + 5000);
    await runEnded(h, run.run.guideId, "cancelled");
    // Another run: the review's decisions go on beside it, and a new chat (every side query stopped on the main lane)
    // and the engine's stop are not held by it.
    await h.engine.request({ type: "guide_start", rewrite: true });
    const again = await waitForEvent(h, "guide", (e) => e.run.status === "running" && e.run.guideId !== run.run.guideId && !e.file);
    t0 = Date.now();
    await h.engine.request({ type: "reject", paths: ["notes.txt"] });
    expect(Date.now() - t0).toBeLessThan(5000);
    t0 = Date.now();
    await h.engine.request({ type: "session_new", kind: "terminal" });
    expect(Date.now() - t0).toBeLessThan(INTERRUPT_ANSWER_MS + 5000);
    expect(h.engine.state.gate.guide?.run?.status === "running" && h.engine.state.gate.guide.run.guideId === again.run.guideId).toBe(false);
    t0 = Date.now();
    await h.engine.dispose();
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(forks).toBe(2);
  }, 60_000);
});
