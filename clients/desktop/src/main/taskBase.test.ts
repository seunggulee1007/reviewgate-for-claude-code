/**
 * MARK: task-rules — §75.10: the run's engine on another base project (src/main/taskBase.ts) with fake engines — lent by the
 * base's window or opened without one, its refs, only the run's commands, a create's progress and folder, and an engine
 * opened for the sheet stopped only after what it runs has answered.
 */
import { describe, expect, it } from "vitest";
import type { EngineCommand, EngineEvent } from "@reviewgate/engine";
import { createTaskBases, type BaseEngine } from "./taskBase";

type Fake = BaseEngine & { disposed: number; sent: EngineCommand[]; emit(ev: EngineEvent): void; hold(): () => void };

const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeEngine(): Fake {
  const listeners = new Set<(ev: EngineEvent) => void>();
  let gate: Promise<void> | null = null;
  const f: Fake = {
    state: { branches: { remoteDefault: "origin/main", remotes: [{ name: "origin/main" }, { name: "origin/develop" }] } },
    disposed: 0,
    sent: [],
    on(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit: (ev) => listeners.forEach((l) => l(ev)),
    hold() {
      let release: () => void = () => undefined;
      gate = new Promise((r) => (release = r));
      return release;
    },
    async request(cmd) {
      f.sent.push(cmd);
      if (gate) await gate;
      if (cmd.type === "workbench_create") {
        f.emit({ type: "workbench_progress", path: "/work/other-wt/elsewhere", branch: "elsewhere", step: "create" });
        f.emit({ type: "workbench_progress", path: "/work/other-wt/feature-a", branch: cmd.branch, step: "create" });
      }
      return { type: "result", ok: true } as never;
    },
    async dispose() {
      f.disposed += 1;
    },
  };
  return f;
}

describe("the task base engine (§75.10)", () => {
  it("opens one without a window, gives its refs, runs only the run's commands and stops it when the sheet goes", async () => {
    const own = fakeEngine();
    const opened: string[] = [];
    const bases = createTaskBases<Fake>({ lent: () => undefined, open: async (p) => (opened.push(p), own) });
    expect(await bases.open(7, "/work/other")).toEqual({ ok: true, remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"] });
    expect(await bases.open(7, "/work/other/")).toMatchObject({ ok: true });
    expect(opened).toEqual(["/work/other"]);
    const progress: string[] = [];
    const reply = await bases.request(7, { type: "workbench_create", branch: "feature/a" } as EngineCommand, (ev) => progress.push(ev.branch));
    expect(reply).toEqual({ type: "result", ok: true, createdPath: "/work/other-wt/feature-a" });
    expect(progress).toEqual(["feature/a"]);
    expect(await bases.request(7, { type: "send", text: "hi" } as EngineCommand, () => undefined)).toEqual({ __error: "not a task start command: send" });
    expect(await bases.request(8, { type: "task_read" } as unknown as EngineCommand, () => undefined)).toMatchObject({ __error: expect.stringMatching(/^no_project/) });
    await bases.close(7);
    expect(own.disposed).toBe(1);
    expect(await bases.request(7, { type: "task_read" } as unknown as EngineCommand, () => undefined)).toMatchObject({ __error: expect.stringMatching(/^no_project/) });
  });

  it("a window that has the base open lends its engine, which is never stopped here", async () => {
    const lent = fakeEngine();
    const bases = createTaskBases<Fake>({ lent: (p, sender) => (p === "/work/other" && sender !== 3 ? lent : undefined), open: async () => "should not open" });
    expect(await bases.open(7, "/work/other")).toMatchObject({ ok: true });
    await bases.close(7);
    expect(lent.disposed).toBe(0);
  });

  it("a base that does not open says why", async () => {
    const bases = createTaskBases<Fake>({ lent: () => undefined, open: async () => "locked_by_other_session:42" });
    expect(await bases.open(7, "/work/other")).toEqual({ ok: false, error: "locked_by_other_session:42" });
    expect(await bases.open(7, 5)).toEqual({ ok: false, error: "no base project" });
  });

  it("the engine stops only after the create it runs has answered; another base lets the first go", async () => {
    const first = fakeEngine();
    const second = fakeEngine();
    const engines = [first, second, fakeEngine()];
    const bases = createTaskBases<Fake>({ lent: () => undefined, open: async () => engines.shift()! });
    await bases.open(7, "/work/one");
    const release = first.hold();
    const create = bases.request(7, { type: "workbench_create", branch: "feature/a" } as EngineCommand, () => undefined);
    const closing = bases.close(7);
    await Promise.resolve();
    expect(first.disposed).toBe(0);
    release();
    await create;
    await closing;
    expect(first.disposed).toBe(1);

    await bases.open(7, "/work/two");
    await bases.open(7, "/work/three"); // another base: the second engine goes
    await new Promise((r) => setTimeout(r, 0));
    expect(second.disposed).toBe(1);
  });

  it("a close while the base still opens stops the engine it opens, and answers only once it is gone", async () => {
    const late = fakeEngine();
    let finish: (e: Fake) => void = () => undefined;
    let started = 0;
    const bases = createTaskBases<Fake>({ lent: () => undefined, open: () => (started++, new Promise<Fake>((r) => (finish = r))) });
    const opening = bases.open(7, "/work/other");
    await tick();
    expect(started).toBe(1);
    let closed = false;
    const closing = bases.close(7).then(() => (closed = true));
    await tick();
    expect(closed).toBe(false); // the engine still opens: its lock is not let go yet
    finish(late);
    expect(await opening).toEqual({ ok: false, error: "cancelled" });
    await closing;
    expect(late.disposed).toBe(1);
  });

  it("a close before the open reached the engine opens none", async () => {
    let started = 0;
    const bases = createTaskBases<Fake>({ lent: () => undefined, open: async () => (started++, fakeEngine()) });
    const opening = bases.open(7, "/work/other");
    await bases.close(7);
    expect(await opening).toEqual({ ok: false, error: "cancelled" });
    expect(started).toBe(0);
  });

  it("two opens of one base while it still opens share one engine (never two on its lock)", async () => {
    const own = fakeEngine();
    let finish: (e: Fake) => void = () => undefined;
    let started = 0;
    const bases = createTaskBases<Fake>({ lent: () => undefined, open: () => (started++, new Promise<Fake>((r) => (finish = r))) });
    const first = bases.open(7, "/work/other");
    await tick();
    const second = bases.open(7, "/work/other/");
    finish(own);
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(started).toBe(1);
    expect(await bases.request(7, { type: "task_read" } as unknown as EngineCommand, () => undefined)).toEqual({ type: "result", ok: true });
  });

  it("another base asked while the first still opens: the first is let go and gone before the second opens", async () => {
    const one = fakeEngine();
    const two = fakeEngine();
    const order: string[] = [];
    let finishOne: (e: Fake) => void = () => undefined;
    let releaseDispose: () => void = () => undefined;
    one.dispose = () => (order.push("dispose one"), new Promise<void>((r) => (releaseDispose = r)));
    const bases = createTaskBases<Fake>({
      lent: () => undefined,
      open: (p) => (order.push(`open ${p}`), p === "/work/one" ? new Promise<Fake>((r) => (finishOne = r)) : Promise.resolve(two)),
    });
    const first = bases.open(7, "/work/one");
    await tick();
    const second = bases.open(7, "/work/two");
    finishOne(one);
    await tick();
    expect(order).toEqual(["open /work/one", "dispose one"]); // two waits for one's lock to go
    releaseDispose();
    expect(await first).toEqual({ ok: false, error: "cancelled" });
    expect(await second).toMatchObject({ ok: true });
    expect(order).toEqual(["open /work/one", "dispose one", "open /work/two"]);
    await bases.close(7);
    expect(two.disposed).toBe(1);
  });
});
