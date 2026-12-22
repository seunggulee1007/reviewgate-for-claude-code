import Foundation
import Testing
@testable import ReviewGateCore

/// diagnostics: compile and lint errors on the wire — `file_diagnostics`, the compile check's commands, the `diagnostics` and
/// `build_check` events and `state.buildCheck` (docs/PROTOCOL.md §85).
@Suite struct DiagnosticsProtocolTests {
    private func decode(_ json: String) throws -> EngineEvent {
        try JSONDecoder().decode(EngineEvent.self, from: Data(json.utf8))
    }

    private func json(_ command: EngineCommand) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as? [String: Any])
    }

    private func roundTrip<T: Codable & Equatable>(_ value: T) throws -> T {
        try JSONDecoder().decode(T.self, from: JSONEncoder().encode(value))
    }

    @Test func commandsEncode() throws {
        let withText = try json(.fileDiagnostics(path: "src/a.ts", version: "3.7", text: "let a = 1\n"))
        #expect(withText["type"] as? String == "file_diagnostics" && withText["path"] as? String == "src/a.ts")
        #expect(withText["version"] as? String == "3.7" && withText["text"] as? String == "let a = 1\n")
        // Without text the file on disk is checked: the key is left out, not null.
        let onDisk = try json(.fileDiagnostics(path: "src/a.ts", version: "4"))
        #expect(onDisk.keys.sorted() == ["path", "type", "version"])
        #expect(try json(.buildCheck).keys.sorted() == ["type"] && json(.buildCheck)["type"] as? String == "build_check")
        #expect(try json(.buildCheckCancel)["type"] as? String == "build_check_cancel")
        let allow = try json(.buildCheckConsent(allow: true)), revoke = try json(.buildCheckConsent(allow: false))
        #expect(allow["type"] as? String == "build_check_consent" && allow["allow"] as? Bool == true && revoke["allow"] as? Bool == false)
        let lint = try json(.lintConsent(allow: true)), unlint = try json(.lintConsent(allow: false))
        #expect(lint["type"] as? String == "lint_consent" && lint["allow"] as? Bool == true && unlint["allow"] as? Bool == false)
        #expect(lint.keys.sorted() == ["allow", "type"])
    }

    @Test func eslintsAnswerHasItsSource() throws {
        guard case let .diagnostics(event) = try decode(#"""
            {"type":"diagnostics","path":"src/a.js","version":"3.7","source":"eslint","status":"ok",
             "diagnostics":[{"line":1,"column":1,"endLine":1,"endColumn":12,"severity":"error","message":"Unexpected var, use let or const instead.","code":"no-var","source":"eslint"},
                            {"line":2,"column":5,"endLine":2,"endColumn":5,"severity":"error","message":"Parsing error: Unexpected token","source":"eslint"}]}
            """#)
        else { Issue.record("not diagnostics"); return }
        #expect(event.source == "eslint" && event.diagnostics.map(\.origin) == ["eslint(no-var)", "eslint"])
        #expect(try roundTrip(event) == event)
        // Without a source (an engine before §85.9): the language server's.
        guard case let .diagnostics(old) = try decode(#"{"type":"diagnostics","path":"a.ts","version":"1","status":"ok","diagnostics":[]}"#)
        else { Issue.record("not diagnostics"); return }
        #expect(old.source == "ts")
    }

    @Test func stateCarriesLint() throws {
        var state = ReviewState.empty
        #expect(state.lint == nil)
        state.lint = LintState(config: "eslint.config.mjs", version: "9.9.0", allowed: true, ts: true, vue: true)
        #expect(try roundTrip(state).lint == state.lint)
        let wire = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(LintState(config: ".eslintrc.json"))) as? [String: Any])
        #expect(wire.keys.sorted() == ["allowed", "config"])   // absent flags stay absent
        let odd = try JSONDecoder().decode(LintState.self, from: Data(#"{"config":".eslintrc.json","version":9,"allowed":"yes","ts":true,"vue":"no","unavailable":""}"#.utf8))
        #expect(odd == LintState(config: ".eslintrc.json", ts: true))
        let missing = try JSONDecoder().decode(ReviewState.self, from: JSONEncoder().encode(ReviewState.empty))
        #expect(missing.lint == nil)
    }

    @Test func diagnosticsEventDecodes() throws {
        guard case let .diagnostics(event) = try decode(#"""
            {"type":"diagnostics","path":"src/a.ts","version":"3.7","source":"ts","status":"ok","truncated":true,
             "diagnostics":[{"line":2,"column":5,"endLine":2,"endColumn":9,"severity":"error","message":"Type 'string' is not assignable to type 'number'.","code":"2322","source":"ts"},
                            {"line":4,"column":1,"endLine":4,"endColumn":4,"severity":"info","message":"'x' is declared but never used.","code":"6133","source":"ts"}]}
            """#)
        else { Issue.record("not diagnostics"); return }
        #expect(event.path == "src/a.ts" && event.version == "3.7" && event.status == .ok && event.truncated)
        #expect(event.diagnostics == [
            Diagnostic(line: 2, column: 5, endLine: 2, endColumn: 9, severity: .error, message: "Type 'string' is not assignable to type 'number'.", code: "2322"),
            Diagnostic(line: 4, column: 1, endLine: 4, endColumn: 4, severity: .info, message: "'x' is declared but never used.", code: "6133"),
        ])
        #expect(event.diagnostics[0].origin == "ts(2322)")
        // An event, not a reply: it goes to the window's handler.
        #expect(EngineEvent.diagnostics(event).replyId == nil)
        #expect(try roundTrip(event) == event)
    }

    @Test func diagnosticsEventDecodesLeniently() throws {
        guard case let .diagnostics(event) = try decode(#"""
            {"type":"diagnostics","path":"a.vue","version":"1","status":"overloaded","error":"tsserver exited",
             "diagnostics":[{"line":3,"message":"no columns"},{"column":2,"message":"no line"},{"line":1,"message":"odd","severity":"fatal","source":"javac"}]}
            """#)
        else { Issue.record("not diagnostics"); return }
        // An unknown status reads as failed; a problem without a line is dropped, a missing range is the start, odd severities warn.
        #expect(event.status == .failed && event.error == "tsserver exited" && !event.truncated)
        #expect(event.diagnostics == [Diagnostic(line: 3, column: 1, message: "no columns"),
                                      Diagnostic(line: 1, column: 1, severity: .warning, message: "odd", source: "javac")])
        #expect(event.diagnostics[0].isEmptyRange && event.diagnostics[1].origin == "javac")
        // Without a version nobody can apply it.
        #expect(throws: (any Error).self) { try decode(#"{"type":"diagnostics","path":"a.ts","status":"ok","diagnostics":[]}"#) }
    }

    @Test func buildCheckEventDecodes() throws {
        guard case let .buildCheck(reply) = try decode(#"""
            {"type":"build_check","id":"r9","runId":3,"tool":"gradle","command":"./gradlew -q --offline --console=plain compileJava compileTestJava",
             "state":"running","startedAt":"2026-12-21T10:00:00.000Z","files":[],"errors":0,"warnings":0}
            """#)
        else { Issue.record("not build_check"); return }
        #expect(reply.id == "r9" && reply.runId == 3 && reply.state == .running && reply.tool == "gradle" && reply.files.isEmpty)
        #expect(EngineEvent.buildCheck(reply).replyId == "r9")

        guard case let .buildCheck(ended) = try decode(#"""
            {"type":"build_check","runId":3,"tool":"maven","command":"./mvnw -q -o -B test-compile","state":"failed",
             "startedAt":"2026-12-21T10:00:00.000Z","finishedAt":"2026-12-21T10:00:09.000Z","exitCode":1,"truncated":true,
             "files":[{"path":"src/main/java/acme/App.java","diagnostics":[{"line":12,"column":17,"endLine":12,"endColumn":17,"severity":"error","message":"cannot find symbol\nsymbol: method foo()","source":"javac"}]}],
             "errors":4,"warnings":0}
            """#)
        else { Issue.record("not build_check"); return }
        #expect(ended.id == nil && EngineEvent.buildCheck(ended).replyId == nil)
        #expect(ended.state == .failed && ended.exitCode == 1 && ended.errors == 4 && ended.truncated && ended.tail == nil)
        #expect(ended.files == [BuildCheckFile(path: "src/main/java/acme/App.java", diagnostics: [
            Diagnostic(line: 12, column: 17, severity: .error, message: "cannot find symbol\nsymbol: method foo()", source: "javac"),
        ])])
        #expect(ended.files[0].diagnostics[0].isEmptyRange)
        #expect(try roundTrip(ended) == ended)

        guard case let .buildCheck(timedOut) = try decode(#"""
            {"type":"build_check","runId":4,"state":"timeout","exitCode":null,"tail":"> Task :compileJava\n","files":"odd"}
            """#)
        else { Issue.record("not build_check"); return }
        #expect(timedOut.state == .timeout && timedOut.exitCode == nil && timedOut.tail == "> Task :compileJava\n" && timedOut.files.isEmpty)
        #expect(timedOut.errors == 0 && timedOut.command == "")
    }

    @Test func stateCarriesBuildCheck() throws {
        var state = ReviewState.empty
        #expect(state.buildCheck == nil)
        state.buildCheck = BuildCheckState(tool: "gradle", command: "./gradlew -q --offline --console=plain compileJava compileTestJava", allowed: true, running: true)
        #expect(try roundTrip(state).buildCheck == state.buildCheck)
        let odd = try JSONDecoder().decode(BuildCheckState.self, from: Data(#"{"tool":"bazel","command":3,"allowed":"yes","unavailable":"the project has no Gradle wrapper (gradlew)"}"#.utf8))
        #expect(odd == BuildCheckState(tool: "bazel", command: "", allowed: false, running: false, unavailable: "the project has no Gradle wrapper (gradlew)"))
        #expect(try JSONDecoder().decode(BuildCheckState.self, from: Data(#"{"command":"mvn","unavailable":""}"#.utf8)).unavailable == nil)
    }

    @Test func refusalsHaveWords() {
        for code in ["diagnostics_off", "diagnostics_unsupported", "build_check_needs_consent", "build_check_consent_failed", "build_check_unavailable",
                     "lint_consent_failed"] {
            #expect(DiagnosticsText.refusal(code: code, detail: "") != nil, "\(code)")
        }
        #expect(DiagnosticsText.refusal(code: "invalid_path", detail: "") == nil)
        #expect(EngineMessages.refusal(code: "build_check_unavailable", error: "build_check_unavailable: the project has no Gradle wrapper (gradlew)")
            == BuildCheckText.unavailable("the project has no Gradle wrapper (gradlew)"))
        #expect(BuildCheckText.unavailable("the project has no Gradle wrapper (gradlew)") != BuildCheckText.unavailable("the project has no Maven wrapper (mvnw) and mvn is not on PATH"))
        #expect(BuildCheckText.unavailable("something new") == "something new")
    }
}
