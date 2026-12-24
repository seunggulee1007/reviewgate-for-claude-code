import { readFileSync } from "node:fs";
import { join } from "node:path";
import { write } from "./repo.js";

/**
 * A fake ESLint: `var` → an error of rule `no-var` over the word, `debugger` → a warning without an end, `@@` → a fatal
 * parse error; `IGNORED` → ESLint's ignored-file warning; `CRASH` → exit 2 with ESLint's words; `SLEEP` → never ends; `ORPHAN` → leaves a process holding its stdout for 5 s.
 * Writes what it was given (arguments, cwd, the env it read, the text) and its pid to `<cwd>/.lint-log.json` when asked (`LOG`).
 */
export const FAKE_ESLINT = `
const fs = require("fs");
const args = process.argv.slice(2);
let text = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (text += c));
process.stdin.on("end", () => {
  const file = args[args.indexOf("--stdin-filename") + 1];
  if (text.includes("LOG")) fs.writeFileSync(".lint-log.json", JSON.stringify({ args, cwd: process.cwd(), flat: process.env.ESLINT_USE_FLAT_CONFIG, text, pid: process.pid }));
  if (text.includes("SLEEP")) { setInterval(() => {}, 1000); return; }
  if (text.includes("ORPHAN")) { // a process of its own (a plugin's daemon) keeps stdout open for 5 s
    require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { cwd: require("os").tmpdir(), detached: true, stdio: ["ignore", 1, 2] }).unref();
  }
  if (text.includes("CRASH")) {
    process.stderr.write("\\nOops! Something went wrong! :(\\n\\nESLint: 9.9.0\\n\\nTypeError: Key \\"rules\\": bad rule\\n    at validate (config.js:1:1)\\n");
    process.exit(2);
  }
  const messages = [];
  if (text.includes("IGNORED")) messages.push({ ruleId: null, severity: 1, message: 'File ignored because of a matching ignore pattern. Use "--no-ignore" to override.', nodeType: null });
  text.split("\\n").forEach((l, i) => {
    const v = l.indexOf("var ");
    if (v >= 0) messages.push({ ruleId: "no-var", severity: 2, message: "Unexpected var, use let or const instead.", line: i + 1, column: v + 1, endLine: i + 1, endColumn: v + 4 });
    const d = l.indexOf("debugger");
    if (d >= 0) messages.push({ ruleId: "no-debugger", severity: 1, message: "Unexpected 'debugger' statement.", line: i + 1, column: d + 1 });
    const p = l.indexOf("@@");
    if (p >= 0) messages.push({ ruleId: null, fatal: true, severity: 2, message: "Parsing error: Unexpected character '@'", line: i + 1, column: p + 1 });
  });
  process.stdout.write(JSON.stringify([{ filePath: file, messages, errorCount: messages.filter((m) => m.severity === 2).length }]));
  process.exit(messages.some((m) => m.severity === 2) ? 1 : 0);
});
`;

/** A project with an ESLint config and the fake ESLint installed (unless `installed` is false). */
export function eslintProject(dir: string, opts: { config?: string; installed?: boolean } = {}): void {
  write(dir, opts.config ?? "eslint.config.mjs", "export default [];\n");
  if (opts.installed === false) return;
  write(dir, "node_modules/eslint/package.json", JSON.stringify({ name: "eslint", version: "9.9.0", bin: { eslint: "./bin/eslint.js" } }));
  write(dir, "node_modules/eslint/bin/eslint.js", FAKE_ESLINT);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * The pid of the fake ESLint that logged (`LOG`) in `dir`, once it has (≤ `ms`): a run that is surely running. Its
 * process gone again (`untilGone`) before the test's folder is removed: Windows refuses to remove a folder a live
 * process has as its working directory (EPERM).
 */
export async function loggedPid(dir: string, ms = 10_000): Promise<number> {
  const log = join(dir, ".lint-log.json");
  const end = Date.now() + ms;
  for (;;) {
    // writeFileSync truncates the file before it writes: a read in between sees it empty or partial (seen on Windows CI).
    let pid: unknown;
    try {
      pid = (JSON.parse(readFileSync(log, "utf8")) as { pid?: unknown }).pid;
    } catch {
      // not there or not written whole yet
    }
    if (typeof pid === "number") return pid;
    if (Date.now() > end) throw new Error("timed out waiting for the fake ESLint to start");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Waits (≤ `ms`) until the process `pid` has exited: a killed run really ended. */
export async function untilGone(pid: number, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() > end) throw new Error(`process ${pid} is still running`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
