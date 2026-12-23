import { describe, expect, it } from "vitest";
import {
  probeVerdict,
  spawnProbe,
  STATUS_TEE_PROBE_INPUT,
  STATUS_TEE_PROBE_SCRIPT,
  StatusTeeProbe,
  type ProbeRun,
  type ProbeSpawner,
} from "../src/session/statusTeeProbe.js";
import { psEncodedCommand, statusLineTeeCommandWindows, WINDOWS_TEE_FLAGS, WINDOWS_TEE_NO_BOM, windowsPowerShell } from "../src/session/terminalSpec.js";

// docs/PROTOCOL.md §57.13 on Windows: the Windows statusLine tee goes into a spawn only where a probe ran its very steps
// with the same PowerShell word and flags — a success kept for the process, a failure tried again by the next spawn.

const OK: ProbeRun = { code: 0, stdout: `rg-probe:${STATUS_TEE_PROBE_INPUT.toString("base64")}` };

function fake(runs: (ProbeRun | Error | "hang")[]): { spawner: ProbeSpawner; calls: { file: string; args: string[]; input: Buffer; timeoutMs: number }[] } {
  const calls: { file: string; args: string[]; input: Buffer; timeoutMs: number }[] = [];
  const spawner: ProbeSpawner = async (file, args, input, _env, timeoutMs) => {
    calls.push({ file, args, input, timeoutMs });
    const r = runs.shift() ?? OK;
    if (r instanceof Error) throw r;
    if (r === "hang") return { code: null, stdout: "", timedOut: true };
    return r;
  };
  return { spawner, calls };
}

describe("§57.13 the Windows tee's probe", () => {
  it("runs the tee's own steps with the tee's word and flags: FullLanguage, every type the tee touches, stdin as bytes", () => {
    const tee = Buffer.from(statusLineTeeCommandWindows({ statusUrl: "http://127.0.0.1:1/status", powershell: "powershell", userShell: { file: "x", args: [] } }).split(" ").at(-1)!, "base64").toString("utf16le");
    for (const step of ["[Console]::OpenStandardInput()", "[IO.MemoryStream]::new()", "[Diagnostics.ProcessStartInfo]::new(", "[Net.WebRequest]::Create(", "$r.Proxy=$null", "$r.ServicePoint", "[Diagnostics.Process]", WINDOWS_TEE_NO_BOM]) {
      expect(tee, step).toContain(step);
      expect(STATUS_TEE_PROBE_SCRIPT, step).toContain(step);
    }
    expect(STATUS_TEE_PROBE_SCRIPT).toContain("$ExecutionContext.SessionState.LanguageMode");
    expect(STATUS_TEE_PROBE_SCRIPT).not.toContain("GetResponse"); // nothing is connected
    expect(STATUS_TEE_PROBE_SCRIPT).not.toContain("::Start("); // nothing is started
    expect(STATUS_TEE_PROBE_INPUT.toString("utf8")).toMatch(/[^\x00-\x7f]/);
  });

  it("a success is kept: one spawn for every later caller; callers while it runs share it", async () => {
    const { spawner, calls } = fake([OK]);
    const probe = new StatusTeeProbe(spawner, 5000);
    const [a, b] = await Promise.all([probe.run("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", {}), probe.run("powershell", {})]);
    expect([a, b]).toEqual([null, null]);
    expect(await probe.run("powershell", {})).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ file: "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", args: [...WINDOWS_TEE_FLAGS, psEncodedCommand(STATUS_TEE_PROBE_SCRIPT)], timeoutMs: 5000 });
    expect(calls[0]!.input.equals(STATUS_TEE_PROBE_INPUT)).toBe(true);
  });

  it("a failure says why and is tried again by the next caller; a later success is kept", async () => {
    const { spawner, calls } = fake([{ code: 1, stdout: "" }, "hang", new Error("spawn powershell ENOENT"), OK]);
    const probe = new StatusTeeProbe(spawner, 5000);
    expect(await probe.run("powershell", {})).toMatch(/exited 1/);
    expect(await probe.run("powershell", {})).toBe("PowerShell did not answer within 5 s");
    expect(await probe.run("powershell", {})).toMatch(/could not start \(spawn powershell ENOENT\)/);
    expect(await probe.run("powershell", {})).toBeNull();
    expect(await probe.run("powershell", {})).toBeNull();
    expect(calls).toHaveLength(4);
  });

  it("a probe begun early (hello) answers the first spawn, failure included; the spawn after that probes again", async () => {
    const { spawner, calls } = fake([{ code: 1, stdout: "" }, OK]);
    const probe = new StatusTeeProbe(spawner, 5000);
    probe.start("powershell", {});
    probe.start("powershell", {}); // one at a time
    expect(await probe.run("powershell", {})).toMatch(/exited 1/);
    expect(calls).toHaveLength(1);
    expect(await probe.run("powershell", {})).toBeNull();
    probe.start("powershell", {}); // kept: nothing more
    expect(calls).toHaveLength(2);
  });

  it("the verdicts: Constrained Language Mode, an older PowerShell's parse error, stdin not read back, a spawn error", () => {
    expect(probeVerdict(OK)).toBeNull();
    expect(probeVerdict({ code: 3, stdout: "rg-lang:ConstrainedLanguage" })).toMatch(/ConstrainedLanguage .*not FullLanguage/);
    expect(probeVerdict({ code: 1, stdout: "" })).toMatch(/exited 1/);
    expect(probeVerdict({ code: 0, stdout: "rg-probe:" })).toBe("PowerShell did not read the status input back as sent");
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), STATUS_TEE_PROBE_INPUT]).toString("base64");
    expect(probeVerdict({ code: 0, stdout: `rg-probe:${bom}` })).toBe("PowerShell put a byte order mark before the status input");
    expect(probeVerdict({ code: 0, stdout: "" })).toBe("PowerShell did not read the status input back as sent");
    expect(probeVerdict({ code: null, stdout: "", error: "EPERM" })).toBe("PowerShell could not start (EPERM)");
    expect(probeVerdict({ code: null, stdout: "", timedOut: true })).toBe("PowerShell did not answer within 5 s");
  });

  it("the spawner: stdin in, stdout back, killed after its timeout, a missing program an error (node stands in for PowerShell)", async () => {
    const echo = await spawnProbe(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], STATUS_TEE_PROBE_INPUT, process.env, 10_000);
    expect(echo).toEqual({ code: 0, stdout: STATUS_TEE_PROBE_INPUT.toString("utf8") });
    const t0 = Date.now();
    const hung = await spawnProbe(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], Buffer.alloc(0), process.env, 300);
    expect(hung).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - t0).toBeLessThan(5000);
    const missing = await spawnProbe("rg-no-such-program-acme", [], Buffer.alloc(0), process.env, 5000);
    expect(missing.code).toBeNull();
    expect(missing.error).toMatch(/ENOENT/);
  });

  // Windows CI: this PowerShell runs the tee.
  it.skipIf(process.platform !== "win32")("passes on a stock Windows PowerShell", async () => {
    expect(await new StatusTeeProbe().run(windowsPowerShell(process.env), process.env)).toBeNull();
  }, 30_000);
});
