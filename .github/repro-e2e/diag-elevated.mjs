// Throwaway (never merged): the app's elevated installer start (src/main/updateInstall.ts installerCommand "elevated")
// spawned the app's way and in variants — does the PowerShell script run at all, and does the elevated program start?
// argv: <out dir> <program to start elevated>
import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join, win32 } from "node:path";

const [out, program] = process.argv.slice(2);
const log = (m) => {
  console.log(m);
  appendFileSync(join(out, "diag-elevated.txt"), m + "\n");
};
const psQuote = (s) => `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;
const ps = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

function command(marker, extraFirst = "") {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    extraFirst,
    `Set-Content -LiteralPath ${psQuote(marker)} -Value 'ran'`,
    `try { Start-Process -FilePath ${psQuote(program)} -ArgumentList ${["/allusers", "--updated"].map(psQuote).join(",")} -WorkingDirectory ${psQuote(win32.dirname(program))} -Verb RunAs } catch { Add-Content -LiteralPath ${psQuote(marker)} -Value ('caught: ' + $_); exit 1 }`,
    `Add-Content -LiteralPath ${psQuote(marker)} -Value 'started'`,
    "exit 0",
  ].filter(Boolean).join("\n");
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

async function variant(name, options) {
  const marker = join(out, `marker-${name}.txt`);
  rmSync(marker, { force: true });
  const t0 = Date.now();
  const child = spawn(ps, command(marker), options);
  let stdout = "", stderr = "";
  child.stdout?.on("data", (d) => (stdout += d));
  child.stderr?.on("data", (d) => (stderr += d));
  const code = await new Promise((r) => {
    child.once("exit", (c, sig) => r(`${c} ${sig ?? ""}`));
    child.once("error", (e) => r(`error ${e.message}`));
  });
  await new Promise((r) => setTimeout(r, 1500));
  log(`${name}: exit=${code} after ${Date.now() - t0} ms; marker=${existsSync(marker) ? JSON.stringify(require_(marker)) : "none"}; stdout=${JSON.stringify(stdout.slice(0, 400))} stderr=${JSON.stringify(stderr.slice(0, 800))}`);
}
import { readFileSync } from "node:fs";
const require_ = (p) => readFileSync(p, "utf8");

log(`node ${process.version} execPath=${process.execPath} program=${program}`);
await variant("app-way", { detached: true, stdio: "ignore", cwd: win32.dirname(program), windowsHide: true });
await variant("detached-pipe", { detached: true, stdio: ["ignore", "pipe", "pipe"], cwd: win32.dirname(program), windowsHide: true });
await variant("attached-ignore", { stdio: "ignore", cwd: win32.dirname(program), windowsHide: true });
await variant("attached-pipe", { stdio: ["ignore", "pipe", "pipe"], cwd: win32.dirname(program), windowsHide: true });
await variant("detached-shown", { detached: true, stdio: "ignore", cwd: win32.dirname(program), windowsHide: false });
writeFileSync(join(out, "diag-done"), "1");
