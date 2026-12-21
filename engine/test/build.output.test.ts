import { describe, expect, it } from "vitest";
import { groupByFile, outputTail, parseBuildOutput } from "../src/buildcheck/output.js";

/** docs/PROTOCOL.md §85.4: a Gradle / Maven build's output read into diagnostics (pure). */

const GRADLE = [
  "/work/acme/src/main/java/acme/App.java:5: error: cannot find symbol",
  "        foo();",
  "        ^",
  "  symbol:   method foo()",
  "  location: class App",
  "/work/acme/src/main/java/acme/App.java:9: error: incompatible types: String cannot be converted to int",
  "\tint n = \"x\";",
  "\t        ^",
  "/work/acme/src/test/java/acme/AppTest.java:3: warning: [deprecation] Date(int,int,int) in Date has been deprecated",
  "    new java.util.Date(1, 2, 3);",
  "    ^",
  "2 errors",
  "1 warning",
  "",
  "FAILURE: Build failed with an exception.",
  "",
  "* What went wrong:",
  "Execution failed for task ':compileJava'.",
  "> Compilation failed; see the compiler error output for details.",
].join("\n");

const MAVEN = [
  "[ERROR] COMPILATION ERROR : ",
  "[ERROR] /work/acme/src/main/java/acme/App.java:[5,9] cannot find symbol",
  "  symbol:   method foo()",
  "  location: class acme.App",
  "[ERROR] /work/acme/src/main/java/acme/App.java:[9,17] incompatible types: java.lang.String cannot be converted to int",
  "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.13.0:compile (default-compile) on project acme: Compilation failure: Compilation failure: ",
  "[ERROR] /work/acme/src/main/java/acme/App.java:[5,9] cannot find symbol",
  "[ERROR]   symbol:   method foo()",
  "[ERROR]   location: class acme.App",
  "[ERROR] /work/acme/src/main/java/acme/App.java:[9,17] incompatible types: java.lang.String cannot be converted to int",
  "[ERROR] -> [Help 1]",
].join("\n");

describe("§85.4 parseBuildOutput", () => {
  it("Gradle's javac: the line, the caret's column (a tab counts one), the indented lines after it; the summary ignored", () => {
    expect(parseBuildOutput(GRADLE)).toEqual([
      { file: "/work/acme/src/main/java/acme/App.java", line: 5, column: 9, severity: "error", message: "cannot find symbol\nsymbol:   method foo()\nlocation: class App", source: "javac" },
      { file: "/work/acme/src/main/java/acme/App.java", line: 9, column: 10, severity: "error", message: "incompatible types: String cannot be converted to int", source: "javac" },
      { file: "/work/acme/src/test/java/acme/AppTest.java", line: 3, column: 5, severity: "warning", message: "[deprecation] Date(int,int,int) in Date has been deprecated", source: "javac" },
    ]);
  });

  it("Maven: [line,col], the lines after it with or without [ERROR], each error once though Maven prints it twice", () => {
    expect(parseBuildOutput(MAVEN)).toEqual([
      { file: "/work/acme/src/main/java/acme/App.java", line: 5, column: 9, severity: "error", message: "cannot find symbol\nsymbol:   method foo()\nlocation: class acme.App", source: "javac" },
      { file: "/work/acme/src/main/java/acme/App.java", line: 9, column: 17, severity: "error", message: "incompatible types: java.lang.String cannot be converted to int", source: "javac" },
    ]);
    expect(parseBuildOutput("[WARNING] /work/acme/src/A.java:[2,1] unchecked call")[0]).toMatchObject({ severity: "warning", line: 2, column: 1 });
  });

  it("Windows paths: the drive's colon is not the line's", () => {
    const out = parseBuildOutput([
      "C:\\work\\acme\\src\\Main.java:12: error: ';' expected",
      "        int a = 1",
      "                 ^",
      "[ERROR] C:\\work\\acme\\src\\Other.java:[3,5] class, interface, enum, or record expected",
      "e: file:///C:/work/acme/src/Util.kt:7:3 Unresolved reference 'bar'.",
    ].join("\r\n"));
    expect(out.map((p) => `${p.file}|${p.line}|${p.column}|${p.source}`)).toEqual([
      "C:\\work\\acme\\src\\Main.java|12|18|javac",
      "C:\\work\\acme\\src\\Other.java|3|5|javac",
      "C:/work/acme/src/Util.kt|7|3|kotlinc",
    ]);
  });

  it("kotlinc: the 2.x and the older form; Maven's Kotlin plugin", () => {
    const out = parseBuildOutput([
      "e: file:///work/acme/src/main/kotlin/App.kt:4:9 Unresolved reference 'foo'.",
      "w: /work/acme/src/main/kotlin/App.kt: (2, 5): Variable 'x' is never used",
      "[ERROR] /work/acme/src/main/kotlin/Lib.kt: (8, 1) Expecting a top level declaration",
      "[ERROR] file:///work/acme/src/main/kotlin/My%20Lib.kt:3:2 Syntax error",
    ].join("\n"));
    expect(out).toEqual([
      { file: "/work/acme/src/main/kotlin/App.kt", line: 4, column: 9, severity: "error", message: "Unresolved reference 'foo'.", source: "kotlinc" },
      { file: "/work/acme/src/main/kotlin/App.kt", line: 2, column: 5, severity: "warning", message: "Variable 'x' is never used", source: "kotlinc" },
      { file: "/work/acme/src/main/kotlin/Lib.kt", line: 8, column: 1, severity: "error", message: "Expecting a top level declaration", source: "kotlinc" },
      { file: "/work/acme/src/main/kotlin/My Lib.kt", line: 3, column: 2, severity: "error", message: "Syntax error", source: "kotlinc" },
    ]);
  });

  it("a file URI with a host (a network share) is never a project file; localhost is", () => {
    const out = parseBuildOutput([
      "e: file://fileserver/share/acme/src/App.kt:4:9 Unresolved reference 'foo'.",
      "[ERROR] file://fileserver/share/acme/src/Lib.kt:3:2 Syntax error",
      "e: file://localhost/work/acme/src/App.kt:5:1 Expecting member declaration",
    ].join("\n"));
    expect(out.map((p) => `${p.file}:${p.line}`)).toEqual(["/work/acme/src/App.kt:5"]);
  });

  it("a JDK in Korean; no caret: column 1; ANSI colours; lines that only look alike are not problems", () => {
    const out = parseBuildOutput([
      "\x1b[31m/work/acme/A.java:3: 오류: 기호를 찾을 수 없습니다\x1b[0m",
      "/work/acme/B.java:4: 경고: [removal] deprecated",
      "Note: Some input files use unchecked or unsafe operations.",
      "/work/acme/notes.txt:3: error: not java",
      "warning: [options] bootstrap class path not set",
    ].join("\n"));
    expect(out.map((p) => `${p.file}:${p.line}:${p.column}:${p.severity}:${p.message}`)).toEqual([
      "/work/acme/A.java:3:1:error:기호를 찾을 수 없습니다",
      "/work/acme/B.java:4:1:warning:[removal] deprecated",
    ]);
  });
});

describe("§85.4 groupByFile / outputTail", () => {
  it("repo-relative paths, outside ones dropped, errors first, the caps counted", () => {
    const rel = (f: string) => (f.startsWith("/work/acme/") ? f.slice("/work/acme/".length) : null);
    const p = (file: string, line: number, severity: "error" | "warning") => ({ file, line, column: 2, severity, message: "m", source: "javac" as const });
    const g = groupByFile([p("/work/acme/b/B.java", 9, "warning"), p("/work/acme/b/B.java", 3, "error"), p("/work/acme/a/A.java", 1, "error"), p("/elsewhere/G.java", 1, "error")], "/work/acme", rel);
    expect(g.files.map((f) => `${f.path}:${f.diagnostics.map((d) => `${d.line}${d.severity[0]}`).join(",")}`)).toEqual(["a/A.java:1e", "b/B.java:3e,9w"]);
    expect(g.files[0]!.diagnostics[0]).toEqual({ line: 1, column: 2, endLine: 1, endColumn: 2, severity: "error", message: "m", source: "javac" });
    expect([g.errors, g.warnings, g.truncated]).toEqual([2, 1, false]);
    const many = groupByFile(Array.from({ length: 150 }, (_, i) => p("/work/acme/A.java", i + 1, "error")), "/work/acme", rel);
    expect([many.files[0]!.diagnostics.length, many.errors, many.truncated]).toEqual([100, 150, true]);
  });

  it("the tail: the last non-empty lines, cut to a length", () => {
    expect(outputTail("a\n\nb\r\nc\n", 2)).toBe("b\nc");
    expect(outputTail("x".repeat(50), 30, 10)).toBe("x".repeat(10));
  });
});
