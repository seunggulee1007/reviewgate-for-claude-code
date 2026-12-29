/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows: the task read ahead. Once the pasted text has settled on a rule whose
 * read is not "none" (and the base project is known, nothing to clone first), the sheet reads the task in the background so
 * the branch and folder fields show real values before Start. One read per key (the reference, the read and its server, the
 * fields asked, the base project); a result is shown only for the key the sheet has now; Start takes the read that is done
 * or awaits the one on its way, and reads again only after a failed one. Pure: the read itself is passed in.
 */
import type { TaskReadOutcome } from "./taskRuleFlow";
import { needsRead, readFields, type TaskReadResult, type TaskStartSpec } from "./taskRules";

/** What the sheet says about the read ahead for its key. */
export type PreRead = { status: "reading" } | { status: "done"; result: TaskReadResult } | { status: "failed"; why: string } | { status: "unsupported" };

/** The read ahead's key for `spec` on `base` (null: nothing to read — no read, no base). */
export function preReadKey(spec: TaskStartSpec | null, base: string | null): string | null {
  if (!spec || !base || !needsRead(spec)) return null;
  const github = spec.read === "github";
  return JSON.stringify([github ? (spec.ref?.issueRef ?? spec.input) : spec.input, spec.read, github ? "" : spec.server, github ? [] : readFields(spec), base]);
}

const shown = (o: TaskReadOutcome | null): PreRead =>
  o === null ? { status: "reading" } : o.ok === true ? { status: "done", result: o.result } : o.ok === false ? { status: "failed", why: o.why } : { status: "unsupported" };

export type TaskPreReads = {
  /** The sheet's key now (null: none): its read starts once, never again for that key; `emit` tells its state. */
  want(key: string | null, read: () => Promise<TaskReadOutcome>): void;
  /** Start's read for `key`: the one done or on its way, else `read` (kept as the key's, so nothing reads it twice). */
  readFor(key: string | null, read: () => Promise<TaskReadOutcome>): Promise<TaskReadOutcome>;
  /** The sheet went: nothing read after this is said. */
  drop(): void;
};

/** The sheet's reads ahead; `emit` gets the state of the key the sheet wants now — never a stale one's. */
export function createTaskPreReads(emit: (key: string, read: PreRead) => void): TaskPreReads {
  type Entry = { promise: Promise<TaskReadOutcome>; outcome: TaskReadOutcome | null };
  const entries = new Map<string, Entry>();
  let current: string | null = null;
  let dropped = false;
  const begin = (key: string, read: () => Promise<TaskReadOutcome>): Entry => {
    const entry: Entry = { promise: read().catch((e: unknown): TaskReadOutcome => ({ ok: false, why: e instanceof Error ? e.message : String(e) })), outcome: null };
    entries.set(key, entry);
    void entry.promise.then((o) => {
      entry.outcome = o;
      if (!dropped && current === key && entries.get(key) === entry) emit(key, shown(o));
    });
    return entry;
  };
  return {
    want(key, read) {
      current = key;
      if (dropped || key === null) return;
      emit(key, shown((entries.get(key) ?? begin(key, read)).outcome));
    },
    readFor(key, read) {
      if (key === null) return read();
      const had = entries.get(key);
      if (had && (had.outcome === null || had.outcome.ok === true)) return had.promise;
      return begin(key, read).promise;
    },
    drop() {
      dropped = true;
      current = null;
      entries.clear();
    },
  };
}
