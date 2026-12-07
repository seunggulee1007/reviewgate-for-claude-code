import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitCheckpoint } from "../src/git/checkpoint.js";
import { annotateDetail, type DetailedFile } from "../src/review/detail.js";
import { addedLinesOf, computeUses, unquoteGitPath } from "../src/review/fileUses.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

function repo(): string {
  const dir = makeTempDir("rg-uses");
  dirs.push(dir);
  sh(dir, "init", "-q");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  sh(dir, "config", "core.autocrlf", "false");
  return dir;
}

const SERVICE_BEFORE = [
  "package acme.order;",
  "",
  "public class OrderService {",
  "    public Order findById(long id) {",
  "        return repo.findById(id);",
  "    }",
  "}",
  "",
].join("\n");

const SERVICE_AFTER = [
  "package acme.order;",
  "",
  "public class OrderService {",
  "    public Order findById(long id) {",
  "        return repo.findById(id);",
  "    }",
  "",
  "    public List<Order> findPending(long userId) {",
  "        return repo.findByUser(userId);",
  "    }",
  "}",
  "",
].join("\n");

const CONTROLLER_BEFORE = [
  "package acme.order;",
  "",
  "public class OrderController {",
  "    public Order one(long id) {",
  "        return orderService.findById(id);",
  "    }",
  "}",
  "",
].join("\n");

const CONTROLLER_AFTER = [
  "package acme.order;",
  "",
  "public class OrderController {",
  "    public Order one(long id) {",
  "        return orderService.findById(id);",
  "    }",
  "",
  "    public List<Order> pending(long userId) {",
  "        // findPending is new",
  '        log.info("findPending");',
  "        return orderService.findPending(userId);",
  "    }",
  "}",
  "",
].join("\n");

describe("§76 uses: which review files use code another one added or changed", () => {
  it("a controller calling a service method added in the same review uses the service; strings and comments do not count", async () => {
    const dir = repo();
    write(dir, "src/acme/order/OrderController.java", CONTROLLER_BEFORE);
    write(dir, "src/acme/order/OrderService.java", SERVICE_BEFORE);
    write(dir, "src/acme/order/Unrelated.java", "class Unrelated {\n}\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    const cp = new GitCheckpoint(dir);
    const a = await cp.snapshot();
    write(dir, "src/acme/order/OrderController.java", CONTROLLER_AFTER);
    write(dir, "src/acme/order/OrderService.java", SERVICE_AFTER);
    write(dir, "src/acme/order/Unrelated.java", "class Unrelated {\n  int x = 1;\n}\n");
    write(dir, "web/api.ts", "export function loadPending(id: string) {\n  return fetch(id);\n}\n");
    write(dir, "web/page.ts", "import { loadPending } from './api';\nexport const view = () => loadPending('x');\n");
    const b = await cp.snapshot();
    const files: DetailedFile[] = await cp.changes(a, b);
    await annotateDetail(cp, files, a, b);
    const by = Object.fromEntries(files.map((f) => [f.path, f.uses ?? null]));
    // §81.3: findPending is declared at B line 8 of the service and first used at line 11 of the controller (the comment
    // and the string above it do not count).
    expect(by["src/acme/order/OrderController.java"]).toEqual([{ path: "src/acme/order/OrderService.java", names: ["findPending"], lines: [8], usedAt: [11] }]);
    expect(by["src/acme/order/OrderService.java"]).toBeNull();
    expect(by["src/acme/order/Unrelated.java"]).toBeNull();
    expect(by["web/page.ts"]).toEqual([{ path: "web/api.ts", names: ["loadPending"], lines: [1], usedAt: [2] }]); // (not the import)
    expect(by["web/api.ts"]).toBeNull();
    // A rebuilt list drops what no longer holds.
    const again = files.map((f) => ({ ...f, uses: [{ path: "x", names: ["y"] }] }));
    await annotateDetail(cp, again, a, a);
    expect(again.every((f) => f.uses === undefined)).toBe(true);
  });

  it("a method whose body changed counts; an unchanged one does not; common names never do", () => {
    const svc = "class S {\n  void reload() {\n    a();\n  }\n  void keep() {\n    b();\n  }\n  void run() {\n    c();\n  }\n}\n";
    const user = "class U {\n  void go() {\n    s.reload();\n    s.keep();\n    s.run();\n  }\n}\n";
    const uses = computeUses(
      [{ path: "S.java" }, { path: "U.java" }],
      new Map([["S.java", svc], ["U.java", user]]),
      new Map([["S.java", new Set([3, 9])], ["U.java", new Set([3, 4, 5])]]),
    );
    expect(uses.get("U.java")).toEqual([{ path: "S.java", names: ["reload"], lines: [2], usedAt: [3] }]);
  });

  it("§81.3: lines and usedAt run with names — the first changed declaration, the first use outside an import", () => {
    const api = "export const LIMIT = 3;\nexport function loadPending(id: string) {\n  return fetch(id);\n}\n";
    const page = "import { loadPending, LIMIT } from './api';\n\nexport function view() {\n  if (LIMIT > 2) return null;\n  return loadPending('x');\n}\n";
    const all = (text: string) => new Set(text.split("\n").map((_, i) => i + 1));
    const ts = computeUses([{ path: "api.ts" }, { path: "page.ts" }], new Map([["api.ts", api], ["page.ts", page]]), new Map([["api.ts", all(api)], ["page.ts", all(page)]]));
    expect(ts.get("page.ts")).toEqual([{ path: "api.ts", names: ["loadPending", "LIMIT"], lines: [2, 1], usedAt: [5, 4] }]);
    // Declared twice, only the second changed: its line.
    const svc = "class S {\n  void cancelAll() {\n    a();\n  }\n  void cancelAll(int n) {\n    b();\n  }\n}\n";
    const user = "class U {\n  void go() {\n    s.cancelAll(2);\n  }\n}\n";
    const java = computeUses([{ path: "S.java" }, { path: "U.java" }], new Map([["S.java", svc], ["U.java", user]]), new Map([["S.java", new Set([6])], ["U.java", new Set([3])]]));
    expect(java.get("U.java")).toEqual([{ path: "S.java", names: ["cancelAll"], lines: [5], usedAt: [3] }]);
  });

  it("reads -U0 patches, renames and quoted paths", () => {
    const patch = [
      "diff --git a/x.ts b/y.ts",
      "similarity index 80%",
      "rename from x.ts",
      "rename to y.ts",
      "--- a/x.ts",
      "+++ b/y.ts",
      "@@ -3 +3,2 @@",
      "-a",
      "+b",
      "+c",
      "@@ -9,2 +10,0 @@",
      "diff --git a/z.ts b/z.ts",
      "--- a/z.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      'diff --git "a/\\355\\225\\234.ts" "b/\\355\\225\\234.ts"',
      '+++ "b/\\355\\225\\234.ts"',
      "@@ -0,0 +1 @@",
      "+x",
    ].join("\n");
    const lines = addedLinesOf(patch);
    expect([...lines.keys()]).toEqual(["y.ts", "한.ts"]);
    expect([...lines.get("y.ts")!]).toEqual([3, 4]);
    expect([...lines.get("한.ts")!]).toEqual([1]);
    expect(unquoteGitPath('"a\\tb"')).toBe("a\tb");
  });

  it("§81.3 reaches the wire: changedFiles[].uses carries lines and usedAt", async () => {
    const dir = repo();
    write(dir, "README.md", "x\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "add the pending page" });
    const s = h.session();
    const files = { "web/api.ts": "export function loadPending(id: string) {\n  return fetch(id);\n}\n", "web/page.ts": "import { loadPending } from './api';\nexport const view = () => loadPending('x');\n" };
    for (const [i, [rel, text]] of Object.entries(files).entries()) {
      const file = join(dir, rel);
      s.emit({ type: "tool_use", id: `t${i}`, name: "Write", input: { file_path: file }, file });
      write(dir, rel, text);
      s.emit({ type: "tool_result", toolUseId: `t${i}`, isError: false, preview: "ok" });
    }
    s.emitTurnEnd({ sessionId: s.opts.settings.resumeSessionId ?? s.opts.settings.sessionId!, toolFiles: Object.keys(files).map((rel, i) => ({ path: join(dir, rel), tools: ["Write"], count: 1, toolUseIds: [`t${i}`] })) });
    const st = await h.waitFor((x) => x.changedFiles.some((f) => f.path === "web/page.ts" && f.uses !== undefined), "uses");
    expect(st.changedFiles.find((f) => f.path === "web/page.ts")!.uses).toEqual([{ path: "web/api.ts", names: ["loadPending"], lines: [1], usedAt: [2] }]);
  });

  it("never fails: a broken tree leaves the files without uses", async () => {
    const dir = repo();
    const cp = new GitCheckpoint(dir);
    const files: DetailedFile[] = ["a.ts", "b.ts"].map((path) => ({ path, oldPath: null, status: "M" as const, added: 1, deleted: 1, isBinary: false, tools: [], toolUseIds: [], state: "pending" as const }));
    await annotateDetail(cp, files, "0".repeat(40), "1".repeat(40));
    expect(files.every((f) => f.uses === undefined)).toBe(true);
  });
});
