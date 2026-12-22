// MARK: diagnostics — docs/PROTOCOL.md §85.1: the `file_diagnostics` requests of the open project, each path checked after
// a pause in its requests, one check at a time, and only the latest text of a path answered.
import type { DiagnosticsEvent } from "../protocol.js";
import type { LspDiagnosticsAnswer } from "./service.js";

/** §85.1: a path is checked once no request for it came for this long (typing in the editor). */
export const DIAGNOSTICS_DEBOUNCE_MS = 300;
/**
 * §85.1: after a check of a path timed out, its next check waits this long after the timeout (doubled for each timeout in
 * a row, at most `DIAGNOSTICS_BACKOFF_MAX_MS`): tsserver cannot stop the request that timed out, and a repeat would queue
 * every click behind another one.
 */
export const DIAGNOSTICS_BACKOFF_MS = 30_000;
export const DIAGNOSTICS_BACKOFF_MAX_MS = 8 * 60_000;

type Want = { path: string; version: string; text: string | null };

export type DiagnosticsQueueOptions = {
  /** The open project's language server checks `rel` (`text`: the editor's, null: the disk's). */
  check: (rel: string, text: string | null) => Promise<LspDiagnosticsAnswer>;
  emit: (ev: DiagnosticsEvent) => void;
  /** Who answers (default "ts"); §85.9's ESLint has a queue of its own, "eslint". */
  source?: DiagnosticsEvent["source"];
  debounceMs?: number;
  backoffMs?: number;
  now?: () => number;
};

export class DiagnosticsQueue {
  /** The latest request of each path not answered yet (a newer one replaces it: the older text is never answered). */
  private readonly wants = new Map<string, Want>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Paths whose pause ended, in that order. */
  private due: string[] = [];
  /** A check is in flight (also one `clear()` dropped: the next waits for it, tsserver runs one at a time). */
  private running = false;
  /** Bumped by `clear()`: an answer of an older generation is dropped. */
  private generation = 0;
  /** Paths whose last check timed out: not checked again before `until`. */
  private readonly backoff = new Map<string, { until: number; delayMs: number }>();

  constructor(private readonly opts: DiagnosticsQueueOptions) {}

  /** `rel`: the repo-relative key; `path`: as the client sent it (echoed). */
  request(rel: string, path: string, version: string, text: string | null): void {
    this.wants.set(rel, { path, version, text });
    const had = this.timers.get(rel);
    if (had) clearTimeout(had);
    const pause = this.backoff.get(rel);
    const wait = Math.max(this.opts.debounceMs ?? DIAGNOSTICS_DEBOUNCE_MS, pause ? pause.until - this.now() : 0);
    const timer = setTimeout(() => {
      this.timers.delete(rel);
      if (!this.due.includes(rel)) this.due.push(rel);
      this.pump();
    }, wait);
    timer.unref?.();
    this.timers.set(rel, timer);
  }

  /** The project closes or switches, the setting goes off: nothing asked so far is answered. */
  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.wants.clear();
    this.due = [];
    this.backoff.clear(); // another server (a switch) or none (the setting)
    this.generation += 1;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private pump(): void {
    if (this.running) return;
    const rel = this.due.shift();
    if (rel === undefined) return;
    const want = this.wants.get(rel);
    if (!want) {
      this.pump();
      return;
    }
    const generation = this.generation;
    this.running = true;
    void this.opts.check(rel, want.text)
      .catch((e: unknown): LspDiagnosticsAnswer => ({ status: "failed", error: e instanceof Error ? e.message.slice(0, 300) : String(e) }))
      .then((answer) => {
        if (this.generation !== generation) return; // cleared
        if (answer.status === "timeout") {
          const before = this.backoff.get(rel);
          const delayMs = before ? Math.min(DIAGNOSTICS_BACKOFF_MAX_MS, before.delayMs * 2) : (this.opts.backoffMs ?? DIAGNOSTICS_BACKOFF_MS);
          this.backoff.set(rel, { until: this.now() + delayMs, delayMs });
        } else if (answer.status === "ok") this.backoff.delete(rel);
        if (this.wants.get(rel) !== want) return; // a newer text came meanwhile
        this.wants.delete(rel);
        this.opts.emit(eventOf(want, answer, this.opts.source ?? "ts"));
      })
      .finally(() => {
        this.running = false;
        this.pump();
      });
  }
}

function eventOf(want: Want, answer: LspDiagnosticsAnswer, source: DiagnosticsEvent["source"]): DiagnosticsEvent {
  const base = { type: "diagnostics" as const, path: want.path, version: want.version, source };
  if (answer.status === "ok") return { ...base, status: "ok", diagnostics: answer.diagnostics, ...(answer.truncated ? { truncated: true as const } : {}) };
  return { ...base, status: answer.status, diagnostics: [], ...(answer.error ? { error: answer.error } : {}) };
}
