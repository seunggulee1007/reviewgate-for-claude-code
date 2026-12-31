/**
 * The diff header's "⋯" (docs/PROTOCOL.md §34.11 / §66 / §79.7, the Mac's `DiffViewHeader.moreMenu`): its items in the
 * Mac's order, which are off and why, and what each one does. In English (keys).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { EngineCommand } from "@reviewgate/engine";
import type { MenuItem } from "./components/Menu";

type Model = typeof import("./components/diff/DiffHeader");
let model: Model;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  // An EventTarget: "⋯ › diff에서 찾기" is an event on the window.
  (globalThis as unknown as { window: unknown }).window = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => ({ ok: true, reply: { type: "result", ok: true, cmd: c.type } }),
      setSettings: async (patch: Record<string, unknown>) => patch,
      getSettings: async () => ({}),
      setUI: async () => undefined,
      notify: async () => true,
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  });
  model = await import("./components/diff/DiffHeader");
});

const act = () => ({ toggleWhitespace: vi.fn(), toggleWrap: vi.fn(), find: vi.fn(), toggleFullFile: vi.fn(), askRoundReject: vi.fn(), openEditor: vi.fn() });

const input = (over: Partial<Parameters<Model["diffHeaderMoreItems"]>[0]> = {}): Parameters<Model["diffHeaderMoreItems"]>[0] => ({
  file: { status: "M", isBinary: false },
  showFullFile: false,
  ignoreWhitespace: false,
  wrap: true,
  findBlocked: null,
  roundReject: null,
  guideItems: [],
  preferredEditor: "vscode",
  act: act(),
  ...over,
});

/** Each row as read: its label, ✓ when checked, its reason when off. */
const rows = (items: MenuItem[]) =>
  items.map((it) => {
    if (it.kind !== "item") return it.kind === "head" ? `head: ${it.label}` : it.kind;
    return `${String(it.label)}${it.checked ? " ✓" : ""}${it.disabled ? ` (off: ${it.title})` : ""}`;
  });

describe("the diff header's ⋯", () => {
  it("holds the Mac's items in its order: whitespace, wrap, find, full file, then the editors", () => {
    expect(rows(model.diffHeaderMoreItems(input()))).toEqual([
      "Ignore whitespace",
      "Wrap lines ✓",
      "Find in diff",
      "Full file",
      "sep",
      "head: Open in Editor (Ctrl+Alt+E)",
      "VS Code ✓",
      "IntelliJ IDEA",
      "Show in Explorer",
    ]);
    const find = model.diffHeaderMoreItems(input()).find((it) => it.kind === "item" && it.testId === "Diff more find");
    expect(find).toMatchObject({ title: "Find in diff (Ctrl+Alt+F)" });
  });

  it("checks what is on; hides 공백 무시 over the full file and for a binary file (as the Mac)", () => {
    expect(rows(model.diffHeaderMoreItems(input({ ignoreWhitespace: true, wrap: false }))).slice(0, 2)).toEqual(["Ignore whitespace ✓", "Wrap lines"]);
    const full = rows(model.diffHeaderMoreItems(input({ showFullFile: true, findBlocked: "Find in diff searches the diff's lines — turn Full file off to use it" })));
    expect(full.slice(0, 3)).toEqual(["Wrap lines ✓", "Find in diff (off: Find in diff searches the diff's lines — turn Full file off to use it)", "Full file ✓"]);
    expect(rows(model.diffHeaderMoreItems(input({ file: { status: "M", isBinary: true } })))[0]).toBe("Wrap lines ✓");
  });

  it("a deleted file: no full file and no editor, each with its reason", () => {
    const r = rows(model.diffHeaderMoreItems(input({ file: { status: "D", isBinary: false } })));
    expect(r).toContain("Full file (off: The file was deleted — there is no full file to show)");
    expect(r.slice(-3)).toEqual(["VS Code ✓ (off: A deleted file is no longer on disk)", "IntelliJ IDEA (off: A deleted file is no longer on disk)", "Show in Explorer (off: A deleted file is no longer on disk)"]);
  });

  it("the way back to the round's start (§66) and the guide's items (§79.7) come after the view items, before the editors", () => {
    const guide: MenuItem[] = [{ kind: "item", label: "Rewrite the guide", testId: "Guide rewrite" }];
    const r = rows(model.diffHeaderMoreItems(input({ roundReject: { blocked: null }, guideItems: guide, preferredEditor: "auto" })));
    expect(r.slice(3, 9)).toEqual(["Full file", "sep", "Revert to the start of the round…", "sep", "Rewrite the guide", "sep"]);
    expect(r.slice(-3)).toEqual(["VS Code", "IntelliJ IDEA", "Show in Explorer"]); // "auto": none checked
    const off = model.diffHeaderMoreItems(input({ roundReject: { blocked: "Claude is working…" } })).find((it) => it.kind === "item" && it.testId === "Revert to the start of the round");
    expect(off).toMatchObject({ disabled: true, danger: true, title: "Claude is working…" });
  });

  it("each item runs its action", () => {
    const a = act();
    const items = model.diffHeaderMoreItems(input({ roundReject: { blocked: null }, act: a }));
    const click = (testId: string) => {
      const it = items.find((i) => i.kind === "item" && i.testId === testId);
      if (it?.kind === "item") it.onClick?.({} as never);
    };
    click("Diff more ignore whitespace");
    click("Diff more wrap lines");
    click("Diff more find");
    click("Diff more full file");
    click("Revert to the start of the round");
    click("Diff more open in idea");
    expect([a.toggleWhitespace, a.toggleWrap, a.find, a.toggleFullFile, a.askRoundReject].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1, 1]);
    expect(a.openEditor).toHaveBeenCalledWith("idea");
  });

  it("its tooltip names what it holds, the guide while its items are there", () => {
    expect(model.diffHeaderMoreHelp(false)).toBe("More: Ignore whitespace, Wrap lines, Find in diff, Full file, Open in Editor");
    expect(model.diffHeaderMoreHelp(true)).toBe("More: Ignore whitespace, Wrap lines, Find in diff, Full file, the guide, Open in Editor");
  });

  it("diff에서 찾기 opens only the diff under the asking header's pane, and says when no diff took it", async () => {
    const { FIND_IN_DIFF_EVENT, findInDiffUnder, takesFindInDiff } = await import("./components/diff/DiffTools");
    // Two panes, each with its header's root and the line diff inside it; a third root with no diff mounted.
    const paneA = {} as Element;
    const paneB = {} as Element;
    const root = (inside: Element | null) => ({ contains: (el: Element) => el === inside }) as unknown as Element;
    const rootA = root(paneA);
    const rootB = root(paneB);
    const opened: string[] = [];
    const listen = (name: string, pane: Element) => (e: Event) => {
      if (takesFindInDiff(e, pane)) opened.push(name);
    };
    const onA = listen("A", paneA);
    const onB = listen("B", paneB);
    window.addEventListener(FIND_IN_DIFF_EVENT, onA);
    window.addEventListener(FIND_IN_DIFF_EVENT, onB);
    try {
      expect(findInDiffUnder(rootA)).toBe(true);
      expect(opened).toEqual(["A"]);
      expect(findInDiffUnder(rootB)).toBe(true);
      expect(opened).toEqual(["A", "B"]);
      expect(findInDiffUnder(root(null))).toBe(false); // nothing mounted there: the header says why
      expect(findInDiffUnder(null)).toBe(false);
      expect(opened).toEqual(["A", "B"]);
    } finally {
      window.removeEventListener(FIND_IN_DIFF_EVENT, onA);
      window.removeEventListener(FIND_IN_DIFF_EVENT, onB);
    }
  });

  it("the round-reject confirm stands only for the file it was opened for, while it still offers the way back", () => {
    const pending = { path: "a.ts", state: "pending" as const, acceptedBase: { tree: "T", status: "M" } as never };
    expect(model.roundRejectAsked("a.ts", pending)).toBe(true);
    expect(model.roundRejectAsked(null, pending)).toBe(false);
    expect(model.roundRejectAsked("b.ts", pending)).toBe(false); // another file selected
    expect(model.roundRejectAsked("a.ts", { ...pending, state: "accepted" })).toBe(false); // decided elsewhere
    expect(model.roundRejectAsked("a.ts", { ...pending, acceptedBase: undefined })).toBe(false);

    const run = (asked: string | null, file: typeof pending | { path: string; state: "rejected"; acceptedBase: never }, blocked: string | null) => {
      const send = vi.fn();
      const say = vi.fn();
      model.confirmRoundReject(asked, file, blocked, send, say);
      return { sent: send.mock.calls.length, said: say.mock.calls.map((c) => c[0] as string) };
    };
    // from the ⋯ item, still valid: sent
    const a = act();
    const item = model.diffHeaderMoreItems(input({ roundReject: { blocked: null }, act: a })).find((it) => it.kind === "item" && it.testId === "Revert to the start of the round");
    if (item?.kind === "item") item.onClick?.({} as never);
    expect(a.askRoundReject).toHaveBeenCalledTimes(1);
    expect(run("a.ts", pending, null)).toEqual({ sent: 1, said: [] });
    // the file left pending, or the selection moved on: nothing is sent
    expect(run("a.ts", { ...pending, state: "rejected", acceptedBase: pending.acceptedBase }, null)).toEqual({ sent: 0, said: [] });
    expect(run("a.ts", { ...pending, path: "b.ts" }, null)).toEqual({ sent: 0, said: [] });
    // blocked meanwhile (a turn started): says why, sends nothing
    expect(run("a.ts", pending, "Claude is working…")).toEqual({ sent: 0, said: ["Claude is working…"] });
  });
});
