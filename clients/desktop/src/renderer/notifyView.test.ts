/** MARK: wave4b w4-notify — Settings › 알림 as it renders on Windows: one switch per group and where to look in the OS (§39.6). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AppSettings } from "../shared/ipc";
import { initI18n } from "./i18n";

let Section: FunctionComponent<{ settings: AppSettings; patch: (p: Partial<AppSettings>) => void }>;
let Banner: FunctionComponent;
let Sounds: FunctionComponent<{ settings: AppSettings; patch: (p: Partial<AppSettings>) => void }>;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async () => ({ ok: true, reply: {} }),
      setSettings: async () => ({}),
      notify: async () => true,
      onEvent: () => () => undefined,
      openNotificationSettings: async () => true,
      platform: "win32",
    },
  };
  const m = await import("./components/NotificationNotices");
  Section = m.NotificationGroupsSection;
  Banner = m.NotificationTroubleBanner;
  Sounds = m.NotificationSoundRows;
  initI18n("ko", "win32");
});
afterAll(() => initI18n("en", "darwin"));

describe("Settings › 알림 (Windows)", () => {
  it("three switches, on by default, and where Windows hides notifications", () => {
    const out = renderToStaticMarkup(createElement(Section, { settings: { notifications: true } as AppSettings, patch: () => undefined }));
    expect(out).toContain("허용 요청·질문·계획");
    expect(out).toContain("작업이 끝났을 때");
    expect(out).toContain("그 밖의 알림 (오류·side question·다른 세션·서브에이전트)");
    expect(out.match(/ checked=""/g)?.length).toBe(3);
    expect(out).toContain("알림이 안 보이면: Windows 설정 › 시스템 › 알림에서 ReviewGate와 방해 금지(집중 지원)를 확인하세요.");
    expect(out).toContain('data-testid="Open notification settings"');
  });

  it("a switch turned off stays off; with notifications off they are disabled", () => {
    const off = renderToStaticMarkup(createElement(Section, { settings: { notifications: true, notifyTurnEnd: false } as AppSettings, patch: () => undefined }));
    expect(off.match(/ checked=""/g)?.length).toBe(2);
    const all = renderToStaticMarkup(createElement(Section, { settings: { notifications: false } as AppSettings, patch: () => undefined }));
    expect(all.match(/disabled=""/g)?.length).toBe(3);
  });

  it("§39.7 a sound per kind, in the Mac's words — distinct out of the box; off with Play a sound", () => {
    const out = renderToStaticMarkup(createElement(Sounds, { settings: { notifications: true } as AppSettings, patch: () => undefined }));
    expect(out).toContain(">소리<");
    for (const title of ["허용 요청·계획", "질문", "작업이 끝났을 때", "오류·사용량 한도·로그인으로 멈췄을 때"]) expect(out).toContain(title);
    expect(out).not.toContain("앱 업데이트"); // no OS notification for an update on Windows
    // Before Settings has read Windows' sounds, each default pick is listed (and selected).
    for (const name of ["Windows Notify Calendar", "Windows Notify Messaging", "tada", "Windows Critical Stop"]) expect(out).toContain(`<option value="${name}" selected="">${name}</option>`);
    expect(out).toContain('<option value="default">기본</option>');
    expect(out).toContain('<option value="none">없음</option>');
    expect(out).toContain("기본(Windows 알림 소리)이나 없음을 고르거나");
    expect(out.match(/disabled=""/g)?.length).toBe(4); // only the separators
    const none = renderToStaticMarkup(createElement(Sounds, { settings: { notifications: true, notificationSounds: { error: "none" } } as AppSettings, patch: () => undefined }));
    expect(none).toContain('title="없음을 골랐어요 — 들려줄 소리가 없어요"');
    const off = renderToStaticMarkup(createElement(Sounds, { settings: { notifications: true, notificationSound: false } as AppSettings, patch: () => undefined }));
    expect(off).toContain('title="고르려면 ‘소리 재생’을 켜세요"');
    expect(off.match(/disabled=""/g)?.length).toBe(12); // each picker, its ▶ and its separator
  });

  it("the window says nothing until the OS refused a notification", () => {
    expect(renderToStaticMarkup(createElement(Banner))).toBe("");
  });
});
