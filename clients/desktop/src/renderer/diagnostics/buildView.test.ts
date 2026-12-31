// §85.5 on Windows — the compile check as drawn: 컴파일 검사 with the command in its tooltip (off with the reason), while it
// runs a spinner, "컴파일 중…" and 중지, then "컴파일 오류 없음" for a moment, the errors, a failure's or a timeout's tail
// (folded, copyable), nothing for a cancelled run; the consent question with the command; Settings' 허용 취소.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BuildCheckEvent, BuildCheckState, Diagnostic } from "@reviewgate/engine";
import { initI18n } from "../i18n";

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };
  (globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", copyText: async () => undefined } };
  initI18n("ko", "win32");
});
afterAll(() => initI18n("en", "darwin"));

const COMMAND = "./gradlew -q --offline --console=plain compileJava compileTestJava";
const check = (p: Partial<BuildCheckState> = {}): BuildCheckState => ({ tool: "gradle", command: COMMAND, allowed: true, running: false, ...p });
const run = (p: Partial<BuildCheckEvent>): BuildCheckEvent => ({ type: "build_check", runId: 1, tool: "gradle", command: COMMAND, state: "running", startedAt: "2026-12-21T00:00:00Z", files: [], errors: 0, warnings: 0, ...p });
const javac = (p: Partial<Diagnostic> = {}): Diagnostic => ({ line: 12, column: 17, endLine: 12, endColumn: 17, severity: "error", message: "cannot find symbol", source: "javac", ...p });
const NOW = Date.parse("2026-12-21T00:00:10Z");

async function header(p: { check?: BuildCheckState; run?: BuildCheckEvent | null; done?: BuildCheckEvent | null; list?: Diagnostic[]; now?: number }): Promise<string> {
  const { BuildHeaderView } = await import("./DiagnosticsBar");
  return renderToStaticMarkup(createElement(BuildHeaderView, { check: p.check ?? check(), run: p.run ?? null, done: p.done ?? null, list: p.list ?? [], open: false, now: p.now ?? NOW }));
}

describe("the compile check in a Java / Kotlin file's header (§85.5)", () => {
  it("컴파일 검사 says what it runs; nothing counted before a check", async () => {
    const html = await header({});
    expect(html).toContain(">컴파일 검사</button>");
    expect(html).toContain(`프로젝트의 Gradle/Maven으로 컴파일해서 오류를 찾아요 — ${COMMAND}`);
    expect(html).not.toContain("오류 0");
    expect(html).not.toContain("disabled");
  });

  it("is off with the reason when the build cannot run here", async () => {
    const html = await header({ check: check({ unavailable: "the Gradle wrapper has not downloaded gradle-8.5-bin yet — build the project once in a terminal" }) });
    expect(html).toContain("disabled");
    expect(html).toContain('title="Gradle이 아직 내려받아지지 않았어요 — 터미널에서 한 번 빌드해 주세요"');
  });

  it("while it runs: a spinner, 컴파일 중… and 중지 — also when another window started it", async () => {
    for (const html of [await header({ run: run({}) }), await header({ check: check({ running: true }) })]) {
      expect(html).toContain("spinner");
      expect(html).toContain("컴파일 중…");
      expect(html).toContain('data-testid="Stop build check"');
      expect(html).toContain('title="컴파일 검사 중지"');
      expect(html).not.toContain("Run build check");
    }
  });

  it("ok: 컴파일 오류 없음 for a moment", async () => {
    const ok = run({ state: "ok", finishedAt: "2026-12-21T00:00:08Z" });
    expect(await header({ run: ok, done: ok })).toContain("컴파일 오류 없음");
    expect(await header({ run: ok, done: ok, now: NOW + 10_000 })).not.toContain("컴파일 오류 없음");
  });

  it("failed with files: the file's count, the project's errors, the totals in the button's tooltip", async () => {
    const failed = run({ state: "failed", finishedAt: "2026-12-21T00:00:08Z", errors: 3, warnings: 1, files: [{ path: "A.java", diagnostics: [javac()] }, { path: "B.java", diagnostics: [] }] });
    const html = await header({ run: failed, done: failed, list: [javac()] });
    expect(html).toContain("오류 1 · 경고 0");
    expect(html).toContain("컴파일 오류 3개");
    expect(html).toContain("파일 2개에 오류 3개, 경고 1개");
    expect(html).toContain("마지막 검사: 오류 3개, 경고 1개");
  });

  it("failed with a tail: 빌드가 실패했어요; timeout: 180초 안에 끝나지 않아 멈췄어요; cancelled: nothing", async () => {
    expect(await header({ run: run({ state: "failed", tail: "FAILURE: Build failed" }) })).toContain("빌드가 실패했어요");
    expect(await header({ run: run({ state: "timeout", tail: "…" }) })).toContain("180초 안에 끝나지 않아 멈췄어요");
    const cancelled = await header({ run: run({ state: "cancelled" }) });
    expect(cancelled).not.toContain("Build check result");
    expect(cancelled).toContain(">컴파일 검사</button>");
  });
});

describe("the build's own words", () => {
  it("are folded under the header, monospace and copyable, for a failure that explained nothing or a timeout", async () => {
    const { BuildTailView } = await import("./DiagnosticsBar");
    const failed = renderToStaticMarkup(createElement(BuildTailView, { run: run({ state: "failed", tail: "Could not resolve com.example:lib:1.0" }), running: false }));
    expect(failed).toContain("<details");
    expect(failed).not.toContain("open");
    expect(failed).toContain('<pre class="mono">Could not resolve com.example:lib:1.0</pre>');
    expect(failed).toContain("빌드가 실패했어요 — 출력의 마지막 줄");
    expect(failed).toContain("Copy build output");
    const timeout = renderToStaticMarkup(createElement(BuildTailView, { run: run({ state: "timeout", tail: "> Task :compileJava" }), running: false }));
    expect(timeout).toContain("180초가 지나 멈췄어요");
    expect(renderToStaticMarkup(createElement(BuildTailView, { run: run({ state: "failed", files: [{ path: "A.java", diagnostics: [javac()] }], errors: 1 }), running: false }))).toBe("");
    expect(renderToStaticMarkup(createElement(BuildTailView, { run: run({ state: "failed", tail: "x" }), running: true }))).toBe("");
  });
});

describe("the consent question and Settings", () => {
  it("asks in plain words with the command in monospace: 허용하고 검사 / 취소", async () => {
    const { BuildConsentView } = await import("./DiagnosticsBar");
    const html = renderToStaticMarkup(createElement(BuildConsentView, { command: COMMAND, busy: false }));
    expect(html).toContain("이 프로젝트의 빌드를 실행할까요?");
    expect(html).toContain("컴파일 검사는 프로젝트의 빌드 스크립트(Gradle/Maven)를 실행해요. 믿을 수 있는 프로젝트에서만 허용하세요.");
    expect(html).toContain(`<pre class="mono diag-command">${COMMAND}</pre>`);
    expect(html).toContain("설정 › 리뷰 › 코드 탐색에서 취소할 수 있어요");
    expect(html).toContain(">허용하고 검사</button>");
    expect(html).toContain(">취소</button>");
  });

  it("opens on 취소: Return or Space alone never runs the project's build; 허용하고 검사 stays blue", async () => {
    const { BuildConsentView } = await import("./DiagnosticsBar");
    const html = renderToStaticMarkup(createElement(BuildConsentView, { command: COMMAND, busy: false }));
    const tag = (label: string) => new RegExp(`<button[^>]*>${label}</button>`).exec(html)?.[0] ?? "";
    expect(tag("취소")).toContain("autofocus");
    expect(tag("허용하고 검사")).not.toContain("autofocus");
    expect(tag("허용하고 검사")).toContain('class="primary"');
    expect(tag("허용하고 검사")).toContain("data-no-default");
  });

  it("Settings lists the allowed check with 허용 취소, and says when it is not allowed yet", async () => {
    const { BuildConsentRow } = await import("../components/settings/GeneralTab");
    const allowed = renderToStaticMarkup(createElement(BuildConsentRow, { command: COMMAND, allowed: true }));
    expect(allowed).toContain("컴파일 검사 허용됨");
    expect(allowed).toContain(">허용 취소</button>");
    expect(allowed).toContain(COMMAND);
    const not = renderToStaticMarkup(createElement(BuildConsentRow, { command: COMMAND, allowed: false }));
    expect(not).toContain("컴파일 검사 아직 허용 안 됨");
    expect(not).not.toContain("허용 취소");
  });

  it("Settings lists ESLint apart: allowed with 허용 취소, or not yet, with the config it reads (§85.10)", async () => {
    const { LintConsentRow } = await import("../components/settings/GeneralTab");
    const allowed = renderToStaticMarkup(createElement(LintConsentRow, { config: "eslint.config.mjs", allowed: true }));
    expect(allowed).toContain("ESLint 허용됨");
    expect(allowed).toContain(">허용 취소</button>");
    expect(allowed).toContain("eslint.config.mjs");
    const not = renderToStaticMarkup(createElement(LintConsentRow, { config: "eslint.config.mjs", allowed: false }));
    expect(not).toContain("ESLint 아직 허용 안 됨");
    expect(not).not.toContain("허용 취소");
  });
});
