import Foundation
import Testing
@testable import ReviewGateCore

/// diagnostics: the editor's compile and lint errors (docs/PROTOCOL.md §85) — what goes to the engine at which version, which
/// answer applies, and the compile check's consent, runs and marks.
@Suite @MainActor struct DiagnosticsTests {
    /// The engine as these commands see it.
    @MainActor final class Engine {
        var files: [String: String] = ["src/a.ts": "let a = 1\n", "src/b.js": "var b = 1\n", "src/App.java": "class App {}\n", "notes.md": "x\n"]
        var sent: [EngineCommand] = []
        var diagnosticsOff = false
        var old = false
        var allowed = false
        var lintAllowed = false
        var lintConsentFails = false
        /// Runs as the consent is taken, before its reply: the engine's state may come first.
        var onLintConsent: (@MainActor () -> Void)?
        var runs = 0
        var cancelRefused = false
        /// Requests with text wait here until `release()`.
        var holding = false
        private var held: [CheckedContinuation<Void, Never>] = []

        func release() {
            holding = false
            held.forEach { $0.resume() }
            held = []
        }

        var diagnostics: [EngineCommand] { sent.filter { if case .fileDiagnostics = $0 { true } else { false } } }
        var checks: Int { sent.count { $0 == .buildCheck } }

        func reply(_ command: EngineCommand) async throws -> EngineEvent {
            sent.append(command)
            switch command {
            case let .projectFile(path, _):
                let text = files[path] ?? ""
                return .projectFile(ProjectFileReply(path: path, lines: text.components(separatedBy: "\n"), edit: FileEditInfo(version: "v:\(text)", text: text)))
            case let .saveFile(path, text, _, _):
                files[path] = text
                return .fileSaved(FileSavedReply(path: path, version: "v:\(text)", size: text.utf8.count))
            case let .fileDiagnostics(_, _, text):
                if holding, text != nil { await withCheckedContinuation { held.append($0) } }
                if old { throw EngineClientError.refused("unknown command", code: "unknown_command") }
                if diagnosticsOff { throw EngineClientError.refused("diagnostics_off", code: "diagnostics_off") }
                return .result(id: "r", ok: true, error: nil)
            case .buildCheck:
                if old { throw EngineClientError.refused("unknown command", code: "unknown_command") }
                guard allowed else { throw EngineClientError.refused("build_check_needs_consent", code: "build_check_needs_consent") }
                runs += 1
                return .buildCheck(BuildCheckEvent(id: "r", runId: runs, command: Self.gradle, state: .running))
            case let .buildCheckConsent(allow):
                allowed = allow
                return .result(id: "r", ok: true, error: nil)
            case let .lintConsent(allow):
                if old { throw EngineClientError.refused("unknown command", code: "unknown_command") }
                if lintConsentFails { throw EngineClientError.refused("lint_consent_failed: EACCES", code: "lint_consent_failed") }
                lintAllowed = allow
                if let onLintConsent {
                    onLintConsent()
                    try? await Task.sleep(for: .milliseconds(30))   // the state's own request goes before the reply
                }
                return .result(id: "r", ok: true, error: nil)
            case .buildCheckCancel where cancelRefused:
                throw EngineClientError.refused("no compile check is running", code: "build_check_not_running")
            case .buildCheckCancel, .liveChanges:
                return .result(id: "r", ok: true, error: nil)
            default:
                throw EngineClientError.refused("unknown command", code: "unknown_command")
            }
        }

        static let gradle = "./gradlew -q --offline --console=plain compileJava compileTestJava"
    }

    private func makeApp(_ engine: Engine, build: BuildCheckState? = nil, lint: LintState? = nil) -> AppState {
        let app = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "DiagnosticsTests.\(UUID().uuidString)")!)
        app.replySink = { try await engine.reply($0) }
        app.diagnostics.editDelay = .zero
        app.handle(.state(snapshot(1, build: build, lint: lint)))
        return app
    }

    private func snapshot(_ seq: Int, root: String = "/work/acme", build: BuildCheckState? = nil, lint: LintState? = nil) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = ProjectInfo(path: root, root: root, name: "acme", branch: "main", remoteURL: nil)
        s.buildCheck = build
        s.lint = lint
        return s
    }

    private static let flat = LintState(config: "eslint.config.mjs", version: "9.9.0", allowed: true, ts: true, vue: true)

    private func lintMark(_ line: Int, rule: String? = "no-var", severity: DiagnosticSeverity = .warning) -> Diagnostic {
        Diagnostic(line: line, column: 1, endLine: line, endColumn: 4, severity: severity, message: "e\(line)", code: rule, source: "eslint")
    }

    private func answer(_ app: AppState, _ version: String, _ list: [Diagnostic], source: String = "ts", status: DiagnosticsStatus = .ok,
                        path: String = "src/a.ts", error: String? = nil) {
        app.handle(.diagnostics(DiagnosticsEvent(path: path, version: version, source: source, status: status, diagnostics: list, error: error)))
    }

    private func eventually(_ condition: @MainActor () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(5)) }
    }

    private func error(_ line: Int, _ column: Int = 1, severity: DiagnosticSeverity = .error, source: String = "ts") -> Diagnostic {
        Diagnostic(line: line, column: column, endLine: line, endColumn: column + 3, severity: severity, message: "m\(line)", source: source)
    }

    private func lastVersion(_ engine: Engine) -> (version: String, text: String?)? {
        guard case let .fileDiagnostics(_, version, text)? = engine.diagnostics.last else { return nil }
        return (version, text)
    }

    // MARK: The language server

    @Test func theUnsavedTextGoesWithANewVersionAndCloseForgetsIt() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        #expect(await app.startEditing(path: "src/a.ts", line: 1, fromReview: false) == nil)
        await eventually { engine.diagnostics.count == 1 }
        let opened = try #require(lastVersion(engine))
        #expect(opened.text == "let a = 1\n")
        app.fileEditor.textChanged("let a = 1\nlet b: number = 'x'\n")
        await eventually { engine.diagnostics.count == 2 }
        let typed = try #require(lastVersion(engine))
        #expect(typed.text == "let a = 1\nlet b: number = 'x'\n" && typed.version != opened.version)
        // The same text again (a save's recount) sends nothing.
        app.fileEditor.textChanged("let a = 1\nlet b: number = 'x'\n")
        try await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.count == 2)
        // Discarded: the file on disk is checked again, without text.
        #expect(await app.settleUnsavedEdit(.discard))
        await eventually { engine.diagnostics.count == 3 }
        let closed = try #require(lastVersion(engine))
        #expect(closed.text == nil && ![opened.version, typed.version].contains(closed.version))
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none)
    }

    @Test func onlyTheAnswerForTheTextShownApplies() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let first = try #require(lastVersion(engine)).version
        app.fileEditor.textChanged("let a: string = 1\n")
        await eventually { engine.diagnostics.count == 2 }
        let second = try #require(lastVersion(engine)).version
        // An older version's answer, another file's, are dropped.
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: first, diagnostics: [error(9)])))
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/b.ts", version: second, diagnostics: [error(9)])))
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none)
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: second, diagnostics: [error(1, 8), error(1, 1, severity: .info)], truncated: true)))
        let marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.diagnostics.count == 2 && !marks.dimmed && marks.truncated)
        #expect(marks.errors == 1 && marks.warnings == 0 && marks.problems == [error(1, 8)])   // hints are not counted
        // Starting keeps the marks and says so; a timeout keeps them dimmed; unavailable shows nothing.
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: second, status: .starting)))
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics.count == 2 && app.diagnostics.liveStatus(for: "src/a.ts") == .starting)
        #expect(DiagnosticsText.status(.starting) == DiagnosticsText.starting)
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: second, status: .timeout)))
        #expect(app.diagnostics.marks(for: "src/a.ts").dimmed && app.diagnostics.marks(for: "src/a.ts").diagnostics.count == 2)
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: second, status: .unavailable)))
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none && DiagnosticsText.status(.unavailable) == nil)
    }

    @Test func anotherWindowsVersionsNeverMatch() async throws {
        let engine = Engine(), other = Engine()
        let app = makeApp(engine), second = makeApp(other)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await second.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 && other.diagnostics.count == 1 }
        let mine = try #require(lastVersion(engine)).version, theirs = try #require(lastVersion(other)).version
        #expect(mine != theirs)
        // The other window's answer, heard here too, is not this one's.
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: theirs, diagnostics: [error(1)])))
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none)
    }

    @Test func theCloseGoesAfterTheTextBeforeIt() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        // Text on its way, not yet answered: the close waits for it.
        engine.holding = true
        app.fileEditor.textChanged("let a = 2\n")
        await eventually { engine.diagnostics.count == 2 }
        #expect(await app.settleUnsavedEdit(.discard))
        try await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.count == 2)
        engine.release()
        await eventually { engine.diagnostics.count == 3 }
        #expect(try #require(lastVersion(engine)).text == nil)
        // Text still waiting for typing to pause is never sent once the editor closed.
        app.diagnostics.editDelay = .milliseconds(40)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 4 }
        app.fileEditor.textChanged("let a = 3\n")
        #expect(await app.settleUnsavedEdit(.discard))
        try await Task.sleep(for: .milliseconds(120))
        #expect(engine.diagnostics.count == 5 && lastVersion(engine)?.text == nil)
    }

    @Test func typingMovesTheMarksWithTheirLinesDimmedUntilTheAnswer() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        engine.files["src/a.ts"] = "let a = 1\nlet b = 2\nlet c = 3\n"
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let first = try #require(lastVersion(engine)).version
        app.diagnostics.editDelay = .seconds(5)   // the typing below is not sent yet
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: first, diagnostics: [error(1, 5), error(3, 5)])))
        #expect(!app.diagnostics.marks(for: "src/a.ts").dimmed)
        // Two lines typed above line 3: its mark moves down by two, line 1's stays; both dimmed.
        app.fileEditor.textChanged("let a = 1\nlet b = 2\nx\ny\nlet c = 3\n")
        var marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.dimmed && marks.diagnostics.map(\.line) == [1, 5] && marks.diagnostics.map(\.endLine) == [1, 5])
        // Typing within a line moves nothing, still dimmed; a line removed moves it back up.
        app.fileEditor.textChanged("let a = 10\nlet b = 2\nx\ny\nlet c = 3\n")
        app.fileEditor.textChanged("let a = 10\nlet b = 2\ny\nlet c = 3\n")
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.dimmed && marks.diagnostics.map(\.line) == [1, 4])
        // The answer for the text now: placed for it, not dimmed.
        app.diagnostics.editDelay = .zero
        app.fileEditor.textChanged("let a = 10\nlet b = 2\nlet c = 3\n")
        await eventually { engine.diagnostics.count == 2 }
        let now = try #require(lastVersion(engine)).version
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: now, diagnostics: [error(3, 5)])))
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(!marks.dimmed && marks.diagnostics.map(\.line) == [3])
        #expect(DiagnosticPlace.shifted([error(2)], from: "a\nb\n", to: "a\nb\n") == [error(2)])
        // Typed before it on its line: the column moves.
        #expect(DiagnosticPlace.shifted([error(1, 5)], from: "let a = 1\n", to: "const a = 1\n").map(\.column) == [7])
    }

    @Test func theReadOnlyViewChecksTheFileOnDisk() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        app.checkViewedFile("notes.md")
        app.checkViewedFile("src/a.ts")
        await eventually { engine.diagnostics.count == 1 }
        let viewed = try #require(lastVersion(engine))
        #expect(viewed.text == nil && engine.diagnostics.count == 1)
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: viewed.version, diagnostics: [error(1, 5)])))
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1, 5)] && !app.diagnostics.marks(for: "src/a.ts").dimmed)
        // Read again (a turn ended): the marks stay, dimmed, until the answer.
        app.checkViewedFile("src/a.ts")
        #expect(app.diagnostics.marks(for: "src/a.ts").dimmed)
        await eventually { engine.diagnostics.count == 2 }
        // Edited: the editor's own text goes; the view's marks stay dimmed until its answer.
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: try #require(lastVersion(engine)).version, diagnostics: [error(1, 5)])))
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 3 }
        #expect(lastVersion(engine)?.text == "let a = 1\n" && app.diagnostics.marks(for: "src/a.ts").dimmed)
        // Not while it is edited.
        app.checkViewedFile("src/a.ts")
        try await Task.sleep(for: .milliseconds(20))
        #expect(engine.diagnostics.count == 3)
    }

    @Test func aRestartedEngineIsAskedAgainForTheOpenFile() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        app.fileEditor.textChanged("let a = 2\n")
        await eventually { engine.diagnostics.count == 2 }
        var gone = ReviewState.empty
        gone.seq = 0
        app.handle(.state(gone))
        // The new engine's hello: a state without a project, then the project once it is open again.
        var hello = ReviewState.empty
        hello.seq = 1
        app.handle(.state(hello))
        try await Task.sleep(for: .milliseconds(20))
        #expect(engine.diagnostics.count == 2)
        app.handle(.state(snapshot(2)))
        await eventually { engine.diagnostics.count == 3 }
        // The unsaved text is still in the editor: it goes again, to the new engine.
        #expect(app.fileEditor.file != nil && engine.diagnostics.count == 3 && lastVersion(engine)?.text == "let a = 2\n")
    }

    @Test func theLanguageServerOffClearsTheMarksAndOnAsksAgain() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: try #require(lastVersion(engine)).version, diagnostics: [error(1)])))
        #expect(app.diagnostics.marks(for: "src/a.ts").errors == 1)
        app.updateLanguageServer(false)
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none)
        app.updateLanguageServer(true)
        await eventually { engine.diagnostics.count == 2 }
        #expect(lastVersion(engine)?.text == "let a = 1\n")
    }

    @Test func anotherProjectNeverGetsTheEditedText() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: try #require(lastVersion(engine)).version, diagnostics: [error(1)])))
        // The window shows another project: the editor closes, its marks go, and nothing of it — text or close — goes to
        // the other project's engine.
        app.handle(.state(snapshot(2, root: "/work/other")))
        try await Task.sleep(for: .milliseconds(40))
        #expect(app.fileEditor.file == nil && app.diagnostics.marks(for: "src/a.ts") == .none && engine.diagnostics.count == 1)
    }

    @Test func theViewUnderTheEditorNeverTakesItsPlace() async throws {
        let engine = Engine()
        engine.files["src/b.ts"] = "let b = 1\n"
        let app = makeApp(engine)
        app.checkViewedFile("src/b.ts")   // the read-only view shows b.ts …
        await eventually { engine.diagnostics.count == 1 }
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)   // … and the folder tree's Edit opens a.ts
        await eventually { engine.diagnostics.count == 2 }
        app.handle(.diagnostics(DiagnosticsEvent(path: "src/a.ts", version: try #require(lastVersion(engine)).version, diagnostics: [error(1)])))
        app.fileEditor.textChanged("let a = 2\n")
        await eventually { engine.diagnostics.count == 3 }
        // The view, unseen under the editor, asks again (a turn ended): nothing goes, the editor's marks stay.
        app.checkViewedFile("src/b.ts")
        try await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.count == 3 && app.diagnostics.marks(for: "src/a.ts").errors == 1)
        // The editor's close always tells the server to forget its text.
        #expect(await app.settleUnsavedEdit(.discard))
        await eventually { engine.diagnostics.count == 4 }
        guard case let .fileDiagnostics(path, _, text)? = engine.diagnostics.last else { Issue.record("no close"); return }
        #expect(path == "src/a.ts" && text == nil)
    }

    @Test func aQueuedRequestOfAnotherProjectIsDropped() async throws {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        engine.holding = true
        app.fileEditor.textChanged("let a = 2\n")   // on its way, held
        await eventually { engine.diagnostics.count == 2 }
        app.fileEditor.textChanged("let a = 3\n")   // queued behind it
        try await Task.sleep(for: .milliseconds(20))
        app.handle(.state(snapshot(2, root: "/work/other")))
        engine.release()
        try await Task.sleep(for: .milliseconds(40))
        #expect(engine.diagnostics.count == 2)
    }

    @Test func otherFilesAreNotSent() async {
        let engine = Engine()
        let app = makeApp(engine)
        await app.startEditing(path: "notes.md", line: 1, fromReview: false)
        app.fileEditor.textChanged("y\n")
        try? await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.isEmpty)
    }

    @Test func anOlderEngineIsNeverAskedAgainAndOffShowsNothing() async {
        let engine = Engine()
        engine.diagnosticsOff = true
        let app = makeApp(engine)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none && !app.diagnostics.liveUnsupported)
        engine.old = true
        app.fileEditor.textChanged("1")
        await eventually { app.diagnostics.liveUnsupported }
        let count = engine.diagnostics.count
        app.fileEditor.textChanged("2")
        #expect(await app.settleUnsavedEdit(.discard))
        try? await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.count == count)
    }

    @Test func nextProblemGoesRoundTheFile() {
        let marks = DiagnosticMarks(diagnostics: [error(5, 3), error(2, 1, severity: .warning), error(9, 1, severity: .info)])
        #expect(marks.next(after: 1, column: 1)?.line == 2)
        #expect(marks.next(after: 2, column: 1)?.line == 5)
        #expect(marks.next(after: 5, column: 3)?.line == 2)   // round the end; hints are skipped
        #expect(marks.next(after: 5, column: 3, back: true)?.line == 2)
        #expect(marks.next(after: 1, column: 1, back: true)?.line == 5)
    }

    @Test func aMarkUnderlinesItsRangeOrTheWordAtTheColumn() {
        let text = "class App {\n    int x = foo(1);\n\n\tbar();\n" as NSString
        var lines = TextLineIndex()
        lines.reset(text)
        func underlined(_ d: Diagnostic) -> String? { DiagnosticPlace.range(of: d, in: text, lines: lines).map { text.substring(with: $0) } }
        #expect(underlined(Diagnostic(line: 2, column: 13, endLine: 2, endColumn: 16, message: "m")) == "foo")
        // javac's empty range: the word at the column (also from inside it), the whole line without its indentation at column 1.
        #expect(underlined(Diagnostic(line: 2, column: 14, message: "m", source: "javac")) == "foo")
        #expect(underlined(Diagnostic(line: 2, column: 1, message: "m", source: "javac")) == "int x = foo(1);")
        #expect(underlined(Diagnostic(line: 4, column: 1, message: "m", source: "javac")) == "bar();")
        // Not on a word: the character there; at the line's end the one before; an empty line or past the end: nothing.
        #expect(underlined(Diagnostic(line: 2, column: 16, message: "m", source: "javac")) == "(")
        #expect(underlined(Diagnostic(line: 2, column: 20, endLine: 2, endColumn: 20, message: "m")) == ";")
        #expect(underlined(Diagnostic(line: 3, column: 1, message: "m")) == nil)
        #expect(underlined(Diagnostic(line: 9, column: 1, message: "m")) == nil)
        // Over two lines, and an end past the text.
        #expect(underlined(Diagnostic(line: 1, column: 7, endLine: 2, endColumn: 8, message: "m")) == "App {\n    int")
        #expect(underlined(Diagnostic(line: 4, column: 2, endLine: 7, endColumn: 1, message: "m")) == "bar();\n")
    }

    // MARK: The compile check

    @Test func theFirstCheckAsksForConsentThenRuns() async {
        let engine = Engine()
        let app = makeApp(engine, build: BuildCheckState(command: Engine.gradle))
        #expect(app.diagnostics.offersBuildCheck)
        await app.runBuildCheck()
        #expect(app.diagnostics.consent == Engine.gradle && app.diagnostics.run == nil)
        await app.allowBuildCheck()
        #expect(app.diagnostics.consent == nil && engine.sent.contains(.buildCheckConsent(allow: true)))
        #expect(engine.checks == 2 && app.diagnostics.run?.state == .running && app.diagnostics.isBuildRunning)
    }

    @Test func aRunsEndMarksTheFilesUntilTheNextEnds() async {
        let engine = Engine()
        engine.allowed = true
        let app = makeApp(engine, build: BuildCheckState(command: Engine.gradle, allowed: true))
        await app.runBuildCheck()
        let javac = error(12, 17, source: "javac")
        var failed = BuildCheckEvent(runId: 1, state: .failed, files: [BuildCheckFile(path: "src/App.java", diagnostics: [javac])], errors: 1)
        // An older run's end is dropped.
        app.handle(.buildCheck(BuildCheckEvent(runId: 0, state: .ok)))
        #expect(app.diagnostics.run?.state == .running)
        app.handle(.buildCheck(failed))
        #expect(app.diagnostics.marks(for: "src/App.java").diagnostics == [javac] && app.diagnostics.buildErrorPaths == ["src/App.java"])
        #expect(app.diagnostics.otherBuildFiles(than: "src/Other.java").map(\.path) == ["src/App.java"])
        // The reply that comes after its own run's end changes nothing.
        app.handle(.buildCheck(BuildCheckEvent(runId: 1, state: .running)))
        #expect(app.diagnostics.run?.state == .failed)
        // A problem of another file opens it at its line and column.
        await app.startEditing(path: "src/App.java", line: 12, column: 17, fromReview: false)
        #expect(app.fileEditor.caret.line == 12 && app.fileEditor.caret.column == 17)
        // Edited since: dimmed.
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        #expect(app.fileEditor.caret.column == nil)
        await app.startEditing(path: "src/App.java", line: 12, fromReview: false)
        app.fileEditor.textChanged("class App { }\n")
        #expect(app.diagnostics.marks(for: "src/App.java").dimmed)
        // A stopped run changes nothing; the next one's end replaces the marks.
        await app.runBuildCheck()
        app.handle(.buildCheck(BuildCheckEvent(runId: 2, state: .cancelled)))
        #expect(app.diagnostics.marks(for: "src/App.java").diagnostics == [javac])
        failed.runId = 3
        failed.state = .ok
        failed.files = []
        app.handle(.buildCheck(failed))
        #expect(app.diagnostics.marks(for: "src/App.java") == .none && app.diagnostics.okAt != nil && app.diagnostics.buildErrorPaths.isEmpty)
    }

    @Test func aRestartedEngineCountsRunsAgainAndALostEndSettles() {
        let engine = Engine()
        let app = makeApp(engine, build: BuildCheckState(command: Engine.gradle, allowed: true))
        app.handle(.buildCheck(BuildCheckEvent(runId: 5, state: .running, startedAt: "2026-01-01T10:00:00Z")))
        // A restarted engine counts from 1 again: its run started later, so it is the newer one.
        app.handle(.buildCheck(BuildCheckEvent(runId: 1, state: .running, startedAt: "2026-01-01T10:05:00Z")))
        #expect(app.diagnostics.run?.runId == 1)
        // The engine says nothing runs any more (the end was lost): the bar stops too, the marks stay.
        app.handle(.state(snapshot(2, build: BuildCheckState(command: Engine.gradle, allowed: true, running: true))))
        app.handle(.state(snapshot(3, build: BuildCheckState(command: Engine.gradle, allowed: true))))
        #expect(app.diagnostics.run?.state == .cancelled && !app.diagnostics.isBuildRunning)
        // The engine exits: no spinner, sheet or marks stay.
        app.handle(.buildCheck(BuildCheckEvent(runId: 2, state: .running, startedAt: "2026-01-01T10:06:00Z")))
        app.diagnostics.consent = Engine.gradle
        var gone = ReviewState.empty
        gone.seq = 0
        app.handle(.state(gone))
        #expect(app.diagnostics.run == nil && app.diagnostics.consent == nil && app.diagnostics.build == nil)
    }

    @Test func aRefusedStopIsSaid() async {
        let engine = Engine()
        engine.cancelRefused = true
        let app = makeApp(engine, build: BuildCheckState(command: Engine.gradle, allowed: true))
        var said: [String] = []
        app.fileEditNotice = { said.append($0) }
        await app.cancelBuildCheck()
        #expect(said.count == 1)
    }

    @Test func aSaveChecksAgainOnlyAfterTheFirstCheck() async {
        let engine = Engine()
        engine.allowed = true
        let app = makeApp(engine, build: BuildCheckState(command: Engine.gradle, allowed: true))
        await app.startEditing(path: "src/App.java", line: 1, fromReview: false)
        app.fileEditor.textChanged("class App {}\n\n")
        #expect(await app.saveEditedFile())
        try? await Task.sleep(for: .milliseconds(30))
        #expect(engine.checks == 0)   // never before the button
        await app.runBuildCheck()
        app.fileEditor.textChanged("class App {}\n\n\n")
        #expect(await app.saveEditedFile())
        await eventually { engine.checks == 2 }
        #expect(engine.checks == 2)
        // Revoked: a save no longer checks.
        await app.revokeBuildCheck()
        #expect(engine.sent.contains(.buildCheckConsent(allow: false)))
        app.fileEditor.textChanged("class App {}\n")
        #expect(await app.saveEditedFile())
        try? await Task.sleep(for: .milliseconds(30))
        #expect(engine.checks == 2)
    }

    @Test func anOlderEngineHasNoButtonAndAnotherProjectForgetsTheMarks() async {
        let engine = Engine()
        let app = makeApp(engine, build: BuildCheckState(command: Engine.gradle, allowed: true))
        engine.old = true
        await app.runBuildCheck()
        #expect(!app.diagnostics.offersBuildCheck)
        let other = makeApp(Engine(), build: BuildCheckState(command: Engine.gradle, allowed: true))
        other.handle(.buildCheck(BuildCheckEvent(runId: 1, state: .failed, files: [BuildCheckFile(path: "src/App.java", diagnostics: [error(1)])])))
        #expect(other.diagnostics.buildErrorPaths == ["src/App.java"])
        other.handle(.state(snapshot(2, root: "/work/other")))
        #expect(other.diagnostics.buildProblems.isEmpty && other.diagnostics.build == nil && other.diagnostics.run == nil)
        // Unavailable: nothing runs.
        let none = Engine()
        let blocked = makeApp(none, build: BuildCheckState(command: "mvn", unavailable: "the project has no Maven wrapper (mvnw) and mvn is not on PATH"))
        await blocked.runBuildCheck()
        #expect(none.checks == 0)
    }

    // MARK: ESLint (§85.9, §85.10)

    @Test func eachSourceKeepsItsOwnMarks() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: Self.flat)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let v = try #require(lastVersion(engine)).version
        answer(app, v, [error(1)])
        answer(app, v, [lintMark(1), lintMark(1, rule: nil, severity: .error)], source: "eslint")
        var marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.errors == 2 && marks.warnings == 1 && marks.diagnostics.first == error(1))   // both counted, tsserver's first
        #expect(marks.diagnostics.map(\.origin) == ["ts", "eslint(no-var)", "eslint"])   // the hover's: a parse error has no rule
        // tsserver answers again: ESLint's marks stay.
        answer(app, v, [])
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.diagnostics.count == 2 && marks.diagnostics.allSatisfy { $0.source == "eslint" })
        // ESLint's timeout dims ESLint's only and says so; its failure says ESLint's own first line.
        answer(app, v, [error(1)])
        answer(app, v, [], source: "eslint", status: .timeout)
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.diagnostics.count == 3 && !marks.dimmed && marks.isDimmed(lintMark(1)) && !marks.isDimmed(error(1)))
        #expect(LintText.status(app.diagnostics.answer("eslint", for: "src/a.ts")) == LintText.timeout)
        #expect(app.diagnostics.liveStatus(for: "src/a.ts") == .ok)
        answer(app, v, [], source: "eslint", status: .failed, error: "ESLint: 9.9.0\nError: Cannot find module 'eslint-plugin-acme'")
        #expect(LintText.status(app.diagnostics.answer("eslint", for: "src/a.ts")) == LintText.failed + "\nError: Cannot find module 'eslint-plugin-acme'")
        answer(app, v, [], source: "eslint", status: .failed, error: "  ESLint: 9.9.0  \n")   // only the version: that line, trimmed
        #expect(LintText.status(app.diagnostics.answer("eslint", for: "src/a.ts")) == LintText.failed + "\nESLint: 9.9.0")
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics.count == 3)
        // Unavailable: none of ESLint's marks, tsserver's stay.
        answer(app, v, [], source: "eslint", status: .unavailable)
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1)])
        // A mark the engine sent without its source is ESLint's all the same: it dims with ESLint's answer.
        answer(app, v, [error(2)], source: "eslint")
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics.map(\.source) == ["ts", "eslint"])
    }

    @Test func aNewVersionReplacesOnlyItsOwnSource() async throws {
        let engine = Engine()
        engine.files["src/a.ts"] = "a\nb\nc\n"
        let app = makeApp(engine, lint: Self.flat)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let first = try #require(lastVersion(engine)).version
        answer(app, first, [error(1)])
        answer(app, first, [lintMark(3)], source: "eslint")
        // Typed above: both move and dim; the new text goes.
        app.fileEditor.textChanged("x\na\nb\nc\n")
        await eventually { engine.diagnostics.count == 2 }
        let second = try #require(lastVersion(engine)).version
        var marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.dimmed && marks.diagnostics.map(\.line) == [2, 4])
        // More typed, not sent yet; tsserver answers the text sent: its marks placed for the text now, ESLint's not moved twice.
        app.diagnostics.editDelay = .seconds(5)
        app.fileEditor.textChanged("y\nx\na\nb\nc\n")
        answer(app, second, [error(1)])
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.diagnostics.map(\.line) == [2, 5])
        // tsserver answers the text now; ESLint's older marks stay dimmed until its own answer for it.
        app.diagnostics.editDelay = .zero
        app.fileEditor.textChanged("y\nx\na\nb\nc\n\n")
        await eventually { engine.diagnostics.count == 3 }
        let third = try #require(lastVersion(engine)).version
        answer(app, third, [error(2)])
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.diagnostics.map(\.line) == [2, 5] && !marks.isDimmed(error(2)) && marks.isDimmed(lintMark(5)) && !marks.dimmed)
        answer(app, second, [], source: "eslint")   // an older version's: dropped
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics.count == 2)
        answer(app, third, [lintMark(4)], source: "eslint")
        marks = app.diagnostics.marks(for: "src/a.ts")
        #expect(marks.diagnostics.map(\.line) == [2, 4] && marks.dimmedSources.isEmpty)
    }

    @Test func withTheLanguageServerOffOnlyAFileESLintLintsIsSent() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: LintState(config: ".eslintrc.json", allowed: true))   // a legacy config: no TypeScript
        app.updateLanguageServer(false)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        app.fileEditor.textChanged("let a = 2\n")
        try await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.isEmpty)
        #expect(await app.settleUnsavedEdit(.discard))
        await app.startEditing(path: "src/b.js", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let v = try #require(lastVersion(engine)).version
        answer(app, v, [error(1)], path: "src/b.js")   // a tsserver answer on its way: no longer applies
        answer(app, v, [lintMark(1)], source: "eslint", path: "src/b.js")
        #expect(app.diagnostics.marks(for: "src/b.js").diagnostics == [lintMark(1)])
        // Refused for this file (its config skips it after all): no marks, nothing said, the next edit goes all the same.
        engine.diagnosticsOff = true
        app.fileEditor.textChanged("var b = 2\n")
        await eventually { engine.diagnostics.count == 2 }
        await eventually { app.diagnostics.marks(for: "src/b.js") == .none }
        #expect(app.diagnostics.marks(for: "src/b.js") == .none)
        app.fileEditor.textChanged("var b = 3\n")
        await eventually { engine.diagnostics.count == 3 }
        #expect(engine.diagnostics.count == 3 && !app.diagnostics.liveUnsupported)
        // Turned on: tsserver answers again, ESLint's marks were never touched by the switch.
        engine.diagnosticsOff = false
        let now = try #require(lastVersion(engine)).version
        answer(app, now, [lintMark(1)], source: "eslint", path: "src/b.js")
        app.updateLanguageServer(true)
        app.updateLanguageServer(false)
        #expect(app.diagnostics.marks(for: "src/b.js").diagnostics == [lintMark(1)])
    }

    @Test func theButtonAsksAndAllowAsksAgain() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: LintState(config: "eslint.config.mjs", version: "9.9.0", ts: true))
        #expect(app.diagnostics.offersLint(for: "src/a.ts") && !app.diagnostics.offersLint(for: "notes.md"))
        #expect(!app.diagnostics.lintCovers("src/a.ts"))
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        // Never asked by itself: only the button asks.
        #expect(app.diagnostics.lintConsent == nil)
        app.askLintConsent()
        #expect(app.diagnostics.lintConsent == "eslint.config.mjs")
        await app.allowLint()
        #expect(app.diagnostics.lintConsent == nil && engine.sent.contains(.lintConsent(allow: true)) && engine.lintAllowed)
        #expect(app.diagnostics.lint?.allowed == true && !app.diagnostics.offersLint(for: "src/a.ts") && app.diagnostics.lintCovers("src/a.ts"))
        await eventually { engine.diagnostics.count == 2 }
        #expect(lastVersion(engine)?.text == "let a = 1\n")   // what is shown, asked again
        // Unavailable: the button is there, off, and asks nothing.
        let blocked = makeApp(Engine(), lint: LintState(config: "eslint.config.mjs",
                                                       unavailable: "ESLint is not installed in the project (node_modules/eslint) — install the project's dependencies first"))
        #expect(blocked.diagnostics.offersLint(for: "src/b.js"))
        blocked.askLintConsent()
        #expect(blocked.diagnostics.lintConsent == nil)
        #expect(LintText.unavailable(blocked.diagnostics.lint?.unavailable ?? "") != blocked.diagnostics.lint?.unavailable)
        #expect(LintText.unavailable("something new") == "something new")
    }

    @Test func theButtonShowsOnlyOnFilesESLintLints() {
        let app = makeApp(Engine(), lint: LintState(config: ".eslintrc.json"))   // a legacy config naming neither
        #expect(app.diagnostics.offersLint(for: "src/b.js") && app.diagnostics.offersLint(for: "src/c.mjs"))
        #expect(!app.diagnostics.offersLint(for: "src/a.ts") && !app.diagnostics.offersLint(for: "src/App.vue") && !app.diagnostics.offersLint(for: "notes.md"))
        app.handle(.state(snapshot(2, lint: LintState(config: ".eslintrc.json", ts: true))))
        #expect(app.diagnostics.offersLint(for: "src/a.ts") && !app.diagnostics.offersLint(for: "src/App.vue"))
    }

    @Test func allowedInAnotherWindowAsksAgainForWhatIsShown() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: LintState(config: "eslint.config.mjs", ts: true))
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        // Another window allowed it: the state says so, and this window's file is asked again.
        app.handle(.state(snapshot(2, lint: Self.flat)))
        await eventually { engine.diagnostics.count == 2 }
        #expect(engine.diagnostics.count == 2 && lastVersion(engine)?.text == "let a = 1\n")
        // The same state again asks nothing; neither does a usable ESLint that was usable already.
        app.handle(.state(snapshot(3, lint: Self.flat)))
        try await Task.sleep(for: .milliseconds(30))
        #expect(engine.diagnostics.count == 2)
        // Unavailable, then installed: asked again.
        var missing = Self.flat
        missing.unavailable = "ESLint is not installed in the project (node_modules/eslint) — install the project's dependencies first"
        app.handle(.state(snapshot(4, lint: missing)))
        app.handle(.state(snapshot(5, lint: Self.flat)))
        await eventually { engine.diagnostics.count == 3 }
        #expect(engine.diagnostics.count == 3)
        // A file ESLint does not lint is not asked again.
        let other = Engine()
        let legacy = makeApp(other, lint: LintState(config: ".eslintrc.json"))
        await legacy.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { other.diagnostics.count == 1 }
        legacy.handle(.state(snapshot(2, lint: LintState(config: ".eslintrc.json", allowed: true))))
        try await Task.sleep(for: .milliseconds(30))
        #expect(other.diagnostics.count == 1)
    }

    @Test func anAnswerOnItsWayAfterUnavailableShowsNothing() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: Self.flat)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let v = try #require(lastVersion(engine)).version
        answer(app, v, [lintMark(1)], source: "eslint")
        var missing = Self.flat
        missing.unavailable = "ESLint is not installed in the project (node_modules/eslint) — install the project's dependencies first"
        app.handle(.state(snapshot(2, lint: missing)))
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none)
        answer(app, v, [lintMark(1)], source: "eslint")   // ESLint's answer was on its way
        #expect(app.diagnostics.marks(for: "src/a.ts") == .none)
    }

    @Test func aConfigThatStopsLintingTheFileDropsItsMarks() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: Self.flat)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let v = try #require(lastVersion(engine)).version
        answer(app, v, [error(1)])
        answer(app, v, [lintMark(1)], source: "eslint")
        var vueOnly = Self.flat
        vueOnly.vue = false
        app.handle(.state(snapshot(2, lint: vueOnly)))   // still lints .ts: kept
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics.count == 2)
        var legacy = Self.flat
        legacy.ts = false
        app.handle(.state(snapshot(3, lint: legacy)))   // a legacy config without TypeScript now: ESLint's go
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1)])
    }

    @Test func aStateBeforeTheConsentsReplyAsksOnce() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: LintState(config: "eslint.config.mjs", ts: true))
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        engine.onLintConsent = { app.handle(.state(self.snapshot(2, lint: Self.flat))) }
        app.askLintConsent()
        await app.allowLint()
        await eventually { engine.diagnostics.count == 2 }
        try await Task.sleep(for: .milliseconds(40))
        #expect(engine.diagnostics.count == 2)
    }

    @Test func revokedOrGoneDropsESLintsMarksAtOnce() async throws {
        let engine = Engine()
        let app = makeApp(engine, lint: Self.flat)
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        await eventually { engine.diagnostics.count == 1 }
        let v = try #require(lastVersion(engine)).version
        answer(app, v, [error(1)])
        answer(app, v, [lintMark(1)], source: "eslint")
        // Revoked in another window: the state says so.
        var revoked = Self.flat
        revoked.allowed = false
        app.handle(.state(snapshot(2, lint: revoked)))
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1)])
        answer(app, v, [lintMark(1)], source: "eslint")   // on its way: no longer applies
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1)])
        // Allowed again, then the config is gone.
        app.handle(.state(snapshot(3, lint: Self.flat)))
        answer(app, v, [lintMark(1)], source: "eslint")
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics.count == 2)
        app.handle(.state(snapshot(4)))
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1)] && app.diagnostics.lint == nil)
        // Settings' revoke.
        app.handle(.state(snapshot(5, lint: Self.flat)))
        answer(app, v, [lintMark(1)], source: "eslint")
        await app.revokeLint()
        #expect(engine.sent.contains(.lintConsent(allow: false)) && app.diagnostics.lint?.allowed == false)
        #expect(app.diagnostics.marks(for: "src/a.ts").diagnostics == [error(1)])
    }

    @Test func aRefusedConsentIsSaidAndAnOlderEngineHasNoButton() async {
        let engine = Engine()
        engine.lintConsentFails = true
        let app = makeApp(engine, lint: LintState(config: "eslint.config.mjs"))
        var said: [String] = []
        app.fileEditNotice = { said.append($0) }
        app.askLintConsent()
        await app.allowLint()
        #expect(said == [DiagnosticsText.refusal(code: "lint_consent_failed", detail: "EACCES")] && app.diagnostics.lint?.allowed == false)
        engine.old = true
        await app.allowLint()
        #expect(app.diagnostics.lintUnsupported && !app.diagnostics.offersLint(for: "src/b.js") && said.count == 1)
        // Another project: nothing of this one's ESLint stays.
        app.handle(.state(snapshot(2, root: "/work/other")))
        #expect(app.diagnostics.lint == nil)
    }

    /// Every ESLint word above has its Korean in the Core catalog.
    @Test func eslintWordsAreInTheCatalog() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/ReviewGateCore/Resources/Localizable.xcstrings")
        let doc = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        let strings = try #require(doc?["strings"] as? [String: Any])
        for key in ["Lints with this project's ESLint (%@)", "Run this project's ESLint?",
                    "ESLint runs the project's config file (%@) and its plugins. Allow it only for a project you trust.", "Allow ESLint",
                    "ESLint allowed", "Not allowed — the editor's ESLint button asks", "ESLint didn't finish within 30 seconds",
                    "ESLint couldn't run", "ESLint isn't installed in this project — install its dependencies first",
                    "Could not save the permission", "Could not save the permission: %@", "Edited since the check — the lines may have moved"] {
            let entry = strings[key] as? [String: Any]
            let ko = ((entry?["localizations"] as? [String: Any])?["ko"] as? [String: Any])?["stringUnit"] as? [String: Any]
            #expect((ko?["value"] as? String)?.isEmpty == false, "no Korean for \(key)")
        }
    }
}
