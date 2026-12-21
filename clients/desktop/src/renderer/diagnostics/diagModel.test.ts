// §85 on Windows — the pure part of the editor's diagnostics: which answer is the editor's, a diagnostic as a mark (1-based
// UTF-16 columns, the end exclusive, javac's empty range widened to the word), the counts, F8's next one.
import { describe, expect, it } from "vitest";
import type { Diagnostic } from "@reviewgate/engine";
import { answerFits, applyAnswer, countOf, isBuildPath, liveDim, isBuildSavePath, isDim, isLivePath, nextProblem, sourceLabel, toMark, wordRange, worstByLine, type Live } from "./diagModel";

const d = (p: Partial<Diagnostic>): Diagnostic => ({ line: 1, column: 1, endLine: 1, endColumn: 2, severity: "error", message: "m", source: "ts", ...p });
const live = (p: Partial<Live> = {}): Live => ({ path: "src/a.ts", version: "3", answered: null, status: "waiting", diagnostics: [], truncated: false, ...p });

describe("which files", () => {
  it("JS / TS / Vue are checked live; Java / Kotlin by the build", () => {
    for (const p of ["a.ts", "a.tsx", "a.mts", "a.cts", "a.js", "a.jsx", "a.mjs", "a.cjs", "App.vue", "A.TS"]) expect(isLivePath(p), p).toBe(true);
    for (const p of ["a.java", "a.kt", "a.json", "a.d", "vue", "a.ts.bak"]) expect(isLivePath(p), p).toBe(false);
    expect(isBuildPath("src/App.java")).toBe(true);
    expect(isBuildPath("build.gradle.kts")).toBe(true);
    expect(isBuildSavePath("build.gradle.kts")).toBe(false);
    expect(isBuildSavePath("src/App.kt")).toBe(true);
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
  });
});

describe("counts, gutter, F8", () => {
  const list = [d({ line: 3, column: 5 }), d({ line: 3, severity: "warning" }), d({ line: 7, severity: "warning" }), d({ line: 9, severity: "info" })];

  it("counts errors and warnings, not hints", () => {
    expect(countOf(list)).toEqual({ errors: 1, warnings: 2 });
  });

  it("puts the worst of each line in the gutter", () => {
    expect([...worstByLine(list)]).toEqual([[3, "error"], [7, "warning"], [9, "info"]]);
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
