/**
 * MARK: terminal-win — PROTOCOL §57.17: PTY children (terminal chats, shell tabs, Run tab commands) that outlive a main
 * process that died without its `exit` hook (a crash, a kill from Task Manager). A PTY still running 3 s after it
 * started is recorded in userData with the process's own creation time (`pty-pids.json`, written atomically: a temporary
 * file renamed over it) and removed when it exits; at the next launch each recorded one still alive with the same
 * creation time is killed with its descendants — the tree walked from the OS's process table, keeping only children
 * created after their parent, deepest first, all in ONE PowerShell run that re-reads each pid's creation time right
 * before terminating it and skips any that differs — the gap from that read to Terminate is milliseconds (Invoke-CimMethod
 * resolves the process again by its key), not zero. Windows reuses pids: any mismatch kills nothing (`taskkill /T` would
 * follow a reused parent pid into unrelated processes, so it is not used here). Windows only, and
 * only in the instance that holds the single-instance lock (main.ts). The OS bits (the process table, the file, the
 * kill) are injected: ptyOrphans.test.ts runs it with fakes.
 */
import { execFile } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A process as the OS lists it; `created` in one fixed format per table (compared as strings only). */
export type ProcRow = { pid: number; ppid: number; created: string };
/** The OS's processes — only `pids` when given, else all of them. */
export type ProcessTable = (pids?: number[]) => Promise<ProcRow[]>;

export type LedgerDeps = {
  /** The file's text, or null when it does not exist / cannot be read. */
  read(): string | null;
  /** Replaces the file atomically. */
  write(text: string): void;
  table: ProcessTable;
  /**
   * Terminates each target in order — only while its creation time is still exactly the given one (re-read just before),
   * never its tree. What it did; `not_run` when it never started (nothing was killed), `unfinished` when it timed out or
   * was killed (some may have been).
   */
  terminate(targets: Rec[]): Promise<KillRun>;
  log(level: "info" | "warn", msg: string): void;
};

/** How long a PTY must keep running before it is recorded (short-lived ones and bursts of tabs cost no lookup). */
export const RECORD_DELAY_MS = 3_000;

export type Rec = { pid: number; created: string };
/** What the terminate run did (`terminateOutput`). */
export type KillRun = { killed: number[]; skipped: number[] } | "not_run" | "unfinished";

function parse(text: string | null): Rec[] {
  if (!text) return [];
  try {
    const v = JSON.parse(text) as { pids?: unknown };
    if (!Array.isArray(v.pids)) return [];
    return v.pids.filter((r): r is Rec => typeof r?.pid === "number" && Number.isInteger(r.pid) && r.pid > 0 && typeof r?.created === "string" && r.created.length > 0);
  } catch {
    return [];
  }
}

/** `a` was created strictly after `b` — both in the table's fixed-width format; anything else is no. */
function createdAfter(a: string, b: string): boolean {
  return a.length === b.length && a > b;
}

/**
 * What to kill for the recorded `root`: nothing unless it is alive with the recorded creation time; else it and every
 * descendant reached only through children created after their parent (a child that is not — a reused pid — is skipped
 * with its whole subtree), deepest first.
 */
export function orphanKillOrder(rows: readonly ProcRow[], root: Rec): Rec[] {
  const self = rows.find((r) => r.pid === root.pid);
  if (!self || self.created !== root.created) return [];
  const children = new Map<number, ProcRow[]>();
  for (const r of rows) {
    if (r.pid === r.ppid) continue;
    const list = children.get(r.ppid) ?? [];
    list.push(r);
    children.set(r.ppid, list);
  }
  const found: { pid: number; created: string; depth: number }[] = [];
  const seen = new Set<number>([self.pid]);
  const walk = (parent: ProcRow, depth: number) => {
    found.push({ pid: parent.pid, created: parent.created, depth });
    for (const c of children.get(parent.pid) ?? []) {
      if (seen.has(c.pid) || !createdAfter(c.created, parent.created)) continue;
      seen.add(c.pid);
      walk(c, depth + 1);
    }
  };
  walk(self, 0);
  return found.sort((a, b) => b.depth - a.depth).map((f) => ({ pid: f.pid, created: f.created }));
}

/** The process's record of its running PTY children; one per process, shared by every window's PtyHub. */
export class PtyPidLedger {
  private readonly records = new Map<number, string>();
  private readonly pending = new Set<number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly d: LedgerDeps) {}

  /** Every step runs after the one before (the file is never written by two at once); a failure is logged, not thrown. */
  private run(op: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(op).catch((err) => this.d.log("warn", `pty ledger: ${err instanceof Error ? err.message : String(err)}`));
    return this.queue;
  }

  private save(): void {
    this.d.write(JSON.stringify({ pids: [...this.records].map(([pid, created]) => ({ pid, created })) }));
  }

  /** At launch, before any PTY is recorded: the last run's children still alive with the same creation time end, with their trees. */
  cleanUp(): Promise<void> {
    return this.run(async () => {
      const last = parse(this.d.read());
      if (last.length === 0) return;
      const rows = await this.d.table();
      const targets: Rec[] = [];
      let orphans = 0;
      for (const r of last) {
        const order = orphanKillOrder(rows, r).filter((t) => !targets.some((x) => x.pid === t.pid));
        if (order.length === 0) continue;
        this.d.log("info", `pty ledger: ending pid=${r.pid} (and ${order.length - 1} below it) left running by the last run`);
        targets.push(...order);
        orphans++;
      }
      if (last.length > orphans) this.d.log("info", `pty ledger: ${last.length - orphans} recorded pid(s) gone or reused — left alone`);
      if (targets.length > 0) {
        // One run: each pid is checked again right before it ends, so the gap after the table stays short.
        const done = await this.d.terminate(targets);
        if (done === "not_run") this.d.log("warn", "pty ledger: the kill run could not start — nothing was killed");
        else if (done === "unfinished") this.d.log("warn", "pty ledger: the kill run did not finish");
        else this.d.log("info", `pty ledger: killed ${done.killed.join(", ") || "none"}; skipped (gone or changed) ${done.skipped.join(", ") || "none"}`);
      }
      this.save();
    });
  }

  /** A PTY started: recorded (with its creation time) if it still runs `RECORD_DELAY_MS` later — batched with the others. */
  spawned(pid: number): void {
    this.pending.add(pid);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run(() => this.record());
    }, RECORD_DELAY_MS);
    this.timer.unref?.();
  }

  private async record(): Promise<void> {
    const pids = [...this.pending];
    this.pending.clear();
    if (pids.length === 0) return;
    const rows = await this.d.table(pids);
    let changed = false;
    for (const pid of pids) {
      const row = rows.find((r) => r.pid === pid);
      if (!row) continue; // gone already, or unreadable: never recorded, never killed
      this.records.set(pid, row.created);
      changed = true;
    }
    if (changed) this.save();
  }

  /** A PTY ended: no longer recorded (one not recorded yet never will be). */
  exited(pid: number): void {
    this.pending.delete(pid);
    void this.run(async () => {
      if (this.records.delete(pid)) this.save();
    });
  }

  /** Settles once every step asked for so far is done (a clean quit waits for it). */
  idle(): Promise<void> {
    return this.run(async () => undefined);
  }
}

/** `<pid> <parent pid> <created>` per line → rows (anything else skipped). */
export function parseProcessRows(text: string): ProcRow[] {
  const out: ProcRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), created: m[3]! });
  }
  return out;
}

/**
 * What a PowerShell run gave: its rows when it ran — also on a non-zero exit code, as Windows PowerShell 5.1 reports one
 * when part of a query failed while the rest printed — and none when it never ran (ENOENT…), timed out or was killed.
 */
export function listerOutput(err: RunError | null, stdout: string): ProcRow[] {
  return ran(err) ? parseProcessRows(stdout) : [];
}

type RunError = { code?: unknown; killed?: boolean; signal?: unknown };

/** PowerShell ran to its end: no error, or only a non-zero exit code (not a spawn failure, a timeout or a signal). */
function ran(err: RunError | null): boolean {
  return !err || (err.killed !== true && (err.signal === undefined || err.signal === null) && typeof err.code === "number");
}

const TIMESTAMP = /^[0-9][0-9T:.Z-]*$/;

/**
 * The one PowerShell run that terminates `targets` in order: each pid's `Win32_Process` is read again and terminated
 * (`Invoke-CimMethod Terminate`) only when its creation time — the same UTC round-trip expression as the table's — is
 * exactly the target's; prints `<pid> killed <return value>` or `<pid> skipped`; `exit 0`. Only digits go in as pids and
 * only timestamp characters (digits, `-`, `:`, `T`, `.`, `Z`) as times, inside single quotes: anything else — or no
 * target — gives null (nothing runs).
 */
export function terminateScript(targets: readonly Rec[]): string | null {
  if (targets.length === 0) return null;
  for (const t of targets) if (!Number.isInteger(t.pid) || t.pid <= 0 || !TIMESTAMP.test(t.created)) return null;
  const ids = targets.map((t) => String(t.pid)).join(",");
  const times = targets.map((t) => `'${t.created}'`).join(",");
  return (
    `$ErrorActionPreference='SilentlyContinue'; $ids=@(${ids}); $ts=@(${times}); ` +
    `for ($i=0; $i -lt $ids.Count; $i++) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $ids[$i]); ` +
    `$c = $null; try { $c = $p.CreationDate.ToUniversalTime().ToString('o') } catch {} ` +
    `if ($p -and $c -eq $ts[$i]) { $r = Invoke-CimMethod -InputObject $p -MethodName Terminate; '{0} killed {1}' -f $ids[$i], $r.ReturnValue } else { '{0} skipped' -f $ids[$i] } }; exit 0`
  );
}

/**
 * What the terminate run did — `killed` only with return value 0, the rest `skipped`; `not_run` when it never started
 * (ENOENT…: nothing was killed), `unfinished` when it timed out or was killed (it may have ended some).
 */
export function terminateOutput(err: RunError | null, stdout: string): KillRun {
  if (err && (err.killed === true || (err.signal !== undefined && err.signal !== null))) return "unfinished";
  if (!ran(err)) return "not_run";
  const killed: number[] = [];
  const skipped: number[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(?:killed\s+(\S*)|skipped)\s*$/.exec(line);
    if (m) (m[2] === "0" ? killed : skipped).push(Number(m[1])); // Terminate's non-zero return value: it did not end
  }
  return { killed, skipped };
}

/** `Win32_Process` through Windows PowerShell (by its full path; no profile): pid, parent pid, creation time (UTC, round-trip). */
export function windowsProcessTable(systemRoot = process.env.SystemRoot ?? "C:\\Windows"): ProcessTable {
  const exe = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return (pids) =>
    new Promise((resolve) => {
      const ids = pids?.filter((p) => Number.isInteger(p) && p > 0);
      if (ids && ids.length === 0) return resolve([]);
      // Single quotes only: no double quote has to survive the command line.
      const filter = ids ? ` -Filter '${ids.map((p) => `ProcessId=${p}`).join(" OR ")}'` : "";
      const script = `$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process${filter} | ForEach-Object { try { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToUniversalTime().ToString('o') } catch {} }; exit 0`;
      execFile(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        resolve(listerOutput(err as RunError | null, String(stdout)));
      });
    });
}

/** `terminateScript` through Windows PowerShell (by its full path; no profile). */
export function windowsTerminate(systemRoot = process.env.SystemRoot ?? "C:\\Windows"): LedgerDeps["terminate"] {
  const exe = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return (targets) =>
    new Promise((resolve) => {
      const script = terminateScript(targets);
      if (script === null) return resolve("not_run");
      execFile(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 30_000 }, (err, stdout) => {
        resolve(terminateOutput(err as RunError | null, String(stdout)));
      });
    });
}

/** The ledger's file in `dir` (userData), written through a temporary file renamed over it. */
export function ledgerFile(dir: string): Pick<LedgerDeps, "read" | "write"> {
  const file = join(dir, "pty-pids.json");
  return {
    read: () => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return null;
      }
    },
    write: (text) => {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, file);
    },
  };
}
