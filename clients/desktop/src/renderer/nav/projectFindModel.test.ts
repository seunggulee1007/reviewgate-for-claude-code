// §47 on Windows — the Find in project panel's rules: the search key, when typing searches, the pattern the rows are
// marked with (match case, words, regular expression), the matches by file and the summary line, as the Mac's.
import { describe, expect, it } from "vitest";
import { findKey, findPattern, findSummary, firstColumn, groupMatches, markedLine, matchRanges, regexProblem, regexProblemText, typingSearches, type FindOptions } from "./projectFindModel";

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

  it("whole words: \\b(?:…)\\b around the query", () => {
    const p = findPattern("cart", { ...plain, wholeWord: true });
    expect(p?.source).toBe("\\b(?:cart)\\b");
    expect(matchRanges("cart carts mycart cart_x (cart)", p)).toEqual([[0, 4], [26, 30]]);
  });

  it("a regular expression is the pattern itself (words around its alternatives too)", () => {
    expect(matchRanges("get1 set22 put", findPattern("[gs]et\\d+", { ...plain, regex: true }))).toEqual([[0, 4], [5, 10]]);
    expect(matchRanges("foo bar foobar", findPattern("foo|bar", { ...plain, regex: true, wholeWord: true }))).toEqual([[0, 3], [4, 7]]);
    expect(findPattern("(", { ...plain, regex: true })).toBeNull();
    expect(findPattern("", plain)).toBeNull();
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

  it("the column a match opens at: its first match, 1-based (1 when none)", () => {
    expect(firstColumn("    CartService x", findPattern("service", plain))).toBe(9);
    expect(firstColumn("nothing", findPattern("cart", plain))).toBe(1);
  });
});

describe("regexProblem", () => {
  it("JavaScript's reason, without its lead; null for a pattern", () => {
    expect(regexProblem("a(b")).toMatch(/group|\)/i);
    expect(regexProblem("a(b")).not.toMatch(/^Invalid regular expression/);
    expect(regexProblem("a(b)+")).toBeNull();
    expect(regexProblemText("Unterminated group")).toBe("Not a valid regular expression — Unterminated group");
    expect(regexProblemText(" ")).toBe("Not a valid regular expression");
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
