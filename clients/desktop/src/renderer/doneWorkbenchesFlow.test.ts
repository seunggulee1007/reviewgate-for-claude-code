// MARK: task-rules — docs/PROTOCOL.md §75.5 on Windows: the scan, the automatic clean-up (only rows that lose nothing and are
// not this window's own, branch too), an engine without the scan (no notice, the menu item off), and the removal's refusals
// (`worktree_locked`, `worktree_dirty`) and `branchKept` in the user's words.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EngineCommand } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import type { WorkbenchDone } from "./doneWorkbenches";

const sent: EngineCommand[] = [];
const closed: string[] = [];
let inWindow: "none" | "closed" | "kept" | "saved" = "none";
let answer: (c: EngineCommand) => { ok: true; reply: unknown } | { ok: false; error: string; code?: string } = () => ({ ok: true, reply: { type: "result", ok: true } });

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true, addEventListener: () => undefined, removeEventListener: () => undefined };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rgInitialProject: null,
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => {
        sent.push(c);
        return answer(c);
      },
      closeProjectInWindow: async (p: string) => (closed.push(p), inWindow),
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  };
  const store = await import("./store");
  const flow = await import("./doneWorkbenchesFlow");
  return { ...store, ...flow };
}

const item = (path: string, o: Partial<WorkbenchDone> = {}): WorkbenchDone => ({ path, branch: path.split("/").pop()!, reason: "pr_merged", pr: 4, dirty: false, unpushed: 0, locked: false, ...o });

describe("finished workbenches (§75.5)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  beforeEach(() => {
    sent.length = 0;
    closed.length = 0;
    inWindow = "none";
    m.useDoneWorkbenches.setState({ items: [], supported: true, scanning: false, root: null, dismissed: null });
    m.useStore.setState((s) => ({ settings: { ...(s.settings ?? {}), autoCleanDoneWorkbenches: true } as never, state: { ...s.state, project: { path: "/work/acme", root: "/work/acme", name: "acme" } as never } }));
  });

  it("an automatic scan removes, branch too, only what loses nothing and is not this window's; the rest wait for the notice", async () => {
    const items = [item("/work/acme-wt/a"), item("/work/acme-wt/b", { dirty: true }), item("/work/acme-wt/c", { locked: true }), item("/work/acme", { reason: "merged" })];
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items } } : { ok: true, reply: { type: "result", ok: true } });
    const left = await m.scanDoneWorkbenches({ fetch: false, auto: true });
    expect(sent[0]).toMatchObject({ type: "workbench_done_scan", fetch: false });
    expect(sent.filter((c) => c.type === "workbench_remove")).toEqual([{ type: "workbench_remove", path: "/work/acme-wt/a", force: false, deleteBranch: true, branch: "a" }]);
    expect(closed).toEqual(["/work/acme-wt/a"]);
    expect(left.map((i) => i.path)).toEqual(["/work/acme-wt/b", "/work/acme-wt/c", "/work/acme"]);
    expect(m.useDoneWorkbenches.getState().items).toHaveLength(3);
  });

  it("with the switch off nothing is removed", async () => {
    m.useStore.setState((s) => ({ settings: { ...s.settings!, autoCleanDoneWorkbenches: false } }));
    answer = () => ({ ok: true, reply: { type: "workbench_done", items: [item("/work/acme-wt/a")] } });
    await m.scanDoneWorkbenches({ fetch: true, auto: true });
    expect(sent.map((c) => c.type)).toEqual(["workbench_done_scan"]);
  });

  it("an engine without the scan: no items, no further scans", async () => {
    answer = () => ({ ok: false, error: "unknown command: workbench_done_scan", code: "unknown_command" });
    expect(await m.scanDoneWorkbenches({ fetch: true, auto: true })).toEqual([]);
    expect(m.useDoneWorkbenches.getState().supported).toBe(false);
    await m.scanDoneWorkbenches({ fetch: true, auto: true });
    expect(sent).toHaveLength(1);
  });

  it("a removal says why not, or that git kept the branch", async () => {
    answer = () => ({ ok: false, error: "worktree_locked:4242", code: "worktree_locked" });
    expect(await m.removeDoneWorkbench(item("/work/acme-wt/a"), true)).toEqual({ removed: false, note: "Open in another window" });
    answer = () => ({ ok: false, error: "worktree_dirty", code: "worktree_dirty" });
    expect(await m.removeDoneWorkbench(item("/work/acme-wt/a"), true)).toEqual({ removed: false, note: "Has uncommitted changes" });
    const ticked = item("/work/acme-wt/a", { dirty: true });
    answer = (c) => ({ ok: true, reply: c.type === ("workbench_done_scan" as string) ? { type: "workbench_done", items: [ticked] } : { type: "result", ok: true, branchKept: "error: the branch 'a' is not fully merged" } });
    expect(await m.removeDoneWorkbench(ticked, true)).toEqual({ removed: true, note: "Removed — the branch was kept" });
    expect(sent.at(-1)).toMatchObject({ force: true, deleteBranch: true }); // a ticked row with a warning goes with force
  });

  it("text in that window's file editor (§83.7): kept, saved or still being saved there, nothing is removed — force or not; given up, it goes on", async () => {
    answer = () => ({ ok: true, reply: { type: "result", ok: true } });
    for (const said of ["kept", "saved"] as const) {
      inWindow = said;
      for (const row of [item("/work/acme-wt/a"), item("/work/acme-wt/a", { dirty: true })]) {
        const r = await m.removeDoneWorkbench(row, true);
        expect(r.removed).toBe(false);
        expect(r.note).toBeTruthy();
      }
    }
    expect(sent).toEqual([]);
    inWindow = "closed";
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items: [item("/work/acme-wt/a", { dirty: true })] } } : { ok: true, reply: { type: "result", ok: true } });
    expect((await m.removeDoneWorkbench(item("/work/acme-wt/a", { dirty: true }), true)).removed).toBe(true);
  });

  it("a commit made there while the sheet was open: the ticked row's head goes along, the engine's refusal is the row's reason and the row is looked at again", async () => {
    const shown = item("/work/acme-wt/a", { head: "aaa111" });
    const now = item("/work/acme-wt/a", { unpushed: 1, head: "bbb222" });
    for (const force of [false, true]) {
      sent.length = 0;
      m.useDoneWorkbenches.setState({ items: [shown] });
      answer = (c) => {
        if (c.type === ("workbench_done_scan" as string)) return { ok: true, reply: { type: "workbench_done", items: [force && !sent.some((s) => s.type === "workbench_remove") ? shown : now] } };
        return (c as { head?: string }).head === "bbb222" ? { ok: true, reply: { type: "result", ok: true } } : { ok: false, error: "worktree_head_changed", code: "worktree_head_changed" };
      };
      expect(await m.removeDoneWorkbench(shown, true, force)).toEqual({ removed: false, note: "Its commits changed since it was ticked" });
      expect(sent.find((c) => c.type === "workbench_remove")).toEqual({ type: "workbench_remove", path: shown.path, force, deleteBranch: true, head: "aaa111", branch: "a" });
      expect(m.useDoneWorkbenches.getState().items).toEqual([now]);
    }
  });

  it("a row ticked for its unpushed commits only is looked at again: a file saved there since the scan is not deleted with force", async () => {
    let now = item("/work/acme-wt/a", { unpushed: 2, dirty: true });
    const shown = item("/work/acme-wt/a", { unpushed: 2 });
    m.useDoneWorkbenches.setState({ items: [shown] });
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items: [now] } } : { ok: true, reply: { type: "result", ok: true } });
    expect(await m.removeDoneWorkbench(shown, true)).toEqual({ removed: false, note: "Has uncommitted changes" });
    expect(sent).toEqual([{ type: "workbench_done_scan", fetch: false }]);
    expect(m.useDoneWorkbenches.getState().items).toEqual([now]); // the row says it now: ticked again, it goes
    expect((await m.removeDoneWorkbench(now, true)).removed).toBe(true);
    now = shown;
    expect((await m.removeDoneWorkbench(now, true)).removed).toBe(true);
    expect(sent.at(-1)).toMatchObject({ type: "workbench_remove", force: true });
  });

  it("only what is new stops a forced removal: more commits, another session; fewer warnings do not", async () => {
    const shown = item("/work/acme-wt/a", { unpushed: 2, dirty: true });
    let now = shown;
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items: [now] } } : { ok: true, reply: { type: "result", ok: true } });
    now = { ...shown, unpushed: 3 };
    expect(await m.removeDoneWorkbench(shown, true)).toEqual({ removed: false, note: "3 commits not pushed" });
    now = { ...shown, locked: true };
    expect(await m.removeDoneWorkbench(shown, true)).toEqual({ removed: false, note: "Open in another window" });
    expect(sent.some((c) => c.type === "workbench_remove")).toBe(false);
    now = { ...shown, unpushed: 1, dirty: false };
    expect((await m.removeDoneWorkbench(shown, true)).removed).toBe(true);
  });

  it("a row the new scan does not list, or lists on another branch, and a scan that fails: nothing is removed", async () => {
    const shown = item("/work/acme-wt/a", { unpushed: 2 });
    for (const items of [[], [{ ...shown, branch: "b" }]]) {
      answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items } } : { ok: true, reply: { type: "result", ok: true } });
      expect(await m.removeDoneWorkbench(shown, true)).toEqual({ removed: false, note: "No longer listed as finished" });
    }
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: false, error: "git failed", code: "git_failed" } : { ok: true, reply: { type: "result", ok: true } });
    const r = await m.removeDoneWorkbench(shown, true);
    expect(r.removed).toBe(false);
    expect(r.note).toBeTruthy();
    expect(sent.some((c) => c.type === "workbench_remove")).toBe(false);
  });

  it("a removal without force does not scan again", async () => {
    answer = () => ({ ok: true, reply: { type: "result", ok: true } });
    expect((await m.removeDoneWorkbench(item("/work/acme-wt/a"), true)).removed).toBe(true);
    expect(sent.map((c) => c.type)).toEqual(["workbench_remove"]);
  });
});
