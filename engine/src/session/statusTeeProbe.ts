/**
 * docs/PROTOCOL.md §57.13 on Windows: before the PowerShell statusLine tee goes into a spawn, the engine checks once that
 * this machine's PowerShell runs it — the same word and flags, FullLanguage (not Constrained Language Mode: AppLocker /
 * WDAC), every .NET type the tee touches, `-EncodedCommand` not blocked, stdin read as bytes, a child's stdin
 * without a byte order mark. A PowerShell that cannot
 * (missing, ≤ 4 without `::new`, a policy, an EDR) would leave the user's status line blank, so then the tee is left out.
 */
import { spawn } from "node:child_process";
import { psEncodedCommand, WINDOWS_TEE_FLAGS, WINDOWS_TEE_NO_BOM } from "./terminalSpec.js";

/** How long the probe may take (a cold PowerShell start on a slow machine included). */
export const STATUS_TEE_PROBE_TIMEOUT_MS = 5000;

/** The bytes sent on the probe's stdin (a non-ASCII path in them, as a status JSON's `cwd` may hold). */
export const STATUS_TEE_PROBE_INPUT = Buffer.from(JSON.stringify({ cwd: "C:\\Users\\dev\\작업 폴더 é" }), "utf8");

/** What it prints when all is well: the stdin bytes it read, base64 (no console code page in the way). */
const OK_PREFIX = "rg-probe:";

/** The probe's script: the tee's own steps, nothing connected, nothing started. */
export const STATUS_TEE_PROBE_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$l=[string]$ExecutionContext.SessionState.LanguageMode;if($l -ne 'FullLanguage'){[Console]::Out.Write('rg-lang:'+$l);exit 3}",
  "$i=[Console]::OpenStandardInput();$m=[IO.MemoryStream]::new();$i.CopyTo($m);$b=$m.ToArray()",
  // Not in a try here: an encoding PowerShell will not take fails the probe (the tee goes on with the mark instead).
  WINDOWS_TEE_NO_BOM,
  "$p=[Diagnostics.ProcessStartInfo]::new('rg-probe','');$p.UseShellExecute=$false;$p.RedirectStandardInput=$true;$null=[Diagnostics.Process]",
  "$r=[Net.WebRequest]::Create('http://127.0.0.1:9/status');$r.Proxy=$null;$r.Timeout=300;$r.ReadWriteTimeout=300;$null=$r.ServicePoint",
  `[Console]::Out.Write('${OK_PREFIX}'+[Convert]::ToBase64String($b));exit 0`,
].join("\n");

export type ProbeRun = { code: number | null; stdout: string; error?: string; timedOut?: boolean };
/** Runs `file args` with `input` on stdin, no window, killed after `timeoutMs`. */
export type ProbeSpawner = (file: string, args: string[], input: Buffer, env: Record<string, string | undefined>, timeoutMs: number) => Promise<ProbeRun>;

export const spawnProbe: ProbeSpawner = (file, args, input, env, timeoutMs) =>
  new Promise((resolve) => {
    let done = false;
    let stdout = "";
    const finish = (r: Omit<ProbeRun, "stdout">): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...r, stdout });
    };
    const timer = setTimeout(() => {
      finish({ code: null, timedOut: true });
      child?.kill();
    }, timeoutMs);
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn(file, args, { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    } catch (e) {
      finish({ code: null, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    child.stdout!.setEncoding("utf8").on("data", (d: string) => {
      if (stdout.length < 4096) stdout += d;
    });
    child.on("error", (e) => finish({ code: null, error: e.message }));
    child.on("close", (code) => finish({ code }));
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(input);
  });

/** Why a probe run says the tee would not work here, or null when it would. */
export function probeVerdict(r: ProbeRun, timeoutMs: number = STATUS_TEE_PROBE_TIMEOUT_MS): string | null {
  if (r.error !== undefined) return `PowerShell could not start (${r.error})`;
  if (r.timedOut) return `PowerShell did not answer within ${timeoutMs / 1000} s`;
  const out = r.stdout.trim();
  if (out.startsWith("rg-lang:")) return `PowerShell runs in ${out.slice("rg-lang:".length)} (an AppLocker / WDAC policy), not FullLanguage`;
  if (r.code !== 0) return `PowerShell exited ${r.code} (a policy, an older PowerShell or a blocked -EncodedCommand)`;
  if (out.startsWith(OK_PREFIX + "77u/")) return "PowerShell put a byte order mark before the status input";
  if (out !== OK_PREFIX + STATUS_TEE_PROBE_INPUT.toString("base64")) return "PowerShell did not read the status input back as sent";
  return null;
}

/**
 * The probe's result for this engine process: a success is kept; a failure goes to the next spawn that asks (`run`), and
 * the spawn after that probes again. `start` (at hello) only begins one early; callers while one runs share it.
 */
export class StatusTeeProbe {
  private ok = false;
  private inflight: Promise<string | null> | null = null;
  /** A failure no spawn has been told yet. */
  private unclaimed: string | null = null;

  constructor(private readonly spawner: ProbeSpawner = spawnProbe, private readonly timeoutMs: number = STATUS_TEE_PROBE_TIMEOUT_MS) {}

  /** Begins a probe unless one passed, runs, or failed unseen. */
  start(powershell: string, env: Record<string, string | undefined>): void {
    if (!this.ok && !this.inflight && this.unclaimed === null) void this.launch(powershell, env);
  }

  /** Null when `powershell` runs the tee here, else why not. */
  async run(powershell: string, env: Record<string, string | undefined>): Promise<string | null> {
    if (this.ok) return null;
    if (!this.inflight && this.unclaimed !== null) {
      const why = this.unclaimed;
      this.unclaimed = null;
      return why;
    }
    const why = await (this.inflight ?? this.launch(powershell, env));
    this.unclaimed = null;
    return why;
  }

  private launch(powershell: string, env: Record<string, string | undefined>): Promise<string | null> {
    const args = [...WINDOWS_TEE_FLAGS, psEncodedCommand(STATUS_TEE_PROBE_SCRIPT)];
    const run = this.spawner(powershell, args, STATUS_TEE_PROBE_INPUT, env, this.timeoutMs)
      .then((r) => probeVerdict(r, this.timeoutMs), (e: unknown) => `PowerShell could not start (${e instanceof Error ? e.message : String(e)})`)
      .then((why) => {
        this.ok = why === null;
        this.inflight = null;
        this.unclaimed = why;
        return why;
      });
    this.inflight = run;
    return run;
  }
}

/** One probe per engine process (every window's engine shares it). */
export const processStatusTeeProbe = new StatusTeeProbe();
