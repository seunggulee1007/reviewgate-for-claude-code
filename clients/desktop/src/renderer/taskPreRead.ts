/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows: the task read ahead. Once the pasted text has settled on a rule whose
 * read is not "none" (and the base project is known, nothing to clone first), the sheet reads the task in the background so
 * the branch and folder fields show real values before Start. One read per key (the reference, the read and its server, the
 * fields asked, the base project); a result is shown only for the key the sheet has now; Start takes the read that is done
 * or awaits the one on its way, and reads again only after a failed one. Pure: the read itself is passed in.
 */
import type { TaskReadOutcome, TaskStartIO } from "./taskRuleFlow";
import { needsRead, readFields, type TaskReadResult, type TaskStartSpec } from "./taskRules";

/** What the sheet says about the read ahead for its key. */
export type PreRead = { status: "reading" } | { status: "done"; result: TaskReadResult } | { status: "failed"; why: string } | { status: "unsupported" };

/** A read ahead: its outcome, or null when it does not count (the base engine went to another base, or was let go). */
export type AheadRead = () => Promise<TaskReadOutcome | null>;

/** The read ahead's key for `spec` on `base` (null: nothing to read — no read, no base). */
export function preReadKey(spec: TaskStartSpec | null, base: string | null): string | null {
  if (!spec || !base || !needsRead(spec)) return null;
  const github = spec.read === "github";
  return JSON.stringify([github ? (spec.ref?.issueRef ?? spec.input) : spec.input, spec.read, github ? "" : spec.server, github ? [] : readFields(spec), base]);
}

const shown = (o: TaskReadOutcome | undefined): PreRead =>
  o === undefined ? { status: "reading" } : o.ok === true ? { status: "done", result: o.result } : o.ok === false ? { status: "failed", why: o.why } : { status: "unsupported" };

export type TaskPreReads = {
  /** The sheet's key now (null: none): its read starts once, never again for that key; `emit` tells its state. */
  want(key: string | null, read: AheadRead): void;
  /** Start's read for `key`: the one done or on its way, else `read` (kept as the key's, so nothing reads it twice). */
  readFor(key: string | null, read: () => Promise<TaskReadOutcome>): Promise<TaskReadOutcome>;
  /** Waits for `key`'s read on its way, if any (nothing is started). */
  settle(key: string | null): Promise<void>;
  /** The sheet went: nothing read after this is said. */
  drop(): void;
  /** The sheet is (back) on screen — React's StrictMode mounts it twice. */
  revive(): void;
};

/** The sheet's reads ahead; `emit` gets the state of the key the sheet wants now — never a stale one's. */
export function createTaskPreReads(emit: (key: string, read: PreRead) => void): TaskPreReads {
  type Entry = { promise: Promise<TaskReadOutcome | null>; outcome?: TaskReadOutcome };
  const entries = new Map<string, Entry>();
  let current: string | null = null;
  let dropped = false;
  const begin = (key: string, read: AheadRead): Entry => {
    const entry: Entry = { promise: read().catch((e: unknown): TaskReadOutcome => ({ ok: false, why: e instanceof Error ? e.message : String(e) })) };
    entries.set(key, entry);
    void entry.promise.then((o) => {
      if (entries.get(key) !== entry) return;
      if (o === null) {
        // Not this key's answer: forgotten — read again while the sheet still wants it.
        entries.delete(key);
        if (!dropped && current === key) begin(key, read);
        return;
      }
      entry.outcome = o;
      if (!dropped && current === key) emit(key, shown(o));
    });
    return entry;
  };
  const usable = (e: Entry | undefined): e is Entry => e !== undefined && (e.outcome === undefined || e.outcome.ok === true);
  return {
    want(key, read) {
      current = key;
      if (dropped || key === null) return;
      emit(key, shown((entries.get(key) ?? begin(key, read)).outcome));
    },
    async readFor(key, read) {
      if (key === null) return read();
      for (;;) {
        const had = entries.get(key);
        if (!usable(had)) return (await begin(key, read).promise) ?? read();
        const o = await had.promise;
        if (o) return o;
      }
    },
    async settle(key) {
      for (let had = key === null ? undefined : entries.get(key); had && had.outcome === undefined; had = entries.get(key!)) {
        if (await had.promise) return;
      }
    },
    drop() {
      dropped = true;
      current = null;
    },
    revive() {
      dropped = false;
    },
  };
}

/**
 * The run's IO with the read ahead: its read is `readFor` (a read done is the run's, one on its way awaited). A window with
 * no project opens the base in itself (`here`): the engine the read ahead used on it (`rg:taskBase:*`) holds the project's
 * lock, so its read on its way is awaited and that engine closed first.
 */
export function withReadAhead(io: TaskStartIO, key: string | null, pre: TaskPreReads, closeTaskBase: () => Promise<void>): TaskStartIO {
  return {
    ...io,
    read: (spec) => pre.readFor(key, () => io.read(spec)),
    async openBase(path) {
      if (io.baseOpening() === "here") {
        await pre.settle(key);
        await closeTaskBase();
      }
      return io.openBase(path);
    },
  };
}
