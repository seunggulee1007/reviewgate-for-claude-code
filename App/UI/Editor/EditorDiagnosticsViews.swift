import SwiftUI
import AppKit
import ReviewGateCore

// MARK: diagnostics — docs/PROTOCOL.md §85.2 / §85.5 / §85.10: what the editor's header says of the file's problems — the
// language server's and ESLint's state, "오류 N · 경고 M" that opens the list, the ESLint button, the compile check's button,
// run and result — and the consents the check and ESLint ask for. Core's `DiagnosticsStore` decides; this shows it.

/// Beside the file's name: the language server's state and the counts, a click on them lists the problems.
struct DiagnosticsSummary: View {
    @Environment(AppState.self) private var store
    let path: String
    let narrow: Bool
    /// Where a problem of this file goes; nil: the editor's caret.
    var reveal: ((Diagnostic) -> Void)? = nil
    @State private var listed = false

    var body: some View {
        let diagnostics = store.diagnostics
        let marks = diagnostics.marks(for: path)
        let others = DiagnosticsFiles.isBuilt(path) ? diagnostics.otherBuildFiles(than: path) : []
        HStack(spacing: 6) {
            if let status = diagnostics.liveStatus(for: path), let words = DiagnosticsText.status(status) {
                Group {
                    if status == .starting {
                        HStack(spacing: 4) {
                            ProgressView().controlSize(.mini)
                            if !narrow { Text(verbatim: words) }
                        }
                    } else {
                        Image(systemName: "bolt.horizontal.circle").foregroundStyle(.secondary)
                    }
                }
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize()
                .help(words)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: words))
                .accessibilityIdentifier("Language server status")
            }
            // §85.10: ESLint's timeout or failure — its marks dimmed, its own first line in the tooltip.
            if let words = LintText.status(diagnostics.answer("eslint", for: path)) {
                Image(systemName: "exclamationmark.bubble").foregroundStyle(.secondary)
                    .font(.caption)
                    .fixedSize()
                    .help(words)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: words))
                    .accessibilityIdentifier("ESLint status")
            }
            if diagnostics.offersLint(for: path) { LintOfferButton() }
            if !marks.problems.isEmpty || !others.isEmpty {
                Button { listed.toggle() } label: { counts(marks) }
                    .buttonStyle(.plain)
                    .fixedSize()
                    .help(help(marks))
                    .accessibilityLabel(Text(verbatim: DiagnosticsText.fileCounts(errors: marks.errors, warnings: marks.warnings)))
                    .accessibilityIdentifier("Problems count")
                    .popover(isPresented: $listed, arrowEdge: .bottom) {
                        ProblemsList(path: path, marks: marks, others: others, done: { listed = false }, reveal: reveal)
                    }
            }
        }
    }

    private func counts(_ marks: DiagnosticMarks) -> some View {
        HStack(spacing: 6) {
            if narrow {
                Label { Text(verbatim: "\(marks.errors)") } icon: { Image(systemName: "xmark.octagon.fill") }
                    .foregroundStyle(marks.errors > 0 ? Color.red : .secondary)
                Label { Text(verbatim: "\(marks.warnings)") } icon: { Image(systemName: "exclamationmark.triangle.fill") }
                    .foregroundStyle(marks.warnings > 0 ? Color.yellow : .secondary)
            } else {
                Image(systemName: marks.errors > 0 ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                    .foregroundStyle(marks.errors > 0 ? Color.red : marks.warnings > 0 ? Color.yellow : .secondary)
                Text(verbatim: DiagnosticsText.counts(errors: marks.errors, warnings: marks.warnings))
                if marks.truncated { Text(verbatim: DiagnosticsText.more).foregroundStyle(.secondary) }
            }
        }
        .labelStyle(.titleAndIcon)
        .font(.caption)
        .opacity(marks.dimmed ? 0.55 : 1)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(Color.primary.opacity(0.06), in: Capsule())
    }

    private func help(_ marks: DiagnosticMarks) -> String {
        var lines = [DiagnosticsText.fileCounts(errors: marks.errors, warnings: marks.warnings),
                     String(localized: "Show the problems — F8 goes to the next one, ⇧F8 to the previous")]
        if DiagnosticsFiles.isBuilt(path) {
            if marks.dimmed { lines.append(DiagnosticsText.editedSinceCheck) }
        } else {
            // §85.10: why each source's marks are dimmed — the other's stay as they are.
            let dimmed = ["ts", "eslint"].filter(marks.dimmedSources.contains).compactMap { store.diagnostics.answer($0, for: path) }
            lines += dimmed.compactMap { $0.source == "eslint" ? LintText.status($0) : DiagnosticsText.status($0.status) }
            if dimmed.contains(where: { $0.stale && $0.status == .ok }) { lines.append(DiagnosticsText.editedSinceAnswer) }
        }
        return lines.filter { !$0.isEmpty }.joined(separator: "\n")
    }
}

/// §85.10: the project's ESLint, offered beside the counts while it is not allowed — only this asks; off with the reason.
private struct LintOfferButton: View {
    @Environment(AppState.self) private var store

    var body: some View {
        if let lint = store.diagnostics.lint {
            let why = lint.unavailable.map(LintText.unavailable)
            Button { store.askLintConsent() } label: { Text(verbatim: "ESLint") }
                .controlSize(.small)
                .fixedSize()
                .disabled(why != nil)
                .help(why ?? LintText.help(lint.config))
                .accessibilityIdentifier("ESLint")
        }
    }
}

/// The problems of the file, then (from a compile check) those of other files; a click goes there.
struct ProblemsList: View {
    @Environment(AppState.self) private var store
    let path: String
    let marks: DiagnosticMarks
    let others: [BuildCheckFile]
    let done: () -> Void
    /// Where a problem of this file goes; nil: the editor's caret.
    var reveal: ((Diagnostic) -> Void)? = nil

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                section((path as NSString).lastPathComponent, marks.problems) { problem in
                    if let reveal { reveal(problem) } else { FileEditing.controller(for: store)?.reveal(problem.line, column: problem.column, focus: true) }
                }
                if marks.problems.isEmpty {
                    Text(verbatim: DiagnosticsText.none).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 8)
                }
                if marks.truncated {
                    Text(verbatim: DiagnosticsText.more).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 8)
                }
                ForEach(others, id: \.path) { file in
                    Divider().padding(.vertical, 4)
                    section(file.path, DiagnosticMarks(diagnostics: file.diagnostics).problems) { problem in
                        FileEditing.start(file.path, line: problem.line, column: problem.column, fromReview: false, store: store)
                    }
                }
            }
            .padding(.vertical, 8)
        }
        .frame(width: 440)
        .frame(maxHeight: 340)
        .accessibilityIdentifier("Problems list")
    }

    private func section(_ title: String, _ problems: [Diagnostic], go: @escaping (Diagnostic) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title)
                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.middle)
                .padding(.horizontal, 8).padding(.bottom, 2)
            ForEach(Array(problems.enumerated()), id: \.offset) { _, problem in
                ProblemRow(problem: problem) {
                    done()
                    go(problem)
                }
            }
        }
    }
}

private struct ProblemRow: View {
    let problem: Diagnostic
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: problem.severity == .error ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                    .foregroundStyle(problem.severity == .error ? Color.red : .yellow)
                    .font(.caption)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: problem.message)
                        .font(.callout.monospaced())
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                    Text(verbatim: "\(problem.line):\(problem.column) · \(problem.origin)")
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 3)
            .contentShape(Rectangle())
            .background(Color.primary.opacity(hovered ? 0.08 : 0), in: RoundedRectangle(cornerRadius: 4))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 4)
        .onHover { hovered = $0 }
        .help(String(localized: "Go to line \(problem.line), column \(problem.column)"))
    }
}

/// Under the header of a Java / Kotlin file while the project has a build: 컴파일 검사, its run with 중지, and how it ended.
struct BuildCheckBar: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let narrow: Bool
    @State private var showsOK = false
    @State private var dismissedRun: Int?

    var body: some View {
        let diagnostics = store.diagnostics
        if let build = diagnostics.build, diagnostics.offersBuildCheck {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    if diagnostics.isBuildRunning {
                        ProgressView().controlSize(.small)
                        Text(verbatim: BuildCheckText.running).font(.caption).foregroundStyle(.secondary)
                        Spacer(minLength: 4)
                        Button("Stop", systemImage: "stop.fill") { Task { await store.cancelBuildCheck() } }
                            .labelStyle(IconOnlyIf(on: narrow))
                            .help(String(localized: "Stop the compile check"))
                            .accessibilityIdentifier("Stop compile check")
                    } else {
                        result(diagnostics.finished)
                        Spacer(minLength: 4)
                        let why = build.unavailable.map(BuildCheckText.unavailable)
                        Button { Task { await store.runBuildCheck() } } label: {
                            Label(BuildCheckText.button, systemImage: "hammer")
                        }
                        .labelStyle(IconOnlyIf(on: narrow))
                        .disabled(why != nil)
                        .help(why ?? help(build, diagnostics.finished))
                        .accessibilityIdentifier("Compile check")
                    }
                }
                .controlSize(.small)
                if diagnostics.showsBuildOutput, let tail = visibleTail(diagnostics.finished) {
                    ScrollView {
                        Text(verbatim: tail)
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(6)
                    }
                    .frame(maxHeight: 140)
                    .background(Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.05), in: RoundedRectangle(cornerRadius: 4))
                    .accessibilityIdentifier("Build output")
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .task(id: diagnostics.okAt) {
                // Only what is left of the 3 s after the run ended: another file opened later shows nothing.
                guard let at = diagnostics.okAt, case let left = 3 - Date().timeIntervalSince(at), left > 0 else { showsOK = false; return }
                showsOK = true
                try? await Task.sleep(for: .seconds(left))
                if !Task.isCancelled { showsOK = false }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Compile check bar")
            Divider()
        }
    }

    /// How the last check ended, in words: a failure without problems read and a timeout open the build's own output.
    @ViewBuilder
    private func result(_ run: BuildCheckEvent?) -> some View {
        if let run, run.runId != dismissedRun {
            switch run.state {
            case .ok where showsOK:
                Label(BuildCheckText.ok, systemImage: "checkmark").font(.caption).foregroundStyle(.green)
                    .accessibilityIdentifier("Compile check result")
            case .failed where run.tail != nil, .timeout:
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text(verbatim: run.state == .timeout ? BuildCheckText.timeout : BuildCheckText.failed)
                        .lineLimit(1).truncationMode(.tail)
                    if run.tail?.isEmpty == false {
                        let shows = store.diagnostics.showsBuildOutput
                        Button { store.diagnostics.showsBuildOutput.toggle() } label: { shows ? Text("Hide output") : Text("Show output") }
                            .buttonStyle(.link)
                            .help(String(localized: "The build's own words: the end of what it printed"))
                            .accessibilityIdentifier("Toggle build output")
                    }
                    Button { dismissedRun = run.runId } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless)
                        .help(String(localized: "Dismiss"))
                        .accessibilityLabel("Dismiss")
                }
                .font(.caption)
                .accessibilityIdentifier("Compile check result")
            case .failed:
                Text(verbatim: DiagnosticsText.buildCounts(errors: run.errors, warnings: run.warnings))
                    .font(.caption).foregroundStyle(.secondary)
                    .help(String(localized: "In the whole project — the problems list shows each file"))
                    .accessibilityIdentifier("Compile check result")
            default:
                EmptyView()
            }
        }
    }

    private func visibleTail(_ run: BuildCheckEvent?) -> String? {
        guard let run, run.runId != dismissedRun, run.state == .failed || run.state == .timeout else { return nil }
        return run.tail.flatMap { $0.isEmpty ? nil : $0 }
    }

    private func help(_ build: BuildCheckState, _ run: BuildCheckEvent?) -> String {
        var lines = [BuildCheckText.help(build.command)]
        if let run, let at = run.finishedAt.flatMap(Self.time) {
            lines.append(BuildCheckText.totals(errors: run.errors, warnings: run.warnings, at: at))
        }
        return lines.joined(separator: "\n")
    }

    private static func time(_ iso: String) -> String? {
        let parse = ISO8601DateFormatter()
        parse.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parse.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return nil }
        return date.formatted(date: .omitted, time: .shortened)
    }
}

/// The consent sheet's question: the command it is about.
struct BuildConsentAsk: Identifiable {
    let command: String
    var id: String { command }
}

/// §85.5: "이 프로젝트의 빌드를 실행할까요?" — the command, then allow and check, or cancel.
struct BuildCheckConsentSheet: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let command: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label { Text(verbatim: BuildCheckText.consentTitle).font(.headline) } icon: {
                Image(systemName: "hammer.fill").foregroundStyle(.orange)
            }
            Text(verbatim: BuildCheckText.consentMessage)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: BuildCheckText.consentDetail)
                .font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: command)
                .font(.callout.monospaced())
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8)
                .background(Color.primary.opacity(colorScheme == .dark ? 0.12 : 0.06), in: RoundedRectangle(cornerRadius: 6))
                .accessibilityIdentifier("Build command")
            HStack {
                Spacer()
                Button("Cancel") { store.diagnostics.consent = nil }
                    .keyboardShortcut(.cancelAction)
                    .help(String(localized: "Nothing runs"))
                    .accessibilityIdentifier("Cancel build consent")
                Button(BuildCheckText.allow) { Task { await store.allowBuildCheck() } }
                    .help(String(localized: "Remembered for this project — Settings › Review can take it back"))
                    .accessibilityIdentifier("Allow build check")
            }
        }
        .padding(20)
        .frame(width: 460)
        .accessibilityIdentifier("Build consent")
    }
}

/// Settings › Review: the open projects whose compile check may run, each with its revoke (§85.5).
struct BuildCheckSettingsSection: View {
    var body: some View {
        let stores = WorkbenchRegistry.shared.allStores.filter { $0.diagnostics.build != nil }
        if !stores.isEmpty {
            Section("Compile check") {
                ForEach(Array(stores.enumerated()), id: \.offset) { _, store in
                    BuildCheckConsentRow(store: store)
                }
            }
        }
    }
}

private struct BuildCheckConsentRow: View {
    let store: AppState

    var body: some View {
        let allowed = store.diagnostics.build?.allowed == true
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: store.projectName)
                Text(verbatim: allowed ? BuildCheckText.allowed : String(localized: "Not allowed — the first check asks"))
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Button(BuildCheckText.revoke) { Task { await store.revokeBuildCheck() } }
                .disabled(!allowed)
                .help(allowed ? String(localized: "The project's build no longer runs until you allow it again")
                      : String(localized: "This project's build isn't allowed to run"))
                .accessibilityIdentifier("Revoke build check")
        }
        .help(store.diagnostics.build?.command ?? "")
    }
}

/// The ESLint question's config.
struct LintConsentAsk: Identifiable {
    let config: String
    var id: String { config }
}

/// §85.10: "이 프로젝트의 ESLint를 실행할까요?" — what runs, then allow or cancel; neither is the default button.
struct LintConsentSheet: View {
    @Environment(AppState.self) private var store
    let config: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label { Text(verbatim: LintText.consentTitle).font(.headline) } icon: {
                Image(systemName: "checklist").foregroundStyle(.orange)
            }
            Text(verbatim: LintText.consentMessage(config))
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button("Cancel") { store.diagnostics.lintConsent = nil }
                    .keyboardShortcut(.cancelAction)
                    .help(String(localized: "Nothing runs"))
                    .accessibilityIdentifier("Cancel ESLint consent")
                Button(LintText.allow) { Task { await store.allowLint() } }
                    .help(String(localized: "Remembered for this project — Settings › Review can take it back"))
                    .accessibilityIdentifier("Allow ESLint")
            }
        }
        .padding(20)
        .frame(width: 460)
        .accessibilityIdentifier("ESLint consent")
    }
}

/// Settings › Review: the open projects with an ESLint config, each with its revoke (§85.10).
struct LintSettingsSection: View {
    var body: some View {
        let stores = WorkbenchRegistry.shared.allStores.filter { $0.diagnostics.lint != nil && !$0.diagnostics.lintUnsupported }
        if !stores.isEmpty {
            Section {
                ForEach(stores, id: \.self.lintRowId) { store in   // a row follows its window, not its place
                    LintConsentRow(store: store)
                }
            } header: { Text(verbatim: "ESLint") }
        }
    }
}

private extension AppState {
    var lintRowId: ObjectIdentifier { ObjectIdentifier(self) }
}

private struct LintConsentRow: View {
    let store: AppState

    var body: some View {
        let allowed = store.diagnostics.lint?.allowed == true
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: store.projectName)
                Text(verbatim: allowed ? LintText.allowed : LintText.notAllowed)
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Button(BuildCheckText.revoke) { Task { await store.revokeLint() } }
                .disabled(!allowed)
                .help(allowed ? String(localized: "This project's ESLint no longer runs until you allow it again")
                      : String(localized: "This project's ESLint isn't allowed to run"))
                .accessibilityIdentifier("Revoke ESLint")
        }
        .help(store.diagnostics.lint?.config ?? "")
    }
}
