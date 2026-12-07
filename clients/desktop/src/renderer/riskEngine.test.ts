// MARK: wave4b w4b-files — §40.2 (comp-12): the engine decides the badges and the order; the old rules are the fallback.
import { describe, expect, it } from "vitest";
import type { ChangedFileState } from "@reviewgate/engine";
import { ALL_RISKS, fileUseChip, isMechanicalFile, mechanicalLast, mechanicalTag, riskKinds, riskLabel, riskScore, sortByRisk, sortForList, usersOf, usesFirst } from "./risk";
import { displayOrder } from "./reviewRound";

const file = (path: string, over: Partial<ChangedFileState> = {}): ChangedFileState =>
  ({ path, oldPath: null, status: "M", added: 1, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: ["t1"], state: "pending", noteCount: 0, origin: "tool", ...over }) as ChangedFileState;

describe("risk badges from the engine", () => {
  it("shows the engine's kinds as sent and drops ones this client does not know", () => {
    expect(riskKinds(file("src/main/resources/mapper/FooMapper.xml", { risks: ["sql"], riskScore: 25 }))).toEqual(["sql"]);
    expect(riskKinds(file("x", { risks: ["sensitive", "ci", "future-kind" as never] }))).toEqual(["sensitive", "ci"]);
    // The engine's empty list wins over the old rules (which would call a lockfile "config").
    expect(riskKinds(file("package-lock.json", { risks: [] }))).toEqual([]);
  });

  it("falls back to the old rules for an older engine", () => {
    expect(riskKinds(file("package-lock.json"))).toEqual(["config"]);
    expect(riskKinds(file("a.ts", { status: "D" }))).toEqual(["deleted"]);
  });

  it("orders by the engine's score: a test file never above the service it tests", () => {
    const service = file("src/main/java/FooService.java", { risks: [], riskScore: 0 });
    const test = file("src/test/java/FooServiceTest.java", { risks: ["test"], riskScore: -1 });
    const mapper = file("src/main/resources/mapper/FooMapper.xml", { risks: ["sql"], riskScore: 25 });
    expect(sortByRisk([test, service, mapper]).map((f) => f.path)).toEqual([mapper.path, service.path, test.path]);
    expect(riskScore(test)).toBe(-1);
  });

  it("labels every kind and lists them in the engine's order", () => {
    for (const k of ALL_RISKS) expect(riskLabel(k)).toBeTruthy();
    expect(ALL_RISKS).toEqual(["sensitive", "deleted", "permission", "schema", "bash", "sql", "large", "settings", "ci", "external", "config", "test"]);
  });
});

// §76: the same vectors as Core `FileListTests.readsUsesLenientlyAndPutsTheUsedCodeFirst`.
describe("used code first (§76)", () => {
  const controller = file("OrderController.java", { uses: [{ path: "OrderService.java", names: ["findPending"] }] });
  const repository = file("OrderRepository.java");
  const service = file("OrderService.java", { uses: [{ path: "OrderRepository.java", names: ["findByUser"] }, { path: "gone.java", names: ["x"] }] });
  const other = file("Other.java");

  it("puts each file after the files it uses, git order otherwise; a cycle is broken where it closes", () => {
    expect(usesFirst([controller, repository, service, other]).map((f) => f.path)).toEqual(["OrderRepository.java", "OrderService.java", "OrderController.java", "Other.java"]);
    expect(usersOf("OrderService.java", [controller, repository, service]).map((f) => f.path)).toEqual(["OrderController.java"]);
    const a = file("A.ts", { uses: [{ path: "B.ts", names: ["b"] }] });
    const b = file("B.ts", { uses: [{ path: "A.ts", names: ["a"] }] });
    expect(usesFirst([a, b]).map((f) => f.path)).toEqual(["B.ts", "A.ts"]);
    // A malformed `uses` from a newer engine is ignored.
    expect(usesFirst([file("x.ts", { uses: "oops" as never }), file("y.ts")]).map((f) => f.path)).toEqual(["x.ts", "y.ts"]);
  });

  it("wins over risky first in the list and in ⌘] / ⌘[", () => {
    const risky = file("OrderController.java", { uses: controller.uses, risks: ["large"], riskScore: 25 });
    expect(sortForList([risky, repository, service], true, true).map((f) => f.path)).toEqual(["OrderRepository.java", "OrderService.java", "OrderController.java"]);
    expect(sortForList([risky, repository, service], true, false).map((f) => f.path)).toEqual(["OrderController.java", "OrderRepository.java", "OrderService.java"]);
    expect(displayOrder([risky, repository, service], true, "none", true).map((f) => f.path)).toEqual(["OrderRepository.java", "OrderService.java", "OrderController.java"]);
  });

  it("names a chip by the file and the names it uses", () => {
    expect(fileUseChip("src/acme/OrderService.java", ["findPending", "findAll"])).toBe("OrderService.java · findPending, findAll");
    expect(fileUseChip("Api.ts", [])).toBe("Api.ts");
  });
});

// §81.2: mechanical-only files (generated, whitespace or imports only) go last in every order, each part as it came.
describe("mechanical-only files last (§81.2)", () => {
  const imports = file("src/a.ts", { mechanical: "import", riskScore: 50 });
  const b = file("src/b.ts", { riskScore: 0 });
  const lock = file("package-lock.json", { mechanical: "generated", riskScore: 15 });
  const ws = file("src/d.ts", { mechanical: "whitespace" });
  const e = file("src/e.ts", { riskScore: 20, uses: [{ path: "src/a.ts", names: ["x"] }] });
  const files = [imports, b, lock, ws, e];
  const order = (riskFirst: boolean, uses: boolean) => sortForList(files, riskFirst, uses).map((f) => f.path);

  it("puts them after the others in git order, risky first and used code first — even a used or risky one", () => {
    expect(order(false, false)).toEqual(["src/b.ts", "src/e.ts", "src/a.ts", "package-lock.json", "src/d.ts"]);
    expect(order(true, false)).toEqual(["src/e.ts", "src/b.ts", "src/a.ts", "package-lock.json", "src/d.ts"]);
    expect(order(false, true)).toEqual(["src/b.ts", "src/e.ts", "src/a.ts", "package-lock.json", "src/d.ts"]);
    // inside each group, before the "묶기" sections, and so for ⌘] / ⌘[
    expect(displayOrder(files, true, "none", false).map((f) => f.path)).toEqual(["src/e.ts", "src/b.ts", "src/a.ts", "package-lock.json", "src/d.ts"]);
  });

  it("keeps a list with none as it is; a class of a newer engine counts too", () => {
    const plain = [b, e];
    expect(mechanicalLast(plain)).toBe(plain);
    expect(isMechanicalFile(file("x.ts", { mechanical: "comment" as never }))).toBe(true);
    expect(isMechanicalFile(file("x.ts", { mechanical: "" as never }))).toBe(false);
    expect(isMechanicalFile(b)).toBe(false);
  });

  it("tags the list row with why — none for a class this client does not name", () => {
    expect(mechanicalTag(imports)).toEqual({ text: "Imports only", help: "Only import lines changed — it comes last in the list" });
    expect(mechanicalTag(ws)?.text).toBe("Whitespace only");
    expect(mechanicalTag(lock)?.text).toBe("Generated");
    expect(mechanicalTag(file("x.ts", { mechanical: "comment" as never }))).toBeNull();
    expect(mechanicalTag(b)).toBeNull();
  });
});
