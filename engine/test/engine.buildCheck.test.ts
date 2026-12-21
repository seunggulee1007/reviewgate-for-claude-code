import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BuildCheck, detectBuild, GRADLE_ARGS } from "../src/buildcheck/check.js";
import type { BuildCheckEvent } from "../src/protocol.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md §85.3: the Java / Kotlin compile check through the engine — a fake Gradle / Maven wrapper (a shell
 * script in a temp project, run as `/bin/sh gradlew …`), never a real build or download.
 */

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

/** A git project with `files` (a wrapper script among them) committed. */
function repo(files: Record<string, string>): string {
  const dir = temp("rg-build");
  sh(dir, "init", "-q");
  sh(dir, "config", "user.email", "dev@example.com");
  sh(dir, "config", "user.name", "Dev");
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  sh(dir, "add", ".");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

const JAVA = "src/main/java/acme/App.java";
const GRADLE_ERRORS = [
  "#!/bin/sh",
  `echo "$PWD/${JAVA}:3: error: cannot find symbol (args: $*)" >&2`,
  "echo '        foo();' >&2",
  "echo '        ^' >&2",
  "echo '  symbol:   method foo()' >&2",
  "echo '1 error' >&2",
  "exit 1",
].join("\n");

async function opened(files: Record<string, string>, timeoutMs?: number): Promise<{ h: Harness; dir: string; dataDir: string }> {
  const dir = repo(files);
  const dataDir = temp("rg-build-data");
  const h = makeHarness({ dataDir, ...(timeoutMs !== undefined ? { buildCheckTimeoutMs: timeoutMs } : {}) });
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
    const { h, dir, dataDir } = await opened({ "build.gradle": "", gradlew: GRADLE_ERRORS, [JAVA]: "class App {}\n" });
    const s = await h.waitFor((st) => st.buildCheck !== undefined, "buildCheck state");
    expect(s.buildCheck).toEqual({ tool: "gradle", command: "./gradlew -q --offline --console=plain compileJava compileTestJava", allowed: false, running: false });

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
    const { h } = await opened({ "build.gradle": "", gradlew: "#!/bin/sh\nexit 0\n" });
    await h.engine.request({ type: "build_check_consent", allow: true });
    await h.engine.request({ type: "build_check" });
    expect(await nextEnd(h, 1)).toMatchObject({ state: "ok", exitCode: 0, files: [], errors: 0 });

    const m = await opened({ "pom.xml": "<project/>", mvnw: "#!/bin/sh\necho 'Could not resolve dependencies for project acme' >&2\necho \"args: $*\" >&2\nexit 1\n" });
    const st = await m.h.waitFor((x) => x.buildCheck !== undefined, "maven state");
    expect(st.buildCheck).toMatchObject({ tool: "maven", command: "./mvnw -q -o -B test-compile" });
    await m.h.engine.request({ type: "build_check_consent", allow: true });
    await m.h.engine.request({ type: "build_check" });
    const end = await nextEnd(m.h, 1);
    expect(end).toMatchObject({ tool: "maven", state: "failed", exitCode: 1, files: [] });
    expect(end.tail).toBe("Could not resolve dependencies for project acme\nargs: -q -o -B test-compile");
  });

  it("a build that does not end in time is stopped: timeout, with its tail", async () => {
    const { h } = await opened({ "build.gradle": "", gradlew: "#!/bin/sh\necho 'Starting a Gradle Daemon'\nsleep 30\n" }, 400);
    await h.engine.request({ type: "build_check_consent", allow: true });
    const started = Date.now();
    await h.engine.request({ type: "build_check" });
    const end = await nextEnd(h, 1);
    expect(end).toMatchObject({ state: "timeout", tail: "Starting a Gradle Daemon" });
    expect(end.exitCode).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("a newer request stops the running one (cancelled), as does build_check_cancel", async () => {
    const { h, dir } = await opened({ "build.gradle": "", gradlew: "#!/bin/sh\nsleep 30\n" });
    await h.engine.request({ type: "build_check_consent", allow: true });
    await h.engine.request({ type: "build_check" });
    await h.waitFor((st) => st.buildCheck?.running === true, "running");
    write(dir, "gradlew", "#!/bin/sh\nexit 0\n");
    const second = await h.engine.request({ type: "build_check" });
    expect(second).toMatchObject({ runId: 2, state: "running" });
    expect(await nextEnd(h, 1)).toMatchObject({ runId: 1, state: "cancelled" });
    expect(await nextEnd(h, 2)).toMatchObject({ runId: 2, state: "ok" });

    write(dir, "gradlew", "#!/bin/sh\nsleep 30\n");
    await h.engine.request({ type: "build_check" });
    await h.engine.request({ type: "build_check_cancel" });
    expect(await nextEnd(h, 3)).toMatchObject({ runId: 3, state: "cancelled" });
    await h.engine.request({ type: "build_check_cancel" }); // nothing running: fine
  });

  it("a revoked consent is refused again; the consent outlives the engine; another root asks again", async () => {
    const first = await opened({ "build.gradle": "", gradlew: "#!/bin/sh\nexit 0\n" });
    await first.h.engine.request({ type: "build_check_consent", allow: true });
    await first.h.engine.dispose();
    const h = makeHarness({ dataDir: first.dataDir });
    harnesses.push(h);
    await h.hello();
    await h.open(first.dir);
    expect((await h.waitFor((st) => st.buildCheck !== undefined, "state")).buildCheck?.allowed).toBe(true);

    await h.engine.request({ type: "build_check_consent", allow: false });
    expect(h.engine.state.buildCheck?.allowed).toBe(false);
    await expect(h.engine.request({ type: "build_check" })).rejects.toThrow(/^build_check_needs_consent/);
    await expect(h.engine.request({ type: "build_check_consent", allow: "yes" } as never)).rejects.toThrow(/^invalid_consent/);

    const other = await opened({ "build.gradle.kts": "", gradlew: "#!/bin/sh\nexit 0\n" });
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

  it("a project switch stops the running check and never reports it", async () => {
    const { h } = await opened({ "build.gradle": "", gradlew: "#!/bin/sh\nsleep 30\n" });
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
    removeDir(join(root, "gradlew"));
    check.invalidate();
    expect(check.stateFor(root)?.unavailable).toBeUndefined();
    await until(() => changes === 3);
    expect(check.stateFor(root)?.unavailable).toContain("no Gradle wrapper");
  });
});

describe("§85.3 which build", () => {
  const opts = (env: Record<string, string> = {}) => ({ isWindows: false, env, which: async () => null, home: temp("rg-home") });

  it("the wrapper's distribution must be there already (never downloaded)", async () => {
    const root = temp("rg-detect");
    write(root, "build.gradle", "");
    write(root, "gradlew", "");
    write(root, "gradle/wrapper/gradle-wrapper.properties", "distributionUrl=https\\://services.example.com/distributions/gradle-8.5-bin.zip\n");
    const gradleHome = temp("rg-gradle-home");
    const missing = await detectBuild(root, opts({ GRADLE_USER_HOME: gradleHome }));
    expect(missing).toMatchObject({ tool: "gradle", unavailable: expect.stringContaining("gradle-8.5-bin") });
    write(gradleHome, "wrapper/dists/gradle-8.5-bin/abc123/gradle-8.5/bin/gradle", "");
    const there = await detectBuild(root, opts({ GRADLE_USER_HOME: gradleHome }));
    expect(there).toEqual({ tool: "gradle", program: "/bin/sh", args: [join(root, "gradlew"), ...GRADLE_ARGS], command: `./gradlew ${GRADLE_ARGS.join(" ")}` });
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

async function until(pred: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
