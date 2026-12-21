/**
 * §85.3 / §85.5 on Windows — the pure part of the compile check: which run is the latest, which files its marks are for, and
 * what the header says about it.
 */
import type { BuildCheckEvent, Diagnostic } from "@reviewgate/engine";

export type BuildRuns = {
  /** The latest run (its state is what the header says). */
  run: BuildCheckEvent | null;
  /** The latest run that ended with an answer (ok / failed / timeout): its files are marked until the next one. */
  done: BuildCheckEvent | null;
};

/**
 * §85.5: a client shows the latest `runId` only (null: nothing changes). The engine counts runs from 1 again when it starts
 * again, so a lower `runId` is an older run only when it is a `cancelled` one (a newer request stopped it, and its event may
 * come after the newer run's reply); any other lower one is a restarted engine's: it starts the runs over.
 */
export function applyRun(runs: BuildRuns, ev: BuildCheckEvent): BuildRuns | null {
  const answered = ev.state === "ok" || ev.state === "failed" || ev.state === "timeout";
  if (runs.run && ev.runId < runs.run.runId) {
    if (ev.state === "cancelled") return null;
    return { run: ev, done: answered ? ev : null };
  }
  return { run: ev, done: answered ? ev : runs.done };
}

/**
 * The engine says no check runs (`state.buildCheck.running` false, or no `buildCheck`) after it said one did, while this
 * window still shows its run as running: the run ended without an end event (the engine stopped) — it is settled as stopped.
 */
export function settleRun(runs: BuildRuns, engine: { running: boolean } | undefined, sawRunning: boolean): BuildRuns | null {
  if (runs.run?.state !== "running" || (engine?.running ?? false) || !sawRunning) return null;
  return { run: { ...runs.run, state: "cancelled" }, done: runs.done };
}

/** The compile check's problems of one file (repo-relative path, as the engine names it). */
export function buildDiagnosticsOf(done: BuildCheckEvent | null, path: string): Diagnostic[] {
  return done?.files.find((f) => f.path === path)?.diagnostics ?? [];
}

/** What the header says about the latest run (null: nothing — a cancelled run, an `ok` whose moment passed). */
export type BuildSay =
  | { kind: "running" }
  | { kind: "ok" }
  | { kind: "errors"; errors: number; warnings: number; files: number }
  | { kind: "failed"; tail: string }
  | { kind: "timeout"; tail: string };

export function buildSay(run: BuildCheckEvent | null, engineRunning: boolean): BuildSay | null {
  if (engineRunning || run?.state === "running") return { kind: "running" };
  if (!run) return null;
  switch (run.state) {
    case "ok":
      return { kind: "ok" };
    case "failed":
      return run.files.length > 0 ? { kind: "errors", errors: run.errors, warnings: run.warnings, files: run.files.length } : { kind: "failed", tail: run.tail ?? "" };
    case "timeout":
      return { kind: "timeout", tail: run.tail ?? "" };
    default:
      return null;
  }
}

/** §85.5: why the check cannot run here (the engine's `unavailable`, in English) in the user's words. */
export function unavailableText(reason: string, t: (key: string, ...args: (string | number)[]) => string): string {
  if (/no Gradle or Maven build/i.test(reason)) return t("This project has no Gradle or Maven build");
  if (/no Gradle wrapper/i.test(reason)) return t("This project has no gradlew");
  if (/Gradle wrapper has not downloaded/i.test(reason)) return t("Gradle has not been downloaded yet — build the project once in a terminal");
  if (/Maven wrapper/i.test(reason) && /yet/i.test(reason)) return t("Maven has not been downloaded yet — build the project once in a terminal");
  if (/mvn is not on PATH/i.test(reason)) return t("mvn could not be found");
  return t("The compile check can't run here: {0}", reason);
}
