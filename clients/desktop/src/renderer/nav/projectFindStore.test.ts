// §47 on Windows — the Find in project panel's store: typing searches 300 ms after the last key (two characters or more),
// Enter at once and then steps; the same key is not sent twice; a reply to an older search is dropped; a pattern that is
// not one is said before the engine is asked, and the engine's `invalid_regex` reads the same; F3 opens where §62 does.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangedFileState, EngineCommand } from "@reviewgate/engine";

type Reply = Record<string, unknown>;
type Answer = { ok: true; reply: Reply } | { ok: false; error: string; code: string };
let answer: (cmd: EngineCommand) => Answer | Promise<Answer>;
let sent: EngineCommand[];

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    setTimeout,
    clearTimeout,
    rg: {
      platform: "win32",
      sep: "\\",
      send: () => undefined,
      setUI: async () => undefined,
      onEvent: () => () => undefined,
      request: async () => ({}),
      requestDetailed: async (cmd: EngineCommand) => {
        sent.push(cmd);
        return answer(cmd);
      },
    },
  };
  const { useStore } = await import("../store");
  const { useNav } = await import("./navStore");
  const { useProjectFind } = await import("./projectFindStore");
  return { useStore, useNav, useProjectFind };
}
let m: Awaited<ReturnType<typeof load>>;

const searches = () => sent.filter((c) => c.type === "project_search") as (Extract<EngineCommand, { type: "project_search" }> & { regex?: boolean })[];
const match = (path: string, line: number, text: string, windowStart?: number) => ({ path, line, text, ...(windowStart ? { windowStart } : {}) });
const found = (query: string, matches: ReturnType<typeof match>[], more: Reply = {}): Answer => ({ ok: true, reply: { type: "project_search", query, matches, truncated: false, ...more } });
const file = (path: string): ChangedFileState => ({ path, oldPath: null, status: "M", added: 1, deleted: 0, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool" });
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeAll(async () => {
  sent = [];
  answer = () => ({ ok: false, error: "unknown_command", code: "unknown_command" });
  m = await load();
});

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  answer = (cmd) => (cmd.type === "project_search" ? found((cmd as { query: string }).query, []) : { ok: true, reply: { type: "project_file", path: (cmd as { path: string }).path, lines: ["a"], isBinary: false, truncated: false, size: 1 } });
  m.useProjectFind.getState().clear();
  m.useProjectFind.setState({ caseSensitive: false, wholeWord: false, regex: false });
  m.useNav.getState().reset();
  const s = m.useStore.getState();
  m.useStore.setState({ tab: "changes", historyView: null, liveView: null, selectedPath: null, state: { ...s.state, changedFiles: [file("src/Changed.java")] } });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("typing (§47, Windows)", () => {
  it("searches 300 ms after the last key — once, for the last query", async () => {
    const f = m.useProjectFind.getState();
    f.setQuery("ca");
    vi.advanceTimersByTime(200);
    f.setQuery("car");
    vi.advanceTimersByTime(299);
    expect(searches()).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(searches()).toEqual([{ type: "project_search", query: "car", caseSensitive: false, wholeWord: false }]);
    expect(m.useProjectFind.getState().searching).toBe(true);
    await flush();
    expect(m.useProjectFind.getState().searching).toBe(false);
    expect(m.useProjectFind.getState().result?.query).toBe("car");
  });

  it("one character waits for Enter; blank clears the results at once", async () => {
    answer = (cmd) => found((cmd as { query: string }).query, [match("a.ts", 1, "x")]);
    m.useProjectFind.getState().setQuery("x");
    vi.advanceTimersByTime(1000);
    expect(searches()).toHaveLength(0);
    m.useProjectFind.getState().enter(1);
    await flush();
    expect(searches().map((c) => c.query)).toEqual(["x"]);
    expect(m.useProjectFind.getState().result?.reply.matches).toHaveLength(1);
    m.useProjectFind.getState().setQuery("");
    expect(m.useProjectFind.getState().result).toBeNull();
    expect(searches()).toHaveLength(1);
  });

  it("the switches search again; the same key is not sent twice", async () => {
    const f = m.useProjectFind.getState();
    f.setQuery("cart");
    vi.advanceTimersByTime(300);
    await flush();
    f.setOption("caseSensitive", true);
    vi.advanceTimersByTime(300);
    f.setOption("caseSensitive", false);
    vi.advanceTimersByTime(300);
    await flush();
    f.setOption("wholeWord", true);
    vi.advanceTimersByTime(300);
    expect(searches().map((c) => [c.query, c.caseSensitive, c.wholeWord])).toEqual([
      ["cart", false, false],
      ["cart", true, false],
      ["cart", false, false],
      ["cart", false, true],
    ]);
    // typed away and back before the pause ends: the key searched last is not asked again
    await flush();
    f.setQuery("carts");
    f.setQuery("cart");
    vi.advanceTimersByTime(1000);
    expect(searches()).toHaveLength(4);
  });

  it("a reply to an older search is dropped", async () => {
    const pending: ((a: Answer) => void)[] = [];
    answer = () => new Promise((resolve) => pending.push(resolve));
    const f = m.useProjectFind.getState();
    f.setQuery("old");
    f.search();
    f.setQuery("new");
    f.search();
    pending[1]!(found("new", [match("n.ts", 2, "new")]));
    await flush();
    pending[0]!(found("old", [match("o.ts", 1, "old"), match("o.ts", 5, "old")]));
    await flush();
    expect(m.useProjectFind.getState().result?.query).toBe("new");
    expect(m.useProjectFind.getState().result?.reply.matches).toHaveLength(1);
  });

  it("a refusal is said in the user's words and the results go", async () => {
    answer = () => ({ ok: false, error: "no_project", code: "no_project" });
    m.useProjectFind.getState().setQuery("cart");
    m.useProjectFind.getState().search();
    await flush();
    const s = m.useProjectFind.getState();
    expect(s.result).toBeNull();
    expect(s.error).toBeTruthy();
    expect(s.searching).toBe(false);
  });
});

describe("regular expressions (§47, Windows)", () => {
  it("sends regex only while the switch is on", async () => {
    const f = m.useProjectFind.getState();
    f.setOption("regex", true);
    f.setQuery("get\\w+");
    f.search();
    await flush();
    f.setOption("regex", false);
    vi.advanceTimersByTime(300);
    expect(searches()).toEqual([
      { type: "project_search", query: "get\\w+", caseSensitive: false, wholeWord: false, regex: true },
      { type: "project_search", query: "get\\w+", caseSensitive: false, wholeWord: false },
    ]);
  });

  it("a pattern JavaScript cannot read is said under the field — nothing is sent, and it clears once it reads", async () => {
    const f = m.useProjectFind.getState();
    f.setOption("regex", true);
    f.setQuery("get(");
    vi.advanceTimersByTime(1000);
    f.enter(1);
    expect(searches()).toHaveLength(0);
    expect(m.useProjectFind.getState().error).toMatch(/^Invalid regex: /);
    f.setQuery("get()");
    expect(m.useProjectFind.getState().error).toBeNull();
    vi.advanceTimersByTime(300);
    expect(searches().map((c) => c.query)).toEqual(["get()"]);
  });

  it("the switch off: the same text is a fixed string again (no error)", () => {
    const f = m.useProjectFind.getState();
    f.setOption("regex", true);
    f.setQuery("a(b");
    expect(m.useProjectFind.getState().error).not.toBeNull();
    f.setOption("regex", false);
    expect(m.useProjectFind.getState().error).toBeNull();
    vi.advanceTimersByTime(300);
    expect(searches()).toEqual([{ type: "project_search", query: "a(b", caseSensitive: false, wholeWord: false }]);
  });

  it("the engine's invalid_regex refusal reads like the field's own check", async () => {
    answer = () => ({ ok: false, error: "invalid_regex: unmatched ) in pattern", code: "invalid_regex" });
    const f = m.useProjectFind.getState();
    f.setOption("regex", true);
    f.setQuery("(?<=a)b"); // JavaScript reads it, the engine may not
    f.search();
    await flush();
    expect(m.useProjectFind.getState().error).toBe("Invalid regex: unmatched ) in pattern");
    answer = () => ({ ok: false, error: "invalid_regex", code: "invalid_regex" });
    f.setQuery("(?=a)b");
    f.search();
    await flush();
    expect(m.useProjectFind.getState().error).toBe("Invalid regex");
  });
});

describe("opening matches (§47, Windows)", () => {
  const three = [match("src/Changed.java", 7, "  Cart cart;"), match("src/Other.java", 3, "new Cart()"), match("src/Other.java", 9, "cart.add()")];

  it("a click opens where §62 opens a result: a changed file in its diff, another in the file view, at the match's column", async () => {
    answer = (cmd) => (cmd.type === "project_search" ? found("cart", three) : { ok: true, reply: { type: "project_file", path: "src/Other.java", lines: [], isBinary: false, truncated: false, size: 0 } });
    m.useProjectFind.getState().setQuery("cart");
    m.useProjectFind.getState().search();
    await flush();
    m.useProjectFind.getState().open(1);
    expect(m.useProjectFind.getState().current).toBe(1);
    expect(m.useNav.getState().file).toMatchObject({ path: "src/Other.java", line: 3, column: 5 });
    m.useProjectFind.getState().open(0);
    expect(m.useNav.getState().file).toBeNull();
    expect(m.useNav.getState().reveal).toMatchObject({ path: "src/Changed.java", line: 7, column: 3 });
    expect(m.useStore.getState().selectedPath).toBe("src/Changed.java");
  });

  it("a long line's match opens at its column in the line, not in the engine's window (windowStart)", async () => {
    const cut = [match("src/Other.java", 3, "…xx cart yy…", 920)];
    answer = (cmd) => (cmd.type === "project_search" ? found("cart", cut) : { ok: true, reply: { type: "project_file", path: "src/Other.java", lines: [], isBinary: false, truncated: false, size: 0 } });
    m.useProjectFind.getState().setQuery("cart");
    m.useProjectFind.getState().search();
    await flush();
    m.useProjectFind.getState().open(0);
    expect(m.useNav.getState().file).toMatchObject({ path: "src/Other.java", line: 3, column: 920 + 4 });
  });

  it("F3 / Shift+F3 step and wrap; Enter on an answered search steps instead of searching again", async () => {
    answer = (cmd) => (cmd.type === "project_search" ? found("cart", three) : { ok: true, reply: { type: "project_file", path: "x", lines: [], isBinary: false, truncated: false, size: 0 } });
    const f = m.useProjectFind.getState();
    f.setQuery("cart");
    f.enter(1);
    await flush();
    expect(searches()).toHaveLength(1);
    expect(m.useProjectFind.getState().current).toBe(-1);
    f.enter(1);
    expect(m.useProjectFind.getState().current).toBe(0);
    expect(f.step(1)).toBe(true);
    expect(m.useProjectFind.getState().current).toBe(1);
    f.step(1);
    f.step(1);
    expect(m.useProjectFind.getState().current).toBe(0);
    f.enter(-1);
    expect(m.useProjectFind.getState().current).toBe(2);
    expect(searches()).toHaveLength(1);
    // ↑ / ↓ select without opening
    f.select(1);
    expect(m.useProjectFind.getState().current).toBe(1);
    expect(m.useNav.getState().file?.line).toBe(9);
  });

  it("a regex match opens once the worker found its column — at line 1's column 1 without a worker (as here)", async () => {
    answer = (cmd) => (cmd.type === "project_search" ? found("c.rt", three, { regex: true }) : { ok: true, reply: { type: "project_file", path: "x", lines: [], isBinary: false, truncated: false, size: 0 } });
    m.useProjectFind.getState().setOption("regex", true);
    m.useProjectFind.getState().setQuery("c.rt");
    m.useProjectFind.getState().search();
    await flush();
    m.useProjectFind.getState().open(1);
    expect(m.useProjectFind.getState().current).toBe(1);
    await flush();
    expect(m.useNav.getState().file).toMatchObject({ path: "src/Other.java", line: 3 });
  });

  it("nothing to step through: false", () => {
    expect(m.useProjectFind.getState().step(1)).toBe(false);
  });

  it("another project drops the results, keeps the query", async () => {
    answer = () => found("cart", three);
    m.useProjectFind.getState().setQuery("cart");
    m.useProjectFind.getState().search();
    await flush();
    const s = m.useStore.getState();
    m.useStore.setState({ state: { ...s.state, project: { ...(s.state.project ?? {}), root: "C:\\Users\\dev\\acme" } as never } });
    m.useStore.setState({ state: { ...m.useStore.getState().state, project: { ...(m.useStore.getState().state.project ?? {}), root: "C:\\Users\\dev\\other" } as never } });
    expect(m.useProjectFind.getState().result).toBeNull();
    expect(m.useProjectFind.getState().query).toBe("cart");
  });
});
