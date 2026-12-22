// MARK: lint — docs/PROTOCOL.md §85.9: the project's own ESLint with the project's own config, on the text of a
// `file_diagnostics` request — after a consent per project root, one run at a time, each path after a pause in its
// requests, killed after a timeout; its JSON read into diagnostics (`source: "eslint"`).
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { BuildConsent } from "../buildcheck/check.js";
import { CommandRefused } from "../errors.js";
import { DiagnosticsQueue } from "../lsp/diagnostics.js";
import { DIAGNOSTIC_MESSAGE_MAX, DIAGNOSTICS_MAX, LSP_FILE_MAX_BYTES, type LspDiagnosticsAnswer } from "../lsp/service.js";
import type { Diagnostic, DiagnosticsEvent, LintState } from "../protocol.js";

/** §85.9: a path is linted once no request for it came for this long (ESLint starts cold each time: longer than §85.1's 300 ms). */
export const LINT_DEBOUNCE_MS = 600;
/** §85.9: a run that has not ended after this long is killed (`timeout`). */
export const LINT_TIMEOUT_MS = 30_000;
/** §85.9: the engine-owned record of the roots whose ESLint the user allowed (`<data dir>/lint-check.json`). */
export const LINT_CONSENT_FILE = "lint-check.json";
/**
 * §85.9: a run ends at most this long after ESLint exited (a process a plugin left behind may hold its output open) or
 * after it was killed (a kill that did not take): one run at a time, but never stuck.
 */
export const LINT_GRACE_MS = 2_000;
/** ESLint's JSON for one file (the report repeats the source text): more is read as a failure. */
const OUTPUT_MAX = 16 * 1024 * 1024;
const STDERR_KEEP = 16 * 1024;
/** §85.9: `error` of a `failed` answer. */
const ERROR_MAX = 1_000;

/** ESLint's own order of lookup (flat config first; a flat config wins over a legacy one, as ESLint 9 does). */
export const FLAT_CONFIGS = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts"];
export const LEGACY_CONFIGS = [".eslintrc.js", ".eslintrc.cjs", ".eslintrc.yaml", ".eslintrc.yml", ".eslintrc.json", ".eslintrc"];

/**
 * What runs for a root: its config, and `node_modules/eslint`'s bin script (null: not installed). `ts` / `vue`: it lints
 * TypeScript / Vue files — a flat config always (a file no config object covers comes back ignored), a legacy one only
 * when its text names a TypeScript / Vue parser or config: without one ESLint parses them as JavaScript, a "Parsing
 * error" per file.
 */
export type EslintPlan = { config: string; flat: boolean; ts: boolean; vue: boolean; bin: string | null; version: string | null; unavailable?: string };

const TS_FILE = /\.(?:ts|tsx|mts|cts)$/;
const VUE_FILE = /\.vue$/;
/** A legacy config's text read for the parsers it names (a larger one is not read: TypeScript and Vue left out). */
const LEGACY_TEXT_MAX = 1024 * 1024;

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const readJson = (p: string): Record<string, unknown> | null => {
  try {
    const o: unknown = JSON.parse(readFileSync(p, "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const readText = (p: string): string => {
  try {
    return statSync(p).size <= LEGACY_TEXT_MAX ? readFileSync(p, "utf8") : "";
  } catch {
    return "";
  }
};

/** §85.9: `plan` lints `rel` (JavaScript always; TypeScript / Vue as `ts` / `vue` say). */
export function eslintCovers(plan: Pick<EslintPlan, "ts" | "vue">, rel: string): boolean {
  return TS_FILE.test(rel) ? plan.ts : VUE_FILE.test(rel) ? plan.vue : true;
}

/**
 * §85.9: the ESLint of `root` — a config at the root (a flat `eslint.config.*`, else a legacy `.eslintrc*`, else
 * `package.json`'s `eslintConfig`) and `node_modules/eslint` at the root (its `package.json`'s `bin`). Null without a
 * config: ESLint never runs with a default one. `unavailable` when the config is there but ESLint is not installed.
 */
export function detectEslint(root: string): EslintPlan | null {
  const flat = FLAT_CONFIGS.find((f) => isFile(join(root, f)));
  const legacy = flat ? undefined : LEGACY_CONFIGS.find((f) => isFile(join(root, f)));
  const inPackage = () => {
    const c = readJson(join(root, "package.json"))?.eslintConfig;
    return c && typeof c === "object" && !Array.isArray(c) ? "package.json" : undefined;
  };
  const config = flat ?? legacy ?? inPackage();
  if (!config) return null;
  const text = flat ? "" : legacy ? readText(join(root, legacy)) : JSON.stringify(readJson(join(root, "package.json"))?.eslintConfig ?? null);
  const plan = { config, flat: flat !== undefined, ts: flat !== undefined || /typescript/i.test(text), vue: flat !== undefined || /vue/i.test(text) };
  const pkgDir = join(root, "node_modules", "eslint");
  const pkg = readJson(join(pkgDir, "package.json"));
  if (!pkg) return { ...plan, bin: null, version: null, unavailable: "ESLint is not installed in the project (node_modules/eslint) — install the project's dependencies first" };
  const version = typeof pkg.version === "string" ? pkg.version.slice(0, 40) : null;
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin && typeof pkg.bin === "object" ? (pkg.bin as Record<string, unknown>).eslint : undefined;
  const bin = typeof rel === "string" ? resolve(pkgDir, rel) : null;
  if (!bin || !bin.startsWith(pkgDir + sep) || !isFile(bin)) return { ...plan, bin: null, version, unavailable: "node_modules/eslint has no eslint program (its package.json's bin)" };
  return { ...plan, bin, version };
}

type EslintMessage = { ruleId?: unknown; severity?: unknown; message?: unknown; line?: unknown; column?: unknown; endLine?: unknown; endColumn?: unknown; fatal?: unknown };

const position = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null);

type EslintResult = { messages: EslintMessage[] };

const resultsOf = (json: string): EslintResult[] | null => {
  try {
    const o: unknown = JSON.parse(json);
    return Array.isArray(o) && o.every((r) => r && typeof r === "object" && Array.isArray((r as { messages?: unknown }).messages)) ? (o as EslintResult[]) : null;
  } catch {
    return null;
  }
};

/**
 * §85.9: ESLint's `--format json` → the wire's diagnostics: errors (severity 2, a fatal parse error among them) then
 * warnings, each in line order, ≤ 200; "File ignored because …" left out; null when it is not ESLint's JSON. A plugin
 * that logs to stdout puts lines around it: then the last line that is ESLint's JSON (the formatter writes one line).
 */
export function parseEslintJson(stdout: string): { diagnostics: Diagnostic[]; truncated: boolean } | null {
  let results = resultsOf(stdout);
  if (!results) {
    for (const line of stdout.split(/\r?\n/).reverse()) {
      const found = line.trimStart().startsWith("[") ? resultsOf(line) : null;
      if (found && found.length > 0) {
        results = found;
        break;
      }
    }
  }
  if (!results) return null;
  const all: Diagnostic[] = [];
  for (const r of results) {
    for (const m of r.messages) {
      if (!m || typeof m !== "object" || typeof m.message !== "string") continue;
      const fatal = m.fatal === true;
      if (m.ruleId == null && !fatal && /^File ignored\b/.test(m.message)) continue; // an ignored file: no marks
      const severity = fatal || m.severity === 2 ? "error" : m.severity === 1 ? "warning" : null;
      if (!severity) continue;
      const line = position(m.line) ?? 1;
      const column = position(m.column) ?? 1;
      let endLine = position(m.endLine) ?? line;
      let endColumn = position(m.endLine) !== null ? position(m.endColumn) ?? column : column;
      if (endLine < line || (endLine === line && endColumn < column)) [endLine, endColumn] = [line, column];
      const text = m.message.trim();
      all.push({
        line, column, endLine, endColumn, severity,
        message: text.length > DIAGNOSTIC_MESSAGE_MAX ? `${text.slice(0, DIAGNOSTIC_MESSAGE_MAX - 1)}…` : text,
        ...(typeof m.ruleId === "string" && m.ruleId ? { code: m.ruleId.slice(0, 200) } : {}), source: "eslint",
      });
    }
  }
  all.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) || a.line - b.line || a.column - b.column);
  return { diagnostics: all.slice(0, DIAGNOSTICS_MAX), truncated: all.length > DIAGNOSTICS_MAX };
}

/** §85.9: what ESLint said when it failed (exit 2): its words without colours, the "Oops" header or a stack, ≤ 1 000 characters. */
export function eslintError(stderr: string, stdout: string): string {
  const clean = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "" && !/^\s+at /.test(l) && !/^Oops! Something went wrong/.test(l));
  const lines = clean(stderr);
  const text = (lines.length > 0 ? lines : clean(stdout)).join("\n");
  return text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX - 1)}…` : text || "ESLint failed";
}

// ---------------------------------------------------------------- the runs

export type LintDeps = {
  /** The open project's root, null without one. */
  root: () => string | null;
  /** ESLint's environment (the login shell's PATH, as the build check). */
  env: () => Record<string, string | undefined>;
  killTree: (pid: number) => Promise<void>;
  isWindows: boolean;
  dataDir: string;
  /** A `diagnostics` event (`source: "eslint"`). */
  emit: (ev: DiagnosticsEvent) => void;
  /** `state.lint` changed. */
  onChange: () => void;
  log?: (level: "info" | "warn", msg: string) => void;
  /** Node (default `process.execPath`: the engine's own Node; Electron's binary with `ELECTRON_RUN_AS_NODE=1`). */
  execPath?: string;
  debounceMs?: number;
  timeoutMs?: number;
  graceMs?: number;
};

export class Lint {
  private readonly consent: BuildConsent;
  /** The detected ESLint per root (null: no config). */
  private readonly plans = new Map<string, EslintPlan | null>();
  /** Roots looked at again on their next use (`invalidate`). */
  private readonly stale = new Set<string>();
  private readonly queue: DiagnosticsQueue;
  /** The running ESLint's kill (one at a time). */
  private stopRun: (() => void) | null = null;

  constructor(private readonly deps: LintDeps) {
    this.consent = new BuildConsent(deps.dataDir, LINT_CONSENT_FILE);
    this.queue = new DiagnosticsQueue({
      source: "eslint", check: (rel, text) => this.check(rel, text), emit: deps.emit,
      debounceMs: deps.debounceMs ?? LINT_DEBOUNCE_MS,
    });
  }

  private planFor(root: string): EslintPlan | null {
    if (!this.plans.has(root) || this.stale.has(root)) {
      this.plans.set(root, detectEslint(root));
      this.stale.delete(root);
    }
    return this.plans.get(root) ?? null;
  }

  /** `state.lint` for `root` (absent: no ESLint config at the root). */
  stateFor(root: string): LintState | undefined {
    const plan = this.planFor(root);
    if (!plan) return undefined;
    return {
      config: plan.config, ...(plan.version ? { version: plan.version } : {}), allowed: this.consent.allowed(root),
      ...(plan.ts ? { ts: true as const } : {}), ...(plan.vue ? { vue: true as const } : {}),
      ...(plan.unavailable ? { unavailable: plan.unavailable } : {}),
    };
  }

  /** The project's files changed (a refresh, a save, a turn): its ESLint is looked for again on next use. */
  invalidate(): void {
    for (const root of this.plans.keys()) this.stale.add(root);
  }

  /** `file_diagnostics` runs ESLint for `root` (and `rel`, when given): it has a config and ESLint, the user allowed it. */
  active(root: string, rel?: string): boolean {
    const plan = this.planFor(root);
    return plan !== null && !plan.unavailable && this.consent.allowed(root) && (rel === undefined || eslintCovers(plan, rel));
  }

  /** Queues a lint of `rel` (`text`: the editor's, null: the disk's); `path` as the client sent it. */
  request(rel: string, path: string, version: string, text: string | null): void {
    this.queue.request(rel, path, version, text);
  }

  /** `lint_consent`: remembered (or forgotten) for the open project's root; a revoke drops what was asked and kills a run. */
  setConsent(allow: boolean): void {
    const root = this.deps.root();
    if (!root) throw new CommandRefused("no_project");
    if (!allow) this.drop(); // first: a revoke stops ESLint even when its file cannot be written
    try {
      this.consent.set(root, allow, new Date().toISOString());
    } catch (e) {
      throw new CommandRefused(`lint_consent_failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.deps.onChange();
    }
  }

  /** The project closes or switches, the engine stops: nothing asked is answered, a run is killed. */
  reset(): void {
    this.drop();
    this.plans.clear();
    this.stale.clear();
  }

  private drop(): void {
    this.queue.clear();
    this.stopRun?.();
  }

  private async check(rel: string, text: string | null): Promise<LspDiagnosticsAnswer> {
    const root = this.deps.root();
    if (!root) return { status: "failed", error: "no project" };
    const plan = this.planFor(root);
    if (!plan?.bin || plan.unavailable) return { status: "unavailable", error: plan?.unavailable ?? "the project has no ESLint config" };
    if (!this.consent.allowed(root)) return { status: "unavailable", error: "the project's ESLint is not allowed to run" };
    const abs = join(root, rel);
    const content = text ?? (await readFile(abs, "utf8").catch(() => null));
    if (content === null) return { status: "failed", error: "the file could not be read" };
    if (content.length > LSP_FILE_MAX_BYTES) return { status: "failed", error: "the file is larger than 4 MB" }; // as tsserver's (§85.1)
    // The read took a while: a revoke, a switch or a removed ESLint meanwhile starts nothing.
    if (this.deps.root() !== root) return { status: "failed", error: "no project" };
    if (!this.consent.allowed(root)) return { status: "unavailable", error: "the project's ESLint is not allowed to run" };
    const now = this.planFor(root);
    if (!now?.bin || now.unavailable) return { status: "unavailable", error: now?.unavailable ?? "the project has no ESLint config" };
    return this.run(root, now, now.bin, abs, content);
  }

  /** One ESLint process: the text on stdin, `--stdin-filename` the file's absolute path, `--format json`. */
  private run(root: string, plan: EslintPlan, bin: string, abs: string, content: string): Promise<LspDiagnosticsAnswer> {
    return new Promise((done) => {
      const env: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(this.deps.env())) if (v !== undefined) env[k] = v;
      env.ELECTRON_RUN_AS_NODE = "1";
      // The config the project has: ESLint 9 reads a legacy one only so; a flat one is found by itself (8.23 and later: eslint.config.js; .mjs / .cjs from 8.57).
      if (plan.flat) delete env.ESLINT_USE_FLAT_CONFIG;
      else env.ESLINT_USE_FLAT_CONFIG = "false";
      let child: ChildProcess | undefined;
      let stdout = "";
      let stderr = "";
      let ended: "timeout" | "killed" | "too_large" | null = null;
      let late: ReturnType<typeof setTimeout> | null = null;
      let exited = false;
      let settled = false;
      const settle = (answer: LspDiagnosticsAnswer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (late) clearTimeout(late);
        if (this.stopRun === kill) this.stopRun = null; // never a kill of an ended run's pid (it may be reused)
        if (answer.status !== "ok") this.deps.log?.("warn", `eslint ${abs}: ${answer.status}${answer.error ? ` — ${answer.error.split("\n")[0]}` : ""}`);
        done(answer);
      };
      const stop = (why: "timeout" | "killed" | "too_large") => {
        if (exited || ended || settled) return; // exited: its answer is on its way (the grace), never a timeout
        ended = why;
        const pid = child?.pid;
        if (pid !== undefined) {
          if (!this.deps.isWindows) {
            try {
              process.kill(-pid, "SIGKILL"); // its process group (detached): what a plugin started too
            } catch {
              // gone already
            }
          }
          void this.deps.killTree(pid).catch(() => undefined);
        }
        endLate();
      };
      // Ends the run a grace period from now unless it ended by then (its output closed).
      const endLate = (code?: number | null) => {
        if (late) return;
        late = setTimeout(() => settle(answerOf(code)), this.deps.graceMs ?? LINT_GRACE_MS);
        late.unref?.();
      };
      const kill = () => stop("killed");
      const answerOf = (code?: number | null): LspDiagnosticsAnswer => {
        if (ended === "timeout") return { status: "timeout" };
        if (ended === "too_large") return { status: "failed", error: "ESLint's output was too large" };
        if (ended === "killed") return { status: "failed", error: "stopped" };
        if (code === 0 || code === 1) {
          const read = parseEslintJson(stdout);
          if (read) return { status: "ok", diagnostics: read.diagnostics, truncated: read.truncated };
        }
        return { status: "failed", error: eslintError(stderr, code === 0 || code === 1 ? "" : stdout) };
      };
      const timer = setTimeout(() => stop("timeout"), this.deps.timeoutMs ?? LINT_TIMEOUT_MS);
      timer.unref?.();
      try {
        child = spawn(this.deps.execPath ?? process.execPath, [bin, "--stdin", "--stdin-filename", abs, "--format", "json"], {
          cwd: root, env, detached: !this.deps.isWindows, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        settle({ status: "failed", error: e instanceof Error ? e.message : String(e) });
        return;
      }
      this.stopRun = kill;
      const proc = child;
      proc.stdout?.setEncoding("utf8");
      proc.stderr?.setEncoding("utf8");
      proc.stdout?.on("data", (chunk: string) => {
        stdout += chunk;
        if (stdout.length > OUTPUT_MAX) stop("too_large");
      });
      proc.stderr?.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-STDERR_KEEP);
      });
      proc.stdin?.on("error", () => undefined); // ESLint that ended before reading it all (a config error)
      proc.stdin?.end(content);
      proc.on("error", (e) => {
        if (proc.pid === undefined) settle({ status: "failed", error: e.message }); // never started: no `close` follows
      });
      proc.on("exit", (code) => {
        exited = true;
        endLate(code);
      }); // `close` waits for the output, which a process left behind may hold
      proc.on("close", (code) => settle(answerOf(code)));
    });
  }
}
