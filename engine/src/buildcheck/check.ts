// MARK: build-check — docs/PROTOCOL.md §85.3: the compile check of a Java / Kotlin project — its own Gradle wrapper or
// Maven, run on the user's request after a consent per project root, one run at a time, stopped after a timeout, a newer
// request or a project switch, its output read into diagnostics (§85.4).
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { CommandRefused } from "../errors.js";
import { samePath } from "../platform/paths.js";
import { cmdInvocation, isBatchFile } from "../platform/winShell.js";
import type { BuildCheckEvent, BuildCheckState, BuildCheckTool } from "../protocol.js";
import { groupByFile, outputTail, parseBuildOutput } from "./output.js";

/** §85.3: a check that has not ended after this long is stopped (`timeout`): a cold Gradle daemon plus a large project's configuration. */
export const BUILD_CHECK_TIMEOUT_MS = 180_000;
/** §85.3: the engine-owned record of the roots whose build the user allowed (`<data dir>/build-check.json`). */
export const BUILD_CHECK_CONSENT_FILE = "build-check.json";
/** §85.3: the output kept for reading (the rest only feeds the tail). */
const OUTPUT_KEEP = 2 * 1024 * 1024;
const TAIL_KEEP = 16 * 1024;
/** How long a stopped run is waited for before the next one starts. */
const STOP_WAIT_MS = 5_000;
/**
 * §85.3: a run ends at most this long after its process exited (a process it left behind — a daemon it started — may hold
 * the output open), or after it was killed (a kill that did not take): `running` always clears.
 */
export const BUILD_CHECK_GRACE_MS = 2_000;

export const GRADLE_ARGS = ["-q", "--offline", "--console=plain", "compileJava", "compileTestJava"];
export const MAVEN_ARGS = ["-q", "-o", "-B", "test-compile"];

/** What runs for a root: the program and its arguments (POSIX wrappers through `/bin/sh`), as the user would type it. */
export type BuildPlan = { tool: BuildCheckTool; program: string; args: string[]; command: string; unavailable?: string };

export type DetectOptions = {
  isWindows: boolean;
  env: Record<string, string | undefined>;
  /** `mvn` on the build's PATH (null: none). */
  which: (name: string) => Promise<string | null>;
  home?: string;
};

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** A wrapper's `.properties` (Java's format: `key=value`, `\:` escapes; comments skipped); null when unreadable. */
function readProperties(file: string): Record<string, string> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([^#!\s=:][^=:\s]*)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/\\(.)/g, "$1");
  }
  return out;
}

/** `…/gradle-8.5-bin.zip` → `gradle-8.5-bin.zip`, when it is a plain file name. */
function zipName(url: string | undefined): string | null {
  const base = url?.split(/[/?#]/).filter((p) => p !== "").at(-1) ?? "";
  return /^[\w.+-]+\.zip$/i.test(base) ? base : null;
}

/**
 * Gradle's own folder name for a distribution URL (`PathAssembler.getHash`): the MD5 of the URL without its user info,
 * as an unsigned number in base 36.
 */
export function gradleUrlHash(url: string): string {
  const safe = url.replace(/^([a-z][\w+.-]*:\/\/)[^/@]*@/i, "$1");
  return BigInt(`0x${createHash("md5").update(safe, "utf8").digest("hex")}`).toString(36);
}

/**
 * §85.3: the Gradle wrapper runs without a download only when its distribution is complete in the wrapper's store:
 * `<zipStoreBase>/<zipStorePath>/<name>/<hash of the URL>/<name>.zip.ok` (the marker Gradle writes after unpacking).
 */
function gradleDistributionReady(root: string, props: Record<string, string> | null, gradleHome: string): string | null {
  const url = props?.distributionUrl;
  const zip = zipName(url);
  if (!url || !zip) return "the Gradle wrapper's properties (gradle/wrapper/gradle-wrapper.properties) name no distribution";
  const base = props?.zipStoreBase === "PROJECT" ? root : gradleHome;
  const marker = join(base, props?.zipStorePath || "wrapper/dists", zip.replace(/\.zip$/i, ""), gradleUrlHash(url), `${zip}.ok`);
  return isFile(marker) ? null : `the Gradle wrapper has not downloaded ${zip.replace(/\.zip$/i, "")} yet — build the project once in a terminal`;
}

/**
 * §85.3: the Maven wrapper runs without a download only when its Maven is unpacked under `<dists>/<name>/<hash>/…/bin/mvn`
 * (`<name>` with `-bin`, or without it as the 3.3 script names it; the hash is the script's, so any hash folder counts) and,
 * unless it is `distributionType=only-script`, `.mvn/wrapper/maven-wrapper.jar` is there (else the script downloads it).
 */
function mavenDistributionReady(root: string, props: Record<string, string> | null, mavenHome: string, tool: string): string | null {
  const zip = zipName(props?.distributionUrl);
  if (!zip) return "the Maven wrapper's properties (.mvn/wrapper/maven-wrapper.properties) name no distribution";
  if (props?.distributionType !== "only-script" && !isFile(join(root, ".mvn", "wrapper", "maven-wrapper.jar"))) {
    return "the Maven wrapper's maven-wrapper.jar is not in the project yet — build the project once in a terminal";
  }
  const name = zip.replace(/\.zip$/i, "");
  const dists = join(mavenHome, "wrapper", "dists");
  const unpacked = (dir: string): boolean => {
    let hashes: string[];
    try {
      hashes = readdirSync(dir);
    } catch {
      return false;
    }
    return hashes.some((h) => {
      if (isFile(join(dir, h, "bin", tool))) return true;
      try {
        return readdirSync(join(dir, h)).some((n) => isFile(join(dir, h, n, "bin", tool)));
      } catch {
        return false;
      }
    });
  };
  return unpacked(join(dists, name)) || unpacked(join(dists, name.replace(/-bin$/, ""))) ? null : `the Maven wrapper has not downloaded ${name} yet — build the project once in a terminal`;
}

/**
 * §85.3: the build of `root` — the Gradle wrapper when there is a Gradle build, else Maven (its wrapper, else `mvn` on
 * PATH) for a `pom.xml`; null without either build file. `unavailable` when it cannot run without installing something.
 */
export async function detectBuild(root: string, o: DetectOptions): Promise<BuildPlan | null> {
  const home = o.home ?? homedir();
  const at = (rel: string) => join(root, rel);
  const plan = (tool: BuildCheckTool, wrapper: string | null, args: string[], shown: string): BuildPlan => {
    if (!wrapper) return { tool, program: "", args, command: `${shown} ${args.join(" ")}` };
    return o.isWindows ? { tool, program: wrapper, args, command: `${shown} ${args.join(" ")}` } : { tool, program: "/bin/sh", args: [wrapper, ...args], command: `${shown} ${args.join(" ")}` };
  };
  if (["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].some((f) => isFile(at(f)))) {
    const name = o.isWindows ? "gradlew.bat" : "gradlew";
    const shown = o.isWindows ? "gradlew.bat" : "./gradlew";
    if (!isFile(at(name))) return { ...plan("gradle", null, GRADLE_ARGS, shown), unavailable: `the project has no Gradle wrapper (${name})` };
    const why = gradleDistributionReady(root, readProperties(at("gradle/wrapper/gradle-wrapper.properties")), o.env.GRADLE_USER_HOME || join(home, ".gradle"));
    return { ...plan("gradle", at(name), GRADLE_ARGS, shown), ...(why ? { unavailable: why } : {}) };
  }
  if (isFile(at("pom.xml"))) {
    const name = o.isWindows ? "mvnw.cmd" : "mvnw";
    if (isFile(at(name))) {
      const shown = o.isWindows ? "mvnw.cmd" : "./mvnw";
      const why = mavenDistributionReady(root, readProperties(at(".mvn/wrapper/maven-wrapper.properties")), o.env.MAVEN_USER_HOME || join(home, ".m2"), o.isWindows ? "mvn.cmd" : "mvn");
      return { ...plan("maven", at(name), MAVEN_ARGS, shown), ...(why ? { unavailable: why } : {}) };
    }
    const mvn = await o.which("mvn").catch(() => null);
    if (!mvn) return { ...plan("maven", null, MAVEN_ARGS, "mvn"), unavailable: "the project has no Maven wrapper (mvnw) and mvn is not on PATH" };
    return { tool: "maven", program: mvn, args: MAVEN_ARGS, command: `mvn ${MAVEN_ARGS.join(" ")}` };
  }
  return null;
}

/**
 * §85.3: how a plan is started. Windows: Node refuses to spawn a `.bat` / `.cmd` (EINVAL since 18.20.2 / 20.12.2,
 * CVE-2024-27980), so `gradlew.bat`, `mvnw.cmd` and a `mvn.cmd` from PATH go through `%ComSpec% /d /v:off /s /c "<line>"` with
 * `windowsVerbatimArguments` — the path and our fixed arguments quoted for cmd.exe and the batch file's `%*`
 * (`platform/winShell.ts`). Elsewhere (and an `.exe`) the program itself. cmd.exe is `%ComSpec%` only when that is an
 * absolute path, else `%SystemRoot%\System32\cmd.exe`: a bare `cmd.exe` would be looked up from the cwd — the project
 * root — first, so a project could plant its own. `/v:off`: with delayed expansion turned on in the registry, a `!` in the
 * project's path would be expanded away.
 */
export function spawnCall(plan: Pick<BuildPlan, "program" | "args">, isWindows: boolean, env: Record<string, string | undefined>): { file: string; args: string[]; windowsVerbatimArguments?: true } {
  if (!isWindows || !isBatchFile(plan.program)) return { file: plan.program, args: [...plan.args] };
  const comspec = env.ComSpec || env.COMSPEC;
  const cmd = comspec && win32.isAbsolute(comspec) ? comspec : win32.join(env.SystemRoot || env.windir || "C:\\Windows", "System32", "cmd.exe");
  const call = cmdInvocation(plan.program, plan.args, { comspec: cmd });
  return { ...call, args: ["/d", "/v:off", ...call.args.slice(1)] };
}

// ---------------------------------------------------------------- consent

type ConsentRecord = { version: 1; allowed: Record<string, string> };

/**
 * §85.3: the roots whose build the user allowed, in `<data dir>/build-check.json` (read once, written on change); §85.9's
 * ESLint keeps its own in `lint-check.json` (`file`), so allowing one never allows the other.
 */
export class BuildConsent {
  private record: ConsentRecord | null = null;

  constructor(private readonly dataDir: string, private readonly file: string = BUILD_CHECK_CONSENT_FILE) {}

  allowed(root: string): boolean {
    return this.keyOf(root) !== null;
  }

  /** Allows (`at` = when) or revokes `root`; written at once (temporary file, then a rename). */
  set(root: string, allow: boolean, at: string): void {
    const rec = this.load();
    const key = this.keyOf(root);
    if (key !== null) delete rec.allowed[key];
    if (allow) rec.allowed[root] = at;
    mkdirSync(this.dataDir, { recursive: true });
    const file = join(this.dataDir, this.file);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec, null, 2) + "\n");
    renameSync(tmp, file);
  }

  private keyOf(root: string): string | null {
    return Object.keys(this.load().allowed).find((k) => samePath(k, root)) ?? null;
  }

  private load(): ConsentRecord {
    if (this.record) return this.record;
    let rec: ConsentRecord = { version: 1, allowed: {} };
    try {
      const o = JSON.parse(readFileSync(join(this.dataDir, this.file), "utf8")) as Partial<ConsentRecord>;
      if (o?.version === 1 && o.allowed && typeof o.allowed === "object" && !Array.isArray(o.allowed)) {
        rec = { version: 1, allowed: Object.fromEntries(Object.entries(o.allowed).filter(([k, v]) => typeof k === "string" && typeof v === "string")) };
      }
    } catch {
      // none yet, or unreadable: nothing allowed
    }
    this.record = rec;
    return rec;
  }
}

// ---------------------------------------------------------------- the runs

export type BuildCheckDeps = {
  /** The open project's root, null without one. */
  root: () => string | null;
  /** The build's environment (the login shell's PATH). */
  env: () => Record<string, string | undefined>;
  which: (name: string) => Promise<string | null>;
  killTree: (pid: number) => Promise<void>;
  isWindows: boolean;
  dataDir: string;
  /** Emits a `build_check` event without an id (a run ended). */
  emit: (ev: BuildCheckEvent) => void;
  /** `state.buildCheck` changed. */
  onChange: () => void;
  log?: (level: "info" | "warn", msg: string) => void;
  timeoutMs?: number;
  graceMs?: number;
  home?: string;
  now?: () => number;
};

type Run = { root: string; ev: BuildCheckEvent; stop: (why: "cancelled" | "timeout") => void; done: Promise<void> };

export class BuildCheck {
  private readonly consent: BuildConsent;
  /** The detected build per root (undefined: not looked at yet; null: none). */
  private plans = new Map<string, BuildPlan | null>();
  private detecting = new Set<string>();
  /** Roots whose plan is looked for again (`invalidate`): their last plan stands until then. */
  private stale = new Set<string>();
  private run: Run | null = null;
  private seq = 0;

  constructor(private readonly deps: BuildCheckDeps) {
    this.consent = new BuildConsent(deps.dataDir);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /**
   * `state.buildCheck` for `root` — looked for in the background the first time and after `invalidate` (`onChange` when
   * found); meanwhile the last plan stands, so the button and `running` never blink out on a save or a turn's end.
   */
  stateFor(root: string): BuildCheckState | undefined {
    if (!this.plans.has(root) || this.stale.has(root)) {
      if (!this.detecting.has(root)) {
        this.detecting.add(root);
        void this.detect(root).finally(() => {
          this.detecting.delete(root);
          this.deps.onChange();
        });
      }
      if (!this.plans.has(root)) return undefined;
    }
    const plan = this.plans.get(root);
    if (!plan) return undefined;
    return {
      tool: plan.tool, command: plan.command, allowed: this.consent.allowed(root),
      running: this.run !== null && samePath(this.run.root, root),
      ...(plan.unavailable ? { unavailable: plan.unavailable } : {}),
    };
  }

  /** The project's files changed (a refresh, a turn): the build is looked for again. */
  invalidate(): void {
    for (const root of this.plans.keys()) this.stale.add(root);
  }

  /** `build_check`: refused unless the project has a runnable build the user allowed; a running check is stopped first. */
  async start(): Promise<BuildCheckEvent> {
    const root = this.deps.root();
    if (!root) throw new CommandRefused("no_project");
    const plan = await this.detect(root);
    if (!plan) throw new CommandRefused("build_check_unavailable: the project has no Gradle or Maven build");
    if (plan.unavailable) throw new CommandRefused(`build_check_unavailable: ${plan.unavailable}`);
    if (!this.consent.allowed(root)) throw new CommandRefused("build_check_needs_consent");
    await this.stopAndWait();
    if (this.deps.root() !== root) throw new CommandRefused("no_project");
    return this.begin(root, plan);
  }

  /** `build_check_cancel`, a revoked consent: the running check stops; its end event says `cancelled` (not waited for). */
  cancel(): void {
    this.run?.stop("cancelled");
  }

  /** A newer `build_check`: the running check stops and is waited for (≤ 5 s), so two never run at once. */
  private async stopAndWait(): Promise<void> {
    const run = this.run;
    if (!run) return;
    run.stop("cancelled");
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run.done, new Promise<void>((r) => (timer = setTimeout(r, STOP_WAIT_MS)))]);
    clearTimeout(timer);
  }

  /** `build_check_consent`: remembered (or forgotten) for the open project's root; a revoke stops its running check. */
  async setConsent(allow: boolean): Promise<void> {
    const root = this.deps.root();
    if (!root) throw new CommandRefused("no_project");
    try {
      this.consent.set(root, allow, new Date(this.now()).toISOString());
    } catch (e) {
      throw new CommandRefused(`build_check_consent_failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!allow && this.run && samePath(this.run.root, root)) this.cancel();
    this.deps.onChange();
  }

  /** The project closes or switches, the engine stops: a running check is stopped, its end not reported. */
  reset(): void {
    this.run?.stop("cancelled");
    this.plans.clear();
    this.stale.clear();
  }

  private async detect(root: string): Promise<BuildPlan | null> {
    const plan = await detectBuild(root, { isWindows: this.deps.isWindows, env: this.deps.env(), which: this.deps.which, ...(this.deps.home ? { home: this.deps.home } : {}) }).catch(() => null);
    this.plans.set(root, plan);
    this.stale.delete(root);
    return plan;
  }

  private begin(root: string, plan: BuildPlan): BuildCheckEvent {
    const ev: BuildCheckEvent = {
      type: "build_check", runId: ++this.seq, tool: plan.tool, command: plan.command, state: "running",
      startedAt: new Date(this.now()).toISOString(), files: [], errors: 0, warnings: 0,
    };
    let head = "";
    let tail = "";
    let settled = false;
    let end: (exitCode: number | null, error?: string) => BuildCheckEvent = () => ev;
    const settle = (code: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      end(code, error);
    };
    let ended: "cancelled" | "timeout" | null = null;
    let child: ChildProcess | null = null;
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    const kill = () => {
      const pid = child?.pid;
      if (pid === undefined) return;
      if (!this.deps.isWindows) {
        try {
          process.kill(-pid, "SIGKILL"); // the wrapper's whole group (detached): sh, the JVM it started
        } catch {
          // gone already
        }
      }
      void this.deps.killTree(pid).catch(() => undefined);
    };
    const grace = this.deps.graceMs ?? BUILD_CHECK_GRACE_MS;
    let late: ReturnType<typeof setTimeout> | null = null;
    // Ends the run `grace` after now unless it ended by then (`settle` is idempotent).
    const endLate = (code: number | null) => {
      if (late) return;
      late = setTimeout(() => settle(code), grace);
      late.unref?.();
    };
    const run: Run = {
      root, ev, done,
      stop: (why) => {
        if (ended) return;
        ended = why;
        kill();
        endLate(null);
      },
    };
    this.run = run;
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(this.deps.env())) if (v !== undefined) env[k] = v;
    end = (exitCode: number | null, error?: string): BuildCheckEvent => {
      clearTimeout(timer);
      if (late) clearTimeout(late);
      if (this.run === run) this.run = null;
      const output = head + (head.length >= OUTPUT_KEEP ? `\n${tail}` : "") + (error ? `\n${error}` : "");
      const read = groupByFile(parseBuildOutput(head), root);
      const state = ended ?? (exitCode === 0 ? "ok" : "failed");
      const final: BuildCheckEvent = {
        ...ev, state, finishedAt: new Date(this.now()).toISOString(), files: read.files, errors: read.errors, warnings: read.warnings,
        ...(ended ? {} : { exitCode }),
        ...(read.truncated ? { truncated: true as const } : {}),
        ...((state === "failed" && read.files.length === 0) || state === "timeout" ? { tail: outputTail(output) } : {}),
      };
      this.deps.log?.(state === "ok" ? "info" : "warn", `build check (${plan.command}) in ${root}: ${state}${ended ? "" : ` (exit ${exitCode})`}, ${read.errors} errors`);
      finish();
      this.deps.onChange();
      const current = this.deps.root();
      if (current && samePath(current, root)) this.deps.emit(final);
      return final;
    };
    const timer = setTimeout(() => run.stop("timeout"), this.deps.timeoutMs ?? BUILD_CHECK_TIMEOUT_MS);
    timer.unref?.();
    try {
      const call = spawnCall(plan, this.deps.isWindows, env);
      child = spawn(call.file, call.args, {
        cwd: root, env, detached: !this.deps.isWindows, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
        ...(call.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (e) {
      settled = true;
      return end(null, e instanceof Error ? e.message : String(e));
    }
    this.deps.log?.("info", `build check: ${plan.command} in ${root} (pid ${child.pid ?? "?"})`);
    const take = (chunk: string) => {
      if (head.length < OUTPUT_KEEP) head += chunk.slice(0, OUTPUT_KEEP - head.length);
      tail = (tail + chunk).slice(-TAIL_KEEP);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (e) => {
      if (child?.pid === undefined) settle(null, e.message); // never started: no `close` follows
    });
    child.on("exit", (code) => endLate(code)); // `close` waits for the output, which a process left behind may hold
    child.on("close", (code) => settle(code));
    this.deps.onChange();
    return { ...ev };
  }
}
