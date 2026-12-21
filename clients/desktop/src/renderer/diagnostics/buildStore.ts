/**
 * §85.3 / §85.5 on Windows — the Java / Kotlin compile check: run from the header's button (and again on a save once the
 * user ran it in this project), the consent question before a project's build ever runs, Stop, the latest run only, and the
 * last answered run's problems per file (diagStore.marksOf draws them; DiagnosticsBar.tsx says the rest).
 */
import { create } from "zustand";
import type { BuildCheckEvent } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { useStore } from "../store";
import { showToast } from "../toast";
import { applyRun, buildDiagnosticsOf, settleRun, type BuildRuns } from "./buildModel";
import { isBuildSavePath } from "./diagModel";

type BuildState = BuildRuns & {
  /** The project the runs are of: another one open shows none. */
  root: string;
  /** "이 프로젝트의 빌드를 실행할까요?" is open. */
  asking: boolean;
  /** A consent on its way. */
  busy: boolean;
  /** Files typed in since the answered run: their marks are dimmed (lines may have moved). */
  edited: Record<string, true>;
};

export const useBuildCheck = create<BuildState>(() => ({ run: null, done: null, root: "", asking: false, busy: false, edited: {} }));
const get = useBuildCheck.getState;
const set = useBuildCheck.setState;

type Bridge = Parameters<typeof engineRequest>[1];
let bridge: Bridge | undefined;
/** The engine's bridge (a test's own). */
export function setBuildBridge(b: Bridge | undefined): void {
  bridge = b;
}

const rootNow = () => useStore.getState().state.project?.root ?? "";
/** Projects (roots) whose check the user ran in this window: a save there runs it again (§85.5 "On save"). */
const checked = new Set<string>();

/** The runs of the open project (another project's are dropped first). */
function mine(): BuildState {
  const root = rootNow();
  if (get().root !== root) set({ run: null, done: null, root, edited: {}, asking: false });
  return get();
}

/** The engine's state said the shown run was running: a later state that says none runs settles it (`settleRun`). */
let sawRunning = false;

/**
 * Each engine state (diagEditor.ts follows them; `treeMoved`: its treeVersion is not the last one's): another project drops
 * the runs and the question; a run the engine no longer runs (it stopped, or a restarted engine knows of none) stops showing
 * as running.
 */
export function followEngineState(engine: { running: boolean } | undefined, treeMoved = false): void {
  const s = mine();
  if (s.run?.state !== "running") return void (sawRunning = false);
  if (engine?.running) return void (sawRunning = true);
  // A moved treeVersion is a later state than the run's start (or a restarted engine's): its running false is to be believed
  // even when no state said true before (an engine that stopped before it reported the run).
  const next = settleRun(s, engine, sawRunning || treeMoved);
  if (next) {
    sawRunning = false;
    set(next);
  }
}

/** `build_check` (the reply and the end event): the latest run only. True when it was one. */
export function applyBuildCheckEvent(ev: { type: string }): boolean {
  if (ev.type !== "build_check") return false;
  const run = ev as BuildCheckEvent;
  const before = mine().run;
  const next = applyRun(get(), run);
  if (!next) return true;
  if (next.run?.runId !== before?.runId) sawRunning = false;
  set({ ...next, ...(next.done !== get().done ? { edited: {} } : {}) });
  return true;
}

/** 컴파일 검사: the check runs; the first one of a project asks first. */
export async function runBuildCheck(quiet = false): Promise<void> {
  const root = rootNow();
  mine();
  try {
    const reply = await engineRequest({ type: "build_check" }, bridge);
    checked.add(root);
    if (rootNow() === root) applyBuildCheckEvent(reply);
  } catch (e) {
    const r = refusalOf(e);
    if (r.code === "build_check_needs_consent") {
      if (!quiet && rootNow() === root) set({ asking: true });
      return;
    }
    if (!quiet) showToast(refusalMessage(r));
  }
}

/** The answer to the question: Allow sends the consent, then the check. */
export async function answerConsent(allow: boolean): Promise<void> {
  if (!allow) return set({ asking: false });
  set({ busy: true });
  try {
    await engineRequest({ type: "build_check_consent", allow: true }, bridge);
    set({ asking: false, busy: false });
    await runBuildCheck();
  } catch (e) {
    set({ busy: false });
    showToast(refusalMessage(refusalOf(e)));
  }
}

/** 중지. */
export function cancelBuildCheck(): void {
  engineRequest({ type: "build_check_cancel" }, bridge).catch((e: unknown) => showToast(refusalMessage(refusalOf(e))));
}

/** 허용 취소 (Settings): the build is asked about again before it runs; a running check stops. */
export async function revokeBuildConsent(): Promise<void> {
  try {
    await engineRequest({ type: "build_check_consent", allow: false }, bridge);
    checked.delete(rootNow());
  } catch (e) {
    showToast(refusalMessage(refusalOf(e)));
  }
}

/** §85.5: a save of a `.java` / `.kt` file in the editor runs the check again — once the user ran it in this project, while allowed. */
export function buildOnSave(path: string): void {
  const bc = useStore.getState().state.buildCheck;
  if (!isBuildSavePath(path) || !bc || !bc.allowed || bc.unavailable || !checked.has(rootNow())) return;
  void runBuildCheck(true);
}

/** The editor changed a file the last check marked: its marks are dimmed until the next check. */
export function noteBuildEdit(path: string): void {
  const s = mine();
  if (s.edited[path] || buildDiagnosticsOf(s.done, path).length === 0) return;
  set({ edited: { ...s.edited, [path]: true } });
}

/** The last answered run of the open project (null: none, or another project's). */
export function doneRun(s: BuildState = get()): BuildCheckEvent | null {
  return s.root === rootNow() ? s.done : null;
}

/** For tests: a fresh window. */
export function resetBuildCheck(): void {
  checked.clear();
  sawRunning = false;
  set({ run: null, done: null, root: "", asking: false, busy: false, edited: {} });
}
