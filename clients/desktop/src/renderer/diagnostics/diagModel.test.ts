// §85 on Windows — the pure part of the editor's diagnostics: which answer is the editor's, a diagnostic as a mark (1-based
// UTF-16 columns, the end exclusive, javac's empty range widened to the word), the counts, F8's next one.
import { describe, expect, it } from "vitest";
import type { Diagnostic } from "@reviewgate/engine";
import { allMarks, answerFits, applyAnswer, countOf, gutterOf, isBuildPath, liveDim, isBuildSavePath, isDim, isLivePath, lintCovers, lintTakes, nextProblem, noAnswer, sourceDim, sourceLabel, toMark, wordRange, type Live } from "./diagModel";

const d = (p: Partial<Diagnostic>): Diagnostic => ({ line: 1, column: 1, endLine: 1, endColumn: 2, severity: "error", message: "m", source: "ts", ...p });
const live = (p: Partial<Live> = {}): Live => ({ path: "src/a.ts", version: "3", answered: null, status: "waiting", diagnostics: [], truncated: false, eslint: noAnswer(), ...p });

describe("which files", () => {
  it("JS / TS / Vue are checked live; Java / Kotlin by the build", () => {
    for (const p of ["a.ts", "a.tsx", "a.mts", "a.cts", "a.js", "a.jsx", "a.mjs", "a.cjs", "App.vue", "A.TS"]) expect(isLivePath(p), p).toBe(true);
    for (const p of ["a.java", "a.kt", "a.json", "a.d", "vue", "a.ts.bak"]) expect(isLivePath(p), p).toBe(false);
    expect(isBuildPath("src/App.java")).toBe(true);
    expect(isBuildPath("build.gradle.kts")).toBe(true);
    expect(isBuildSavePath("build.gradle.kts")).toBe(false);
    expect(isBuildSavePath("src/App.kt")).toBe(true);
  });

  it("ESLint: JavaScript always, TypeScript / Vue when the config takes them, only while allowed and installed (§85.9)", () => {
    const lint = { config: ".eslintrc.json", version: "8.57.0", allowed: true };
    expect(lintCovers(lint, "src/a.js")).toBe(true);
    expect(lintCovers(lint, "src/a.cjs")).toBe(true);
    expect(lintCovers(lint, "src/a.ts")).toBe(false); // a legacy config without a TypeScript parser
    expect(lintCovers(lint, "src/App.vue")).toBe(false);
    expect(lintCovers({ ...lint, ts: true, vue: true }, "src/a.tsx")).toBe(true);
    expect(lintCovers({ ...lint, ts: true, vue: true }, "src/App.vue")).toBe(true);
    expect(lintCovers({ ...lint, allowed: false }, "src/a.js")).toBe(false);
    expect(lintCovers({ ...lint, unavailable: "not installed" }, "src/a.js")).toBe(false);
    expect(lintCovers(undefined, "src/a.js")).toBe(false);
    expect(lintCovers(lint, "src/App.java")).toBe(false);
    expect(lintTakes({ ts: true }, "src/a.mts")).toBe(true); // asked before it is allowed: the offer's file
  });
});

describe("the answer the editor shows (§85.1)", () => {
  it("fits only the path and the version the editor has now", () => {
    expect(answerFits(live(), { path: "src/a.ts", version: "3" })).toBe(true);
    expect(answerFits(live(), { path: "src/a.ts", version: "2" })).toBe(false); // an older text's
    expect(answerFits(live(), { path: "src/b.ts", version: "3" })).toBe(false); // another file's
    expect(answerFits(live(), { path: "src\\a.ts", version: "3" })).toBe(false); // as sent, exactly
    expect(answerFits(null, { path: "src/a.ts", version: "3" })).toBe(false);
  });

  it("ok replaces the marks; starting / timeout / failed keep the last ones; unavailable shows none", () => {
    const was = live({ status: "ok", diagnostics: [d({ message: "old" })] });
    const now = [d({ message: "new" })];
    expect(applyAnswer(was, { status: "ok", diagnostics: now, truncated: true })).toMatchObject({ status: "ok", diagnostics: now, truncated: true });
    for (const status of ["starting", "timeout", "failed"] as const) expect(applyAnswer(was, { status, diagnostics: [] }).diagnostics).toBe(was.diagnostics);
    expect(applyAnswer(was, { status: "unavailable", diagnostics: [] }).diagnostics).toEqual([]);
    expect(isDim("timeout")).toBe(true);
    expect(isDim("failed")).toBe(true);
    expect(isDim("starting")).toBe(false);
    expect(isDim("ok")).toBe(false);
  });

  it("keeps each source's marks apart: an answer replaces its own source's only (§85.10)", () => {
    const ts = [d({ message: "ts", line: 4 })];
    const es = [d({ message: "es", line: 2, severity: "warning", source: "eslint", code: "no-var" })];
    const both = applyAnswer(applyAnswer(live(), { source: "ts", status: "ok", diagnostics: ts }), { source: "eslint", status: "ok", diagnostics: es });
    expect(both.diagnostics).toBe(ts);
    expect(both.eslint).toMatchObject({ answered: "3", status: "ok", diagnostics: es });
    // A newer text: tsserver answers first — ESLint's marks of the older text stay, dimmed, until its own answer.
    const typed = applyAnswer({ ...both, version: "4" }, { source: "ts", status: "ok", diagnostics: [] });
    expect(typed.eslint.diagnostics).toBe(es);
    expect(sourceDim(typed.eslint, typed.version)).toBe(true);
    expect(liveDim(typed)).toBe(false);
    const linted = applyAnswer(typed, { source: "eslint", status: "ok", diagnostics: [] });
    expect(linted.eslint.diagnostics).toEqual([]);
    // ESLint's timeout dims only its own marks, with its words; unavailable shows none of them.
    const late = applyAnswer(both, { source: "eslint", status: "timeout", diagnostics: [], error: "ESLint took longer than 30 s" });
    expect(late.eslint).toMatchObject({ status: "timeout", diagnostics: es, error: "ESLint took longer than 30 s" });
    expect(sourceDim(late.eslint, late.version)).toBe(true);
    expect(liveDim(late)).toBe(false);
    expect(applyAnswer(both, { source: "eslint", status: "unavailable", diagnostics: [] }).eslint.diagnostics).toEqual([]);
    expect(applyAnswer(both, { source: "eslint", status: "unavailable", diagnostics: [] }).diagnostics).toBe(ts);
  });

  it("counts and lists both sources as one list, the same array while neither changes", () => {
    const ts = [d({ message: "ts", line: 4 }), d({ message: "hint", line: 1, severity: "info" })];
    const es = [d({ message: "parse", line: 9, source: "eslint" }), d({ message: "es", line: 2, severity: "warning", source: "eslint" })]; // as the engine orders them
    const both = { diagnostics: ts, eslint: { ...noAnswer(), diagnostics: es } };
    expect(allMarks(both).map((x) => x.message)).toEqual(["ts", "parse", "es", "hint"]);
    expect(allMarks(both)).toBe(allMarks({ ...both }));
    expect(allMarks({ diagnostics: ts, eslint: noAnswer() })).toBe(ts);
    expect(allMarks({ diagnostics: [], eslint: { ...noAnswer(), diagnostics: es } })).toBe(es);
  });

  it("dims the marks while the text has changed since the answer they are for", () => {
    const answered = applyAnswer(live(), { status: "ok", diagnostics: [d({})] });
    expect(answered.answered).toBe("3");
    expect(liveDim(answered)).toBe(false);
    expect(liveDim({ ...answered, version: "4" })).toBe(true); // typed: the next answer is pending
    expect(liveDim({ ...answered, version: "4", diagnostics: [] })).toBe(false); // nothing to dim
    expect(liveDim(applyAnswer({ ...answered, version: "4" }, { status: "ok", diagnostics: [d({})] }))).toBe(false);
    expect(liveDim(applyAnswer(answered, { status: "timeout", diagnostics: [] }))).toBe(true);
  });
});

describe("a diagnostic as a mark (§85.2)", () => {
  const text = ["const a: number = 'x';", "\tfoo.bar(1);", "", "const 한글 = 1; // 😀 x"];
  const at = (n: number) => text[n - 1] ?? "";

  it("keeps the wire's 1-based UTF-16 columns and the exclusive end", () => {
    expect(toMark(d({ line: 1, column: 7, endLine: 1, endColumn: 8, code: "2322" }), text.length, at)).toEqual({ startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 8, severity: "error", message: "m", source: "ts", code: "2322" });
    // After an astral character (two UTF-16 units) the column counts both: the "x" after "😀 " is column 21, not 20.
    expect(at(4).slice(20, 21)).toBe("x");
    expect(toMark(d({ line: 4, column: 21, endLine: 4, endColumn: 22 }), text.length, at)).toMatchObject({ startColumn: 21, endColumn: 22 });
  });

  it("widens an empty range (javac's) to the word at the column, or the whole line at column 1", () => {
    expect(toMark(d({ line: 2, column: 2, endLine: 2, endColumn: 2, source: "javac" }), text.length, at)).toMatchObject({ startColumn: 2, endColumn: 5 }); // "foo" after a tab
    expect(toMark(d({ line: 2, column: 6, endLine: 2, endColumn: 6, source: "javac" }), text.length, at)).toMatchObject({ startColumn: 6, endColumn: 9 }); // "bar"
    expect(toMark(d({ line: 2, column: 1, endLine: 2, endColumn: 1, source: "javac" }), text.length, at)).toMatchObject({ startColumn: 1, endColumn: 13 });
    expect(toMark(d({ line: 4, column: 7, endLine: 4, endColumn: 7, source: "kotlinc" }), text.length, at)).toMatchObject({ startColumn: 7, endColumn: 9 }); // "한글"
  });

  it("the word at a column: inside, after a dot, right after it, on punctuation, past the end", () => {
    expect(wordRange("foo.bar(1);", 5)).toEqual([5, 8]);
    expect(wordRange("foo.bar(1);", 4)).toEqual([5, 8]); // javac's caret on the dot: the member after it
    expect(wordRange("foo(1);", 4)).toEqual([1, 4]); // just after "foo"
    expect(wordRange("a + b", 3)).toEqual([3, 4]); // "+": that character
    expect(wordRange("abc", 9)).toEqual([1, 4]); // past the end: the last word
    expect(wordRange("x = ;", 6)).toEqual([5, 6]);
    expect(wordRange("", 1)).toEqual([1, 2]); // an empty line: one column, never an empty range
    expect(wordRange("", 5)).toEqual([1, 2]);
  });

  it("keeps lines inside the text", () => {
    expect(toMark(d({ line: 99, column: 3, endLine: 120, endColumn: 4 }), text.length, at)).toMatchObject({ startLineNumber: 4, endLineNumber: 4 });
    expect(toMark(d({ line: 0, column: 0, endLine: 0, endColumn: 0 }), text.length, at)).toMatchObject({ startLineNumber: 1, startColumn: 1, endColumn: 23 });
    expect(toMark(d({ line: 1, column: 5, endLine: 2, endColumn: 3 }), text.length, at)).toMatchObject({ startLineNumber: 1, startColumn: 5, endLineNumber: 2, endColumn: 3 });
  });

  it("names the source as the header does", () => {
    expect(sourceLabel({ source: "ts", code: "2322" })).toBe("ts(2322)");
    expect(sourceLabel({ source: "javac" })).toBe("javac");
    expect(sourceLabel({ source: "eslint", code: "no-var" })).toBe("eslint(no-var)");
    expect(sourceLabel({ source: "eslint" })).toBe("eslint"); // a parse error has no rule
  });
});

describe("counts, gutter, F8", () => {
  const list = [d({ line: 3, column: 5 }), d({ line: 3, severity: "warning" }), d({ line: 7, severity: "warning" }), d({ line: 9, severity: "info" })];

  it("counts errors and warnings, not hints", () => {
    expect(countOf(list)).toEqual({ errors: 1, warnings: 2 });
  });

  it("puts the worst of each line in the gutter, dimmed only when all its marks are", () => {
    expect([...gutterOf(list.map((x) => ({ ...x, dim: false })))]).toEqual([[3, { worst: "error", dim: false }], [7, { worst: "warning", dim: false }], [9, { worst: "info", dim: false }]]);
    const mixed = [{ line: 2, severity: "warning" as const, dim: true }, { line: 2, severity: "error" as const, dim: false }, { line: 5, severity: "error" as const, dim: true }];
    expect([...gutterOf(mixed)]).toEqual([[2, { worst: "error", dim: false }], [5, { worst: "error", dim: true }]]);
  });

  it("goes to the next / previous problem round the end, past the hints", () => {
    expect(nextProblem(list, { line: 1, column: 1 })).toMatchObject({ line: 3, column: 1 });
    expect(nextProblem(list, { line: 3, column: 1 })).toMatchObject({ line: 3, column: 5 });
    expect(nextProblem(list, { line: 8, column: 1 })).toMatchObject({ line: 3, column: 1 }); // round the end; line 9 is a hint
    expect(nextProblem(list, { line: 3, column: 1 }, true)).toMatchObject({ line: 7 });
    expect(nextProblem([d({ line: 2, severity: "info" })], { line: 5, column: 1 })).toMatchObject({ line: 2 });
    expect(nextProblem([], { line: 1, column: 1 })).toBeNull();
  });
});
