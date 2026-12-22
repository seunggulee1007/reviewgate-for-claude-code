// §85.1 / §85.2 on Windows — the editor's text to the language server: a version per edit that only goes up, a short pause
// before typing is sent, only the answer for the text on screen applied (older ones dropped), the unsaved text forgotten on
// close, nothing sent with the setting off, and never again after an older engine's `unknown_command`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Diagnostic, EngineCommand } from "@reviewgate/engine";

type Answer = { ok: true; reply: unknown } | { ok: false; error: string; code?: string };
const sent: EngineCommand[] = [];
let answer: (cmd: EngineCommand) => Answer = () => ({ ok: true, reply: { type: "result", ok: true } });
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", request: async () => ({}), requestDetailed: async (cmd: EngineCommand) => (sent.push(cmd), answer(cmd)) } };
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };

const { useStore } = await import("../store");
const store = await import("./diagStore");
const { useDiagnostics, openLive, editLive, closeLive, applyDiagnosticsEvent, marksOf, resetDiagnostics, SEND_MS } = store;

const checks = () => sent.filter((c) => c.type === "file_diagnostics") as Extract<EngineCommand, { type: "file_diagnostics" }>[];
const tick = () => new Promise((r) => setTimeout(r, 0));
const err = (message: string): Diagnostic => ({ line: 1, column: 7, endLine: 1, endColumn: 8, severity: "error", message, source: "ts", code: "2322" });
const event = (path: string, version: string, p: Record<string, unknown> = {}) => ({ type: "diagnostics" as const, path, version, source: "ts" as const, status: "ok" as const, diagnostics: [] as Diagnostic[], ...p });

beforeEach(() => {
  sent.length = 0;
  answer = () => ({ ok: true, reply: { type: "result", ok: true } });
  resetDiagnostics();
  useStore.setState({ settings: { languageServer: true } as never });
});
afterEach(() => vi.useRealTimers());

describe("the editor's text to the language server (§85.1)", () => {
  it("sends the text at once when a JS / TS / Vue file opens, nothing for another kind", () => {
    openLive("src/a.ts", "const a = 1;\n");
    expect(checks()).toEqual([{ type: "file_diagnostics", path: "src/a.ts", version: expect.stringMatching(/^[0-9a-z]{8}-1$/), text: "const a = 1;\n" }]);
    openLive("src/App.java", "class App {}\n");
    expect(checks()).toHaveLength(1);
    expect(useDiagnostics.getState().live).toBeNull();
  });

  it("sends the last text after a short pause, with a version that only goes up", async () => {
    vi.useFakeTimers();
    openLive("src/a.ts", "a");
    editLive("src/a.ts", "ab");
    editLive("src/a.ts", "abc");
    expect(checks()).toHaveLength(1);
    vi.advanceTimersByTime(SEND_MS);
    const last = checks().at(-1)!;
    expect(last).toMatchObject({ path: "src/a.ts", text: "abc" });
    expect(store.versionNumber(last.version)).toBeGreaterThan(store.versionNumber(checks()[0]!.version));
    expect(useDiagnostics.getState().live?.version).toBe(last.version);
  });

  it("applies only the answer for the path and the version on screen; an older one is dropped", async () => {
    vi.useFakeTimers();
    openLive("src/a.ts", "a");
    const first = checks()[0]!.version;
    editLive("src/a.ts", "ab");
    vi.advanceTimersByTime(SEND_MS);
    const second = checks().at(-1)!.version;
    expect(applyDiagnosticsEvent(event("src/a.ts", first, { diagnostics: [err("stale")] }))).toBe(true);
    expect(marksOf("src/a.ts").list).toEqual([]);
    applyDiagnosticsEvent(event("src/b.ts", second, { diagnostics: [err("other file")] }));
    expect(marksOf("src/a.ts").list).toEqual([]);
    applyDiagnosticsEvent(event("src/a.ts", second, { diagnostics: [err("now")], truncated: true }));
    expect(marksOf("src/a.ts").list.map((d) => d.message)).toEqual(["now"]);
    expect(useDiagnostics.getState().live?.truncated).toBe(true);
    // The marks of the older text stay (the same list, so the editor does not set them again), dimmed while the newer one is checked.
    const shown = marksOf("src/a.ts").list;
    expect(marksOf("src/a.ts").dim).toBe(false);
    editLive("src/a.ts", "abc");
    expect(marksOf("src/a.ts").list).toBe(shown);
    expect(marksOf("src/a.ts").dim).toBe(true);
  });

  it("keeps the last marks dimmed when the server does not answer in time, and shows none when it is unavailable", () => {
    openLive("src/a.ts", "a");
    const v = checks()[0]!.version;
    applyDiagnosticsEvent(event("src/a.ts", v, { diagnostics: [err("x")] }));
    applyDiagnosticsEvent(event("src/a.ts", v, { status: "timeout" }));
    expect(marksOf("src/a.ts")).toMatchObject({ dim: true, list: [{ message: "x" }] });
    applyDiagnosticsEvent(event("src/a.ts", v, { status: "unavailable" }));
    expect(marksOf("src/a.ts")).toEqual({ dim: false, list: [] });
  });

  it("forgets the unsaved text when the editor closes: the file on disk, without text", () => {
    openLive("src/a.ts", "a");
    closeLive("src/a.ts");
    expect(checks().at(-1)).toEqual({ type: "file_diagnostics", path: "src/a.ts", version: expect.stringMatching(/-2$/) });
    expect(useDiagnostics.getState().live).toBeNull();
  });

  it("another window's answer for the same file and counter does not fit: the version carries this window's mark", () => {
    openLive("src/a.ts", "a");
    const v = checks()[0]!.version;
    expect(store.versionNumber(v)).toBe(1);
    applyDiagnosticsEvent(event("src/a.ts", "1", { diagnostics: [err("another window's")] }));
    applyDiagnosticsEvent(event("src/a.ts", `zzzzzzzz-1`, { diagnostics: [err("another window's")] }));
    expect(marksOf("src/a.ts").list).toEqual([]);
    expect(store.versionNumber("zzzzzzzz-1")).toBeNaN();
  });

  it("other events are not its own", () => {
    expect(applyDiagnosticsEvent({ type: "log", level: "info", message: "x" } as never)).toBe(false);
  });
});

describe("off and older engines (§85.2)", () => {
  it("sends nothing while the setting is off", () => {
    useStore.setState({ settings: { languageServer: false } as never });
    openLive("src/a.ts", "a");
    expect(useDiagnostics.getState().live).toMatchObject({ status: "off", eslint: { status: "off" } });
    expect(marksOf("src/a.ts").list).toEqual([]);
    closeLive("src/a.ts");
    expect(checks()).toEqual([]);
    expect(useDiagnostics.getState().live).toBeNull();
  });

  it("diagnostics_off: no marks and nothing said; the next edit asks again", async () => {
    answer = (cmd) => (cmd.type === "file_diagnostics" ? { ok: false, error: "diagnostics_off", code: "diagnostics_off" } : { ok: true, reply: {} });
    openLive("src/a.ts", "a");
    await tick();
    expect(useDiagnostics.getState().live?.status).toBe("off");
    vi.useFakeTimers();
    answer = () => ({ ok: true, reply: {} });
    editLive("src/a.ts", "ab");
    expect(useDiagnostics.getState().live?.status).toBe("waiting");
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(2);
  });

  it("unknown_command: never sent again in this window", async () => {
    answer = () => ({ ok: false, error: "unknown_command: file_diagnostics", code: "unknown_command" });
    openLive("src/a.ts", "a");
    await tick();
    openLive("src/b.ts", "b");
    closeLive("src/b.ts");
    expect(checks()).toHaveLength(1);
    expect(useDiagnostics.getState().live).toBeNull();
  });
});

describe("another project (§85.1: no unsaved text outlives its project)", () => {
  const acme = "/work/acme";
  const other = "/work/acme-wb";
  const open = (root: string) => useStore.setState((s) => ({ state: { ...s.state, project: { path: root, root, name: "acme", branch: "main" } } as never }));

  it("an editor kept across a switch sends nothing to the other project, and clears its marks", async () => {
    vi.useFakeTimers();
    open(acme);
    openLive("src/a.ts", "a", acme);
    const v = checks()[0]!.version;
    applyDiagnosticsEvent(event("src/a.ts", v, { diagnostics: [err("x")] }));
    editLive("src/a.ts", "ab"); // typed, then the workbench changed before it went
    open(other);
    vi.advanceTimersByTime(SEND_MS);
    editLive("src/a.ts", "abc");
    vi.advanceTimersByTime(SEND_MS);
    closeLive("src/a.ts", acme);
    expect(checks()).toHaveLength(1);
    expect(useDiagnostics.getState().live).toBeNull();
    expect(marksOf("src/a.ts").list).toEqual([]);
  });

  it("an editor opened for a project that is not the open one sends nothing", () => {
    open(other);
    openLive("src/a.ts", "a", acme);
    expect(checks()).toEqual([]);
  });

  it("back in its project the text is checked again", () => {
    open(acme);
    openLive("src/a.ts", "a", acme);
    open(other);
    store.pauseLive();
    open(acme);
    openLive("src/a.ts", "abc", acme);
    expect(checks().at(-1)).toMatchObject({ path: "src/a.ts", text: "abc" });
  });
});

describe("the project file view (§85.1)", () => {
  it("checks a JS / TS / Vue file on disk (no text) when it opens, and marks the view's answer apart from the editor's", () => {
    useStore.setState((s) => ({ state: { ...s.state, project: { path: "/work/acme", root: "/work/acme", name: "acme", branch: "main" } } as never }));
    store.openView("src/b.ts");
    const sentView = checks().at(-1)!;
    expect(sentView).toEqual({ type: "file_diagnostics", path: "src/b.ts", version: sentView.version });
    expect("text" in sentView).toBe(false);
    applyDiagnosticsEvent(event("src/b.ts", sentView.version, { diagnostics: [err("on disk")] }));
    expect(marksOf("src/b.ts", "view").list.map((d) => d.message)).toEqual(["on disk"]);
    expect(marksOf("src/b.ts", "edit").list).toEqual([]);
    store.openView("src/App.java"); // not checked live
    expect(checks()).toHaveLength(1);
    expect(useDiagnostics.getState().view).toBeNull();
    store.openView("src/b.ts");
    store.closeView("src/b.ts");
    expect(useDiagnostics.getState().view).toBeNull();
  });
});

describe("never waiting forever (a restarted engine, a lost answer)", () => {
  it("asks again when no answer came in time, or only starting; not after an answer", () => {
    vi.useFakeTimers();
    openLive("src/a.ts", "const a = 1;");
    vi.advanceTimersByTime(store.ANSWER_MS);
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(2);
    expect(checks()[1]).toMatchObject({ path: "src/a.ts", text: "const a = 1;" });
    applyDiagnosticsEvent(event("src/a.ts", checks()[1]!.version, { status: "starting" }));
    vi.advanceTimersByTime(store.ANSWER_MS + SEND_MS);
    expect(checks()).toHaveLength(2); // the second wait is twice as long
    vi.advanceTimersByTime(store.ANSWER_MS);
    expect(checks()).toHaveLength(3);
    applyDiagnosticsEvent(event("src/a.ts", checks()[2]!.version, { diagnostics: [err("x")] }));
    vi.advanceTimersByTime(store.ANSWER_MS * 2);
    expect(checks()).toHaveLength(3);
  });

  it("asks again when the marks shown are an older version's and the newer version's answer never came", () => {
    vi.useFakeTimers();
    openLive("src/a.ts", "a");
    applyDiagnosticsEvent(event("src/a.ts", checks()[0]!.version, { diagnostics: [err("x")] }));
    editLive("src/a.ts", "ab");
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(2);
    vi.advanceTimersByTime(store.ANSWER_MS + SEND_MS); // the answer for "ab" was lost
    expect(checks()).toHaveLength(3);
    expect(checks()[2]).toMatchObject({ path: "src/a.ts", text: "ab" });
    applyDiagnosticsEvent(event("src/a.ts", checks()[2]!.version, { status: "timeout" })); // the engine waits itself
    vi.advanceTimersByTime(store.ANSWER_MS * 4);
    expect(checks()).toHaveLength(3);
  });

  it("checks the shown files again when the engine's files move or it starts again, keeping the marks until the answer", () => {
    vi.useFakeTimers();
    useStore.setState((s) => ({ state: { ...s.state, project: { path: "/work/acme", root: "/work/acme", name: "acme", branch: "main" } } as never }));
    openLive("src/a.ts", "typed", "/work/acme");
    applyDiagnosticsEvent(event("src/a.ts", checks()[0]!.version, { diagnostics: [err("x")] }));
    store.openView("src/b.ts");
    store.recheckDiagnostics();
    vi.advanceTimersByTime(SEND_MS);
    const again = checks().slice(2);
    expect(again.map((c) => [c.path, c.text])).toEqual([["src/b.ts", undefined], ["src/a.ts", "typed"]]);
    expect(marksOf("src/a.ts").list).toHaveLength(1);
  });
});

describe("a server that keeps starting", () => {
  it("is asked again less and less often, up to 8 minutes; an answer or an edit starts the wait over", () => {
    vi.useFakeTimers();
    store.openView("src/b.ts");
    const starting = () => applyDiagnosticsEvent(event("src/b.ts", checks().at(-1)!.version, { status: "starting" }));
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      starting();
      const before = checks().length;
      let waited = 0;
      while (checks().length === before) {
        vi.advanceTimersByTime(10_000);
        waited += 10_000;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([50_000, 100_000, 200_000, 400_000, 480_000, 480_000]);
    // An answer that is not "starting" starts the wait over.
    applyDiagnosticsEvent(event("src/b.ts", checks().at(-1)!.version, { status: "timeout" }));
    store.recheckDiagnostics(); // the files moved: asked again, and "starting" again
    starting();
    const before = checks().length;
    vi.advanceTimersByTime(store.ANSWER_MS);
    expect(checks()).toHaveLength(before + 1);
    // An edit in the editor starts its own wait over.
    openLive("src/a.ts", "a");
    applyDiagnosticsEvent(event("src/a.ts", checks().at(-1)!.version, { status: "starting" }));
    vi.advanceTimersByTime(store.ANSWER_MS + SEND_MS);
    const n = checks().filter((c) => c.path === "src/a.ts").length;
    editLive("src/a.ts", "ab");
    vi.advanceTimersByTime(SEND_MS);
    applyDiagnosticsEvent(event("src/a.ts", checks().at(-1)!.version, { status: "starting" }));
    vi.advanceTimersByTime(store.ANSWER_MS + SEND_MS);
    expect(checks().filter((c) => c.path === "src/a.ts").length).toBe(n + 2);
  });
});

describe("ESLint's marks beside the language server's (§85.10)", () => {
  const lint = (p: Record<string, unknown> = {}) => useStore.setState((s) => ({ state: { ...s.state, lint: { config: "eslint.config.mjs", version: "9.9.0", allowed: true, ts: true, ...p } } as never }));
  const es = (message: string): Diagnostic => ({ line: 2, column: 1, endLine: 2, endColumn: 4, severity: "warning", message, source: "eslint", code: "no-var" });
  afterEach(() => useStore.setState((s) => ({ state: { ...s.state, lint: undefined } as never })));

  it("keeps each source's answer: neither replaces the other's marks, and a new version dims only the source not answered yet", () => {
    vi.useFakeTimers();
    lint();
    openLive("src/a.ts", "a");
    const v1 = checks()[0]!.version;
    applyDiagnosticsEvent(event("src/a.ts", v1, { source: "eslint", diagnostics: [es("var")] }));
    applyDiagnosticsEvent(event("src/a.ts", v1, { diagnostics: [err("type")] }));
    expect(marksOf("src/a.ts").list.map((d) => d.message)).toEqual(["type", "var"]);
    editLive("src/a.ts", "ab");
    vi.advanceTimersByTime(SEND_MS);
    const v2 = checks().at(-1)!.version;
    applyDiagnosticsEvent(event("src/a.ts", v2, { diagnostics: [] })); // tsserver first: ESLint's older marks stay, dimmed
    const groups = store.markGroupsOf("src/a.ts");
    expect(groups.ts).toEqual({ list: [], dim: false });
    expect(groups.eslint).toMatchObject({ list: [{ message: "var" }], dim: true });
    applyDiagnosticsEvent(event("src/a.ts", v2, { source: "eslint", status: "timeout", error: "took too long" }));
    expect(store.markGroupsOf("src/a.ts").eslint.dim).toBe(true);
    applyDiagnosticsEvent(event("src/a.ts", v2, { source: "eslint", diagnostics: [] }));
    expect(store.markGroupsOf("src/a.ts").eslint).toEqual({ list: [], dim: false });
  });

  it("ESLint revoked or gone: its marks go at once, the language server's stay; a late ESLint answer is dropped", () => {
    lint();
    openLive("src/a.ts", "a");
    const v = checks()[0]!.version;
    applyDiagnosticsEvent(event("src/a.ts", v, { source: "eslint", diagnostics: [es("var")] }));
    applyDiagnosticsEvent(event("src/a.ts", v, { diagnostics: [err("type")] }));
    lint({ allowed: false });
    store.followLint(useStore.getState().state.lint);
    expect(marksOf("src/a.ts").list.map((d) => d.message)).toEqual(["type"]);
    applyDiagnosticsEvent(event("src/a.ts", v, { source: "eslint", diagnostics: [es("late")] }));
    expect(marksOf("src/a.ts").list.map((d) => d.message)).toEqual(["type"]);
    lint();
    applyDiagnosticsEvent(event("src/a.ts", v, { source: "eslint", diagnostics: [es("var")] }));
    useStore.setState((s) => ({ state: { ...s.state, lint: undefined } as never }));
    store.followLint(undefined);
    expect(useDiagnostics.getState().live?.eslint.diagnostics).toEqual([]);
  });

  it("ESLint uninstalled since (state.lint.unavailable): its marks go at once; installed again, the shown file is asked again", () => {
    vi.useFakeTimers();
    lint();
    openLive("src/a.ts", "a");
    const v = checks()[0]!.version;
    applyDiagnosticsEvent(event("src/a.ts", v, { source: "eslint", diagnostics: [es("var")] }));
    applyDiagnosticsEvent(event("src/a.ts", v, { diagnostics: [err("type")] }));
    const before = useStore.getState().state.lint;
    lint({ unavailable: "ESLint is not installed in the project (node_modules/eslint)" });
    store.followLint(useStore.getState().state.lint, before);
    expect(marksOf("src/a.ts").list.map((d) => d.message)).toEqual(["type"]);
    applyDiagnosticsEvent(event("src/a.ts", v, { source: "eslint", diagnostics: [es("late")] }));
    expect(marksOf("src/a.ts").list.map((d) => d.message)).toEqual(["type"]);
    const gone = useStore.getState().state.lint;
    lint();
    store.followLint(useStore.getState().state.lint, gone);
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(2);
  });

  it("the wait follows the language server's answer: an ESLint answer alone does not count", () => {
    vi.useFakeTimers();
    lint();
    openLive("src/a.ts", "a");
    applyDiagnosticsEvent(event("src/a.ts", checks()[0]!.version, { source: "eslint", diagnostics: [es("var")] }));
    vi.advanceTimersByTime(store.ANSWER_MS + SEND_MS);
    expect(checks()).toHaveLength(2);
  });
});

describe("the setting off, ESLint allowed: only ESLint answers (§85.10)", () => {
  const lint = (p: Record<string, unknown> = {}) => useStore.setState((s) => ({ settings: { languageServer: false } as never, state: { ...s.state, lint: { config: ".eslintrc.json", version: "8.57.0", allowed: true, ...p } } as never }));
  const es = (message: string): Diagnostic => ({ line: 1, column: 1, endLine: 1, endColumn: 4, severity: "error", message, source: "eslint", code: "no-undef" });
  afterEach(() => useStore.setState((s) => ({ state: { ...s.state, lint: undefined } as never })));

  it("sends a file ESLint lints, and the wait follows ESLint's answer", () => {
    vi.useFakeTimers();
    lint();
    openLive("src/a.js", "x");
    expect(checks()).toEqual([{ type: "file_diagnostics", path: "src/a.js", version: expect.any(String), text: "x" }]);
    expect(useDiagnostics.getState().live).toMatchObject({ status: "off", eslint: { status: "waiting" } });
    vi.advanceTimersByTime(store.ANSWER_MS + SEND_MS); // no ESLint answer: asked again
    expect(checks()).toHaveLength(2);
    applyDiagnosticsEvent(event("src/a.js", checks()[1]!.version, { source: "eslint", diagnostics: [es("x is not defined")] }));
    expect(marksOf("src/a.js").list.map((d) => d.message)).toEqual(["x is not defined"]);
    vi.advanceTimersByTime(store.ANSWER_MS * 4);
    expect(checks()).toHaveLength(2);
    // Typing goes on: still sent; the editor's close sends nothing (the language server never had the text).
    editLive("src/a.js", "xy");
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(3);
    closeLive("src/a.js");
    expect(checks()).toHaveLength(3);
  });

  it("not a TypeScript / Vue file a legacy config skips, nor while not allowed or not installed", () => {
    lint();
    openLive("src/a.ts", "a");
    store.openView("src/App.vue");
    lint({ allowed: false });
    openLive("src/a.js", "a");
    lint({ unavailable: "ESLint is not installed in the project" });
    store.openView("src/b.js");
    expect(checks()).toEqual([]);
    lint({ ts: true });
    openLive("src/a.ts", "a");
    expect(checks()).toHaveLength(1);
  });

  it("diagnostics_off for one file: no marks, nothing said, not asked again until it changes — and sending goes on", async () => {
    vi.useFakeTimers();
    lint();
    answer = (cmd) => (cmd.type === "file_diagnostics" && cmd.path === "src/a.js" ? { ok: false, error: "diagnostics_off", code: "diagnostics_off" } : { ok: true, reply: {} });
    openLive("src/a.js", "a");
    await vi.advanceTimersByTimeAsync(0);
    expect(useDiagnostics.getState().live).toMatchObject({ status: "off", eslint: { status: "off" }, diagnostics: [] });
    vi.advanceTimersByTime(store.ANSWER_MS * 4);
    store.recheckDiagnostics();
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(1);
    editLive("src/a.js", "ab"); // it changed: asked again
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(2);
    store.openView("src/b.js"); // another file is still linted
    expect(checks().at(-1)).toMatchObject({ path: "src/b.js" });
  });

  it("ESLint allowed after an edit no one was asked about: the text on screen goes, not the one the editor opened with", () => {
    vi.useFakeTimers();
    useStore.setState({ settings: { languageServer: false } as never });
    openLive("src/a.js", "a");
    editLive("src/a.js", "ab");
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toEqual([]);
    lint();
    store.recheckDiagnostics(true);
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toEqual([{ type: "file_diagnostics", path: "src/a.js", version: expect.any(String), text: "ab" }]);
  });

  it("the config takes TypeScript now (ts came): a shown .ts file is asked; it no longer does: its ESLint marks go, nothing is asked", () => {
    vi.useFakeTimers();
    lint();
    openLive("src/a.ts", "a");
    store.openView("src/App.vue");
    expect(checks()).toEqual([]);
    let before = useStore.getState().state.lint;
    lint({ ts: true });
    store.followLint(useStore.getState().state.lint, before);
    vi.advanceTimersByTime(SEND_MS);
    expect(checks().map((c) => [c.path, c.text])).toEqual([["src/a.ts", "a"]]); // the .vue file: still not taken
    applyDiagnosticsEvent(event("src/a.ts", checks()[0]!.version, { source: "eslint", diagnostics: [es("x is not defined")] }));
    expect(marksOf("src/a.ts").list).toHaveLength(1);
    before = useStore.getState().state.lint;
    lint();
    store.followLint(useStore.getState().state.lint, before);
    expect(marksOf("src/a.ts").list).toEqual([]);
    expect(useDiagnostics.getState().live).toMatchObject({ status: "off", eslint: { status: "off" } });
    vi.advanceTimersByTime(store.ANSWER_MS * 4);
    store.recheckDiagnostics();
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toHaveLength(1);
  });

  it("ESLint allowed later: the shown files are asked again (forced), not before", () => {
    vi.useFakeTimers();
    useStore.setState({ settings: { languageServer: false } as never });
    openLive("src/a.js", "a");
    store.recheckDiagnostics(true);
    expect(checks()).toEqual([]);
    lint();
    store.recheckDiagnostics(true);
    vi.advanceTimersByTime(SEND_MS);
    expect(checks()).toEqual([{ type: "file_diagnostics", path: "src/a.js", version: expect.any(String), text: "a" }]);
  });
});
