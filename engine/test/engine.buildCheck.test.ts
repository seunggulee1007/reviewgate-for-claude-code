import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BuildCheck, detectBuild, GRADLE_ARGS, gradleUrlHash, spawnCall } from "../src/buildcheck/check.js";
import type { BuildCheckEvent } from "../src/protocol.js";
import { createPlatform } from "../src/platform/index.js";
import { fakePlatform, makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md §85.3: the Java / Kotlin compile check through the engine — a fake Gradle / Maven wrapper in a temp
 * project, never a real build or download: a shell script run as `/bin/sh gradlew …`, on Windows a real `gradlew.bat` /
 * `mvnw.cmd` run through cmd.exe (the engine told it is Windows, with the real `taskkill /T` tree kill).
 */

const WIN = process.platform === "win32";
const GRADLEW = WIN ? "gradlew.bat" : "gradlew";
const MVNW = WIN ? "mvnw.cmd" : "mvnw";
const SHOWN_GRADLEW = WIN ? "gradlew.bat" : "./gradlew";
const SHOWN_MVNW = WIN ? "mvnw.cmd" : "./mvnw";
const NODE = `"${process.execPath}"`;

/** A wrapper script: `sh` lines for macOS / Linux, `bat` lines for Windows (cmd.exe: `^` escapes the next character). */
function script(sh: string[], bat: string[]): string {
  return WIN ? ["@echo off", ...bat, ""].join("\r\n") : ["#!/bin/sh", ...sh, ""].join("\n");
}
/**
 * Windows: a line that prints (to stderr) what `js` makes of `args` — the arguments the batch file got, handed on through
 * `%*` the way `gradlew.bat` / `mvnw.cmd` hand them to Java — so the test sees what cmd.exe's quoting really delivered.
 * `js` has no `"` or `%` (cmd.exe's).
 */
const batPrint = (js: string) => `${NODE} -e "const args = process.argv.slice(1).join(' '); console.error(${js})" -- %*`;
/** A process that runs `ms` and ends (a running build), on every platform. */
const sleeper = (ms: number) => `${NODE} -e "setTimeout(() => {}, ${ms})"`;
const OK = script(["exit 0"], ["exit /b 0"]);
const SLOW = script([sleeper(30_000)], [sleeper(30_000)]);

/** The harness's own env (never the developer's ~/.claude), plus the stores. */
const TEST_ENV = { CLAUDE_CONFIG_DIR: "/nonexistent/reviewgate-test-claude-config" };
/** Windows: the engine runs the `.bat` as it would there (cmd.exe) and stops it with the real tree kill. */
const PLATFORM = WIN ? { platform: { ...fakePlatform, name: "win32" as const, isWindows: true, killTree: (pid: number) => createPlatform("win32").killTree(pid) } } : {};
const harnesses: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

function temp(prefix: string): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

const GRADLE_URL = "https://services.example.com/distributions/gradle-8.5-bin.zip";
const MAVEN_URL = "https://repo.example.com/maven2/org/apache/maven/apache-maven/3.9.6/apache-maven-3.9.6-bin.zip";

/** The wrappers' stores with both distributions already downloaded (the engine reads them through the env). */
function stores(): { GRADLE_USER_HOME: string; MAVEN_USER_HOME: string } {
  const gradle = temp("rg-gradle-home");
  write(gradle, `wrapper/dists/gradle-8.5-bin/${gradleUrlHash(GRADLE_URL)}/gradle-8.5-bin.zip.ok`, "");
  const maven = temp("rg-m2");
  write(maven, `wrapper/dists/apache-maven-3.9.6/0123abcd/bin/${WIN ? "mvn.cmd" : "mvn"}`, "");
  return { GRADLE_USER_HOME: gradle, MAVEN_USER_HOME: maven };
}

/** A git project with `files` (a wrapper script among them, with its properties) committed. */
function repo(files: Record<string, string>): string {
  const dir = temp("rg-build");
  sh(dir, "init", "-q");
  sh(dir, "config", "user.email", "dev@example.com");
  sh(dir, "config", "user.name", "Dev");
  if (files[GRADLEW] !== undefined) write(dir, "gradle/wrapper/gradle-wrapper.properties", `distributionUrl=${GRADLE_URL.replace(":", "\\:")}\n`);
  if (files[MVNW] !== undefined) write(dir, ".mvn/wrapper/maven-wrapper.properties", `distributionType=only-script\ndistributionUrl=${MAVEN_URL}\n`);
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  sh(dir, "add", ".");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

const JAVA = "src/main/java/acme/App.java";
const GRADLE_ERRORS = script([
  `echo "$PWD/${JAVA}:3: error: cannot find symbol (args: $*)" >&2`,
  "echo '        foo();' >&2",
  "echo '        ^' >&2",
  "echo '  symbol:   method foo()' >&2",
  "echo '1 error' >&2",
  "exit 1",
], [
  batPrint(`require('path').join(process.cwd(), '${JAVA}') + ':3: error: cannot find symbol (args: ' + args + ')'`),
  ">&2 echo         foo();",
  ">&2 echo         ^^",
  ">&2 echo   symbol:   method foo()",
  ">&2 echo 1 error",
  "exit /b 1",
]);

async function opened(files: Record<string, string>, timeoutMs?: number, graceMs?: number): Promise<{ h: Harness; dir: string; dataDir: string }> {
  const dir = repo(files);
  const dataDir = temp("rg-build-data");
  const h = makeHarness({
    ...PLATFORM, dataDir, env: { ...TEST_ENV, ...stores() },
    ...(timeoutMs !== undefined ? { buildCheckTimeoutMs: timeoutMs } : {}), ...(graceMs !== undefined ? { buildCheckGraceMs: graceMs } : {}),
  });
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir, dataDir };
}

const ended = (h: Harness): BuildCheckEvent[] => h.ofType("build_check").filter((e) => e.state !== "running" && e.id === undefined);
async function nextEnd(h: Harness, count: number): Promise<BuildCheckEvent> {
  await h.waitFor(() => ended(h).length >= count, `build check ${count} ended`);
  return ended(h)[count - 1]!;
}

describe("§85.3 the compile check", () => {
  it("state, the consent gate, a run whose javac errors become diagnostics of repo-relative files", async () => {
    const { h, dir, dataDir } = await opened({ "build.gradle": "", [GRADLEW]: GRADLE_ERRORS, [JAVA]: "class App {}\n" });
    const s = await h.waitFor((st) => st.buildCheck !== undefined, "buildCheck state");
    expect(s.buildCheck).toEqual({ tool: "gradle", command: `${SHOWN_GRADLEW} -q --offline --console=plain compileJava compileTestJava`, allowed: false, running: false });

    await expect(h.engine.request({ type: "build_check" })).rejects.toThrow(/^build_check_needs_consent/);
    expect(existsSync(join(dir, "args"))).toBe(false);

    await h.engine.request({ type: "build_check_consent", allow: true });
    expect(h.engine.state.buildCheck?.allowed).toBe(true);
    const record = JSON.parse(readFileSync(join(dataDir, "build-check.json"), "utf8")) as { allowed: Record<string, string> };
    expect(Object.keys(record.allowed)).toEqual([realpathSync(dir)]);

    const reply = await h.engine.request({ type: "build_check" });
    expect(reply).toMatchObject({ type: "build_check", runId: 1, tool: "gradle", state: "running", files: [] });
    const end = await nextEnd(h, 1);
    expect(end).toMatchObject({ runId: 1, state: "failed", exitCode: 1, errors: 1, warnings: 0 });
    expect(end.tail).toBeUndefined();
    expect(end.files).toEqual([{
      path: JAVA,
      diagnostics: [{
        line: 3, column: 9, endLine: 3, endColumn: 9, severity: "error", source: "javac",
        message: `cannot find symbol (args: ${GRADLE_ARGS.join(" ")})\nsymbol:   method foo()`,
      }],
    }]);
    await h.waitFor((st) => st.buildCheck?.running === false, "not running");
  });

  it("ok; a failure the output does not explain carries its tail; Maven's wrapper", async () => {
    const { h } = await opened({ "build.gradle": "", [GRADLEW]: OK });
    await h.engine.request({ type: "build_check_consent", allow: true });
    await h.engine.request({ type: "build_check" });
    expect(await nextEnd(h, 1)).toMatchObject({ state: "ok", exitCode: 0, files: [], errors: 0 });

    const m = await opened({
      "pom.xml": "<project/>",
      [MVNW]: script(
        ["echo 'Could not resolve dependencies for project acme' >&2", "echo \"args: $*\" >&2", "exit 1"],
        [">&2 echo Could not resolve dependencies for project acme", batPrint("'args: ' + args"), "exit /b 1"],
      ),
    });
    const st = await m.h.waitFor((x) => x.buildCheck !== undefined, "maven state");
    expect(st.buildCheck).toMatchObject({ tool: "maven", command: `${SHOWN_MVNW} -q -o -B test-compile` });
    await m.h.engine.request({ type: "build_check_consent", allow: true });
    await m.h.engine.request({ type: "build_check" });
    const end = await nextEnd(m.h, 1);
    expect(end).toMatchObject({ tool: "maven", state: "failed", exitCode: 1, files: [] });
    expect(end.tail).toBe("Could not resolve dependencies for project acme\nargs: -q -o -B test-compile");
  });

  it("a build that does not end in time is stopped: timeout, with its tail", async () => {
    const { h } = await opened({ "build.gradle": "", [GRADLEW]: script(["echo 'Starting a Gradle Daemon'", sleeper(30_000)], ["echo Starting a Gradle Daemon", sleeper(30_000)]) }, 400);
    await h.engine.request({ type: "build_check_consent", allow: true });
    const started = Date.now();
    await h.engine.request({ type: "build_check" });
    const end = await nextEnd(h, 1);
    expect(end).toMatchObject({ state: "timeout", tail: "Starting a Gradle Daemon" });
    expect(end.exitCode).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("a newer request stops the running one (cancelled), as does build_check_cancel", async () => {
    const { h, dir } = await opened({ "build.gradle": "", [GRADLEW]: SLOW });
    await h.engine.request({ type: "build_check_consent", allow: true });
    await h.engine.request({ type: "build_check" });
    await h.waitFor((st) => st.buildCheck?.running === true, "running");
    write(dir, GRADLEW, OK);
    const second = await h.engine.request({ type: "build_check" });
    expect(second).toMatchObject({ runId: 2, state: "running" });
    expect(await nextEnd(h, 1)).toMatchObject({ runId: 1, state: "cancelled" });
    expect(await nextEnd(h, 2)).toMatchObject({ runId: 2, state: "ok" });

    write(dir, GRADLEW, SLOW);
    await h.engine.request({ type: "build_check" });
    await h.engine.request({ type: "build_check_cancel" }); // answered at once, before the run has ended
    expect(ended(h)).toHaveLength(2);
    expect(await nextEnd(h, 3)).toMatchObject({ runId: 3, state: "cancelled" });
    await h.engine.request({ type: "build_check_cancel" }); // nothing running: fine
  });

  it("a revoked consent is refused again; the consent outlives the engine; another root asks again", async () => {
    const first = await opened({ "build.gradle": "", [GRADLEW]: OK });
    await first.h.engine.request({ type: "build_check_consent", allow: true });
    await first.h.engine.dispose();
    const h = makeHarness({ ...PLATFORM, dataDir: first.dataDir, env: { ...TEST_ENV, ...stores() } });
    harnesses.push(h);
    await h.hello();
    await h.open(first.dir);
    expect((await h.waitFor((st) => st.buildCheck !== undefined, "state")).buildCheck?.allowed).toBe(true);

    await h.engine.request({ type: "build_check_consent", allow: false });
    expect(h.engine.state.buildCheck?.allowed).toBe(false);
    await expect(h.engine.request({ type: "build_check" })).rejects.toThrow(/^build_check_needs_consent/);
    await expect(h.engine.request({ type: "build_check_consent", allow: "yes" } as never)).rejects.toThrow(/^invalid_consent/);

    const other = await opened({ "build.gradle.kts": "", [GRADLEW]: OK });
    await expect(other.h.engine.request({ type: "build_check" })).rejects.toThrow(/^build_check_needs_consent/);
  });

  it("no build, or a build without its wrapper: never run", async () => {
    const none = await opened({ "README.md": "x\n" });
    await none.h.settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(none.h.engine.state.buildCheck).toBeUndefined();
    await expect(none.h.engine.request({ type: "build_check" })).rejects.toThrow(/^build_check_unavailable/);

    const bare = await opened({ "build.gradle": "" });
    const st = await bare.h.waitFor((x) => x.buildCheck !== undefined, "state");
    expect(st.buildCheck?.unavailable).toContain("no Gradle wrapper");
    await bare.h.engine.request({ type: "build_check_consent", allow: true });
    await expect(bare.h.engine.request({ type: "build_check" })).rejects.toThrow(/^build_check_unavailable/);
  });

  it("a build that leaves a process holding its output still ends (its exit, then a grace period)", async () => {
    // The wrapper starts a process of its own (as a daemon would) that keeps stdout open for 5 s — outside the project
    // folder, which Windows could not remove meanwhile — and exits.
    const orphan = `${NODE} -e "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { cwd: require('os').tmpdir(), detached: true, stdio: ['ignore', 1, 2] }).unref()"`;
    const { h } = await opened({ "build.gradle": "", [GRADLEW]: script([orphan, "exit 0"], [orphan, "exit /b 0"]) }, undefined, 200);
    await h.engine.request({ type: "build_check_consent", allow: true });
    const started = Date.now();
    await h.engine.request({ type: "build_check" });
    expect(await nextEnd(h, 1)).toMatchObject({ state: "ok", exitCode: 0 });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(h.engine.state.buildCheck?.running).toBe(false);
  });

  it("a project switch stops the running check and never reports it", async () => {
    const { h } = await opened({ "build.gradle": "", [GRADLEW]: SLOW });
    await h.engine.request({ type: "build_check_consent", allow: true });
    await h.engine.request({ type: "build_check" });
    await h.waitFor((st) => st.buildCheck?.running === true, "running");
    await h.engine.request({ type: "close_project" });
    await new Promise((r) => setTimeout(r, 300));
    expect(ended(h)).toEqual([]);
  });
});

describe("§85.3 the state while the build is looked for again", () => {
  it("after invalidate() the last plan stands until the new one is found — never absent in between", async () => {
    const root = temp("rg-detect");
    write(root, "build.gradle", "");
    write(root, "gradlew", "");
    let changes = 0;
    const check = new BuildCheck({
      root: () => root, env: () => ({}), which: async () => null, killTree: async () => undefined, isWindows: false,
      dataDir: temp("rg-build-data"), emit: () => undefined, onChange: () => (changes += 1),
    });
    expect(check.stateFor(root)).toBeUndefined(); // the first look: nothing known yet
    await until(() => changes === 1);
    expect(check.stateFor(root)).toMatchObject({ tool: "gradle", allowed: false, running: false });
    check.invalidate();
    write(root, "build.gradle", ""); // still Gradle
    expect(check.stateFor(root)).toMatchObject({ tool: "gradle" }); // the last plan, while it looks again
    await until(() => changes === 2);
    const before = check.stateFor(root)?.unavailable; // no wrapper properties here
    removeDir(join(root, "gradlew"));
    check.invalidate();
    expect(check.stateFor(root)?.unavailable).toBe(before);
    await until(() => changes === 3);
    expect(check.stateFor(root)?.unavailable).toContain("no Gradle wrapper");
  });
});

describe("§85.3 which build", () => {
  const opts = (env: Record<string, string> = {}) => ({ isWindows: false, env, which: async () => null, home: temp("rg-home") });

  it("Gradle's folder for a distribution: the MD5 of its URL (no user info) in base 36", () => {
    expect(gradleUrlHash("https://services.gradle.org/distributions/gradle-7.4.1-bin.zip")).toBe("58kw26xllvsiedyf3nujyarhn");
    expect(gradleUrlHash("https://dev:secret@services.gradle.org/distributions/gradle-7.4.1-bin.zip")).toBe("58kw26xllvsiedyf3nujyarhn");
  });

  it("Gradle: runs only when the exact distribution's .zip.ok marker is in the store (never downloads)", async () => {
    const root = temp("rg-detect");
    write(root, "build.gradle", "");
    write(root, "gradlew", "");
    const home = temp("rg-gradle-home");
    const at = async () => (await detectBuild(root, opts({ GRADLE_USER_HOME: home })))?.unavailable;
    expect(await at()).toContain("name no distribution"); // no properties: the wrapper would fail, or fetch
    write(root, "gradle/wrapper/gradle-wrapper.properties", "distributionUrl=https\\://services.example.com/distributions/gradle-8.5-bin.zip\n");
    expect(await at()).toContain("has not downloaded gradle-8.5-bin");
    write(home, "wrapper/dists/gradle-8.5-bin/otherhash/gradle-8.5-bin.zip.ok", ""); // another URL's download
    write(home, `wrapper/dists/gradle-8.5-bin/${gradleUrlHash("https://services.example.com/distributions/gradle-8.5-bin.zip")}/gradle-8.5/bin/gradle`, ""); // unpacking, no marker yet
    expect(await at()).toContain("has not downloaded");
    write(home, `wrapper/dists/gradle-8.5-bin/${gradleUrlHash("https://services.example.com/distributions/gradle-8.5-bin.zip")}/gradle-8.5-bin.zip.ok`, "");
    expect(await detectBuild(root, opts({ GRADLE_USER_HOME: home }))).toEqual({ tool: "gradle", program: "/bin/sh", args: [join(root, "gradlew"), ...GRADLE_ARGS], command: `./gradlew ${GRADLE_ARGS.join(" ")}` });
    // zipStoreBase=PROJECT: the store is in the project.
    write(root, "gradle/wrapper/gradle-wrapper.properties", "zipStoreBase=PROJECT\nzipStorePath=.gradle-dists\ndistributionUrl=https\\://services.example.com/distributions/gradle-8.5-bin.zip\n");
    expect(await at()).toContain("has not downloaded");
    write(root, `.gradle-dists/gradle-8.5-bin/${gradleUrlHash("https://services.example.com/distributions/gradle-8.5-bin.zip")}/gradle-8.5-bin.zip.ok`, "");
    expect(await at()).toBeUndefined();
  });

  it("Maven's wrapper: its Maven unpacked, and its jar unless it is only-script", async () => {
    const root = temp("rg-detect");
    write(root, "pom.xml", "<project/>");
    write(root, "mvnw", "");
    const home = temp("rg-m2");
    const at = async () => (await detectBuild(root, opts({ MAVEN_USER_HOME: home })))?.unavailable;
    expect(await at()).toContain("name no distribution");
    const url = "distributionUrl=https://repo.example.com/maven2/org/apache/maven/apache-maven/3.9.6/apache-maven-3.9.6-bin.zip\n";
    write(root, ".mvn/wrapper/maven-wrapper.properties", url);
    expect(await at()).toContain("maven-wrapper.jar"); // an older script downloads its jar first
    write(root, ".mvn/wrapper/maven-wrapper.jar", "");
    expect(await at()).toContain("has not downloaded apache-maven-3.9.6-bin");
    write(home, "wrapper/dists/apache-maven-3.9.6-bin/1a2b3c/apache-maven-3.9.6/bin/mvn", "");
    expect(await at()).toBeUndefined();
    const only = temp("rg-detect");
    write(only, "pom.xml", "<project/>");
    write(only, "mvnw", "");
    write(only, ".mvn/wrapper/maven-wrapper.properties", `distributionType=only-script\n${url}`);
    const home2 = temp("rg-m2");
    expect((await detectBuild(only, opts({ MAVEN_USER_HOME: home2 })))?.unavailable).toContain("has not downloaded");
    write(home2, "wrapper/dists/apache-maven-3.9.6/9f8e7d/bin/mvn", ""); // the 3.3 script's layout (no -bin, no jar)
    expect(await detectBuild(only, opts({ MAVEN_USER_HOME: home2 }))).toMatchObject({ tool: "maven", command: "./mvnw -q -o -B test-compile" });
    expect((await detectBuild(only, opts({ MAVEN_USER_HOME: home2 })))?.unavailable).toBeUndefined();
  });

  it("Windows: gradlew.bat / mvnw.cmd run as they are; Maven from PATH when there is no wrapper", async () => {
    const root = temp("rg-detect");
    write(root, "settings.gradle.kts", "");
    write(root, "gradlew.bat", "");
    expect(await detectBuild(root, { ...opts(), isWindows: true })).toMatchObject({ program: join(root, "gradlew.bat"), command: `gradlew.bat ${GRADLE_ARGS.join(" ")}` });
    const pom = temp("rg-detect");
    write(pom, "pom.xml", "<project/>");
    expect(await detectBuild(pom, { ...opts(), which: async () => "/opt/maven/bin/mvn" })).toEqual({ tool: "maven", program: "/opt/maven/bin/mvn", args: ["-q", "-o", "-B", "test-compile"], command: "mvn -q -o -B test-compile" });
    expect(await detectBuild(pom, opts())).toMatchObject({ tool: "maven", unavailable: expect.stringContaining("mvn is not on PATH") });
    expect(await detectBuild(temp("rg-detect"), opts())).toBeNull();
  });
});

describe("§85.3 starting the build on Windows (composed on any host)", () => {
  it("a .bat / .cmd goes through %ComSpec% /d /v:off /s /c with the path and our arguments quoted for cmd.exe and %*", () => {
    const call = spawnCall({ program: "C:\\Users\\dev\\My Projects\\acme\\gradlew.bat", args: GRADLE_ARGS }, true, { ComSpec: "C:\\Windows\\system32\\cmd.exe" });
    expect(call.file).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(call.windowsVerbatimArguments).toBe(true);
    expect(call.args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"]); // /v:off: a `!` in the path is not expanded
    expect(call.args[4]).toBe(`"C:\\Users\\dev\\My^ Projects\\acme\\gradlew.bat ${GRADLE_ARGS.map((a) => `^^^"${a}^^^"`).join(" ")}"`);
    // never a bare or relative cmd.exe: libuv would look for it in the cwd (the project root) first
    const mvn = { program: "C:\\tools\\maven\\bin\\mvn.cmd", args: ["-q"] };
    expect(spawnCall(mvn, true, {}).file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(spawnCall(mvn, true, { SystemRoot: "D:\\Win" }).file).toBe("D:\\Win\\System32\\cmd.exe");
    expect(spawnCall(mvn, true, { ComSpec: "cmd.exe", SystemRoot: "D:\\Win" }).file).toBe("D:\\Win\\System32\\cmd.exe");
    expect(spawnCall(mvn, true, { ComSpec: ".\\cmd.exe", windir: "E:\\Windows" }).file).toBe("E:\\Windows\\System32\\cmd.exe");
    expect(spawnCall({ program: "C:\\tools\\gradle.exe", args: ["-q"] }, true, {})).toEqual({ file: "C:\\tools\\gradle.exe", args: ["-q"] });
    expect(spawnCall({ program: "/bin/sh", args: ["/work/acme/gradlew", "-q"] }, false, {})).toEqual({ file: "/bin/sh", args: ["/work/acme/gradlew", "-q"] });
  });
});

async function until(pred: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
