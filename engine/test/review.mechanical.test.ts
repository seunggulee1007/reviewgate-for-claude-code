import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { fileMechanicalOf, hunkMechanical, importLineFlags, markMechanical, type ClassLine } from "../src/diff/hunkClass.js";
import { parseUnifiedDiff } from "../src/diff/parse.js";
import { GitCheckpoint } from "../src/git/checkpoint.js";
import { annotateDetail, type DetailedFile } from "../src/review/detail.js";
import { hunksByPath, mechanicalPaths, MECHANICAL_MAX_FILES } from "../src/review/mechanical.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §81.2: mechanical hunks (whitespace, imports) and the file's mechanical-only flag. */

/** A hunk from ` ctx` / `+add` / `-del` rows. */
const hunk = (...rows: string[]): ClassLine[] =>
  rows.map((r) => ({ kind: r[0] === "+" ? "add" : r[0] === "-" ? "del" : "context", text: r.slice(1) }) as ClassLine);

describe("§81.2 hunk classes — whitespace", () => {
  it("re-indented, re-spaced and blank lines are whitespace, checked before imports", () => {
    expect(hunkMechanical(hunk(" class A {", "-  int a = 1;", "+\tint a = 1;", " }"), "A.java")).toBe("whitespace");
    expect(hunkMechanical(hunk(" x", "-call(a,b) ;", "+call( a, b );"), "a.ts")).toBe("whitespace");
    expect(hunkMechanical(hunk(" a", "+", "+   ", " b"), "notes.md")).toBe("whitespace");
    expect(hunkMechanical(hunk(" import a.B;", "+", " import a.C;"), "A.java")).toBe("whitespace");
    expect(hunkMechanical(hunk(" a", "-x = 1;\r", "+x = 1;"), "a.ts")).toBe("whitespace");
    expect(hunkMechanical(hunk(" a", "-b", "+c"), "A.java")).toBeUndefined();
    expect(hunkMechanical(hunk(" a", " b"), "A.java")).toBeUndefined();
  });

  it("never a change of meaning: indentation where it is syntax, a line split or joined, a space inside a string or between two tokens", () => {
    // Python: out of the if block — it runs every time now.
    expect(hunkMechanical(hunk(" if x:", "     do_a()", "-    do_b()", "+do_b()"), "app.py")).toBeUndefined();
    // YAML: out of `spec` — another key now; a blank line in a block scalar is its text.
    expect(hunkMechanical(hunk(" spec:", "-  replicas: 3", "+replicas: 3"), "deploy.yaml")).toBeUndefined();
    expect(hunkMechanical(hunk(" script: |", "   echo a", "+", "   echo b"), "ci.yml")).toBeUndefined();
    // Makefile: a recipe's tab.
    expect(hunkMechanical(hunk(" build:", "-\tgo build", "+    go build"), "Makefile")).toBeUndefined();
    // JS: `return` alone on its line returns undefined (automatic semicolon); re-wrapping is never whitespace.
    expect(hunkMechanical(hunk(" function f() {", "-  return x;", "+  return", "+    x;", " }"), "a.js")).toBeUndefined();
    expect(hunkMechanical(hunk(" x", "-call(a, b);", "+call(", "+  a,", "+  b);"), "a.ts")).toBeUndefined();
    // A space inside a string is its text.
    expect(hunkMechanical(hunk(" const q = 1;", '-const sql = "SELECT * FROM t WHERE a";', '+const sql = "SELECT * FROMt WHERE a";'), "a.ts")).toBeUndefined();
    expect(hunkMechanical(hunk(" a", "-s = 'a b';", "+s = 'a  b';"), "a.rb")).toBeUndefined();
    expect(hunkMechanical(hunk(" a", '-s = "a \\" b";', '+s = "a \\"  b";'), "a.c")).toBeUndefined();
    // Between two words or two operators the space is a token boundary.
    expect(hunkMechanical(hunk(" a", "-return x;", "+returnx;"), "A.java")).toBeUndefined();
    expect(hunkMechanical(hunk(" a", "-y = a - -b;", "+y = a --b;"), "a.c")).toBeUndefined();
    // Inside a template literal (or a triple-quoted string) the hunk shows opening, indentation is the string's.
    expect(hunkMechanical(hunk(" const sql = `", "   SELECT *", "-  FROM t", "+    FROM t", " `;"), "a.ts")).toBeUndefined();
    expect(hunkMechanical(hunk(' String s = """', "-  a  b", "+  a b", ' """;'), "A.java")).toBeUndefined();
    // Closed on its own line, it is code again.
    expect(hunkMechanical(hunk(" const a = `x`;", "-  f( a );", "+  f(a);"), "a.ts")).toBe("whitespace");
  });

  it("linear in a line's length: a 500 KB one-line file (minified, a one-line JSON) is read in well under a second", () => {
    // Python's json.dumps writes ", " and ": " — a space run every few characters (measured before: ~5 s for 511 KB).
    const row = (v: number): string => `{"id": ${v}, "name": "acme ${v}", "tags": ["a", "b"]}`;
    const parts: string[] = [];
    for (let i = 0, size = 0; size < 500_000; i++) size += parts[parts.push(row(i)) - 1]!.length + 2;
    const before = `[${parts.join(", ")}]`;
    const after = `[${parts.join(",  ")}]`;
    const t = performance.now();
    expect(hunkMechanical(hunk(`-${before}`, `+${after}`), "data.json")).toBe("whitespace");
    expect(performance.now() - t).toBeLessThan(400);
  });
});

describe("§81.2 hunk classes — the import table", () => {
  const cases: [string, string, string][] = [
    ["Svc.java", "import java.util.List;", "import static org.junit.Assert.*;"],
    ["Svc.kt", "import a.b.C as D", "import kotlinx.coroutines.flow.*"],
    ["build.gradle", "import groovy.json.JsonSlurper", "import a.b.C;"],
    ["app.py", "import os, sys as system", "from .models import Order, Refund"],
    ["types.pyi", "import a.b.c", "from typing import Any"],
    ["app.ts", 'import { a, b } from "./x";', "import type { T } from './t'"],
    ["app.tsx", 'import Card, { Row } from "./Card";', 'export * from "./all";'],
    ["index.js", 'export { a as b } from "./c";', 'const { x, y } = require("z");'],
    ["util.cjs", "var fs = require('fs')", 'import * as path from "path"'],
    ["Comp.vue", 'import Card from "./Card.vue"', 'import { ref } from "vue";'],
    ["main.go", 'import "fmt"', 'import str "strings"'],
    ["App.swift", "import Foundation", "@testable import AcmeApp"],
    ["Prog.cs", "using System.Text;", "using static System.Math;"],
    ["main.c", "#include <stdio.h>", '#include "acme.h"'],
    ["View.m", '#import "View.h"', "@import UIKit;"],
    ["lib.rs", "use std::io;", "pub use crate::a::{b, c};"],
    ["app.rb", 'require "json"', "require_relative('lib/acme')"],
    ["index.php", "use Acme\\Orders\\Order;", "require_once 'vendor/autoload.php';"],
    ["site.scss", '@use "sass:math";', '@import "base";'],
    ["site.sass", "@use 'base'", '@forward "src/list";'],
  ];
  it.each(cases)("%s: an added and a removed import line", (path, added, removed) => {
    expect(hunkMechanical(hunk(" ", `+${added}`, `-${removed}`, " "), path)).toBe("import");
  });

  it("any other changed line, a comment among the imports or a language without a table row is not import", () => {
    expect(hunkMechanical(hunk(" import a.B;", "+import a.C;", "+int x = 1;"), "A.java")).toBeUndefined();
    expect(hunkMechanical(hunk(" import a.B;", "+// a comment", "+import a.C;"), "A.java")).toBeUndefined();
    expect(hunkMechanical(hunk("+import a.C;"), "notes.md")).toBeUndefined();
    expect(hunkMechanical(hunk("+using var x = Open();"), "Prog.cs")).toBeUndefined();
    expect(hunkMechanical(hunk("+using (var r = Open()) {"), "Prog.cs")).toBeUndefined();
    expect(hunkMechanical(hunk("+package acme.order;"), "A.java")).toBeUndefined();
    expect(hunkMechanical(hunk("+const x = compute(require('y'));"), "a.js")).toBeUndefined();
  });

  it("a multi-line statement counts only when the hunk shows its first and its last line", () => {
    // JS: both ends shown (context), a name added inside.
    expect(hunkMechanical(hunk(" import {", "   a,", "+  b,", " } from \"./x\";"), "a.ts")).toBe("import");
    // The opening line does not show.
    expect(hunkMechanical(hunk("   a,", "+  b,", " } from \"./x\";"), "a.ts")).toBeUndefined();
    // The closing line does not show.
    expect(hunkMechanical(hunk(" import {", "   a,", "+  b,"), "a.ts")).toBeUndefined();
    // A local export list is no import.
    expect(hunkMechanical(hunk(" export {", "+  b,", " };"), "a.ts")).toBeUndefined();
    // Go's import block, Python's parenthesised from-import, Rust's use group.
    expect(hunkMechanical(hunk(" import (", " \t\"fmt\"", "+\t\"strings\"", " )"), "main.go")).toBe("import");
    expect(hunkMechanical(hunk("+\t\"strings\"", " )"), "main.go")).toBeUndefined();
    expect(hunkMechanical(hunk(" from acme.orders import (", "     Order,", "+    Refund,", " )"), "app.py")).toBe("import");
    expect(hunkMechanical(hunk("+from acme.orders import (", "+    Order,"), "app.py")).toBeUndefined();
    expect(hunkMechanical(hunk(" use std::{", "     io,", "+    fs,", " };"), "lib.rs")).toBe("import");
    // The whole statement added (both ends are added lines).
    expect(hunkMechanical(hunk("+import {", "+  a,", "+} from 'x';", " "), "a.ts")).toBe("import");
  });

  it("a line that runs a module for its side effect, or PHP's use of a trait in a class body, is not import", () => {
    // JS: a polyfill or a stylesheet runs; Go: `_` imports a package for its init (pprof registers its handlers).
    expect(hunkMechanical(hunk(' import a from "a";', '+import "./polyfill";'), "main.js")).toBeUndefined();
    expect(hunkMechanical(hunk("+import './styles.css'"), "App.tsx")).toBeUndefined();
    expect(hunkMechanical(hunk(" import (", ' \t"fmt"', '+\t_ "net/http/pprof"', " )"), "main.go")).toBeUndefined();
    expect(hunkMechanical(hunk('+import _ "net/http/pprof"'), "main.go")).toBeUndefined();
    // The rest of the block is still imports.
    expect(hunkMechanical(hunk(" import (", ' \t_ "net/http/pprof"', '+\t"strings"', " )"), "main.go")).toBe("import");
    // PHP: `use SoftDeletes;` inside a class turns deletes into soft deletes; at the line's start it is a namespace import.
    expect(hunkMechanical(hunk(" class Post extends Model", " {", "+    use SoftDeletes;", " "), "Post.php")).toBeUndefined();
    expect(hunkMechanical(hunk(" namespace App;", "+use Illuminate\\Database\\Eloquent\\SoftDeletes;", " "), "Post.php")).toBe("import");
    expect(importLineFlags("Post.php", ["<?php", "use App\\Models\\User;", "class Post {", "    use SoftDeletes;", "}"])).toEqual([false, true, false, false, false]);
  });

  it("a multi-line statement holds names only: another line between its ends is no part of it", () => {
    // A barrel file: a local export list, a constant, then a re-export — the constant's change is no import.
    expect(hunkMechanical(hunk(" export {", "   a,", " };", "-const LIMIT = 10;", "+const LIMIT = 1000;", " export {", "   b,", ' } from "./b";'), "index.ts")).toBeUndefined();
    expect(hunkMechanical(hunk(" import {", "-  a,", "+  a as b, // renamed", "", "   type T,", ' } from "./x";'), "a.ts")).toBe("import");
    expect(hunkMechanical(hunk(" const {", "+  a,", "   b: c,", ' } = require("y");'), "a.js")).toBe("import");
    expect(hunkMechanical(hunk(" const {", "+  a,", " } = props;", '+const { b } = require("y");'), "a.js")).toBeUndefined();
    expect(hunkMechanical(hunk(" from acme import (", "+    x = 1,", " )"), "app.py")).toBeUndefined();
    expect(hunkMechanical(hunk(" use std::{", "+    io::{self, Read},", "     fs, // files", " };"), "lib.rs")).toBe("import");
    expect(hunkMechanical(hunk(" import (", '+\tfmt.Println("x")', " )"), "main.go")).toBeUndefined();
  });

  it("a statement left open is looked at up to its first other line: linear in a whole file's lines (§81.3)", () => {
    // 6 000 destructurings of props (no require): each look stops at `} = props;` instead of running to the file's end
    // (measured: ~40 ms; ~3.7 s when every look ran on).
    const lines: string[] = [];
    for (let i = 0; i < 6000; i++) lines.push("  const {", "    a,", "    b,", "  } = props;", "  use(a, b);");
    const t = performance.now();
    const flags = importLineFlags("Big.jsx", lines);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(flags.some(Boolean)).toBe(false);
  });

  it("each side is read on its own: a statement whose end the other side lost is not import", () => {
    expect(hunkMechanical(hunk(" import {", "   a,", "-} from \"./x\";", "+  b,"), "a.ts")).toBeUndefined();
  });
});

describe("§81.2 the file flag", () => {
  it("every hunk whitespace → whitespace; every hunk import or whitespace → import; otherwise none", () => {
    expect(fileMechanicalOf(["whitespace", "whitespace"])).toBe("whitespace");
    expect(fileMechanicalOf(["import", "whitespace"])).toBe("import");
    expect(fileMechanicalOf(["import", undefined])).toBeUndefined();
    expect(fileMechanicalOf([])).toBeUndefined();
  });

  it("reads each file's hunks from one multi-file patch (renames, quoted paths, a '+++' content line)", () => {
    const patch = [
      "diff --git a/A.java b/B.java",
      "similarity index 90%",
      "rename from A.java",
      "rename to B.java",
      "--- a/A.java",
      "+++ b/B.java",
      "@@ -1,2 +1,4 @@",
      " import a.B;",
      "+import a.C;",
      "++++ not a header",
      " class B {}",
      "diff --git \"a/\\355\\225\\234.ts\" \"b/\\355\\225\\234.ts\"",
      "--- \"a/\\355\\225\\234.ts\"",
      "+++ \"b/\\355\\225\\234.ts\"",
      "@@ -1 +1 @@",
      "-x",
      "+ x",
      "\\ No newline at end of file",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
    ].join("\n");
    const by = hunksByPath(patch);
    expect([...by.keys()]).toEqual(["B.java", "한.ts"]);
    expect(by.get("B.java")!.map((h) => h.map((l) => `${l.kind}:${l.text}`))).toEqual([["context:import a.B;", "add:import a.C;", "add:+++ not a header", "context:class B {}"]]);
    expect(by.get("한.ts")!.map((h) => hunkMechanical(h, "한.ts"))).toEqual(["whitespace"]);
  });

  it("more than 300 candidate files: no file is diffed (null: the hunks were not read)", async () => {
    const many = Array.from({ length: MECHANICAL_MAX_FILES + 1 }, (_, i) => ({ path: `f${i}.ts`, oldPath: null, status: "M" as const, added: 1, deleted: 1, isBinary: false }));
    const cp = { git: () => Promise.reject(new Error("not called")) } as unknown as GitCheckpoint;
    expect(await mechanicalPaths(cp, "a", "b", many)).toBeNull();
    expect(await mechanicalPaths(cp, "a", "b", [])).toEqual(new Map()); // nothing to read: none mechanical
  });
});

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

function repo(): string {
  const dir = realpathSync(makeTempDir("rg-mech"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  sh(dir, "config", "core.autocrlf", "false");
  return dir;
}

const JAVA = ["package acme.order;", "", "import java.util.List;", "", "public class OrderService {", "    public int count(List<String> xs) {", "        return xs.size();", "    }", "}", ""].join("\n");

describe("§81.2 annotateDetail: changedFiles[].mechanical", () => {
  it("import-only, whitespace (re-indented; not re-wrapped), generated, mixed, deleted", async () => {
    const dir = repo();
    write(dir, "src/Imports.java", JAVA);
    write(dir, "src/Indent.java", JAVA);
    write(dir, "src/Wrap.ts", "export const x = call(a, b);\n");
    write(dir, "src/Mixed.java", JAVA);
    write(dir, "src/Gone.java", JAVA);
    write(dir, "package-lock.json", "{}\n");
    write(dir, "src/dedent.py", "def f(x):\n    if x:\n        a()\n        b()\n");
    write(dir, "src/Sql.ts", 'export const q = "SELECT * FROM t";\n');
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    const cp = new GitCheckpoint(dir);
    const a = await cp.snapshot();
    write(dir, "src/Imports.java", JAVA.replace("import java.util.List;\n", "import java.util.List;\nimport java.util.Map;\n\n"));
    write(dir, "src/Indent.java", JAVA.replace("        return xs.size();", "\t\treturn xs.size();"));
    write(dir, "src/Wrap.ts", "export const x = call(\n  a,\n  b,\n);\n".replace(",\n);", "\n);"));
    write(dir, "src/Mixed.java", JAVA.replace("import java.util.List;\n", "import java.util.List;\nimport java.util.Map;\n").replace("xs.size()", "xs.size() + 1"));
    removeDir(join(dir, "src/Gone.java"));
    write(dir, "package-lock.json", '{ "lockfileVersion": 3 }\n');
    write(dir, "src/New.py", "import os\nfrom acme import orders\n");
    // `git -w` sees no change in either — yet `b()` now runs whatever x is, and the query reads table "t" no more.
    write(dir, "src/dedent.py", "def f(x):\n    if x:\n        a()\n    b()\n");
    write(dir, "src/Sql.ts", 'export const q = "SELECT * FROMt";\n');
    const b = await cp.snapshot();
    const files: DetailedFile[] = await cp.changes(a, b);
    await annotateDetail(cp, files, a, b);
    const by = Object.fromEntries(files.map((f) => [f.path, f.mechanical ?? null]));
    expect(by).toEqual({
      "package-lock.json": "generated",
      "src/Gone.java": null,
      "src/Imports.java": "import",
      "src/Indent.java": "whitespace",
      "src/Mixed.java": null,
      "src/New.py": "import",
      "src/Sql.ts": null,
      "src/Wrap.ts": null, // a line split can end a statement: no whitespace change
      "src/dedent.py": null,
    });
    const ws = Object.fromEntries(files.map((f) => [f.path, f.whitespaceOnly ?? false]));
    expect(ws).toMatchObject({ "src/Indent.java": true, "src/Wrap.ts": false, "src/dedent.py": true, "src/Sql.ts": true });
    // A rebuilt list drops what no longer holds.
    files.find((f) => f.path === "src/Mixed.java")!.mechanical = "import";
    await annotateDetail(cp, files, a, b);
    expect(files.find((f) => f.path === "src/Mixed.java")!.mechanical).toBeUndefined();
  });

  it("a big re-indent is read apart: it costs the round's other files no flag, and over the limits only it falls back", async () => {
    const dir = repo();
    const body = Array.from({ length: 10_001 }, (_, i) => `const v${i} = ${i};`).join("\n") + "\n";
    write(dir, "src/big.ts", body);
    write(dir, "src/imp.ts", 'import { a } from "./a";\nexport const x = a;\n');
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    const cp = new GitCheckpoint(dir);
    const a = await cp.snapshot();
    write(dir, "src/big.ts", body.replace(/^/gm, "  ").replace(/  $/, ""));
    write(dir, "src/imp.ts", 'import { a } from "./a";\nimport { b } from "./b";\nexport const x = a;\n');
    const b = await cp.snapshot();
    const files: DetailedFile[] = await cp.changes(a, b);
    await annotateDetail(cp, files, a, b);
    const by = Object.fromEntries(files.map((f) => [f.path, [f.mechanical ?? null, f.whitespaceOnly ?? false]]));
    // big.ts alone is over 20 000 patch lines: its hunks are not read, and `whitespaceOnly` stands in.
    expect(by).toEqual({ "src/big.ts": ["whitespace", true], "src/imp.ts": ["import", false] });
  });

  it("review diffs carry each hunk's class — `-w` too — and the state each file's flag", async () => {
    const dir = repo();
    write(dir, "src/Imp.java", JAVA);
    write(dir, "src/Svc.java", JAVA);
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "add an import; change a line" });
    const s = h.session();
    const after: Record<string, string> = {
      "src/Imp.java": JAVA.replace("import java.util.List;\n", "import java.util.List;\nimport java.util.Map;\n"),
      "src/Svc.java": JAVA.replace("return xs.size();", "return xs.size() * 2;"),
    };
    const toolFiles = Object.entries(after).map(([rel, content], i) => {
      const file = join(dir, rel);
      s.emit({ type: "tool_use", id: `t${i}`, name: "Write", input: { file_path: file }, file });
      writeFileSync(file, content);
      s.emit({ type: "tool_result", toolUseId: `t${i}`, isError: false, preview: "ok" });
      return { path: file, tools: ["Write"], count: 1, toolUseIds: [`t${i}`] };
    });
    s.emitTurnEnd({ sessionId: s.opts.settings.resumeSessionId ?? s.opts.settings.sessionId!, toolFiles });
    await h.waitFor((st) => st.gate.turnEndTree !== null && st.gate.phase !== "collecting" && st.gate.phase !== "running", "collection");
    const imp = await h.engine.request({ type: "select_file", path: "src/Imp.java" });
    expect(imp.diff.hunks.map((hk) => hk.mechanical ?? null)).toEqual(["import"]);
    const impW = await h.engine.request({ type: "select_file", path: "src/Imp.java", ignoreWhitespace: true });
    expect(impW.diff.hunks.map((hk) => hk.mechanical ?? null)).toEqual(["import"]);
    const svc = await h.engine.request({ type: "select_file", path: "src/Svc.java" });
    expect(svc.diff.hunks.map((hk) => hk.mechanical ?? null)).toEqual([null]);
    const flags = Object.fromEntries(h.engine.state.changedFiles.map((f) => [f.path, f.mechanical ?? null]));
    expect(flags).toEqual({ "src/Imp.java": "import", "src/Svc.java": null });
  });

  it("markMechanical classifies every hunk of a parsed diff in place", () => {
    const diff = parseUnifiedDiff([
      "diff --git a/A.java b/A.java",
      "--- a/A.java",
      "+++ b/A.java",
      "@@ -1,3 +1,4 @@",
      " package a;",
      " import a.B;",
      "+import a.C;",
      " ",
      "@@ -20,3 +21,3 @@",
      " class A {",
      "-  int x;",
      "+    int x;",
      " }",
      "@@ -40,3 +41,3 @@",
      " void f() {",
      "-  a();",
      "+  b();",
      " }",
    ].join("\n"));
    markMechanical(diff, "A.java");
    expect(diff.hunks.map((hk) => hk.mechanical ?? null)).toEqual(["import", "whitespace", null]);
  });
});
