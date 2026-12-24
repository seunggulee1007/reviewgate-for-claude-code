import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listerOutput, orphanKillOrder, parseProcessRows, PtyPidLedger, RECORD_DELAY_MS, terminateOutput, terminateScript, type LedgerDeps, type ProcRow } from "./ptyOrphans.js";

/** Creation times in the table's fixed-width format. */
const at = (s: number) => `2026-12-01T10:00:${String(s).padStart(2, "0")}.0000000Z`;

/** A fake OS: `procs` are the alive processes; the file is a string. */
function rig(file: string | null = null, procs: ProcRow[] = [], over: Partial<LedgerDeps> = {}) {
  const os = { file, procs: [...procs], killed: [] as number[], runs: 0, tables: [] as (number[] | undefined)[], writes: 0, broken: false };
  const deps: LedgerDeps = {
    read: () => os.file,
    write: (t) => {
      os.file = t;
      os.writes++;
    },
    table: async (pids) => {
      os.tables.push(pids);
      return os.procs.filter((p) => !pids || pids.includes(p.pid));
    },
    // As the PowerShell run: one run, each target re-checked just before it ends.
    terminate: async (targets) => {
      os.runs++;
      if (os.broken) return "not_run";
      const done = { killed: [] as number[], skipped: [] as number[] };
      for (const t of targets) {
        const alive = os.procs.find((p) => p.pid === t.pid);
        if (!alive || alive.created !== t.created) {
          done.skipped.push(t.pid);
          continue;
        }
        os.killed.push(t.pid);
        os.procs = os.procs.filter((p) => p.pid !== t.pid);
        done.killed.push(t.pid);
      }
      return done;
    },
    log: () => undefined,
    ...over,
  };
  return { os, ledger: new PtyPidLedger(deps) };
}
const recorded = (file: string | null) => (JSON.parse(file ?? "{}") as { pids?: { pid: number; created: string }[] }).pids ?? [];
const row = (pid: number, ppid: number, s: number): ProcRow => ({ pid, ppid, created: at(s) });

describe("PTY pid ledger (§57.17)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("records a PTY still running 3 s after it started (one lookup per batch), and drops it when it exits", async () => {
    const { os, ledger } = rig(null, [row(100, 1, 0), row(200, 1, 1)]);
    ledger.spawned(100);
    await vi.advanceTimersByTimeAsync(1000);
    ledger.spawned(200); // joins the batch
    await vi.advanceTimersByTimeAsync(RECORD_DELAY_MS - 1001);
    expect(os.tables).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await ledger.idle();
    expect(os.tables).toEqual([[100, 200]]);
    expect(recorded(os.file)).toEqual([{ pid: 100, created: at(0) }, { pid: 200, created: at(1) }]);
    ledger.exited(100);
    await ledger.idle();
    expect(recorded(os.file).map((r) => r.pid)).toEqual([200]);
    ledger.exited(200);
    await ledger.idle();
    expect(recorded(os.file)).toEqual([]);
  });

  it("a PTY that ends within the delay costs no lookup; one gone or unreadable at the lookup is never recorded", async () => {
    const { os, ledger } = rig(null, [row(300, 1, 0)]);
    ledger.spawned(300);
    ledger.exited(300);
    await vi.advanceTimersByTimeAsync(RECORD_DELAY_MS);
    await ledger.idle();
    expect(os.tables).toEqual([]);
    ledger.spawned(301); // not in the table
    await vi.advanceTimersByTimeAsync(RECORD_DELAY_MS);
    await ledger.idle();
    expect(recorded(os.file)).toEqual([]);
  });

  it("at launch it ends only the recorded pids alive with the same creation time, with their trees", async () => {
    const last = JSON.stringify({ pids: [{ pid: 10, created: at(5) }, { pid: 11, created: at(5) }, { pid: 12, created: at(5) }] });
    // 10: still the same process, with a child and a grandchild — an orphan. 11: the pid was reused. 12: gone.
    const { os, ledger } = rig(last, [row(10, 4, 5), row(20, 10, 6), row(30, 20, 7), row(11, 4, 9), row(99, 1, 0)]);
    await ledger.cleanUp();
    expect(os.killed).toEqual([30, 20, 10]); // deepest first, each by its own pid
    expect(os.runs).toBe(1); // in one run
    expect(os.tables).toEqual([undefined]); // the whole table, once
    expect(recorded(os.file)).toEqual([]);
    // The PTYs of this run are recorded after it.
    os.procs.push(row(500, 1, 30));
    ledger.spawned(500);
    await vi.advanceTimersByTimeAsync(RECORD_DELAY_MS);
    await ledger.idle();
    expect(recorded(os.file)).toEqual([{ pid: 500, created: at(30) }]);
  });

  it("several orphans end in one run; a pid that changed since the table is skipped there; a run that fails kills nothing", async () => {
    const last = JSON.stringify({ pids: [{ pid: 10, created: at(5) }, { pid: 11, created: at(6) }] });
    // The table saw 20 under 10; by the run 20 had ended and its pid was reused.
    const table = [row(10, 4, 5), row(20, 10, 6), row(11, 4, 6)];
    const r = rig(last, [row(10, 4, 5), row(20, 99, 40), row(11, 4, 6)], { table: async () => table });
    await r.ledger.cleanUp();
    expect(r.os.runs).toBe(1);
    expect(r.os.killed).toEqual([10, 11]);
    expect(r.os.procs).toEqual([row(20, 99, 40)]); // the reused pid lives

    const logs: string[] = [];
    const f = rig(last, [row(10, 4, 5)], { log: (_l, m) => void logs.push(m) });
    f.os.broken = true;
    await f.ledger.cleanUp();
    expect(f.os.killed).toEqual([]);
    expect(logs.join("\n")).toContain("the kill run could not start — nothing was killed");
    const u = rig(last, [row(10, 4, 5)], { log: (_l, m) => void logs.push(m), terminate: async () => "unfinished" });
    await u.ledger.cleanUp();
    expect(logs.at(-1)).toBe("pty ledger: the kill run did not finish");
  });

  it("a missing, broken or odd file kills nothing", async () => {
    for (const file of [null, "", "not json", JSON.stringify({ pids: "x" }), JSON.stringify({ pids: [{ pid: -1, created: "a" }, { pid: 1.5, created: "a" }, { pid: 7 }, { pid: 8, created: "" }] })]) {
      const { os, ledger } = rig(file, [{ pid: 7, ppid: 1, created: "a" }, { pid: 8, ppid: 1, created: "" }]);
      await ledger.cleanUp();
      expect(os.killed).toEqual([]);
      expect(os.runs).toBe(0);
    }
  });

  it("a table that fails is logged; the ledger keeps going", async () => {
    const logs: string[] = [];
    const broken = new PtyPidLedger({ read: () => null, write: () => undefined, table: async () => Promise.reject(new Error("no powershell")), terminate: async () => "not_run", log: (_l, m) => void logs.push(m) });
    broken.spawned(1);
    await vi.advanceTimersByTimeAsync(RECORD_DELAY_MS);
    await broken.idle();
    expect(logs.join("\n")).toContain("no powershell");
    broken.exited(1);
    await broken.idle();
  });
});

describe("the orphan's tree (§57.17)", () => {
  it("walks only children created after their parent; a mismatch skips that whole subtree", () => {
    const rows = [
      row(10, 4, 5),
      row(20, 10, 6), // a child
      row(21, 10, 3), // claims 10 as parent but is older: a reused parent pid — never ours
      row(31, 21, 8), // below the impostor: skipped with it
      row(30, 20, 7),
      row(40, 30, 7), // the same time as its parent: not after — skipped
      row(50, 1, 1),
    ];
    expect(orphanKillOrder(rows, { pid: 10, created: at(5) }).map((t) => t.pid)).toEqual([30, 20, 10]);
    expect(orphanKillOrder(rows, { pid: 10, created: at(5) })[0]).toEqual({ pid: 30, created: at(7) }); // with what to check again
  });

  it("nothing when the root is gone or its creation time differs; a format that differs is no match", () => {
    const rows = [row(10, 4, 5), row(20, 10, 6)];
    expect(orphanKillOrder(rows, { pid: 10, created: at(4) })).toEqual([]);
    expect(orphanKillOrder(rows, { pid: 11, created: at(5) })).toEqual([]);
    expect(orphanKillOrder([row(10, 4, 5), { pid: 20, ppid: 10, created: "2026-12-01T10:00:06Z" }], { pid: 10, created: at(5) }).map((t) => t.pid)).toEqual([10]);
  });

  it("a cycle or a self-parent never loops", () => {
    const rows = [row(10, 20, 5), row(20, 10, 6), { pid: 30, ppid: 30, created: at(7) }];
    expect(orphanKillOrder(rows, { pid: 10, created: at(5) }).map((t) => t.pid)).toEqual([20, 10]);
    expect(orphanKillOrder(rows, { pid: 30, created: at(7) }).map((t) => t.pid)).toEqual([30]);
  });
});

describe("PowerShell's output (§57.17)", () => {
  const out = `10 4 ${at(5)}\r\n\r\nwarning text\n 20  10  ${at(6)} \n`;

  it("parses `<pid> <ppid> <created>` lines", () => {
    expect(parseProcessRows(out)).toEqual([row(10, 4, 5), row(20, 10, 6)]);
  });

  it("keeps the rows on a non-zero exit code (part of the query failed); none when it never ran, timed out or was killed", () => {
    expect(listerOutput(null, out)).toHaveLength(2);
    expect(listerOutput({ code: 1 }, out)).toHaveLength(2);
    expect(listerOutput({ code: 1, killed: true }, out)).toEqual([]);
    expect(listerOutput({ killed: true, signal: "SIGTERM" }, out)).toEqual([]);
    expect(listerOutput({ code: null, signal: "SIGKILL" }, out)).toEqual([]);
    expect(listerOutput({ code: "ENOENT" }, out)).toEqual([]);
  });
});

describe("the one terminate run (§57.17)", () => {
  it("lists the pids and times in order, single-quoted, re-reads each and terminates only an exact match; exit 0", () => {
    const script = terminateScript([{ pid: 30, created: at(7) }, { pid: 10, created: at(5) }])!;
    expect(script).toContain(`$ids=@(30,10); $ts=@('${at(7)}','${at(5)}');`);
    expect(script).toContain("Get-CimInstance Win32_Process -Filter ('ProcessId=' + $ids[$i])");
    expect(script).toContain("$p.CreationDate.ToUniversalTime().ToString('o')");
    expect(script).toContain("if ($p -and $c -eq $ts[$i]) { $r = Invoke-CimMethod -InputObject $p -MethodName Terminate;");
    expect(script.trimEnd().endsWith("exit 0")).toBe(true);
    expect(script).not.toContain('"');
    expect(terminateScript([{ pid: 7, created: at(1) }])).toContain("$ids=@(7);");
  });

  it("rejects anything but digits for pids and timestamp characters for times — nothing runs", () => {
    expect(terminateScript([])).toBeNull();
    for (const bad of [
      { pid: 0, created: at(1) },
      { pid: -3, created: at(1) },
      { pid: 1.5, created: at(1) },
      { pid: 7, created: "" },
      { pid: 7, created: "2026-12-01T10:00:00Z'; Stop-Computer; '" },
      { pid: 7, created: "2026-12-01 10:00:00Z" },
      { pid: 7, created: "$(calc)" },
      { pid: 7, created: "+09:00" },
    ]) {
      expect(terminateScript([{ pid: 1, created: at(1) }, bad])).toBeNull();
    }
  });

  it("reads what it did: killed only with return value 0; not_run when it never started, unfinished on a timeout or signal", () => {
    const out = "30 killed 0\r\n20 skipped\n10 killed 2\nnoise\n";
    expect(terminateOutput(null, out)).toEqual({ killed: [30], skipped: [20, 10] });
    expect(terminateOutput({ code: 1 }, out)).toEqual({ killed: [30], skipped: [20, 10] });
    expect(terminateOutput({ code: "ENOENT" }, out)).toBe("not_run");
    expect(terminateOutput({ code: 1, killed: true }, out)).toBe("unfinished");
    expect(terminateOutput({ code: null, signal: "SIGTERM" }, out)).toBe("unfinished");
  });
});
