/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows: the one-step "업무로 시작". One run: the base project opened in this
 * window when it has none (the no-project window becomes it only to finish), the task read (`task_fetch` for a GitHub issue,
 * `task_read` — Claude through the rule's MCP server — for the rest), the values still missing asked inline, then the
 * workbench (`workbench_create {from: "<remote>/<base>", fetch: true}`) or the branch (`create_branch {from, fetch}`) from the
 * freshest remote base, and the end: ONE window on the new workbench — this one switches to it when it had no project, a
 * project window opens it in a new one as "새 워크벤치에서" does. The first prompt carries the read's `{summary}`; a rule's
 * `autoSend` sends it (taskStartFlow.ts `receiveTaskDraft`). An engine without `task_read` (`unknown_command`) asks the
 * values inline. The rules themselves are taskRules.ts; `createTaskStart` takes its IO so tests drive it without a window.
 */
import type { EngineCommand, WorkbenchProgressEvent } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "./engineRequest";
import { refusalMessage } from "./errorCodes";
import { setupReportOf } from "./flowLogic";
import { t } from "./i18n";
import { samePathLoose } from "./newProject";
import { hideStartScreen, useStartScreen } from "./startScreen";
import { useStore } from "./store";
import { taskFetchRefusal } from "./taskStart";
import { sendFirstPromptHere, startTaskHere } from "./taskStartFlow";
import {
  beginRun,
  cancelRun,
  needsRead,
  pauseForValues,
  readFailed,
  readFields,
  runExists,
  runFailed,
  startNames,
  stepDone,
  stepRunning,
  taskStartRef,
  variablesToRead,
  withCreateProgress,
  type StartRun,
  type TaskReadResult,
  type TaskStartSpec,
} from "./taskRules";
import { isShadowProject } from "./noGit";
import { flowRepoRoot } from "../shared/flowSettings";

type Bridge = Parameters<typeof engineRequest>[1];

export type TaskReadOutcome = { ok: true; result: TaskReadResult } | { ok: false; why: string } | { ok: "unsupported" };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** `task_read`'s reply, strings only, cut as the engine cuts them. */
export function taskReadOf(reply: unknown): TaskReadResult {
  const r = (reply ?? {}) as { title?: unknown; fields?: unknown; summary?: unknown };
  const fields: Record<string, string> = {};
  if (r.fields && typeof r.fields === "object" && !Array.isArray(r.fields)) {
    for (const [k, v] of Object.entries(r.fields)) if (typeof v === "string") fields[k] = v.slice(0, 200);
  }
  return { title: str(r.title, 300), fields, summary: str(r.summary, 4000), body: "", labels: [] };
}

/** §75.2 refusals of `task_read` in the user's words (the sheet shows "업무를 읽지 못했어요: <this>"). */
export function taskReadRefusal(r: { code: string; error: string; detail: string }): string {
  if (r.code === "task_read_failed") {
    if (r.detail === "timeout") return t("Claude took more than 2 minutes");
    const missing = /^mcp_server_missing:(.*)$/.exec(r.detail);
    if (missing) return t("This project has no MCP server named {0}", missing[1] ?? "");
    return r.detail || t("Claude gave no answer");
  }
  if (r.code === "bad_task_read") return t("The rule names no MCP server to read it with");
  if (r.code === "side_limit") return t("Three side questions are running — try again when one ends");
  return refusalMessage(r);
}

/** The read of a rule's task (GitHub: `task_fetch`; MCP: `task_read`). An engine that knows neither: `unsupported`. */
export async function readTaskFor(spec: TaskStartSpec, bridge?: Bridge): Promise<TaskReadOutcome> {
  try {
    if (spec.read === "github") {
      const reply = (await engineRequest({ type: "task_fetch", ref: spec.ref?.issueRef ?? spec.input }, bridge)) as { task?: { title?: unknown; body?: unknown; labels?: unknown } };
      const task = reply.task ?? {};
      const labels = Array.isArray(task.labels) ? task.labels.filter((l): l is string => typeof l === "string") : [];
      return { ok: true, result: { title: str(task.title, 300), fields: {}, summary: "", body: str(task.body, 4000), labels } };
    }
    const reply = await engineRequest({ type: "task_read", ref: spec.input, server: spec.server, fields: readFields(spec) } as unknown as EngineCommand, bridge);
    return { ok: true, result: taskReadOf(reply) };
  } catch (e) {
    const r = refusalOf(e);
    useStore.setState((s) => ({ logs: [...s.logs, `[info] ${spec.read === "github" ? "task_fetch" : "task_read"}: ${r.error}`].slice(-500) }));
    if (r.code === "unknown_command" || /^unknown command\b/.test(r.error)) return { ok: "unsupported" };
    return { ok: false, why: spec.read === "github" ? (taskFetchRefusal(r.code, r.detail) ?? refusalMessage(r)) : taskReadRefusal(r) };
  }
}

// ---------------------------------------------------------------- the run

/** What one run does with the window (the live store by default; tests pass their own). */
export type TaskStartIO = {
  /** The window has a project (else the base is opened first). */
  hasProject(): boolean;
  /** Opens the base project in this window; why not (null: open). */
  openBase(path: string): Promise<string | null>;
  read(spec: TaskStartSpec): Promise<TaskReadOutcome>;
  /** `state.branches.remoteDefault` (§75.3) and the remote-tracking branches. */
  refs(): { remoteDefault: string | null; remotes: string[] };
  /** A folder tracked without git: no branch, the prompt here (§59). */
  shadow(): boolean;
  createWorkbench(req: { branch: string; from: string | null; fetch: boolean; path: string; prompt: string }, progress: (p: readonly WorkbenchProgressEvent[]) => void): Promise<{ path: string; existingBranch: boolean } | { inUse: string } | { error: string }>;
  /** The new workbench on screen: this window switches to it (`here`), else its own window; the prompt sent when `send`. */
  openWorkbench(path: string, here: boolean, send: boolean): Promise<void>;
  /** This window: the branch (null: none), a fresh chat when needed, the prompt (sent when `send`); why it stopped. */
  startHere(branch: string | null, from: string | null, fetch: boolean, prompt: string, send: boolean): Promise<string | null>;
};

export type TaskStart = {
  start(): Promise<void>;
  /** 다시 시도 after a failed read. */
  retryRead(): Promise<void>;
  /** 직접 입력: the values by hand instead of the read. */
  enterByHand(): Promise<void>;
  /** 계속 with the values typed in. */
  resume(values: Record<string, string>): Promise<void>;
  /** Esc / 취소: what has not started stays not started (a workbench already made stays). */
  cancel(): void;
  readonly run: StartRun;
};

/** One start of `spec` on the base project `basePath`; `emit` gets every new state of the steps. */
export function createTaskStart(spec: TaskStartSpec, basePath: string, io: TaskStartIO, emit: (run: StartRun) => void): TaskStart {
  let run: StartRun = beginRun({ read: needsRead(spec), fetch: true });
  let read: TaskReadResult | null = null;
  let typed: Record<string, string> = {};
  let stopped = false;
  let here = false; // the window had no project: it switches to the new workbench itself
  const set = (next: StartRun) => {
    run = next;
    emit(next);
  };
  const firstOpenStep = () => (needsRead(spec) ? "read" : "fetch");

  const create = async () => {
    const names = startNames(spec, read, typed, basePath);
    run = { ...run, values: names.values };
    if (names.missing.length > 0) return set(pauseForValues(run, names.missing));
    if (stopped) return;
    if (io.shadow()) {
      set(stepRunning(run, "open"));
      const why = await io.startHere(null, null, false, names.prompt, spec.autoSend);
      return set(why ? runFailed(run, "open", why) : { ...stepDone(run, "open"), phase: "done" });
    }
    const refs = io.refs();
    const base = taskStartRef(spec.base, refs.remoteDefault, refs.remotes);
    if (!base.fetch) set(stepDone(run, "fetch", "skipped"));
    set(stepRunning(run, base.fetch ? "fetch" : "create"));
    if (spec.where === "branch") {
      const why = await io.startHere(names.branch, base.from, base.fetch, names.prompt, spec.autoSend);
      if (why) return set(runFailed(run, "create", why));
      return set({ ...stepDone(stepRunning(run, "open"), "open"), phase: "done" });
    }
    const made = await io.createWorkbench({ branch: names.branch, from: base.from, fetch: base.fetch, path: names.folder, prompt: names.prompt }, (p) => set(withCreateProgress(run, p)));
    if ("inUse" in made) return set(runExists(run, made.inUse));
    if ("error" in made) return set(runFailed(run, "create", made.error));
    run = { ...run, created: true, existingBranch: made.existingBranch };
    if (stopped) return set(cancelRun(run));
    set(stepRunning(run, "open"));
    await io.openWorkbench(made.path, here, spec.autoSend);
    set({ ...stepDone(run, "open"), phase: "done" });
  };

  const doRead = async () => {
    if (needsRead(spec)) {
      set(stepRunning(run, "read"));
      const out = await io.read(spec);
      if (stopped) return;
      if (out.ok === false) return set(readFailed(run, out.why));
      read = out.ok === true ? out.result : null;
      set(stepDone(run, "read"));
    }
    await create();
  };

  return {
    get run() {
      return run;
    },
    async start() {
      stopped = false;
      read = null;
      typed = {};
      set(beginRun({ read: needsRead(spec), fetch: true }));
      if (!io.hasProject()) {
        here = true;
        set(stepRunning(run, firstOpenStep()));
        const why = await io.openBase(basePath);
        if (why) return set(runFailed(run, firstOpenStep(), why));
        if (stopped) return;
      }
      await doRead();
    },
    retryRead: doRead,
    async enterByHand() {
      read = null;
      const names = startNames(spec, null, typed, basePath);
      const wanted = spec.branchTemplate ? variablesToRead({ branch: spec.branchTemplate, folder: spec.folderTemplate }, spec.captures) : [];
      const missing = [...new Set([...names.missing, ...wanted])];
      if (missing.length > 0) return set(pauseForValues(run, missing));
      await create();
    },
    async resume(values) {
      typed = { ...typed, ...values };
      await create();
    },
    cancel() {
      stopped = true;
      set(cancelRun(run));
    },
  };
}

// ---------------------------------------------------------------- the live window

const remotesOf = (): string[] => (useStore.getState().state.branches.remotes ?? []).map((b) => b.name);

/** The window's IO for a run. */
export function liveTaskStartIO(): TaskStartIO {
  return {
    hasProject: () => useStore.getState().state.project !== null,
    async openBase(path) {
      // The base is opened only to finish: no start screen for it (and none for the workbench it switches to).
      useStartScreen.setState({ suppressNext: true });
      await useStore.getState().openProject(path, false, true);
      const s = useStore.getState();
      if (s.dialog?.kind !== "taskStart") return t("The project did not open");
      if (!s.state.project) return s.state.gitInit ? t("{0} is not a git repository", path) : (s.lastError ?? t("The project did not open"));
      return samePathLoose(s.state.project.path, path) || samePathLoose(s.state.project.root ?? "", path) ? null : t("The project did not open");
    },
    read: (spec) => readTaskFor(spec),
    refs: () => ({ remoteDefault: (useStore.getState().state.branches as { remoteDefault?: string | null }).remoteDefault ?? null, remotes: remotesOf() }),
    shadow: () => isShadowProject(useStore.getState().state),
    async createWorkbench(req, progress) {
      const off = useStore.subscribe((s, prev) => {
        if (s.flow.create && s.flow.create !== prev.flow.create && s.flow.create.branch === req.branch) progress(s.flow.create.progress);
      });
      try {
        const path = await useStore.getState().createWorkbenchWith({
          branch: req.branch,
          ...(req.from ? { from: req.from } : {}),
          ...(req.fetch ? { fetch: true } : {}),
          ...(req.path ? { path: req.path } : {}),
          task: { text: req.prompt, draft: true },
          open: false,
        });
        const c = useStore.getState().flow.create;
        if (path) return { path, existingBranch: c?.existingBranch === true };
        if (c?.inUsePath) return { inUse: c.inUsePath };
        return { error: c?.error ?? t("Could not create the workbench") };
      } finally {
        off();
      }
    },
    async openWorkbench(path, here, send) {
      const report = setupReportOf(useStore.getState().flow.create?.progress ?? []);
      if (here) {
        sendFirstPromptHere(send);
        useStartScreen.setState({ suppressNext: true });
        await useStore.getState().switchProject(path);
        return;
      }
      hideStartScreen();
      await window.rg.openWorkbenchWindow(path, report ?? undefined, undefined, true, send);
    },
    startHere: (branch, from, fetch, prompt, send) => startTaskHere(branch, prompt, undefined, { from, fetch, send }),
  };
}

/** "규칙 만들기…": the pattern guessed from the pasted link, taken by Settings › Tasks › Rules as a new rule (once). */
export const pendingRuleDraft: { pattern: string | null } = { pattern: null };

/** Why the sheet cannot start on `base` from this window (null: it can): a project window starts only its own repository's tasks. */
export function baseBlocker(base: string | null, windowRoot: string | null): string | null {
  if (!base) return t("Choose the base project");
  if (windowRoot && !samePathLoose(base, windowRoot)) return t("This window is another project — start this task from a window of {0}, or from a new window", base.split(/[\\/]/).pop() ?? base);
  return null;
}

/** The window's own repository (its main worktree), the base a project window starts from. */
export const windowRepoRoot = (): string | null => {
  const s = useStore.getState().state;
  return s.project ? flowRepoRoot(s) : null;
};
