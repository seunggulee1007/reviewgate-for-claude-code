/**
 * MARK: crash-report — the last run's crash notice as it renders (react-dom/server, props only): the title, what crashed,
 * Send Error / Copy Full Report / Close with their tooltips, and the Korean words (ko.json from the Mac's strings).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CrashNotice } from "../../shared/ipc";
import type { CrashNoticeActions } from "./CrashNotice";

let View: FunctionComponent<{ notice: CrashNotice; actions: CrashNoticeActions }>;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32" } };
  View = (await import("./CrashNotice")).CrashNoticeView;
});

afterAll(async () => {
  (await import("../i18n")).initI18n("en", "win32");
});

const noop = () => undefined;
const notice: CrashNotice = { headline: "uncaughtException: TypeError: boom", version: "0.6.2" };
const html = () => renderToStaticMarkup(createElement(View, { notice, actions: { send: noop, copy: noop, close: noop } })).replace(/&#x27;/g, "'");
const testIds = (h: string) => [...h.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]);

describe("the crash notice", () => {
  it("says the app quit, what crashed, and offers Send Error first — every button with its tooltip", () => {
    const h = html();
    expect(h).toContain("ReviewGate quit unexpectedly last time");
    expect(h).toContain("uncaughtException: TypeError: boom · ReviewGate 0.6.2");
    expect(testIds(h)).toEqual(["Crash notice", "Crash notice detail", "Crash report send", "Crash report copy", "Crash report close"]);
    expect(h).toContain('title="Opens a new GitHub issue with the crash filled in — review it, then submit"');
    expect(h).toContain('title="Copies the whole report (home folders and identifiers masked) and the diagnostics"');
    expect(h).toContain('title="Hide this notice — this crash is not brought up again"');
  });

  it("speaks Korean with the Mac's words", async () => {
    (await import("../i18n")).initI18n("ko", "win32");
    const h = html();
    expect(h).toContain("ReviewGate가 지난번에 예기치 않게 종료됐어요");
    expect(h).toContain(">오류 보내기<");
    expect(h).toContain(">전체 보고서 복사<");
    expect(h).toContain(">닫기<");
  });
});
