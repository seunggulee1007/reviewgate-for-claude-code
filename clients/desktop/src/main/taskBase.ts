/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 / §75.10: "업무로 시작" in a project window with another base project. The run
 * needs an engine on the base: the window that has it open lends its own, else one is opened here without a window (nothing
 * shown, nothing focused) just for the run — stopped when the sheet goes (`rg:taskBase:close`), when its window closes, or
 * when the sheet opens another base, and only after the commands it is running have answered (a workbench half made is
 * never cut off). It holds the base's lock until disposed: one open per base on its way is shared, and the next open or a
 * close waits until the engines let go are gone. Only the run's commands go through it; a create's `workbench_progress`
 * goes to the sheet. Pure (no `electron`): the engines come from `deps` (taskBase.test.ts fakes them).
 */
import { resolve } from "node:path";
import type { EngineCommand, EngineEvent, WorkbenchProgressEvent } from "@reviewgate/engine";
import { requestWithDetails, type EngineLike, type RequestFailure } from "./engineRequest.js";

/** What a run sends to its base: the read (§75.2, §63.1) and the workbench (§36.12). */
export const TASK_BASE_COMMANDS: ReadonlySet<string> = new Set(["task_read", "task_fetch", "workbench_create"]);

export type BaseEngine = EngineLike & {
  readonly state: { branches: { remotes?: readonly { name: string }[]; remoteDefault?: string | null } };
  dispose(): Promise<void>;
};

export type TaskBaseDeps<E extends BaseEngine> = {
  /** The engine of another window that has `path` open (lent: never stopped here). */
  lent(path: string, sender: number): E | undefined;
  /** An engine without a window opened on `path`, or why it did not open. */
  open(path: string): Promise<E | string>;
};

export type TaskBaseOpened = { ok: true; remoteDefault: string | null; remotes: string[] } | { ok: false; error: string };

export type TaskBases = {
  /** The base `path` for `sender`'s sheet (another base it had is let go first); its remote refs for the run's fresh base. */
  open(sender: number, path: unknown): Promise<TaskBaseOpened>;
  /** One of the run's commands on `sender`'s base; a create's progress goes to `progress`. A created workbench's folder is `createdPath`. */
  request(sender: number, cmd: EngineCommand, progress: (ev: WorkbenchProgressEvent) => void): Promise<unknown>;
  /** The sheet went: an engine opened for it stops once its commands have answered. */
  close(sender: number): Promise<void>;
};

const key = (p: string) => resolve(p).replace(/[\\/]+$/, "");

/** How long a next open of another base, or a close, waits for an open on its way (git may hang); it is let go when it ends. */
export const OPEN_WAIT_MS = 30_000;

/** `p` settled, or `ms` gone by (null: no limit). */
function settledWithin(p: Promise<unknown>, ms: number | null): Promise<void> {
  const done = p.then(
    () => undefined,
    () => undefined,
  );
  if (ms === null) return done;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([done, new Promise<void>((r) => (timer = setTimeout(r, ms)))]).finally(() => clearTimeout(timer));
}

export function createTaskBases<E extends BaseEngine>(deps: TaskBaseDeps<E>): TaskBases {
  type Base = { path: string; engine: E; owned: boolean; pending: Set<Promise<unknown>> };
  const bases = new Map<number, Base>();
  /** Bumped by every open / close of a sender: an open that finishes after it was let go stops its engine. */
  const turns = new Map<number, number>();
  const bump = (sender: number) => {
    const n = (turns.get(sender) ?? 0) + 1;
    turns.set(sender, n);
    return n;
  };
  const refsOf = (engine: E): TaskBaseOpened => ({
    ok: true,
    remoteDefault: engine.state.branches.remoteDefault ?? null,
    remotes: (engine.state.branches.remotes ?? []).map((b) => b.name),
  });
  const letGo = async (base: Base | undefined) => {
    if (!base?.owned) return;
    await Promise.allSettled([...base.pending]);
    await base.engine.dispose().catch(() => undefined);
  };
  /**
   * An engine without a window holds its project's lock until it is disposed: a sender's open on its way is shared by an
   * open of the same base (one engine, never two on one lock), and every next open or close waits for the opens before
   * it and for the engines being let go. An open whose turn is over is tracked until it ends (it lets its engine go then):
   * an open of that same base waits for it however long; another base, or a close, at most `OPEN_WAIT_MS`.
   */
  type Going = { path: string; done: Promise<unknown>; opening: boolean };
  const opening = new Map<number, { path: string; result: Promise<TaskBaseOpened> }>();
  const going = new Map<number, Set<Going>>();
  const track = (sender: number, g: Going) => {
    const set = going.get(sender) ?? new Set<Going>();
    going.set(sender, set);
    set.add(g);
    void g.done.catch(() => undefined).finally(() => set.delete(g));
  };
  const letGoOf = (sender: number, base: Base | undefined): Promise<void> => {
    const done = letGo(base);
    if (base) track(sender, { path: base.path, done, opening: false });
    return done;
  };
  /** Waits for what `sender` lets go, before opening `path` (null: a close). */
  const gone = async (sender: number, path: string | null) => {
    const waits = [...(going.get(sender) ?? [])].map((g) => settledWithin(g.done, g.opening && (path === null || key(g.path) !== key(path)) ? OPEN_WAIT_MS : null));
    await Promise.all(waits);
  };

  return {
    async open(sender, path) {
      if (typeof path !== "string" || path.length === 0 || path.length > 4096) return { ok: false, error: "no base project" };
      const had = bases.get(sender);
      if (had && key(had.path) === key(path)) return refsOf(had.engine);
      const before = opening.get(sender);
      if (before && key(before.path) === key(path)) return before.result;
      const turn = bump(sender);
      bases.delete(sender);
      void letGoOf(sender, had);
      if (before) track(sender, { path: before.path, done: before.result, opening: true });
      const result = (async (): Promise<TaskBaseOpened> => {
        // The open before this one ends (its engine let go, as its turn is over) and every engine let go is gone first.
        await gone(sender, path);
        if (turns.get(sender) !== turn) return { ok: false, error: "cancelled" };
        const lent = deps.lent(path, sender);
        const engine = lent ?? (await deps.open(path));
        if (typeof engine === "string") return { ok: false, error: engine };
        const base: Base = { path, engine, owned: lent === undefined, pending: new Set() };
        if (turns.get(sender) !== turn) {
          await letGoOf(sender, base);
          return { ok: false, error: "cancelled" };
        }
        bases.set(sender, base);
        return refsOf(engine);
      })();
      const entry = { path, result };
      opening.set(sender, entry);
      void result.catch(() => undefined).finally(() => {
        if (opening.get(sender) === entry) opening.delete(sender);
      });
      return result;
    },
    async request(sender, cmd, progress) {
      const base = bases.get(sender);
      if (!base) return { __error: "no_project: the base project is not open" } satisfies RequestFailure;
      if (!TASK_BASE_COMMANDS.has(cmd.type)) return { __error: `not a task start command: ${cmd.type}` } satisfies RequestFailure;
      const branch = cmd.type === "workbench_create" ? cmd.branch : null;
      let createdPath: string | null = null;
      // A lent engine's window may make a workbench of its own meanwhile: only this branch's steps are the sheet's.
      const off =
        branch === null
          ? () => undefined
          : base.engine.on((ev: EngineEvent) => {
              if (ev.type !== "workbench_progress" || ev.branch !== branch) return;
              if (ev.path) createdPath = ev.path;
              progress(ev);
            });
      const run = requestWithDetails(base.engine, cmd);
      base.pending.add(run);
      try {
        const reply = await run;
        const failed = reply !== null && typeof reply === "object" && "__error" in reply;
        return failed || createdPath === null ? reply : { ...(reply as object), createdPath };
      } finally {
        base.pending.delete(run);
        off();
      }
    },
    async close(sender) {
      bump(sender);
      const base = bases.get(sender);
      bases.delete(sender);
      const before = opening.get(sender);
      opening.delete(sender);
      // An open on its way ends cancelled and lets its engine go — tracked, so an open right after this close (one not
      // awaited) waits for it too. The close answers once every engine is gone, or an open has hung for OPEN_WAIT_MS.
      if (before) track(sender, { path: before.path, done: before.result, opening: true });
      void letGoOf(sender, base);
      await gone(sender, null);
    },
  };
}
