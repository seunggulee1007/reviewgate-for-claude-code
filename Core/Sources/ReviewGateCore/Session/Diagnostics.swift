import Foundation
import Observation

// MARK: diagnostics — docs/PROTOCOL.md §85: compile and lint errors in the editor. JS / TS / Vue are checked live by the language
// server, as the user types (§85.1), and by the project's own ESLint once the user allowed it (§85.9); Java / Kotlin by the
// project's own Gradle / Maven build, on demand and after the user allowed it (§85.3). Everything the editor decides is here,
// testable without a window: what was sent at which version, which answer applies — each source's apart (§85.10) — what the
// marks are and how dim, what the header says, and the compile check's and ESLint's consent, and the check's runs and results.

/// Which files take which check.
public enum DiagnosticsFiles {
    private static let live: Set<String> = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "vue"]
    private static let built: Set<String> = ["java", "kt", "kts"]

    private static func ext(_ path: String) -> String { (path as NSString).pathExtension.lowercased() }

    /// §85.1: the language server checks it as the user types.
    public static func isLive(_ path: String) -> Bool { live.contains(ext(path)) }
    /// §85.5: the compile check's button shows over it.
    public static func isBuilt(_ path: String) -> Bool { built.contains(ext(path)) }
    /// §85.5: a save of it checks again (after the first check of the project).
    static func checksOnSave(_ path: String) -> Bool { ["java", "kt"].contains(ext(path)) }

    /// §85.9: the project's ESLint lints it — a TypeScript file only with `lint.ts`, a Vue file only with `lint.vue`.
    public static func isLinted(_ path: String, by lint: LintState) -> Bool {
        switch ext(path) {
        case "ts", "tsx", "mts", "cts": lint.ts
        case "vue": lint.vue
        default: isLive(path)
        }
    }
}

/// The marks one file shows, and how.
public struct DiagnosticMarks: Sendable, Equatable {
    public var diagnostics: [Diagnostic]
    /// The sources (`Diagnostic.source`) whose marks are kept from an answer that may no longer fit: that server failed or
    /// timed out, or the file was edited since its check. Each source apart (§85.10): ESLint's late answer dims only its own.
    public var dimmedSources: Set<String>
    /// More than the engine sent.
    public var truncated: Bool

    /// `dimmed`: every mark given is dimmed.
    public init(diagnostics: [Diagnostic] = [], dimmed: Bool = false, dimmedSources: Set<String> = [], truncated: Bool = false) {
        self.diagnostics = diagnostics
        self.dimmedSources = dimmed ? dimmedSources.union(diagnostics.map(\.source)) : dimmedSources
        self.truncated = truncated
    }

    public static let none = DiagnosticMarks()

    /// This mark is drawn dimmed.
    public func isDimmed(_ diagnostic: Diagnostic) -> Bool { dimmedSources.contains(diagnostic.source) }
    /// Every mark is dimmed: the header's count fades too.
    public var dimmed: Bool { !diagnostics.isEmpty && diagnostics.allSatisfy(isDimmed) }

    /// Hints are not counted (§85.2).
    public var errors: Int { diagnostics.count { $0.severity == .error } }
    public var warnings: Int { diagnostics.count { $0.severity == .warning } }

    /// Errors and warnings in the order a list and F8 go through them: by place.
    public var problems: [Diagnostic] {
        diagnostics.filter { $0.severity != .info }.sorted { ($0.line, $0.column) < ($1.line, $1.column) }
    }

    /// The next (or, `back`, the previous) problem after the caret's line and column, round the end.
    public func next(after line: Int, column: Int, back: Bool = false) -> Diagnostic? {
        let list = problems
        guard !list.isEmpty else { return nil }
        if back { return list.last { ($0.line, $0.column) < (line, column) } ?? list.last }
        return list.first { ($0.line, $0.column) > (line, column) } ?? list.first
    }
}

/// Where a mark goes in the editor's text (§85.2).
public enum DiagnosticPlace {
    /// The characters (UTF-16) a mark underlines; nil: none to underline (past the end, an empty line). An empty range — javac's
    /// — underlines the word at the column, or the whole line (its indentation left out) at column 1; a range of nothing else
    /// takes the character there.
    public static func range(of d: Diagnostic, in text: NSString, lines: TextLineIndex) -> NSRange? {
        guard d.line <= lines.count else { return nil }
        let first = bounds(d.line, text, lines)
        let start = min(first.start + d.column - 1, first.end)
        if d.isEmptyRange, d.column == 1 {
            var from = first.start
            while from < first.end, [0x20, 0x09].contains(text.character(at: from)) { from += 1 }
            return from < first.end ? NSRange(location: from, length: first.end - from) : nil
        }
        if !d.isEmptyRange {
            let last = d.endLine > lines.count ? (start: text.length, end: text.length) : bounds(d.endLine, text, lines)
            let end = min(last.start + max(0, d.endColumn - 1), last.end)
            if end > start { return NSRange(location: start, length: end - start) }
        }
        return word(at: start, text, from: first.start, to: first.end)
    }

    /// The line's first character and the end of its content (before the line break).
    private static func bounds(_ line: Int, _ text: NSString, _ lines: TextLineIndex) -> (start: Int, end: Int) {
        let start = lines.start(ofLine: line)
        var end = start
        while end < text.length, text.character(at: end) != 0x0A { end += 1 }
        return (start, end)
    }

    private static func word(at offset: Int, _ text: NSString, from lineStart: Int, to lineEnd: Int) -> NSRange? {
        func isWord(_ at: Int) -> Bool {
            let c = text.character(at: at)
            return c == 0x5F || c == 0x24 || (UnicodeScalar(c).map { CharacterSet.alphanumerics.contains($0) } ?? false)
        }
        var from = offset, to = offset
        while to < lineEnd, isWord(to) { to += 1 }
        while to > offset, from > lineStart, isWord(from - 1) { from -= 1 }   // only from inside a word
        if to > from { return NSRange(location: from, length: to - from) }
        if offset < lineEnd { return NSRange(location: offset, length: 1) }
        return offset > lineStart ? NSRange(location: offset - 1, length: 1) : nil
    }

    /// The marks of `old` moved onto `new`: those after the changed text move with it (lines, and the column on its last
    /// line), those before stay, those in it stay within the changed lines.
    public static func shifted(_ list: [Diagnostic], from old: String, to new: String) -> [Diagnostic] {
        let prefix = zip(old.utf8, new.utf8).prefix { $0 == $1 }.count
        let limit = min(old.utf8.count, new.utf8.count) - prefix
        let suffix = min(limit, zip(old.utf8.reversed(), new.utf8.reversed()).prefix { $0 == $1 }.count)
        /// The 1-based line and 0-based UTF-16 column of the UTF-8 offset `end`.
        func place(_ text: String, _ end: Int) -> (line: Int, column: Int) {
            let head = text.utf8.prefix(end)
            let start = head.lastIndex(of: 0x0A).map { head.index(after: $0) } ?? head.startIndex
            return (head.count { $0 == 0x0A } + 1, String(decoding: head[start...], as: UTF8.self).utf16.count)
        }
        let first = place(old, prefix).line
        let oldEnd = place(old, old.utf8.count - suffix), newEnd = place(new, new.utf8.count - suffix)
        guard oldEnd != newEnd else { return list }
        func moved(_ line: Int, _ column: Int) -> (Int, Int) {
            if line > oldEnd.line { return (line + newEnd.line - oldEnd.line, column) }
            if line == oldEnd.line, column - 1 >= oldEnd.column { return (newEnd.line, column - oldEnd.column + newEnd.column) }
            return line >= first ? (min(line, newEnd.line), column) : (line, column)
        }
        return list.map { d in
            var d = d
            (d.line, d.column) = moved(d.line, d.column)
            (d.endLine, d.endColumn) = moved(d.endLine, d.endColumn)
            if (d.endLine, d.endColumn) < (d.line, d.column) { (d.endLine, d.endColumn) = (d.line, d.column) }
            return d
        }
    }
}

/// One source's last answer for the edited (or viewed) file: the language server's (`ts`) or ESLint's (`eslint`).
public struct LiveDiagnostics: Sendable, Equatable {
    public var path: String
    public var source: String
    public var status: DiagnosticsStatus
    public var diagnostics: [Diagnostic]
    public var truncated: Bool
    /// Typed since: the marks moved with the lines, dimmed until this source's answer for the new text.
    public var stale = false
    /// `failed`: why (English), as the engine said it.
    public var error: String?

    /// Kept from an answer that may no longer fit.
    public var dimmed: Bool { stale || status == .timeout || status == .failed }
}

/// What became of the edited file's text, for the language server.
enum EditorTextChange: Sendable, Equatable {
    /// Read from disk: opened, or read again.
    case loaded
    /// Typed.
    case edited
    /// The editor went away (saved, discarded or left).
    case closed
}

public enum DiagnosticsText {
    /// "오류 N · 경고 M".
    public static func counts(errors: Int, warnings: Int) -> String {
        String(localized: "\(errors) errors · \(warnings) warnings", bundle: .module)
    }

    /// The header's count, said: it is this file's (the compile check's bar counts the whole build).
    public static func fileCounts(errors: Int, warnings: Int) -> String {
        String(localized: "This file: \(errors) errors · \(warnings) warnings", bundle: .module)
    }

    /// The compile check's bar: the whole build's count.
    public static func buildCounts(errors: Int, warnings: Int) -> String {
        String(localized: "Whole build: \(errors) errors · \(warnings) warnings", bundle: .module)
    }

    public static var more: String { String(localized: "+ more", bundle: .module) }
    public static var none: String { String(localized: "No problems", bundle: .module) }
    public static var starting: String { String(localized: "Starting the language server…", bundle: .module) }
    public static var timeout: String { String(localized: "The language server didn't answer in time", bundle: .module) }
    public static var failed: String { String(localized: "The language server can't be used", bundle: .module) }
    public static var editedSinceCheck: String {
        String(localized: "Edited since the compile check — the lines may have moved", bundle: .module)
    }
    public static var editedSinceAnswer: String {
        String(localized: "Edited since the check — the lines may have moved", bundle: .module)
    }

    /// What the header says of the language server beside the counts; nil: nothing.
    public static func status(_ status: DiagnosticsStatus?) -> String? {
        switch status {
        case .starting: starting
        case .timeout: timeout
        case .failed: failed
        case .ok, .unavailable, nil: nil
        }
    }

    /// The hover over a mark: each message with who found it.
    public static func hover(_ diagnostics: [Diagnostic]) -> String {
        diagnostics.map { "\($0.message)  \($0.origin)" }.joined(separator: "\n\n")
    }

    /// A refusal of §85's commands in the user's words (nil: not one of their own codes).
    public static func refusal(code: String, detail: String) -> String? {
        switch code {
        case "diagnostics_off": String(localized: "The language server is off (Settings › Review)", bundle: .module)
        case "diagnostics_unsupported": String(localized: "The language server doesn't check this file", bundle: .module)
        case "build_check_unavailable": BuildCheckText.unavailable(detail)
        case "build_check_needs_consent": String(localized: "Allow this project's build to run first", bundle: .module)
        case "build_check_consent_failed":
            detail.isEmpty ? String(localized: "Could not remember the permission", bundle: .module)
                : String(localized: "Could not remember the permission: \(detail)", bundle: .module)
        case "lint_consent_failed":   // §85.10
            detail.isEmpty ? String(localized: "Could not save the permission", bundle: .module)
                : String(localized: "Could not save the permission: \(detail)", bundle: .module)
        default: nil
        }
    }
}

public enum BuildCheckText {
    public static var button: String { String(localized: "Compile Check", bundle: .module) }
    public static var running: String { String(localized: "Compiling…", bundle: .module) }
    public static var ok: String { String(localized: "No compile errors", bundle: .module) }
    public static var failed: String { String(localized: "The build failed", bundle: .module) }
    public static var timeout: String { String(localized: "Stopped — it didn't finish within 180 seconds", bundle: .module) }
    public static var consentTitle: String { String(localized: "Run this project's build?", bundle: .module) }
    public static var consentMessage: String {
        String(localized: "The compile check runs the project's build scripts (Gradle/Maven). Allow it only for a project you trust.", bundle: .module)
    }
    /// What the permission lets run, and where it holds.
    public static var consentDetail: String {
        String(localized: "Gradle/Maven runs as it is, so any code in the build scripts can run. The permission is for this project folder only — revoke it in Settings › Review.", bundle: .module)
    }
    public static var allow: String { String(localized: "Allow and Check", bundle: .module) }
    public static var allowed: String { String(localized: "Compile check allowed", bundle: .module) }
    public static var revoke: String { String(localized: "Revoke", bundle: .module) }
    /// The folder tree's dot.
    public static var hasErrors: String { String(localized: "Compile errors", bundle: .module) }

    /// The button's tooltip.
    public static func help(_ command: String) -> String {
        String(localized: "Compiles with the project's Gradle/Maven to find errors — \(command)", bundle: .module)
    }

    /// The project's totals of the last check and when it ran, under the button's tooltip.
    public static func totals(errors: Int, warnings: Int, at time: String) -> String {
        String(localized: "Last check at \(time): \(errors) errors · \(warnings) warnings in the project", bundle: .module)
    }

    /// `state.buildCheck.unavailable` (English) in the user's words.
    public static func unavailable(_ raw: String) -> String {
        if raw.contains("no Gradle wrapper") { return String(localized: "This project has no gradlew", bundle: .module) }
        if raw.contains("mvn is not on PATH") { return String(localized: "mvn can't be found", bundle: .module) }
        if raw.contains("Gradle wrapper has not downloaded") {
            return String(localized: "Gradle hasn't been downloaded yet — build the project once in a terminal", bundle: .module)
        }
        if raw.contains("Maven wrapper has not downloaded") {
            return String(localized: "Maven hasn't been downloaded yet — build the project once in a terminal", bundle: .module)
        }
        if raw.contains("no Gradle or Maven build") { return String(localized: "This project has no Gradle or Maven build", bundle: .module) }
        return raw
    }
}

/// §85.10: what the editor says of the project's ESLint — its button, its question, its state in the header and Settings.
public enum LintText {
    /// The button's tooltip.
    public static func help(_ config: String) -> String {
        String(localized: "Lints with this project's ESLint (\(config))", bundle: .module)
    }
    public static var consentTitle: String { String(localized: "Run this project's ESLint?", bundle: .module) }
    public static func consentMessage(_ config: String) -> String {
        String(localized: "ESLint runs the project's config file (\(config)) and its plugins. Allow it only for a project you trust.", bundle: .module)
    }
    public static var allow: String { String(localized: "Allow ESLint", bundle: .module) }
    public static var allowed: String { String(localized: "ESLint allowed", bundle: .module) }
    public static var notAllowed: String { String(localized: "Not allowed — the editor's ESLint button asks", bundle: .module) }
    public static var timeout: String { String(localized: "ESLint didn't finish within 30 seconds", bundle: .module) }
    public static var failed: String { String(localized: "ESLint couldn't run", bundle: .module) }

    /// What the header says of ESLint's answer beside the counts — with ESLint's own first line when it failed; nil: nothing.
    public static func status(_ answer: LiveDiagnostics?) -> String? {
        switch answer?.status {
        case .timeout: return timeout
        case .failed:
            // ESLint's own words, past its "ESLint: 9.9.0" version line.
            let lines = (answer?.error ?? "").split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            let first = lines.first { !$0.hasPrefix("ESLint:") } ?? lines.first
            return [failed, first].compactMap { $0 }.joined(separator: "\n")
        default: return nil
        }
    }

    /// `state.lint.unavailable` (English) in the user's words.
    public static func unavailable(_ raw: String) -> String {
        if raw.contains("not installed") {
            return String(localized: "ESLint isn't installed in this project — install its dependencies first", bundle: .module)
        }
        return raw
    }
}

/// The window's diagnostics: the edited file's language server and ESLint answers and the project's compile check.
@MainActor
@Observable
public final class DiagnosticsStore {
    /// The last answer of each source (`ts`, `eslint`) for the edited or viewed file — all for one path; each replaces only
    /// its own source's marks (§85.10).
    public private(set) var live: [String: LiveDiagnostics] = [:]
    /// §85.9 `state.lint`: the open project has an ESLint config.
    public private(set) var lint: LintState?
    /// The config the ESLint question asks about; nil: no question.
    public var lintConsent: String?
    /// The engine refused `lint_consent` as unknown (older than §85.9): no ESLint button.
    public private(set) var lintUnsupported = false
    /// `state.buildCheck`: the open project has a Gradle / Maven build.
    public private(set) var build: BuildCheckState?
    /// The latest compile check: running, or how it ended.
    public private(set) var run: BuildCheckEvent?
    /// The last check that ended (not stopped): its problems mark the files until the next one ends.
    public private(set) var finished: BuildCheckEvent?
    /// `finished`'s problems by path.
    public private(set) var buildProblems: [String: [Diagnostic]] = [:]
    /// Files with a compile error (the folder tree's dot).
    public private(set) var buildErrorPaths: Set<String> = []
    /// Files edited in the editor since `finished` ended: their marks are dimmed.
    public private(set) var editedSinceBuild: Set<String> = []
    /// The command the consent sheet asks about; nil: no sheet.
    public var consent: String?
    /// The last check's output (a failure without problems, a timeout) is unfolded; folded again by the next one's end.
    public var showsBuildOutput = false
    /// When the last check that found nothing ended: "컴파일 오류 없음" for 3 s after it — not again on a later file's open.
    public private(set) var okAt: Date?
    /// The engine refused `build_check` as unknown (older than §85): no button.
    public private(set) var buildUnsupported = false

    /// The engine refused `file_diagnostics` as unknown: never sent again (§85.2).
    @ObservationIgnored private(set) var liveUnsupported = false
    /// The user pressed the button in this project: a save checks again (§85.5).
    @ObservationIgnored private(set) var checkedOnce = false
    /// The last `file_diagnostics` sent with text: its file and version.
    /// The last `file_diagnostics` sent: its file (nil: the read-only view's, no text), version and text.
    @ObservationIgnored private(set) var sent: (fileId: Int?, path: String, version: String, text: String)?
    /// The editor's file whose unsaved text the server has: its close always says so (nothing of the view's touches it).
    @ObservationIgnored private(set) var textSentFor: Int?
    /// The engine stopped: the first snapshot with a project after it (the new engine's hello has none) asks again.
    @ObservationIgnored var engineRestarted = false
    /// §73.5's setting: off, the language server's answers no longer apply and only a file ESLint lints is sent (§85.10).
    @ObservationIgnored var languageServerOn = true
    /// The text `live`'s marks are placed for.
    @ObservationIgnored private var shownText: String?
    @ObservationIgnored private var versions = 0
    /// Every client hears every `diagnostics` event (§85.1): this window's versions start with its own nonce.
    @ObservationIgnored private let nonce = String(UUID().uuidString.prefix(8))
    /// The edited text waiting for typing to pause.
    @ObservationIgnored var sendTask: Task<Void, Never>?
    /// The last request: the next one goes once it has been answered.
    @ObservationIgnored private var lastRequest: Task<Void, Never>?
    /// How long typing pauses before the text goes (the engine waits 300 ms more).
    @ObservationIgnored var editDelay: Duration = .milliseconds(150)

    public init() {}

    /// The compile check can be offered: the project has a build, and the engine knows the command.
    public var offersBuildCheck: Bool { build != nil && !buildUnsupported }
    public var isBuildRunning: Bool { run?.state == .running || build?.running == true }

    /// The marks `path` shows in the editor: every source's, the language server's first.
    public func marks(for path: String) -> DiagnosticMarks {
        if DiagnosticsFiles.isLive(path) {
            let shown = live.values.filter { $0.path == path && $0.status != .unavailable }
                .sorted { ($0.source == "ts" ? 0 : 1, $0.source) < ($1.source == "ts" ? 0 : 1, $1.source) }
            let diagnostics = shown.flatMap(\.diagnostics), truncated = shown.contains(where: \.truncated)
            guard !diagnostics.isEmpty || truncated else { return .none }
            return DiagnosticMarks(diagnostics: diagnostics, dimmedSources: Set(shown.filter { $0.dimmed && !$0.diagnostics.isEmpty }.map(\.source)),
                                   truncated: truncated)
        }
        guard let found = buildProblems[path] else { return .none }
        return DiagnosticMarks(diagnostics: found, dimmed: editedSinceBuild.contains(path), truncated: finished?.truncated == true)
    }

    /// The language server's state for `path` the header says, if any.
    public func liveStatus(for path: String) -> DiagnosticsStatus? { answer("ts", for: path)?.status }

    /// `source`'s last answer for `path`, if any.
    public func answer(_ source: String, for path: String) -> LiveDiagnostics? {
        live[source].flatMap { $0.path == path ? $0 : nil }
    }

    /// The path the answers are for.
    var livePath: String? { live.values.first?.path }

    /// §85.10: the project's ESLint answers for `path` too — allowed, usable, and its config lints that kind of file.
    public func lintCovers(_ path: String) -> Bool {
        guard let lint, lint.allowed, lint.unavailable == nil, !lintUnsupported else { return false }
        return DiagnosticsFiles.isLinted(path, by: lint)
    }

    /// §85.10: the header's ESLint button — the project has an ESLint config not allowed yet that lints this kind of file
    /// (JavaScript always, TypeScript with `ts`, Vue with `vue`), and the engine knows the command.
    public func offersLint(for path: String) -> Bool {
        guard let lint, !lint.allowed, !lintUnsupported, !liveUnsupported else { return false }
        return DiagnosticsFiles.isLinted(path, by: lint)
    }

    /// Some source answers `file_diagnostics` for `path`: the language server, or ESLint while §73.5's setting is off.
    func wantsAnswers(_ path: String) -> Bool { languageServerOn || lintCovers(path) }

    /// The other files the last compile check found problems in, by path.
    public func otherBuildFiles(than path: String) -> [BuildCheckFile] {
        buildProblems.filter { $0.key != path && $0.value.contains { $0.severity != .info } }
            .map { BuildCheckFile(path: $0.key, diagnostics: $0.value) }
            .sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
    }

    // MARK: The language server

    func nextVersion(_ file: EditedFile, text: String) -> String {
        versions += 1
        let version = "\(nonce).\(file.id).\(versions)"
        sent = (file.id, file.path, version, text)
        textSentFor = file.id
        return version
    }

    /// A version for the read-only view's request (the file on disk): the marks there stay, dimmed, until it is answered.
    func viewedVersion(_ path: String) -> String {
        versions += 1
        let version = "\(nonce).view.\(versions)"
        sent = (nil, path, version, "")
        shownText = nil
        live = live.filter { $0.value.path == path }.mapValues { kept in
            var kept = kept
            kept.stale = true
            return kept
        }
        return version
    }

    /// One request at a time, in order: each goes once the one before has been answered (the engine answers at once and
    /// reports later), so text already on its way is never read after the close that came after it.
    @discardableResult
    func enqueue(_ request: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let before = lastRequest
        let task = Task { @MainActor in
            await before?.value
            await request()
        }
        lastRequest = task
        return task
    }

    /// A version for the text-less request on close; nothing is applied any more.
    func closingVersion() -> String {
        versions += 1
        sent = nil
        textSentFor = nil
        live = [:]
        shownText = nil
        return "\(nonce).closed.\(versions)"
    }

    /// The answer, applied when it is for the text sent last (§85.1); stale marks stay until then. It replaces its own
    /// source's marks only: the other source's stay, dimmed when they are for older text, until its own answer (§85.10).
    func apply(_ event: DiagnosticsEvent, editing file: EditedFile?) {
        guard let sent, event.path == sent.path, event.version == sent.version else { return }
        if let id = sent.fileId { guard let file, file.id == id, file.path == event.path else { return } }
        let source = event.source
        // Turned off, revoked, unavailable, the file no longer linted: an answer on its way no longer applies.
        guard source != "ts" || languageServerOn, source != "eslint" || lintCovers(event.path) else { return }
        live = live.filter { $0.value.path == event.path }   // another file's answers go
        let kept = live[source]
        switch event.status {
        case .ok:
            let text: String? = sent.fileId == nil ? nil : sent.text   // the read-only view's: placed for the file on disk
            // The other sources' marks are placed for `shownText`: placed for this answer's text too, so one text places all.
            if let text, let shown = shownText, shown != text {
                for (other, var answer) in live where other != source {
                    answer.diagnostics = DiagnosticPlace.shifted(answer.diagnostics, from: shown, to: text)
                    live[other] = answer
                }
            }
            let found = event.diagnostics.map { d in
                var d = d
                d.source = source   // each mark dims with its own answer
                return d
            }
            live[source] = LiveDiagnostics(path: event.path, source: source, status: .ok, diagnostics: found, truncated: event.truncated)
            shownText = text
        case .starting, .timeout, .failed:
            live[source] = LiveDiagnostics(path: event.path, source: source, status: event.status, diagnostics: kept?.diagnostics ?? [],
                                           truncated: kept?.truncated ?? false, stale: kept?.stale == true, error: event.error)
        case .unavailable:
            live[source] = LiveDiagnostics(path: event.path, source: source, status: .unavailable, diagnostics: [], truncated: false)
        }
    }

    /// The editor's text now: marks placed for other text move with its lines and are dimmed.
    func follow(_ text: String) {
        guard !live.isEmpty, shownText != text else { return }
        let shown = shownText
        live = live.mapValues { answer in
            var moved = answer
            // Placed for the file on disk (the read-only view's): dimmed, not moved.
            if let shown { moved.diagnostics = DiagnosticPlace.shifted(moved.diagnostics, from: shown, to: text) }
            moved.stale = true
            return moved
        }
        shownText = text
    }

    /// §73.5's setting: off, no marks of the language server stay and no answer of it on its way applies; ESLint's stay — it
    /// keeps its own consent (§85.9).
    func languageServerTurned(on: Bool) {
        languageServerOn = on
        if !on, live["ts"] != nil { live["ts"] = nil }
    }

    /// `file_diagnostics` was refused: `unknown_command` never asks again; any other refusal of the latest shows nothing
    /// (`diagnostics_off` for a file ESLint skips too, §85.10: nothing said, and the next file is sent all the same).
    func refused(_ code: String?, version: String) {
        if code == "unknown_command" { liveUnsupported = true }
        guard code != nil, sent?.version == version || code == "unknown_command" else { return }
        live = [:]
    }

    // MARK: ESLint (§85.9, §85.10)

    /// True when ESLint became usable here — allowed (in another window too) or no longer unavailable: what is shown is
    /// asked again, so ESLint answers it.
    @discardableResult
    func setLint(_ new: LintState?) -> Bool {
        var new = new
        #if DEBUG
        if let debugLint { new = debugLint }
        #endif
        func usable(_ lint: LintState?) -> Bool { lint?.allowed == true && lint?.unavailable == nil }
        let became = usable(new) && !usable(lint)
        if lint != new { lint = new }
        // Gone, revoked (in another window too), unusable, the file no longer linted (`ts` / `vue` turned off): the engine
        // sends no answer that would clear ESLint's marks.
        if let answer = live["eslint"], !lintCovers(answer.path) { live["eslint"] = nil }
        return became
    }

    /// ESLint answers here: allowed and usable.
    var lintUsable: Bool { lint?.allowed == true && lint?.unavailable == nil }

    #if DEBUG
    /// The screenshot tour's ESLint (`AppState.debugShowLint`): wins over the engine's state while set.
    @ObservationIgnored var debugLint: LintState?
    #endif

    /// The engine took the consent: allowed here until the next state says so too.
    func lintAllowed() { lint?.allowed = true }

    /// The engine forgot the consent: ESLint's marks go at once.
    func lintRevoked() {
        lint?.allowed = false
        if live["eslint"] != nil { live["eslint"] = nil }
    }

    func lintRefusedAsUnknown() {
        lintUnsupported = true
        lintConsent = nil
    }

    // MARK: The compile check

    func setBuild(_ new: BuildCheckState?) {
        var new = new
        #if DEBUG
        if let debugBuild { new = debugBuild }
        #endif
        // The engine no longer runs one (its end was lost): the run stops here too — only on the change, so a snapshot
        // from before the run started, read after its reply, settles nothing.
        if build?.running == true, new?.running != true, var stopped = run, stopped.state == .running {
            stopped.state = .cancelled
            run = stopped
        }
        if build != new { build = new }
    }

    #if DEBUG
    /// The screenshot tour's build (`AppState.debugShowBuildCheck`): wins over the engine's state while set.
    @ObservationIgnored var debugBuild: BuildCheckState?
    #endif

    func buildRefusedAsUnknown() { buildUnsupported = true }

    func checked() { checkedOnce = true }
    func forgetChecked() { checkedOnce = false }

    /// A run's event, the reply or the end. An older run's is dropped — a lower runId that started later is a restarted
    /// engine's, counting from 1 again; a reply that comes after its own end changes nothing.
    /// `unsaved`: the paths with unsaved text in the editor now — their marks are dimmed from the start.
    func runEvent(_ event: BuildCheckEvent, unsaved: Set<String>) {
        if let run {
            if event.runId < run.runId, event.startedAt <= run.startedAt { return }
            if event.runId == run.runId, event.state == .running, run.state != .running { return }
        }
        run = event
        switch event.state {
        case .running, .cancelled: return   // the newer run says what it found
        case .ok, .failed, .timeout: break
        }
        finished = event
        showsBuildOutput = false
        var problems: [String: [Diagnostic]] = [:]
        for file in event.files where !file.diagnostics.isEmpty { problems[file.path, default: []] += file.diagnostics }
        buildProblems = problems
        buildErrorPaths = Set(problems.filter { $0.value.contains { $0.severity == .error } }.keys)
        editedSinceBuild = unsaved.intersection(problems.keys)
        okAt = event.state == .ok ? Date() : nil
    }

    func edited(_ path: String) {
        if buildProblems[path] != nil, !editedSinceBuild.contains(path) { editedSinceBuild.insert(path) }
    }

    /// Another project (or none): nothing of the last one stays.
    func reset() {
        sendTask?.cancel()
        sendTask = nil
        sent = nil
        textSentFor = nil
        live = [:]
        shownText = nil
        lint = nil
        lintConsent = nil
        build = nil
        run = nil
        finished = nil
        buildProblems = [:]
        buildErrorPaths = []
        editedSinceBuild = []
        consent = nil
        okAt = nil
        checkedOnce = false
    }
}

// MARK: - What the app does with it

extension AppState {
    /// The edited file's text changed, was read from disk, or the editor closed (`FileEditorStore.onText`).
    func editorTextChanged(_ file: EditedFile, _ change: EditorTextChange) {
        if change == .edited { diagnostics.edited(file.path) }
        guard DiagnosticsFiles.isLive(file.path), !diagnostics.liveUnsupported else { return }
        if change != .closed, diagnostics.livePath == file.path { diagnostics.follow(fileEditor.text) }
        diagnostics.sendTask?.cancel()
        diagnostics.sendTask = nil
        guard change != .closed else {
            // §85.1: the server forgets the unsaved text — only when it was sent some, to this project.
            guard diagnostics.textSentFor == file.id, projectInfo?.root == file.root else { return }
            let version = diagnostics.closingVersion()
            diagnostics.enqueue { [weak self] in
                guard let self, projectInfo?.root == file.root else { return }   // still this project when its turn comes
                _ = try? await reply(.fileDiagnostics(path: file.path, version: version))
            }
            return
        }
        guard diagnostics.wantsAnswers(file.path) else { return }   // §85.10: the language server off, a file ESLint skips
        let delay = change == .edited ? diagnostics.editDelay : .zero
        diagnostics.sendTask = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled, let self, fileEditor.file?.id == file.id, projectInfo?.root == file.root else { return }
            let text = fileEditor.text
            let version = diagnostics.nextVersion(file, text: text)
            await diagnostics.enqueue { [weak self] in
                guard let self, projectInfo?.root == file.root else { return }   // still this project when its turn comes
                do {
                    _ = try await reply(.fileDiagnostics(path: file.path, version: version, text: text))
                } catch {
                    diagnostics.refused((error as? EngineClientError)?.refusalCode, version: version)
                }
            }.value
        }
    }

    /// §47's read-only view shows a `.ts` … `.vue` file: the file on disk is checked (no text, §85.1) — not while it is edited.
    public func checkViewedFile(_ path: String) {
        // Not while the editor is open — the view stays under it, unseen, and its file is not what the marks are for.
        guard DiagnosticsFiles.isLive(path), !diagnostics.liveUnsupported, fileEditor.file == nil, projectInfo != nil,
              diagnostics.wantsAnswers(path) else { return }
        diagnostics.sendTask?.cancel()
        diagnostics.sendTask = nil
        let version = diagnostics.viewedVersion(path), root = projectInfo?.root
        diagnostics.enqueue { [weak self] in
            guard let self, projectInfo?.root == root else { return }   // still this project when its turn comes
            do {
                _ = try await reply(.fileDiagnostics(path: path, version: version))
            } catch {
                diagnostics.refused((error as? EngineClientError)?.refusalCode, version: version)
            }
        }
    }

    /// The open file asked again (§85.1): a new engine's server knows nothing of it.
    func resendDiagnostics() {
        if let file = fileEditor.file {
            editorTextChanged(file, .loaded)
        } else if let path = codeBrowser.file?.path {
            checkViewedFile(path)
        }
    }

    func diagnosticsArrived(_ event: DiagnosticsEvent) {
        diagnostics.apply(event, editing: fileEditor.file)
        if let file = fileEditor.file, file.path == event.path { diagnostics.follow(fileEditor.text) }   // typed since it was sent
    }

    func buildCheckArrived(_ event: BuildCheckEvent) {
        diagnostics.runEvent(event, unsaved: fileEditor.isUnsaved ? Set(fileEditor.file.map { [$0.path] } ?? []) : [])
    }

    func diagnosticsSnapshotApplied(previous: ReviewState) {
        if state.project?.path != previous.project?.path { diagnostics.reset() }
        diagnostics.setBuild(state.buildCheck)
        let lintUsable = diagnostics.setLint(state.lint)
        if diagnostics.engineRestarted, state.seq > 0, state.project != nil {   // the new engine has the project now
            diagnostics.engineRestarted = false
            resendDiagnostics()
        } else if lintUsable, let shown = fileEditor.file?.path ?? codeBrowser.file?.path, diagnostics.lintCovers(shown) {
            resendDiagnostics()   // §85.10: allowed in another window, or installed since — ESLint answers what is shown
        }
    }

    // MARK: The compile check

    /// "컴파일 검사", and a save after the first one (`fromSave`: never asks for consent). The first time per project the engine
    /// refuses it until the user allowed the build to run: the consent sheet asks.
    public func runBuildCheck(fromSave: Bool = false) async {
        guard let build = diagnostics.build, diagnostics.offersBuildCheck, build.unavailable == nil else { return }
        do {
            let answer = try await reply(.buildCheck)
            diagnostics.checked()
            if case let .buildCheck(event) = answer { buildCheckArrived(event) }
        } catch {
            switch (error as? EngineClientError)?.refusalCode {
            case "build_check_needs_consent": if !fromSave { diagnostics.consent = build.command }
            case "unknown_command": diagnostics.buildRefusedAsUnknown()
            default: if !fromSave { fileEditNotice?(CodeBrowserText.message(error)) }
            }
        }
    }

    /// "허용하고 검사": the consent, then the check.
    public func allowBuildCheck() async {
        diagnostics.consent = nil
        do {
            _ = try await reply(.buildCheckConsent(allow: true))
            await runBuildCheck()
        } catch {
            fileEditNotice?(CodeBrowserText.message(error))
        }
    }

    /// Settings' "허용 취소": the engine forgets the consent and stops a running check; a save no longer checks.
    public func revokeBuildCheck() async {
        diagnostics.forgetChecked()
        do {
            _ = try await reply(.buildCheckConsent(allow: false))
        } catch {
            fileEditNotice?(CodeBrowserText.message(error))
        }
    }

    /// "중지". Refused (the run ended meanwhile, the engine is gone): said quietly, the bar follows the engine's state.
    public func cancelBuildCheck() async {
        do {
            _ = try await reply(.buildCheckCancel)
        } catch {
            fileEditNotice?(CodeBrowserText.message(error))
        }
    }

    // MARK: ESLint (§85.10)

    /// The header's ESLint button: the question — never asked by itself.
    public func askLintConsent() {
        guard let lint = diagnostics.lint, !lint.allowed, lint.unavailable == nil else { return }
        diagnostics.lintConsent = lint.config
    }

    /// "허용": the consent, then what is shown asked again — ESLint answers it too now. Not when the engine's state said
    /// so before the reply came: that state asked already.
    public func allowLint() async {
        diagnostics.lintConsent = nil
        do {
            _ = try await reply(.lintConsent(allow: true))
            let askedAlready = diagnostics.lintUsable
            diagnostics.lintAllowed()
            if !askedAlready { resendDiagnostics() }
        } catch {
            lintConsentRefused(error)
        }
    }

    /// Settings' "허용 취소": the engine forgets the consent and stops ESLint; its marks go.
    public func revokeLint() async {
        do {
            _ = try await reply(.lintConsent(allow: false))
            diagnostics.lintRevoked()
        } catch {
            lintConsentRefused(error)
        }
    }

    private func lintConsentRefused(_ error: Error) {
        if (error as? EngineClientError)?.refusalCode == "unknown_command" { return diagnostics.lintRefusedAsUnknown() }
        fileEditNotice?(CodeBrowserText.message(error))
    }

    /// §85.5: a save of a Java / Kotlin file checks again once the user checked this project.
    func buildCheckAfterSave(_ path: String) {
        guard DiagnosticsFiles.checksOnSave(path), diagnostics.checkedOnce, diagnostics.build?.allowed == true else { return }
        Task { await runBuildCheck(fromSave: true) }
    }
}
