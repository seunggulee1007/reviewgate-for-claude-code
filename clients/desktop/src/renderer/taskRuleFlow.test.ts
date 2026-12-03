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
    expect(sent[1]).toEqual({ type: "workbench_create", branch: "feature/ACME/7", from: "origin/develop", fetch: true, task: { text: "Do it.", draft: true } });
    expect(listener).toBeNull();
    await io.openWorkbench("/work/other-wt/feature-ACME-7", false, true);
    expect(opened).toEqual([["/work/other-wt/feature-ACME-7", undefined, undefined, true, true]]);
    inUse = true;
    expect(await io.createWorkbench({ branch: "x", from: null, fetch: false, path: "", prompt: "" }, () => undefined)).toEqual({ inUse: "/work/other-wt/x" });
  });
});
