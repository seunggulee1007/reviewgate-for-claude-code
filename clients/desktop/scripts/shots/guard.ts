/**
 * Imported first by the harness's main (scripts/shots/main.ts): this process starts no child process at all — no engine,
 * no `claude`, no git, no shell. Every `child_process` entry point throws, so a fixture gap can never fall through to a
 * real run. (Chromium's own helper processes are started by Electron, not through Node.)
 *
 * Flow mode (`SHOTS_FLOWS=1`, scripts/shots/flows.ts: the real engine on a throwaway repository) lets exactly two programs
 * through: `git` (the engine's own git work, in the fixture's folders) and the fake `claude` run.mjs wrote
 * (`SHOTS_FAKE_CLAUDE`, which only answers `--version`). Never a shell (`exec`, `shell: true`), never anything else — a
 * refusal throws and is listed in report.json (`refused`).
 */
import cp from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";

const refuse = (name: string) => () => {
  throw new Error(`shots: ${name} refused — the screenshot harness starts no process`);
};

/** Programs refused in flow mode, by name (report.json `refused`). */
export const refusedPrograms = new Set<string>();

const flows = process.env.SHOTS_FLOWS === "1";
const fakeClaude = process.env.SHOTS_FAKE_CLAUDE ?? "";

function allowed(file: unknown, options: unknown): boolean {
  if (typeof file !== "string") return false;
  if (options && typeof options === "object" && (options as { shell?: unknown }).shell) return false;
  if (fakeClaude && file === fakeClaude) return true;
  return basename(file) === "git" && (file === "git" || file.startsWith("/usr/bin/") || file.startsWith("/opt/homebrew/bin/") || file.startsWith("/usr/local/bin/"));
}

/** The options argument of `spawn(file, args?, options?)` / `execFile(file, args?, options?, cb?)`. */
const optionsOf = (args: unknown[]): unknown => (Array.isArray(args[1]) ? args[2] : args[1]);

for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const) {
  const original = cp[name] as unknown as (...a: unknown[]) => unknown;
  let value: (...a: unknown[]) => unknown = refuse(name);
  if (flows && name !== "exec" && name !== "execSync" && name !== "fork") {
    const checked = (...a: unknown[]) => {
      if (!allowed(a[0], optionsOf(a))) {
        refusedPrograms.add(String(a[0]));
        throw new Error(`shots: ${name} ${String(a[0])} refused — flow mode runs only git and the fake claude`);
      }
      return original(...a);
    };
    const custom = (original as unknown as Record<symbol, unknown>)[promisify.custom];
    if (typeof custom === "function") {
      Object.defineProperty(checked, promisify.custom, {
        value: (...a: unknown[]) => {
          if (!allowed(a[0], optionsOf(a))) {
            refusedPrograms.add(String(a[0]));
            return Promise.reject(new Error(`shots: ${name} ${String(a[0])} refused — flow mode runs only git and the fake claude`));
          }
          return (custom as (...x: unknown[]) => unknown)(...a);
        },
      });
    }
    value = checked;
  }
  Object.defineProperty(cp, name, { value, configurable: false, writable: false });
}
