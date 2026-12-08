import Foundation

// MARK: guide — docs/PROTOCOL.md §79.7 on the Mac: the guide's settings. Settings › Review › Guide writes them to the user
// defaults; three go to the engine with `hello` and, live, with `set_settings` (with the app's language as `uiLanguage`),
// one is the client's own ("Show the guide in the diff"). Tested in `GuideSettingsTests`.

extension AppSettings.Key {
    /// Write a guide after each collection (Bool, unset → on).
    public static let guideAuto = "guideAuto"
    /// The `GuideLanguage.id`s the user reads fluently ([String], unset → none).
    public static let guideKnownLanguages = "guideKnownLanguages"
    /// What a file in a known language gets: `GuideKnownDetail` raw value (unset → `risks`).
    public static let guideKnownDetail = "guideKnownDetail"
    /// Client only: the guide's rows and gutter marks in the diff (Bool, unset → on).
    public static let guideShowInDiff = "guideShowInDiff"
}

extension AppSettings {
    public static func guideAuto(defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: Key.guideAuto) as? Bool ?? true
    }

    /// The known languages as stored, in the table's order — unknown ids and repeats left out.
    public static func guideKnownLanguages(defaults: UserDefaults = .standard) -> [String] {
        let stored = Set(defaults.stringArray(forKey: Key.guideKnownLanguages) ?? [])
        return GuideLanguage.all.map(\.id).filter(stored.contains)
    }

    public static func setGuideKnownLanguages(_ ids: [String], defaults: UserDefaults = .standard) {
        let wanted = Set(ids)
        defaults.set(GuideLanguage.all.map(\.id).filter(wanted.contains), forKey: Key.guideKnownLanguages)
    }

    /// "이 언어는 잘 알아요": `id` joins the known languages (an unknown id changes nothing). True when it was added.
    @discardableResult
    public static func addGuideKnownLanguage(_ id: String, defaults: UserDefaults = .standard) -> Bool {
        let known = guideKnownLanguages(defaults: defaults)
        guard GuideLanguage.named(id) != nil, !known.contains(id) else { return false }
        setGuideKnownLanguages(known + [id], defaults: defaults)
        return true
    }

    /// Settings' checkbox for one language: `id` in or out of the list as stored now — never a copy of the list taken when
    /// the pane opened, which would drop a language "이 언어는 잘 알아요" added in a diff meanwhile.
    public static func setGuideKnownLanguage(_ id: String, known: Bool, defaults: UserDefaults = .standard) {
        var ids = guideKnownLanguages(defaults: defaults)
        if known { ids.append(id) } else { ids.removeAll { $0 == id } }
        setGuideKnownLanguages(ids, defaults: defaults)
    }

    public static func guideKnownDetail(defaults: UserDefaults = .standard) -> GuideKnownDetail {
        defaults.string(forKey: Key.guideKnownDetail).flatMap(GuideKnownDetail.init(rawValue:)) ?? .risks
    }

    public static func guideShowInDiff(defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: Key.guideShowInDiff) as? Bool ?? true
    }

    /// §79.7 `uiLanguage`: `ko` when the app's language starts with "ko" (`Bundle.main.preferredLocalizations.first`), else `en`.
    public static func guideUILanguage(appLanguage: String? = Bundle.main.preferredLocalizations.first) -> GuideUILanguage {
        GuideUILanguage.of(appLanguage: appLanguage)
    }

    /// The guide's part of `hello` / `set_settings`: the three settings and the app's language.
    public static func applyGuideSettings(to settings: inout EngineSettings, defaults: UserDefaults = .standard,
                                          appLanguage: String? = Bundle.main.preferredLocalizations.first) {
        settings.guideAuto = guideAuto(defaults: defaults)
        settings.guideKnownLanguages = guideKnownLanguages(defaults: defaults)
        settings.guideKnownDetail = guideKnownDetail(defaults: defaults).rawValue
        settings.uiLanguage = guideUILanguage(appLanguage: appLanguage).rawValue
    }
}
