// §85.5 on Windows — the compile check's runs: the latest runId only, the last answered run's marks, what the header says.
import { describe, expect, it } from "vitest";
import type { BuildCheckEvent, Diagnostic } from "@reviewgate/engine";
import { applyRun, buildDiagnosticsOf, buildSay, unavailableText } from "./buildModel";

const d = (p: Partial<Diagnostic>): Diagnostic => ({ line: 1, column: 1, endLine: 1, endColumn: 2, severity: "error", message: "m", source: "javac", ...p });

describe("the latest compile check (§85.5)", () => {
  const run = (p: Partial<BuildCheckEvent>): BuildCheckEvent => ({ type: "build_check", runId: 1, tool: "gradle", command: "./gradlew -q compileJava", state: "running", startedAt: "2026-12-21T00:00:00Z", files: [], errors: 0, warnings: 0, ...p });
  const files = [{ path: "src/main/java/acme/App.java", diagnostics: [d({ source: "javac", line: 12, column: 17, endLine: 12, endColumn: 17 })] }];

  it("drops an older run's event and keeps the last answered run's files", () => {
    let runs = applyRun({ run: null, done: null }, run({ runId: 2 }))!;
    expect(applyRun(runs, run({ runId: 1, state: "failed", files }))).toBeNull();
    runs = applyRun(runs, run({ runId: 2, state: "failed", files, errors: 1 }))!;
    expect(runs.done?.runId).toBe(2);
    runs = applyRun(runs, run({ runId: 3 }))!;
    runs = applyRun(runs, run({ runId: 3, state: "cancelled" }))!;
    expect(runs.run?.state).toBe("cancelled");
    expect(buildDiagnosticsOf(runs.done, "src/main/java/acme/App.java")).toHaveLength(1); // marks stay until the next check ends
    expect(buildDiagnosticsOf(runs.done, "src/Other.java")).toEqual([]);
  });

  it("says running, ok, the errors, a failure's or a timeout's tail, nothing when cancelled", () => {
    expect(buildSay(null, false)).toBeNull();
    expect(buildSay(null, true)).toEqual({ kind: "running" });
    expect(buildSay(run({}), false)).toEqual({ kind: "running" });
    expect(buildSay(run({ state: "ok" }), false)).toEqual({ kind: "ok" });
    expect(buildSay(run({ state: "failed", files, errors: 3, warnings: 1 }), false)).toEqual({ kind: "errors", errors: 3, warnings: 1, files: 1 });
    expect(buildSay(run({ state: "failed", tail: "Could not resolve" }), false)).toEqual({ kind: "failed", tail: "Could not resolve" });
    expect(buildSay(run({ state: "timeout", tail: "t" }), false)).toEqual({ kind: "timeout", tail: "t" });
    expect(buildSay(run({ state: "cancelled" }), false)).toBeNull();
  });
});

describe("why the check cannot run (§85.5)", () => {
  const t = (k: string, ...a: (string | number)[]) => k.replace("{0}", String(a[0] ?? ""));
  it("says the engine's reasons in the user's words, an unknown one quoted", () => {
    expect(unavailableText("the project has no Gradle wrapper (gradlew)", t)).toBe("This project has no gradlew");
    expect(unavailableText("the Gradle wrapper has not downloaded gradle-8.5-bin yet — build the project once in a terminal", t)).toBe("Gradle has not been downloaded yet — build the project once in a terminal");
    expect(unavailableText("the Maven wrapper's maven-wrapper.jar is not in the project yet — build the project once in a terminal", t)).toBe("Maven has not been downloaded yet — build the project once in a terminal");
    expect(unavailableText("the Maven wrapper has not downloaded apache-maven-3.9.6-bin yet — build the project once in a terminal", t)).toBe("Maven has not been downloaded yet — build the project once in a terminal");
    expect(unavailableText("the project has no Maven wrapper (mvnw) and mvn is not on PATH", t)).toBe("mvn could not be found");
    expect(unavailableText("the project has no Gradle or Maven build", t)).toBe("This project has no Gradle or Maven build");
    expect(unavailableText("something new", t)).toBe("The compile check can't run here: something new");
  });
});
