// MARK: diagnostics — docs/PROTOCOL.md §85.1: the `file_diagnostics` requests of the open project, each path checked after
// a pause in its requests, one check at a time, and only the latest text of a path answered.
import type { DiagnosticsEvent } from "../protocol.js";
import type { LspDiagnosticsAnswer } from "./service.js";

/** §85.1: a path is checked once no request for it came for this long (typing in the editor). */
export const DIAGNOSTICS_DEBOUNCE_MS = 300;

type Want = { path: string; version: string; text: string | null };

export type DiagnosticsQueueOptions = {
  /** The open project's language server checks `rel` (`text`: the editor's, null: the disk's). */
  check: (rel: string, text: string | null) => Promise<LspDiagnosticsAnswer>;
  emit: (ev: DiagnosticsEvent) => void;
  debounceMs?: number;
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

  constructor(private readonly opts: DiagnosticsQueueOptions) {}

  /** `rel`: the repo-relative key; `path`: as the client sent it (echoed). */
  request(rel: string, path: string, version: string, text: string | null): void {
    this.wants.set(rel, { path, version, text });
    const had = this.timers.get(rel);
    if (had) clearTimeout(had);
    const timer = setTimeout(() => {
      this.timers.delete(rel);
      if (!this.due.includes(rel)) this.due.push(rel);
      this.pump();
    }, this.opts.debounceMs ?? DIAGNOSTICS_DEBOUNCE_MS);
    timer.unref?.();
    this.timers.set(rel, timer);
  }

  /** The project closes or switches, the setting goes off: nothing asked so far is answered. */
  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.wants.clear();
    this.due = [];
    this.generation += 1;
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
        if (this.generation !== generation || this.wants.get(rel) !== want) return; // cleared, or a newer text came meanwhile
        this.wants.delete(rel);
        this.opts.emit(eventOf(want, answer));
      })
      .finally(() => {
        this.running = false;
        this.pump();
      });
  }
}

function eventOf(want: Want, answer: LspDiagnosticsAnswer): DiagnosticsEvent {
  const base = { type: "diagnostics" as const, path: want.path, version: want.version, source: "ts" as const };
  if (answer.status === "ok") return { ...base, status: "ok", diagnostics: answer.diagnostics, ...(answer.truncated ? { truncated: true as const } : {}) };
  return { ...base, status: answer.status, diagnostics: [], ...(answer.error ? { error: answer.error } : {}) };
}
