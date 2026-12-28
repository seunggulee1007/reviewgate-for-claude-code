import { describe, expect, it } from "vitest";
import { PLAIN_FIND, findPattern, type FindOptions } from "./findPattern";

const found = (query: string, text: string, options: Partial<FindOptions> = {}) =>
  findPattern(query, { ...PLAIN_FIND, ...options }).ranges(text).map((r) => text.slice(r.start, r.end));

describe("findPattern (Aa · W · .*)", () => {
  it("is a case-insensitive substring search with every switch off", () => {
    expect(found("user", "user User USER")).toEqual(["user", "User", "USER"]);
    expect(found("a.b", "axb a.b")).toEqual(["a.b"]);
    expect(found("aa", "aaaa")).toEqual(["aa", "aa"]);
    expect(found("   ", "a   b")).toEqual([]);
    expect(found("(", "f(x)")).toEqual(["("]);
  });

  it("matches case", () => {
    expect(found("user", "user User", { caseSensitive: true })).toEqual(["user"]);
  });

  it("matches whole words, Hangul too", () => {
    expect(found("id", "userId id ids Id", { wholeWord: true })).toEqual(["id", "Id"]);
    expect(found("주문", "주문 요약 주문서", { wholeWord: true })).toEqual(["주문"]);
    expect(found("a.b", "a.b axb", { wholeWord: true })).toEqual(["a.b"]);
    expect(found("a|ab", "ab cab", { wholeWord: true, regex: true })).toEqual(["ab"]);
  });

  it("takes a regular expression, per line, without empty matches", () => {
    expect(found("user\\w+", "userId = UserName", { regex: true })).toEqual(["userId", "UserName"]);
    expect(found("^let", "let a\nlet b", { regex: true })).toHaveLength(2);
    expect(found("x*", "abc", { regex: true })).toEqual([]);
    expect(found("a\\-b", "a-b", { regex: true })).toEqual(["a-b"]); // a loose escape `u` refuses
  });

  it("says why an invalid expression finds nothing", () => {
    for (const query of ["(", "a)(b", "[z"]) {
      const pattern = findPattern(query, { caseSensitive: false, wholeWord: true, regex: true });
      expect(pattern.error).toBeTruthy();
      expect(pattern.ranges("a)(b ([z")).toEqual([]);
    }
    expect(findPattern("(").error).toBeNull();
  });
});
