// §85.3 / §85.5 on Windows — the compile check: the consent question on build_check_needs_consent (Allow sends the consent,
// then the check; Cancel sends nothing), the latest runId only, the check again on a save only after the user ran it while
// allowed, revoking, dimmed marks for a file edited since, and another project's runs never shown.
import { beforeEach, describe, expect, it } from "vitest";
import type { BuildCheckEvent, Diagnostic, EngineCommand, ReviewState } from "@reviewgate/engine";

type Answer = { ok: true; reply: unknown } | { ok: false; error: string; code?: string };
const sent: EngineCommand[] = [];
let answer: (cmd: EngineCommand) => Answer;
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", request: async () => ({}), requestDetailed: async (cmd: EngineCommand) => (sent.push(cmd), answer(cmd)) } };
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };

const { useStore } = await import("../store");
const { useToast } = await import("../toast");
const { useBuildCheck, runBuildCheck, answerConsent, cancelBuildCheck, revokeBuildConsent, buildOnSave, followEngineState, noteBuildEdit, resetBuildCheck } = await import("./buildStore");
const { applyDiagnosticsEvent, marksOf } = await import("./diagStore");

const tick = () => new Promise((r) => setTimeout(r, 0));
const types = () => sent.map((c) => c.type);
const javac = (p: Partial<Diagnostic> = {}): Diagnostic => ({ line: 12, column: 17, endLine: 12, endColumn: 17, severity: "error", message: "cannot find symbol", source: "javac", ...p });
const APP = "src/main/java/acme/App.java";
const run = (p: Partial<BuildCheckEvent>): BuildCheckEvent => ({ type: "build_check", runId: 1, tool: "gradle", command: "./gradlew -q --offline --console=plain compileJava compileTestJava", state: "running", startedAt: "2026-12-21T00:00:00Z", files: [], errors: 0, warnings: 0, ...p });

let allowed = false;
let runId = 0;
function project(root: string, buildCheck: Partial<NonNullable<ReviewState["buildCheck"]>> | null = {}) {
  useStore.setState((s) => ({ state: { ...s.state, project: { path: root, root, name: "acme", branch: "main" }, buildCheck: buildCheck ? { tool: "gradle", command: "./gradlew -q compileJava", allowed, running: false, ...buildCheck } : undefined } as unknown as ReviewState }));
}

beforeEach(() => {
  sent.length = 0;
  allowed = false;
  runId = 0;
  resetBuildCheck();
  useToast.setState({ text: null });
  answer = (cmd) => {
    if (cmd.type === "build_check") return allowed ? { ok: true, reply: run({ runId: ++runId }) } : { ok: false, error: "build_check_needs_consent: allow this project's build first", code: "build_check_needs_consent" };
    if (cmd.type === "build_check_consent") {
      allowed = cmd.allow;
      return { ok: true, reply: { type: "result", ok: true } };
    }
    return { ok: true, reply: { type: "result", ok: true } };
  };
  project("/work/acme");
});

describe("consent (§85.5)", () => {
  it("the first check of a project asks; Allow sends the consent and then the check", async () => {
    await runBuildCheck();
    expect(types()).toEqual(["build_check"]);
    expect(useBuildCheck.getState().asking).toBe(true);
    await answerConsent(true);
    expect(types()).toEqual(["build_check", "build_check_consent", "build_check"]);
    expect(sent[1]).toEqual({ type: "build_check_consent", allow: true });
    expect(useBuildCheck.getState()).toMatchObject({ asking: false, busy: false, run: { runId: 1, state: "running" } });
  });

  it("Cancel closes the question and runs nothing", async () => {
    await runBuildCheck();
    await answerConsent(false);
    expect(types()).toEqual(["build_check"]);
    expect(useBuildCheck.getState().asking).toBe(false);
  });

  it("a consent the engine could not keep says so and leaves the question open", async () => {
    await runBuildCheck();
    answer = () => ({ ok: false, error: "build_check_consent_failed: EACCES", code: "build_check_consent_failed" });
    await answerConsent(true);
    expect(useBuildCheck.getState()).toMatchObject({ asking: true, busy: false });
    expect(useToast.getState().text).toBeTruthy();
  });

  it("revoking sends allow: false and stops the check on save", async () => {
    allowed = true;
    project("/work/acme", { allowed: true });
    await runBuildCheck();
    await revokeBuildConsent();
    expect(sent.at(-1)).toEqual({ type: "build_check_consent", allow: false });
    sent.length = 0;
    buildOnSave(APP);
    expect(sent).toEqual([]);
  });

  it("an unavailable build says why in a toast, no question", async () => {
    answer = () => ({ ok: false, error: "build_check_unavailable: the project has no Gradle wrapper (gradlew)", code: "build_check_unavailable" });
    await runBuildCheck();
    expect(useBuildCheck.getState().asking).toBe(false);
    expect(useToast.getState().text).toBe("This project has no gradlew");
  });
});

describe("runs (§85.3)", () => {
  it("shows the latest runId only; its files mark the editor until the next answered run", () => {
    applyDiagnosticsEvent(run({ runId: 2 }));
    expect(applyDiagnosticsEvent(run({ runId: 1, state: "cancelled" }))).toBe(true);
    expect(useBuildCheck.getState().run?.runId).toBe(2);
    expect(marksOf(APP).list).toEqual([]);
    applyDiagnosticsEvent(run({ runId: 2, state: "failed", errors: 1, files: [{ path: APP, diagnostics: [javac()] }] }));
    expect(marksOf(APP)).toEqual({ list: [javac()], dim: false });
    applyDiagnosticsEvent(run({ runId: 3, state: "cancelled" }));
    expect(marksOf(APP).list).toHaveLength(1);
  });

  it("a run the engine stopped showing (its end never came) settles; a restarted engine's runs are taken", () => {
    allowed = true;
    applyDiagnosticsEvent(run({ runId: 4 }));
    followEngineState({ running: false }); // a state from before the run started
    expect(useBuildCheck.getState().run?.state).toBe("running");
    followEngineState({ running: true });
    followEngineState({ running: false });
    expect(useBuildCheck.getState().run).toMatchObject({ runId: 4, state: "cancelled" });
    applyDiagnosticsEvent(run({ runId: 1 }));
    applyDiagnosticsEvent(run({ runId: 1, state: "failed", files: [{ path: APP, diagnostics: [javac()] }] }));
    expect(marksOf(APP).list).toHaveLength(1);
  });

  it("a run whose engine stopped before it ever said running settles once the treeVersion moves", () => {
    applyDiagnosticsEvent(run({ runId: 9 }));
    followEngineState({ running: false });
    expect(useBuildCheck.getState().run?.state).toBe("running");
    followEngineState({ running: false }, true);
    expect(useBuildCheck.getState().run).toMatchObject({ runId: 9, state: "cancelled" });
  });

  it("another project drops the question", async () => {
    await runBuildCheck();
    expect(useBuildCheck.getState().asking).toBe(true);
    project("/work/other");
    followEngineState(undefined);
    expect(useBuildCheck.getState().asking).toBe(false);
  });

  it("dims a file's marks once the editor changed it", () => {
    applyDiagnosticsEvent(run({ runId: 1, state: "failed", files: [{ path: APP, diagnostics: [javac()] }] }));
    noteBuildEdit(APP);
    noteBuildEdit("src/Other.java"); // no marks: nothing to dim
    expect(marksOf(APP).dim).toBe(true);
    expect(useBuildCheck.getState().edited).toEqual({ [APP]: true });
    applyDiagnosticsEvent(run({ runId: 2, state: "ok" }));
    expect(marksOf(APP)).toEqual({ list: [], dim: false });
  });

  it("another project's runs are not shown", () => {
    applyDiagnosticsEvent(run({ runId: 1, state: "failed", files: [{ path: APP, diagnostics: [javac()] }] }));
    project("/work/other");
    expect(marksOf(APP).list).toEqual([]);
  });

  it("Stop sends build_check_cancel", async () => {
    cancelBuildCheck();
    await tick();
    expect(types()).toEqual(["build_check_cancel"]);
  });
});

describe("on save (§85.5)", () => {
  it("never before the user ran the check in this project", () => {
    allowed = true;
    project("/work/acme", { allowed: true });
    buildOnSave(APP);
    expect(sent).toEqual([]);
  });

  it("after the first check: a .java / .kt save runs it again, quietly; another kind of file, an unavailable build or another project does not", async () => {
    allowed = true;
    project("/work/acme", { allowed: true });
    await runBuildCheck();
    sent.length = 0;
    buildOnSave(APP);
    buildOnSave("src/main/kotlin/acme/App.kt");
    buildOnSave("src/a.ts");
    buildOnSave("build.gradle.kts");
    await tick();
    expect(types()).toEqual(["build_check", "build_check"]);
    project("/work/acme", { allowed: true, unavailable: "the project has no Gradle wrapper (gradlew)" });
    buildOnSave(APP);
    project("/work/other", { allowed: true });
    buildOnSave(APP);
    expect(types()).toHaveLength(2);
  });
});
