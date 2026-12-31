// §85.10 on Windows — ESLint's consent: the header's button asks (never the app by itself), 허용 sends lint_consent and the
// engine's state that says allowed asks about the shown files again, 취소 sends nothing, a consent the engine could not
// keep says so, and an older engine (unknown_command) hides the button; the offer and the question as drawn.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EngineCommand, ReviewState } from "@reviewgate/engine";

type Answer = { ok: true; reply: unknown } | { ok: false; error: string; code?: string };
const sent: EngineCommand[] = [];
let answer: (cmd: EngineCommand) => Answer;
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", request: async () => ({}), requestDetailed: async (cmd: EngineCommand) => (sent.push(cmd), answer(cmd)) } };
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };

const { initI18n } = await import("../i18n");
const { useStore } = await import("../store");
const { useToast } = await import("../toast");
const { useLintConsent, askLintConsent, answerLintConsent, revokeLintConsent, resetLintConsent, followLintRoot } = await import("./lintStore");
const diag = await import("./diagStore");

const ROOT = "/work/acme";
function project(lint: Partial<NonNullable<ReviewState["lint"]>> | null) {
  useStore.setState((s) => ({ state: { ...s.state, project: { path: ROOT, root: ROOT, name: "acme", branch: "main" }, lint: lint ? { config: "eslint.config.mjs", version: "9.9.0", allowed: false, ts: true, ...lint } : undefined } as unknown as ReviewState }));
}

beforeEach(() => {
  sent.length = 0;
  answer = () => ({ ok: true, reply: { type: "result", ok: true } });
  resetLintConsent();
  diag.resetDiagnostics();
  useToast.setState({ text: null });
  useStore.setState({ settings: { languageServer: true } as never });
  project({});
});
afterAll(() => initI18n("en", "darwin"));

describe("ESLint's consent (§85.10)", () => {
  it("the button asks; 허용 sends lint_consent, and the state that says allowed asks about the shown files again", async () => {
    diag.openLive("src/a.ts", "let a = 1;", ROOT);
    sent.length = 0;
    askLintConsent();
    expect(useLintConsent.getState().asking).toBe(true);
    await answerLintConsent(true);
    expect(sent).toEqual([{ type: "lint_consent", allow: true }]);
    expect(useLintConsent.getState()).toMatchObject({ asking: false, busy: false });
    const before = useStore.getState().state.lint;
    project({ allowed: true });
    diag.followLint(useStore.getState().state.lint, before);
    await new Promise((r) => setTimeout(r, diag.SEND_MS + 20));
    expect(sent.at(-1)).toMatchObject({ type: "file_diagnostics", path: "src/a.ts", text: "let a = 1;" });
  });

  it("another project opened while the question is open closes it: it was about the project before", () => {
    askLintConsent();
    followLintRoot(ROOT);
    expect(useLintConsent.getState().asking).toBe(true);
    followLintRoot("/work/other");
    expect(useLintConsent.getState().asking).toBe(false);
    followLintRoot(ROOT); // back: not asked again by itself
    expect(useLintConsent.getState().asking).toBe(false);
  });

  it("취소 closes the question and sends nothing", async () => {
    askLintConsent();
    await answerLintConsent(false);
    expect(sent).toEqual([]);
    expect(useLintConsent.getState().asking).toBe(false);
  });

  it("a consent the engine could not keep says so and leaves the question open", async () => {
    answer = () => ({ ok: false, error: "lint_consent_failed: EACCES", code: "lint_consent_failed" });
    askLintConsent();
    await answerLintConsent(true);
    expect(useLintConsent.getState()).toMatchObject({ asking: true, busy: false });
    expect(useToast.getState().text).toContain("EACCES");
  });

  it("허용 취소 (Settings) sends allow: false; the state that says so drops ESLint's marks at once", async () => {
    project({ allowed: true });
    diag.openLive("src/a.ts", "var a = 1;", ROOT);
    const v = (sent.at(-1) as { version: string }).version;
    diag.applyDiagnosticsEvent({ type: "diagnostics", path: "src/a.ts", version: v, source: "eslint", status: "ok", diagnostics: [{ line: 1, column: 1, endLine: 1, endColumn: 4, severity: "error", message: "Unexpected var", source: "eslint", code: "no-var" }] });
    expect(diag.marksOf("src/a.ts").list).toHaveLength(1);
    await revokeLintConsent();
    expect(sent.at(-1)).toEqual({ type: "lint_consent", allow: false });
    const before = useStore.getState().state.lint;
    project({ allowed: false });
    diag.followLint(useStore.getState().state.lint, before);
    expect(diag.marksOf("src/a.ts").list).toEqual([]);
  });

  it("an older engine: no ESLint button from then on", async () => {
    answer = () => ({ ok: false, error: "unknown_command: lint_consent", code: "unknown_command" });
    askLintConsent();
    await answerLintConsent(true);
    expect(useLintConsent.getState()).toMatchObject({ asking: false, unsupported: true });
    expect(useToast.getState().text).toBeNull();
  });
});

describe("the offer and the question as drawn (§85.10)", () => {
  it("ESLint with the config in its tooltip; off with the reason while ESLint is not installed", async () => {
    initI18n("ko", "win32");
    const { LintOfferView, LintConsentView } = await import("./DiagnosticsBar");
    const on = renderToStaticMarkup(createElement(LintOfferView, { config: "eslint.config.mjs", unavailable: false }));
    expect(on).toContain(">ESLint</button>");
    expect(on).toContain("이 프로젝트의 ESLint(eslint.config.mjs)로 검사해요");
    expect(on).not.toContain("disabled");
    const off = renderToStaticMarkup(createElement(LintOfferView, { config: "eslint.config.mjs", unavailable: true }));
    expect(off).toContain("disabled");
    expect(off).toContain("이 프로젝트에 ESLint가 설치되어 있지 않아요 — 의존성을 먼저 설치해 주세요");
    const ask = renderToStaticMarkup(createElement(LintConsentView, { config: ".eslintrc.json", busy: false }));
    expect(ask).toContain("이 프로젝트의 ESLint를 실행할까요?");
    expect(ask).toContain("ESLint는 프로젝트의 설정 파일(.eslintrc.json)과 그 플러그인을 실행해요. 믿을 수 있는 프로젝트에서만 허용하세요.");
    expect(ask).toContain(">허용</button>");
    expect(ask).toContain(">취소</button>");
  });

  it("the question opens on 취소: Return or Space alone never runs the project's ESLint; 허용 stays blue", async () => {
    const { LintConsentView } = await import("./DiagnosticsBar");
    const ask = renderToStaticMarkup(createElement(LintConsentView, { config: ".eslintrc.json", busy: false }));
    const tag = (label: string) => new RegExp(`<button[^>]*>${label}</button>`).exec(ask)?.[0] ?? "";
    expect(tag("취소")).toContain("autofocus");
    expect(tag("허용")).not.toContain("autofocus");
    expect(tag("허용")).toContain('class="primary"');
    expect(tag("허용")).toContain("data-no-default");
  });
});
