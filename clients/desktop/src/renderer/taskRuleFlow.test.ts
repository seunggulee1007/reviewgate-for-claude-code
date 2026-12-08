/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows: one start through `createTaskStart` with its IO faked — the base
 * opened first in a window with no project, the read and its refusals, a missing value asked inline, the fresh base, the
 * workbench already there, the end in ONE window (this one switches), the auto send, Esc after the workbench was made, and
 * a project window on another base project (§75.10: an engine on the base, this window stays, the workbench in its own).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkbenchProgressEvent } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import type { TaskRule } from "../shared/taskStartSettings";
import { DEFAULT_TASK_START } from "../shared/taskStartSettings";

vi.mock("./composerBridge", () => ({
  insertIntoComposer: () => true,
  composerTextWaiting: () => false,
  joinDraft: (d: string, text: string) => (d ? `${d}\n\n${text}` : text),
  useComposerInsert: () => undefined,
  taskLeftComposer: () => undefined,
  useTaskLeftComposer: () => undefined,
}));

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true, addEventListener: () => undefined, removeEventListener: () => undefined, activeElement: null };
  (globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rgInitialProject: null, rg: { onEvent: () => () => undefined, platform: "win32", sep: "\\" } };
  const flow = await import("./taskRuleFlow");
  const rules = await import("./taskRules");
  return { ...flow, ...rules };
}

const tracker: TaskRule = { id: "r", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: "mcp", mcpServer: "tracker", fieldHints: { project: "the project code" }, base: "develop", branch: "feature/{project}/{number}", where: "workbench", autoSend: true, prompt: "Do {project}-{number}.\n\n{summary}" };

type Calls = { opened: string[]; reads: number; created: { branch: string; from: string | null; fetch: boolean; path: string; prompt: string }[]; shown: [string, boolean, boolean][]; here: [string | null, string | null, boolean, string, boolean][] };

function fakeIO(o: { project?: boolean; background?: boolean; read?: () => unknown; create?: () => unknown; shadow?: boolean } = {}) {
  const calls: Calls = { opened: [], reads: 0, created: [], shown: [], here: [] };
  let project = o.project ?? false;
  const io = {
    baseOpening: () => (o.background ? ("background" as const) : project ? null : ("here" as const)),
    openBase: async (path: string) => {
      calls.opened.push(path);
      project = true;
      return null;
    },
    read: async () => {
      calls.reads += 1;
      return (o.read?.() ?? { ok: true, result: { title: "Cart total", fields: { project: "ACME", number: "7" }, summary: "Fix the cart total.", body: "", labels: [] } }) as never;
    },
    refs: () => ({ remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"] }),
    shadow: () => o.shadow === true,
    createWorkbench: async (req: Calls["created"][number], progress: (p: readonly WorkbenchProgressEvent[]) => void) => {
      calls.created.push(req);
      progress([{ type: "workbench_progress", path: "/work/acme-wt/x", branch: req.branch, step: "fetch", exitCode: 0 }, { type: "workbench_progress", path: "/work/acme-wt/x", branch: req.branch, step: "create" }]);
      return (o.create?.() ?? { path: "/work/acme-wt/feature/ACME/7", existingBranch: false }) as never;
    },
    openWorkbench: async (path: string, here: boolean, send: boolean) => void calls.shown.push([path, here, send]),
    startHere: async (branch: string | null, from: string | null, fetch: boolean, prompt: string, send: boolean) => (calls.here.push([branch, from, fetch, prompt, send]), null),
  };
  return { io, calls };
}

describe("one start (§75.4)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  const specOf = (rules: TaskRule[], text: string) => m.taskStartSpec(rules, DEFAULT_TASK_START, text)!;

  it("from a window with no project: the base opens, Claude reads the task, the workbench comes from origin/develop and this window switches to it, sending the prompt", async () => {
    const { io, calls } = fakeIO();
    const runs: string[] = [];
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", io, (r) => runs.push(r.phase));
    await s.start();
    expect(calls.opened).toEqual(["/work/acme"]);
    expect(calls.reads).toBe(1);
    expect(calls.created).toEqual([{ branch: "feature/ACME/7", from: "origin/develop", fetch: true, path: "", prompt: "Do ACME-7.\n\nFix the cart total." }]);
    expect(calls.shown).toEqual([["/work/acme-wt/feature/ACME/7", true, true]]);
    expect(s.run.phase).toBe("done");
    expect(s.run.steps.map((x) => `${x.id}:${x.status}`)).toEqual(["read:done", "fetch:done", "create:done", "setup:skipped", "open:done"]);
  });

  it("from a project window: no open, the workbench in its own window", async () => {
    const { io, calls } = fakeIO({ project: true });
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", io, () => undefined);
    await s.start();
    expect(calls.opened).toEqual([]);
    expect(calls.shown[0]![1]).toBe(false);
  });

  it("from a project window on another base project: the base opens in the background, the workbench opens in its own window", async () => {
    const { io, calls } = fakeIO({ project: true, background: true });
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/other", io, () => undefined);
    await s.start();
    expect(calls.opened).toEqual(["/work/other"]);
    expect(calls.created[0]).toMatchObject({ branch: "feature/ACME/7", from: "origin/develop", fetch: true });
    expect(calls.shown).toEqual([["/work/acme-wt/feature/ACME/7", false, true]]);
    expect(s.run.phase).toBe("done");
  });

  it("a base that does not open stops at the first step with the reason", async () => {
    const { io, calls } = fakeIO({ project: true, background: true });
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/other", { ...io, openBase: async () => "locked" }, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", error: "locked" });
    expect(s.run.steps.find((x) => x.id === "read")?.status).toBe("failed");
    expect(calls.reads).toBe(0);
  });

  it("a value the read did not give pauses the steps with a field; Continue goes on with it", async () => {
    const { io, calls } = fakeIO({ project: true, read: () => ({ ok: true, result: { title: "", fields: { project: "ACME" }, summary: "", body: "", labels: [] } }) });
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "paused", missing: ["number"] });
    expect(calls.created).toEqual([]);
    await s.resume({ number: "9" });
    expect(calls.created[0]!.branch).toBe("feature/ACME/9");
  });

  it("a read that failed offers Try Again and Enter by Hand; an engine without task_read asks inline", async () => {
    let fail = true;
    const { io, calls } = fakeIO({ project: true, read: () => (fail ? { ok: false, why: "Claude took more than 2 minutes" } : undefined) });
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "readFailed", error: "Claude took more than 2 minutes" });
    await s.enterByHand();
    expect(s.run).toMatchObject({ phase: "paused", missing: ["project", "number"] });
    fail = false;
    await s.retryRead();
    expect(calls.created[0]!.branch).toBe("feature/ACME/7");

    const old = fakeIO({ project: true, read: () => ({ ok: "unsupported" }) });
    const s2 = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", old.io, () => undefined);
    await s2.start();
    expect(s2.run).toMatchObject({ phase: "paused", missing: ["project", "number"] });
  });

  it("the task's workbench already there: Open instead of a new one", async () => {
    const { io } = fakeIO({ project: true, create: () => ({ inUse: "/work/acme-wt/feature/ACME/7" }) });
    const s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "exists", existingPath: "/work/acme-wt/feature/ACME/7" });
  });

  it("a rule that starts here: the branch from the fresh base, the prompt in this window", async () => {
    const { io, calls } = fakeIO({ project: true });
    const rule: TaskRule = { ...tracker, read: "none", match: "{project}-{number}", where: "branch", autoSend: false, prompt: "Do {project}-{number}." };
    const s = m.createTaskStart(specOf([rule], "ACME-12"), "/work/acme", io, () => undefined);
    await s.start();
    expect(calls.reads).toBe(0);
    expect(calls.here).toEqual([["feature/ACME/12", "origin/develop", true, "Do ACME-12.", false]]);
    expect(s.run.phase).toBe("done");
  });

  it("no rule: today's settings in the same sheet (the branch <prefix><id>, a draft)", async () => {
    const { io, calls } = fakeIO({ project: true });
    const spec = m.taskStartSpec([tracker], { ...DEFAULT_TASK_START, location: "workbench" }, "ACME-77");
    expect(spec?.rule).toBeNull();
    const s = m.createTaskStart(spec!, "/work/acme", io, () => undefined);
    await s.start();
    expect(calls.created[0]).toMatchObject({ branch: "feature/ACME-77", from: "origin/main", fetch: true });
    expect(calls.shown[0]![2]).toBe(false);
  });

  it("Esc while the workbench is made: it stays, nothing opens", async () => {
    const { io, calls } = fakeIO({ project: true });
    let s: ReturnType<typeof m.createTaskStart> | null = null;
    const slow = { ...io, createWorkbench: async (...a: Parameters<typeof io.createWorkbench>) => (s!.cancel(), io.createWorkbench(...a)) };
    s = m.createTaskStart(specOf([tracker], "https://tasks.example.com/task/12/34"), "/work/acme", slow, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "cancelled", created: true });
    expect(calls.shown).toEqual([]);
  });

  it("names task_read's refusals in the user's words", () => {
    expect(m.taskReadRefusal({ code: "task_read_failed", error: "", detail: "timeout" })).toBe("Claude took more than 2 minutes");
    expect(m.taskReadRefusal({ code: "task_read_failed", error: "", detail: "mcp_server_missing:tracker" })).toBe("This project has no MCP server named tracker");
    expect(m.taskReadOf({ title: 3, fields: { project: "ACME", n: 4 }, summary: "x".repeat(5000) })).toEqual({ title: "", fields: { project: "ACME" }, summary: "x".repeat(4000), body: "", labels: [] });
  });

  it("a project window starts a workbench on any base; a new branch only on its own", () => {
    expect(m.baseBlocker("/work/acme", "/work/acme/")).toBeNull();
    expect(m.baseBlocker("/work/other", "/work/acme")).toBeNull();
    expect(m.baseBlocker("/work/other", "/work/acme", "workbench")).toBeNull();
    expect(m.baseBlocker("/work/acme", "/work/acme", "branch")).toBeNull();
    expect(m.baseBlocker("/work/other", "/work/acme", "branch")).toBe("A new branch is made in this window's own project — choose acme, or start the task in a workbench");
    expect(m.baseBlocker("/work/other", null, "branch")).toBeNull();
    expect(m.baseBlocker(null, null)).toBe("Choose the base project");
  });

  it("the background IO: the base through main, its refs, the create's progress and folder, branch_in_use, the window at the end", async () => {
    const sent: unknown[] = [];
    let listener: ((ev: WorkbenchProgressEvent) => void) | null = null;
    const opened: unknown[][] = [];
    (window as unknown as { rg: Record<string, unknown> }).rg.openWorkbenchWindow = async (...a: unknown[]) => void opened.push(a);
    let inUse = false;
    const rg = {
      taskBaseOpen: async (path: string) => (sent.push(["open", path]), { ok: true as const, remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"] }),
      taskBaseRequest: async (cmd: { type: string; branch?: string }) => {
        sent.push(cmd);
        if (inUse) return { ok: false as const, error: "branch_in_use:/work/other-wt/x", code: "branch_in_use", paths: ["/work/other-wt/x"] };
        listener?.({ type: "workbench_progress", path: "/work/other-wt/feature-ACME-7", branch: "other", step: "create" });
        listener?.({ type: "workbench_progress", path: "/work/other-wt/feature-ACME-7", branch: cmd.branch!, step: "create" });
        return { ok: true as const, reply: { type: "result", ok: true, existingBranch: true } };
      },
      onTaskBaseProgress: (cb: (ev: WorkbenchProgressEvent) => void) => ((listener = cb), () => (listener = null)),
    };
    const io = m.backgroundTaskStartIO(rg as never);
    expect(io.baseOpening()).toBe("background");
    expect(await io.openBase("/work/other")).toBeNull();
    expect(io.refs()).toEqual({ remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"] });
    expect(io.shadow()).toBe(false);
    const seen: number[] = [];
    const made = await io.createWorkbench({ branch: "feature/ACME/7", from: "origin/develop", fetch: true, path: "", prompt: "Do it." }, (p) => seen.push(p.length));
    expect(made).toEqual({ path: "/work/other-wt/feature-ACME-7", existingBranch: true });
    expect(seen).toEqual([1]);
    // §82.3: the location the check looked at goes with the create (the base project's setting).
    expect(sent[1]).toEqual({ type: "workbench_create", branch: "feature/ACME/7", location: "managed", from: "origin/develop", fetch: true, task: { text: "Do it.", draft: true } });
    expect(listener).toBeNull();
    await io.openWorkbench("/work/other-wt/feature-ACME-7", false, true);
    expect(opened).toEqual([["/work/other-wt/feature-ACME-7", undefined, undefined, true, true]]);
    inUse = true;
    expect(await io.createWorkbench({ branch: "x", from: null, fetch: false, path: "", prompt: "" }, () => undefined)).toEqual({ inUse: "/work/other-wt/x" });
  });
});

// MARK: task-changes — §82.4 item 4: the run with the sheet's choices — the engine's check before anything is made, the
// changes asked when nobody could ask before, each refusal on its own step with its fix, and a fix's try.
describe("one start with the sheet's choices (§82)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  const specOf = (rules: TaskRule[], text: string) => m.taskStartSpec(rules, DEFAULT_TASK_START, text)!;
  const branchRule: TaskRule = { ...tracker, read: "none", match: "{project}-{number}", where: "branch", autoSend: false, prompt: "Do {project}-{number}." };
  const wbRule: TaskRule = { ...branchRule, where: "workbench" };
  const clean = { path: "/work/acme", git: true, current: "main", uncommitted: 0, branches: ["main", "develop"], remotes: ["origin/main", "origin/develop"], remoteDefault: "origin/main" };
  type Extra = { changes?: string; existing?: boolean; requireFetch?: boolean };

  function io82(o: { check?: (req: { branch?: string; folder?: string; taskId?: string }) => unknown; here?: (extra: Extra, stopped?: () => boolean) => unknown; create?: () => unknown } = {}) {
    const { io, calls } = fakeIO({ project: true, create: o.create });
    const checks: unknown[] = [];
    const extras: Extra[] = [];
    return {
      calls,
      checks,
      extras,
      io: {
        ...io,
        refs: () => ({ remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"], local: ["main", "develop"] }),
        check: async (req: { branch?: string; folder?: string; taskId?: string }) => (checks.push(req), (o.check?.(req) ?? clean) as never),
        startHere: async (branch: string | null, from: string | null, fetch: boolean, prompt: string, send: boolean, { stopped, ...extra }: Extra & { stopped?: () => boolean } = {}) => {
          calls.here.push([branch, from, fetch, prompt, send]);
          extras.push(extra);
          return (o.here?.(extra, stopped) ?? null) as never;
        },
      },
    };
  }
  const steps = (run: { steps: { id: string; status: string }[] }) => run.steps.map((x) => `${x.id}:${x.status}`).join(" ");

  it("uncommitted changes nobody asked about: the run asks first, then sends the answer (requireFetch with the fetch)", async () => {
    const { io, calls, extras } = io82({ check: () => ({ ...clean, uncommitted: 2 }) });
    const choose = () => ({ ...m.specChoices(specOf([branchRule], "ACME-12")), requireFetch: true });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined, choose);
    await s.start();
    expect(s.run.phase).toBe("asking");
    expect(s.run.fix).toEqual({ kind: "changes", count: 2, current: "main" }); // the run's own count, said in the question
    expect(calls.here).toEqual([]);
    expect(steps(s.run)).toBe("read:skipped fetch:waiting create:waiting setup:skipped open:waiting");
    await s.retry({ changes: "leave" });
    expect(calls.here).toEqual([["feature/ACME/12", "origin/develop", true, "Do ACME-12.", false]]);
    expect(extras).toEqual([{ changes: "leave", requireFetch: true }]);
    expect(s.run.phase).toBe("done");
  });

  it("a fetch that failed marks the fetch step with its fixes; 가지고 있는 origin/develop로 시작 goes on without fetching", async () => {
    let offline = true;
    const { io, calls } = io82({ here: () => (offline ? { message: "x", code: "fetch_failed", detail: "Could not resolve host", error: "fetch_failed:Could not resolve host", paths: [] } : null) });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", error: "Couldn't get the latest code: Could not resolve host", fix: { kind: "fetch", local: "origin/develop" } });
    expect(steps(s.run)).toBe("read:skipped fetch:failed create:waiting setup:skipped open:waiting");
    offline = false;
    await s.retry({ base: { from: "origin/develop", fetch: false } });
    expect(calls.here[1]).toEqual(["feature/ACME/12", "origin/develop", false, "Do ACME-12.", false]);
    expect(s.run.phase).toBe("done");
    expect(steps(s.run)).toBe("read:skipped fetch:skipped create:done setup:skipped open:done");
  });

  it("changes that cannot come along: the create step (the fetch ran) with the files, then <current>에 두기로 시작", async () => {
    const { io, extras } = io82({ check: () => ({ ...clean, uncommitted: 1 }), here: (e) => (e.changes === "bring" ? { message: "Your changes to a.txt can't come along", code: "changes_conflict", detail: "a.txt", error: "", paths: ["a.txt"] } : null) });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined, () => ({ ...m.specChoices(specOf([branchRule], "ACME-12")), changes: "bring" }));
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", fix: { kind: "bring", paths: ["a.txt"] } });
    expect(steps(s.run)).toBe("read:skipped fetch:done create:failed setup:skipped open:waiting");
    await s.retry({ changes: "leave" });
    expect(extras.map((e) => e.changes)).toEqual(["bring", "leave"]);
    expect(s.run.phase).toBe("done");
    // Leaving them met a file the ignore patterns keep: bringing would meet it too — the fix is a new folder only.
    const kept = io82({ check: () => ({ ...clean, uncommitted: 1 }), here: () => ({ message: "x", code: "changes_conflict", detail: "build/out.js", error: "", paths: ["build/out.js"] }) });
    const k = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", kept.io, () => undefined, () => ({ ...m.specChoices(specOf([branchRule], "ACME-12")), changes: "leave" }));
    await k.start();
    expect(k.run.fix).toEqual({ kind: "bring", paths: ["build/out.js"], left: true });
  });

  it("the branch checked out here (a name known only after the read): 지금 브랜치 그대로 or another name, nothing made — as the Mac", async () => {
    const onIt = { ...clean, current: "feature/ACME/12", branch: { name: "feature/ACME/12", valid: true, exists: true, worktree: "/work/acme" } };
    const { io, calls } = io82({ check: () => onIt });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", error: "You're on this branch now", fix: { kind: "onBranch", name: "feature/ACME/12" } });
    expect(steps(s.run)).toContain("create:failed");
    expect(calls.here).toEqual([]);
    await s.retry({ way: "current" });
    expect(calls.here).toEqual([[null, null, false, "Do ACME-12.", false]]);
    expect(s.run.phase).toBe("done");
    // A workbench for the branch checked out right here: the same fix, never "open" this very folder.
    const wb = io82({ check: () => onIt });
    const w = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", wb.io, () => undefined);
    await w.start();
    expect(w.run).toMatchObject({ phase: "failed", fix: { kind: "onBranch", name: "feature/ACME/12" } });
    expect(wb.calls.created).toEqual([]);
  });

  it("a branch that is there: nothing is made until it is opened (switch_branch, no fetch); a name git refuses stops at the create", async () => {
    const exists = { ...clean, branch: { name: "feature/ACME/12", valid: true, exists: true, worktree: null } };
    const { io, calls, extras } = io82({ check: () => exists });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", error: "That branch already exists", fix: { kind: "branchExists", name: "feature/ACME/12" } });
    expect(calls.here).toEqual([]);
    await s.retry({ existing: true });
    expect(calls.here).toEqual([["feature/ACME/12", null, false, "Do ACME-12.", false]]);
    expect(extras).toEqual([{ existing: true }]);
    expect(s.run).toMatchObject({ phase: "done", existingBranch: true });
    const bad = io82({ check: () => ({ ...clean, branch: { name: "feature/ACME/12", valid: false, exists: false, worktree: null } }) });
    const b = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", bad.io, () => undefined);
    await b.start();
    expect(b.run).toMatchObject({ phase: "failed", fix: { kind: "branchName" } });
  });

  it("0.6.1: a branch only on the remote found at Start: the create step with <remote>에서 시작, which goes on from it (fetched), both ways", async () => {
    const remote = { ...clean, branch: { name: "feature/ACME/12", valid: true, exists: false, worktree: null, remote: "origin/feature/ACME/12" } };
    const { io, calls } = io82({ check: () => remote });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", error: "That branch is on the remote only", fix: { kind: "branchOnRemote", remote: "origin/feature/ACME/12" } });
    expect(steps(s.run)).toContain("create:failed");
    expect(calls.here).toEqual([]);
    await s.retry({ base: { from: "origin/feature/ACME/12", fetch: true } });
    expect(calls.here).toEqual([["feature/ACME/12", "origin/feature/ACME/12", true, "Do ACME-12.", false]]);
    expect(s.run.phase).toBe("done");
    const wb = io82({ check: () => remote });
    const w = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", wb.io, () => undefined);
    await w.start();
    expect(w.run).toMatchObject({ phase: "failed", fix: { kind: "branchOnRemote", remote: "origin/feature/ACME/12" } });
    expect(wb.calls.created).toEqual([]);
  });

  it("a workbench: this task's workbench opens instead; a taken folder gives way to the free one (said); a path_exists after all offers the free one", async () => {
    const own = io82({ check: () => ({ ...clean, branch: { name: "feature/ACME/12", valid: true, exists: true, worktree: "/work/acme-wt/feature-ACME-12" } }) });
    const a = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", own.io, () => undefined);
    await a.start();
    expect(a.run).toMatchObject({ phase: "exists", existingPath: "/work/acme-wt/feature-ACME-12" });
    expect(own.calls.created).toEqual([]);

    const taken = io82({ check: () => ({ ...clean, branch: { name: "feature/ACME/12", valid: true, exists: false, worktree: null }, folder: { path: "/work/acme-wt/feature-ACME-12", state: "taken", branch: null, free: "/work/acme-wt/feature-ACME-12-12" } }) });
    const b = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", taken.io, () => undefined);
    await b.start();
    expect(taken.checks[0]).toEqual({ branch: "feature/ACME/12", taskId: "ACME-12" });
    expect(taken.calls.created[0]).toMatchObject({ branch: "feature/ACME/12", path: "/work/acme-wt/feature-ACME-12-12" });
    expect(b.run).toMatchObject({ phase: "done", note: "The folder is taken — making feature-ACME-12-12 instead" });

    let raced = true;
    const race = io82({
      check: (req) => (req.folder ? { ...clean, folder: { path: req.folder, state: "taken", branch: null, free: "/work/x-2" } } : clean),
      create: () => (raced ? { error: "The folder already exists: /work/x", refusal: { message: "The folder already exists: /work/x", code: "path_exists", detail: "/work/x", error: "path_exists:/work/x", paths: ["/work/x"] } } : { path: "/work/x-2", existingBranch: false }),
    });
    const c = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", race.io, () => undefined);
    await c.start();
    expect(c.run).toMatchObject({ phase: "failed", fix: { kind: "folder", taken: "/work/x", free: "/work/x-2" } });
    expect(steps(c.run)).toContain("create:failed");
    raced = false;
    await c.retry({ folder: "/work/x-2" });
    expect(race.calls.created[1]).toMatchObject({ path: "/work/x-2" });
    expect(c.run.phase).toBe("done");
  });

  it("the current branch as it is: nothing fetched or made — the prompt here", async () => {
    const { io, calls, checks } = io82();
    const s = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", io, () => undefined, () => ({ ...m.specChoices(specOf([wbRule], "ACME-12")), way: "current" }));
    await s.start();
    expect(calls.here).toEqual([[null, null, false, "Do ACME-12.", false]]);
    expect(calls.created).toEqual([]);
    expect(checks).toEqual([]);
    expect(steps(s.run)).toBe("read:skipped fetch:skipped create:skipped setup:skipped open:done");
    // Values only the branch or the folder would need are never asked — nor after a failed read's "직접 입력".
    const unread: TaskRule = { ...wbRule, match: "https://tasks.example.com/task/{projectId}/{taskId}", branch: "feature/{ticket}-{taskId}" };
    const asIs = () => ({ ...m.specChoices(specOf([unread], "https://tasks.example.com/task/12/34")), way: "current" as const });
    const quiet = io82();
    const q = m.createTaskStart(specOf([unread], "https://tasks.example.com/task/12/34"), "/work/acme", quiet.io, () => undefined, asIs);
    await q.start();
    expect(q.run.phase).toBe("done");
    expect(quiet.calls.here).toHaveLength(1);
    const failedRead = io82();
    const mcpRule: TaskRule = { ...unread, read: "mcp", mcpServer: "tracker" };
    const r = m.createTaskStart(specOf([mcpRule], "https://tasks.example.com/task/12/34"), "/work/acme", { ...failedRead.io, read: async () => ({ ok: false, why: "offline" }) as never }, () => undefined,
      () => ({ ...m.specChoices(specOf([mcpRule], "https://tasks.example.com/task/12/34")), way: "current" as const }));
    await r.start();
    expect(r.run.phase).toBe("readFailed");
    await r.enterByHand();
    expect(r.run.phase).toBe("done");
    expect(failedRead.calls.here).toHaveLength(1);
  });

  it("a branch made whose new chat did not open: the open step's ✕, and 다시 시도 opens it again — never the create", async () => {
    let chat = false;
    const { io, calls } = io82({ here: () => (chat ? null : "Could not open a new chat") });
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined);
    await s.start();
    expect(s.run).toMatchObject({ phase: "failed", error: "Could not open a new chat", fix: { kind: "retry" }, created: true });
    expect(steps(s.run)).toBe("read:skipped fetch:done create:done setup:skipped open:failed");
    chat = true;
    await s.retry();
    expect(calls.here).toEqual([["feature/ACME/12", "origin/develop", true, "Do ACME-12.", false], [null, null, false, "Do ACME-12.", false]]);
    expect(s.run.phase).toBe("done");
  });

  // §82.4 item 4: Cancel stops what has not started; a create on its way finishes (git is never stopped half-way) — as the Mac.
  it("Cancel while the branch is made: the run waits for it; the branch stays and the prompt is not put in; refused, it just ends", async () => {
    const phases: string[] = [];
    let s: ReturnType<typeof m.createTaskStart> | null = null;
    let stoppedThen: boolean | undefined;
    const made = io82({
      here: (_e, stopped) => {
        s!.cancel();
        expect(phases.at(-1)).toBe("running"); // nothing said yet: the sheet waits
        stoppedThen = stopped?.(); // startTaskOnBranch skips the fresh chat and the prompt
        return null;
      },
    });
    s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", made.io, (r) => phases.push(r.phase));
    await s.start();
    expect(stoppedThen).toBe(true);
    expect(s.run).toMatchObject({ phase: "cancelled", created: true, existingBranch: false });
    expect(steps(s.run)).toBe("read:skipped fetch:done create:done setup:skipped open:skipped");
    expect(phases.filter((p) => p === "cancelled")).toHaveLength(1);
    expect(phases).not.toContain("done");

    let t2: ReturnType<typeof m.createTaskStart> | null = null;
    const refused = io82({ here: () => (t2!.cancel(), { message: "x", code: "branch_failed", detail: "", error: "", paths: [] }) });
    t2 = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", refused.io, () => undefined);
    await t2.start();
    expect(t2.run).toMatchObject({ phase: "cancelled", created: false, fix: null });
  });

  it("Cancel while the workbench is made: what it made stays — its folder for 열기, nothing opens; refused or this task's, it just ends; nothing on its way ends at once", async () => {
    const phases: string[] = [];
    let s: ReturnType<typeof m.createTaskStart> | null = null;
    const made = io82({
      create: () => {
        s!.cancel();
        expect(phases.at(-1)).toBe("running");
        return { path: "/work/acme-ACME-12", existingBranch: false };
      },
    });
    s = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", made.io, (r) => phases.push(r.phase));
    await s.start();
    expect(s.run).toMatchObject({ phase: "cancelled", created: true, createdPath: "/work/acme-ACME-12" });
    expect(steps(s.run)).toBe("read:skipped fetch:done create:done setup:skipped open:skipped");
    expect(made.calls.shown).toEqual([]);
    expect(phases.filter((p) => p === "cancelled")).toHaveLength(1);

    for (const answer of [{ error: "boom", refusal: { message: "boom", code: "worktree_failed", detail: "", error: "", paths: [] } }, { inUse: "/work/acme-old" }]) {
      let t2: ReturnType<typeof m.createTaskStart> | null = null;
      const io = io82({ create: () => (t2!.cancel(), answer) });
      t2 = m.createTaskStart(specOf([wbRule], "ACME-12"), "/work/acme", io.io, () => undefined);
      await t2.start();
      expect(t2.run).toMatchObject({ phase: "cancelled", created: false, existingPath: null });
      expect(t2.run.createdPath).toBeUndefined();
    }

    // Asking about the changes (nothing on its way): Cancel ends the run at once.
    const asking = io82({ check: () => ({ ...clean, uncommitted: 2 }) });
    const t3 = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", asking.io, () => undefined);
    await t3.start();
    expect(t3.run.phase).toBe("asking");
    t3.cancel();
    expect(t3.run).toMatchObject({ phase: "cancelled", created: false });
  });

  it("a typed name that kept a {value} is filled in like the rule's template", async () => {
    const { io, calls } = io82();
    const s = m.createTaskStart(specOf([branchRule], "ACME-12"), "/work/acme", io, () => undefined, () => ({ ...m.specChoices(specOf([branchRule], "ACME-12")), branch: "fix/{project}-{number}" }));
    await s.start();
    expect(calls.here[0]![0]).toBe("fix/ACME-12");
  });
});
