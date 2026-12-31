import { spawnSync } from "node:child_process";
import { chmodSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getGitPath, setGitPath } from "../src/git/exec.js";
import { lineWindow, NO_FILES_PATHSPEC, PROJECT_FILE_MAX_BYTES, PROJECT_FILE_MAX_LINES, PROJECT_SEARCH_LINE_MAX, searchProject } from "../src/files/browse.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §47: `project_file` / `project_search` — any file of the project, read-only. */
function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-browse"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, ".gitignore", "build/\n");
  write(dir, "src/main/java/CartService.java", "class CartService {\n  void cartId() {}\n  // 장바구니 조회\n}\n");
  write(dir, "src/main/java/Cart.java", "class Cart {\r\n  String cart;\r\n}\r\n");
  write(dir, "README.md", "Cart docs\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  write(dir, "notes/untracked.txt", "cart in an untracked file\n");
  write(dir, "build/out.txt", "cart in an ignored file\n");
  return dir;
}

const dirs: string[] = [];
const harnesses: Harness[] = [];
const track = (d: string): string => {
  dirs.push(d);
  return d;
};
async function opened(): Promise<{ h: Harness; dir: string }> {
  const dir = track(makeRepo());
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

describe("§47 project_file", () => {
  it("reads tracked and untracked files as lines, CRLF split, the last empty line dropped", async () => {
    const { h } = await opened();
    const r = await h.engine.request({ type: "project_file", path: "src/main/java/CartService.java" });
    expect(r).toMatchObject({ type: "project_file", path: "src/main/java/CartService.java", isBinary: false, truncated: false });
    expect(r.lines).toEqual(["class CartService {", "  void cartId() {}", "  // 장바구니 조회", "}"]);
    expect((await h.engine.request({ type: "project_file", path: "src/main/java/Cart.java" })).lines).toEqual(["class Cart {", "  String cart;", "}"]);
    expect((await h.engine.request({ type: "project_file", path: "notes/untracked.txt" })).lines).toEqual(["cart in an untracked file"]);
  });

  it("refuses paths outside the repository, under .git, directories and missing files", async () => {
    const { h, dir } = await opened();
    const outside = track(realpathSync(makeTempDir("rg-browse-out")));
    write(outside, "secret.txt", "secret\n");
    symlinkSync(join(outside, "secret.txt"), join(dir, "link.txt"));
    await expect(h.engine.request({ type: "project_file", path: "../x" })).rejects.toThrow(/invalid_path/);
    await expect(h.engine.request({ type: "project_file", path: "/etc/hosts" })).rejects.toThrow(/invalid_path/);
    await expect(h.engine.request({ type: "project_file", path: ".git/config" })).rejects.toThrow(/invalid_path/);
    await expect(h.engine.request({ type: "project_file", path: "link.txt" })).rejects.toThrow(/invalid_path/);
    await expect(h.engine.request({ type: "project_file", path: "src/main" })).rejects.toThrow(/not_a_file/);
    await expect(h.engine.request({ type: "project_file", path: "nope.txt" })).rejects.toThrow(/file_not_found/);
  });

  it("sends at most 20 000 lines (truncated) and no lines of a binary file", async () => {
    const { h, dir } = await opened();
    write(dir, "big.txt", Array.from({ length: PROJECT_FILE_MAX_LINES + 5 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
    write(dir, "blob.bin", Buffer.from([1, 2, 0, 3]));
    const big = await h.engine.request({ type: "project_file", path: "big.txt" });
    expect(big.lines).toHaveLength(PROJECT_FILE_MAX_LINES);
    expect(big.lines.at(-1)).toBe(`line ${PROJECT_FILE_MAX_LINES}`);
    expect(big.truncated).toBe(true);
    expect(await h.engine.request({ type: "project_file", path: "blob.bin" })).toMatchObject({ lines: [], isBinary: true, size: 4 });
  });

  it("a file past the byte cap without a newline in it (a minified bundle) shows what was read, not an empty file", async () => {
    const { h, dir } = await opened();
    write(dir, "bundle.min.js", "x".repeat(PROJECT_FILE_MAX_BYTES + 10));
    const min = await h.engine.request({ type: "project_file", path: "bundle.min.js" });
    expect(min.lines).toHaveLength(1);
    expect(min.lines[0]!.length).toBe(PROJECT_FILE_MAX_BYTES);
    expect(min.truncated).toBe(true);
  });
});

describe("§47 project_search", () => {
  it("finds a fixed string ignoring case in tracked and untracked files, never ignored ones", async () => {
    const { h } = await opened();
    const r = await h.engine.request({ type: "project_search", query: "CART" });
    expect(r.query).toBe("CART");
    expect(r.truncated).toBe(false);
    const paths = new Set(r.matches.map((m) => m.path));
    expect(paths).toEqual(new Set(["README.md", "src/main/java/Cart.java", "src/main/java/CartService.java", "notes/untracked.txt"]));
    expect(r.matches).toContainEqual({ path: "src/main/java/Cart.java", line: 2, text: "  String cart;" });
    expect((await h.engine.request({ type: "project_search", query: "장바구니" })).matches).toEqual([
      { path: "src/main/java/CartService.java", line: 3, text: "  // 장바구니 조회" },
    ]);
  });

  it("caseSensitive, wholeWord, limit and a pattern git would read as an option", async () => {
    const { h, dir } = await opened();
    expect((await h.engine.request({ type: "project_search", query: "Cart", caseSensitive: true })).matches.every((m) => m.text.includes("Cart"))).toBe(true);
    const words = await h.engine.request({ type: "project_search", query: "cart", wholeWord: true });
    expect(words.matches.map((m) => m.text)).not.toContain("  void cartId() {}");
    expect(words.matches.length).toBeGreaterThan(0);
    const capped = await h.engine.request({ type: "project_search", query: "cart", limit: 2 });
    expect(capped.matches).toHaveLength(2);
    expect(capped.truncated).toBe(true);
    write(dir, "flags.txt", "use -n here\n");
    expect((await h.engine.request({ type: "project_search", query: "-n" })).matches).toEqual([{ path: "flags.txt", line: 1, text: "use -n here" }]);
    expect((await h.engine.request({ type: "project_search", query: "no such text anywhere" })).matches).toEqual([]);
  });

  it("refuses an empty query and one holding a newline", async () => {
    const { h } = await opened();
    await expect(h.engine.request({ type: "project_search", query: "  " })).rejects.toThrow(/empty_query/);
    await expect(h.engine.request({ type: "project_search", query: "a\nb" })).rejects.toThrow(/invalid_query/);
  });

  it("a long line comes back as a window around its first match", async () => {
    const long = "x".repeat(1000) + "needle" + "y".repeat(1000);
    const w = lineWindow(long, "NEEDLE", false);
    expect(w.startsWith("…")).toBe(true);
    expect(w.endsWith("…")).toBe(true);
    expect(w).toContain("needle");
    expect(w.length).toBeLessThanOrEqual(PROJECT_SEARCH_LINE_MAX + 2);
    expect(lineWindow("short needle", "needle", true)).toBe("short needle");
  });

  it("regex: a Perl-compatible pattern, with caseSensitive and wholeWord; without it the same text is a fixed string", async () => {
    const { h, dir } = await opened();
    write(dir, "re.txt", "abc\na.c\nfoo_bar\nFOO_BAR\nfoo_barbaz\nid 42\n");
    const texts = async (cmd: Record<string, unknown>) =>
      (await h.engine.request({ type: "project_search", query: "", ...cmd })).matches.filter((m) => m.path === "re.txt").map((m) => m.text);
    expect(await texts({ query: "a.c" })).toEqual(["a.c"]);
    expect(await texts({ query: "a.c", regex: true })).toEqual(["abc", "a.c"]);
    expect(await texts({ query: "id \\d+", regex: true })).toEqual(["id 42"]);
    expect(await texts({ query: "foo_ba[r]", regex: true })).toEqual(["foo_bar", "FOO_BAR", "foo_barbaz"]);
    expect(await texts({ query: "foo_ba[r]", regex: true, caseSensitive: true })).toEqual(["foo_bar", "foo_barbaz"]);
    expect(await texts({ query: "foo_ba[r]", regex: true, wholeWord: true })).toEqual(["foo_bar", "FOO_BAR"]);
    const r = await h.engine.request({ type: "project_search", query: "a.c", regex: true });
    expect(r.regex).toBe(true);
    expect((await h.engine.request({ type: "project_search", query: "a.c" })).regex).toBeUndefined();
  });

  it("regex: characters, not bytes — Hangul `.` and `\\w`, Unicode case folding (git -P in a UTF-8 locale)", async () => {
    const { h, dir } = await opened();
    write(dir, "ko.txt", "한국글\n주문서\nécole\n");
    const texts = async (cmd: Record<string, unknown>) =>
      (await h.engine.request({ type: "project_search", query: "", ...cmd })).matches.filter((m) => m.path === "ko.txt").map((m) => m.text);
    expect(await texts({ query: "한.글", regex: true })).toEqual(["한국글"]);
    expect(await texts({ query: "^\\w+$", regex: true, caseSensitive: true })).toEqual(["한국글", "주문서", "école"]);
    expect(await texts({ query: "^주.서$", regex: true })).toEqual(["주문서"]);
    expect(await texts({ query: "ÉCOLE", regex: true })).toEqual(["école"]);
    // Git for Windows folds non-ASCII letters for a case-insensitive fixed string (the Windows highlighter's `i` flag does
    // too); elsewhere LC_ALL=C folds ASCII only.
    expect(await texts({ query: "ÉCOLE" })).toEqual(process.platform === "win32" ? ["école"] : []);
  });

  it("wholeWord: an alternative that is a whole word is found, and a Hangul word is not found inside a longer one", async () => {
    const { h, dir } = await opened();
    write(dir, "w.txt", "ab\ncab ab\ncab\n가주문나\n주문서\nfoo_주문\n주문 x\n(주문)\n");
    const texts = async (cmd: Record<string, unknown>) =>
      (await h.engine.request({ type: "project_search", query: "", ...cmd })).matches.filter((m) => m.path === "w.txt").map((m) => m.text);
    // git's own -w retries from the next position, not the next alternative: it found neither.
    expect(await texts({ query: "a|ab", regex: true, wholeWord: true })).toEqual(["ab", "cab ab"]);
    expect(await texts({ query: "주문", wholeWord: true })).toEqual(["주문 x", "(주문)"]);
    expect(await texts({ query: "주문", regex: true, wholeWord: true })).toEqual(["주문 x", "(주문)"]);
    // A fixed string's regex characters are escaped on the way to -P.
    expect(await texts({ query: "(주문)", wholeWord: true })).toEqual(["(주문)"]);
  });

  it("a regex's `\\Q…\\E` that JavaScript cannot read is searched: PCRE quotes it", async () => {
    const { h, dir } = await opened();
    write(dir, "p.txt", "x foo( y\nfoo\n[a\nxfoo(\n");
    const texts = async (cmd: Record<string, unknown>) =>
      (await h.engine.request({ type: "project_search", query: "", regex: true, ...cmd })).matches.filter((m) => m.path === "p.txt").map((m) => m.text);
    expect(await texts({ query: "\\Qfoo(" })).toEqual(["x foo( y", "xfoo("]);
    expect(await texts({ query: "\\Qfoo(", wholeWord: true })).toEqual(["x foo( y"]);
    expect(await texts({ query: "\\Q[a\\E" })).toEqual(["[a"]);
    // What is left unquoted is still checked.
    await expect(texts({ query: "\\Qa\\E(" })).rejects.toThrow(/^invalid_regex:/);
    // A cut line's window centres on the quoted text.
    expect(lineWindow(`${"a".repeat(900)}foo(${"b".repeat(900)}`, "\\Qfoo(", false, true)).toContain("foo(");
  });

  it.skipIf(process.platform === "win32")("a git without PCRE: the `-E` fallback gets the `\\Q…\\E` rewritten too", async () => {
    const dir = track(makeRepo());
    write(dir, "e.txt", "foo)a\nQfoo\na.c\nabc\n");
    const real = getGitPath();
    const fake = join(track(makeTempDir("rg-nopcre")), "git");
    write(join(fake, ".."), "git", `#!/bin/sh\nfor a; do [ "$a" = -P ] && { echo "fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE" >&2; exit 128; }; done\nexec '${real}' "$@"\n`);
    chmodSync(fake, 0o755);
    setGitPath(fake);
    try {
      const texts = async (query: string, wholeWord = false) =>
        (await searchProject(dir, { query, regex: true, wholeWord })).matches.filter((m) => m.path === "e.txt").map((m) => m.text);
      expect(await texts("\\Qfoo)a")).toEqual(["foo)a"]);
      expect(await texts("\\Qa.c\\E", true)).toEqual(["a.c"]);
    } finally {
      setGitPath(real);
    }
  });

  it("wholeWord: a regex whose `\\Q` has no `\\E` still searches (the wrapper's closing part is not quoted with it)", async () => {
    const { h, dir } = await opened();
    write(dir, "q.txt", "a.c\nabc\nxa.c\n");
    const texts = async (cmd: Record<string, unknown>) =>
      (await h.engine.request({ type: "project_search", query: "", ...cmd })).matches.filter((m) => m.path === "q.txt").map((m) => m.text);
    expect(await texts({ query: "\\Qa.c", regex: true, wholeWord: true })).toEqual(["a.c"]);
    expect(await texts({ query: "\\Qa.c\\E", regex: true, wholeWord: true })).toEqual(["a.c"]);
    // A `\Q` opened inside a character class gets no `\E`: the class would swallow the wrapper's closing part. git refuses it,
    // as without whole words; one closed there is a class like any other.
    await expect(h.engine.request({ type: "project_search", query: "[\\Q]a", regex: true, wholeWord: true })).rejects.toThrow(/^invalid_regex:/);
    await expect(h.engine.request({ type: "project_search", query: "[[:alpha:]\\Q", regex: true, wholeWord: true })).rejects.toThrow(/^invalid_regex:/);
    await expect(h.engine.request({ type: "project_search", query: "[^]\\Qa]", regex: true, wholeWord: true })).rejects.toThrow(/^invalid_regex:/);
    // A class PCRE reads otherwise (`\E` / `\Q\E` skipped before a literal `]`): once a `\E` was added, the bare query is
    // checked with PCRE first, so these are refused as without whole words instead of matching every line (or none).
    for (const query of ["[\\Q\\E]\\Qa", "[\\E]\\Qa", "[^\\Q\\E]\\Qa"]) {
      await expect(h.engine.request({ type: "project_search", query, regex: true, wholeWord: true })).rejects.toThrow(/^invalid_regex:/);
    }
    write(dir, "q2.txt", "]a\nba\n");
    expect((await h.engine.request({ type: "project_search", query: "[\\Q]\\E]a", regex: true, wholeWord: true })).matches
      .filter((m) => m.path === "q2.txt").map((m) => m.text)).toEqual(["]a"]);
    // `[:` that is no POSIX class (a `]` before its `:]`): the class ends at that `]`, the `\Q` after it is outside.
    write(dir, "q3.txt", ":b:]\nxb:]\n");
    expect((await h.engine.request({ type: "project_search", query: "[[:a]\\Qb:]", regex: true, wholeWord: true })).matches
      .filter((m) => m.path === "q3.txt").map((m) => m.text)).toEqual([":b:]"]);
  });

  it("regex: a pattern that does not compile is refused invalid_regex with a readable reason", async () => {
    const { h } = await opened();
    await expect(h.engine.request({ type: "project_search", query: "(", regex: true })).rejects.toThrow(/^invalid_regex:Unterminated group$/);
    await expect(h.engine.request({ type: "project_search", query: "a[", regex: true })).rejects.toThrow(/invalid_regex:/);
    // JavaScript accepts it, PCRE does not: git's complaint, the same code.
    await expect(h.engine.request({ type: "project_search", query: "(?<=a+)b", regex: true })).rejects.toThrow(/invalid_regex:/);
    // A long one: git's line is read whole, so its reason is still found past the 200-character cut.
    await expect(h.engine.request({ type: "project_search", query: `${"x".repeat(300)}\\p{Foo}`, regex: true })).rejects.toThrow(/^invalid_regex:[^x]+$/);
    // The same text without `regex` is a fixed string.
    expect((await h.engine.request({ type: "project_search", query: "(" })).matches).toEqual([
      { path: "src/main/java/CartService.java", line: 2, text: "  void cartId() {}" },
    ]);
  });

  it("regex: a long line is windowed around the pattern's first match", () => {
    const long = "x".repeat(1000) + "id 42" + "y".repeat(1000);
    const w = lineWindow(long, "ID \\d+", false, true);
    expect(w.startsWith("…")).toBe(true);
    expect(w).toContain("id 42");
    expect(lineWindow(long, "zzz\\d", true, true).startsWith("x")).toBe(true);
  });

  it("wholeWord: a long line is windowed around its first whole-word match, not a hit inside a longer word", async () => {
    const long = "cartId " + "y".repeat(1000) + " Cart; " + "z".repeat(1000);
    expect(lineWindow(long, "cart", false, false, true)).toContain(" Cart; ");
    expect(lineWindow(long, "c[a]rt", false, true, true)).toContain(" Cart; ");
    expect(lineWindow(long, "cart", true, false, true).startsWith("cartId")).toBe(true);   // not found here: the line's start
    expect(lineWindow(long, "cart", false).startsWith("cartId")).toBe(true);   // without it the first hit, as before
    const { h, dir } = await opened();
    write(dir, "long.txt", `${long}\n`);
    const r = await h.engine.request({ type: "project_search", query: "cart", wholeWord: true });
    expect(r.matches.find((m) => m.path === "long.txt")?.text).toContain(" Cart; ");
  });

  it("a cut line names where its window starts in the line (windowStart), so a client can open the match's real column", async () => {
    const { h, dir } = await opened();
    const long = "x".repeat(1000) + "needle" + "y".repeat(1000);
    write(dir, "cut.txt", `${long}\nshort needle\n`);
    const ms = (await h.engine.request({ type: "project_search", query: "needle" })).matches.filter((m) => m.path.startsWith("cut"));
    const cut = ms.find((m) => m.line === 1)!;
    expect(cut.windowStart).toBe(1000 - 80);
    expect(long.slice(cut.windowStart).startsWith(cut.text.slice(1, -1))).toBe(true);   // after its leading "…"
    expect(ms.find((m) => m.line === 2)).toEqual({ path: "cut.txt", line: 2, text: "short needle" });   // not cut: no field
  });

  it("without a project: refused no_project", async () => {
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    await expect(h.engine.request({ type: "project_search", query: "x" })).rejects.toThrow(/no_project/);
    await expect(h.engine.request({ type: "project_file", path: "README.md" })).rejects.toThrow(/no_project/);
  });
});

describe("§47 searchProject", () => {
  it("the whole-word \\E pre-check's pathspec reads no file under any GIT_*_PATHSPECS", () => {
    const dir = track(makeRepo());
    write(dir, "top.txt", "a\n");
    write(dir, "sub/deep.txt", "a\n");
    for (const env of [{}, { GIT_GLOB_PATHSPECS: "1" }, { GIT_NOGLOB_PATHSPECS: "1" }, { GIT_LITERAL_PATHSPECS: "1" }, { GIT_ICASE_PATHSPECS: "1" }]) {
      const r = spawnSync("git", ["-C", dir, "grep", "-n", "--untracked", "-e", "a", "--", NO_FILES_PATHSPEC], { encoding: "utf8", env: { ...process.env, ...env } });
      expect([JSON.stringify(env), r.status, r.stdout]).toEqual([JSON.stringify(env), 1, ""]);
    }
  });

  // Windows file names cannot hold a newline.
  it.skipIf(process.platform === "win32")("parses a path holding a newline (git prints it verbatim with -z)", async () => {
    const dir = track(makeRepo());
    write(dir, "odd\nname.txt", "cart\n");
    const r = await searchProject(dir, { query: "cart", caseSensitive: true });
    expect(r.matches).toContainEqual({ path: "odd\nname.txt", line: 1, text: "cart" });
  });
});
