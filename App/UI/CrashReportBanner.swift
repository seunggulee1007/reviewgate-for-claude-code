import SwiftUI
import AppKit
import ReviewGateCore

// MARK: crash-report
/// The previous run crashed: macOS's own dialog sends its report to Apple only. At launch the newest ReviewGate crash report
/// not offered yet (`CrashReportOffer`, Core) becomes one notice at the top of every window — "Send Error" opens a GitHub
/// issue with the masked report and the diagnostics filled in, "Copy Full Report" copies all of it, "Close" hides it.
@MainActor @Observable
final class CrashReportController {
    static let shared = CrashReportController()

    private(set) var report: CrashReport?
    private var checked = false

    /// Once, from `applicationDidFinishLaunching` — not in a headless run or a screenshot tour.
    func checkAtLaunch() {
        guard !checked else { return }
        checked = true
        let env = ProcessInfo.processInfo.environment
        guard env["REVIEWGATE_SCREENSHOT_TOUR"]?.isEmpty ?? true, env["REVIEWGATE_PROJECT"]?.isEmpty ?? true else { return }
        Task.detached(priority: .utility) {
            let found = CrashReportOffer.next()
            await MainActor.run { self.report = found }
        }
    }

    func close() { report = nil }

    /// The issue page with the crash filled in; the notice goes (it was sent).
    func send(store: AppState?) {
        guard let report else { return }
        Task { @MainActor in
            let draft = IssueDraft.crash(report, diagnostics: await LogActions.diagnosticsText(store: store))
            NSWorkspace.shared.open(draft.url(newIssue: HelpLinks.newIssue))
            self.report = nil
        }
    }

    /// Everything, untrimmed, on the clipboard; the notice stays for "Send Error".
    func copyFullReport(store: AppState?) {
        guard let report else { return }
        Task { @MainActor in
            let draft = IssueDraft.crash(report, diagnostics: await LogActions.diagnosticsText(store: store))
            Clipboard.copy(draft.fullText, toast: String(localized: "Full report copied"))
        }
    }
}

/// Top of every window after a crash: "ReviewGate가 지난번에 예기치 않게 종료됐어요" — Send Error / Copy Full Report / Close.
struct CrashReportBanner: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store
    private var controller: CrashReportController { CrashReportController.shared }

    var body: some View {
        if let report = controller.report {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("ReviewGate quit unexpectedly last time").font(.callout)
                        Text(verbatim: "\(report.headline) · ReviewGate \(report.appVersion ?? "?") (\(report.buildVersion ?? "?"))")
                            .font(.caption).foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.tail)
                    }
                    Spacer(minLength: 8)
                    Button("Send Error") { controller.send(store: store) }
                        .help("Opens a new GitHub issue with the crash filled in — review it, then submit")
                        .accessibilityIdentifier("Crash report send")
                    Button("Copy Full Report") { controller.copyFullReport(store: store) }
                        .help("Copies the whole report (home folders and identifiers masked) and the diagnostics")
                        .accessibilityIdentifier("Crash report copy")
                    Button("Close") { controller.close() }
                        .help("Hide this notice — this crash is not brought up again")
                        .accessibilityIdentifier("Crash report close")
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Color.orange.wash(colorScheme, light: 0.10, dark: 0.18))   // the other banners' wash
                Divider()
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Crash report banner")
        }
    }
}
