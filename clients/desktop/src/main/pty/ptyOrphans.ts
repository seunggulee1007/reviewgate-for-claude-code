/**
 * MARK: terminal-win — PROTOCOL §57.17: PTY children (terminal chats, shell tabs, Run tab commands) that outlive a main
 * process that died without its `exit` hook (a crash, a kill from Task Manager). A PTY still running 3 s after it
 * started is recorded in userData with the process's own creation time (`pty-pids.json`, written atomically: a temporary
 * file renamed over it) and removed when it exits; at the next launch each recorded one still alive with the same
 * creation time is killed with its descendants — the tree walked from the OS's process table, keeping only children
 * created after their parent, each killed by its own pid, deepest first. Windows reuses pids: any mismatch kills nothing
 * (`taskkill /T` would follow a reused parent pid into unrelated processes, so it is not used here). Windows only, and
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
  /** Force-kills this one pid (never its tree). */
  kill(pid: number): Promise<void>;
  log(level: "info" | "warn", msg: string): void;
};

/** How long a PTY must keep running before it is recorded (short-lived ones and bursts of tabs cost no lookup). */
export const RECORD_DELAY_MS = 3_000;

type Rec = { pid: number; created: string };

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
export function orphanKillOrder(rows: readonly ProcRow[], root: Rec): number[] {
  const self = rows.find((r) => r.pid === root.pid);
  if (!self || self.created !== root.created) return [];
  const children = new Map<number, ProcRow[]>();
  for (const r of rows) {
    if (r.pid === r.ppid) continue;
    const list = children.get(r.ppid) ?? [];
    list.push(r);
    children.set(r.ppid, list);
  }
  const found: { pid: number; depth: number }[] = [];
  const seen = new Set<number>([self.pid]);
  const walk = (parent: ProcRow, depth: number) => {
    found.push({ pid: parent.pid, depth });
    for (const c of children.get(parent.pid) ?? []) {
      if (seen.has(c.pid) || !createdAfter(c.created, parent.created)) continue;
      seen.add(c.pid);
      walk(c, depth + 1);
    }
  };
  walk(self, 0);
  return found.sort((a, b) => b.depth - a.depth).map((f) => f.pid);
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
      let killed = 0;
      for (const r of last) {
        const order = orphanKillOrder(rows, r);
        if (order.length === 0) continue;
        this.d.log("info", `pty ledger: ending pid=${r.pid} (and ${order.length - 1} below it) left running by the last run`);
        for (const pid of order) await this.d.kill(pid).catch(() => undefined);
        killed++;
      }
      if (last.length > killed) this.d.log("info", `pty ledger: ${last.length - killed} recorded pid(s) gone or reused — left alone`);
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
export function listerOutput(err: { code?: unknown; killed?: boolean; signal?: unknown } | null, stdout: string): ProcRow[] {
  if (err && (err.killed === true || (err.signal !== undefined && err.signal !== null) || typeof err.code !== "number")) return [];
  return parseProcessRows(stdout);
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
        resolve(listerOutput(err as { code?: unknown; killed?: boolean; signal?: unknown } | null, String(stdout)));
      });
    });
}

/** `taskkill /F /PID <pid>` — this pid only, never `/T`. */
export function windowsKillOne(systemRoot = process.env.SystemRoot ?? "C:\\Windows"): (pid: number) => Promise<void> {
  const exe = join(systemRoot, "System32", "taskkill.exe");
  return (pid) => new Promise((resolve) => void execFile(exe, ["/F", "/PID", String(pid)], { windowsHide: true, timeout: 10_000 }, () => resolve()));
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
