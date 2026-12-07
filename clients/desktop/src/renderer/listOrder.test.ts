/**
 * §79.7 "추천 순서" (the guide's order) as the Changes list's order — the default while the round's guide has one, unless the
 * user picked another order this round — and the one menu that names and changes it (sidebar header, terminal drawer).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, EngineCommand, GateState, ReviewState } from "@reviewgate/engine";
import { activeOrder, guideOrder, orderMenuItems, savedOrder, suggestedNow, type ListOrder, type RoundPick } from "./listOrder";
import { sortForList, suggestedFirst } from "./risk";
import { displayOrder, stepPending } from "./reviewRound";

const file = (path: string, p: Partial<ChangedFileState> = {}): ChangedFileState =>
  ({ path, oldPath: null, status: "M", added: 2, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool", ...p }) as ChangedFileState;
/** A gate of round `tree` whose guide suggests `order` (undefined: an older engine — no guide at all). */
const gateOf = (order: unknown, tree: string | null = "t1") =>
  ({ turnStartTree: tree, ...(order === undefined ? {} : { guide: { run: null, queued: [], missing: [], overview: [], order, files: [] } }) }) as unknown as GateState;
const NO_PICK: RoundPick = { round: null, picked: null };
const paths = (files: readonly ChangedFileState[]) => files.map((f) => f.path);

describe("the suggested order (§79.7)", () => {
  const a = file("src/a.ts", { riskScore: 0 });
  const b = file("src/b.ts", { riskScore: 30 });
  const c = file("src/c.ts", { riskScore: 0 });
  const d = file("src/d.ts", { riskScore: 50 });

  it("the guide's paths in its order (each once, unknown ones ignored), then the others riskiest first", () => {
    expect(paths(suggestedFirst([a, b, c, d], ["src/c.ts", "gone.ts", "src/a.ts", "src/c.ts"]))).toEqual(["src/c.ts", "src/a.ts", "src/d.ts", "src/b.ts"]);
    expect(paths(sortForList([a, b, c, d], false, true, ["src/c.ts", "src/a.ts"]))).toEqual(["src/c.ts", "src/a.ts", "src/d.ts", "src/b.ts"]);
  });

  it("mechanical-only files still go last, even where the guide put them first (§81.2)", () => {
    const m = file("src/m.ts", { mechanical: "whitespace" });
    expect(paths(sortForList([a, b, c, d, m], true, false, ["src/m.ts", "src/c.ts", "src/a.ts"]))).toEqual(["src/c.ts", "src/a.ts", "src/d.ts", "src/b.ts", "src/m.ts"]);
  });

  it("applies inside each group (settings & hooks, Claude's, outside) and ⌘] / ⌘[ follow it", () => {
    const hook = file(".claude/hooks/x.sh", { group: "mods" });
    const outside = file("ide/Mine.java", { origin: "external", tools: [] });
    const files = [a, outside, b, hook, c];
    const order = displayOrder(files, true, "none", false, ["ide/Mine.java", "src/c.ts", ".claude/hooks/x.sh", "src/a.ts"]);
    expect(paths(order)).toEqual([".claude/hooks/x.sh", "src/c.ts", "src/a.ts", "src/b.ts", "ide/Mine.java"]);
    expect(stepPending(order, ".claude/hooks/x.sh", 1)).toBe("src/c.ts");
  });
});

describe("which order is the list's (§79.7)", () => {
  it("reads the guide's order leniently — an older engine sends none", () => {
    expect(guideOrder(gateOf(undefined))).toEqual([]);
    expect(guideOrder(gateOf("src/a.ts"))).toEqual([]);
    expect(guideOrder(gateOf(["src/a.ts", 3, "", "src/b.ts", "src/a.ts"]))).toEqual(["src/a.ts", "src/b.ts"]);
    expect(guideOrder(null)).toEqual([]);
  });

  it("without a guide order the saved order applies, as before", () => {
    expect(savedOrder(true, false)).toBe("risk");
    expect(savedOrder(false, false)).toBe("git");
    expect(savedOrder(true, true)).toBe("uses");
    expect(activeOrder(gateOf(undefined), true, false, NO_PICK)).toBe("risk");
    expect(activeOrder(gateOf([]), false, true, NO_PICK)).toBe("uses");
    // a pick of "suggested" means nothing without a guide order
    expect(activeOrder(gateOf([]), false, false, { round: "t1", picked: "suggested" })).toBe("git");
  });

  it("with one it is the default — unless another order was picked this round; a new round goes back to it", () => {
    const gate = gateOf(["src/a.ts"]);
    expect(activeOrder(gate, true, false, NO_PICK)).toBe("suggested");
    expect(activeOrder(gate, false, false, { round: "t1", picked: "git" })).toBe("git");
    expect(activeOrder(gate, true, false, { round: "t1", picked: "suggested" })).toBe("suggested");
    expect(activeOrder(gateOf(["src/a.ts"], "t2"), false, false, { round: "t1", picked: "git" })).toBe("suggested");
    // no round yet: a pick made then still counts until a round starts
    expect(activeOrder(gateOf(["src/a.ts"], null), true, true, { round: null, picked: "uses" })).toBe("uses");
  });

  it("hands the guide's order to the sort only while it is the list's", () => {
    expect(suggestedNow(gateOf(["src/b.ts", "src/a.ts"]), true, false, NO_PICK)).toEqual(["src/b.ts", "src/a.ts"]);
    expect(suggestedNow(gateOf(["src/b.ts"]), true, false, { round: "t1", picked: "risk" })).toBeNull();
    expect(suggestedNow(gateOf(undefined), true, false, NO_PICK)).toBeNull();
  });
});

describe("the order menu's items", () => {
  it("lists 추천 순서 only while the guide has an order, the active one checked, each with its tooltip", () => {
    const chosen: ListOrder[] = [];
    const items = orderMenuItems("suggested", true, (o) => chosen.push(o));
    const rows = items.filter((i) => i.kind === "item");
    expect(rows.map((i) => i.kind === "item" && i.label)).toEqual(["Suggested order", "Risk first", "Git order", "Used code first"]);
    expect(rows.map((i) => i.kind === "item" && i.checked)).toEqual([true, false, false, false]);
    expect(rows.every((i) => i.kind === "item" && typeof i.title === "string" && i.title.length > 0)).toBe(true);
    const git = rows[2]!;
    if (git.kind === "item") git.onClick?.({} as never);
    expect(chosen).toEqual(["git"]);
    expect(items[items.length - 1]).toEqual({ kind: "footer", label: "Files with only imports, whitespace or generated changes come last" });
    const without = orderMenuItems("git", false, () => undefined).filter((i) => i.kind === "item");
    expect(without.map((i) => i.kind === "item" && i.label)).toEqual(["Risk first", "Git order", "Used code first"]);
    expect(without.map((i) => i.kind === "item" && i.checked)).toEqual([false, true, false]);
  });
});

async function loadStore() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => ({ ok: true, reply: { type: "result", ok: true, command: c.type } }),
      setSettings: async (patch: Record<string, unknown>) => patch,
      getSettings: async () => ({}),
      setUI: async () => undefined,
      notify: async () => true,
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  };
  return (await import("./store")).useStore;
}

describe("the order menu on screen (sidebar header and terminal drawer)", () => {
  let useStore: Awaited<ReturnType<typeof loadStore>>;
  beforeEach(async () => {
    useStore = await loadStore();
    const { useRoundOrder } = await import("./listOrder");
    useRoundOrder.setState({ round: null, picked: null });
  });
  const files = [file("src/a.ts", { riskScore: 0 }), file("src/b.ts", { riskScore: 40 }), file("src/imports.ts", { mechanical: "import", riskScore: 90 }), file("src/c.ts", { riskScore: 0 })];
  const show = (order: unknown) => {
    const s = useStore.getState().state;
    useStore.setState({
      selectedPath: "src/a.ts",
      riskFirst: true,
      historyView: null,
      liveView: null,
      state: { ...s, changedFiles: files, gate: { ...s.gate, guide: undefined, ...gateOf(order), phase: "reviewing", pendingCount: files.length } as GateState } as ReviewState,
    });
  };
  /** Server rendering reads the stores' initial state: what the test set becomes it. */
  const drawer = async () => {
    const { useRoundOrder } = await import("./listOrder");
    Object.assign(useStore.getInitialState(), useStore.getState());
    Object.assign(useRoundOrder.getInitialState(), useRoundOrder.getState());
    return renderToStaticMarkup(createElement((await import("./components/terminal/TerminalReviewFiles")).TerminalReviewFiles));
  };
  const listed = (html: string) => [...html.matchAll(/data-path="([^"]+)"/g)].map((m) => m[1]);

  it("names 추천 순서 with the AI's tooltip while the guide has an order; the drawer lists in it, mechanical files last", async () => {
    show(["src/c.ts", "src/a.ts"]);
    const html = await drawer();
    const { OrderMenu } = await import("./components/OrderMenu");
    const sidebar = renderToStaticMarkup(createElement(OrderMenu, { testId: "Risk sort" }));
    expect(sidebar).toContain('class="menu-anchor order-menu suggested"');
    expect(sidebar).toMatch(/title="Suggested by AI — click to change" aria-label="Order: Suggested order"[^>]*data-testid="Risk sort">Suggested order/);
    expect(html).toContain('data-testid="Review drawer order"');
    expect(listed(html)).toEqual(["src/c.ts", "src/a.ts", "src/b.ts", "src/imports.ts"]);
  });

  it("a pick holds for the round: risky first is remembered as before, and the drawer follows it", async () => {
    show(["src/c.ts", "src/a.ts"]);
    const { chooseOrder } = await import("./components/OrderMenu");
    chooseOrder("git", "t1");
    expect(useStore.getState().riskFirst).toBe(false);
    expect(listed(await drawer())).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "src/imports.ts"]);
    chooseOrder("risk", "t1");
    expect(useStore.getState().riskFirst).toBe(true);
    expect(listed(await drawer())).toEqual(["src/b.ts", "src/a.ts", "src/c.ts", "src/imports.ts"]);
    expect(await drawer()).toMatch(/title="Risky files first, ties in git order — click to change"[^>]*data-testid="Review drawer order">Risk first/);
    // ⌘] follows it too
    useStore.getState().selectPending(1);
    expect(useStore.getState().selectedPath).toBe("src/c.ts");
  });

  it("without a guide the saved order shows, with no 추천 순서", async () => {
    show(undefined);
    const html = await drawer();
    expect(html).toMatch(/data-testid="Review drawer order">Risk first/);
    expect(html).not.toContain("Suggested order");
    expect(listed(html)).toEqual(["src/b.ts", "src/a.ts", "src/c.ts", "src/imports.ts"]);
  });
});
