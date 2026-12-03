/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 / §75.10: "업무로 시작" in a project window with another base project. The run
 * needs an engine on the base: the window that has it open lends its own, else one is opened here without a window (nothing
 * shown, nothing focused) just for the run — stopped when the sheet goes (`rg:taskBase:close`), when its window closes, or
 * when the sheet opens another base, and only after the commands it is running have answered (a workbench half made is
 * never cut off). Only the run's commands go through it; a create's `workbench_progress` goes to the sheet. Pure (no
 * `electron`): the engines come from `deps` (taskBase.test.ts fakes them).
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

  return {
    async open(sender, path) {
      if (typeof path !== "string" || path.length === 0 || path.length > 4096) return { ok: false, error: "no base project" };
      const had = bases.get(sender);
      if (had && key(had.path) === key(path)) return refsOf(had.engine);
      const turn = bump(sender);
      bases.delete(sender);
      void letGo(had);
      const lent = deps.lent(path, sender);
      const engine = lent ?? (await deps.open(path));
      if (typeof engine === "string") return { ok: false, error: engine };
      const base: Base = { path, engine, owned: lent === undefined, pending: new Set() };
      if (turns.get(sender) !== turn) {
        void letGo(base);
        return { ok: false, error: "cancelled" };
      }
      bases.set(sender, base);
      return refsOf(engine);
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
      await letGo(base);
    },
  };
}
