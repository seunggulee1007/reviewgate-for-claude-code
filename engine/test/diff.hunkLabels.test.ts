import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { markMechanical } from "../src/diff/hunkClass.js";
import { hunkLabel, markLabels } from "../src/diff/hunkLabels.js";
import { parseUnifiedDiff } from "../src/diff/parse.js";
import { declarationSpans } from "../src/files/symbols.js";
import { GitCheckpoint } from "../src/git/checkpoint.js";
import type { HunkLabel } from "../src/protocol.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §81.1: the declaration a hunk changes, from both sides' declaration spans. */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const src = (...l: string[]): string => l.join("\n") + "\n";

function repo(): string {
  const dir = realpathSync(makeTempDir("rg-labels"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  sh(dir, "config", "core.autocrlf", "false");
  return dir;
}

/** git's own diff of `path` from `before` to `after` (null: no file), its hunks marked as a review diff marks them. */
async function labelled(path: string, before: string | null, after: string | null): Promise<{ header: string; label: HunkLabel | null }[]> {
  const dir = repo();
  write(dir, ".keep", "");
  if (before !== null) write(dir, path, before);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const cp = new GitCheckpoint(dir);
  const a = await cp.snapshot();
  if (after === null) removeDir(join(dir, path));
  else write(dir, path, after);
  const b = await cp.snapshot();
  const diff = parseUnifiedDiff(await cp.patch(a, b, path, null));
  markMechanical(diff, path);
  await markLabels(diff, cp, { oldPath: before === null ? null : path, oldTree: a, newPath: after === null ? null : path, newTree: b });
  return diff.hunks.map((h) => ({ header: h.header, label: h.label ?? null }));
}

const SERVICE = src(
  "package acme.order;", //                                  1
  "",
  "import java.util.List;",
  "",
  "public class OrderService {", //                          5
  "    private final OrderRepository repo;",
  "",
  "    public List<Order> findPending(long userId) {",
  "        return repo.findByUser(userId);",
  "    }", //                                                10
  "",
  "    public void cancelOrder(long id) {",
  "        Order order = repo.find(id);",
  "        order.cancel();",
  "        repo.save(order);", //                             15
  "    }",
  "",
  "    @Deprecated",
  "    public void legacyCancel(long id) {",
  "        cancelOrder(id);", //                              20
  "    }",
  "}",
);

describe("§81.1 hunk labels — the vectors", () => {
  it("a change inside cancelOrder → OrderService › cancelOrder (git said the class line or findPending)", async () => {
    const [h] = await labelled("src/OrderService.java", SERVICE, SERVICE.replace("        order.cancel();", "        order.cancel(\"user\");"));
    expect(h!.header).toMatch(/@@ .* @@ (public class OrderService \{|.*findPending.*)?$/);
    expect(h!.label).toEqual({ name: "cancelOrder", kind: "method", container: "OrderService", line: 12 });
  });

  it("@Transactional added above cancelOrder → cancelOrder (not the method before)", async () => {
    const [h] = await labelled("src/OrderService.java", SERVICE, SERVICE.replace("    public void cancelOrder(long id) {", "    @Transactional\n    public void cancelOrder(long id) {"));
    expect(h!.label).toEqual({ name: "cancelOrder", kind: "method", container: "OrderService", line: 13 });
  });

  it("a decorator added above Python's def refund → refund", async () => {
    const before = src("import functools", "", "class Payments:", "    def charge(self, amount):", "        return amount", "", "    def refund(self, amount):", "        return -amount", "");
    const after = before.replace("    def refund(self, amount):", "    @functools.lru_cache(maxsize=None)\n    def refund(self, amount):");
    const [h] = await labelled("acme/payments.py", before, after);
    expect(h!.label).toEqual({ name: "refund", kind: "method", container: "Payments", line: 8 });
  });

  it("a hunk adding all of cancelPending → cancelPending, added", async () => {
    const after = SERVICE.replace("    @Deprecated", "    public void cancelPending(long userId) {\n        findPending(userId).forEach(o -> cancelOrder(o.id()));\n    }\n\n    @Deprecated");
    const [h] = await labelled("src/OrderService.java", SERVICE, after);
    expect(h!.label).toEqual({ name: "cancelPending", kind: "method", container: "OrderService", line: 18, change: "added" });
  });

  it("a hunk deleting legacyCancel → legacyCancel, side old, removed", async () => {
    const after = SERVICE.replace("\n    @Deprecated\n    public void legacyCancel(long id) {\n        cancelOrder(id);\n    }\n", "\n");
    const [h] = await labelled("src/OrderService.java", SERVICE, after);
    expect(h!.label).toEqual({ name: "legacyCancel", kind: "method", container: "OrderService", line: 19, side: "old", change: "removed" });
  });

  it("one hunk touching two methods → the first, more: 1", async () => {
    const after = SERVICE.replace("        return repo.findByUser(userId);", "        return repo.findPendingByUser(userId);").replace("        Order order = repo.find(id);", "        Order order = repo.get(id);");
    const hs = await labelled("src/OrderService.java", SERVICE, after);
    expect(hs).toHaveLength(1);
    expect(hs[0]!.label).toEqual({ name: "findPending", kind: "method", container: "OrderService", line: 8, more: 1 });
  });

  it("an import block → none", async () => {
    const hs = await labelled("src/OrderService.java", SERVICE, SERVICE.replace("import java.util.List;", "import java.util.List;\nimport java.util.Map;"));
    expect(hs.map((h) => h.label)).toEqual([null]);
  });

  it("a field → the field (kind field)", async () => {
    const [h] = await labelled("src/OrderService.java", SERVICE, SERVICE.replace("    private final OrderRepository repo;", "    private OrderRepository repo;"));
    expect(h!.label).toEqual({ name: "repo", kind: "field", container: "OrderService", line: 6 });
  });
});

describe("§81.1 hunk labels — more cases", () => {
  it("a changed signature is no new method; a new overload is", async () => {
    const [sig] = await labelled("src/OrderService.java", SERVICE, SERVICE.replace("public void cancelOrder(long id)", "public void cancelOrder(Long id)"));
    expect(sig!.label).toEqual({ name: "cancelOrder", kind: "method", container: "OrderService", line: 12 });
    const overload = SERVICE.replace("    @Deprecated", "    public void cancelOrder(long id, String why) {\n        cancelOrder(id);\n    }\n\n    @Deprecated");
    const [ov] = await labelled("src/OrderService.java", SERVICE, overload);
    expect(ov!.label).toEqual({ name: "cancelOrder", kind: "method", container: "OrderService", line: 18, change: "added" });
  });

  it("a Javadoc above a method belongs to it; a new file names its type, new, with its members as more", async () => {
    const [doc] = await labelled("src/OrderService.java", SERVICE, SERVICE.replace("    public void cancelOrder(long id) {", "    /** Cancels one order. */\n    public void cancelOrder(long id) {"));
    expect(doc!.label?.name).toBe("cancelOrder");
    const [created] = await labelled("src/OrderService.java", null, SERVICE);
    expect(created!.label).toEqual({ name: "OrderService", kind: "class", line: 5, change: "added", more: 4 });
  });

  it("TypeScript: a class method, a constructor named by its class, a decorator over several lines; code after the last function is not it", async () => {
    const before = src(
      "import { Injectable } from './di';",
      "",
      "export class CartStore {",
      "  constructor(private api: Api) {}",
      "",
      "  total(items: Item[]): number {",
      "    return items.length;",
      "  }",
      "}",
      "",
      "export function format(n: number): string {",
      "  return `${n}`;",
      "}",
      "",
      "start(3000);",
    );
    const after = before
      .replace("  constructor(private api: Api) {}", "  constructor(private api: Api, private log: Log) {}")
      .replace("export class CartStore {", "@Injectable({\n  scope: 'app',\n})\nexport class CartStore {")
      .replace("start(3000);", "start(8080);");
    const hs = await labelled("web/cart.ts", before, after);
    expect(hs.map((h) => h.label)).toEqual([
      { name: "CartStore", kind: "class", line: 6, more: 1 },
      null,
    ]);
    const [ctor] = await labelled("web/cart.ts", before, before.replace("  constructor(private api: Api) {}", "  constructor(private api: Api, private log: Log) {}"));
    expect(ctor!.label).toEqual({ name: "CartStore", kind: "constructor", container: "CartStore", line: 4 });
    const [fn] = await labelled("web/cart.ts", before, before.replace("  return `${n}`;", "  return n.toFixed(2);"));
    expect(fn!.label).toEqual({ name: "format", kind: "function", line: 11 });
  });

  it("Go methods, Kotlin annotations and Swift attributes belong to the declaration under them", async () => {
    const go = src("package cart", "", "type Cart struct {", "\tItems []Item", "}", "", "func (c *Cart) Total() int {", "\treturn len(c.Items)", "}", "");
    const [g] = await labelled("cart/cart.go", go, go.replace("\treturn len(c.Items)", "\treturn len(c.Items) * 2"));
    expect(g!.label).toEqual({ name: "Total", kind: "method", container: "Cart", line: 7 });
    const kt = src("class Repo {", "    fun a() = 1", "", "    fun load(id: String): Int {", "        return 1", "    }", "}");
    const [k] = await labelled("app/Repo.kt", kt, kt.replace("    fun load(id: String): Int {", "    @JvmStatic\n    fun load(id: String): Int {"));
    expect(k!.label).toEqual({ name: "load", kind: "method", container: "Repo", line: 5 });
    const sw = src("struct CartView: View {", "    var count = 0", "", "    var body: some View {", "        Text(\"x\")", "    }", "}");
    const [s] = await labelled("ios/CartView.swift", sw, sw.replace("        Text(\"x\")", "        Text(\"y\")"));
    expect(s!.label).toEqual({ name: "body", kind: "variable", container: "CartView", line: 4 });
  });

  it("not a §62 language, or a side over 1 MB: no labels", async () => {
    expect((await labelled("docs/notes.md", "a\nb\n", "a\nc\n")).map((h) => h.label)).toEqual([null]);
    const big = "class Big {\n" + "  int x = 1;\n".repeat(90_000) + "}\n";
    expect((await labelled("src/Big.java", big, big.replace("class Big {", "class Big2 {"))).map((h) => h.label)).toEqual([null]);
  });
});

describe("§81.1 declaration spans", () => {
  it("leading blocks, member body ends, the fallback end before the next declaration", () => {
    const spans = declarationSpans("src/OrderService.java", SERVICE);
    const at = (name: string) => spans.find((s) => s.name === name)!;
    expect([at("OrderService").start, at("OrderService").end]).toEqual([5, 22]);
    expect([at("repo").start, at("repo").end]).toEqual([6, 7]); // a field: up to the next member's leading block
    expect([at("findPending").start, at("findPending").end]).toEqual([8, 10]);
    expect([at("legacyCancel").start, at("legacyCancel").end]).toEqual([18, 21]); // @Deprecated leads it
  });

  it("a Kotlin primary-constructor property on its class line has no span", () => {
    const spans = declarationSpans("app/A.kt", "data class Article(val title: String)\n");
    expect(spans.map((s) => s.name)).toEqual(["Article"]);
  });

  it("hunkLabel reads only what it is given (no side: no label)", () => {
    expect(hunkLabel({ lines: [{ id: 1, kind: "add", oldNo: null, newNo: 3, text: "x" }] }, { new: null, old: null })).toBeUndefined();
  });
});

describe("§81.1 review diffs carry labels — every since, -w too", () => {
  it("select_file (review, -w and since turn) labels the hunks", async () => {
    const dir = repo();
    write(dir, "src/OrderService.java", SERVICE);
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    const h = makeHarness();
    harnesses.push(h);
    await h.hello();
    await h.open(dir);
    await h.engine.handle({ type: "send", text: "cancel with a reason" });
    const s = h.session();
    const file = join(dir, "src/OrderService.java");
    s.emit({ type: "tool_use", id: "t1", name: "Write", input: { file_path: file }, file });
    writeFileSync(file, SERVICE.replace("        order.cancel();", "        order.cancel(\"user\");"));
    s.emit({ type: "tool_result", toolUseId: "t1", isError: false, preview: "ok" });
    s.emitTurnEnd({ sessionId: s.opts.settings.resumeSessionId ?? s.opts.settings.sessionId!, toolFiles: [{ path: file, tools: ["Write"], count: 1, toolUseIds: ["t1"] }] });
    await h.waitFor((st) => st.gate.turnEndTree !== null && st.gate.phase !== "collecting" && st.gate.phase !== "running", "collection");
    const want = { name: "cancelOrder", kind: "method", container: "OrderService", line: 12 };
    const review = await h.engine.request({ type: "select_file", path: "src/OrderService.java" });
    expect(review.diff.hunks.map((hk) => hk.label)).toEqual([want]);
    const ws = await h.engine.request({ type: "select_file", path: "src/OrderService.java", ignoreWhitespace: true });
    expect(ws.diff.hunks.map((hk) => hk.label)).toEqual([want]);
    const turn = await h.engine.request({ type: "select_file", path: "src/OrderService.java", since: "turn" });
    expect(turn.diff.hunks.map((hk) => hk.label)).toEqual([want]);
  });
});
