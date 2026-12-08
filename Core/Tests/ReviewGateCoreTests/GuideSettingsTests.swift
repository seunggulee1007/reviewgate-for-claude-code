import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79.7 on the Mac: the guide's settings as stored, what `hello` carries, and the Settings index.
@Suite struct GuideSettingsTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "GuideSettingsTests.\(UUID().uuidString)")! }

    @Test func unsetSettingsReadAsTheirDefaults() {
        let d = defaults()
        #expect(AppSettings.guideAuto(defaults: d))
        #expect(AppSettings.guideKnownLanguages(defaults: d).isEmpty)
        #expect(AppSettings.guideKnownDetail(defaults: d) == .risks)
        #expect(AppSettings.guideShowInDiff(defaults: d))
        d.set("verbose", forKey: AppSettings.Key.guideKnownDetail)   // an unknown value: the default
        #expect(AppSettings.guideKnownDetail(defaults: d) == .risks)
        d.set("off", forKey: AppSettings.Key.guideKnownDetail)
        #expect(AppSettings.guideKnownDetail(defaults: d) == .off)
    }

    @Test func knownLanguagesKeepTheTablesOrderAndOnlyItsIds() {
        let d = defaults()
        AppSettings.setGuideKnownLanguages(["kotlin", "cobol", "java", "java"], defaults: d)
        #expect(AppSettings.guideKnownLanguages(defaults: d) == ["java", "kotlin"])
        // "이 언어는 잘 알아요": added once; an unknown id or one already known changes nothing.
        #expect(AppSettings.addGuideKnownLanguage("python", defaults: d))
        #expect(!AppSettings.addGuideKnownLanguage("python", defaults: d))
        #expect(!AppSettings.addGuideKnownLanguage("cobol", defaults: d))
        #expect(AppSettings.guideKnownLanguages(defaults: d) == ["java", "kotlin", "python"])
        d.set(["swift", 3, "go"] as [Any], forKey: AppSettings.Key.guideKnownLanguages)   // a hand-edited list: not all strings
        #expect(AppSettings.guideKnownLanguages(defaults: d).isEmpty)
    }

    /// Settings is open (it read java); a diff's "이 언어는 잘 알아요" adds python; a checkbox in Settings then turns kotlin
    /// on and java off — python stays (the list as stored now, not the pane's copy).
    @Test func aCheckboxChangesItsLanguageInTheListAsStoredNow() {
        let d = defaults()
        AppSettings.setGuideKnownLanguages(["java"], defaults: d)
        #expect(AppSettings.addGuideKnownLanguage("python", defaults: d))
        AppSettings.setGuideKnownLanguage("kotlin", known: true, defaults: d)
        AppSettings.setGuideKnownLanguage("java", known: false, defaults: d)
        #expect(AppSettings.guideKnownLanguages(defaults: d) == ["kotlin", "python"])
        AppSettings.setGuideKnownLanguage("kotlin", known: true, defaults: d)   // twice: once
        AppSettings.setGuideKnownLanguage("go", known: false, defaults: d)   // not there: nothing
        AppSettings.setGuideKnownLanguage("cobol", known: true, defaults: d)   // not in the table: nothing
        #expect(AppSettings.guideKnownLanguages(defaults: d) == ["kotlin", "python"])
    }

    @Test func theUILanguageIsKoreanOnlyForAKoreanApp() {
        #expect(GuideUILanguage.of(appLanguage: "ko") == .ko)
        #expect(AppSettings.guideUILanguage(appLanguage: "ko-KR") == .ko)
        #expect(AppSettings.guideUILanguage(appLanguage: "en") == .en)
        #expect(AppSettings.guideUILanguage(appLanguage: "ja") == .en)
        #expect(AppSettings.guideUILanguage(appLanguage: nil) == .en)
    }

    @Test func helloCarriesTheGuideSettingsAndTheAppsLanguage() {
        let d = defaults()
        d.set(false, forKey: AppSettings.Key.guideAuto)
        AppSettings.setGuideKnownLanguages(["java"], defaults: d)
        d.set("off", forKey: AppSettings.Key.guideKnownDetail)
        d.set(false, forKey: AppSettings.Key.guideShowInDiff)   // the client's own: never sent
        let hello = AppSettings.engineSettings(defaults: d)
        #expect(hello.guideAuto == false)
        #expect(hello.guideKnownLanguages == ["java"])
        #expect(hello.guideKnownDetail == "off")
        #expect(hello.uiLanguage == "en" || hello.uiLanguage == "ko")
        var settings = EngineSettings()
        AppSettings.applyGuideSettings(to: &settings, defaults: defaults(), appLanguage: "ko-KR")
        #expect(settings.guideAuto == true)
        #expect(settings.guideKnownLanguages == [])
        #expect(settings.guideKnownDetail == "risks")
        #expect(settings.uiLanguage == "ko")
    }

    @Test func settingsFindsTheGuideGroupInReview() {
        for id in ["guideAuto", "guideKnownLanguages", "guideKnownDetail", "guideShowInDiff"] {
            let entry = SettingsCatalog.entry(id)
            #expect(entry?.pane == .review, "\(id)")
            #expect(entry?.section == "Guide", "\(id)")
            #expect(SettingsCatalog.applies(id) == .immediately, "\(id)")
        }
        #expect(SettingsCatalog.search("Languages I know").map(\.id) == ["guideKnownLanguages", "guideKnownDetail"])
        #expect(SettingsCatalog.search("guide").map(\.id).contains("guideShowInDiff"))
    }
}
