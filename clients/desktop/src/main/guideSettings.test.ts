// §79.7 the guide's settings: the renderer may write them (known language ids only), and they go out with hello /
// set_settings with the UI language the guide is written in.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "0.3.0", getPath: () => "/tmp/rg-user-data" },
  nativeTheme: { themeSource: "system" },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
}));

import { DEFAULTS, engineSettings } from "./settings";
import { sanitizeSettingsPatch } from "./settingsGuard";
import { initI18n } from "../renderer/i18n";

describe("the guide's settings (§79.7)", () => {
  afterEach(() => initI18n("en-US", "win32"));

  it("write a guide after each turn, no known language and risks only for one, unless set", () => {
    const s = engineSettings({ ...DEFAULTS }, null);
    expect(s.guideAuto).toBe(true);
    expect(s.guideKnownLanguages).toEqual([]);
    expect(s.guideKnownDetail).toBe("risks");
  });

  it("sends what the user chose: unknown ids dropped, each id once, an unknown detail as risks", () => {
    expect(engineSettings({ ...DEFAULTS, guideAuto: false }, null).guideAuto).toBe(false);
    expect(engineSettings({ ...DEFAULTS, guideKnownLanguages: ["java", "klingon", "java", "kotlin"] }, null).guideKnownLanguages).toEqual(["java", "kotlin"]);
    expect(engineSettings({ ...DEFAULTS, guideKnownDetail: "off" }, null).guideKnownDetail).toBe("off");
    expect(engineSettings({ ...DEFAULTS, guideKnownDetail: "all" as never }, null).guideKnownDetail).toBe("risks");
  });

  it("names the UI language: ko for a Korean app, en otherwise", () => {
    initI18n("ko-KR", "win32");
    expect(engineSettings({ ...DEFAULTS }, null).uiLanguage).toBe("ko");
    initI18n("en-GB", "win32");
    expect(engineSettings({ ...DEFAULTS }, null).uiLanguage).toBe("en");
    initI18n("ja-JP", "win32");
    expect(engineSettings({ ...DEFAULTS }, null).uiLanguage).toBe("en");
  });

  it("the renderer may write the switch, known language ids and one of the two details", () => {
    expect(sanitizeSettingsPatch({ guideAuto: false })).toEqual({ patch: { guideAuto: false }, rejected: [] });
    expect(sanitizeSettingsPatch({ guideKnownLanguages: ["java", "python"] })).toEqual({ patch: { guideKnownLanguages: ["java", "python"] }, rejected: [] });
    expect(sanitizeSettingsPatch({ guideKnownLanguages: [] })).toEqual({ patch: { guideKnownLanguages: [] }, rejected: [] });
    expect(sanitizeSettingsPatch({ guideKnownDetail: "off" })).toEqual({ patch: { guideKnownDetail: "off" }, rejected: [] });
    expect(sanitizeSettingsPatch({ guideAuto: "yes" }).rejected).toEqual(["guideAuto"]);
    expect(sanitizeSettingsPatch({ guideKnownLanguages: ["klingon"] }).rejected).toEqual(["guideKnownLanguages"]);
    expect(sanitizeSettingsPatch({ guideKnownLanguages: "java" }).rejected).toEqual(["guideKnownLanguages"]);
    expect(sanitizeSettingsPatch({ guideKnownDetail: "all" }).rejected).toEqual(["guideKnownDetail"]);
  });
});
