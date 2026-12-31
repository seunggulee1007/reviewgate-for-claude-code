// §85.2 / §85.10 on Windows — the editor's header as drawn: nothing before an answer, the language server's and ESLint's
// state when they do not answer, "오류 N · 경고 M" of both (hints not counted, "+ 더 있어요"), and the list with each
// problem's place and source.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Diagnostic } from "@reviewgate/engine";
import { initI18n } from "../i18n";
import { allMarks, noAnswer, type Live } from "./diagModel";

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };
  (globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32" } };
  initI18n("ko", "win32");
});
afterAll(() => initI18n("en", "darwin"));

const d = (p: Partial<Diagnostic>): Diagnostic => ({ line: 1, column: 1, endLine: 1, endColumn: 2, severity: "error", message: "m", source: "ts", ...p });

/** The header and the list as the editor of src/a.ts draws them (the wrappers pick the store's `live` for their path). */
async function draw(live: { path: string; diagnostics: Diagnostic[] } & Record<string, unknown>, listOpen = false): Promise<{ header: string; list: string }> {
  const { DiagnosticsHeaderView, ProblemListView } = await import("./DiagnosticsBar");
  const mine = live.path === "src/a.ts" ? ({ eslint: noAnswer(), ...live } as unknown as Live) : null;
  return {
    header: renderToStaticMarkup(createElement(DiagnosticsHeaderView, { live: mine, open: listOpen })),
    list: listOpen && mine ? renderToStaticMarkup(createElement(ProblemListView, { list: allMarks(mine) })) : "",
  };
}

describe("the editor's header (§85.2)", () => {
  it("says nothing before the first answer, off or unavailable", async () => {
    for (const status of ["waiting", "off", "unavailable"]) expect((await draw({ path: "src/a.ts", version: "1", status, diagnostics: [], truncated: false })).header).toBe("");
  });

  it("starting: says so in the header", async () => {
    const { header } = await draw({ path: "src/a.ts", version: "1", status: "starting", diagnostics: [], truncated: false });
    expect(header).toContain("언어 서버 시작 중…");
    expect(header).not.toContain("오류 0");
  });

  it("counts errors and warnings, not hints, and says when there are more", async () => {
    const list = [d({}), d({ severity: "warning" }), d({ severity: "warning" }), d({ severity: "info" })];
    const { header } = await draw({ path: "src/a.ts", version: "1", status: "ok", diagnostics: list, truncated: true });
    expect(header).toContain("오류 1 · 경고 2 + 더 있어요");
    expect(header).toContain('aria-expanded="false"');
    expect(header).toContain("F8");
  });

  it("timeout / failed: a quiet warning whose tooltip says why, the last count kept", async () => {
    const { header } = await draw({ path: "src/a.ts", version: "1", status: "timeout", diagnostics: [d({})], truncated: false });
    expect(header).toContain("언어 서버가 제때 답하지 않았어요");
    expect(header).toContain("오류 1 · 경고 0");
    const failed = await draw({ path: "src/a.ts", version: "1", status: "failed", diagnostics: [], truncated: false });
    expect(failed.header).toContain("언어 서버를 쓸 수 없어요");
  });

  it("counts ESLint's problems with the language server's, and says when ESLint did not answer (§85.10)", async () => {
    const eslint = { ...noAnswer(), answered: "1", status: "ok", diagnostics: [d({ severity: "warning", source: "eslint", code: "no-var" })], truncated: false };
    const { header, list } = await draw({ path: "src/a.ts", version: "1", status: "ok", diagnostics: [d({})], truncated: false, eslint }, true);
    expect(header).toContain("오류 1 · 경고 1");
    expect(list).toContain('eslint(no-var)</span><span class="diag-pos">· 1:1</span>');
    const late = await draw({ path: "src/a.ts", version: "1", status: "ok", diagnostics: [], truncated: false, eslint: { ...eslint, status: "timeout" } });
    expect(late.header).toContain("ESLint가 30초 안에 끝나지 않았어요");
    expect(late.header).toContain("오류 0 · 경고 1");
    const failed = await draw({ path: "src/a.ts", version: "1", status: "ok", diagnostics: [], truncated: false, eslint: { ...noAnswer(), status: "failed", error: "ESLint: 9.9.0\nError: Cannot find module 'eslint-plugin-acme'" } });
    expect(failed.header).toContain("ESLint를 실행하지 못했어요\nESLint: 9.9.0");
    // With the language server off only ESLint answers: its count alone.
    const alone = await draw({ path: "src/a.ts", version: "1", status: "off", diagnostics: [], truncated: false, eslint });
    expect(alone.header).toContain("오류 0 · 경고 1");
  });

  it("another file's answer is not this header's", async () => {
    expect((await draw({ path: "src/b.ts", version: "1", status: "ok", diagnostics: [d({})], truncated: false })).header).toBe("");
  });
});

describe("the problems list", () => {
  it("is drawn only while open, each problem with its source and place", async () => {
    const live = { path: "src/a.ts", version: "1", status: "ok", diagnostics: [d({ line: 12, column: 5, code: "2322", message: "Type 'string' is not assignable\nmore" })], truncated: false };
    expect((await draw(live, false)).list).toBe("");
    const { list } = await draw(live, true);
    expect(list).toContain('<span class="diag-source truncate">ts(2322)</span><span class="diag-pos">· 12:5</span>');
    expect(list).toContain("Type &#x27;string&#x27; is not assignable</span>");
    expect(list).toContain("12행 5열");
  });

  it("a long ESLint rule never takes the message's place: the source shrinks apart from the place, the tooltip has it all", async () => {
    const eslint = { ...noAnswer(), answered: "1", status: "ok", diagnostics: [d({ line: 6, column: 9, severity: "warning", source: "eslint", code: "@typescript-eslint/no-unused-vars", message: "'unused' is assigned a value but never used." })], truncated: false };
    const { list } = await draw({ path: "src/a.ts", version: "1", status: "ok", diagnostics: [], truncated: false, eslint }, true);
    expect(list).toContain('<span class="diag-message truncate">&#x27;unused&#x27; is assigned a value but never used.</span>');
    expect(list).toContain('<span class="diag-source truncate">eslint(@typescript-eslint/no-unused-vars)</span><span class="diag-pos">· 6:9</span>');
    expect(list).toContain("eslint(@typescript-eslint/no-unused-vars)\n&#x27;unused&#x27; is assigned a value but never used.");
  });

  it("an empty list says so", async () => {
    const { list } = await draw({ path: "src/a.ts", version: "1", status: "ok", diagnostics: [], truncated: false }, true);
    expect(list).toContain("이 파일에는 문제가 없어요");
  });
});
