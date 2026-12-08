import SwiftUI
import ReviewGateCore

// MARK: guide — docs/PROTOCOL.md §79.7 on the Mac: Settings › Review › Guide.

/// Settings › Review › Guide (§79.7): write a guide after each turn, the languages the user knows and what their files get,
/// and whether the diff shows the guide.
struct GuideSettingsSection: View {
    @AppStorage(AppSettings.Key.guideAuto) private var auto = true
    @AppStorage(AppSettings.Key.guideKnownDetail) private var knownDetail = GuideKnownDetail.risks.rawValue
    @AppStorage(AppSettings.Key.guideShowInDiff) private var showInDiff = true
    @State private var known: Set<String> = Set(AppSettings.guideKnownLanguages())
    @State private var picking = false

    var body: some View {
        Section("Guide") {
            Toggle(isOn: $auto) { SettingLabel("guideAuto") }
                .accessibilityIdentifier("Settings guide auto")
                .settingAnchor("guideAuto")
            LabeledContent {
                Button(knownSummary) { picking = true }
                    .help("Pick the languages you read fluently")
                    .accessibilityIdentifier("Settings guide languages")
                    .popover(isPresented: $picking, arrowEdge: .bottom) { languagePicker }
            } label: {
                SettingLabel("guideKnownLanguages")
            }
            .settingAnchor("guideKnownLanguages")
            Picker(selection: $knownDetail) {
                Text("Risks only").tag(GuideKnownDetail.risks.rawValue)
                Text("No guide").tag(GuideKnownDetail.off.rawValue)
            } label: { SettingLabel("guideKnownDetail") }
            .disabled(known.isEmpty)
            .help(known.isEmpty ? Text("Pick the languages you know first") : Text("What a file in a language you know gets"))
            .accessibilityIdentifier("Settings guide known detail")
            .settingAnchor("guideKnownDetail")
            Toggle(isOn: $showInDiff) { SettingLabel("guideShowInDiff") }
                .accessibilityIdentifier("Settings guide in diff")
                .settingAnchor("guideShowInDiff")
        }
        // The stored list is the truth: "이 언어는 잘 알아요" in a diff may add one while this pane is open (its summary
        // follows), and a checkbox changes only its own language in it.
        .onAppear { reloadKnown() }
        .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification)) { _ in reloadKnown() }
        .onChange(of: auto) { _, _ in Self.push() }
        .onChange(of: knownDetail) { _, _ in Self.push() }
    }

    private func reloadKnown() {
        let stored = Set(AppSettings.guideKnownLanguages())
        if stored != known { known = stored }
    }

    /// A checkbox: its language in or out of the list as stored now, then every window's engine.
    private func setKnown(_ id: String, _ on: Bool) {
        AppSettings.setGuideKnownLanguage(id, known: on)
        reloadKnown()
        Self.push()
    }

    /// "Java, Kotlin" — or "None".
    private var knownSummary: String {
        let names = GuideLanguage.all.filter { known.contains($0.id) }.map(\.name)
        guard !names.isEmpty else { return String(localized: "None") }
        return names.count > 3 ? names.prefix(3).joined(separator: ", ") + " +\(names.count - 3)" : names.joined(separator: ", ")
    }

    private var languagePicker: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(GuideLanguage.all, id: \.id) { language in
                    Toggle(isOn: Binding(get: { known.contains(language.id) }, set: { on in setKnown(language.id, on) })) {
                        Text(verbatim: language.name)
                    }
                    .toggleStyle(.checkbox)
                }
            }
            .padding(12)
        }
        .frame(width: 220, height: 320)
        .accessibilityIdentifier("Settings guide language list")
    }

    /// Every window's engine gets the guide's settings; the windows show by them at once.
    private static func push() {
        for store in WorkbenchRegistry.shared.allStores { store.pushGuideSettings() }
    }
}
