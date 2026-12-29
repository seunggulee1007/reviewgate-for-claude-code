/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows: the one-step "업무로 시작". One run: the base project opened in this
 * window when it has none (the no-project window becomes it only to finish), the task read (`task_fetch` for a GitHub issue,
 * `task_read` — Claude through the rule's MCP server — for the rest), the values still missing asked inline, then the
 * workbench (`workbench_create {from: "<remote>/<base>", fetch: true}`) or the branch (`create_branch {from, fetch}`) from the
 * freshest remote base, and the end: ONE window on the new workbench — this one switches to it when it had no project, a
 * project window opens it in a new one as "새 워크벤치에서" does. A project window on another base project runs it through an
 * engine on that base (main's `rg:taskBase:*`: the base's window lends its own, else one without a window) and stays as it
 * was; the workbench opens in its own window. The first prompt carries the read's `{summary}`; a rule's
 * `autoSend` sends it (taskStartFlow.ts `receiveTaskDraft`). An engine without `task_read` (`unknown_command`) asks the
 * values inline. The rules themselves are taskRules.ts; `createTaskStart` takes its IO so tests drive it without a window.
 */
import type { EngineCommand, WorkbenchProgressEvent } from "@reviewgate/engine";
import type { RGBridge } from "../shared/ipc";
import type { TaskStartChanges, TaskStartWay } from "../shared/taskStartSettings";
import { engineRequest, refusalOf } from "./engineRequest";
import { refusalMessage } from "./errorCodes";
import { applyProgress, createdPathOf, flowRefusal, setupReportOf } from "./flowLogic";
import { t } from "./i18n";
import { samePathLoose } from "./newProject";
import { hideStartScreen, useStartScreen } from "./startScreen";
import { lastComponent, useStore } from "./store";
import { taskFetchRefusal } from "./taskStart";
import { sendFirstPromptHere, startTaskOnBranch } from "./taskStartFlow";
import { hasPlaceholder, movedFolderText, onRemoteOnlyText, startFailure, wayBlocker, type StartCheck, type StartChoices, type StartFix } from "./taskStartPlan";
import { existingBranchOf } from "./storeFlow";
import {
  askChanges,
  beginRun,
  cancelRun,
  needsRead,
  pauseForValues,
  readFailed,
  readFields,
  rerunSteps,
  runExists,
  runFailed,
  runFailedAt,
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
import { flowRepoRoot, workbenchSetupFor } from "../shared/flowSettings";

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

/** §82: a refused create in the run's terms — the message (EngineMessages / errorCodes) and the refusal's parts. */
export type StartRefusal = { message: string; code: string; detail: string; error: string; paths: string[] };

/** §82: what the sheet chose (taskStartPlan.ts) — read again at each try, so what a fix changed goes into the next one. */
export type { StartChoices };

/** The choices of a sheet nobody changed: the spec's way and names. */
export const specChoices = (spec: TaskStartSpec): StartChoices => ({ way: spec.where, base: null, branch: null, existing: false, folder: null, changes: null, requireFetch: false });

/** §82.3 `task_start_check`'s question: the base project's folder, the task's branch, its workbench folder (absent: the location's), its id. */
export type StartCheckRequest = { path: string; branch?: string; folder?: string; location?: "managed" | "sibling"; taskId?: string };

/** What one run does with the window (the live store by default; tests pass their own). */
export type TaskStartIO = {
  /**
   * Where the base project is opened before the run: `here` (this window has none and becomes it), `background` (an engine
   * of its own; this window stays as it was), null (this window has it).
   */
  baseOpening(): "here" | "background" | null;
  /** Opens the base project (as `baseOpening` says); why not (null: open). */
  openBase(path: string): Promise<string | null>;
  read(spec: TaskStartSpec): Promise<TaskReadOutcome>;
  /** `state.branches.remoteDefault` (§75.3) and the remote-tracking branches; §82 the local ones. */
  refs(): { remoteDefault: string | null; remotes: string[]; local?: string[] };
  /** A folder tracked without git: no branch, the prompt here (§59). */
  shadow(): boolean;
  /** §82.3: what the start would run into, with the final names (null: no answer — an older engine; the run goes on). */
  check?(req: Omit<StartCheckRequest, "path">): Promise<StartCheck | null>;
  createWorkbench(
    req: { branch: string; from: string | null; fetch: boolean; path: string; prompt: string; requireFetch?: boolean },
    progress: (p: readonly WorkbenchProgressEvent[]) => void,
  ): Promise<{ path: string; existingBranch: boolean } | { inUse: string } | { error: string; refusal?: StartRefusal }>;
  /** The new workbench on screen: this window switches to it (`here`), else its own window; the prompt sent when `send`. */
  openWorkbench(path: string, here: boolean, send: boolean): Promise<void>;
  /**
   * This window: the branch (null: none — §82 `current`, §59), a fresh chat when needed, the prompt (sent when `send`); why
   * it stopped. §82: `changes` for uncommitted changes, `existing` to open a branch that is there.
   */
  startHere(
    branch: string | null,
    from: string | null,
    fetch: boolean,
    prompt: string,
    send: boolean,
    extra?: { changes?: TaskStartChanges; existing?: boolean; requireFetch?: boolean; stopped?: () => boolean },
  ): Promise<string | StartRefusal | null>;
};

export type TaskStart = {
  start(): Promise<void>;
  /** 다시 시도 after a failed read. */
  retryRead(): Promise<void>;
  /** 직접 입력: the values by hand instead of the read. */
  enterByHand(): Promise<void>;
  /** 계속 with the values typed in. */
  resume(values: Record<string, string>): Promise<void>;
  /**
   * §82: the failed (or asking) step again, with what the fix changed (`<branch>에 두기로 시작`, `새 폴더로 시작`, `가지고 있는
   * develop로 시작`, a free folder or name, …) over the sheet's choices for this try — what is done (the read) stays done.
   */
  retry(patch?: Partial<StartChoices>): Promise<void>;
  /**
   * Esc / 취소: what has not started stays not started. A create on its way (`create_branch`, `switch_branch`,
   * `workbench_create`) finishes — git is never stopped half-way — and the run then ends cancelled with what it made
   * (`created`, `createdPath`); its first prompt is not sent. Anything else ends at once.
   */
  cancel(): void;
  readonly run: StartRun;
};

const refusalWords = (why: string | StartRefusal): string => (typeof why === "string" ? why : why.message);

/** One start of `spec` on the base project `basePath`; `emit` gets every new state of the steps; `choose` reads the sheet's choices. */
export function createTaskStart(spec: TaskStartSpec, basePath: string, io: TaskStartIO, emit: (run: StartRun) => void, choose: () => StartChoices = () => specChoices(spec)): TaskStart {
  let overrides: Partial<StartChoices> = {};
  const choices = (): StartChoices => ({ ...choose(), ...overrides });
  let run: StartRun = beginRun({ read: needsRead(spec), fetch: true, way: choices().way });
  let read: TaskReadResult | null = null;
  let typed: Record<string, string> = {};
  let stopped = false;
  let making = false; // a create (and the open after it) is on its way: Cancel waits for it
  let here = false; // the window had no project: it switches to the new workbench itself
  let reopen: string | null = null; // the branch is made, the new chat for its prompt (this) did not open: 다시 시도 opens it
  const set = (next: StartRun) => {
    run = next;
    emit(next);
  };
  const firstOpenStep = () => (needsRead(spec) ? "read" : choices().way === "current" ? "open" : "fetch");
  const baseOf = (c: StartChoices) => {
    const refs = io.refs();
    const base = c.base ?? taskStartRef(spec.base, refs.remoteDefault, refs.remotes);
    return { refs, from: base.from || null, fetch: !!base.from && base.fetch && !(c.way === "branch" && c.existing) };
  };

  const create = async () => {
    const c = choices();
    const names = startNames(spec, read, typed, basePath, { branch: c.branch, folder: c.way === "workbench" ? c.folder : null });
    run = { ...run, values: names.values };
    // The current branch as it is makes no branch and no folder: the values they would need are never asked (as the Mac).
    const asIs = io.shadow() || c.way === "current";
    if (!asIs && names.missing.length > 0) return set(pauseForValues(run, names.missing));
    if (stopped) return;
    if (asIs) {
      set(stepRunning(run, "open"));
      const why = await io.startHere(null, null, false, names.prompt, spec.autoSend, { stopped: () => stopped });
      if (stopped) return; // ended at Cancel; the prompt, not started then, was not put in
      return set(why ? runFailedAt(run, "open", refusalWords(why), { kind: "retry" }) : { ...stepDone(run, "open"), phase: "done" });
    }
    const { refs, from, fetch } = baseOf(c);
    const local = refs.local ?? [];
    const taskId = names.values.id || undefined;
    run = { ...run, from, note: null };
    if (!fetch) set(stepDone(run, "fetch", "skipped"));
    // §82.3: the final names checked again before anything is made (a name or folder known only after the read).
    const checked = io.check ? await io.check({ branch: names.branch, ...(c.way === "workbench" && (c.folder ?? names.folder) ? { folder: c.folder ?? names.folder } : {}), ...(taskId ? { taskId } : {}) }) : null;
    if (stopped) return;
    const b = checked?.branch?.name === names.branch ? checked.branch : null;
    if (b && !b.valid) return set(runFailedAt(run, "create", t("Git doesn't take {0} as a branch name", names.branch), { kind: "branchName" }));
    // §82.3 (0.6.1): only on the remote — a new branch of that name from another base would part from it.
    if (b && !b.exists && b.remote && !b.worktree && from !== b.remote) return set(runFailedAt(run, "create", onRemoteOnlyText(b.remote), { kind: "branchOnRemote", remote: b.remote }));
    if (c.way === "branch") {
      const onIt = checked?.current === names.branch;
      // The branch checked out here already (a name known only after the read): nothing to make — 지금 브랜치 그대로 is the way
      // (as the Mac), unless 그 브랜치 열기 was chosen for it.
      if (onIt && !c.existing) return set(runFailedAt(run, "create", t("You're on this branch now"), { kind: "onBranch", name: names.branch }));
      const existing = c.existing || onIt;
      if (b?.worktree && checked && !onIt && !samePathLoose(b.worktree, checked.path)) return set(runFailedAt(run, "create", t("Open in another folder"), { kind: "otherFolder", path: b.worktree }));
      if (b?.exists && !existing) return set(runFailedAt(run, "create", t("That branch already exists"), { kind: "branchExists", name: names.branch }));
      // Uncommitted changes the sheet did not ask about (no check before Start): the choice first, never a dead end.
      if (!onIt && c.changes === null && checked && checked.uncommitted > 0) return set(askChanges(run, { count: checked.uncommitted, current: checked.current ?? "HEAD" }));
      const fetches = fetch && !existing;
      if (!fetches) run = stepDone(run, "fetch", "skipped");
      set(stepRunning(run, fetches ? "fetch" : "create"));
      making = true;
      let why: string | StartRefusal | null;
      try {
        why = await io.startHere(names.branch, existing ? null : from, fetches, names.prompt, spec.autoSend, {
          ...(c.changes && !onIt ? { changes: c.changes } : {}),
          ...(existing ? { existing: true } : {}),
          ...(c.requireFetch && fetches ? { requireFetch: true } : {}),
          stopped: () => stopped,
        });
      } finally {
        making = false;
      }
      // Cancelled while it ran: a refusal made nothing; a branch made stays (this window is on it) — the prompt, which had
      // not started, was not put anywhere.
      if (stopped) return set(cancelRun(why ? run : { ...stepDone(fetches ? stepDone(run, "fetch") : run, "create"), created: true, existingBranch: existing }));
      // The branch is made (this window is on it) but the new chat for its prompt did not open: that step's ✕ — 다시 시도
      // opens it again, never the create (it would meet its own branch).
      if (typeof why === "string") {
        reopen = names.prompt;
        return set(runFailedAt({ ...stepRunning(run, "open"), created: true, existingBranch: existing }, "open", why, { kind: "retry" }));
      }
      if (why) return set(failed(why, from, local, refs.remotes, c));
      return set({ ...stepDone(stepRunning(run, "open"), "open"), phase: "done", existingBranch: existing });
    }
    // A new folder: a branch checked out right here cannot be a workbench's too; this task's workbench is opened; a taken
    // folder gives way to the free one next to it.
    if (b?.worktree && checked && samePathLoose(b.worktree, checked.path)) return set(runFailedAt(run, "create", t("You're on this branch now"), { kind: "onBranch", name: names.branch }));
    if (b?.worktree) return set(runExists(run, b.worktree));
    let path = c.folder ?? names.folder;
    const f = checked?.folder;
    if (f && f.state === "worktree" && f.branch === names.branch) return set(runExists(run, f.path));
    if (f && (f.state === "taken" || f.state === "file" || f.state === "worktree" || f.state === "unwritable")) {
      if (!f.free) return set(runFailedAt(run, "create", t("Can't make the workbench there: {0}", f.path), { kind: "folder", taken: f.path, free: null }));
      path = f.free;
      run = { ...run, note: movedFolderText(f.free) };
    }
    set(stepRunning(run, fetch ? "fetch" : "create"));
    making = true;
    let made: Awaited<ReturnType<TaskStartIO["createWorkbench"]>>;
    try {
      made = await io.createWorkbench({ branch: names.branch, from, fetch, path, prompt: names.prompt, ...(c.requireFetch && fetch ? { requireFetch: true } : {}) }, (p) => set(withCreateProgress(run, p)));
    } finally {
      making = false;
    }
    // Cancelled while it ran (git is never stopped half-way): nothing made ends it; a workbench made stays with its first
    // prompt unsent — the sheet says so, with 열기.
    if (stopped) return set(cancelRun("path" in made ? { ...stepDone(run, "create"), created: true, createdPath: made.path, existingBranch: made.existingBranch } : run));
    if ("inUse" in made) return set(runExists(run, made.inUse));
    if ("error" in made) {
      if (!made.refusal) return set(runFailedAt(run, "create", made.error, { kind: "retry" }));
      const next = failed(made.refusal, from, local, refs.remotes, c);
      // A folder taken after all (between the check and the create): the free one next to it, for "<name>(으)로 만들기".
      if (next.fix?.kind === "folder" && io.check) {
        const again = await io.check({ branch: names.branch, folder: next.fix.taken, ...(taskId ? { taskId } : {}) });
        return set({ ...next, fix: { ...next.fix, free: again?.folder?.free ?? null } });
      }
      return set(next);
    }
    run = { ...run, created: true, existingBranch: made.existingBranch };
    set(stepRunning(run, "open"));
    making = true; // the open has started: Cancel lets it finish
    try {
      await io.openWorkbench(made.path, here, spec.autoSend);
    } finally {
      making = false;
    }
    set({ ...stepDone(run, "open"), phase: "done" });
  };

  /** §82.4 item 4: the refusal on the step it belongs to, with its fix. */
  const failed = (why: string | StartRefusal, from: string | null, local: readonly string[], remotes: readonly string[], c: StartChoices): StartRun => {
    if (typeof why === "string") return runFailedAt(run, "create", why, { kind: "retry" });
    const { step, fix, message } = startFailure(why, { from, local, remotes, changes: c.changes });
    // A dirty tree refused although the changes were answered (an engine without §82): its words, 다시 시도, a new folder.
    if (fix.kind === "changes" && c.changes === null) return askChanges(run);
    const shown: StartFix = fix.kind === "changes" ? { kind: "busy", review: false } : fix;
    // create_branch fetched before these (§82.1's order); workbench_create's progress already marked its fetch.
    const ranBefore = c.way === "branch" && ["changes_conflict", "stash_failed", "branch_failed"].includes(why.code);
    return runFailedAt(run, step, message ?? why.message, shown, ranBefore);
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
      reopen = null;
      read = null;
      typed = {};
      overrides = {};
      set(beginRun({ read: needsRead(spec), fetch: true, way: choices().way }));
      const opening = io.baseOpening();
      if (opening) {
        here = opening === "here";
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
      const c = choices();
      // The current branch as it is names nothing: no value to ask.
      if (io.shadow() || c.way === "current") return create();
      const names = startNames(spec, null, typed, basePath, { branch: c.branch, folder: c.way === "workbench" ? c.folder : null });
      // The templates still to fill: the rule's, or a typed name that kept a `{name}` of the suggestion.
      const own = (v: string | null) => (v && hasPlaceholder(v) ? v : "");
      const branchTemplate = c.branch ? own(c.branch) : (spec.branchTemplate ?? "");
      const folderTemplate = c.way === "workbench" && c.folder ? own(c.folder) : spec.branchTemplate ? spec.folderTemplate : "";
      const wanted = branchTemplate || folderTemplate ? variablesToRead({ branch: branchTemplate, folder: folderTemplate }, spec.captures) : [];
      const missing = [...new Set([...names.missing, ...wanted])];
      if (missing.length > 0) return set(pauseForValues(run, missing));
      await create();
    },
    async resume(values) {
      typed = { ...typed, ...values };
      await create();
    },
    async retry(patch = {}) {
      stopped = false;
      if (reopen !== null) {
        const prompt = reopen;
        set(stepRunning(run, "open"));
        const why = await io.startHere(null, null, false, prompt, spec.autoSend, { stopped: () => stopped });
        if (stopped) return;
        if (why) return set(runFailedAt(run, "open", refusalWords(why), { kind: "retry" }));
        reopen = null;
        return set({ ...stepDone(run, "open"), phase: "done" });
      }
      // This try only: the sheet keeps what the fix changed in its own fields, so a later try reads it from there.
      overrides = patch;
      const c = choices();
      set(rerunSteps(run, { fetch: baseOf(c).fetch, way: c.way }));
      await create();
    },
    cancel() {
      stopped = true;
      if (!making) set(cancelRun(run)); // else the create on its way ends the run with what it made
    },
  };
}

// ---------------------------------------------------------------- the live window

/**
 * §82.3: `task_start_check` on this window's engine — read-only and for any folder, with or without a project of its own
 * (the no-project window's sheet, another base project). Null: no answer (an older engine, a folder git cannot read).
 */
export async function checkTaskStart(req: StartCheckRequest, bridge?: Bridge): Promise<StartCheck | null> {
  try {
    const reply = await engineRequest({ type: "task_start_check", ...req } as EngineCommand, bridge);
    return (reply as { type?: string }).type === "task_start_check" ? (reply as StartCheck) : null;
  } catch {
    return null;
  }
}

/** The workbench location of the base project `root` (Settings › Git & Workbenches, per repository). */
const locationOf = (root: string): "managed" | "sibling" => workbenchSetupFor(useStore.getState().settings, root).location;

/** The window's IO for a run. */
export function liveTaskStartIO(): TaskStartIO {
  return {
    baseOpening: () => (useStore.getState().state.project !== null ? null : "here"),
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
    refs: () => {
      const b = useStore.getState().state.branches;
      return { remoteDefault: b.remoteDefault ?? null, remotes: (b.remotes ?? []).map((r) => r.name), local: b.list.map((l) => l.name) };
    },
    shadow: () => isShadowProject(useStore.getState().state),
    check: (req) => {
      const state = useStore.getState().state;
      const root = flowRepoRoot(state) ?? "";
      // This window's folder: a branch is made here (in this workbench, if it is one); the location is the repository's.
      const path = state.project?.path ?? root;
      return path ? checkTaskStart({ path, location: locationOf(root || path), ...req }) : Promise.resolve(null);
    },
    async createWorkbench(req, progress) {
      const off = useStore.subscribe((s, prev) => {
        if (s.flow.create && s.flow.create !== prev.flow.create && s.flow.create.branch === req.branch) progress(s.flow.create.progress);
      });
      try {
        const root = flowRepoRoot(useStore.getState().state) ?? "";
        const path = await useStore.getState().createWorkbenchWith({
          branch: req.branch,
          ...(root ? { location: locationOf(root) } : {}), // §82.3: where the check looked
          ...(req.from ? { from: req.from } : {}),
          ...(req.fetch ? { fetch: true } : {}),
          ...(req.path ? { path: req.path } : {}),
          ...(req.requireFetch ? { requireFetch: true } : {}),
          task: { text: req.prompt, draft: true },
          open: false,
        });
        const c = useStore.getState().flow.create;
        if (path) return { path, existingBranch: c?.existingBranch === true };
        if (c?.inUsePath) return { inUse: c.inUsePath };
        const error = c?.error ?? t("Could not create the workbench");
        return c?.refusal ? { error, refusal: { ...c.refusal, message: error } } : { error };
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
    startHere: (branch, from, fetch, prompt, send, extra = {}) => startTaskOnBranch(branch, prompt, undefined, { from, fetch, send, ...extra }),
  };
}

/**
 * §75.10: a project window on another base project — the run goes through an engine on the base (`rg:taskBase:*`), this
 * window stays as it was, and the workbench opens in its own window. A branch is made in a window of its own project only
 * (`baseBlocker`), so `startHere` never runs here.
 */
/** The base this window's sheet last asked main's `rg:taskBase:*` for (null: none, or let go) — every request goes to that one. */
let taskBaseWanted: string | null = null;

/** The sheet's engine on a base (`rg:taskBase:*`) let go — once the commands it runs have answered. */
export function closeTaskBase(rg: RGBridge = window.rg): Promise<void> {
  taskBaseWanted = null;
  return rg.taskBaseClose?.() ?? Promise.resolve();
}

export function backgroundTaskStartIO(rg: RGBridge = window.rg): TaskStartIO {
  let refs: { remoteDefault: string | null; remotes: string[]; local?: string[] } = { remoteDefault: null, remotes: [] };
  let progress: WorkbenchProgressEvent[] = [];
  let basePath = "";
  const base: Bridge = {
    request: async (cmd) => {
      const r = await rg.taskBaseRequest!(cmd);
      if (!r.ok) throw new Error(r.error);
      return r.reply;
    },
    requestDetailed: (cmd) => rg.taskBaseRequest!(cmd),
  };
  const log = (line: string) => useStore.setState((s) => ({ logs: [...s.logs, line].slice(-500) }));
  return {
    baseOpening: () => "background",
    async openBase(path) {
      if (!rg.taskBaseOpen || !rg.taskBaseRequest) return t("The project did not open");
      taskBaseWanted = path;
      const r = await rg.taskBaseOpen(path);
      if (!r.ok) return r.error;
      basePath = path;
      refs = { remoteDefault: r.remoteDefault, remotes: r.remotes };
      return null;
    },
    read: (spec) => readTaskFor(spec, base),
    refs: () => refs,
    shadow: () => false,
    // §82.3 on this window's engine (any folder): the base's local branches come with it.
    check: async (req) => {
      const out = basePath ? await checkTaskStart({ path: basePath, location: locationOf(basePath), ...req }, rg) : null;
      if (out?.git) refs = { ...refs, local: out.branches };
      return out;
    },
    async createWorkbench(req, onProgress) {
      progress = [];
      const off = rg.onTaskBaseProgress?.((ev) => {
        if (ev.branch && ev.branch !== req.branch) return;
        progress = applyProgress(progress, ev);
        onProgress(progress);
      });
      try {
        const reply = await engineRequest(
          {
            type: "workbench_create",
            branch: req.branch,
            location: locationOf(basePath), // §82.3: where the check looked
            ...(req.from ? { from: req.from } : {}),
            ...(req.fetch ? { fetch: true } : {}),
            ...(req.path ? { path: req.path } : {}),
            ...(req.requireFetch ? { requireFetch: true } : {}),
            task: { text: req.prompt, draft: true },
          } as EngineCommand,
          base,
        );
        const path = createdPathOf(progress) ?? ((reply as { createdPath?: unknown }).createdPath as string | undefined) ?? null;
        return path ? { path, existingBranch: existingBranchOf(reply) } : { error: t("Could not create the workbench") };
      } catch (e) {
        const r = refusalOf(e);
        log(`[warn] workbench_create: ${r.error}`);
        if (r.code === "branch_in_use") return { inUse: r.paths?.[0] ?? r.detail.trim() };
        const message = flowRefusal(e);
        return { error: message, refusal: { message, code: r.code, detail: r.detail, error: r.error, paths: r.paths ?? [] } };
      } finally {
        off?.();
      }
    },
    async openWorkbench(path, _here, send) {
      hideStartScreen();
      await window.rg.openWorkbenchWindow(path, setupReportOf(progress) ?? undefined, undefined, true, send);
    },
    startHere: async () => t("A new branch is made in this window's own project — choose {0}, or start the task in a workbench", lastComponent(windowRepoRoot() ?? "")),
  };
}

/**
 * §75.4: the read ahead, before Start (taskPreRead.ts) — on this window's engine when it shows the base, else on an engine
 * opened on the base without a window (§75.10's `rg:taskBase:*`; a window with no project closes it before Start opens the
 * base in itself — taskPreRead.ts `withReadAhead`). Null: the answer is not this base's — the sheet asked for another base
 * meanwhile (a request goes to the sheet's base of the moment), or let the engine go (`cancelled`).
 */
export async function readTaskAhead(spec: TaskStartSpec, base: string, windowHasBase: boolean, rg: RGBridge = window.rg): Promise<TaskReadOutcome | null> {
  if (windowHasBase) return readTaskFor(spec);
  const io = backgroundTaskStartIO(rg);
  const why = await io.openBase(base);
  if (why === "cancelled" || taskBaseWanted !== base) return null;
  if (why) return { ok: false, why };
  const out = await io.read(spec);
  return taskBaseWanted === base ? out : null;
}

/** "규칙 만들기…": the pattern guessed from the pasted link, taken by Settings › Tasks › Rules as a new rule (once). */
export const pendingRuleDraft: { pattern: string | null } = { pattern: null };

/**
 * Why the sheet cannot start on `base` from this window (null: it can). Any base starts a workbench (§75.10: another one
 * through an engine on it); a new branch is made only in this window's own repository.
 */
export function baseBlocker(base: string | null, windowRoot: string | null, where: TaskStartWay = "workbench", git: boolean | null = null): string | null {
  return wayBlocker(where, base, windowRoot, samePathLoose, lastComponent, git);
}

/** The window's own repository (its main worktree), the base a project window starts from. */
export const windowRepoRoot = (): string | null => {
  const s = useStore.getState().state;
  return s.project ? flowRepoRoot(s) : null;
};
