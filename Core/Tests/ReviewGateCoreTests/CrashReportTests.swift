import Foundation
import Testing
@testable import ReviewGateCore

/// MARK: crash-report — the previous run's crash: the `.ips` parser (only the fields a bug needs, masked), which report is
/// offered (newer than the last one offered, ours only) and the prefilled issue link (under 7,000 characters).
@Suite struct CrashReportTests {
    private let home = "/Users/dev"

    /// A synthetic `.ips` with placeholder values: a JSON header line, then the body.
    private func ips(bundle: String = CrashReport.bundleID, frames: Int = 6) -> String {
        let header: [String: Any] = [
            "app_name": "ReviewGate", "timestamp": "2026-12-01 10:00:00.00 +0000", "app_version": "0.6.2", "build_version": "700",
            "bundleID": bundle, "os_version": "macOS 15.1 (24B00)", "slice_uuid": "11111111-2222-3333-4444-555555555555",
            "incident_id": "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE", "name": "ReviewGate",
        ]
        let frameList: [[String: Any]] = (0..<frames).map { i in
            i == 1 ? ["imageOffset": 4096, "imageIndex": 1]
                : ["imageOffset": 100 + i, "symbol": "$s10ReviewGate8AppStateC4openyySSFTf4nn_nAA_frame\(i)", "symbolLocation": 20 + i,
                   "imageIndex": 0, "sourceFile": "/Users/builder/src/acme/AppState.swift", "sourceLine": 42]
        }
        let body: [String: Any] = [
            "uptime": 1234, "modelCode": "Mac00,0", "captureTime": "2026-12-01 10:00:00.0000 +0000",
            "incident": "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE", "crashReporterKey": "FFFFFFFF-0000-1111-2222-333333333333",
            "sleepWakeUUID": "99999999-8888-7777-6666-555555555555", "bootSessionUUID": "12345678-1234-1234-1234-123456789012",
            "deviceIdentifierForVendor": "ABCDEF01-2345-6789-ABCD-EF0123456789",
            "procPath": "/Users/dev/Applications/ReviewGate.app/Contents/MacOS/ReviewGate",
            "bundleInfo": ["CFBundleShortVersionString": "0.6.2", "CFBundleVersion": "700", "CFBundleIdentifier": bundle],
            "exception": ["type": "EXC_BREAKPOINT", "signal": "SIGTRAP", "codes": "0x0000000000000001, 0x0000000000000000"],
            "termination": ["namespace": "SIGNAL", "code": 5, "indicator": "Trace/BPT trap: 5", "byProc": "exc handler"],
            "asi": ["libswiftCore.dylib": ["ReviewGate/AppState.swift:42: Fatal error: no project at /Users/dev/work/acme token=abc123"]],
            "asiBacktraces": ["0   CoreFoundation   0x0000000100000000 __exceptionPreprocess + 176\n1   libobjc.A.dylib   0x0000000100000001 objc_exception_throw + 60"],
            "faultingThread": 0,
            "threads": [["triggered": true, "id": 1, "queue": "com.apple.main-thread",
                         "threadState": ["x": [["value": 1], ["value": 2]], "flavor": "ARM_THREAD_STATE64"], "frames": frameList],
                        ["id": 2, "frames": [["imageOffset": 1, "symbol": "other_thread", "imageIndex": 0]]]],
            "usedImages": [["name": "ReviewGate", "path": "/Users/dev/Applications/ReviewGate.app/Contents/MacOS/ReviewGate",
                            "uuid": "11111111-2222-3333-4444-555555555555"], ["name": "libswiftCore.dylib"]],
            "vmSummary": "ReadOnly portion of Libraries: Total=1.0G resident=0K(0%)",
        ]
        func line(_ object: [String: Any]) -> String {
            String(data: try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), encoding: .utf8)!
        }
        return line(header) + "\n" + line(body)
    }

    // MARK: - Parsing and masking

    @Test func parsesWhatABugNeeds() throws {
        let report = try #require(CrashReport.parse(ips(), fileName: "ReviewGate-2026-12-01-100000.ips", home: home))
        #expect(report.appVersion == "0.6.2")
        #expect(report.buildVersion == "700")
        #expect(report.osVersion == "macOS 15.1 (24B00)")
        #expect(report.hardwareModel == "Mac00,0")
        #expect(report.headline == "EXC_BREAKPOINT (SIGTRAP)")
        #expect(report.exceptionCodes == "0x0000000000000001, 0x0000000000000000")
        #expect(report.termination == "SIGNAL 5 · Trace/BPT trap: 5")
        #expect(report.uptime == 1234)
        #expect(report.crashedThread == "Thread 0 (com.apple.main-thread)")
        #expect(report.frames.count == 6)
        // A mangled Swift symbol stays readable (not an opaque run); the source file is its name only.
        #expect(report.frames[0] == "0  ReviewGate  $s10ReviewGate8AppStateC4openyySSFTf4nn_nAA_frame0 + 20 (AppState.swift:42)")
        #expect(report.frames[1] == "1  libswiftCore.dylib  + 0x1000")
        #expect(report.applicationSpecific.first == "libswiftCore.dylib: ReviewGate/AppState.swift:42: Fatal error: no project at ~/work/acme token=***")
        #expect(report.applicationSpecific.contains("1   libobjc.A.dylib   0x0000000100000001 objc_exception_throw + 60"))
    }

    @Test func leavesOutIdentifiersRegistersAndTheVMSummary() throws {
        let report = try #require(CrashReport.parse(ips(), fileName: "ReviewGate-x.ips", home: home))
        let text = report.text
        for secret in ["AAAAAAAA-BBBB", "FFFFFFFF-0000", "99999999-8888", "12345678-1234", "ABCDEF01-2345", "11111111-2222",
                       "ARM_THREAD_STATE64", "ReadOnly portion", "/Users/dev", "/Users/builder", "other_thread", "abc123"] {
            #expect(!text.contains(secret), "\(secret) must not be in the report")
        }
        #expect(text.contains("## Application Specific Information"))
        #expect(text.contains("## Crashed thread: Thread 0 (com.apple.main-thread)"))
    }

    @Test func anotherAppsReportIsNotOurs() {
        #expect(CrashReport.parse(ips(bundle: "com.example.other"), fileName: "ReviewGate-x.ips", home: home) == nil)
        #expect(CrashReport.parse("not json", fileName: "ReviewGate-x.ips", home: home) == nil)
    }

    @Test func masksAnyUsersFolderAndIds() {
        #expect(CrashRedactor.paths("/Users/someone/x and /Users/Shared/y", home: home) == "~/x and /Users/Shared/y")
        #expect(CrashRedactor.paths(#"C:\Users\dev\AppData and c:/users/other/x"#, home: home) == #"~\AppData and ~/x"#)
        #expect(CrashRedactor.paths(#"{"p":"C:\\Users\\dev\\x"}"#, home: home) == #"{"p":"~\\x"}"#)
        #expect(CrashRedactor.paths("id 123e4567-e89b-12d3-a456-426614174000.", home: home) == "id <id>.")
        #expect(CrashRedactor.redact("/Users/dev/a sk-ant-api03-xyz", home: home) == "~/a sk-ant-***")
    }

    // MARK: - Which report is offered

    @Test func offersTheNewestNotYetOffered() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let older = CrashReportOffer.Candidate(name: "ReviewGate-1.ips", modified: now.addingTimeInterval(-7200))
        let newer = CrashReportOffer.Candidate(name: "ReviewGate-2.ips", modified: now.addingTimeInterval(-3600))
        let other = CrashReportOffer.Candidate(name: "Safari-3.ips", modified: now.addingTimeInterval(-60))
        let stale = CrashReportOffer.Candidate(name: "ReviewGate-0.ips", modified: now.addingTimeInterval(-8 * 24 * 3600))
        #expect(CrashReportOffer.pick([older, newer, other, stale], lastOffered: nil, now: now) == newer)
        #expect(CrashReportOffer.pick([older, newer], lastOffered: older.modified, now: now) == newer)
        #expect(CrashReportOffer.pick([older, newer], lastOffered: newer.modified, now: now) == nil)
        #expect(CrashReportOffer.pick([stale, other], lastOffered: nil, now: now) == nil)
    }

    /// The date kept (seconds since 1970) is the report's own, whatever its fraction of a second.
    @Test func aReportIsNotNewerThanItsOwnDateKept() {
        let base = Date(timeIntervalSinceReferenceDate: 818_000_000)
        for step in 0..<1000 {
            let modified = base.addingTimeInterval(Double(step) * 0.000_123_457)
            let kept = Date(timeIntervalSince1970: modified.timeIntervalSince1970)
            let report = CrashReportOffer.Candidate(name: "ReviewGate-1.ips", modified: modified)
            #expect(CrashReportOffer.pick([report], lastOffered: kept, now: base.addingTimeInterval(60)) == nil)
        }
    }

    @Test func nextRemembersWhatItOfferedInTheAppsDefaults() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("CrashReportTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let suite = "CrashReportTests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let now = Date()
        let file = dir.appendingPathComponent("ReviewGate-2026-12-01-100000.ips")
        try ips().write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.modificationDate: now.addingTimeInterval(-60)], ofItemAtPath: file.path)
        try "{}".write(to: dir.appendingPathComponent("Other-2026.ips"), atomically: true, encoding: .utf8)

        let first = CrashReportOffer.next(in: dir, defaults: defaults, now: now, home: home)
        #expect(first?.fileName == "ReviewGate-2026-12-01-100000.ips")
        #expect(CrashReportOffer.next(in: dir, defaults: defaults, now: now, home: home) == nil)   // offered once

        // Another app's report under our name pattern is remembered too, but never offered.
        let foreign = dir.appendingPathComponent("ReviewGate-2026-12-02-100000.ips")
        try ips(bundle: "com.example.other").write(to: foreign, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.modificationDate: now.addingTimeInterval(-30)], ofItemAtPath: foreign.path)
        #expect(CrashReportOffer.next(in: dir, defaults: defaults, now: now, home: home) == nil)
        #expect(defaults.double(forKey: CrashReportOffer.lastOfferedKey) > now.addingTimeInterval(-31).timeIntervalSince1970)
    }

    // MARK: - The prefilled issue

    private let newIssue = URL(string: "https://github.com/example/repo/issues/new")!

    private func diagnostics(logLines: Int) -> String {
        EngineDiagnostics(app: "ReviewGate 0.6.2 (700)", engine: "0.6.2", claude: "2.0.0", node: "v22.0.0", os: "Version 15.1",
                          logFolder: "/Users/dev/Library/Logs/ReviewGate", state: ["no window"], lastError: [],
                          recentLog: (0..<logLines).map { "line \($0) open /Users/dev/work/acme" }).text(home: home)
    }

    @Test func issueLinkCarriesTitleAndBodyPrefilled() throws {
        let report = try #require(CrashReport.parse(ips(), fileName: "ReviewGate-x.ips", home: home))
        let draft = IssueDraft.crash(report, diagnostics: diagnostics(logLines: 3), home: home)
        #expect(draft.title == "Crash: EXC_BREAKPOINT (SIGTRAP) — ReviewGate 0.6.2 (700)")
        let url = draft.url(newIssue: newIssue)
        let items = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(items.first { $0.name == "title" }?.value == draft.title)
        let body = try #require(items.first { $0.name == "body" }?.value)
        #expect(body == draft.body)   // `+` in "+ 20" survived the round trip
        #expect(body.contains("- exception: EXC_BREAKPOINT (SIGTRAP)"))
        #expect(body.contains("### Crashed thread: Thread 0 (com.apple.main-thread)"))
        #expect(body.contains("line 2 open ~/work/acme"))
        #expect(!body.contains("/Users/dev"))
        #expect(!body.contains("Trimmed"))
        #expect(!body.contains("\n\n```\n"))   // no blank line left before a block's closing fence
    }

    @Test func longReportsAreTrimmedUnder7000LogFirstThenFrames() throws {
        let report = try #require(CrashReport.parse(ips(frames: 120), fileName: "ReviewGate-x.ips", home: home))
        let draft = IssueDraft.crash(report, diagnostics: diagnostics(logLines: 200), home: home)
        let url = draft.url(newIssue: newIssue)
        #expect(url.absoluteString.count <= IssueDraft.maxURLLength)
        let body = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "body" }?.value)
        #expect(body.contains("0  ReviewGate  $s10ReviewGate8AppStateC4openyySSFTf4nn_nAA_frame0"))   // the top frames stay
        #expect(!body.contains("line 0 open"))   // the oldest log lines went first
        #expect(body.contains("Trimmed to fit the link"))
        // The full report keeps everything.
        #expect(draft.fullText.contains("line 0 open ~/work/acme"))
        #expect(draft.fullText.contains("frame119"))
    }

    @Test func engineStoppedDraftSaysWhatTheBannerSaid() throws {
        let draft = IssueDraft.engineStopped(app: "ReviewGate 0.6.2 (700)", message: "The engine has stopped.",
                                             detail: "exit 1 at /Users/dev/work/acme", code: nil,
                                             diagnostics: diagnostics(logLines: 2), home: home)
        #expect(draft.title == "Engine stopped — ReviewGate 0.6.2 (700)")
        #expect(draft.summary == ["app: ReviewGate 0.6.2 (700)", "message: The engine has stopped.", "detail: exit 1 at ~/work/acme"])
        #expect(draft.url(newIssue: newIssue).absoluteString.count <= IssueDraft.maxURLLength)
    }
}
