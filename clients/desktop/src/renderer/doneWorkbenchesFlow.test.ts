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
    expect(sent.filter((c) => c.type === "workbench_remove")).toEqual([{ type: "workbench_remove", path: "/work/acme-wt/a", force: false, deleteBranch: true }]);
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
    answer = () => ({ ok: true, reply: { type: "result", ok: true, branchKept: "error: the branch 'a' is not fully merged" } });
    expect(await m.removeDoneWorkbench(item("/work/acme-wt/a", { dirty: true }), true)).toEqual({ removed: true, note: "Removed — the branch was kept" });
    expect(sent.at(-1)).toMatchObject({ force: true, deleteBranch: true }); // a ticked row with a warning goes with force
  });

  it("text in that window's file editor (§83.7): kept or just saved there, nothing is removed — force or not; given up, it goes on", async () => {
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
    expect((await m.removeDoneWorkbench(item("/work/acme-wt/a", { dirty: true }), true)).removed).toBe(true);
  });

  it("a row ticked for its unpushed commits only is looked at again: a file saved there since the scan is not deleted with force", async () => {
    let now = item("/work/acme-wt/a", { unpushed: 2, dirty: true });
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items: [now] } } : { ok: true, reply: { type: "result", ok: true } });
    expect(await m.removeDoneWorkbench(item("/work/acme-wt/a", { unpushed: 2 }), true)).toEqual({ removed: false, note: "Has uncommitted changes" });
    expect(sent.map((c) => c.type)).toEqual(["workbench_done_scan"]);
    now = item("/work/acme-wt/a", { unpushed: 2 });
    expect((await m.removeDoneWorkbench(now, true)).removed).toBe(true);
    expect(sent.at(-1)).toMatchObject({ type: "workbench_remove", force: true });
  });

  it("a row the second look no longer lists is not removed with force", async () => {
    answer = (c) => (c.type === ("workbench_done_scan" as string) ? { ok: true, reply: { type: "workbench_done", items: [] } } : { ok: true, reply: { type: "result", ok: true } });
    const r = await m.removeDoneWorkbench(item("/work/acme-wt/a", { unpushed: 2 }), true);
    expect(r.removed).toBe(false);
    expect(r.note).toBeTruthy();
    expect(sent.map((c) => c.type)).toEqual(["workbench_done_scan"]);
  });
});
