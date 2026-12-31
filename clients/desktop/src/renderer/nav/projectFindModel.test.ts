// §47 on Windows — the Find in project panel's rules: the search key, when typing searches, the pattern the rows are
// marked with (match case, words, regular expression), the matches by file and the summary line, as the Mac's.
import { describe, expect, it } from "vitest";
import { findKey, findPattern, findSummary, firstColumn, groupMatches, lineColumn, markedLine, markedParts, matchRanges, regexJob, regexProblem, regexProblemText, shownLine, typingSearches, type FindOptions } from "./projectFindModel";

const plain: FindOptions = { caseSensitive: false, wholeWord: false, regex: false };
const m = (path: string, line: number, text = "x") => ({ path, line, text });

describe("findKey / typingSearches", () => {
  it("a key per query and switches", () => {
    expect(findKey("cart", plain)).toBe("cwrcart");
    expect(findKey("cart", { caseSensitive: true, wholeWord: true, regex: true })).toBe("CWRcart");
    expect(findKey("cart", { ...plain, regex: true })).not.toBe(findKey("cart", plain));
  });

  it("blank clears, one character waits for Enter, two search", () => {
    expect(typingSearches("")).toBe("clear");
    expect(typingSearches("   ")).toBe("clear");
    expect(typingSearches("a")).toBe("wait");
    expect(typingSearches(" a ")).toBe("wait");
    expect(typingSearches("ab")).toBe("search");
  });
});

describe("findPattern / matchRanges / markedLine", () => {
  it("a fixed string: escaped, case ignored unless asked", () => {
    expect(matchRanges("a.b axb A.B", findPattern("a.b", plain))).toEqual([[0, 3], [8, 11]]);
    expect(matchRanges("a.b axb A.B", findPattern("a.b", { ...plain, caseSensitive: true }))).toEqual([[0, 3]]);
    expect(matchRanges("(x) [y]", findPattern("[y]", plain))).toEqual([[4, 7]]);
  });

  it("whole words: the engine's rule — no letter, mark, digit or connector of any script on either side", () => {
    const p = findPattern("cart", { ...plain, wholeWord: true });
    expect(p?.flags).toContain("u");
    expect(matchRanges("cart carts mycart cart_x (cart)", p)).toEqual([[0, 4], [26, 30]]);
    const ko = findPattern("주문", { ...plain, wholeWord: true });
    expect(matchRanges("주문 x", ko)).toEqual([[0, 2]]);
    expect(matchRanges("가주문나 주문서 foo_주문 (주문)", ko)).toEqual([[17, 19]]);
    expect(firstColumn("  가주문나 (주문)", ko)).toBe(9);
    // A query that starts with a non-word character is found after a blank (as git finds it).
    expect(matchRanges("x (주문)", findPattern("(주문)", { ...plain, wholeWord: true }))).toEqual([[2, 6]]);
    // A loose escape `u` refuses: ASCII words without it.
    expect(matchRanges("a-b a-bc", findPattern("a\\-b", { ...plain, regex: true, wholeWord: true }))).toEqual([[0, 3]]);
    expect(findPattern("a)(b", { ...plain, regex: true, wholeWord: true })).toBeNull();
  });

  it("a regular expression is the pattern itself (words around its alternatives too)", () => {
    expect(matchRanges("get1 set22 put", findPattern("[gs]et\\d+", { ...plain, regex: true }))).toEqual([[0, 4], [5, 10]]);
    expect(matchRanges("foo bar foobar", findPattern("foo|bar", { ...plain, regex: true, wholeWord: true }))).toEqual([[0, 3], [4, 7]]);
    expect(matchRanges("cab ab", findPattern("a|ab", { ...plain, regex: true, wholeWord: true }))).toEqual([[4, 6]]);
    expect(findPattern("(", { ...plain, regex: true })).toBeNull();
    expect(findPattern("", plain)).toBeNull();
  });

  it("a regex's \\Q…\\E is quoted as the engine's PCRE reads it (no \\E: to the end)", () => {
    const re = { ...plain, regex: true };
    expect(matchRanges("abc a.c", findPattern("\\Qa.c\\E", re))).toEqual([[4, 7]]);
    expect(matchRanges("x foo(1)", findPattern("\\Qfoo(", re))).toEqual([[2, 6]]);
    expect(firstColumn("  abc a.c", findPattern("\\Qa.c", re))).toBe(7);
    expect(matchRanges("a.cd a.c", findPattern("\\Qa.c", { ...re, wholeWord: true }))).toEqual([[5, 8]]);
    expect(matchRanges("a+a+ aaa", findPattern("\\Qa+\\E{2}", re))).toEqual([]);
    expect(matchRanges("a++ aaa", findPattern("\\Qa+\\E{2}", re))).toEqual([[0, 3]]);
    expect(matchRanges("ab", findPattern("a\\Eb", re))).toEqual([[0, 2]]);
    // `\\\\Q` is a backslash, then Q.
    expect(findPattern("\\\\Qx", re)?.source).toBe("\\\\Qx");
    // In a character class the query is left as written (also a `]` there that does not close it).
    for (const query of ["[\\Q]a", "[\\Q]\\E]a", "[]\\Qa]", "[^]\\Qa]", "[[:alpha:]\\Qa]"]) expect(findPattern(query, re)?.source).toBe(new RegExp(query).source);
    // Not a regular expression: the text itself.
    expect(matchRanges("\\Qa\\E a", findPattern("\\Qa\\E", plain))).toEqual([[0, 5]]);
  });

  it("an empty match never loops, at most `limit` ranges", () => {
    expect(matchRanges("abc", findPattern("x*", { ...plain, regex: true }))).toEqual([]);
    expect(matchRanges("a".repeat(100), findPattern("a", plain), 5)).toHaveLength(5);
  });

  it("the row's line: no indent, the matches marked", () => {
    expect(markedLine("\t  return cart.total(cart);", findPattern("cart", plain))).toEqual([
      { text: "return ", mark: false },
      { text: "cart", mark: true },
      { text: ".total(", mark: false },
      { text: "cart", mark: true },
      { text: ");", mark: false },
    ]);
    expect(markedLine("  nothing here", findPattern("cart", plain))).toEqual([{ text: "nothing here", mark: false }]);
    expect(markedLine("", null)).toEqual([{ text: "", mark: false }]);
  });

  it("a regex result's marks come from the worker: the job is the wrapped source, the parts split at its ranges", () => {
    expect(regexJob(findPattern("주문", { ...plain, wholeWord: true })!)).toEqual({
      query: "(?<![\\p{L}\\p{M}\\p{N}\\p{Pc}])(?:주문)(?![\\p{L}\\p{M}\\p{N}\\p{Pc}])",
      options: { caseSensitive: false, wholeWord: false, regex: true },
    });
    expect(regexJob(findPattern("a.c", { ...plain, regex: true, caseSensitive: true })!).options.caseSensitive).toBe(true);
    expect(shownLine("\t  x y")).toBe("x y");
    expect(markedParts("x cart y", [[2, 6]])).toEqual([{ text: "x ", mark: false }, { text: "cart", mark: true }, { text: " y", mark: false }]);
    expect(markedParts("x", [])).toEqual([{ text: "x", mark: false }]);
  });

  it("the column a match opens at: its first match, 1-based (1 when none)", () => {
    expect(firstColumn("    CartService x", findPattern("service", plain))).toBe(9);
    expect(firstColumn("nothing", findPattern("cart", plain))).toBe(1);
  });

  it("a column in a cut line's text is moved to the line by its windowStart (1 stays 1: not found here)", () => {
    expect(lineColumn({ windowStart: 920 }, 5)).toBe(924);   // "…xx cart": text index 4 is line index 923
    expect(lineColumn({}, 5)).toBe(5);
    expect(lineColumn({ windowStart: 920 }, 1)).toBe(1);
  });
});

describe("regexProblem", () => {
  it("JavaScript's reason, without its lead; null for a pattern", () => {
    expect(regexProblem("a(b")).toMatch(/group|\)/i);
    expect(regexProblem("a(b")).not.toMatch(/^Invalid regular expression/);
    expect(regexProblem("a(b)+")).toBeNull();
    // PCRE's `\Q…\E` is no problem: it is sent.
    expect(regexProblem("\\Qfoo(")).toBeNull();
    expect(regexProblem("\\Q[a\\E")).toBeNull();
    expect(regexProblem("\\Qa\\E(")).not.toBeNull();
    expect(regexProblemText("Unterminated group")).toBe("Invalid regex: Unterminated group");
    expect(regexProblemText(" ")).toBe("Invalid regex");
  });
});

describe("groupMatches / findSummary", () => {
  it("by file in git's order, each match with its index among all", () => {
    const groups = groupMatches([m("src/A.java", 3), m("src/B.java", 1), m("src/A.java", 9), m("README.md", 2)]);
    expect(groups.map((g) => [g.path, g.name, g.folder, g.matches.map((x) => x.index)])).toEqual([
      ["src/A.java", "A.java", "src", [0, 2]],
      ["src/B.java", "B.java", "src", [1]],
      ["README.md", "README.md", "", [3]],
    ]);
  });

  it("\"12 matches in 3 files\", with what was left out", () => {
    const two = [m("a", 1), m("b", 2)];
    expect(findSummary({ matches: [], truncated: false }, 0)).toBe("No matches");
    expect(findSummary({ matches: two, truncated: false }, 2)).toBe("2 matches in 2 files");
    expect(findSummary({ matches: two, truncated: true }, 2)).toBe("2 matches in 2 files · only the first 2");
    expect(findSummary({ matches: two, truncated: true, timedOut: true }, 2)).toBe("2 matches in 2 files · stopped after 20 s");
  });
});
