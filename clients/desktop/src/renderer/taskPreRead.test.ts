/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows: the task read ahead (taskPreRead.ts). Before it the sheet showed the
 * rule's raw template until Start; now one read per key fills the branch and folder suggestion, a stale key's result is
 * never shown, and Start takes the read done or awaits the one on its way (Cancel then ends the run as today).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "./i18n";
import type { TaskRule } from "../shared/taskStartSettings";
import { DEFAULT_TASK_START } from "../shared/taskStartSettings";
import type { TaskReadOutcome } from "./taskRuleFlow";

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
  return { ...(await import("./taskRuleFlow")), ...(await import("./taskRules")), ...(await import("./taskPreRead")), ...(await import("./taskStartPlan")) };
}

const tracker: TaskRule = { id: "r", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: "mcp", mcpServer: "tracker", base: "develop", branch: "feature/{project}/{number}", where: "workbench", autoSend: false };
const read: TaskReadOutcome = { ok: true, result: { title: "Cart total", fields: { project: "ACME", number: "7" }, summary: "Fix the cart total.", body: "", labels: [] } };
const LINK = "https://tasks.example.com/task/12/34";

/** A read that answers when the test says so. */
function deferred() {
  let answer!: (o: TaskReadOutcome) => void;
  const promise = new Promise<TaskReadOutcome>((r) => (answer = r));
  return { promise, answer };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the task read ahead (§75.4)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  const specOf = (rules: TaskRule[], text: string) => m.taskStartSpec(rules, DEFAULT_TASK_START, text)!;

  it("before: the sheet shows the rule's template; with the read ahead, real values — a name the user typed stays theirs", () => {
    const spec = specOf([tracker], LINK);
    expect(m.sheetNames(spec, "/work/acme", {}, {}).branch).toBe("feature/{project}/{number}");
    expect(m.sheetNames(spec, "/work/acme", {}, {}, read.ok === true ? read.result : null).branch).toBe("feature/ACME/7");
    expect(m.sheetNames(spec, "/work/acme", {}, { branch: "mine/7" }, read.ok === true ? read.result : null).branch).toBe("mine/7");
  });

  it("the key: the reference, the read and its server, the fields asked and the base — none without a read or a base", () => {
    const spec = specOf([tracker], LINK);
    const key = m.preReadKey(spec, "/work/acme");
    expect(key).not.toBeNull();
    expect(m.preReadKey(specOf([tracker], LINK), "/work/acme")).toBe(key);
    expect(m.preReadKey(spec, "/work/other")).not.toBe(key);
    expect(m.preReadKey(specOf([tracker], "https://tasks.example.com/task/12/35"), "/work/acme")).not.toBe(key);
    expect(m.preReadKey(specOf([{ ...tracker, mcpServer: "other" }], LINK), "/work/acme")).not.toBe(key);
    expect(m.preReadKey(specOf([{ ...tracker, branch: "feature/{project}" }], LINK), "/work/acme")).not.toBe(key);
    expect(m.preReadKey(spec, null)).toBeNull();
    expect(m.preReadKey(specOf([{ ...tracker, read: "none" }], LINK), "/work/acme")).toBeNull();
    expect(m.preReadKey(null, "/work/acme")).toBeNull();
  });

  it("one read per key; a stale key's answer is never shown; back to a key read before, nothing is read again", async () => {
    const shown: [string, string][] = [];
    const pre = m.createTaskPreReads((key, r) => shown.push([key, r.status]));
    const a = deferred();
    const b = deferred();
    let reads = 0;
    pre.want("A", () => (reads++, a.promise));
    pre.want("A", () => (reads++, a.promise));
    expect(reads).toBe(1);
    pre.want("B", () => (reads++, b.promise));
    a.answer(read);
    await tick();
    expect(shown).toEqual([["A", "reading"], ["A", "reading"], ["B", "reading"]]); // A's answer came for an old key
    b.answer({ ok: false, why: "Claude gave no answer" });
    await tick();
    expect(shown.at(-1)).toEqual(["B", "failed"]);
    pre.want("A", () => (reads++, a.promise));
    expect(shown.at(-1)).toEqual(["A", "done"]);
    pre.want("B", () => (reads++, b.promise));
    expect(shown.at(-1)).toEqual(["B", "failed"]); // a failed key is read again only at Start
    expect(reads).toBe(2);
  });

  it("Start: a read on its way is awaited, a read done is taken, a failed one is read again", async () => {
    const pre = m.createTaskPreReads(() => undefined);
    const a = deferred();
    let reads = 0;
    pre.want("A", () => (reads++, a.promise));
    const started = pre.readFor("A", async () => (reads++, read));
    a.answer(read);
    expect(await started).toBe(read);
    expect(await pre.readFor("A", async () => (reads++, read))).toBe(read);
    expect(reads).toBe(1);
    pre.want("B", async () => (reads++, { ok: false, why: "timeout" }));
    await tick();
    expect(await pre.readFor("B", async () => (reads++, read))).toBe(read);
    expect(reads).toBe(3);
    // Start's own read is the key's: the sheet asking for it after that reads nothing.
    await pre.readFor("C", async () => (reads++, read));
    pre.want("C", async () => (reads++, read));
    expect(reads).toBe(4);
  });

  it("closed: an answer on its way is dropped", async () => {
    const shown: string[] = [];
    const pre = m.createTaskPreReads((key, r) => shown.push(`${key}:${r.status}`));
    const a = deferred();
    pre.want("A", () => a.promise);
    pre.drop();
    a.answer(read);
    await tick();
    expect(shown).toEqual(["A:reading"]);
  });

  it("a run whose read is done ahead sends no second read and makes the read's names", async () => {
    const spec = specOf([tracker], LINK);
    const key = m.preReadKey(spec, "/work/acme");
    const pre = m.createTaskPreReads(() => undefined);
    let reads = 0;
    pre.want(key, async () => (reads++, read));
    await tick();
    const created: string[] = [];
    const io = {
      baseOpening: () => null,
      openBase: async () => null,
      read: () => pre.readFor(key, async () => (reads++, read)),
      refs: () => ({ remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"] }),
      shadow: () => false,
      createWorkbench: async (req: { branch: string }) => (created.push(req.branch), { path: "/work/acme-wt/x", existingBranch: false }),
      openWorkbench: async () => undefined,
      startHere: async () => null,
    };
    const s = m.createTaskStart(spec, "/work/acme", io, () => undefined);
    await s.start();
    expect(reads).toBe(1);
    expect(created).toEqual(["feature/ACME/7"]);
    expect(s.run.steps[0]).toEqual({ id: "read", status: "done" });
  });

  it("Cancel while Start awaits the read on its way ends the run as today's read does", async () => {
    const spec = specOf([tracker], LINK);
    const key = m.preReadKey(spec, "/work/acme");
    const pre = m.createTaskPreReads(() => undefined);
    const a = deferred();
    let reads = 0;
    pre.want(key, () => (reads++, a.promise));
    const created: string[] = [];
    const io = {
      baseOpening: () => null,
      openBase: async () => null,
      read: () => pre.readFor(key, async () => (reads++, read)),
      refs: () => ({ remoteDefault: "origin/main", remotes: ["origin/main"] }),
      shadow: () => false,
      createWorkbench: async (req: { branch: string }) => (created.push(req.branch), { path: "/work/acme-wt/x", existingBranch: false }),
      openWorkbench: async () => undefined,
      startHere: async () => null,
    };
    const s = m.createTaskStart(spec, "/work/acme", io, () => undefined);
    const run = s.start();
    await tick();
    expect(s.run.steps[0]).toEqual({ id: "read", status: "running" });
    s.cancel();
    a.answer(read);
    await run;
    expect(s.run.phase).toBe("cancelled");
    expect(created).toEqual([]);
    expect(reads).toBe(1);
  });

  it("an answer that is not the key's (another base asked meanwhile, the engine let go) is forgotten: back to the key, it is read again — no failed line", async () => {
    const shown: string[] = [];
    const pre = m.createTaskPreReads((key, r) => shown.push(`${key}:${r.status}`));
    const a = deferred();
    let reads = 0;
    pre.want("A", () => (reads++, a.promise.then(() => null)));
    pre.want("B", async () => (reads++, read));
    a.answer(read);
    await tick();
    pre.want("A", async () => (reads++, read));
    await tick();
    expect(reads).toBe(3);
    expect(shown).toEqual(["A:reading", "B:reading", "B:done", "A:reading", "A:done"]);
    // Still the key the sheet wants: read again at once.
    let again = 0;
    pre.want("C", async () => (again++ === 0 ? null : read));
    await tick();
    await tick();
    expect(again).toBe(2);
    expect(shown.at(-1)).toBe("C:done");
  });

  it("StrictMode mounts the sheet twice: revived, the read on its way is kept and said — not read again", async () => {
    const shown: string[] = [];
    const pre = m.createTaskPreReads((key, r) => shown.push(`${key}:${r.status}`));
    const a = deferred();
    let reads = 0;
    pre.revive();
    pre.want("A", () => (reads++, a.promise));
    pre.drop();
    pre.revive();
    pre.want("A", () => (reads++, a.promise));
    a.answer(read);
    await tick();
    expect(reads).toBe(1);
    expect(shown.at(-1)).toBe("A:done");
  });

  /** A run's IO in a window with no project (`here`) or one that shows the base (null), its calls in order. */
  function runIO(opening: "here" | null, order: string[]) {
    return {
      baseOpening: () => opening,
      openBase: async (path: string) => (order.push(`open ${path}`), null),
      read: async () => (order.push("run read"), read),
      refs: () => ({ remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"] }),
      shadow: () => false,
      createWorkbench: async () => (order.push("create"), { path: "/work/acme-wt/x", existingBranch: false }),
      openWorkbench: async () => undefined,
      startHere: async () => null,
    };
  }

  it("Start in a window with no project: the read ahead on its way is awaited, the task-base engine closed, then the base opened here", async () => {
    const spec = specOf([tracker], LINK);
    const key = m.preReadKey(spec, "/work/acme");
    const pre = m.createTaskPreReads(() => undefined);
    const a = deferred();
    const order: string[] = [];
    pre.want(key, () => a.promise.then((o) => (order.push("read ahead"), o)));
    const io = m.withReadAhead(runIO("here", order), key, pre, async () => void order.push("close task base"));
    const s = m.createTaskStart(spec, "/work/acme", io, () => undefined);
    const run = s.start();
    await tick();
    expect(order).toEqual([]); // the base waits for the read on the engine that holds its lock
    a.answer(read);
    await run;
    expect(order).toEqual(["read ahead", "close task base", "open /work/acme", "create"]);
    expect(s.run.phase).toBe("done");
  });

  it("Start in a window that shows the base: no task-base engine to close", async () => {
    const spec = specOf([tracker], LINK);
    const key = m.preReadKey(spec, "/work/acme");
    const pre = m.createTaskPreReads(() => undefined);
    const order: string[] = [];
    const io = m.withReadAhead(runIO(null, order), key, pre, async () => void order.push("close task base"));
    await m.createTaskStart(spec, "/work/acme", io, () => undefined).start();
    expect(order).toEqual(["run read", "create"]);
  });

  it("readTaskAhead on the task-base engine: an answer after the sheet asked for another base, or an open let go, does not count", async () => {
    const spec = specOf([tracker], LINK);
    const pending: (() => void)[] = [];
    const rg = {
      taskBaseOpen: async (path: string) => (path === "/work/gone" ? { ok: false as const, error: "cancelled" } : { ok: true as const, remoteDefault: null, remotes: [] }),
      taskBaseRequest: () => new Promise((r) => pending.push(() => r({ ok: true, reply: { title: "Cart total", fields: { project: "ACME", number: "7" }, summary: "" } }))),
      taskBaseClose: async () => undefined,
    } as never;
    const first = m.readTaskAhead(spec, "/work/acme", false, rg);
    await tick();
    const second = m.readTaskAhead(spec, "/work/other", false, rg);
    await tick();
    pending.forEach((answer) => answer());
    expect(await first).toBeNull();
    expect(await second).toMatchObject({ ok: true, result: { fields: { project: "ACME", number: "7" } } });
    expect(await m.readTaskAhead(spec, "/work/gone", false, rg)).toBeNull();
    await m.closeTaskBase(rg);
  });
});
