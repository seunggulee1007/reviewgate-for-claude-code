/**
 * §85 on Windows — the editor's diagnostics: the file being edited is sent to the language server as it is typed
 * (`file_diagnostics`, a version of its own per edit), and only the answer for what the editor shows now is kept — the
 * language server's and ESLint's apart (§85.10). The marks are drawn by diagEditor.ts (Monaco); the header and the problems
 * list by DiagnosticsBar.tsx.
 */
import { create } from "zustand";
import type { Diagnostic, EngineEvent, LintState } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../engineRequest";
import { useStore } from "../store";
import { allMarks, answerFits, applyAnswer, countOf, isLivePath, lintCovers, liveDim, noAnswer, sourceDim, type Live } from "./diagModel";
import { buildDiagnosticsOf } from "./buildModel";
import { applyBuildCheckEvent, doneRun, useBuildCheck } from "./buildStore";

type DiagState = {
  /** The file in the editor, as the language server and ESLint last answered it (null: none, or not a JS / TS / Vue file). */
  live: Live | null;
  /** The file in the project file view (§47), its text on disk. */
  view: Live | null;
  /** The problems list under the header is open. */
  listOpen: boolean;
};

export const useDiagnostics = create<DiagState>(() => ({ live: null, view: null, listOpen: false }));

/** Which of a window's two places shows the file: the editor (its unsaved text) or the file view (the disk's). */
export type DiagSlot = "edit" | "view";
const slotKey = (slot: DiagSlot) => (slot === "edit" ? "live" : "view");
const get = useDiagnostics.getState;
const set = useDiagnostics.setState;

type Bridge = Parameters<typeof engineRequest>[1];
let bridge: Bridge | undefined;
/** The engine's bridge (a test's own). */
export function setDiagnosticsBridge(b: Bridge | undefined): void {
  bridge = b;
}

/** An edit counter for the whole window: each file's versions only go up. */
let seq = 0;
/**
 * `diagnostics` events go to every client of the engine: a window's versions carry a mark of its own, so another window's
 * answer for the same file never fits this one's ("k3f9x2ab-7").
 */
const WINDOW = (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 8);
/** The next version: this window's mark and the counter. */
export const nextVersion = (): string => `${WINDOW}-${++seq}`;
/** The counter of a version this window made (NaN: another's). */
export const versionNumber = (version: string): number => (version.startsWith(`${WINDOW}-`) ? Number(version.slice(WINDOW.length + 1)) : NaN);
/** §85.2 "Older engine": `file_diagnostics` was refused `unknown_command` — never sent again in this window. */
let unsupported = false;
/** Typing waits this long before it is sent (the engine waits 300 ms more for the last one). */
export const SEND_MS = 150;
let timer: ReturnType<typeof setTimeout> | null = null;
let pending: { path: string; version: string; text: string; root: string } | null = null;
/** The project the editor's file is of: its unsaved text goes to that project's language server only (§85.1). */
let liveRoot = "";
const rootNow = () => useStore.getState().state.project?.root ?? "";

/** §85.2: the setting "JS/TS/Vue에 언어 서버 사용" is off — the language server is asked nothing and shows nothing. */
const turnedOff = () => useStore.getState().settings?.languageServer === false;
/**
 * The file is asked about: the setting is on, or ESLint lints it (§85.10: allowed, installed, a kind of file its config
 * takes) — with the setting off only ESLint answers.
 */
const asks = (path: string) => !turnedOff() || lintCovers(useStore.getState().state.lint, path);
/** Neither source is asked (the setting off and ESLint not linting it), or the engine refused it: no marks, nothing said. */
const quiet = (shown: Live): Live => ({ ...shown, ...noAnswer("off"), eslint: noAnswer("off") });

/** How long an answer may take before the file is asked about again: the server's start (30 s), the check (15 s) and more. */
export const ANSWER_MS = 50_000;
/** The editor's text as last sent or about to be (a check asked again sends it). */
let lastText = "";
/** The longest wait between two checks asked again: a server that keeps answering "starting" is asked less and less often. */
export const MAX_ANSWER_MS = 8 * 60_000;
const watchers: { live?: ReturnType<typeof setTimeout>; view?: ReturnType<typeof setTimeout> } = {};
/** The wait before the next ask, per place: doubled after each ask without an answer, back to ANSWER_MS on an answer or an edit. */
const backoff = { live: ANSWER_MS, view: ANSWER_MS };

/**
 * No answer for `version` in time (a restarted engine, a lost event) or only "starting": asked again, so it never waits
 * forever — also when the marks shown are an older version's answer. Not after a refusal (`off`: its answer) nor a
 * `timeout` / `failed` (the engine waits before it checks that file again). The language server's answer counts — with
 * the setting off ESLint's, the only one that comes (§85.10).
 */
function watch(key: "live" | "view", version: string): void {
  clearTimeout(watchers[key]);
  watchers[key] = setTimeout(() => {
    const shown = get()[key];
    if (shown?.version !== version) return;
    const answer = turnedOff() ? shown.eslint : shown;
    const unanswered = answer.status === "waiting" || answer.status === "starting" || (answer.status === "ok" && answer.answered !== version);
    if (!unanswered) return;
    const next = Math.min(backoff[key] * 2, MAX_ANSWER_MS);
    // The file view's ask goes at once; the editor's goes through editLive (which starts the wait over) and is sent after
    // SEND_MS — the longer wait is set where each will read it.
    if (key === "view") backoff.view = next;
    recheck(key);
    if (key === "live") backoff.live = next;
  }, backoff[key]);
}

/** `force`: also a file refused or not asked before (ESLint was just allowed). */
function recheck(key: "live" | "view", force = false): void {
  const shown = get()[key];
  if (!shown || unsupported || !asks(shown.path) || (!force && shown.status === "off" && shown.eslint.status === "off")) return;
  if (key === "live") return editLive(shown.path, lastText);
  const version = nextVersion();
  set({ view: askedAgain(shown, version) });
  send(shown.path, version);
}

/**
 * `shown` asked about again as `version`: every source's marks stay until its answer; a refused one waits again — the
 * language server not while the setting is off (only ESLint answers then).
 */
function askedAgain(shown: Live, version: string): Live {
  const wake = <T extends { status: Live["status"] }>(a: T): T => (a.status === "off" ? { ...a, status: "waiting" } : a);
  return { ...(turnedOff() ? { ...shown, ...noAnswer("off") } : wake(shown)), version, eslint: wake(shown.eslint) };
}

/**
 * The engine's files may have changed, or the engine started again (`state.files.treeVersion` moved, as the folder tree
 * reads it): the editor's and the file view's files are checked again — their marks stay until the answer.
 */
export function recheckDiagnostics(force = false): void {
  if (get().live && liveRoot === rootNow()) recheck("live", force);
  if (get().view) recheck("view", force);
}

function send(path: string, version: string, text?: string): void {
  if (unsupported) return;
  for (const key of ["live", "view"] as const) if (get()[key]?.version === version) watch(key, version);
  engineRequest({ type: "file_diagnostics", path, version, ...(text !== undefined ? { text } : {}) }, bridge).catch((e: unknown) => {
    const { code } = refusalOf(e);
    if (code === "unknown_command") unsupported = true;
    // Refused: no marks of either source and nothing said (diagnostics_off: the setting's tooltip says why; another kind of
    // file, a text over 4 MB).
    for (const key of ["live", "view"] as const) {
      const shown = get()[key];
      if (shown?.path === path && shown.version === version) set({ [key]: quiet(shown) });
    }
  });
}

function flush(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const p = pending;
  pending = null;
  if (p && p.root === rootNow()) send(p.path, p.version, p.text);
}

/** The editor opened `path` of the project at `root` with `text`: checked at once — while that project is the open one. */
export function openLive(path: string, text: string, root: string = rootNow()): void {
  dropPending();
  liveRoot = root;
  if (!isLivePath(path) || unsupported || root !== rootNow()) return set({ live: null, listOpen: false });
  const version = nextVersion();
  lastText = text;
  backoff.live = ANSWER_MS;
  const live: Live = { path, version, ...noAnswer(turnedOff() ? "off" : "waiting"), eslint: noAnswer() };
  // Kept while nothing is asked, so that ESLint allowed later asks about it (recheckDiagnostics).
  if (!asks(path)) return set({ live: quiet(live), listOpen: false });
  set({ live, listOpen: false });
  send(path, version, text);
}

/** The user typed: a new version (the marks of the older one stay until its answer), sent after a short pause. */
export function editLive(path: string, text: string): void {
  const live = get().live;
  if (!live || live.path !== path) return;
  if (liveRoot !== rootNow()) return pauseLive(); // another project is open now: none of this text goes there
  lastText = text; // also while nothing is asked: ESLint allowed later asks about the text on screen, not an older one
  if (!asks(path)) {
    dropPending();
    return set({ live: quiet(live) });
  }
  const version = nextVersion();
  backoff.live = ANSWER_MS;
  set({ live: askedAgain(live, version) });
  pending = { path, version, text, root: liveRoot };
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, SEND_MS);
}

/**
 * The editor closed or its text was given up: the server forgets the unsaved text (the file on disk is checked) — the
 * file's own project's server; another project open now never heard of it.
 */
export function closeLive(path: string, root: string = liveRoot): void {
  dropPending();
  const live = get().live;
  if (live?.path === path) set({ live: null, listOpen: false });
  if (isLivePath(path) && !turnedOff() && root === rootNow()) send(path, nextVersion());
}

/** §85.1: the file view opened a JS / TS / Vue file — the file on disk is checked (no `text`). */
export function openView(path: string): void {
  if (!isLivePath(path) || unsupported || !rootNow()) return set({ view: null });
  const version = nextVersion();
  backoff.view = ANSWER_MS;
  const view: Live = { path, version, ...noAnswer(turnedOff() ? "off" : "waiting"), eslint: noAnswer() };
  if (!asks(path)) return set({ view: quiet(view) });
  set({ view });
  send(path, version);
}

/** The file view closed or shows another file. */
export function closeView(path: string): void {
  if (get().view?.path === path) set({ view: null });
}

/** Another project is open while the editor keeps its file: nothing is sent and nothing shown until its project is back. */
export function pauseLive(): void {
  dropPending();
  if (get().live) set({ live: null, listOpen: false });
}

function dropPending(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  pending = null;
}

/**
 * `diagnostics` (§85.1): applied to its own source when it is for the path and the version the editor shows; dropped
 * otherwise, and an ESLint one while ESLint does not run (revoked or uninstalled: its marks went, §85.10). `build_check` (§85.3) goes to
 * the compile check's store. True when it was one of them.
 */
export function applyDiagnosticsEvent(ev: EngineEvent): boolean {
  if (applyBuildCheckEvent(ev)) return true;
  if (ev.type !== "diagnostics") return false;
  if (ev.source === "eslint" && !lintRuns(useStore.getState().state.lint)) return true;
  for (const key of ["live", "view"] as const) {
    const shown = get()[key];
    if (!shown || !answerFits(shown, ev)) continue;
    // §85.7's wait follows the language server's answer (ESLint's may come later) — ESLint's while the setting is off.
    if (ev.status !== "starting" && (ev.source === "eslint") === turnedOff()) backoff[key] = ANSWER_MS;
    set({ [key]: applyAnswer(shown, ev) });
  }
  return true;
}

/** ESLint runs for the open project: allowed, and installed (`unavailable`: the engine answers no ESLint check). */
const lintRuns = (lint: LintState | undefined) => !!lint?.allowed && !lint.unavailable;

/**
 * §85.10: whether ESLint lints each shown file, as `state.lint` says now against before. No longer (`state.lint` gone, not
 * allowed — revoked here or in another window —, `unavailable`: uninstalled since, or a `.ts` / `.vue` file its config no
 * longer takes): its ESLint marks go at once — the engine sends no answer that would take them away — and with the
 * language server off nothing is asked about it. Now it does (the user's 허용 here or in another window, installed again,
 * `ts` / `vue` that came): it is asked about again — by the state that says so, so that a file ESLint alone answers (the
 * setting off) is sent.
 */
export function followLint(lint: LintState | undefined, before?: LintState): void {
  for (const key of ["live", "view"] as const) {
    const shown = get()[key];
    if (!shown) continue;
    const now = lintCovers(lint, shown.path);
    if (now) {
      if (!lintCovers(before, shown.path) && (key === "view" || liveRoot === rootNow())) recheck(key, true);
      continue;
    }
    if (turnedOff()) {
      if (shown.status !== "off" || shown.eslint.status !== "off" || shown.eslint.diagnostics.length > 0) {
        if (key === "live") dropPending();
        set({ [key]: quiet(shown) });
      }
      continue;
    }
    const said = shown.eslint.diagnostics.length > 0 || (shown.eslint.status !== "waiting" && shown.eslint.status !== "off");
    if (said) set({ [key]: { ...shown, eslint: noAnswer("off") } });
  }
}

/** A source's problems as an editor draws them, and whether they may no longer be right. */
export type MarkGroup = { list: Diagnostic[]; dim: boolean };
const NONE: MarkGroup = { list: [], dim: false };

/**
 * The problems of `path` an editor marks, per source — each is dimmed on its own (§85.10): the language server's and
 * ESLint's, else the last compile check's.
 */
export function markGroupsOf(path: string, slot: DiagSlot = "edit"): { ts: MarkGroup; eslint: MarkGroup; build: MarkGroup } {
  const live = get()[slotKey(slot)];
  if (live && live.path === path) return { ts: { list: live.diagnostics, dim: liveDim(live) }, eslint: { list: live.eslint.diagnostics, dim: sourceDim(live.eslint, live.version) }, build: NONE };
  const build = useBuildCheck.getState();
  const list = buildDiagnosticsOf(doneRun(build), path);
  return { ts: NONE, eslint: NONE, build: { list, dim: list.length > 0 && build.edited[path] === true } };
}

/** All the problems of `path` an editor marks (F8 goes through them), and whether any may no longer be right. */
export function marksOf(path: string, slot: DiagSlot = "edit"): { list: Diagnostic[]; dim: boolean } {
  const live = get()[slotKey(slot)];
  if (live && live.path === path) return { list: allMarks(live), dim: liveDim(live) || sourceDim(live.eslint, live.version) };
  return markGroupsOf(path, slot).build;
}

/** §85.5: how many errors `path` has — the editor's answer for it, else the last compile check's (the folder tree's dot). */
export function useErrorCount(path: string): number {
  const live = useDiagnostics((s) => (s.live?.path === path ? countOf(allMarks(s.live)).errors : s.view?.path === path ? countOf(allMarks(s.view)).errors : -1));
  const build = useBuildCheck((s) => countOf(buildDiagnosticsOf(doneRun(s), path)).errors);
  return live >= 0 ? live : build;
}

/** The editor that shows the problems (diagEditor.ts) — a click in the list goes there. */
let jumper: ((line: number, column: number) => void) | null = null;
export function setProblemJumper(j: typeof jumper): () => void {
  jumper = j;
  return () => {
    if (jumper === j) jumper = null;
  };
}
export function jumpToProblem(d: Pick<Diagnostic, "line" | "column">): void {
  jumper?.(d.line, d.column);
}

export function toggleProblemList(open?: boolean): void {
  set({ listOpen: open ?? !get().listOpen });
}

/** For tests: a fresh window. */
export function resetDiagnostics(): void {
  dropPending();
  seq = 0;
  unsupported = false;
  liveRoot = "";
  lastText = "";
  clearTimeout(watchers.live);
  clearTimeout(watchers.view);
  backoff.live = backoff.view = ANSWER_MS;
  set({ live: null, view: null, listOpen: false });
}
